import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {pack,unpack} from 'peerjs-js-binarypack';
import {Controller} from '../src/controller.mjs';
import {Room,chatMessageText} from '../src/room.mjs';
import {identity,listen} from '../src/transport.mjs';
import {fingerprint,nonce,passwordKey,proof,transcript} from '../src/short-auth.mjs';
import {listenShort} from '../src/short-transport.mjs';

const text3001='界'.repeat(2998)+'尾🌙';
const large='头🌙\n'+ '完整队聊的一行\n'.repeat(9000)+'末尾';
const hostToken='fixture-host',guestToken='g'.repeat(32);
const storage={getItem:()=>null,setItem(){}};

function hostFixture(restored,store){
 const room=restored??Room.create({name:'房主'},hostToken,'队聊回归');
 const host=new Controller(storage,{mapStore:store,cancel(){}});
 Object.assign(host,{room,mode:'host',closed:false,connected:true,myId:room.state.players[0].id,
  chatStreams:new WeakSet(),chatSnapshotSent:new WeakSet()});
 return {host,room};
}

function guestFixture(host,guestId){
 const guest=new Controller(storage,{}),outgoing=[];
 const conn={open:true,serialization:'binary',send(frame){guest.guestReceive(unpack(pack(frame)));}};
 Object.assign(guest,{mode:'guest',closed:false,connected:true,connection:{open:true,send:frame=>outgoing.push(frame),close(){}}});
 host.connections.set(conn,guestId);
 host.chatStreams.add(conn);
 host.sendState(conn,guestId);
 return {guest,conn,outgoing};
}

test('a 3001-unit team message preserves the existing nonempty and trim rules',()=>{
 assert.equal(text3001.length,3001);
 assert.equal(chatMessageText(' \n'+text3001+' \n'),text3001);
 assert.throws(()=>chatMessageText(' \n\t'),/为空/);
 assert.throws(()=>chatMessageText({text:'无效'}),/为空/);
});

test('incremental delivery and restored snapshots keep the full ordered team history',async()=>{
 let durable;
 const store={async writeHost(id,expected,saved){
  assert.equal(id,saved.state.id);
  assert.equal(expected,durable.state.revision);
  durable=structuredClone(saved);
  return {current:id,rooms:[]};
 },async readHost(){return structuredClone(durable);}};
 const {host,room}=hostFixture(undefined,store);
 const guestId=room.join({name:'来宾'},guestToken);
 room.ready(guestId,true);
 room.start('0:fixture',[]);
 durable={state:structuredClone(room.state)};
 host.hostPersistence={room,revision:room.state.revision,abort:new AbortController(),tail:Promise.resolve()};
 const {guest,conn}=guestFixture(host,guestId);
 const expected=[];
 for(let i=1;i<=302;i++){
  const content=`第 ${i} 条 · 完整`;
  expected.push(content);
  if(i%2)await host.sendChat({id:`n-${i}`,content,chatEpoch:0},host.myId);
  else await host.receive(conn,{type:'chat',id:`n-${i}`,requestId:`r-${i}`,content,chatEpoch:0});
 }
 assert.deepEqual(host.view.chat.map(row=>row.content),expected);
 assert.deepEqual(guest.view.chat.map(row=>row.content),expected);
 const revision=room.state.revision;
 await host.receive(conn,{type:'chat',id:'n-2',requestId:'retry-2',content:'重复请求',chatEpoch:0});
 assert.equal(room.state.revision,revision);
 assert.deepEqual(host.view.chat.map(row=>row.content),expected);
 const reentered=guestFixture(host,guestId).guest;
 assert.deepEqual(reentered.view.chat.map(row=>row.content),expected);
 await host.suspendHost();
 const saved=await host.library.host(room.state.id);
 assert.deepEqual(saved.state.chat.map(row=>row.content),expected);
 assert.deepEqual(saved.state.results,[]);
 assert.deepEqual(saved.state.baseHistory,[]);
 const restored=Room.restore(saved.state,saved.restoredGuests);
 const newHost=hostFixture(restored,store).host;
 const reclaimed=restored.join({name:'来宾'},guestToken);
 assert.equal(reclaimed,guestId);
 const afterRestart=guestFixture(newHost,guestId);
 assert.deepEqual(afterRestart.guest.view.chat.map(row=>row.content),expected);
 await newHost.clearChat();
 assert.equal(restored.state.chatEpoch,1);
 assert.equal(afterRestart.guest.view.chatEpoch,1);
 assert.deepEqual(afterRestart.guest.view.chat,[]);
 assert.throws(()=>newHost.receive(afterRestart.conn,{type:'chat',id:'after-clear',requestId:'old',content:'旧纪元',chatEpoch:0}),/已清空/);
 assert.deepEqual(restored.state.chat,[]);
});

