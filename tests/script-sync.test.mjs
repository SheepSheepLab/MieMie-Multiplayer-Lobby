import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {attachmentHash} from '../src/shared-attachments.mjs';
import {Room} from '../src/room.mjs';
import {createScriptSync,scriptSyncProtocol} from '../src/script-sync.mjs';
import {Controller} from '../src/controller.mjs';
import {packScriptData,unpackScriptData} from '../src/script-sync-packet.mjs';
import {validateIncoming} from '../src/transport.mjs';

const definition=(content,name='同名工具')=>({
  scope:'global',script:{id:crypto.randomUUID(),name,content},
});
function client(mode,room,script,id=mode) {
  const cached=new Map(),definitions=[script].filter(Boolean);
  const app={mode,room:mode==='host'?room:null,view:structuredClone(room.state),connected:true,closed:false,
    myId:id,connections:new Map(),
    adapter:{
      scriptDefinition:id=>definitions.find(item=>item.script.id===id),
      mapStore:{
        get:async key=>cached.get(key),put:async (key,value)=>cached.set(key,value),
        remove:async key=>cached.delete(key),
      },
    },
    captureFloor:id=>id===4?{roomId:room.state.id,branch:null,resultId:'floor',variant:0}:null,
    isCurrentFloor:target=>room.state.id===target.roomId&&(room.state.branch?.id??null)===target.branch
      &&room.state.results.some(row=>row.id===target.resultId&&row.variant===target.variant),
    emit(){},
  };
  app.sync=createScriptSync(app);
  app.sync.syncView();
  return {app,definitions,cached};
}
function connect(host,guest,inspect=()=>true,directed=true) {
  let errors=[];
  function send(work){setImmediate(()=>{
    try{work();}catch(error){errors.push(error);}
  });}
  function deliver(role,message,receive){
    send(()=>{
      if(role==='guest')validateIncoming(message,true);
      if(inspect(role,message))receive(structuredClone(message));
    });
  }
  const h={open:true,send:message=>deliver('host',message,value=>g.open&&guest.sync.receiveGuest(value))};
  const g={open:true,send:message=>deliver('guest',message,value=>h.open&&host.sync.receiveHost(h,value,guest.myId))};
  host.connections.set(h,guest.myId);guest.seatedConnection=g;
  host.sync.peer(h,directed);
  host.sync.publish(true);
  return {errors,hostConnection:h,close(){
    h.open=g.open=false;host.connections.delete(h);
    host.sync.disconnected(h);guest.sync.disconnected(g);
  }};
}
async function until(check, attempts=160) {
  for(let i=0;i<attempts;i++){
    if(check())return;
    await sleep(10);
  }
  assert.ok(check(),'timed out waiting for script synchronization');
}
const roomForTest=()=>new Room({id:'test-room',revision:0,phase:'host-action',results:[{id:'floor',variant:0}]});

test('V2 packets keep author-defined JSON and arbitrary file bytes',async()=>{
  const name='录像'.repeat(100)+'.webm',type='video/webm; note='+'x'.repeat(181);
  const file=new File([Uint8Array.of(3,2,1)],name,{type});
  const {entry,blob}=await packScriptData({data:{字幕:['开场'],time:0},files:[file]});
  assert.equal(blob.size,entry.bytes);
  const packet=await unpackScriptData(blob);
  assert.deepEqual(packet.data,{字幕:['开场'],time:0});
  assert.equal(packet.files[0].name,name);
  assert.equal(packet.files[0].type,type);
  assert.deepEqual(new Uint8Array(await packet.files[0].arrayBuffer()),Uint8Array.of(3,2,1));
  await assert.rejects(packScriptData({data:{callback(){}}}),/JSON/);
});

test('host assigns a room ID, guests send, selected state updates and reconnect receives only the latest value',async()=>{
  const room=roomForTest();
  const h=definition('same source'),g=definition('same source');
  const h2=definition('same source');
  const host=client('host',room,h).app,guest=client('guest',room,g).app;
  const anotherGuest=client('guest',room,h2,'second-guest').app;
  const channelName='完整的第三方脚本名称'.repeat(8000)+'末尾';
  const channelVersion='1.0.0+'+'release'.repeat(8);
  const source=await host.sync.register({scriptId:h.script.id,name:channelName,version:channelVersion});
  const remote=await guest.sync.register({scriptId:g.script.id});
  const another=await anotherGuest.sync.register({scriptId:h2.script.id});
  try{
    const history=[],received=[],relayed=[];
    remote.subscribe(event=>history.push(event));
    source.subscribe(event=>received.push(event));
    another.subscribe(event=>relayed.push(event));
    const link=connect(host,guest),otherLink=connect(host,anotherGuest);
    await until(()=>another.channelId===source.channelId&&!!another.channelId);
    await until(()=>remote.channelId===source.channelId&&!!remote.channelId);
    const receivedChannel=guest.sync.status().directory.find(row=>row.id===source.channelId);
    assert.equal(receivedChannel.name,channelName);
    assert.equal(receivedChannel.version,channelVersion);
    assert.notEqual(source.channelId,h.script.id);
    const file=new File([new Uint8Array(42000).fill(7)],'clip.mp4',{type:'video/mp4'});
    await remote.send({data:{origin:'来宾'},files:[file]},{messageId:4});
    await until(()=>received.length===1&&relayed.length===1);
    assert.equal(relayed[0].id,received[0].id);
    assert.equal(received[0].sender,'guest');
    assert.equal(received[0].message.resultId,'floor');
    assert.deepEqual(new Uint8Array(await received[0].files[0].arrayBuffer()),new Uint8Array(42000).fill(7));

    let current='初稿',signal;
    const release=source.watch('body',()=>({data:current}),changed=>{signal=changed;},{role:'host'});
    remote.watch('body',()=>assert.fail('A guest must not publish a host-owned value'),()=>{},{role:'host'});
    await until(()=>history[0]?.data==='初稿');
    current='润色稿';signal();
    await until(()=>history[1]?.data==='润色稿');
    signal();
    host.sync.refresh();guest.sync.refresh();
    await sleep(50);
    assert.deepEqual(history.map(row=>row.data),['初稿','润色稿']);
    assert.equal(room.state.scriptSync.messages.filter(item=>item.key==='body').length,1);
    assert.deepEqual(link.errors,[]);
    link.close();
    current='重连时收到的版本';signal();
    await until(()=>room.state.scriptSync.messages.at(-1).id!==history[1].id);
    const reconnect=connect(host,guest);
    await until(()=>history.at(-1).data==='重连时收到的版本');
    assert.equal(history.length,3);
    await until(()=>roleReceipt(host,source).sent===2);
    assert.deepEqual(relayed.filter(row=>row.key==='body').map(row=>row.data),['初稿','润色稿','重连时收到的版本']);
    assert.deepEqual(otherLink.errors,[]);
    otherLink.close();
    assert.deepEqual(reconnect.errors,[]);
    reconnect.close();
    release();
  }finally{
    for(const app of [host,guest,anotherGuest]){app.sync.dispose();app.sync.close();}
  }
});

const roleReceipt=(app,source)=>app.sync.status().directory.find(row=>row.id===source.channelId).receipt;

