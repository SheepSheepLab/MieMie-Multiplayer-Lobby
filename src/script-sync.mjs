import {attachmentHash,createSharedAttachments,MAX_ROOM_ATTACHMENT_BYTES} from './shared-attachments.mjs';
import {packScriptData,unpackScriptData,validScriptPacket,validSyncHash,validSyncId} from './script-sync-packet.mjs';

export const scriptSyncProtocol=2;
const channelLimit=24, journalLimit=96, uploadTimeout=120000;
const downloadPrefix='script-sync-download', uploadPrefix='script-sync-upload';
const empty={channels:[],messages:[]};
const withRoom=(type,roomId,fields={})=>({type,roomId,...fields});
const makeId=()=>crypto.randomUUID();
function roomChannelId(channels) {
  let id=makeId();
  while(channels.some(channel=>channel.id===id))id=makeId();
  return id;
}
const shortText=(value,max)=>typeof value==='string' ? value.trim().slice(0,max) : '';
const freshListener=listener=>({listener,seen:new Set()});
const keyed=(a,b)=>a.channel===b.channel && a.sender===b.sender && a.key===b.key
  && a.floor?.resultId===b.floor?.resultId && a.floor?.variant===b.floor?.variant && a.floor?.branch===b.floor?.branch;

function signedFloor(state,floor) {
  return floor===null || (!!floor && floor.branch===(state.branch?.id??null)
    && state.results.some(row=>row.id===floor.resultId && (row.variant??0)===floor.variant));
}

function validItem(state,item) {
  return !!state && validScriptPacket(item) && validSyncId(item.id) && validSyncId(item.channel)
    && (item.key===null || typeof item.key==='string' && item.key.length>0 && item.key.length<=100)
    && signedFloor(state,item.floor);
}

function directoryEntry(row) {
  return {id:row.id,name:row.name,version:row.version,fingerprint:row.fingerprint};
}
function safeItem(item) {
  const {id,channel,key,floor,type,bytes,hash}=item;
  return {id,channel,key,floor:floor?{branch:floor.branch,resultId:floor.resultId,variant:floor.variant}:null,type,bytes,hash};
}

