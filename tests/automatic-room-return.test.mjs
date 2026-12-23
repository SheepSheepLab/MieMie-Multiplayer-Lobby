// Use the real controller, signatures, state messages and resume store. Only the
// transport events, disk delay and wall clock are driven by the fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Controller} from '../src/controller.mjs';
import {identity} from '../src/transport.mjs';
import {peerIdFor} from '../src/short-transport.mjs';

const step=()=>new Promise(resolve=>setImmediate(resolve));
async function until(check,message){
 for(let n=0;n<20000;n++){
  if(check())return;
  await step();
 }
 assert.fail(message);
}
function memory(){
 const rows=new Map();
 return {getItem:key=>rows.get(key)??null,setItem:(key,value)=>rows.set(key,value),removeItem:key=>rows.delete(key)};
}

async function roomPair(t,mode='short'){
 t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:10000});
 const net={opens:0,joins:0,welcome:0,proofs:0,clients:[],linked:true};
 const code='237611';
 const transport={
  identity,
  allocatePeer:async()=>({code,peer:await transport.openPeer(peerIdFor(code))}),
  async openPeer(id){
   const peer=Object.assign(new EventEmitter(),{id,channels:new Set()});
   peer.destroy=()=>{
    if(peer.destroyed)return;
    peer.destroyed=true;
    for(const conn of peer.channels)conn.close();
    peer.emit('close');
   };
   if(id){net.server=peer;return peer;}
   net.opens++;net.clients.push(peer);
   peer.connect=target=>{
    const server=net.server;
    const a=new EventEmitter(),b=new EventEmitter();
    let closed=false;
    for(const [conn,other,owner] of [[a,b,server],[b,a,peer]]){
     owner.channels.add(conn);
     conn.open=false;
     conn.send=m=>{
      assert.ok(conn.open);
      if(m.type==='join')net.joins++;
      if(m.type==='hello'||m.type==='auth3')net.proofs++;
      if(m.type.startsWith('welcome'))net.welcome++;
      if(net.skip?.(m))return;
      const data=structuredClone(m);
      setImmediate(()=>{if(!closed)other.emit('data',data);});
     };
     conn.close=()=>{
      if(closed)return;
      closed=true;
      a.open=b.open=false;
      server.channels.delete(a);peer.channels.delete(b);
      a.emit('close');b.emit('close');
     };
    }
    b.peer=target;
    const pc=b.peerConnection=Object.assign(new EventTarget(),{signalingState:'have-local-offer',remoteDescription:null});
    const answer=()=>{
     if(closed)return;
     pc.signalingState='stable';pc.remoteDescription={type:'answer'};
     pc.dispatchEvent(new Event('signalingstatechange'));
    };
    const deliver=()=>{
     if(closed)return;
     if(net.offline){peer.emit('disconnected');return;}
     if(server.destroyed||server.id!==target){
      peer.emit('error',{type:'peer-unavailable'});return;
     }
     answer();
     server.emit('connection',a);
     a.open=b.open=true;a.emit('open');b.emit('open');
    };
    if(net.holdOffers)net.holdOffers.push({answer,deliver,peer,pc});
    else setImmediate(deliver);
    return b;
   };
   return peer;
  }
 };
 const mapStore={
  readHost:async()=>structuredClone(net.saved),
  async writeHost(id,prev,record,signal){
   if(net.writeGate)await net.writeGate;
   signal.throwIfAborted();
   net.saved=structuredClone(record);
   return {current:id,rooms:[{id,role:'host'}]};
  }
 };
 const host=new Controller(memory(),{cancel(){},mapStore,hostChat:()=>({binding:'room'}),
  matchesChat:()=>net.linked,openLinkedChat:async()=>{net.opening=true;await net.chatGate;}
 },undefined,transport);
 const guest=new Controller(memory(),{},undefined,transport,memory());
 t.after(()=>{guest.close();host.close();});
 await host.host({name:'房主'},'同一个房间',false,'public',{mode});
 await guest.join(host.invite,{name:'玩家'});
 await until(()=>guest.view&&guest.connected,'首次入座');
 const id=guest.myId,roomId=host.view.id;
 const back=()=>host.resumeRoom({id:roomId,role:'host'});
 const restored=async()=>{
  await until(()=>guest.connected&&guest.connection===guest.seatedConnection&&host.connections.size===1,'等待恢复原席位');
  assert.equal(guest.view.id,roomId);assert.equal(guest.myId,id);
  assert.equal(guest.view.players[1].id,id);
  assert.equal(guest.error,'');assert.equal(guest.retry,null);
 };
 return {guest,host,net,back,restored};
}
for(const mode of ['short','long']){
 test(mode+' 浏览器持续报告中断时先探通备用，原路恢复则撤回探测，只有备用可用才重连',async t=>{
  const {guest,host,net,restored}=await roomPair(t,mode);
  const conn=guest.connection,pc=conn.peerConnection;
  const held=net.holdOffers=[];
  net.skip=m=>m.type==='pong';
  const state=value=>{
   pc.iceConnectionState=value;
   pc.dispatchEvent(new Event('iceconnectionstatechange'));
  };
  state('disconnected');t.mock.timers.tick(20000);
  await until(()=>held.length===1,'中断后自动探通另一条路线');
  assert.ok(conn.open&&host.view.players[1].online);assert.equal(net.proofs,1);
  state('connected');held[0].deliver();await step();
  assert.ok(held[0].peer.destroyed);assert.equal(guest.connection,conn);
  state('disconnected');t.mock.timers.tick(20000);
  await until(()=>held.length===2,'再度中断可以再次尝试');
  assert.ok(conn.open);assert.equal(net.joins,1);
  net.skip=null;held[1].deliver();
  await until(()=>guest.connection!==conn&&guest.connected,'重新入座');
  await restored();assert.equal(conn.open,false);assert.equal(net.joins,2);
  assert.equal(net.proofs,2);assert.equal(net.opens,3);
  t.mock.timers.tick(30000);await step();assert.equal(net.opens,3);
 });
 test(mode+' 两端仍有通道，延迟处理心跳或从后台唤醒不撤席，真实传输失败自动恢复',async t=>{
  const {guest,host,net,restored}=await roomPair(t,mode);
  const conn=guest.connection,pc=conn.peerConnection;
  let pings=0;
  net.skip=m=>{if(m.type==='ping')pings++;return m.type==='pong';};
  t.mock.timers.tick(185000);await step();
  assert.ok(conn.open&&guest.connected&&host.view.players[1].online);
  assert.equal(net.opens,1);assert.equal(net.joins,1);
  assert.ok(pings>0&&pings<=19);
  net.skip=null;
  pc.connectionState='disconnected';pc.dispatchEvent(new Event('connectionstatechange'));
  t.mock.timers.tick(1000);
  pc.connectionState='connected';pc.dispatchEvent(new Event('connectionstatechange'));
  t.mock.timers.tick(10000);await step();await step();
  assert.equal(guest.connection,conn);assert.ok(conn.open);
  pc.connectionState='failed';pc.dispatchEvent(new Event('connectionstatechange'));
  assert.ok(!guest.connected&&guest.retry!=null);
  t.mock.timers.tick(1500);await restored();
  pc.dispatchEvent(new Event('connectionstatechange'));
  assert.equal(net.joins,2);assert.equal(net.opens,2);
  assert.equal(guest.retry,null);
 });
 test(mode+' 探通备用期间收到原路数据或主动离开都释放探测，不会回到旧房间',async t=>{
  const {guest,net}=await roomPair(t,mode);
  const conn=guest.connection,held=net.holdOffers=[];
  net.skip=m=>m.type==='pong';
  conn.peerConnection.connectionState='disconnected';
  t.mock.timers.tick(20000);await until(()=>held.length===1,'开始探测');
  conn.emit('data',{type:'pong'});
  assert.ok(held[0].peer.destroyed&&conn.open);
  t.mock.timers.tick(20000);await until(()=>held.length===2,'再次探测');
  guest.close();held[1].deliver();
  t.mock.timers.tick(185000);await step();
  assert.ok(held[1].peer.destroyed);assert.equal(net.joins,1);assert.equal(net.opens,3);
  assert.equal(guest.mode,'none');assert.equal(guest.retry,null);
 });
 test(mode+' 立即重连有进度，连点不撤销已回应的连接，旧报错不盖住进度',async t=>{
  const {guest,net,host,back,restored}=await roomPair(t,mode);
  await host.suspendHost();
  t.mock.timers.tick(1500);
  await until(()=>guest.waitingForHost,'自动重连暂未找到房主');
  await back();
  const held=net.holdOffers=[];
  const first=guest.reconnect();
  assert.equal(guest.retryStage,'signaling');
  assert.ok(!guest.waitingForHost);assert.equal(guest.error,'');
  await until(()=>held.length===1,'手动立即发起');
  held[0].answer();
  assert.equal(guest.retryStage,'connecting');
  const repeated=Array.from({length:4},()=>guest.reconnect());
  t.mock.timers.tick(185000);await step();
  assert.equal(held.length,1);assert.ok(!held[0].peer.destroyed);
  held[0].deliver();
  await Promise.all([first,...repeated]);await restored();
  assert.equal(guest.retryStage,null);assert.equal(net.joins,2);
  await guest.reconnect();assert.equal(held.length,1);
 });
 test(mode+' 收到回应后浏览器报告通道已关闭，PeerJS 未发 close 仍自动再连',async t=>{
  const {guest,net,host,back,restored}=await roomPair(t,mode);
  await host.suspendHost();await back();
  const held=net.holdOffers=[];
  guest.resumeConnection();
  await until(()=>held.length===1,'重连协商');
  held[0].answer();net.holdOffers=null;
  held[0].pc.signalingState='closed';
  held[0].pc.dispatchEvent(new Event('signalingstatechange'));
  await until(()=>guest.retry!=null,'底层关闭应结束当前尝试');
  assert.equal(guest.retryStage,null);
  t.mock.timers.tick(8000);
  await restored();assert.equal(net.joins,2);assert.equal(net.opens,3);
 });
 test(mode+' 房主收到过期的连接应答通知，不打扰在线席位，真实断线仍能恢复',async t=>{
  const {guest,host,net,restored}=await roomPair(t,mode);
  const channel=guest.connection;
  const changes=t.mock.method(host,'notify');
  const expired={type:'peer-unavailable',message:'Could not connect to peer old-probe'};
  net.server.emit('error',expired);
  assert.equal(host.error,'');
  assert.equal(changes.mock.callCount(),0);
  assert.ok(host.connected&&host.view.players[1].online&&guest.connected);
  assert.equal(guest.connection,channel);
  assert.equal(net.opens,1);
  channel.close();
  await until(()=>!host.view.players[1].online&&!guest.connected,'通道关闭才将成员标为离线');
  t.mock.timers.tick(1500);
  await restored();
  assert.notEqual(guest.connection,channel);
  assert.equal(net.joins,2);
 });
 test(mode+' 收到应答后底层静默关闭，没有 close 事件仍能继续重连',async t=>{
  const {guest,net,host,back,restored}=await roomPair(t,mode);
  await host.suspendHost();await back();
  const held=net.holdOffers=[];
  guest.resumeConnection();await until(()=>held.length===1,'原请求');
  held[0].answer();
  t.mock.timers.tick(185000);await step();
  assert.equal(net.opens,2);assert.ok(!held[0].peer.destroyed);
  held[0].pc.signalingState='closed';
  net.holdOffers=null;
  t.mock.timers.tick(8000);await until(()=>guest.retry!=null,'继续重连');
  t.mock.timers.tick(8000);await restored();
  assert.equal(net.joins,2);assert.equal(net.opens,3);
 });
 test(mode+' 过期应答不覆盖已有错误，房主仍能看到真实信令与房间号故障',async t=>{
  const {host,net}=await roomPair(t,mode);
  host.error='房间资源读取失败';
  net.server.emit('error',{type:'peer-unavailable',message:'过期应答'});
  assert.equal(host.error,'房间资源读取失败');
  const message='Could not connect to peer test';
  net.server.emit('error',{type:'socket-error',message});
  assert.equal(host.error,message);
  net.server.emit('error',{type:'unavailable-id',message:'ID is taken'});
  assert.match(host.error,/房间号被占用/);
 });
 test(mode+' PeerJS 在通道打开前静默关闭，仍能恢复原席位',async t=>{
  const {guest,net,host,back,restored}=await roomPair(t,mode);
  await host.suspendHost();await back();
  const held=net.holdOffers=[];
  guest.resumeConnection();
  await until(()=>held.length===1,'原请求');
  held[0].pc.signalingState='closed';
  net.holdOffers=null;
  t.mock.timers.tick(8000);
  await until(()=>guest.retry!=null,'底层已关闭，继续重连');
  t.mock.timers.tick(8000);
  await restored();assert.equal(net.joins,2);assert.equal(net.opens,3);
 });
 test(mode+' 已发出 offer 但信令无应答，新通道打开后才替代原通道，身份只验证一次',async t=>{
  const {guest,net,host,back,restored}=await roomPair(t,mode);
  await host.suspendHost();await back();
  const held=net.holdOffers=[];
  guest.resumeConnection();
  await until(()=>held.length===1,'首次自动请求');
  t.mock.timers.tick(8000);
  await until(()=>held.length===2,'单独探通新通道');
  assert.ok(!held[0].peer.destroyed);
  assert.equal(net.proofs,1);assert.equal(net.joins,1);
  held[1].deliver();held[0].deliver();
  await restored();
  assert.ok(held[0].peer.destroyed);
  assert.equal(guest.peer,held[1].peer);
  assert.equal(net.proofs,2);assert.equal(net.joins,2);
  assert.equal(guest.peer.listenerCount('error'),0);
 });
 test(mode+' 原请求晚到应答时撤回备用，不打断已经开始的慢速建连',async t=>{
  const {guest,net,host,back,restored}=await roomPair(t,mode);
  await host.suspendHost();await back();
  const held=net.holdOffers=[];
  guest.resumeConnection();
  await until(()=>held.length===1,'首次自动请求');
  t.mock.timers.tick(8000);await until(()=>held.length===2,'备用通道');
  held[0].answer();assert.ok(held[1].peer.destroyed);
  t.mock.timers.tick(185000);await step();
  assert.ok(!held[0].peer.destroyed);assert.equal(held.length,2);
  held[1].deliver();held[0].deliver();
  await restored();assert.equal(guest.peer,held[0].peer);
  assert.equal(net.proofs,2);assert.equal(net.joins,2);
 });
 test(mode+' 房主离开、慢速恢复对话和存档，未手动重连也能回到原房间',async t=>{
  const {guest,host,net,back,restored}=await roomPair(t,mode);
  const old=guest.view;
  await host.suspendHost();
  assert.ok(!guest.connected&&guest.view===old);
  t.mock.timers.tick(1500);
  await until(()=>guest.retry!=null&&guest.waitingForHost,'房主尚未回来');
  assert.match(guest.retryFailure.message,/未找到房主/);
  assert.equal(guest.error,'','等待房主不表示来宾网络出错');
  const chat=Promise.withResolvers(),disk=Promise.withResolvers();
  net.saved.state.chatRef={chatId:'原来的对话'};
  net.chatGate=chat.promise;net.writeGate=disk.promise;
  const resuming=back();
  await until(()=>net.opening,'房间号已上线，聊天正在加载');
  t.mock.timers.tick(3000);
  await until(()=>net.proofs===2,'已在加载对话期间接到新连接');
  await step();
  const opens=net.opens;
  for(let n=0;n<3;n++)guest.resumeConnection();
  // Legitimate authenticated waiting has no fixed deadline.
  t.mock.timers.tick(185000);
  assert.equal(net.welcome,1);
  assert.equal(net.opens,opens);
  assert.equal(guest.connected,false);
  assert.equal(guest.view,old);
  chat.resolve();await step();t.mock.timers.tick(185000);
  assert.equal(net.joins,1);
  assert.equal(guest.connected,false);
  disk.resolve();await resuming;await restored();
  assert.equal(net.joins,2);
  assert.equal(net.opens,opens);
  t.mock.timers.tick(8000);await step();
  assert.equal(net.opens,opens);
 });
 test(mode+' 信令恢复及切回房间时只重新入座一次，不把等待中的席位标成已连接',async t=>{
  const {guest,host,net,back,restored}=await roomPair(t,mode);
  await host.suspendHost();
  net.offline=true;
  await assert.rejects(guest.reconnect(),/PeerJS 信令服务的连接已断开/);
  assert.ok(guest.retry!=null);
  net.linked=false;net.offline=false;
  await back();
  guest.resumeConnection();guest.resumeConnection();
  await until(()=>guest.error.includes('暂时离开'),'原对话暂未打开，保持连接');
  host.broadcast();host.broadcast();
  t.mock.timers.tick(1000);await step();
  assert.ok(guest.connection.open&&!guest.connected);
  assert.equal(net.joins,1);
  assert.equal(net.opens,3);
  net.linked=true;host.refreshHostChat();host.broadcast();
  await restored();
  assert.equal(net.joins,2);
  assert.equal(net.opens,3);
  const prior=guest.peer;
  prior.emit('disconnected');
  assert.ok(guest.connected);
  assert.equal(guest.error,'');
  assert.equal(guest.retry,null);
 });
}
test('多个未收到答复的备用探测不堆积，主动离开全部释放，不再入座',async t=>{
 const {guest,net,host,back}=await roomPair(t);
 await host.suspendHost();await back();
 const held=net.holdOffers=[];
 guest.resumeConnection();
 await until(()=>held.length===1,'原连接');
 for(let k=1;k<=4;k++){
  t.mock.timers.tick(8000);await until(()=>held.length===k+1,'单路备用');
  assert.equal(held.filter(p=>!p.peer.destroyed).length,2);
  if(k<4)t.mock.timers.tick(10000);
 }
 assert.ok(!held[0].peer.destroyed);
 await guest.leave();t.mock.timers.tick(185000);await step();
 assert.equal(net.opens,6);assert.equal(net.joins,1);
 assert.ok(held.every(p=>p.peer.destroyed));
});
test('断线时主动退房或切换任务，取消之前的自动重连',async t=>{
 const {host,guest,net,back}=await roomPair(t);
 await host.suspendHost();
 assert.ok(guest.retry!=null);
 await guest.leave();
 await back();guest.resumeConnection();
 t.mock.timers.tick(180000);await step();
 assert.equal(guest.mode,'none');
 assert.equal(guest.retry,null);
 assert.equal(host.connections.size,0);
 assert.equal(net.opens,1);
});
test('席位快照发出后才切走对话，返回时自动重发一次加入，已确认的队聊消息不重发',async t=>{
 const {host,guest,net,back,restored}=await roomPair(t);
 let chatRequests=0,drop=true;
 net.skip=m=>{
  if(m.type==='chat')chatRequests++;
  return drop&&['ack','chat-update','state'].includes(m.type);
 };
 const accepted=guest.send('chat',{content:'正在等待回执'});
 await until(()=>host.room.state.chat.length===1,'房主应已写入队聊');
 await step();assert.equal(guest.teamChatReceipts.size,1);
 await host.suspendHost();drop=false;
 await back();
 const receive=host.receive.bind(host);
 let paused=false;
 host.receive=(conn,m)=>{
  if(m.type==='join'&&!paused){paused=true;net.linked=false;host.refreshHostChat();}
  return receive(conn,m);
 };
 guest.resumeConnection();
 await until(()=>guest.error.includes('暂时离开'),'席位快照之后暂停');
 assert.ok(!guest.connected);
 net.linked=true;host.refreshHostChat();
 await restored();
 assert.ok(await accepted);
 assert.equal(chatRequests,1);assert.equal(net.joins,3);assert.equal(guest.requests.size,0);
 assert.equal(host.room.state.chat.length,1);
});
test('同一个信令地址换了房主，凭据校验失败后不继续重试或发送加入请求',async t=>{
 const {host,guest,net,back}=await roomPair(t);
 await host.suspendHost();
 net.saved.key={...await identity(),peerId:net.saved.key.peerId};
 await back();guest.resumeConnection();
 await until(()=>guest.error.includes('身份已改变'),'阻止错误的房主');
 assert.equal(guest.retry,null);assert.equal(net.joins,1);
 t.mock.timers.tick(60000);await step();
 assert.equal(net.opens,2);
});
test('被移出、接到结束通知都不能自动再加入',async t=>{
 const {host,guest,net}=await roomPair(t);
 await host.kick(1);
 await until(()=>guest.closed,'成员收到移出通知');
 assert.match(guest.error,/已被房主移出/);
 guest.resumeConnection();t.mock.timers.tick(30000);await step();
 assert.equal(net.opens,1);
 await guest.join(host.invite,{name:'玩家'});
 await until(()=>guest.view&&guest.connected,'主动使用邀请重新加入');
 await host.commitRoom(host.room,()=>host.room.end());host.broadcast();
 await until(()=>guest.closed,'成员收到房间结束');
 assert.match(guest.error,/已结束联机/);
 guest.resumeConnection();t.mock.timers.tick(30000);await step();
 assert.equal(net.opens,2);
});
test('相同房主恢复了不同的房间，不交出原席位凭据或改加入新房间',async t=>{
 const {host,guest,net,back}=await roomPair(t);
 await host.suspendHost();net.saved.state.id=crypto.randomUUID();
 await back();guest.resumeConnection();
 await until(()=>guest.closed,'不同房间不能自动加入');
 assert.equal(net.joins,1);assert.match(guest.error,/原房间已变更/);
 t.mock.timers.tick(120000);await step();
 assert.equal(net.opens,2);
});
test('重开房间时取消加载，已验证的等待者重新等候下一次真正回房',async t=>{
 const {host,guest,net,back,restored}=await roomPair(t);
 await host.suspendHost();
 const chat=Promise.withResolvers();
 net.saved.state.chatRef={chatId:'慢对话'};
 net.chatGate=chat.promise;
 const opening=back();
 await until(()=>net.opening,'开始加载对话');
 guest.resumeConnection();
 await until(()=>net.proofs===2,'来宾开始认证');
 host.close();
 await until(()=>guest.retry!=null,'中断后应继续等候');
 chat.resolve();await opening;
 assert.equal(net.welcome,1);
 assert.equal(host.mode,'none');
 await back();guest.resumeConnection();await restored();
 assert.equal(net.joins,2);
});
test('掉线期间连续多次重试后仍可恢复，切回前台不重复建连',async t=>{
 const {host,guest,net,back,restored}=await roomPair(t);
 await host.suspendHost();
 for(let n=0;n<20;n++){
  t.mock.timers.tick(8000);
  await until(()=>guest.retry!=null&&guest.waitingForHost,'离线保留重连');
 }
 assert.equal(net.opens,21);
 await back();guest.resumeConnection();guest.resumeConnection();await restored();
 assert.equal(net.opens,22);assert.equal(net.joins,2);
});