test('identical names and duplicate copies do not cause ambiguous scripts to share a channel automatically',async()=>{
  const room=roomForTest();
  const h=definition('host copy'),h2=definition('another extension');
  const g=definition('host copy'),g2=definition('host copy');
  const left=client('host',room,h),right=client('guest',room,g);
  left.definitions.push(h2);right.definitions.push(g2);
  const first=await left.app.sync.register({scriptId:h.script.id});
  const second=await left.app.sync.register({scriptId:h2.script.id});
  const candidate=await right.app.sync.register({scriptId:g.script.id});
  const duplicate=await right.app.sync.register({scriptId:g2.script.id});
  const link=connect(left.app,right.app);
  try{
    await until(()=>right.app.sync.status().directory.length===2);
    assert.notEqual(first.channelId,second.channelId);
    assert.equal(candidate.channelId,null);
    assert.equal(duplicate.channelId,null);
    const selected=right.app.sync.status().local[0].id;
    right.app.sync.pair(first.channelId,selected);
    assert.equal(candidate.channelId,first.channelId);
    assert.equal(duplicate.channelId,null);
    assert.deepEqual(link.errors,[]);
  }finally{link.close();left.app.sync.dispose();right.app.sync.dispose();left.app.sync.close();right.app.sync.close();}
});


test('floor watches survive local reindexing and pause while viewing another chat',async()=>{
  const room=roomForTest(),h=definition('floor source'),g=definition('floor source');
  room.state.results.push({id:'other-floor',variant:0});
  const host=client('host',room,h).app,guest=client('guest',room,g).app;
  const source=await host.sync.register({scriptId:h.script.id}),remote=await guest.sync.register({scriptId:g.script.id});
  const link=connect(host,guest),history=[];
  const original=host.captureFloor(4),valid=host.isCurrentFloor;
  let current='初稿',changed,linked=true,unsubscribed=false,reads=0;
  host.isCurrentFloor=target=>linked&&valid(target);
  remote.subscribe(envelope=>history.push(envelope));
  try{
    await until(()=>remote.channelId===source.channelId);
    source.watch('body',()=>{reads++;return {data:current};},notify=>{
      changed=notify;
      return ()=>{unsubscribed=true;};
    },{messageId:4,role:'host'});
    await until(()=>history.length===1);
    assert.equal(history[0].message.resultId,original.resultId);

    host.captureFloor=id=>id===4?{...original,resultId:'other-floor'}:null;
    linked=false;
    current='切走时的变更';
    changed();
    assert.equal(reads,1);
    assert.equal(history.length,1);

    linked=true;
    host.sync.chatChanged();
    await until(()=>history.length===2);
    assert.equal(history[1].message.resultId,original.resultId);
    assert.equal(history[1].data,current);
    assert.equal(room.state.scriptSync.messages.length,1);

    room.state.results[0].variant++;
    host.sync.publish();
    current='过期候选';
    changed();
    assert.equal(unsubscribed,true);
    assert.equal(reads,2);
    assert.deepEqual(link.errors,[]);
  }finally{
    link.close();
    for(const app of [host,guest]){app.sync.dispose();app.sync.close();}
  }
});

test('V2 binary packets round-trip nine files, a wide UTF-8 header and a large verified payload',async()=>{
  const data={value:'字'.repeat(22000)};
  const files=Array.from({length:9},(_,i)=>new File([
    new Uint8Array(i===8?16*1024*1024:1).fill(i),
  ],`file-${i}.bin`,{type:'application/octet-stream'}));
  const {blob,entry}=await packScriptData({data,files});
  const header=new DataView(await blob.slice(0,4).arrayBuffer()).getUint32(0);
  assert.ok(header>64*1024);
  assert.ok(blob.size>16*1024*1024);
  assert.equal(entry.bytes,blob.size);
  const packet=await unpackScriptData(blob);
  assert.deepEqual(packet.data,data);
  assert.equal(packet.files.length,files.length);
  assert.equal(packet.files.at(-1).size,files.at(-1).size);
  assert.equal(entry.hash,await attachmentHash(blob));
  assert.equal(await attachmentHash(packet.files.at(-1)),await attachmentHash(files.at(-1)));
});

test('V2 binary packets still reject broken header encoding, incorrect file lengths and trailing bytes',async()=>{
  const packetFrom=meta=>{
    const header=new TextEncoder().encode(JSON.stringify(meta));
    const length=new Uint8Array(4);
    new DataView(length.buffer).setUint32(0,header.byteLength);
    return new Blob([length,header]);
  };
  const {blob}=await packScriptData({data:'old encoding'});
  await assert.rejects(unpackScriptData(new Blob([blob,Uint8Array.of(0)])),/未声明/);
  await assert.rejects(unpackScriptData(packetFrom({files:[{name:'x',type:'',size:1}]})),/文件描述/);
  await assert.rejects(unpackScriptData(new Blob([Uint8Array.of(0,0,0,12,0,0)])),/头无效/);
  await assert.rejects(unpackScriptData(new Blob([Uint8Array.of(0,0,0,2,128,128)])),TypeError);
});

test('V2 retains 25 paired channels, 97+ records and the complete guest state keys beyond the control envelope',async()=>{
  const room=roomForTest(),h=definition('matching count source'),g=definition('matching count source');
  const host=client('host',room,h),guest=client('guest',room,g);
  const source=await host.app.sync.register({scriptId:h.script.id});
  const remote=await guest.app.sync.register({scriptId:g.script.id});
  const stop=()=>{host.app.sync.dispose();guest.app.sync.dispose();};
  try{
    for(let i=1;i<25;i++){
      const a=definition(`extension ${i}`),b=definition(`extension ${i}`);
      host.definitions.push(a);guest.definitions.push(b);
      await host.app.sync.register({scriptId:a.script.id});
      await guest.app.sync.register({scriptId:b.script.id});
    }
    const fromGuest=[],fromHost=[];
    source.subscribe(row=>fromGuest.push(row));
    remote.subscribe(row=>fromHost.push(row));
    const link=connect(host.app,guest.app);
    try{
      await until(()=>guest.app.sync.status().local.filter(row=>row.channel).length===25);
      for(let i=0;i<97;i++)await source.send({data:i});
      await until(()=>fromHost.length===97);
      const prefix='甲'.repeat(70000);
      const keys=[prefix+'一',prefix+'二'];
      for(const key of keys)await remote.send({data:'两份同内容'},{key,messageId:4});
      await until(()=>fromGuest.length===2);
      assert.deepEqual(fromGuest.map(row=>row.key),keys);
      const journal=room.state.scriptSync.messages;
      assert.equal(journal.length,99);
      assert.equal(journal[0].key,null);
      assert.deepEqual(journal.slice(-2).map(row=>row.key),keys);
      await remote.send({data:'同一键更新'},{key:keys[0],messageId:4});
      await until(()=>fromGuest.length===3);
      assert.equal(room.state.scriptSync.messages.length,99);
      assert.equal(fromGuest.at(-1).key,keys[0]);
      assert.deepEqual(link.errors,[]);
    }finally{link.close();}
  }finally{stop();}
});

test('V2 journal preserves older cached data beyond the previous cumulative byte allowance',async()=>{
  const room=roomForTest(),h=definition('cumulative source'),g=definition('cumulative source');
  const host=client('host',room,h),guest=client('guest',room,g);
  const initial=await packScriptData({data:'legacy state',files:[new Blob([new Uint8Array(15*1024*1024)],{type:'application/octet-stream'})]});
  const source=await host.app.sync.register({scriptId:h.script.id});
  const remote=await guest.app.sync.register({scriptId:g.script.id});
  const cacheKey='attachment:script-v2:'+room.state.id+':'+initial.entry.hash;
  host.cached.set(cacheKey,await initial.blob.arrayBuffer());
  // Re-use a single valid cached Blob from a saved room. Logical bytes and physical cache space differ.
  const previous=Array.from({length:9},(_,i)=>({...initial.entry,id:crypto.randomUUID(),channel:source.channelId,
    key:'legacy-'+i,floor:null,sender:'host'}));
  room.state.scriptSync.messages=previous;
  const received=[];
  remote.subscribe(row=>received.push(row));
  guest.cached.set(cacheKey,host.cached.get(cacheKey));
  const link=connect(host.app,guest.app);
  try{
    await until(()=>received.length===9);
    assert.equal(received[0].key,'legacy-0');
    await source.send({data:'new retained value'},{key:'new'});
    await until(()=>received.length===10);
    assert.equal(room.state.scriptSync.messages[0].id,previous[0].id);
    assert.ok(room.state.scriptSync.messages.reduce((sum,item)=>sum+item.bytes,0)>128*1024*1024);
    assert.equal(host.cached.has(cacheKey),true);
    assert.equal(guest.cached.has(cacheKey),true);
    assert.deepEqual(link.errors,[]);
  }finally{link.close();host.app.sync.dispose();guest.app.sync.dispose();}
});

