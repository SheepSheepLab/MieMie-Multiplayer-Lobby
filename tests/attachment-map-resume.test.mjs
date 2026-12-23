import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {Controller} from '../src/controller.mjs';
import {attachmentHash} from '../src/shared-attachments.mjs';

const storage={getItem:()=>null,setItem(){},removeItem(){}};
const roomId='test-room', myId='guest';
const originalMap={hash:'map-before'}, nextMap={hash:'map-after'};

async function attachment(name,size,fill=1){
 const bytes=new Uint8Array(size).fill(fill);
 return {bytes,entry:{path:`images/${name}.png`,type:'image/png',bytes:size,
  hash:await attachmentHash(new Blob([bytes]))}};
}

function scenario(entries){
 const outgoing=[], saved=new Map(), pendingMaps=new Map(), windowWaiters=new Map();
 const windows=()=>outgoing.filter(message=>message.type==='attachment-window');
 const reads={get:async key=>saved.get(key)??(key.startsWith('installed:')?true:undefined),
  saveAttachment:async(id,hash,bytes)=>saved.set(`attachment:${id}:${hash}`,bytes)};
 const adapter={mapStore:reads,verifyRoomMap(_room,hash){
  return new Promise(resolve=>pendingMaps.set(hash,resolve));
 },roomAssetsEnabled:()=>true};
 const guest=new Controller(storage,adapter);
 const connection={open:true,send(message){
  outgoing.push(message);
  if(message.type==='attachment-window')windowWaiters.get(windows().length-1)?.(message);
 },close(){this.open=false;}};
 Object.assign(guest,{mode:'guest',closed:false,connection,
  mapSync:{roomId,descriptor:originalMap,state:'ready',sent:true}});
 const frame=(map,revision,options={})=>({type:'state',myId,view:{id:roomId,revision,phase:'host-action',
  map,branch:null,players:[],results:[{id:'floor',variant:0,attachments:entries}],chat:[],chatEpoch:0,...options}});
 const waitForWindow=index=>windows()[index]??new Promise(resolve=>windowWaiters.set(index,resolve));
 return {guest,connection,outgoing,saved,pendingMaps,frame,windows,waitForWindow};
}

async function part(guest,window,data,index){
 await guest.attachments.receive({type:'attachment-chunk',hash:window.hash,transferId:window.transferId,index,
  data:Buffer.from(data.subarray(index*8192,(index+1)*8192)).toString('base64')});
}

test('guest resumes an interrupted valid attachment after a changed room map is ready',async t=>{
 const {entry,bytes}=await attachment('waiting',43008);
 const f=scenario([entry]);
 t.after(()=>f.guest.close());
 f.guest.guestReceive(f.frame(originalMap,1));
 await settle();
 const [initial]=f.windows();
 for(let index=0;index<4;index++)await part(f.guest,initial,bytes,index);
 assert.deepEqual(f.windows().map(row=>row.start),[0,4]);
 const host=new Controller(storage,{});
 Object.assign(host,{room:{state:{id:roomId,phase:'host-action'}},mapWire:{descriptor:nextMap},
  attachmentPeers:new WeakSet([f.connection]),installedPlayers:new WeakSet()});
 host.connections.set(f.connection,myId);
 assert.throws(()=>host.receive(f.connection,f.windows()[1]),/请先同步房间/);
 f.guest.guestReceive(f.frame(nextMap,2,{results:undefined}));
 f.guest.guestReceive({type:'error',message:'请先同步房间'});
 await settle();
 assert.equal(f.windows().length,2,'no fresh request while the currently advertised map is checking');
 assert.equal(f.guest.view.results[0].attachments[0].hash,entry.hash);
 f.pendingMaps.get(nextMap.hash)({isolated:true});
 await settle();

 const resumed=f.windows()[2];
 assert.ok(resumed,'expected an automatic window after the operative map-ready');
 const ready=f.outgoing.findIndex(message=>message.type==='map-ready'&&message.hash===nextMap.hash);
 assert.ok(ready>=0&&ready<f.outgoing.indexOf(resumed));
 assert.deepEqual({hash:resumed.hash,start:resumed.start},{hash:entry.hash,start:0});
 assert.notEqual(resumed.transferId,initial.transferId);
 await part(f.guest,initial,bytes,4);
 f.guest.guestReceive(f.frame(nextMap,2,{results:undefined}));
 f.guest.guestReceive(f.frame(originalMap,1));
 await settle();
 assert.equal(f.windows().length,3,'a duplicate state or obsolete revision must not replace the resumed request');
 for(let index=0;index<Math.ceil(bytes.length/8192);index++)await part(f.guest,resumed,bytes,index);
 assert.equal(f.guest.attachments.status(entry.hash),'ready');
 assert.deepEqual(new Uint8Array(f.saved.get(`attachment:${roomId}:${entry.hash}`)),bytes);
 assert.equal(f.outgoing.filter(row=>row.type==='attachment-ready').length,1);
});