test('takeover cuts team chat at approval on the wire, including snapshots, retries and host restore',async()=>{
 const {host,room}=hostFixture();
 const id=room.join({name:'旧队员'},guestToken),other=room.join({name:'队友'},'other');
 room.ready(id,true);room.ready(other,true);room.start('0:fixture',[]);
 const token='n'.repeat(32);
 const post=async(content,player=host.myId)=>host.sendChat({id:'msg-'+content,content,chatEpoch:room.state.chatEpoch},player);
 const texts=view=>view.chat.map(m=>m.content);
 await post('原消息',id);
 room.disconnect(id);
 const frames=[];
 const conn={open:true,serialization:'binary',send:frame=>frames.push(unpack(pack(frame)))};
 await host.receive(conn,{type:'takeover',seat:1,token,chatStream:1});
 await post('审批中');
 assert.equal(frames.length,0);
 await host.approve(0);
 assert.deepEqual(frames.find(f=>f.type==='state').view.chat,[]);
 assert.doesNotMatch(JSON.stringify(frames),/原消息|审批中|chatFrom/);
 await post('接管以后');
 assert.equal(frames.find(f=>f.type==='chat-update').message.content,'接管以后');
 host.sendState(conn,id);
 assert.ok(!Object.hasOwn(frames.at(-1).view,'chat'));
 const nonStreaming=[];
 const fallback={open:true,send:frame=>nonStreaming.push(structuredClone(frame))};
 host.sendState(fallback,id);
 assert.deepEqual(texts(nonStreaming[0].view),['接管以后']);
 assert.deepEqual(texts(room.view(other)),['原消息','审批中','接管以后']);
 assert.deepEqual(texts(host.view),texts(room.view(other)));
 room.disconnect(id);
 room.chat(other,{id:'4',content:'新人离线期间'});
 const restored=Room.restore(structuredClone(room.state));
 assert.equal(restored.join({name:'回来'},token),id);
 assert.deepEqual(texts(restored.view(id)),['接管以后','新人离线期间']);
 assert.deepEqual(texts(restored.view(other)),['原消息','审批中','接管以后','新人离线期间']);
 restored.disconnect(id);
 restored.takeover(1,'next-newcomer');
 assert.deepEqual(texts(restored.view(id)),[]);
 restored.chat(id,{id:'5',content:'再次换人'});
 assert.deepEqual(texts(restored.view(id)),['再次换人']);
 restored.clearChat();
 restored.chat(other,{id:'6',content:'清空以后'});
 assert.deepEqual(texts(restored.view(id)),['清空以后']);
 assert.deepEqual(texts(restored.view(other)),['清空以后']);
});

function attach(peer,t){
 const conn=new EventEmitter();
 Object.assign(conn,{open:true,serialization:'binary',send:frame=>conn.emit('out',unpack(pack(frame))),close(){
  if(!conn.open)return;
  conn.open=false;
  conn.emit('close');
 }});
 peer.emit('connection',conn);
 t.after(()=>conn.close());
 return conn;
}

async function exchange(conn,frame,expected){
 return new Promise(resolve=>{
  function onFrame(response){
   if(!expected.includes(response.type))return;
   conn.off('out',onFrame);
   resolve(response);
  }
  conn.on('out',onFrame);
  conn.emit('data',unpack(pack(frame)));
 });
}

async function openRoom(protocol,peer,key,conn){
 const hello=nonce();
 if(protocol==='long')return exchange(conn,{type:'hello',secret:key.secret,nonce:hello},['welcome','error']);
 const challenge=await exchange(conn,{type:'hello3',nonce:hello},['challenge3','error']);
 const context=transcript(peer.id,hello,challenge.nonce,await fingerprint(key.publicKey),challenge.salt);
 const password=await passwordKey('fixture password',challenge.salt);
 return exchange(conn,{type:'auth3',proof:await proof(password,'guest:'+context)},['welcome3','error']);
}