test('V2 control snapshots split beyond 70000 and refresh incomplete directory, bindings and index atomically',async()=>{
  const room=roomForTest(),host=client('host',room,null),guest=client('guest',room,null);
  host.app.room=null;
  const handles=[];
  try{
    for(let i=0;i<560;i++){
      const h=definition(`matching script ${i}`,'表'.repeat(80)),g={...h,script:{...h.script,id:crypto.randomUUID()}};
      host.definitions.push(h);guest.definitions.push(g);
      handles.push([await host.app.sync.register({scriptId:h.script.id,version:'v'.repeat(40)}),
        await guest.app.sync.register({scriptId:g.script.id,version:'v'.repeat(40)})]);
    }
    host.app.room=room;
    host.app.sync.syncView();
    host.app.sync.publish();
    const tail=handles.at(-1);
    const cached=await packScriptData({data:'legacy index'});
    const cacheKey='attachment:script-v2:'+room.state.id+':'+cached.entry.hash;
    host.cached.set(cacheKey,await cached.blob.arrayBuffer());
    guest.cached.set(cacheKey,host.cached.get(cacheKey));
    room.state.scriptSync.messages=Array.from({length:660},(_,i)=>({...cached.entry,id:crypto.randomUUID(),
      channel:tail[0].channelId,key:'legacy-index-'+i,floor:null,sender:'host'}));
    const inbox=[],control={},drop=new Set(['script-sync-directory','script-sync-bind','script-sync-index']);
    tail[1].subscribe(row=>inbox.push(row));
    const link=connect(host.app,guest.app,(_role,message)=>{
      if(!['script-sync-directory','script-sync-bind','script-sync-index'].includes(message.type))return true;
      (control[message.type]??=[]).push(message);
      if(message.part===1&&drop.delete(message.type))return false;
      return true;
    });
    try{
      await until(()=>!drop.has('script-sync-directory')&&!drop.has('script-sync-index'));
      assert.equal(guest.app.sync.status().directory.length,0);
      assert.equal(inbox.length,0);
      guest.app.sync.refresh();
      await until(()=>tail[1].channelId===tail[0].channelId&&inbox.length===660&&!drop.size);
      await assert.rejects(tail[1].send({data:'partial binding'}),/未配对/);
      guest.app.sync.refresh();
      await until(()=>control['script-sync-bind'].filter(row=>row.done).length>=2);
      await tail[1].send({data:'complete binding'});
      assert.equal(room.state.scriptSync.messages.length,661);
      assert.deepEqual(link.errors,[]);
      for(const type of ['script-sync-directory','script-sync-bind','script-sync-index'])
        assert.ok(control[type].some(message=>message.part>0));
    }finally{link.close();}
  }finally{host.app.sync.dispose();guest.app.sync.dispose();}
});

test('V2 upload confirms only the complete authorized bytes and releases cancelled uploads safely',async()=>{
  const room=roomForTest(),h=definition('upload checks'),g=definition('upload checks');
  const host=client('host',room,h),guest=client('guest',room,g);
  await host.app.sync.register({scriptId:h.script.id});
  const remote=await guest.app.sync.register({scriptId:g.script.id});
  const write=host.app.adapter.mapStore.put;
  let writes=0,mode='hash',disconnect,closed=false;
  host.app.adapter.mapStore.put=async (key,value)=>{
    writes++;
    if(mode==='quota')throw new DOMException('模拟配额写入失败','QuotaExceededError');
    if(mode==='stale-floor')room.state.results[0].variant++;
    return write(key,value);
  };
  const connectForTest=()=>connect(host.app,guest.app,(role,message)=>{
    if(role==='guest'&&message.type==='script-sync-offer'&&mode==='length')message.item.bytes++;
    if(role==='guest'&&message.type==='script-sync-upload-chunk'&&message.index===0){
      if(mode==='hash')message.data=(message.data[0]==='A'?'B':'A')+message.data.slice(1);
      if(mode==='disconnect'){closed=true;disconnect();return false;}
    }
    return true;
  });
  let link=connectForTest();disconnect=()=>link.close();
  try{
    await until(()=>!!remote.channelId);
    await assert.rejects(remote.send({data:'bad hash'}),/传输失败/);
    mode='length';
    await assert.rejects(remote.send({data:'wrong bytes'}),/传输失败/);
    assert.equal(writes,0);
    mode='quota';
    await assert.rejects(remote.send({data:'quota error'}),/房主未保存/);
    assert.equal(room.state.scriptSync.messages.length,0);
    mode='stale-floor';
    await assert.rejects(remote.send({data:'expired floor'},{messageId:4}),/楼层已失效/);
    assert.equal(room.state.scriptSync.messages.length,0);
    mode='disconnect';
    await assert.rejects(remote.send({data:'closed connection'}),/联机已中断/);
    assert.equal(closed,true);
    assert.equal(room.state.scriptSync.messages.length,0);
    assert.deepEqual(link.errors,[]);
    mode='retry';
    link=connectForTest();
    await until(()=>!!remote.channelId&&guest.app.sync.status().directory.length>0);
    // Reconnect queues its serialized binding and refresh before the next upload starts.
    guest.app.sync.refresh();
    const result=await remote.send({data:'after reconnect'});
    assert.equal(room.state.scriptSync.messages.length,1);
    assert.equal(room.state.scriptSync.messages[0].id,result.id);
    assert.deepEqual(link.errors,[]);
  }finally{link.close();host.app.sync.dispose();guest.app.sync.dispose();}
});

test('an older V2 wire capability can still join the room without enabling segmented sync',async()=>{
  const room=Room.create({name:'房主'},'host','同版能力验收');
  const host=new Controller({getItem:()=>null,setItem(){}},{});
  Object.assign(host,{room,myId:room.state.players[0].id,mode:'host',connected:true});
  host.broadcast=()=>host.scriptSync.publish();
  const token='t'.repeat(32);
  const connectWith=capability=>{
    const messages=[];
    const conn={open:true,close(){this.open=false;},send(frame){messages.push(frame);}};
    host.receive(conn,{type:'join',expectedRoom:room.state.id,token,profile:{name:'来宾'},
      scriptSyncProtocol:capability});
    return {conn,messages};
  };
  try{
    await host.scriptSync.register({name:'测试通道'});
    const previous=connectWith(2);
    assert.ok(host.connections.get(previous.conn));
    host.sendState(previous.conn,host.connections.get(previous.conn));
    assert.ok(previous.messages.some(row=>row.type==='state'));
    assert.ok(previous.messages.every(row=>!row.type.startsWith('script-sync-')));
    const current=connectWith(scriptSyncProtocol);
    assert.equal(previous.conn.open,false);
    assert.ok(current.messages.some(row=>row.type==='script-sync-directory'&&row.done===true));
  }finally{host.scriptSync.dispose();}
});