test('a room map change keeps complete files and unrelated genuine failures intact',{timeout:3000},async t=>{
 const cached=await attachment('cached',100,2);
 const damaged=await attachment('damaged',100,3);
 const pending=await attachment('pending',43008,4);
 const f=scenario([cached.entry,damaged.entry,pending.entry]);
 t.after(()=>f.guest.close());
 f.saved.set(`attachment:${roomId}:${cached.entry.hash}`,cached.bytes.buffer);
 f.guest.guestReceive(f.frame(originalMap,1));
 const damagedWindow=await f.waitForWindow(0);
 assert.equal(damagedWindow.hash,damaged.entry.hash);
 await part(f.guest,damagedWindow,cached.bytes,0);
 const oldPending=await f.waitForWindow(1);
 assert.equal(oldPending.hash,pending.entry.hash);
 assert.equal(f.guest.attachments.status(damaged.entry.hash),'failed');
 f.guest.guestReceive(f.frame(nextMap,2));
 await settle();
 f.pendingMaps.get(nextMap.hash)({isolated:true});
 await settle();
 assert.deepEqual(f.windows().map(row=>row.hash),[damaged.entry.hash,pending.entry.hash,pending.entry.hash]);
 assert.equal(f.guest.attachments.status(cached.entry.hash),'ready');
 assert.equal(f.guest.attachments.status(damaged.entry.hash),'failed');
 assert.equal(f.outgoing.filter(row=>row.type==='attachment-ready'&&row.hash===cached.entry.hash).length,1);
});

test('a replaced map and a departed guest do not restart an obsolete receive',async t=>{
 const {entry}=await attachment('waiting',43008);
 const f=scenario([entry]);
 t.after(()=>f.guest.close());
 f.guest.guestReceive(f.frame(originalMap,1));
 await settle();
 f.guest.guestReceive(f.frame(nextMap,2));
 await settle();
 const latestMap={hash:'map-latest'};
 f.guest.guestReceive(f.frame(latestMap,3,{results:[]}));
 await settle();
 f.pendingMaps.get(nextMap.hash)({isolated:true});
 await settle();
 assert.equal(f.outgoing.some(row=>row.type==='map-ready'&&row.hash===nextMap.hash),false);
 assert.equal(f.windows().length,1);
 f.guest.close();
 f.pendingMaps.get(latestMap.hash)({isolated:true});
 await settle();
 assert.equal(f.outgoing.some(row=>row.type==='map-ready'&&row.hash===latestMap.hash),false);
 assert.equal(f.windows().length,1);
 assert.equal(f.saved.size,0);
});

