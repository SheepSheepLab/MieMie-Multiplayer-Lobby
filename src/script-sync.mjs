import {attachmentHash,attachmentChunkSize,attachmentWindowSize,createSharedAttachments} from './shared-attachments.mjs';
import {packScriptData,unpackScriptData,validScriptPacket,validSyncHash,validSyncId,validSyncKey,
  validRecipients,sameRecipients} from './script-sync-packet.mjs';
import {receiveSyncSnapshot,sendSyncSnapshot} from './script-sync-control.mjs';

export const scriptSyncProtocol=3;
const downloadPrefix='script-sync-download', uploadPrefix='script-sync-upload';
const empty={channels:[],messages:[]};
const afterCommit=(value,apply)=>value?.then?value.then(apply):apply(value);
const withRoom=(type,roomId,fields={})=>({type,roomId,...fields});
const makeId=()=>crypto.randomUUID();
// Match in original coordinates. Overlap is independent of registration
// order and joining text must not accidentally create another placeholder.
function readFloorText(text,sources,withOffsets){
  const spans=[];
  for(const source of sources)if(source.channel){
    for(const rule of source.placeholders)for(const match of text.matchAll(rule)){
      if(match[0])spans.push([match.index,match.index+match[0].length]);
    }
  }
  if(!spans.length&&!withOffsets)return text;
  const cuts=[];
  let result='',cursor=0;
  for(const [start,end] of spans.sort((a,b)=>a[0]-b[0])){
    if(end<=cursor)continue;
    if(start>cursor)result+=text.slice(cursor,start);
    cursor=end;
    if(withOffsets)cuts.push([result.length,cursor-result.length]);
  }
  result+=text.slice(cursor);
  if(!withOffsets)return result;
  // An end-of-sentence anchor stays before any placeholder at its boundary.
  return {text:result,sourceOffset(at){
    if(!Number.isSafeInteger(at)||at<0||at>result.length)return null;
    let left=0,right=cuts.length;
    while(left<right){
      const i=Math.floor((left+right)/2);
      if(cuts[i][0]<at)left=i+1;
      else right=i;
    }
    return at+(left?cuts[left-1][1]:0);
  }};
}
function roomChannelId(channels) {
  let id=makeId();
  while(channels.some(channel=>channel.id===id))id=makeId();
  return id;
}
// Only failures authored for peers may leave the host. Storage/decoder errors are local.
class SyncNotice extends Error {}
const stateKey=value=>typeof value==='string'?value.trim():'';
const freshListener=listener=>({listener,seen:new Set()});
// Seat aliases are resolved locally. Only stable room character IDs go on the wire.
const seatAlias=value=>typeof value==='string'&&/^(?:host|user[0-3])$/.test(value);
const visibleTo=(item,id)=>!Object.hasOwn(item,'recipients')||item.recipients.includes(id);
// Public broadcasts don't echo. An explicitly targeted role may also be the sender.
const deliverTo=(item,id)=>item.recipients?visibleTo(item,id):item.sender!==id;
const keyed=(a,b)=>a.channel===b.channel && a.sender===b.sender && a.key===b.key
  && sameRecipients(a.recipients,b.recipients)
  && a.floor?.resultId===b.floor?.resultId && a.floor?.variant===b.floor?.variant && a.floor?.branch===b.floor?.branch;

function signedFloor(state,floor) {
  return floor===null || (!!floor && floor.branch===(state.branch?.id??null)
    && state.results.some(row=>row.id===floor.resultId && (row.variant??0)===floor.variant));
}

function validDescriptor(item) {
  return validScriptPacket(item)&&validSyncId(item.id)&&validSyncId(item.channel)&&validRecipients(item);
}
function validItem(state,item) {
  return !!state&&validDescriptor(item)&&signedFloor(state,item.floor);
}

// Called only inside the same room change that confirms the original Tavern
// reply. Pending packets never enter a peer snapshot or a download index.
export function promotePreparedShares(state,prepared) {
  const sync=state.scriptSync;
  if(!prepared.shares?.length||!sync||prepared.shareRoom!==state.id||prepared.shareAttempt!==prepared.attempt)return;
  for(const item of prepared.shares){
    if(!validItem(state,item)||!validSyncKey(item.key)||!item.floor||
        item.floor.resultId!==prepared.result.id||item.floor.variant!==(prepared.result.variant??0)||
        item.sender!==state.players[0].id||!sync.channels.some(row=>row.id===item.channel)||
        item.recipients?.some(id=>!state.players.some(p=>p?.id===id)))continue;
    const list=item.recipients?(sync.directed??=[]):sync.messages;
    list.push(item);
  }
}

function directoryEntry(row) {
  return {id:row.id,name:row.name,version:row.version,fingerprint:row.fingerprint};
}
function safeItem(item) {
  const {id,channel,floor,type,bytes,hash}=item;
  return {id,channel,floor:floor?{branch:floor.branch,resultId:floor.resultId,variant:floor.variant}:null,type,bytes,hash,
    ...(item.recipients?{recipients:[...item.recipients]}:{})};
}