test('V2 guest upload relays the large multifile binary packet and confirms its stored hash',async()=>{
  const room=roomForTest(),h=definition('large packet'),g=definition('large packet'),twin=definition('large packet');
  const host=client('host',room,h),guest=client('guest',room,g),other=client('guest',room,twin,'another');
  const source=await host.app.sync.register({scriptId:h.script.id});
  const remote=await guest.app.sync.register({scriptId:g.script.id});
  const watcher=await other.app.sync.register({scriptId:twin.script.id});
  const received=[],relayed=[];
  source.subscribe(packet=>received.push(packet));
  watcher.subscribe(packet=>relayed.push(packet));
  const incoming=connect(host.app,guest.app),outgoing=connect(host.app,other.app);
  try{
    await until(()=>!!remote.channelId&&!!watcher.channelId);
    const files=Array.from({length:9},(_,i)=>new File([
      new Uint8Array(i===8?16*1024*1024:1).fill(i),
    ],`room-${i}.bin`,{type:'application/octet-stream'}));
    const data='字'.repeat(22000),key='multifile fixture';
    const result=await remote.send({data,files},{key,messageId:4});
    await until(()=>received.length&&relayed.length,4000);
    const [entry]=room.state.scriptSync.messages;
    assert.equal(entry.id,result.id);
    assert.ok(entry.bytes>16*1024*1024);
    const storedKey='attachment:script-v2:'+room.state.id+':'+entry.hash;
    for(const cache of [host.cached,guest.cached,other.cached]){
      const stored=cache.get(storedKey);
      assert.equal(stored.byteLength,entry.bytes);
      assert.equal(await attachmentHash(new Blob([stored])),entry.hash);
    }
    for(const packet of [received[0],relayed[0]]){
      assert.equal(packet.id,result.id);
      assert.equal(packet.key,key);
      assert.equal(packet.data,data);
      assert.equal(packet.files.length,9);
      assert.equal(await attachmentHash(packet.files.at(-1)),await attachmentHash(files.at(-1)));
    }
    assert.deepEqual([...incoming.errors,...outgoing.errors],[]);
  }finally{
    incoming.close();outgoing.close();
    for(const app of [host.app,guest.app,other.app])app.sync.dispose();
  }
});

test('V2 completes a bound upload progressing past the former 120-second total deadline',async t=>{
  const room=roomForTest(),h=definition('clock source'),g=definition('clock source');
  const host=client('host',room,h),guest=client('guest',room,g);
  await host.app.sync.register({scriptId:h.script.id});
  const remote=await guest.app.sync.register({scriptId:g.script.id});
  const held=[],windows=[],replies=[];
  let defer=false;
  const link=connect(host.app,guest.app,(role,message)=>{
    if(!defer)return true;
    if(role==='host'&&message.type==='script-sync-upload-window')windows.push(message.start);
    if(role==='host'&&message.type==='script-sync-result')replies.push(message);
    if(role==='guest'&&message.type==='script-sync-upload-chunk'){held.push(message);return false;}
    return true;
  });
  async function settleHeld(){
    for(let i=0;held.length<4&&i<2048;i++)await new Promise(setImmediate);
    assert.equal(held.length,4);
  }
  try{
    await until(()=>!!remote.channelId);
    t.mock.timers.enable({apis:['setTimeout']});
    defer=true;
    let failure;
    const sent=remote.send({files:[new Blob([new Uint8Array(8*4*8192-512)])]});
    void sent.catch(error=>{failure=error;});
    for(let round=1;round<=8;round++){
      await settleHeld();
      t.mock.timers.tick(20000);
      await new Promise(setImmediate);
      assert.equal(failure,undefined);
      assert.equal(replies.length,0);
      for(const frame of held.splice(0))host.app.sync.receiveHost(link.hostConnection,frame,guest.app.myId);
    }
    assert.deepEqual(windows,[0,4,8,12,16,20,24,28]);
    const result=await sent;
    assert.equal(room.state.scriptSync.messages[0].id,result.id);
    assert.equal(replies[0]?.error,undefined);
    assert.deepEqual(link.errors,[]);
  }finally{
    t.mock.timers.reset();
    link.close();host.app.sync.dispose();guest.app.sync.dispose();
  }
});

test('V2 permits slow offers and paused uploads, rejects forged windows and releases on real disconnect',async t=>{
  const room=roomForTest(),h=definition('idle upload'),g=definition('idle upload');
  const host=client('host',room,h),guest=client('guest',room,g);
  await host.app.sync.register({scriptId:h.script.id});
  const remote=await guest.app.sync.register({scriptId:g.script.id});
  let launch=false,offer,validWindow,chunks=0,hold=true;
  const delayed=[];
  const link=connect(host.app,guest.app,(role,message)=>{
    if(role==='guest'&&message.type==='script-sync-offer'){offer=message;return launch;}
    if(role==='host'&&message.type==='script-sync-upload-window')validWindow=message;
    if(role==='guest'&&message.type==='script-sync-upload-chunk'){chunks++;if(hold){delayed.push(message);return false;}}
    return true;
  });
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(setImmediate);};
  async function scheduled(check) {
    for(let i=0;!check()&&i<2048;i++)await new Promise(setImmediate);
    assert.ok(check());
  }
  try{
    await until(()=>!!remote.channelId);
    t.mock.timers.enable({apis:['setTimeout']});
    const unaccepted=remote.send({data:'unaccepted'});
    let failure;
    void unaccepted.catch(error=>{failure=error;});
    await scheduled(()=>offer);
    await tick(100000);
    const fake={type:'script-sync-upload-window',roomId:room.state.id,hash:offer.item.hash,transferId:crypto.randomUUID()};
    guest.app.sync.receiveGuest({...fake,roomId:'another-room',start:0});
    guest.app.sync.receiveGuest({...fake,hash:'0'.repeat(64),start:0});
    guest.app.sync.receiveGuest({...fake,start:4});
    await tick(81000);
    assert.equal(failure,undefined);
    assert.equal(chunks,0);
    assert.equal(room.state.scriptSync?.messages?.length??0,0);
    launch=true;
    hold=false;
    host.app.sync.receiveHost(link.hostConnection,offer,guest.app.myId);
    const first=await unaccepted;
    assert.equal(room.state.scriptSync.messages[0].id,first.id);

    chunks=0;
    hold=true;
    const slow=remote.send({files:[new Blob([new Uint8Array(70000)])]});
    void slow.catch(error=>{failure=error;});
    await scheduled(()=>chunks===4);
    const acceptedChunks=chunks;
    await tick(20000);
    guest.app.sync.receiveGuest({...validWindow,transferId:crypto.randomUUID(),start:4});
    guest.app.sync.receiveGuest({...validWindow,start:8});
    await tick(161000);
    assert.equal(failure,undefined);
    assert.equal(chunks,acceptedChunks);
    assert.equal(room.state.scriptSync.messages.length,1);
    hold=false;
    for(const frame of delayed.splice(0))host.app.sync.receiveHost(link.hostConnection,frame,guest.app.myId);
    const second=await slow;
    assert.deepEqual(room.state.scriptSync.messages.map(item=>item.id),[first.id,second.id]);
    launch=false;offer=null;
    const interrupted=remote.send({data:'disconnect'});
    await scheduled(()=>offer);
    link.close();
    await assert.rejects(interrupted,/中断/);
    assert.equal(room.state.scriptSync.messages.length,2);
    assert.deepEqual(link.errors,[]);
  }finally{t.mock.timers.reset();link.close();host.app.sync.dispose();guest.app.sync.dispose();}
});