for(const protocol of ['short','long'])test(`${protocol} transport accepts a large team body only in the joined room`,{timeout:8000},async t=>{
 assert.ok(large.length>70000);
 assert.ok(pack({content:large}).byteLength>16300);
 const {host,room}=hostFixture();
 const peer=new EventEmitter(),key=await identity();
 peer.id=key.peerId;
 if(protocol==='short'){
  const salt=nonce();
  key.password={salt,key:await passwordKey('fixture password',salt)};
 }
 const start=protocol==='short'?listenShort:listen;
 t.after(start(peer,key,{connected(){},closed(){},
  teamChat:(conn,frame)=>host.acceptsTeamChatBody(conn,frame),message:(conn,frame)=>host.receive(conn,frame)}));
 const command={type:'chat',id:'long-message'+'a'.repeat(71000),requestId:'long-request'+'b'.repeat(82000),chatEpoch:0,content:large};
 assert.equal((await exchange(attach(peer,t),command,['error'])).message,'消息格式错误');
 const conn=attach(peer,t);
 assert.match((await openRoom(protocol,peer,key,conn)).type,/^welcome3?$/);
 assert.equal((await exchange(conn,command,['error'])).message,'消息格式错误');
 assert.equal((await exchange(conn,{type:'join',token:guestToken,profile:{name:'来宾'},chatStream:1},['state','error'])).type,'state');
 assert.equal((await exchange(conn,{...command,unknownControlField:large},['error'])).message,'消息格式错误');
 const update=once(conn,'out');
 assert.equal((await exchange(conn,command,['ack','error'])).type,'ack');
 const [message]=await update;
 assert.equal(message.type,'chat-update');
 assert.equal(message.message.content,large);
 assert.equal(room.state.chat[0].content,large);
 assert.equal(room.state.chat[0].id,command.id);
 const fromHost=large+'\n房主尾标';
 const hostUpdate=once(conn,'out');
 await host.send('chat',{content:fromHost});
 assert.equal((await hostUpdate)[0].message.content,fromHost);
 assert.deepEqual(room.state.chat.map(row=>row.content),[large,fromHost]);
 const reconnect=attach(peer,t);
 assert.match((await openRoom(protocol,peer,key,reconnect)).type,/^welcome3?$/);
 const state=await exchange(reconnect,{type:'join',token:guestToken,profile:{name:'来宾'},chatStream:1},['state','error']);
 assert.deepEqual(state.view.chat.map(row=>row.content),[large,fromHost]);
});

test('guest chat waits for matching durable acknowledgement and survives reconnect without duplicating',async()=>{
 const {host,room}=hostFixture();
 const guestId=room.join({name:'来宾'},guestToken);
 const {guest,outgoing}=guestFixture(host,guestId);
 const first=guest.send('chat',{content:'保留这份草稿'});
 assert.equal(typeof first?.then,'function');
 const [request]=outgoing;
 let confirmed;
 void first.then(result=>{confirmed=result;});
 guest.guestReceive({type:'ack',requestId:'另外一条'});
 await Promise.resolve();
 assert.equal(confirmed,undefined);
 guest.guestReceive({type:'error',requestId:request.requestId,message:'房主存档暂时不可用'});
 assert.equal(await first,false);
 assert.equal(guest.chatError,'房主存档暂时不可用');

 const second=guest.send('chat',{content:'确认后再清空'});
 const retry=outgoing.at(-1);
 guest.connected=false;
 guest.connection.open=false;
 guest.connection.open=true;
 guest.connected=true;
 guest.resendRequests();
 assert.deepEqual(outgoing.at(-1),retry);
 guest.guestReceive({type:'ack',requestId:request.requestId});
 assert.equal(guest.requests.has(retry.requestId),true);
 room.chat(guestId,retry);
 guest.guestReceive({type:'state',view:room.view(guestId),myId:guestId});
 assert.equal(await second,true);
 assert.equal(guest.requests.size,0);
 assert.equal(guest.view.chat.length,1);
 const cleared=guest.send('chat',{content:'清除前的草稿'});
 room.clearChat();
 guest.guestReceive({type:'chat-update',roomId:room.state.id,chatEpoch:1,revision:room.state.revision,message:null});
 assert.equal(await cleared,false);
 assert.deepEqual(guest.view.chat,[]);
 const closing=guest.send('chat',{content:'离开前的草稿'});
 guest.close();
 assert.equal(await closing,false);
});

test('an own durable chat update confirms only its matching pending message before the optional ack arrives',async t=>{
 const {host,room}=hostFixture();
 const guestId=room.join({name:'来宾'},guestToken);
 const {guest,outgoing}=guestFixture(host,guestId);
 t.after(()=>guest.close());
 const draft1=guest.send('chat',{content:'第一条'}),a=outgoing.at(-1);
 const draft2=guest.send('chat',{content:'第二条'}),b=outgoing.at(-1);
 const deliver=message=>guest.guestReceive({type:'chat-update',roomId:room.state.id,chatEpoch:0,revision:++room.state.revision,message});
 deliver({id:a.id,playerId:'different-seat',content:'其他玩家'});
 assert.equal(guest.requests.size,2);
 deliver({id:b.id,playerId:guestId,content:b.content});
 assert.equal(guest.requests.has(b.requestId),false);
 assert.equal(await draft2,true);
 assert.equal(guest.requests.has(a.requestId),true);
 guest.guestReceive({type:'ack',requestId:b.requestId});
 assert.equal(guest.requests.has(a.requestId),true);
 guest.guestReceive({type:'error',requestId:a.requestId,message:'第一条落盘失败'});
 assert.equal(await draft1,false);
 assert.equal(guest.requests.size,0);
});