for (const visibility of ['public','mixed','hidden']) {
 test('map update between guest click and host receipt resumes the same '+visibility+' action exactly once',async t=>{
  const f=scenario([]), host=new Controller(storage,{}), delivered=[], accepted=[];
  t.after(()=>f.guest.close());
  const view={round:1,phase:'actions',actionVisibility:visibility,encodeHiddenActions:true,actions:[],results:[]};
  f.guest.connected=true;
  f.guest.guestReceive(f.frame(originalMap,1,view));
  const conn={open:true,send:message=>delivered.push(message)};
  Object.assign(host,{room:{state:{id:roomId,phase:'actions',round:1,mapDescriptor:nextMap},
    action(id,m){accepted.push([id,m.id]);}},mapWire:{descriptor:nextMap},installedPlayers:new WeakSet(),
    branchesReady:()=>true,broadcast:()=>{},
    sendState(c,id){assert.equal(c,conn);assert.equal(id,myId);delivered.push(f.frame(nextMap,2,view));}});
  host.connections.set(conn,myId);
  const pending=f.guest.send('action',{content:visibility==='mixed'?'公开~~秘密~~':'秘密'});
  const first=f.outgoing.find(m=>m.type==='action');
  assert.ok(first);
  await host.receive(conn,first);
  assert.deepEqual(accepted,[]);
  assert.equal(delivered.length,1);
  assert.equal(delivered[0].type,'state');
  f.guest.guestReceive(delivered.shift());
  await settle();
  assert.equal(f.guest.send('action',{content:'第二次点击'}),false);
  assert.equal(f.outgoing.filter(m=>m.type==='action').length,1);
  assert.equal(f.guest.requests.get(first.requestId),first);
  if(visibility!=='public')assert.doesNotMatch(JSON.stringify([...f.guest.requests.values()]),/秘密/);
  f.pendingMaps.get(nextMap.hash)({isolated:true});
  await settle();
  const replay=f.outgoing.filter(m=>m.type==='action'||m.type==='map-ready');
  assert.deepEqual(replay.map(m=>m.type),['action','map-ready','action']);
  assert.equal(replay[2],first);
  await host.receive(conn,replay[1]);
  await host.receive(conn,replay[2]);
  assert.deepEqual(accepted,[[myId,first.id]]);
  assert.deepEqual(delivered,[{type:'ack',requestId:first.requestId}]);
  f.guest.guestReceive(delivered.shift());
  assert.equal(await pending,true);
  assert.equal(f.guest.requests.size,0);
  f.guest.guestReceive(f.frame(nextMap,3,view));
  assert.equal(f.outgoing.filter(m=>m.type==='action').length,2);
 });
}

test('map still checking queues only the selected action and discards an obsolete round',async t=>{
 const f=scenario([]);
 t.after(()=>f.guest.close());
 const opts={round:5,phase:'actions',actionVisibility:'mixed',encodeHiddenActions:true,actions:[],results:[]};
 f.guest.connected=true;
 f.guest.guestReceive(f.frame(originalMap,1,opts));
 f.guest.guestReceive(f.frame(nextMap,2,opts));
 await settle();
 const pending=f.guest.send('action',{content:'测试~~私密~~'});
 assert.ok(f.guest.actionPending);
 assert.equal(f.outgoing.some(m=>m.type==='action'),false);
 f.guest.guestReceive(f.frame(nextMap,3,{...opts,round:6}));
 assert.equal(await pending,false);
 f.pendingMaps.get(nextMap.hash)({isolated:true});
 await settle();
 assert.equal(f.outgoing.some(m=>m.type==='action'),false);
 assert.equal(f.guest.requests.size,0);
 assert.equal(f.guest.actionPending,false);
});

test('a queued action rechecks map readiness inside the actual host write',async()=>{
 const host=new Controller(storage,{}), conn={open:true,send:m=>assert.fail(m.type)}, events=[];
 let resume;
 const wait=new Promise(resolve=>{resume=resolve;});
 Object.assign(host,{room:{state:{id:roomId,phase:'actions',round:1,mapDescriptor:originalMap},
   action(){assert.fail('must wait for the replacement map');}},mapWire:{descriptor:originalMap},
   installedPlayers:new WeakSet([conn]),branchesReady:()=>true,commitRoom:(_room,write)=>wait.then(write),
   sendState:()=>events.push('sync')});
 host.connections.set(conn,myId);
 const pending=host.receive(conn,{type:'action',id:'busy',requestId:'busy',round:1,content:'等我'});
 host.room.state.mapDescriptor=nextMap;
 resume();
 await pending;
 assert.deepEqual(events,['sync']);
});

test('declined mixed action and an abandoned private action both leave the draft unconfirmed',async()=>{
 const f=scenario([]);
 f.guest.connected=true;
 for(const mode of ['mixed','hidden']){
  f.guest.guestReceive(f.frame(originalMap,mode==='mixed'?1:2,{round:1,phase:'actions',actionVisibility:mode,
    encodeHiddenActions:true,actions:[],results:[]}));
  const submitted=f.guest.send('action',{content:'正文~~私密~~'});
  if(mode==='mixed')f.guest.guestReceive({type:'error',requestId:f.outgoing.at(-1).requestId,message:'已跳过'});
  else f.guest.close();
  assert.equal(await submitted,false);
  assert.equal(f.guest.actionPending,false);
  assert.equal(f.guest.requests.size,0);
 }
});