test('V2 a verified old upload cannot commit after its receiver switches rooms',async()=>{
  const original=roomForTest(),h=definition('room transfer'),g=definition('room transfer');
  const host=client('host',original,h),guest=client('guest',original,g);
  await host.app.sync.register({scriptId:h.script.id});
  const remote=await guest.app.sync.register({scriptId:g.script.id});
  const next=new Room({id:'next-room',revision:0,phase:'host-action',results:[]});
  const link=connect(host.app,guest.app);
  let attempted=false;
  const write=host.app.adapter.mapStore.put;
  host.app.adapter.mapStore.put=async (key,value)=>{
    attempted=true;
    host.app.room=next;
    host.app.sync.syncView();
    guest.app.view=structuredClone(next.state);
    guest.app.sync.syncView();
    return write(key,value);
  };
  try{
    await until(()=>!!remote.channelId);
    await assert.rejects(remote.send({data:'received as the old room left'}),/房间已经切换/);
    assert.equal(attempted,true);
    assert.equal(original.state.scriptSync.messages.length,0);
    assert.equal(next.state.scriptSync?.messages.length??0,0);
    assert.deepEqual(link.errors,[]);
  }finally{link.close();host.app.sync.dispose();guest.app.sync.dispose();}
});

test('V2 upload keeps private storage errors on the host, and the same connection can send again',async()=>{
  const room=roomForTest(),h=definition('save reports'),g=definition('save reports');
  const host=client('host',room,h),guest=client('guest',room,g);
  await host.app.sync.register({scriptId:h.script.id});
  const remote=await guest.app.sync.register({scriptId:g.script.id});
  const frames=[];
  const link=connect(host.app,guest.app,(role,msg)=>{
    if(role==='host')frames.push(structuredClone(msg));
    return true;
  });
  try{
    await until(()=>!!remote.channelId);
    const secret='SYNTHETIC_HOST_ONLY_'+ '本机存储错误'.repeat(85);
    const app=host.app;
    app.commitRoom=Controller.prototype.commitRoom;
    app.hostPersistence={revision:room.state.revision,tail:Promise.resolve(),abort:new AbortController()};
    app.library={saveHost:async()=>{throw Error(secret);}};
    await assert.rejects(remote.send({data:'only once'}),err=>{
      assert.doesNotMatch(err.message,/SYNTHETIC_HOST_ONLY/);
      assert.match(err.message,/房主.*确认.*保存/);
      return true;
    });
    assert.ok(app.error.includes(secret));
    assert.doesNotMatch(JSON.stringify(frames),/SYNTHETIC_HOST_ONLY/);
    assert.equal(room.state.scriptSync.messages.length,0);
    let saves=0;
    app.library.saveHost=async()=>{saves++};
    const receipt=await remote.send({data:'retry after checking'});
    assert.equal(saves,1);
    assert.equal(room.state.scriptSync.messages.length,1);
    assert.equal(receipt.id,room.state.scriptSync.messages[0].id);
    assert.equal(app.error,'');
    assert.deepEqual(link.errors,[]);
  }finally{link.close();host.app.sync.dispose();guest.app.sync.dispose();}
});

test('V2 guest receives an entire public explanation including details after the former 120 character cutoff',async()=>{
  const room=roomForTest(),h=definition('public reports'),g=definition('public reports');
  const host=client('host',room,h),guest=client('guest',room,g);
  await host.app.sync.register({scriptId:h.script.id});
  const remote=await guest.app.sync.register({scriptId:g.script.id});
  const explanation='同步说明'.repeat(50)+'。请检查目标楼层。';
  const link=connect(host.app,guest.app,(role,msg)=>{
    if(role==='host'&&msg.type==='script-sync-result')msg.error=explanation;
    return true;
  });
  try{
    await until(()=>!!remote.channelId);
    await assert.rejects(remote.send({data:'test delivery'}),{message:explanation});
    assert.deepEqual(link.errors,[]);
  }finally{link.close();host.app.sync.dispose();guest.app.sync.dispose();}
});

async function directedRoom(t) {
  const room=Room.create({name:'房主'},'host-token','同步中心');
  for(const name of ['甲','乙','丙'])room.join({name},name+'-token');
  const nodes=[],connections=[];
  t.after(()=>{
    for(const link of connections){link.close();assert.deepEqual(link.errors,[]);}
    for(const node of nodes)node.app.sync.dispose();
  });
  async function add(seat,intercept=()=>true,directed=true){
    const script=definition('same third-party extension');
    const node=client(seat?'guest':'host',room,script,room.state.players[seat].id);
    nodes.push(node);
    const {app}=node;
    if(seat){app.view=room.view(app.myId);app.sync.syncView();}
    const channel=await app.sync.register({scriptId:script.script.id});
    const inbox=[],wire=[];
    channel.subscribe(msg=>inbox.push(msg));
    if(seat){
      node.link=connect(nodes[0].app,app,(role,frame)=>{
        if(role==='host')wire.push(structuredClone(frame));
        return intercept(role,frame);
      },directed);
      connections.push(node.link);
      await until(()=>channel.channelId===nodes[0].channel.channelId&&!!channel.channelId);
    }
    return Object.assign(node,{channel,inbox,wire,values:()=>inbox.map(row=>row.data)});
  }
  const host=await add(0);
  return {room,host,add};
}

test('V2 direct, group, host-only and public deliveries use distinct state and file permissions',async t=>{
  const {room,host,add}=await directedRoom(t);
  const a=await add(1),b=await add(2),c=await add(3);
  const [h,one,two,three]=host.channel.players.map(p=>p.id);
  assert.equal(one,a.channel.myId);
  assert.deepEqual(a.channel.players,host.channel.players);
  assert.deepEqual(Object.keys(a.channel.players[0]).sort(),['id','name','online','seat']);
  assert.equal(a.channel.supportsRecipients,true);
  const key='same key',file=new File([new Uint8Array(98000).fill(37)],'only-a.ogg',{type:'audio/ogg'});
  const audience=[one],first=host.channel.to(audience);
  audience[0]=two;
  const sent=await first.send({data:'甲的',files:[file]},{key});
  await until(()=>a.inbox.length===1&&roleReceipt(host.app,host.channel)?.sent===1);
  assert.deepEqual(roleReceipt(host.app,host.channel),{total:1,sent:1});
  assert.deepEqual(a.inbox[0].recipients,[one]);
  assert.equal(a.inbox[0].id,sent.id);
  assert.equal(a.inbox[0].files[0].name,file.name);
  assert.equal(await attachmentHash(a.inbox[0].files[0]),await attachmentHash(file));
  const [secret]=room.state.scriptSync.directed;
  assert.equal(room.state.scriptSync.messages.length,0);
  assert.ok(!JSON.stringify(room.view(b.app.myId)).includes(secret.hash));
  for(const other of [b,c]){
    const before=other.wire.length;
    const send=msg=>host.app.sync.receiveHost(other.link.hostConnection,msg,other.app.myId);
    send({type:'script-sync-download-window',hash:secret.hash,start:0,transferId:crypto.randomUUID()});
    send({type:'script-sync-download-ready',hash:secret.hash});
    await sleep(5);
    assert.equal(other.wire.length,before);
    assert.ok(!JSON.stringify(other.wire).includes(secret.hash));
    assert.ok(!JSON.stringify(other.wire).includes(secret.id));
    assert.equal(other.cached.size,0);
    assert.deepEqual(other.values(),[]);
  }
  await host.channel.to(two).send({data:'乙的'},{key});
  await host.channel.to([two,one,one]).send({data:'二人'},{key});
  assert.equal((await host.channel.to([one,two]).send({data:'二人'},{key})).changed,false);
  await host.channel.send({data:'公开'},{key});
  await a.channel.to('host').send({data:'提交给房主'});
  await a.channel.to(three).send({data:'转交丙'});
  await until(()=>c.inbox.length===2&&host.inbox.length===1&&b.inbox.length===3&&a.inbox.length===3);
  assert.deepEqual(a.values(),['甲的','二人','公开']);
  assert.deepEqual(b.values(),['乙的','二人','公开']);
  assert.deepEqual(c.values(),['公开','转交丙']);
  assert.deepEqual(host.values(),['提交给房主']);
  assert.deepEqual(host.inbox[0].recipients,[h]);
  assert.equal(c.inbox[1].sender,one);
  assert.equal(Object.hasOwn(c.inbox[0],'recipients'),false);
  assert.deepEqual(room.state.scriptSync.messages.map(v=>v.key),[key]);
  assert.equal(room.state.scriptSync.directed.length,5);
  for(const item of room.state.scriptSync.directed){
    for(const guest of [a,b,c])if(!item.recipients.includes(guest.channel.myId)){
      const references=guest.wire.filter(frame=>JSON.stringify(frame).includes(item.hash));
      if(item.sender===guest.channel.myId){
        // Upload acknowledgements refer to the sender's own packet. No
        // download, index or replay of that packet goes back to the sender.
        assert.ok(references.length>0);
        assert.ok(references.every(frame=>['script-sync-upload-window','script-sync-upload-ready'].includes(frame.type)));
      }else assert.deepEqual(references,[]);
    }
  }
});