export function createScriptSync(controller) {
  const sources=new Map(), pairs=new Map(), received=new Map(), ready=new Map();
  let directory=[], guestBindings=new Map(), roomRef, currentRoomId, stopped=false;
  let peers=new WeakSet(), bound=new WeakMap(), published=new WeakMap(), receipts=new WeakMap(), uploads=new Map();
  let pending, deliveryTask, deliverAgain=false, scheduled=false, sendQueue=Promise.resolve();
  const state=()=>controller.room?.state??controller.view;
  const records=()=>controller.room?.state.scriptSync??empty;
  const roomId=()=>currentRoomId;
  const cacheId=()=>currentRoomId&&'script-v2:'+currentRoomId;
  const mapStore=()=>controller.adapter.mapStore;
  const store={
    get:key=>mapStore().get(key),
    saveAttachment:(id,hash,bytes)=>mapStore().put('attachment:'+id+':'+hash,bytes),
  };
  const ui=()=>controller.emit('scripts');
  const guestLink=()=>controller.mode==='guest' && !controller.closed && controller.connected
    && controller.seatedConnection?.open && (!controller.view?.map || controller.mapSync?.state==='ready')
    ? controller.seatedConnection : null;
  function sendSafely(conn,message) {
    if (!conn?.open) return false;
    try{conn.send(message);return true;}catch{return false;}
  }

  const liveMessages=()=>records().messages.filter(row=>signedFloor(state(),row.floor));
  const exchange=({prefix,connection,items,onReady,changed=()=>{}})=>createSharedAttachments({
    store,view:()=>cacheId()?{id:cacheId()}:null,connection,entries:items,validate:validScriptPacket,prefix,onReady,changed,
  });
  const download=exchange({
    prefix:downloadPrefix,connection:guestLink,items:()=>controller.mode==='host'?liveMessages():[...received.values()],
    onReady:(entry,blob)=>{ready.set(entry.hash,blob);scheduleDelivery();},
  });
  const upload=exchange({prefix:uploadPrefix,connection:()=>null,items:()=>pending?[pending.item]:[]});

  function stopPending(error) {
    if(!pending)return;
    const task=pending;
    pending=null;
    clearTimeout(task.timer);
    if(error)task.reject(error);
  }

  function closeUpload(conn) {
    const task=uploads.get(conn);
    if(!task)return;
    clearTimeout(task.timer);
    task.exchange.reset(true);
    uploads.delete(conn);
  }

  function syncRoom() {
    const id=state()?.id;
    if (id && id===currentRoomId && roomRef===controller.room) return;
    if (!id&&!currentRoomId) return;
    currentRoomId=id;
    roomRef=controller.room;
    directory=[];
    guestBindings.clear();pairs.clear();received.clear();ready.clear();
    for(const source of sources.values()){
      source.channel=null;
      for(const watch of source.watches){watch.last=null;watch.dirty=true;}
      for(const watcher of source.watchers)watcher.seen.clear();
    }
    stopPending(Error('脚本同步房间已经切换'));
    download.reset(true);upload.reset(true);
  }

  function defineHostChannels() {
    const room=controller.room;
    const active=[];
    let next;
    for (const source of sources.values()) {
      const candidates=next??records().channels;
      const original=candidates.find(row=>row.localKey===source.localKey&&row.fingerprint===source.fingerprint);
      const row=original??(candidates.length<channelLimit?{
        id:roomChannelId(candidates),localKey:source.localKey,fingerprint:source.fingerprint,
        name:source.name,version:source.version,
      }:null);
      source.channel=row?.id??null;
      if(!row)continue;
      if(!original)next=[...(next??records().channels),row];
      active.push({...row,name:source.name,version:source.version});
    }
    if(next)room.change(s=>{s.scriptSync={...records(),channels:next};});
    directory=active.map(directoryEntry);
  }

  function availableOnHost(conn) {
    return peers.has(conn) && controller.connections.has(conn) && conn.open
      && (!controller.mapWire||controller.installedPlayers.has(conn));
  }

  function publish(forceConn) {
    syncRoom();
    if(!currentRoomId||!controller.room || state().phase==='ended')return;
    defineHostChannels();
    const messages=liveMessages(),index=messages.map(({id,hash})=>({id,hash}));
    const directorySignature=JSON.stringify(directory),indexSignature=index.map(row=>row.id).join(',');
    for(const [conn] of controller.connections){
      if(!availableOnHost(conn))continue;
      const last=forceConn===true||conn===forceConn?null:published.get(conn);
      if(last?.directory!==directorySignature)sendSafely(conn,withRoom('script-sync-directory',roomId(),{entries:directory}));
      if(last?.index!==indexSignature){
        sendSafely(conn,withRoom('script-sync-index',roomId(),{index}));
        for(const item of messages)if(!last?.ids.has(item.id))sendSafely(conn,withRoom('script-sync-item',roomId(),{item}));
      }
      published.set(conn,{directory:directorySignature,index:indexSignature,ids:new Set(index.map(row=>row.id))});
    }
    scheduleDelivery();
    refreshWatches();
  }

  function matchGuest(force=false) {
    const active=new Map();
    const previous=new Map([...sources.values()].map(source=>[source.id,source.channel]));
    const reserved=new Set([...pairs].filter(([id])=>directory.some(row=>row.id===id)).map(([,id])=>id));
    for(const source of sources.values())source.channel=null;
    for(const entry of directory){
      const selected=sources.get(pairs.get(entry.id));
      const matches=[...sources.values()].filter(source=>entry.fingerprint&&source.fingerprint===entry.fingerprint);
      const unique=matches.length===1&&directory.filter(row=>row.fingerprint===entry.fingerprint).length===1;
      const source=selected??(unique&&!reserved.has(matches[0].id)?matches[0]:null);
      if(!source||source.channel)continue;
      source.channel=entry.id;
      if(previous.get(source.id)!==entry.id){
        for(const watch of source.watches){watch.last=null;watch.dirty=true;}
      }
      active.set(entry.id,{id:entry.id,manual:!!selected,fingerprint:source.fingerprint});
    }
    const conn=guestLink();
    if(conn&&(force||JSON.stringify([...active])!==JSON.stringify([...guestBindings]))){
      sendSafely(conn,withRoom('script-sync-bind',roomId(),{entries:[...active.values()]}));
    }
    guestBindings=active;
    scheduleDelivery();
    refreshWatches();
  }

  function refresh() {
    syncRoom();
    if(!currentRoomId)return;
    if(controller.room)publish(true);
    else {
      matchGuest(true);
      sendSafely(guestLink(),withRoom('script-sync-refresh',roomId()));
      for(const {hash} of received.values())if(download.status(hash)==='failed')download.retry(hash);
      void download.pump();
    }
    ui();
  }

  function pair(id,localId) {
    if(controller.room||!directory.some(row=>row.id===id))throw Error('本局脚本通道已失效');
    if(localId&&!sources.has(localId))throw Error('本地脚本已停用');
    if(localId){
      for(const [channel,source] of pairs)if(source===localId)pairs.delete(channel);
      pairs.set(id,localId);
    }else pairs.delete(id);
    matchGuest(true);
    ui();
  }

  function status() {
    const entries=controller.room?directory.map(channel=>{
      const latest=liveMessages().findLast(item=>item.channel===channel.id);
      if(!latest)return channel;
      const links=[...controller.connections].filter(([conn,id])=>availableOnHost(conn)&&id!==latest.sender);
      return {...channel,receipt:{sent:links.filter(([conn])=>receipts.get(conn)?.has(latest.hash)).length,total:links.length}};
    }):directory;
    return {directory:entries,local:[...sources.values()].map(source=>({
      id:source.id,name:source.name,version:source.version,channel:source.channel,
    }))};
  }

  function requireChannel(source) {
    if(stopped||sources.get(source.id)!==source||!roomId()||state()?.phase==='ended'||!source.channel)
      throw Error('请先在当前联机房间配对脚本');
    if(!controller.room&&!guestLink())throw Error('联机连接尚未恢复');
    return source.channel;
  }

  function floorFor(messageId) {
    if(messageId===undefined)return null;
    const target=controller.captureFloor(messageId);
    if(!target)throw Error('请选择当前联机对话中的楼层');
    return target;
  }

  function deleteUnused(id,hashes,retained) {
    if(typeof mapStore()?.remove!=='function')return;
    const used=new Set(retained.map(item=>item.hash));
    for(const hash of new Set(hashes))if(!used.has(hash)){
      if(ready.get(hash)&&cacheId()===id)ready.delete(hash);
      if(cacheId()===id)download.forget(hash);
      void mapStore().remove('attachment:'+id+':'+hash).catch(()=>{});
    }
  }

  function commit(item,sender) {
    const room=controller.room;
    if(!room||!validItem(state(),item)||!directory.some(row=>row.id===item.channel))
      throw Error('脚本同步通道或楼层已失效');
    const stored=records().messages,messages=liveMessages();
    if(messages.some(row=>row.id===item.id))return {id:item.id,changed:false};
    const saved={...safeItem(item),sender};
    const previous=item.key===null?null:messages.find(row=>keyed(row,saved));
    if(previous?.hash===item.hash)return {id:previous.id,changed:false};
    const next=[...messages.filter(row=>row!==previous),saved];
    let bytes=next.reduce((sum,row)=>sum+row.bytes,0);
    while(next.length>journalLimit||bytes>MAX_ROOM_ATTACHMENT_BYTES)bytes-=next.shift().bytes;
    room.change(s=>{s.scriptSync={...records(),messages:next};});
    deleteUnused(cacheId(),stored.map(row=>row.hash),next);
    publish();
    return {id:saved.id,changed:true};
  }

  function publishData(source,payload,key,target) {
    const channel=requireChannel(source);
    const room=roomId();
    const floor=target?{branch:target.branch,resultId:target.resultId,variant:target.variant}:null;
    const checkTarget=()=>{
      if(room!==roomId()||channel!==requireChannel(source)||target&&!controller.isCurrentFloor(target))
        throw Error('同步任务已离开原房间、脚本通道或楼层');
    };
    const job=async()=>{
      checkTarget();
      const {entry,blob}=await packScriptData(payload);
      const item={...entry,id:makeId(),channel,key,floor};
      checkTarget();
      await download.save(cacheId(),item,blob);
      checkTarget();
      if(controller.room){
        ready.set(item.hash,blob);
        const result=commit(item,controller.myId);
        return result;
      }
      const conn=guestLink();
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>stopPending(Error('房主未确认脚本数据，连接恢复后可重发')),uploadTimeout);
        pending={item,resolve,reject,timer,conn};
        if(!sendSafely(conn,withRoom('script-sync-offer',room,{item})))stopPending(Error('联机连接尚未恢复'));
      });
    };
    const done=sendQueue.then(job);
    sendQueue=done.catch(()=>{});
    return done;
  }

  function refreshWatches() {
    for(const source of sources.values())if(source.channel&&(controller.room||guestLink())){
      for(const watch of source.watches)if(watch.dirty)watch.flush();
    }
  }

  function watchState(source,key,read,observe,options={}) {
    const stateKey=shortText(key,100);
    if(typeof read!=='function'||typeof observe!=='function'||!stateKey)
      throw TypeError('共享状态需要名称、读取函数和变更订阅');
    const {role,messageId}=options;
    if(role!==undefined&&role!=='host'&&role!=='guest')throw TypeError('同步监听的端别需要是 host 或 guest');
    const watch={dirty:true,running:false,last:null,flush};
    const originalFloor=floorFor(messageId);
    let active=true;
    async function flush(){
      if(!active||watch.running||!source.channel||(role&&controller.mode!==role)||(!controller.room&&!guestLink()))return;
      if(originalFloor){
        if(originalFloor.roomId!==roomId()||!signedFloor(state(),originalFloor)){watch.release();return;}
        if(!controller.isCurrentFloor(originalFloor))return;
      }
      watch.running=true;watch.dirty=false;
      const original=roomId(),channel=source.channel;
      try {
        const payload=read();
        const signature=payload?.files?.length?null:JSON.stringify(payload);
        if(signature===null||watch.last!==signature){
          await publishData(source,payload,stateKey,originalFloor);
          if(active&&original===roomId()&&channel===source.channel)watch.last=signature;
        }
      } catch(error) {
        if(active&&original===roomId())console.warn('[咩咩联机大厅] 自动同步失败',error.message);
        if(active&&(!controller.room&&!guestLink()||originalFloor&&!controller.isCurrentFloor(originalFloor)))watch.dirty=true;
      } finally {
        watch.running=false;
        if(watch.dirty)queueMicrotask(flush);
      }
    }
    function changed(){watch.dirty=true;void flush();}
    source.watches.add(watch);
    let stop;
    const release=()=>{
      if(!active)return;
      active=false;
      source.watches.delete(watch);
      if(typeof stop==='function')stop();
    };
    watch.release=release;
    try{stop=observe(changed);}catch(error){release();throw error;}
    if(!active&&typeof stop==='function')stop();
    changed();
    return release;
  }

  async function register({scriptId,name,version}={}) {
    if(stopped)throw Error('联机大厅已停止');
    const definition=scriptId===undefined?null:controller.adapter.scriptDefinition?.(scriptId);
    if(scriptId!==undefined&&!definition)throw Error('找不到当前启用的酒馆助手脚本');
    const {script,scope}=definition??{};
    const title=shortText(name??script?.name,80);
    if(!title)throw TypeError('同步脚本需要显示名称');
    const fingerprint=script?await attachmentHash(new Blob([script.content])):null;
    if(stopped)throw Error('联机大厅已停止');
    if(sources.size>=channelLimit)throw Error('此页面的脚本同步通道已满');
    const id=makeId(),localKey=script?scope+':'+script.id:id;
    if([...sources.values()].some(source=>source.localKey===localKey))throw Error('这个本地脚本已登记到同步');
    const source={id,localKey,name:title,version:shortText(version,40),fingerprint,channel:null,watchers:new Set(),watches:new Set()};
    sources.set(id,source);
    refresh();
    return Object.freeze({
      get roomId(){return roomId()??null;},
      get role(){return source.channel?controller.mode:null;},
      get channelId(){return source.channel;},
      send(payload,{key,messageId}={}){
        const stateKey=key===undefined?null:shortText(key,100);
        if(stateKey==='')throw Error('共享状态名称不能为空');
        return publishData(source,payload,stateKey,floorFor(messageId));
      },
      watch:(key,read,observe,opts)=>watchState(source,key,read,observe,opts),
      subscribe(listener){
        if(typeof listener!=='function'||!sources.has(id))throw TypeError('同步订阅需要有效的脚本和回调');
        const watcher=freshListener(listener);
        source.watchers.add(watcher);scheduleDelivery();
        return ()=>source.watchers.delete(watcher);
      },
      release(){
        if(!sources.delete(id))return;
        for(const watch of source.watches)watch.release();
        source.watchers.clear();source.channel=null;
        refresh();
      },
    });
  }

  function scheduleDelivery() {
    if(deliveryTask){deliverAgain=true;return;}
    if(scheduled||stopped)return;
    scheduled=true;
    queueMicrotask(()=>{scheduled=false;void deliver();});
  }

  async function deliver() {
    if(deliveryTask||!currentRoomId||stopped)return;
    const id=cacheId(),task=deliveryTask={};
    try{
      const messages=controller.room?liveMessages():[...received.values()];
      const validIds=new Set(messages.map(row=>row.id));
      for(const source of sources.values())for(const watcher of source.watchers){
        for(const seen of watcher.seen)if(!validIds.has(seen))watcher.seen.delete(seen);
      }
      for(const item of messages){
        if(cacheId()!==id||stopped)return;
        if(item.sender===controller.myId||!signedFloor(state(),item.floor))continue;
        const source=[...sources.values()].find(row=>row.channel===item.channel);
        const watchers=[...(source?.watchers??[])].filter(watcher=>!watcher.seen.has(item.id));
        if(!watchers.length||(!controller.room&&download.status(item.hash)!=='ready'))continue;
        try {
          const blob=ready.get(item.hash)??await download.read(id,item);
          if(!blob)continue;
          if(cacheId()!==id||!signedFloor(state(),item.floor)||source.channel!==item.channel||
             !(controller.room?liveMessages().some(row=>row.id===item.id):received.has(item.id)))continue;
          for(const watcher of watchers)if(source.watchers.has(watcher)){
            const packet=await unpackScriptData(blob);
            if(cacheId()!==id||stopped||!signedFloor(state(),item.floor)||source.channel!==item.channel||
               !(controller.room?liveMessages().some(row=>row.id===item.id):received.has(item.id)))break;
            if(!source.watchers.has(watcher))continue;
            watcher.seen.add(item.id);
            try{
              const result=watcher.listener({...packet,id:item.id,key:item.key,sender:item.sender,message:item.floor});
              Promise.resolve(result).catch(error=>console.warn('[咩咩联机大厅] 脚本同步回调失败',error));
            }catch(error){console.warn('[咩咩联机大厅] 脚本同步回调失败',error);}
          }
        }catch(error){console.warn('[咩咩联机大厅] 无法读取扩展数据',error.message);}
      }
    }finally{
      if(deliveryTask===task)deliveryTask=null;
      if(deliverAgain){deliverAgain=false;scheduleDelivery();}
    }
  }

  function receiveOffer(conn,sender,offered) {
    const item=validItem(state(),offered)?safeItem(offered):null;
    const reply=(result,error)=>sendSafely(conn,withRoom('script-sync-result',roomId(),{requestId:offered?.id,result,error}));
    if(!validItem(state(),item)||!bound.get(conn)?.has(item.channel)||
       !directory.some(row=>row.id===item.channel)||uploads.has(conn)){
      reply(null,'脚本通道未配对、楼层已变更或已有发送任务');
      return;
    }
    const original=roomId();
    const receiver={item};
    const finish=async blob=>{
      if(uploads.get(conn)!==receiver||roomId()!==original||!availableOnHost(conn))return;
      try{
        await unpackScriptData(blob);
        if(uploads.get(conn)!==receiver||roomId()!==original||!availableOnHost(conn))return;
        ready.set(item.hash,blob);
        reply(commit(item,sender));
      }catch(error){
        if(roomId()===original&&uploads.get(conn)===receiver)reply(null,error.message);
      }finally{
        if(uploads.get(conn)===receiver)closeUpload(conn);
      }
    };
    receiver.exchange=exchange({prefix:uploadPrefix,connection:()=>conn,items:()=>uploads.get(conn)===receiver?[item]:[],
      onReady:(_entry,blob)=>void finish(blob),
      changed:()=>{
        if(receiver.exchange.status(item.hash)==='failed'&&uploads.get(conn)===receiver){
          reply(null,'脚本数据传输失败，房主未保存');
          closeUpload(conn);
        }
      },
    });
    receiver.timer=setTimeout(()=>{
      if(uploads.get(conn)===receiver){reply(null,'脚本数据上传超时');closeUpload(conn);}
    },uploadTimeout);
    uploads.set(conn,receiver);
    void receiver.exchange.pump();
  }

  function receiveHost(conn,message,sender) {
    if(typeof message?.type!=='string'||!message.type.startsWith('script-sync-'))return false;
    if(!availableOnHost(conn)|| (message.roomId!=null&&message.roomId!==roomId()))return true;
    switch(message.type){
      case 'script-sync-refresh': publish(conn);break;
      case 'script-sync-bind': {
        const allowed=new Set();
        if(Array.isArray(message.entries)&&message.entries.length<=channelLimit){
          for(const entry of message.entries){
            const channel=directory.find(row=>row.id===entry?.id);
            if(channel&&(entry.manual===true||channel.fingerprint&&channel.fingerprint===entry.fingerprint))allowed.add(channel.id);
          }
        }
        bound.set(conn,allowed);
        break;
      }
      case 'script-sync-offer':receiveOffer(conn,sender,message.item);break;
      case downloadPrefix+'-window':
        void download.sendWindow(conn,cacheId(),message,()=>availableOnHost(conn)).catch(()=>{});
        break;
      case uploadPrefix+'-chunk':
      case uploadPrefix+'-error':
        void uploads.get(conn)?.exchange.receive(message);
        break;
      case downloadPrefix+'-ready':{
        const hashes=new Set(liveMessages().map(row=>row.hash));
        if(!hashes.has(message.hash))break;
        const confirmed=new Set([...(receipts.get(conn)??[])].filter(hash=>hashes.has(hash)));
        if(confirmed.has(message.hash))break;
        confirmed.add(message.hash);receipts.set(conn,confirmed);ui();
        break;
      }
    }
    return true;
  }

  function receiveGuest(message) {
    if(typeof message?.type!=='string'||!message.type.startsWith('script-sync-'))return false;
    const conn=guestLink();
    if(!conn||(message.roomId!=null&&message.roomId!==roomId()))return true;
    switch(message.type){
      case 'script-sync-directory':
        if(!Array.isArray(message.entries)||message.entries.length>channelLimit)return true;
        directory=message.entries.filter((row,index,list)=>validSyncId(row?.id)&&shortText(row.name,80)===row.name
          &&typeof row.version==='string'&&row.version.length<=40&&(row.fingerprint===null||validSyncHash(row.fingerprint))
          &&list.findIndex(x=>x?.id===row.id)===index).map(directoryEntry);
        matchGuest(true);
        ui();
        break;
      case 'script-sync-index':{
        if(!Array.isArray(message.index)||message.index.length>journalLimit
          ||!message.index.every(row=>validSyncId(row?.id)&&validSyncHash(row.hash)))return true;
        const ids=new Set(message.index.map(row=>row.id));
        const removed=[];
        for(const [id,item] of received)if(!ids.has(id)){received.delete(id);removed.push(item.hash);}
        deleteUnused(cacheId(),removed,message.index);
        if(removed.length)void download.pump();
        break;
      }
      case 'script-sync-item':
        if(validItem(state(),message.item)&&typeof message.item.sender==='string'&&received.size<journalLimit){
          received.set(message.item.id,message.item);
          void download.pump();
          scheduleDelivery();
        }
        break;
      case downloadPrefix+'-chunk':
      case downloadPrefix+'-error':
        void download.receive(message);
        break;
      case uploadPrefix+'-window': {
        const task=pending;
        if(task)void upload.sendWindow(conn,cacheId(),message,()=>task===pending&&guestLink()===conn)
          .catch(error=>{if(task===pending)stopPending(error);});
        break;
      }
      case 'script-sync-result': {
        const task=pending;
        if(!task||task.item.id!==message.requestId)return true;
        if(message.error)stopPending(Error(shortText(message.error,120)));
        else {stopPending();task.resolve(message.result);}
        break;
      }
      case uploadPrefix+'-ready':
        break;
    }
    return true;
  }

  return {
    register,status,pair,refresh,publish,receiveGuest,receiveHost,
    peer(conn){peers.add(conn);},
    mapReady(){if(!controller.room)refresh();},
    syncView(){syncRoom();scheduleDelivery();refreshWatches();},
    chatChanged:refreshWatches,
    disconnected(conn){
      if(controller.room){closeUpload(conn);return;}
      if(pending?.conn===conn)stopPending(Error('联机已中断，房主尚未确认发送'));
      download.reset();
      guestBindings.clear();
    },
    restart(){
      stopPending(Error('连接已重新建立，请检查未确认的同步发送'));
      download.reset();guestBindings.clear();
    },
    close(){
      for(const conn of uploads.keys())closeUpload(conn);
      stopPending(Error('已经离开脚本同步房间'));
      peers=new WeakSet();bound=new WeakMap();published=new WeakMap();receipts=new WeakMap();uploads=new Map();
      syncRoom();
    },
    dispose(){
      stopped=true;
      for(const source of sources.values()){
        for(const watch of source.watches)watch.release();
        source.watchers.clear();
      }
      sources.clear();
    },
  };
}