test('reconnect restores pending chat with its own ID while the replacement map is still loading',async t=>{
 const f=scenario([]),g=f.guest;
 t.after(()=>g.close());
 g.connected=true;
 g.guestReceive(f.frame(originalMap,1));
 const accepted=g.send('chat',{content:'队聊不依赖地图'});
 const message=f.outgoing.find(m=>m.type==='chat');
 assert.ok(message);
 g.resend=true;
 g.guestReceive(f.frame(nextMap,2));
 await settle();
 assert.equal(g.mapSync.state,'checking');
 assert.deepEqual(f.outgoing.filter(m=>m.type==='chat'),[message,message]);
 g.guestReceive({type:'ack',requestId:message.requestId});
 assert.equal(await accepted,true);
 f.pendingMaps.get(nextMap.hash)({isolated:true});
 await settle();
 assert.equal(f.outgoing.filter(m=>m.type==='chat').length,2);
});

test('map ready sends queued ready, never replays pending team chat, seat or persona changes',async t=>{
 const f=scenario([]),g=f.guest;
 t.after(()=>g.close());
 g.connected=true;
 const waiting={phase:'lobby',results:[]};
 g.guestReceive(f.frame(originalMap,1,waiting));
 const accepted=g.send('chat',{content:'房主还在写入'});
 g.send('move',{seat:2});
 g.send('persona',{profile:{name:'小咩'}});
 const original=f.outgoing.filter(m=>['chat','move','persona'].includes(m.type));
 assert.equal(original.length,3);
 g.guestReceive(f.frame(nextMap,2,waiting));
 await settle();
 g.send('ready',{ready:true});
 assert.equal(f.outgoing.some(m=>m.type==='ready'),false);
 f.pendingMaps.get(nextMap.hash)({isolated:true});
 await settle();
 assert.equal(f.outgoing.filter(m=>m.type==='ready').length,1);
 assert.ok(f.outgoing.findIndex(m=>m.type==='map-ready')<f.outgoing.findIndex(m=>m.type==='ready'));
 assert.deepEqual(f.outgoing.filter(m=>['chat','move','persona'].includes(m.type)),original);
 g.guestReceive({type:'ack',requestId:original[0].requestId});
 assert.equal(await accepted,true);
});

test('an open transport before the reconnect seat snapshot never sends the old chat to a replacement seat',async t=>{
 const f=scenario([]),g=f.guest;
 t.after(()=>g.close());
 g.connected=true;
 g.guestReceive(f.frame(originalMap,1));
 g.seatedConnection=null;
 g.resend=true;
 const accepted=g.send('chat',{content:'仅旧席位'});
 assert.equal(f.outgoing.some(m=>m.type==='chat'),false);
 g.guestReceive({...f.frame(nextMap,2),myId:'different-player'});
 assert.equal(await accepted,false);
 assert.equal(f.outgoing.some(m=>m.type==='chat'),false);
 assert.equal(g.requests.size,0);
});

test('reconnect respects the new team-chat epoch and the host snapshot before replaying anything',async t=>{
 for(const outcome of ['cleared','received','pending']){
  const f=scenario([]),g=f.guest;
  t.after(()=>g.close());
  g.connected=true;
  g.guestReceive(f.frame(originalMap,1));
  g.seatedConnection=null;
  g.resend=true;
  const accepted=g.send('chat',{content:'重连中的草稿'});
  const message=Array.from(g.requests.values())[0];
  assert.ok(message);
  assert.equal(f.outgoing.some(m=>m.type==='chat'),false);
  g.guestReceive(f.frame(nextMap,2,{chatEpoch:outcome==='cleared'?1:0,
    chat:outcome==='received'?[{id:message.id,playerId:myId}]:[]}));
  await settle();
  const expected=outcome==='pending'?[message]:[];
  assert.deepEqual(f.outgoing.filter(m=>m.type==='chat'),expected);
  if(outcome==='pending')g.guestReceive({type:'ack',requestId:message.requestId});
  assert.equal(await accepted,outcome!=='cleared');
  f.pendingMaps.get(nextMap.hash)({isolated:true});
  await settle();
  assert.deepEqual(f.outgoing.filter(m=>m.type==='chat'),expected);
  assert.equal(g.requests.size,0);
 }
});