test('V2 roles retain events, latest files and self-addressed data across reconnect and takeover',async t=>{
  const {room,host,add}=await directedRoom(t);
  const a=await add(1),b=await add(2),id=a.channel.myId;
  const changes=[];
  const off=host.channel.onPlayersChange(players=>changes.push(players));
  await until(()=>changes.length===1);
  const character=host.channel.to(id);
  await character.send({data:'旧任务'},{key:'secret'});
  await host.channel.to('user1').send({data:'原来的事件'});
  await host.channel.to([id,'user1','user2']).send({data:'原来的多人事件'});
  await host.channel.send({data:'队伍公告'});
  await a.channel.to('user1').send({data:'角色笔记'});
  await until(()=>a.inbox.length===5);
  assert.equal(changes.length,1);
  room.state.phase='host-action';
  a.link.close();room.disconnect(id);host.app.sync.publish();
  await host.channel.to('user1').send({data:'离线更新',files:[new Blob(['角色物品'])]},{key:'secret'});
  assert.equal(room.join({name:'新名字'},'甲-token'),id);
  const reconnected=await add(1);
  const visible=['原来的事件','原来的多人事件','队伍公告','角色笔记','离线更新'];
  await until(()=>reconnected.inbox.length===visible.length);
  assert.equal(reconnected.channel.myId,id);
  assert.deepEqual(reconnected.values(),visible);
  reconnected.link.close();room.disconnect(id);
  assert.equal(room.takeover(1,'new-token'),id);
  host.app.sync.publish();
  const next=await add(1);
  assert.equal(next.channel.myId,id);
  await until(()=>next.inbox.length===visible.length);
  assert.deepEqual(next.values(),visible);
  assert.equal(await next.inbox.at(-1).files[0].text(),'角色物品');
  assert.deepEqual(b.values(),['原来的多人事件','队伍公告']);
  await character.send({data:'新任务'},{key:'secret'});
  await until(()=>next.inbox.length===6);
  assert.equal(next.values().at(-1),'新任务');
  await next.channel.to(['user0','host']).send({data:'新玩家来信'});
  await until(()=>host.inbox.length===1);
  assert.equal(host.inbox[0].sender,id);
  assert.deepEqual(host.inbox[0].recipients,[host.app.myId]);
  off();
  const count=changes.length;
  room.disconnect(id);host.app.sync.publish();
  await sleep(5);
  assert.equal(changes.length,count);
});

test('V2 watches wait for a seat, then follow the resolved role even if the seat is reused', async t=>{
  const {room,host,add}=await directedRoom(t);
  room.leave(room.state.players[1].id);
  room.leave(room.state.players[3].id);
  let reads=0,notify;
  const subscription=host.channel.to('user1').watch('story',()=>({data:++reads}),f=>{notify=f;});
  assert.equal(reads,0);
  assert.throws(()=>host.channel.to(['user1','user2']).send({data:'不能部分发送'}),/接收者/);
  const id=room.join({name:'换位'},'player1');
  const a=await add(1);
  await until(()=>a.inbox.length===1);
  room.move(id,3);
  room.join({name:'同名'},'player2');
  const b=await add(1);
  notify();
  await until(()=>a.inbox.length===2);
  assert.deepEqual(a.values(),[1,2]);
  assert.deepEqual(b.values(),[]);
  assert.equal(b.cached.size,0);
  subscription();
});

test('V2 address validation, stale capabilities and mismatched offer headers never fall back to broadcast',async t=>{
  const {room,host,add}=await directedRoom(t);
  let tamper='strip';
  const a=await add(1,(role,frame)=>{
    if(role==='guest'&&frame.type==='script-sync-offer'){
      if(tamper==='strip')delete frame.item.recipients;
      if(tamper==='replace')frame.item.recipients=[room.state.players[2].id];
      if(tamper==='empty')frame.item.recipients=[];
    }
    return true;
  });
  const b=await add(2),old=await add(3,()=>true,false);
  for(const invalid of [[],null,undefined,[null],[''],['user4'],0,{},'user01','',Array(1),'operator:'+b.channel.myId]){
    assert.throws(()=>a.channel.to(invalid),/接收者/);
  }
  assert.throws(()=>a.channel.to([b.channel.myId,crypto.randomUUID()]).send({data:'未知玩家'}),/接收者/);
  for(const mode of ['strip','replace','empty']){
    tamper=mode;
    await assert.rejects(a.channel.to('host').send({data:mode}),/接收者|未配对/);
  }
  tamper=null;
  assert.equal(old.channel.supportsRecipients,false);
  assert.throws(()=>old.channel.to('host').send({data:'旧节点'}),/定向同步/);
  assert.deepEqual(room.state.scriptSync.messages,[]);
  assert.deepEqual(room.state.scriptSync.directed??[],[]);
  await host.channel.to(old.channel.myId).send({data:'保留到支持的版本'});
  await old.channel.send({data:'原有的发送'});
  await until(()=>host.inbox.length===1);
  assert.deepEqual(host.values(),['原有的发送']);
  assert.deepEqual(old.values(),[]);
  assert.ok(!JSON.stringify(old.wire).includes(room.state.scriptSync.directed[0].hash));
  old.link.close();
  const current=await add(3);
  await until(()=>current.inbox.length===1);
  assert.deepEqual(current.values(),['保留到支持的版本']);
  assert.ok(b.inbox.every(msg=>!msg.recipients));
});

test('V2 targeted watch follows one player across seat moves and drops stale floor variants and branches',async t=>{
  const {room,host,add}=await directedRoom(t);
  room.state.players[3]=null;
  room.state.results=[{id:'floor',variant:0,players:[],actions:[],story:'shared'}];
  const a=await add(1),b=await add(2),one=a.channel.myId;
  let value=1,notify,stops=0;
  host.channel.to(one).watch('hp',()=>({data:value}),changed=>{notify=changed;return ()=>stops++;},{messageId:4});
  await until(()=>a.inbox.length===1);
  assert.equal(a.inbox[0].message.resultId,'floor');
  room.move(one,3);
  const other=room.join({name:'同名新玩家'},'other');
  assert.equal(room.player(other).seat,1);
  const fresh=await add(1);
  value=2;notify();
  await until(()=>a.inbox.length===2);
  assert.deepEqual(a.values(),[1,2]);
  assert.deepEqual(b.values(),[]);
  assert.deepEqual(fresh.values(),[]);
  const before=room.state.scriptSync.directed[0],start=a.wire.length;
  room.state.results[0].variant=1;
  host.app.sync.publish();
  notify();
  await until(()=>stops===1);
  await until(()=>a.wire.slice(start).some(frame=>frame.type==='script-sync-index'&&frame.index.length===0));
  host.app.sync.receiveHost(a.link.hostConnection,{type:'script-sync-download-window',hash:before.hash,
    transferId:crypto.randomUUID(),start:0},one);
  await sleep(5);
  assert.ok(!a.wire.slice(start).some(msg=>msg.type==='script-sync-download-chunk'));
  room.state.results[0].variant=0;
  room.state.branch={id:'new branch'};
  a.link.close();
  const replay=await add(3);
  await host.channel.to(one).send({data:'room value'});
  await until(()=>replay.inbox.length===1);
  assert.deepEqual(replay.values(),['room value']);
  assert.ok(!JSON.stringify(replay.wire).includes(before.hash));
});

