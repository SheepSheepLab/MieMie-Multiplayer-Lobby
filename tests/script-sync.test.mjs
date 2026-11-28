import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {Room} from '../src/room.mjs';
import {createScriptSync} from '../src/script-sync.mjs';
import {packScriptData,unpackScriptData} from '../src/script-sync-packet.mjs';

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
function connect(host,guest) {
  let errors=[];
  function send(work){setImmediate(()=>{
    try{work();}catch(error){errors.push(error);}
  });}
  const h={open:true,send:message=>send(()=>g.open&&guest.sync.receiveGuest(structuredClone(message)))};
  const g={open:true,send:message=>send(()=>h.open&&host.sync.receiveHost(h,structuredClone(message),guest.myId))};
  host.connections.set(h,guest.myId);guest.seatedConnection=g;
  host.sync.peer(h);
  host.sync.publish(true);
  return {errors,close(){
    h.open=g.open=false;host.connections.delete(h);
    host.sync.disconnected(h);guest.sync.disconnected(g);
  }};
}
async function until(check) {
  for(let i=0;i<160;i++){
    if(check())return;
    await sleep(10);
  }
  assert.ok(check(),'timed out waiting for script synchronization');
}
const roomForTest=()=>new Room({id:'test-room',revision:0,phase:'host-action',results:[{id:'floor',variant:0}]});

test('V2 packets keep author-defined JSON and arbitrary file bytes',async()=>{
  const file=new File([Uint8Array.of(3,2,1)],'录像.webm',{type:'video/webm'});
  const {entry,blob}=await packScriptData({data:{字幕:['开场'],time:0},files:[file]});
  assert.equal(blob.size,entry.bytes);
  const packet=await unpackScriptData(blob);
  assert.deepEqual(packet.data,{字幕:['开场'],time:0});
  assert.equal(packet.files[0].name,'录像.webm');
  assert.equal(packet.files[0].type,'video/webm');
  assert.deepEqual(new Uint8Array(await packet.files[0].arrayBuffer()),Uint8Array.of(3,2,1));
  await assert.rejects(packScriptData({data:{callback(){}}}),/JSON/);
});

test('host assigns a room ID, guests send, selected state updates and reconnect receives only the latest value',async()=>{
  const room=roomForTest();
  const h=definition('same source'),g=definition('same source');
  const h2=definition('same source');
  const host=client('host',room,h).app,guest=client('guest',room,g).app;
  const anotherGuest=client('guest',room,h2,'second-guest').app;
  const source=await host.sync.register({scriptId:h.script.id});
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