export function createScriptSync(controller) {
  const sources=new Map(), pairs=new Map(), received=new Map(), ready=new Map();
  let directory=[], guestBindings=new Map(), roomRef, currentRoomId, stopped=false;
  let peers=new WeakSet(), bound=new WeakMap(), published=new WeakMap(), receipts=new WeakMap(), uploads=new Map();
  let directedPeers=new WeakSet(), hostSupportsRecipients=null, currentAddress;
  let snapshots=new WeakMap(), snapshotSequence=0, downloadIndex=new Map();
  let uploadFailure;
  const held=new Set();
  let pending, deliveryTask, deliverAgain=false, scheduled=false, sendQueue=Promise.resolve();
  const state=()=>controller.room?.state??controller.view;
  const records=()=>controller.room?.state.scriptSync??empty;
  const myAddress=()=>controller.myId;
  const recipientsAvailable=()=>!!controller.room||hostSupportsRecipients===true;
  const currentRecipients=ids=>ids.every(id=>state()?.players?.some(p=>p&&p.id===id));
  const players=()=>state()?.players?.filter(Boolean).map(p=>({
    id:p.id,seat:p.seat,name:p.name,online:p.online,
  }))??[];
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

  function sendSnapshot(conn,type,field,rows){
    const advertise=type==='script-sync-directory'&&directedPeers.has(conn);
    return sendSyncSnapshot(message=>sendSafely(conn,advertise?{...message,scriptSyncRecipients:1}:message),
      {type,roomId:roomId(),sequence:++snapshotSequence},field,rows);
  }

  function receiveSnapshot(conn,message,field,validRow){
    if(message.roomId===roomId())return receiveSyncSnapshot(snapshots,conn,message,field,validRow);
  }

  // Old V2 hosts only read "messages". Keep directed records out of that
  // public journal, including when an older build reopens the same save.
  let lastRecords, ordered;
  function storedMessages(){
    const sync=records();
    if(!sync.directed?.length)return sync.messages;
    if(lastRecords!==sync){
      lastRecords=sync;
      ordered=sync.messages.concat(sync.directed.filter(row=>row?.recipients&&validRecipients(row)))
        .sort((a,b)=>(a.sequence??0)-(b.sequence??0));
    }
    return ordered;
  }
  const liveMessages=()=>storedMessages().filter(row=>signedFloor(state(),row.floor));
  const exchange=({prefix,connection,items,onReady,onProgress,changed=()=>{}})=>createSharedAttachments({
    store,view:()=>cacheId()?{id:cacheId()}:null,connection,entries:items,validate:validScriptPacket,prefix,onReady,onProgress,changed,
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
    upload.releaseSender(task.conn);
    if(error)task.reject(error);
  }

  function closeUpload(conn) {
    const task=uploads.get(conn);
    if(!task)return;
    task.exchange.reset(true);
    uploads.delete(conn);
  }

  function syncRoom() {
    const id=state()?.id;
    const actor=myAddress();
    if (id && id===currentRoomId && roomRef===controller.room && currentAddress===actor) return;
    if (!id&&!currentRoomId) return;
    currentRoomId=id;
    currentAddress=actor;
    lastRecords=ordered=undefined;
    hostSupportsRecipients=null;
    published=new WeakMap();receipts=new WeakMap();
    roomRef=controller.room;
    uploadFailure=undefined;
    directory=[];
    snapshots=new WeakMap();downloadIndex.clear();
    guestBindings.clear();pairs.clear();received.clear();ready.clear();
    for(const source of sources.values()){
      source.channel=null;
      for(const watch of source.watches){watch.last=null;watch.dirty=true;watch.targets=null;}
      for(const watcher of source.watchers){watcher.seen.clear();watcher.presentation?.reset();}
      for(const member of source.roster)member.last=null;
    }
    flushHeld(true);
    stopPending(Error('脚本同步房间已经切换'));
    for(const conn of uploads.keys())closeUpload(conn);
    download.reset(true);upload.reset(true);
  }

  function mutateRoom(room,change,attachment){
    return controller.commitRoom?controller.commitRoom(room,change,undefined,undefined,attachment):change();
  }
  function defineHostChannels(room) {
    const hasChannel=(row,source)=>row.localKey===source.localKey&&row.fingerprint===source.fingerprint;
    const assign=()=>{
      const channels=records().channels;
      const active=[];
      for(const source of sources.values()){
        const row=channels.find(entry=>hasChannel(entry,source));
        source.channel=row?.id??null;
        if(row)active.push(directoryEntry({...row,name:source.name,version:source.version}));
      }
      directory=active;
    };
    const existing=records().channels;
    if([...sources.values()].every(source=>existing.some(row=>hasChannel(row,source))))return assign();
    return afterCommit(mutateRoom(room,()=>{
      const previous=records().channels,channels=[...previous];
      for(const source of sources.values()){
        if(channels.some(row=>hasChannel(row,source)))continue;
        channels.push({id:roomChannelId(channels),localKey:source.localKey,fingerprint:source.fingerprint,
          name:source.name,version:source.version});
      }
      if(channels.length!==previous.length)room.change(s=>{s.scriptSync={...records(),channels};});
    }),()=>{if(controller.room===room)assign();});
  }

  function availableOnHost(conn) {
    return peers.has(conn) && controller.connections.has(conn) && conn.open
      && (!controller.mapWire||controller.installedPlayers.has(conn));
  }

  function peerAddress(conn) {
    if(directedPeers.has(conn))return controller.connections.get(conn);
  }

  // A packet hash is not permission to fetch it. Recheck the active binding
  // before each read and chunk, including queued windows on a replaced link.
  function allowedDownload(conn,hash) {
    const snapshot=published.get(conn);
    return availableOnHost(conn)&&snapshot?.hashes.has(hash)&&snapshot.viewer===peerAddress(conn);
  }

  function publish(forceConn) {
    syncRoom();
    flushHeld();
    if(!currentRoomId||!controller.room || state().phase==='ended')return;
    const room=controller.room;
    const sent=afterCommit(defineHostChannels(room),()=>{if(controller.room===room)publishHostDirectory(forceConn);});
    if(sent?.then)void sent.catch(error=>console.warn('[咩咩联机大厅] 无法保存脚本通道',error.message));
  }
  function publishHostDirectory(forceConn){
    const all=liveMessages(),directed=!!records().directed?.length;
    const directorySignature=JSON.stringify(directory);
    const describe=messages=>({messages,index:messages.map(({id,hash})=>({id,hash})),
      signature:messages.map(row=>row.id).join(',')});
    const shared=directed?null:describe(all);
    for(const conn of controller.connections.keys()){
      if(!availableOnHost(conn))continue;
      const viewer=peerAddress(conn), prior=published.get(conn);
      const last=forceConn===true||conn===forceConn||prior?.viewer!==viewer?null:prior;
      if(last?.directory!==directorySignature&&!sendSnapshot(conn,'script-sync-directory','entries',directory))continue;
      const {messages,index,signature}=shared??describe(all.filter(item=>visibleTo(item,viewer)));
      if(last?.index!==signature){
        if(!sendSnapshot(conn,'script-sync-index','index',index))continue;
        const newItems=messages.filter(item=>!last?.ids.has(item.id)).map(item=>withRoom('script-sync-item',roomId(),{
          item:{...safeItem(item),sender:item.sender,
            ...(!item.keyInPacket?{key:item.key}:{})},
        }));
        if(!newItems.every(message=>sendSafely(conn,message)))continue;
        published.set(conn,{viewer,directory:directorySignature,index:signature,
          ids:new Set(index.map(row=>row.id)),hashes:new Set(index.map(row=>row.hash))});
      }else{
        last.directory=directorySignature;
      }
    }
    scheduleDelivery();
    refreshWatches();
  }

  function matchGuest(force=false) {
    const active=new Map();
    const previous=new Map([...sources.values()].map(source=>[source.id,source.channel]));
    const reserved=new Set(directory.map(entry=>pairs.get(entry.id)));
    const byFingerprint=new Map(), frequency=new Map();
    for(const source of sources.values()){
      source.channel=null;
      if(source.fingerprint)byFingerprint.set(source.fingerprint,
        byFingerprint.has(source.fingerprint)?null:source);
    }
    for(const {fingerprint} of directory)frequency.set(fingerprint,(frequency.get(fingerprint)??0)+1);
    for(const entry of directory){
      const selected=sources.get(pairs.get(entry.id));
      const match=byFingerprint.get(entry.fingerprint);
      const source=selected??(match&&frequency.get(entry.fingerprint)===1&&!reserved.has(match.id)?match:null);
      if(!source||source.channel)continue;
      source.channel=entry.id;
      if(previous.get(source.id)!==entry.id){
        for(const watch of source.watches){watch.last=null;watch.dirty=true;watch.targets=null;}
      }
      active.set(entry.id,{id:entry.id,manual:!!selected,fingerprint:source.fingerprint});
    }
    for(const source of sources.values()){
      if(source.channel===previous.get(source.id))continue;
      for(const watcher of source.watchers)if(watcher.presentation){
        watcher.seen.clear();watcher.presentation.reset();
      }
    }
    const conn=guestLink();
    if(conn&&(force||JSON.stringify([...active])!==JSON.stringify([...guestBindings]))){
      if(sendSnapshot(conn,'script-sync-bind','entries',[...active.values()]))guestBindings=active;
    }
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
    const messages=controller.room?liveMessages():[];
    const entries=controller.room?directory.map(channel=>{
      const latest=messages.findLast(item=>item.channel===channel.id);
      if(!latest)return channel;
      const links=[...controller.connections].filter(([conn,id])=>availableOnHost(conn)
        &&visibleTo(latest,peerAddress(conn))&&deliverTo(latest,id));
      if(!links.length)return channel;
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
    const target=controller.captureFloor(messageId,true);
    if(!target)throw Error('请选择当前联机对话中的楼层');
    return target;
  }

  function deleteUnused(id,hashes,retained) {
    if(typeof mapStore()?.remove!=='function')return;
    const used=new Set(retained.map(item=>item.hash));
    if(id===cacheId())for(const row of controller.room?.state.nativePrepared?.shares??[])used.add(row.hash);
    for(const hash of new Set(hashes))if(!used.has(hash)){
      if(ready.get(hash)&&cacheId()===id)ready.delete(hash);
      if(cacheId()===id)download.forget(hash);
      void mapStore().remove('attachment:'+id+':'+hash).catch(()=>{});
    }
  }

  async function commit(item,blob,sender,current,target,attachment) {
    const room=controller.room;
    if(!room)throw new SyncNotice('脚本同步房间已离开');
    const result=await mutateRoom(room,()=>{
      // The receipt may have arrived while encoding or waiting for another save.
      const staging=!!attachment&&awaitingFloor(target);
      if(!current()||!(staging?validDescriptor(item):validItem(state(),item))||
         !validSyncKey(item.key)||!directory.some(row=>row.id===item.channel))
        throw new SyncNotice('脚本同步通道或楼层已失效');
      if(item.recipients&&!currentRecipients(item.recipients))throw new SyncNotice('同步接收者已变更，请重新选择');
      const messages=staging?(state().nativePrepared.shares??[]):liveMessages();
      const stored=staging?null:storedMessages();
      if(messages.some(row=>row.id===item.id))return {id:item.id,changed:false};
      const saved={...safeItem(item),sender,key:item.key,keyInPacket:true,sequence:room.state.revision+1};
      const previous=item.key===null?null:messages.find(row=>keyed(row,saved));
      if(previous?.hash===item.hash)return {id:previous.id,changed:false};
      const next=[...messages.filter(row=>row!==previous),saved];
      if(staging){
        room.change(s=>Object.assign(s.nativePrepared,{shareRoom:s.id,shareAttempt:target.preparedAttempt,shares:next}));
        return {id:saved.id,changed:true,staged:true};
      }
      room.change(s=>{
        const sync=records();
        s.scriptSync=sync.directed?.length||item.recipients
          ?{...sync,messages:next.filter(row=>!row.recipients),directed:next.filter(row=>row.recipients)}
          :{...sync,messages:next};
      });
      return {id:saved.id,changed:true,discarded:stored.map(row=>row.hash)};
    },attachment);
    if(result.changed&&!result.staged&&controller.room===room){
      ready.set(item.hash,blob);
      deleteUnused(cacheId(),result.discarded,liveMessages());
      publish();
    }
    return {id:result.id,changed:result.changed};
  }

  function resolveRecipients(target) {
    if(target===undefined)return;
    if(!recipientsAvailable())throw Error('当前房主未启用定向同步，未发送数据');
    const ids=[...new Set(target.map(value=>seatAlias(value)
      ?state()?.players?.[value==='host'?0:Number(value.slice(4))]?.id:value))].sort();
    if(!validRecipients({recipients:ids})||!currentRecipients(ids))throw Error('同步接收者已变更，请重新选择');
    return ids;
  }

  // A plug-in can finish before Tavern acknowledges the exact reply it saved.
  // Durable hosts stage them with that attempt. In-memory rooms defer the
  // job outside the queue so an unrelated floor never waits on a receipt.
  function awaitingFloor(target) {
    if(!target?.preparedAttempt||target.role!=='host'||controller.mode!=='host'||target.room!==controller.room)return false;
    const s=state(),p=s?.nativePrepared;
    return p?.attempt===target.preparedAttempt&&s.attemptId===p.attempt&&s.id===target.roomId&&
      (s.branch?.id??null)===target.branch&&s.phase!=='ended'&&s.operation?.kind!=='branch'&&
      p.result.id===target.resultId&&(p.result.variant??0)===target.variant;
  }
  function flushHeld(cancel=false) {
    for(const task of held){
      const valid=!cancel&&sources.has(task.source.id);
      if(valid&&awaitingFloor(task.target))continue;
      held.delete(task);
      if(valid&&controller.isCurrentFloor(task.target))task.resolve(task.enqueue());
      else task.reject(Error('同步任务已离开原房间、脚本通道或楼层'));
    }
  }

  function publishData(source,payload,key,target,audience) {
    const channel=requireChannel(source);
    const room=roomId(),sender=myAddress(),recipients=resolveRecipients(audience);
    const floor=target?{branch:target.branch,resultId:target.resultId,variant:target.variant}:null;
    const canStage=()=>{
      if(!controller.hostPersistence||!awaitingFloor(target)||controller.closed)return false;
      const binding=controller.chatBinding();
      return !!binding&&controller.adapter.matchesChat?.(binding)!==false;
    };
    const checkTarget=()=>{
      if(room!==roomId()||sender!==myAddress()||channel!==requireChannel(source)||
         target&&!controller.isCurrentFloor(target)&&!canStage())
        throw Error('同步任务已离开原房间、脚本通道或楼层');
      if(recipients&&(!recipientsAvailable()||!currentRecipients(recipients)))throw Error('同步接收者已变更，请重新选择');
    };
    const job=async()=>{
      checkTarget();
      const {entry,blob}=await packScriptData(payload,key,recipients);
      const item={...entry,id:makeId(),channel,floor,...(recipients?{recipients}:{})};
      checkTarget();
      if(canStage()){
        const attachment={hash:item.hash,bytes:await blob.arrayBuffer()};
        checkTarget();
        return commit({...item,key},blob,sender,()=>{checkTarget();return true;},target,attachment);
      }
      await download.save(cacheId(),item,blob);
      checkTarget();
      if(controller.room){
        return commit({...item,key},blob,controller.myId,()=>{checkTarget();return true;});
      }
      const conn=guestLink();
      return new Promise((resolve,reject)=>{
        pending={item,resolve,reject,conn,room,lastWindow:-attachmentWindowSize,transferId:null};
        if(!sendSafely(conn,withRoom('script-sync-offer',room,{item})))stopPending(Error('联机连接尚未恢复'));
      });
    };
    const enqueue=()=>{
      const done=sendQueue.then(job);
      sendQueue=done.catch(()=>{});
      return done;
    };
    if(controller.hostPersistence||!awaitingFloor(target))return enqueue();
    return new Promise((resolve,reject)=>held.add({source,target,enqueue,resolve,reject}));
  }

  function refreshWatches() {
    for(const source of sources.values())if(source.channel&&(controller.room||guestLink())){
      for(const watch of source.watches)if(watch.dirty)watch.flush();
    }
  }

  function watchState(source,key,read,observe,options={},audience) {
    const watchKey=stateKey(key);
    if(typeof read!=='function'||typeof observe!=='function'||!watchKey)
      throw TypeError('共享状态需要名称、读取函数和变更订阅');
    const {role,messageId}=options;
    if(role!==undefined&&role!=='host'&&role!=='guest')throw TypeError('同步监听的端别需要是 host 或 guest');
    const watch={dirty:true,running:false,last:null,flush};
    const originalFloor=floorFor(messageId);
    let active=true;
    async function flush(){
      if(!active||watch.running||!source.channel||(role&&controller.mode!==role)||(!controller.room&&!guestLink()))return;
      // A reconnect can install the room view before the host's capabilities.
      if(audience&&!controller.room&&hostSupportsRecipients===null)return;
      // A watch can be installed before the intended seat is occupied.
      // Wait for the next roster change, then pin the first resolved roles.
      if(audience&&!watch.targets&&audience.some(value=>seatAlias(value)
        &&!state()?.players?.[value==='host'?0:Number(value.slice(4))]))return;
      if(originalFloor){
        if(awaitingFloor(originalFloor))return;
        if(originalFloor.roomId!==roomId()||!signedFloor(state(),originalFloor)){watch.release();return;}
        if(!controller.isCurrentFloor(originalFloor))return;
      }
      watch.running=true;watch.dirty=false;
      const original=roomId(),channel=source.channel;
      try {
        if(audience)watch.targets??=resolveRecipients(audience);
        const payload=read();
        const signature=payload?.files?.length?null:JSON.stringify(payload);
        if(signature===null||watch.last!==signature){
          await publishData(source,payload,watchKey,originalFloor,watch.targets??undefined);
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

  function publisher(source,audience) {
    return Object.freeze({
      send(payload,{key,messageId}={}){
        const authorKey=key===undefined?null:stateKey(key);
        if(authorKey==='')throw Error('共享状态名称不能为空');
        return publishData(source,payload,authorKey,floorFor(messageId),audience);
      },
      watch:(key,read,observe,opts)=>watchState(source,key,read,observe,opts,audience),
    });
  }

  async function register({scriptId,name,version}={}) {
    if(stopped)throw Error('联机大厅已停止');
    const definition=scriptId===undefined?null:controller.adapter.scriptDefinition?.(scriptId);
    if(scriptId!==undefined&&!definition)throw Error('找不到当前启用的酒馆助手脚本');
    const {script,scope}=definition??{};
    const title=stateKey(name??script?.name);
    if(!title)throw TypeError('同步脚本需要显示名称');
    const fingerprint=script?await attachmentHash(new Blob([script.content])):null;
    if(stopped)throw Error('联机大厅已停止');
    const id=makeId(),localKey=script?scope+':'+script.id:id;
    if([...sources.values()].some(source=>source.localKey===localKey))throw Error('这个本地脚本已登记到同步');
    const source={id,localKey,name:title,version:stateKey(version),fingerprint,channel:null,
      watchers:new Set(),watches:new Set(),roster:new Set(),placeholders:new Set()};
    sources.set(id,source);
    refresh();
    return Object.freeze({
      get roomId(){return roomId()??null;},
      get role(){return source.channel?controller.mode:null;},
      get channelId(){return source.channel;},
      get supportsRecipients(){return !!source.channel&&recipientsAvailable();},
      get players(){return players();},
      get myId(){return roomId()?controller.myId??null:null;},
      ...publisher(source),
      to(target){
        const ids=Array.isArray(target)?[...target]:[target];
        if(!ids.length||![...ids].every(id=>validSyncId(id)||seatAlias(id)))throw TypeError('请指定有效的同步接收者');
        return publisher(source,ids);
      },
      onPlayersChange(listener){
        if(typeof listener!=='function'||!sources.has(id))throw TypeError('成员订阅需要有效的脚本和回调');
        const entry={listener,last:null};
        source.roster.add(entry);scheduleDelivery();
        return ()=>source.roster.delete(entry);
      },
      // Declarative, local only. A reader never passes a floor (or any of
      // its private fragments) to another extension to obtain plain text.
      declareFloorPlaceholders(pattern){
        if(!sources.has(id))throw TypeError('需要有效的本地脚本');
        const expr=Object.getOwnPropertyDescriptor(RegExp.prototype,'source').get.call(pattern);
        const flags=pattern.flags;
        const rule=new RegExp(expr,flags.includes('g')?flags:flags+'g');
        source.placeholders.add(rule);
        return ()=>source.placeholders.delete(rule);
      },
      readFloorText(text,{withOffsets=false}={}){
        if(typeof text!=='string')throw TypeError('需要楼层文本');
        const active=source.channel&&roomId()&&sources.has(id);
        return readFloorText(text,active?sources.values():[],withOffsets);
      },
      // Rendering is an optional local subscription. Never transmit render
      // functions, DOM, a viewer's text, or files from a different channel.
      presentFloor(project){
        if(typeof project!=='function'||!sources.has(id))throw TypeError('楼层排版需要有效的脚本和回调');
        if(!controller.adapter.presentFloor)throw Error('当前客户端未提供楼层排版');
        const presentation=controller.adapter.presentFloor(project,()=>source.channel&&controller.mode==='guest'&&roomId()?
          {roomId:roomId(),hostId:state()?.players?.[0]?.id}:null);
        const watcher={...freshListener(presentation.receive),presentation};
        source.watchers.add(watcher);scheduleDelivery();
        return ()=>{if(source.watchers.delete(watcher))presentation.release();};
      },
      subscribe(listener){
        if(typeof listener!=='function'||!sources.has(id))throw TypeError('同步订阅需要有效的脚本和回调');
        const watcher=freshListener(listener);
        source.watchers.add(watcher);scheduleDelivery();
        return ()=>source.watchers.delete(watcher);
      },
      release(){
        if(!sources.delete(id))return;
        flushHeld();
        for(const watch of source.watches)watch.release();
        for(const watcher of source.watchers)watcher.presentation?.release();
        source.watchers.clear();source.roster.clear();source.placeholders.clear();source.channel=null;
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

  function notifyPlayers() {
    if(!recipientsAvailable())return;
    let list;
    for(const source of sources.values()){
      if(!source.channel||!source.roster.size)continue;
      list??=Object.freeze(players().map(Object.freeze));
      const signature=JSON.stringify([source.channel,list]);
      for(const entry of [...source.roster]){
        if(!source.roster.has(entry)||entry.last===signature)continue;
        entry.last=signature;
        try{
          Promise.resolve(entry.listener(list)).catch(error=>console.warn('[咩咩联机大厅] 成员订阅失败',error));
        }catch(error){console.warn('[咩咩联机大厅] 成员订阅失败',error);}
      }
    }
  }

  async function deliver() {
    if(deliveryTask||!currentRoomId||stopped)return;
    const id=cacheId(),viewer=myAddress(),task=deliveryTask={};
    try{
      notifyPlayers();
      if(!currentRoomId||stopped)return;
      const messages=controller.room?liveMessages():[...received.values()];
      const validIds=new Set(messages.map(row=>row.id));
      for(const source of sources.values())for(const watcher of source.watchers){
        for(const seen of watcher.seen){
          const item=watcher.presentation&&received.get(seen);
          if(!validIds.has(seen)||watcher.presentation&&(!item||item.channel!==source.channel||
              !deliverTo(item,viewer)||!signedFloor(state(),item.floor))){
            watcher.seen.delete(seen);
            watcher.presentation?.forget(seen);
          }
        }
      }
      for(const item of messages){
        if(cacheId()!==id||viewer!==myAddress()||stopped)return;
        if(!deliverTo(item,viewer)||!signedFloor(state(),item.floor))continue;
        const source=[...sources.values()].find(row=>row.channel===item.channel);
        const watchers=[...(source?.watchers??[])].filter(watcher=>!watcher.seen.has(item.id)
          &&(!watcher.presentation||item.floor&&controller.mode==='guest'));
        if(!watchers.length||(!controller.room&&download.status(item.hash)!=='ready'))continue;
        try {
          const blob=ready.get(item.hash)??await download.read(id,item);
          if(!blob)continue;
          if(cacheId()!==id||viewer!==myAddress()||!signedFloor(state(),item.floor)||source.channel!==item.channel||
             !(controller.room?liveMessages().some(row=>row.id===item.id):received.has(item.id)))continue;
          for(const watcher of watchers)if(source.watchers.has(watcher)){
            const packet=await unpackScriptData(blob);
            if(cacheId()!==id||viewer!==myAddress()||stopped||!sameRecipients(packet.recipients,item.recipients)
               ||!signedFloor(state(),item.floor)||source.channel!==item.channel||
               !(controller.room?liveMessages().some(row=>row.id===item.id):received.has(item.id)))break;
            if(!source.watchers.has(watcher))continue;
            watcher.seen.add(item.id);
            try{
              const key=Object.hasOwn(packet,'key')?packet.key:item.key??null;
              const result=watcher.listener({...packet,id:item.id,key,sender:item.sender,message:item.floor});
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
    if(item?.recipients&&(!directedPeers.has(conn)||!currentRecipients(item.recipients))){
      reply(null,'同步接收者已变更或当前连接未启用定向同步');
      return;
    }
    if(!validItem(state(),item)||!bound.get(conn)?.has(item.channel)||
       !directory.some(row=>row.id===item.channel)||uploads.has(conn)){
      reply(null,'脚本通道未配对、楼层已变更或已有发送任务');
      return;
    }
    const original=roomId(),room=controller.room;
    const receiver={item};
    const current=()=>uploads.get(conn)===receiver&&controller.room===room&&roomId()===original
      &&availableOnHost(conn)&&controller.connections.get(conn)===sender;
    const authorized=()=>current()&&bound.get(conn)?.has(item.channel);
    const finish=async blob=>{
      if(!current())return;
      let saving=false,refresh=false;
      try{
        const packet=await unpackScriptData(blob);
        if(!Object.hasOwn(packet,'key'))throw new SyncNotice('脚本数据缺少共享状态标识');
        if(!sameRecipients(packet.recipients,item.recipients))throw new SyncNotice('脚本数据接收者与发送声明不符');
        if(!current())return;
        saving=true;
        const result=await commit({...item,key:packet.key},blob,sender,authorized);
        if(!current())return;
        reply(result);
        if(uploadFailure?.sender===sender&&uploadFailure.channel===item.channel){
          const prior=uploadFailure;
          uploadFailure=undefined;
          if(controller.error===prior.text){controller.error='';refresh=true;}
        }
      }catch(error){
        if(!current())return;
        if(error instanceof SyncNotice){reply(null,error.message);return;}
        if(!saving){reply(null,'脚本数据无法解析，请检查同步数据和文件格式。');return;}
        reply(null,'房主暂时无法确认脚本数据是否已保存，请先核对同步状态，避免重复发送。');
        const text='脚本同步保存未确认。'+(error?.message||'请检查本机存储。');
        uploadFailure={sender,channel:item.channel,text};
        controller.error=text;
        refresh=true;
      }finally{
        if(uploads.get(conn)===receiver)closeUpload(conn);
        if(refresh)controller.emit();
      }
    };
    receiver.exchange=exchange({prefix:uploadPrefix,connection:()=>current()?conn:null,items:()=>current()?[item]:[],
      onReady:(_entry,blob)=>void finish(blob),
      changed:()=>{
        if(receiver.exchange.status(item.hash)==='failed'&&uploads.get(conn)===receiver){
          reply(null,'脚本数据传输失败，房主未保存');
          closeUpload(conn);
        }
      },
    });
    uploads.set(conn,receiver);
    void receiver.exchange.pump();
  }

  function receiveHost(conn,message,sender) {
    if(typeof message?.type!=='string'||!message.type.startsWith('script-sync-'))return false;
    if(!availableOnHost(conn)||controller.connections.get(conn)!==sender||
       (message.roomId!=null&&message.roomId!==roomId()))return true;
    switch(message.type){
      case 'script-sync-refresh': publish(conn);break;
      case 'script-sync-bind': {
        const entries=receiveSnapshot(conn,message,'entries',row=>validSyncId(row?.id)
          &&typeof row.manual==='boolean'&&(row.fingerprint===null||validSyncHash(row.fingerprint)));
        if(!entries)break;
        const channels=new Map(directory.map(row=>[row.id,row]));
        const allowed=new Set();
        for(const entry of entries){
          const channel=channels.get(entry.id);
          if(channel&&(entry.manual||channel.fingerprint&&channel.fingerprint===entry.fingerprint))allowed.add(channel.id);
        }
        bound.set(conn,allowed);
        break;
      }
      case 'script-sync-offer':receiveOffer(conn,sender,message.item);break;
      case downloadPrefix+'-window':
        if(allowedDownload(conn,message.hash))
          void download.sendWindow(conn,cacheId(),message,()=>allowedDownload(conn,message.hash)).catch(()=>{});
        break;
      case uploadPrefix+'-chunk':
      case uploadPrefix+'-error':
        void uploads.get(conn)?.exchange.receive(message);
        break;
      case downloadPrefix+'-ready':{
        if(!allowedDownload(conn,message.hash))break;
        const hashes=published.get(conn).hashes;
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
      case 'script-sync-directory':{
        const entries=receiveSnapshot(conn,message,'entries',row=>validSyncId(row?.id)&&typeof row.name==='string'&&stateKey(row.name)===row.name
          &&typeof row.version==='string'&&(row.fingerprint===null||validSyncHash(row.fingerprint)));
        if(!entries)break;
        const channels=new Map(entries.map(row=>[row.id,directoryEntry(row)]));
        if(channels.size!==entries.length)break;
        hostSupportsRecipients=message.scriptSyncRecipients===1;
        directory=[...channels.values()];
        matchGuest(true);
        ui();
        break;
      }
      case 'script-sync-index':{
        const index=receiveSnapshot(conn,message,'index',row=>validSyncId(row?.id)&&validSyncHash(row.hash));
        if(!index)break;
        const nextIndex=new Map(index.map(row=>[row.id,row.hash]));
        if(nextIndex.size!==index.length)break;
        downloadIndex=nextIndex;
        const removed=[];
        for(const [id,item] of received)if(downloadIndex.get(id)!==item.hash){received.delete(id);removed.push(item.hash);}
        deleteUnused(cacheId(),removed,index);
        // A re-roll can remove the final attachment without sending a new item.
        if(removed.length){scheduleDelivery();void download.pump();}
        break;
      }
      case 'script-sync-item':{
        const item=message.item;
        if(validItem(state(),item)&&visibleTo(item,controller.myId)&&downloadIndex.get(item.id)===item.hash&&typeof item.sender==='string'
           &&(item.key===undefined||validSyncKey(item.key))){
          received.set(item.id,{...safeItem(item),sender:item.sender,key:item.key});
          void download.pump();
          scheduleDelivery();
        }
        break;
      }
      case downloadPrefix+'-chunk':
      case downloadPrefix+'-error':
        void download.receive(message);
        break;
      case uploadPrefix+'-window': {
        const task=pending;
        const current=()=>task&&task===pending&&task.room===roomId()&&task.conn===conn&&guestLink()===conn;
        const {start,hash,transferId}=message;
        if(!current()||hash!==task.item.hash||!validSyncId(transferId)
           ||task.transferId&&task.transferId!==transferId)break;
        if(start===task.lastWindow+attachmentWindowSize&&start*attachmentChunkSize<task.item.bytes){
          task.lastWindow=start;
          task.transferId=transferId;
        }else if(!task.transferId||start!==task.lastWindow)break;
        void upload.sendWindow(conn,cacheId(),message,current)
          .catch(error=>{if(current())stopPending(error);});
        break;
      }
      case 'script-sync-result': {
        const task=pending;
        if(!task||task.item.id!==message.requestId)return true;
        if(message.error)stopPending(Error(typeof message.error==='string'?message.error:'房主无法确认本次脚本同步。'));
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
    peer(conn,directed=false){
      peers.add(conn);
      if(directed)directedPeers.add(conn);else directedPeers.delete(conn);
    },
    mapReady(){if(!controller.room)refresh();},
    syncView(){syncRoom();scheduleDelivery();refreshWatches();},
    chatChanged:refreshWatches,
    disconnected(conn){
      snapshots.delete(conn);
      download.releaseSender(conn);
      if(controller.room){
        published.delete(conn);receipts.delete(conn);bound.delete(conn);
        peers.delete(conn);directedPeers.delete(conn);closeUpload(conn);return;
      }
      hostSupportsRecipients=null;
      if(pending?.conn===conn)stopPending(Error('联机已中断，房主尚未确认发送'));
      download.reset();
      guestBindings.clear();
    },
    restart(){
      stopPending(Error('连接已重新建立，请检查未确认的同步发送'));
      hostSupportsRecipients=null;
      download.reset();guestBindings.clear();
    },
    close(){
      flushHeld(true);
      for(const conn of uploads.keys())closeUpload(conn);
      stopPending(Error('已经离开脚本同步房间'));
      peers=new WeakSet();directedPeers=new WeakSet();bound=new WeakMap();published=new WeakMap();receipts=new WeakMap();uploads=new Map();
      syncRoom();
    },
    dispose(){
      stopped=true;
      flushHeld(true);
      stopPending(Error('脚本同步已停用'));
      for(const conn of uploads.keys())closeUpload(conn);
      download.reset(true);upload.reset(true);
      for(const source of sources.values()){
        for(const watch of source.watches)watch.release();
        for(const watcher of source.watchers)watcher.presentation?.release();
        source.watchers.clear();source.roster.clear();source.placeholders.clear();
      }
      sources.clear();
    },
  };
}