test('V2 late target change during file transfer rejects that send without affecting the next one',async t=>{
  const {room,host,add}=await directedRoom(t);
  const b=await add(2),target=b.channel.myId;
  let switched=false;
  const a=await add(1,(role,frame)=>{
    if(!switched&&role==='guest'&&frame.type==='script-sync-upload-chunk'){
      switched=true;
      b.link.close();
      room.leave(target);
      room.join({name:'其他角色'},'other-occupant');
      host.app.sync.publish();
    }
    return true;
  });
  await assert.rejects(a.channel.to('user2').send({data:'stale',files:[new Blob([new Uint8Array(50000)])]}),/接收者/);
  const next=await add(2);
  await a.channel.to('host').send({data:'still alive'});
  await until(()=>host.inbox.length===1);
  assert.deepEqual(host.values(),['still alive']);
  assert.deepEqual(next.values(),[]);
  assert.equal(next.cached.size,0);
  assert.equal(room.state.scriptSync.directed.length,1);
});

test('V2 delayed reads stop before yielding any bytes to a replaced player',async t=>{
  const {room,host,add}=await directedRoom(t);
  let reading,release;
  const readingStarted=new Promise(resolve=>reading=resolve);
  const gate=new Promise(resolve=>release=resolve);
  const a=await add(1);
  const original=host.app.adapter.mapStore.get;
  host.app.adapter.mapStore.get=async key=>{reading();await gate;return original(key);};
  const target=a.channel.myId;
  await host.channel.to(target).send({data:'pending file',files:[new Blob([new Uint8Array(45000)])]});
  await readingStarted;
  a.link.close();room.state.phase='host-action';room.disconnect(target);room.takeover(1,'another token');
  release();
  await sleep(20);
  assert.ok(!a.wire.some(frame=>frame.type==='script-sync-download-chunk'));
  assert.equal(a.cached.size,0);
  const next=await add(1);
  await until(()=>next.inbox.length===1);
  assert.equal(next.inbox[0].files[0].size,45000);
});

async function stagedClient(t){
  const room=roomForTest(),h=definition('staged floor');
  const {app:host,cached}=client('host',room,h);
  t.after(()=>host.sync.dispose());
  const source=await host.sync.register({scriptId:h.script.id});
  const result={id:'waiting',variant:0};
  Object.assign(room.state,{phase:'generating',attemptId:'turn',
    nativePrepared:{attempt:'turn',result},players:[{seat:0,id:'host'},{seat:1,id:crypto.randomUUID()}]});
  host.adapter.floorMessage=(_,n)=>n===4?{resultId:'floor',variant:0}:
    {resultId:'waiting',variant:0,preparedAttempt:n===6?'expired':'turn'};
  host.chatBinding=()=>room.state;
  host.captureFloor=Controller.prototype.captureFloor.bind(host);
  host.isCurrentFloor=Controller.prototype.isCurrentFloor.bind(host);
  return {host,room,source,cached,result};
}
test('V2 waits for this floor only and publishes in order through a delayed native receipt',async t=>{
  const {host,room,source,cached,result}=await stagedClient(t);
  assert.equal(host.captureFloor(5),null);
  assert.throws(()=>source.send({data:'wrong attempt'},{messageId:6}),/楼层/);
  const savedData=()=>Promise.all([...cached.values()].map(async bytes=>(await unpackScriptData(new Blob([bytes]))).data));
  const first=source.send({data:'image'},{messageId:5});
  const second=source.to('user1').send({data:'speech'},{messageId:5});
  let reads=0;
  source.watch('caption',()=>{reads++;return {data:'caption'};},()=>{}, {messageId:5});
  room.state.phase='error';
  host.sync.publish();
  assert.equal(cached.size,0);
  await source.send({data:'previous'},{messageId:4});
  assert.deepEqual(await savedData(),['previous']);
  assert.equal(reads,0);
  assert.equal(cached.size,1);
  room.state.results.push(result);
  delete room.state.nativePrepared;
  room.state.phase='host-action';
  host.sync.publish();host.sync.publish();
  await Promise.all([first,second]);
  await until(()=>room.state.scriptSync.messages.length===3);
  assert.equal(reads,1);
  assert.deepEqual(await savedData(),['previous','image','speech','caption']);
  const record=room.state.scriptSync;
  assert.deepEqual(record.directed.map(x=>x.recipients),[[room.state.players[1].id]]);
  assert.deepEqual(record.directed[0].floor,{branch:null,resultId:'waiting',variant:0});
  assert.equal(record.messages.length,3);
});
test('V2 discards unconfirmed shares on cancellation, departure, release or supersession', async t=>{
  for(const reason of ['cancel','branch','reroll','release','close','dispose','recipient','ended']){
    const {host,room,source,cached,result}=await stagedClient(t);
    const sent=source.to('user1').send({data:reason},{messageId:5});
    if(reason==='release')source.release();
    else if(reason==='close')host.sync.close();
    else if(reason==='dispose')host.sync.dispose();
    else {
      if(reason==='branch')room.state.branch={id:'elsewhere'};
      if(reason==='ended')room.state.phase='ended';
      if(reason==='recipient')room.state.players[1].id='new-player';
      if(reason!=='cancel')room.state.results.push({...result,variant:reason==='reroll'?1:0});
      if(!['branch','ended'].includes(reason))delete room.state.nativePrepared;
      host.sync.publish();
    }
    await assert.rejects(sent,/房间|楼层|接收者|通道/);
    assert.equal(cached.size,0,reason);
  }
});


// Use the actual serialized room writer (no live player profile or network).
async function savedClient(t){
  const fixture=await stagedClient(t),{room,host,cached}=fixture;
  Object.assign(room.state,{members:[],chat:[],actions:[],round:1,chatEpoch:0});
  host.hostPersistence={room,abort:new AbortController(),revision:room.state.revision,tail:Promise.resolve()};
  host.commitRoom=Controller.prototype.commitRoom.bind(host);
  host.library={async saveHost(saved,previous,signal,inventory,attachment){
    assert.equal(previous,room.state.revision);
    if(fixture.rejectWrite)throw Error('存储失败');
    fixture.saved=structuredClone(saved.state);
    if(attachment)cached.set('attachment:script-v2:'+room.state.id+':'+attachment.hash,attachment.bytes);
  }};
  return fixture;
}
test('durable V2 saves only locally until cold confirmation of the original reply, preserving audiences and keys',async t=>{
  const f=await savedClient(t),{host,room,source,cached}=f;
  const speech=source.to('user1'),id=room.state.players[1].id;
  const upload={messageId:5,key:'portrait'};
  const first=await source.send({data:'image'},upload);
  assert.deepEqual(await source.send({data:'image'},upload),{id:first.id,changed:false});
  const second=await source.send({data:'new image'},upload);
  const third=await speech.send({data:'audio',files:[new File(['wave'],'a.wav',{type:'audio/wav'})]},upload);
  await source.send({data:'other'},{messageId:4});
  host.sync.publish();
  const saved=f.saved;
  assert.equal(saved.scriptSync.messages.length,1);
  assert.equal(saved.scriptSync.messages[0].floor.resultId,'floor');
  assert.equal(saved.scriptSync.directed,undefined);
  assert.deepEqual(saved.nativePrepared.shares.map(x=>x.id),[second.id,third.id]);
  const view=JSON.stringify(room.view(id,{results:false}));
  for(const item of saved.nativePrepared.shares){
    assert.ok(!view.includes(item.hash)&&!view.includes(item.id));
    const bytes=cached.get('attachment:script-v2:'+room.state.id+':'+item.hash);
    const packet=await unpackScriptData(new Blob([bytes]));
    assert.equal(packet.data,item.id===second.id?'new image':'audio');
    assert.deepEqual(packet.recipients,item.recipients);
    if(packet.data==='audio')assert.equal(await packet.files[0].text(),'wave');
  }
  host.sync.dispose();
  const restored=Room.restore(saved);
  assert.equal(restored.state.phase,'error');
  assert.equal(restored.state.players[1].online,false);
  assert.throws(()=>restored.confirmNative('other'),/过期/);
  restored.confirmNative('turn');
  assert.equal(restored.state.nativePrepared,undefined);
  assert.equal(restored.state.scriptSync.messages[1].id,second.id);
  assert.deepEqual(restored.state.scriptSync.directed.map(row=>[row.id,row.recipients]),[[third.id,[id]]]);
  assert.throws(()=>restored.confirmNative('turn'),/过期/);
  assert.equal(restored.state.scriptSync.messages.length,2);
});
test('unconfirmed V2 packets cannot migrate across cancelled attempts, floors, senders, channels or roles',async t=>{
  const f=await savedClient(t);
  await f.source.to('user1').send({data:'private'},{messageId:5});
  for(const [name,change] of Object.entries({
    cancel:r=>r.fail('turn','cancel'),end:r=>r.end(),branch:(_,s)=>s.branch={id:'another'},
    result:(_,s)=>s.nativePrepared.result.id='replacement',variant:(_,s)=>s.nativePrepared.result.variant++,
    recipient:(_,s)=>s.players[1].id=crypto.randomUUID(),sender:(_,s)=>s.players[0].id=crypto.randomUUID(),
    room:(_,s)=>s.id='another',channel:(_,s)=>s.scriptSync.channels=[],
    stale:(_,s)=>s.nativePrepared.shareAttempt='expired',
  })){
    const restored=Room.restore(structuredClone(f.saved)),s=restored.state;
    change(restored,s);
    if(s.nativePrepared)restored.confirmNative('turn');
    assert.equal(s.nativePrepared,undefined,name);
    assert.deepEqual(s.scriptSync.messages,[],name);
    assert.equal(s.scriptSync.directed,undefined,name);
  }
});
test('V2 pending write failures leave no phantom records and a receipt racing a send only publishes once',async t=>{
  const f=await savedClient(t),{host,room,source,cached}=f;
  f.rejectWrite=true;
  await assert.rejects(source.send({data:'quota'},{messageId:5}),/存储失败/);
  assert.equal(cached.size,0);
  assert.equal(room.state.nativePrepared.shares,undefined);
  f.rejectWrite=false;
  host.adapter.matchesChat=()=>false;
  await assert.rejects(source.send({data:'wrong chat'},{messageId:5}),/离开/);
  host.adapter.matchesChat=()=>true;
  let resume;
  host.hostPersistence.tail=new Promise(resolve=>{resume=resolve;});
  const confirm=host.commitRoom(room,()=>room.confirmNative('turn'));
  const promised=source.send({data:'racing'},{messageId:5});
  await new Promise(resolve=>setImmediate(resolve));
  resume();
  await confirm;
  const item=await promised;
  assert.equal(f.saved.nativePrepared,undefined);
  assert.deepEqual(f.saved.scriptSync.messages.map(row=>row.id),[item.id]);
  assert.equal(cached.size,1);
});

test('local presentation only receives paired floor packets for this role and retires stale data',async t=>{
  const {room,host,add}=await directedRoom(t);
  room.state.results=[{id:'floor',variant:0,players:[],actions:[],story:'shared'}];
  const a=await add(1),b=await add(2);
  function watch(client){
    const current=new Map();
    let disposed=0;
    client.app.adapter.presentFloor=(callback,scope)=>({
      receive(packet){
        assert.equal(scope().hostId,host.channel.myId);
        assert.equal(scope().roomId,room.state.id);
        current.set(packet.id,packet);
      },
      forget(id){current.delete(id);},
      reset(){current.clear();},
      release(){current.clear();disposed++;},
    });
    const stop=client.channel.presentFloor(()=>[]);
    return {stop,get disposed(){return disposed;},values:()=>[...current.values()].map(p=>p.data)};
  }
  const left=watch(a),right=watch(b),local=watch(host);
  await host.channel.send({data:'room level'});
  await host.channel.to('user1').send({data:'only A'},{key:'private',messageId:4});
  await host.channel.send({data:'shared'},{key:'public',messageId:4});
  await until(()=>left.values().length===2&&right.values().length===1);
  assert.deepEqual(left.values().sort(),['only A','shared']);
  assert.deepEqual(right.values(),['shared']);
  assert.deepEqual(local.values(),[]);
  await host.channel.send({data:'replacement'},{key:'public',messageId:4});
  await until(()=>right.values().includes('replacement')&&left.values().includes('replacement'));
  assert.deepEqual(left.values().sort(),['only A','replacement']);
  assert.deepEqual(right.values(),['replacement']);
  assert.deepEqual(a.values(),['room level','only A','shared','replacement']);
  room.state.results[0].variant=1;
  host.app.sync.publish();
  await until(()=>!left.values().length&&!right.values().length);
  left.stop();left.stop();a.channel.release();
  assert.equal(left.disposed,1);
  b.channel.release();
  assert.equal(right.disposed,1);
  local.stop();
});

test('only local paired declarations contribute to the optional reading projection',async t=>{
  const {host,add}=await directedRoom(t);
  const a=await add(1);
  const writer=host.channel,reader=await host.app.sync.register({name:'Reading'});
  await until(()=>reader.channelId);
  const text='A⟦one⟧B⟦two⟧C';
  assert.equal(reader.readFloorText(text),text);
  const pattern=/⟦.*?⟧/g;
  pattern.lastIndex=4;
  const remove=writer.declareFloorPlaceholders(pattern);
  assert.equal(reader.readFloorText(text),'ABC');
  assert.equal(reader.readFloorText(text),'ABC');
  const view=reader.readFloorText(text,{withOffsets:true});
  assert.equal(view.text,'ABC');
  assert.deepEqual([-1,0,1,2,3,4].map(view.sourceOffset),[null,0,1,7,13,null]);
  assert.equal(pattern.lastIndex,4);
  assert.equal(a.channel.readFloorText(text),text);
  // Overlapping declarations use the original source. New neighbours cannot
  // trigger another exclusion and no peer receives a pattern, text or event.
  const remove2=reader.declareFloorPlaceholders(/one⟧B/);
  const remove3=reader.declareFloorPlaceholders(/AC/);
  assert.equal(reader.readFloorText(text),'AC');
  const joined=reader.readFloorText(text,{withOffsets:true});
  assert.deepEqual([0,1,2].map(joined.sourceOffset),[0,1,13]);
  assert.throws(()=>writer.declareFloorPlaceholders({source:'x',flags:'g'}));
  remove2();remove3();remove();
  assert.equal(reader.readFloorText(text),text);
  writer.declareFloorPlaceholders(/⟦.*?⟧/);
  writer.release();
  assert.equal(reader.readFloorText(text),text);
  assert.equal(a.inbox.length,0);
  reader.release();
});
