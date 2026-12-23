// 使用真实大厅两端的签名、验证和连接状态机。只模拟 PeerJS 通道事件顺序和时间，未操作公网。
import test from 'node:test';
import {EventEmitter} from 'node:events';
import assert from 'node:assert/strict';
import {connectShort,listenShort,peerIdFor} from '../src/short-transport.mjs';
import {identity,inviteFor,connect,listen} from '../src/transport.mjs';
const immediate=()=>new Promise(r=>setImmediate(r));
for(const format of ['short','long'])for(const timing of ['普通','慢建立','慢应答','取消','信令中断','主动退出']){
 test(format+' '+timing,async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:10000});
  const t0=Date.now();
  const waitForNetwork=()=>{for(let i=0;i<185;i++) t.mock.timers.tick(1000);};
  const server=new EventEmitter(),client=new EventEmitter();
  const key=await identity(), code='703681', short=format==='short';
  const invitation =short?code:await inviteFor(key);
  server.id=short?peerIdFor(code):key.peerId;
  const events=[];
  const add=e=>events.push([Date.now()-t0,e]);
  const incoming=new EventEmitter(),outgoing=new EventEmitter();
  let ended=false,accepted=0,delayed,anomaly=false;
  const controller=new AbortController();
  const make=(who,conn,other)=>{
    conn.open=false;conn.peerConnection=Object.assign(new EventTarget(),{iceConnectionState:'checking',connectionState:'connecting',remoteDescription:{sdp:''}});
    conn.send=frame=>{
      if(!conn.open||ended){anomaly=true;return;}
      add(who+' sends '+frame.type);
      const deliver=()=>{if(!ended)setImmediate(()=>other.emit('data',structuredClone(frame)))};
      if(timing==='慢应答'&&conn===incoming&&/^welcome/.test(frame.type))delayed=deliver;
      else deliver();
    };
    conn.close=()=>{
      if(ended)return;
      ended=true;
      add(who+' close '+conn.peerConnection.iceConnectionState);
      conn.open=other.open=false;
      conn.emit('close');other.emit('close');
    };
  };
  make('server',incoming,outgoing);make('client',outgoing,incoming);
  const dispose=(short?listenShort:listen)(server,key,{connected(){accepted++;add('host authenticated')},closed(){add('host released')},message(){}});
  t.after(()=>{outgoing.close();dispose();});
  client.connect=id=>{assert.equal(id,server.id);server.emit('connection',incoming);add('offer received');return outgoing;};
  const calls={signal:controller.signal,closed(){add('guest released')},message(){}};
  const started=short?connectShort(client,invitation,{},calls):connect(client,invitation,calls);
  const pending=started.then(()=>{add('guest verified');return true},e=>{add('guest rejected '+e.message);return false});
  if(timing==='慢建立')waitForNetwork();
  if(timing==='主动退出')controller.abort();
  if(timing==='信令中断')client.emit('disconnected');
  if(timing==='取消'){outgoing.close();t.mock.timers.tick(200000);}
  if(!ended){
    for(const c of [incoming,outgoing]){
      c.open=true;
      c.peerConnection.iceConnectionState='connected';c.peerConnection.connectionState='connected';
      c.emit('iceStateChanged','connected');c.emit('open');
    }
    if(timing==='慢应答'){
      for(let i=0;i<5000&&!delayed&&!ended;i++)await immediate();
      assert.equal(typeof delayed,'function');
      waitForNetwork();
      delayed();
    }
  }
  const ok=await pending;
  const detail=JSON.stringify(events);
  assert.equal(anomaly,false);assert.ok(accepted<=1);
  assert.equal(ok,!['取消','信令中断','主动退出'].includes(timing),detail);
  for(const event of ['error','close','disconnected'])assert.equal(client.listenerCount(event),0,event);
  assert.equal(accepted,ok?1:0,detail);
  if(ok){
    t.mock.timers.tick(10000);
    await immediate();await immediate();
    assert.ok(events.some(([,s])=>s==='server sends pong'),detail);
    assert.equal(ended,false);
    // Advancing the clock holds setImmediate (and the queued pong) too.
    // The connection is still healthy until the browser reports an actual loss.
    t.mock.timers.tick(46000);
    assert.equal(ended,false,'延迟处理 pong 不能撤掉仍在线的席位');
    outgoing.peerConnection.iceConnectionState='failed';
    outgoing.peerConnection.dispatchEvent(new Event('iceconnectionstatechange'));
    assert.equal(ended,true,'pong 丢失后仍清理真实掉线');
    assert.equal(events.filter(([,s])=>s==='guest released').length,1);
    assert.equal(events.filter(([,s])=>s==='host released').length,1);
  }else assert.equal(ended,true);
 });
}

for(const format of ['short','long'])test(format+' 仅在入站通道打开后回收匿名连接', async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 const peer=new EventEmitter(),key=await identity(),conn=new EventEmitter();
 let closed=0;
 conn.open=false;
 conn.close=()=>{conn.open=false;conn.emit('close');};
 const reset=(format==='short'?listenShort:listen)(peer,key,{
  connected(){assert.fail('缺少身份不能入房');}, closed(){closed++;},message(){assert.fail('匿名消息不能进入大厅');}
 });
 t.after(reset);
 peer.emit('connection',conn);
 t.mock.timers.tick(185000);assert.equal(closed,0);
 conn.open=true;conn.emit('open');
 const limit=format==='short'?20000:15000;
 t.mock.timers.tick(limit-1);assert.equal(closed,0);
 t.mock.timers.tick(1);assert.equal(closed,1);
 assert.equal(conn.open,false);
});

for(const format of ['short','long'])test(format+' 中继替换仅回收同一来宾明确放弃的未开通道，不等 PeerJS 的 close',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 const peer=new EventEmitter(),key=await identity(),closed=[];
 const stop=(format==='short'?listenShort:listen)(peer,key,{
  closed:c=>closed.push(c),connected(){assert.fail('未认证');},message(){assert.fail();}
 });
 t.after(stop);
 const offer=(id,who,replaces,open=false)=>{
  const c=Object.assign(new EventEmitter(),{connectionId:id,peer:who,open,metadata:{replaces},stops:0});
  // PeerJS closes a pending RTCPeerConnection without emitting 'close'.
  c.close=()=>{c.stops++;if(c.open){c.open=false;c.emit('close');}};
  peer.emit('connection',c);
  return c;
 };
 const other=offer('first','other'),live=offer('live','guest',null,true);
 const slow=offer('slow','guest');
 let old=offer('first','guest','live');
 for(let i=0;i<20;i++){
  const next=offer('fallback'+i,'guest',old.connectionId);
  assert.equal(old.stops,1);assert.deepEqual(closed.splice(0),[old]);
  assert.equal(next.stops,0);
  old.emit('close');assert.equal(closed.length,0);
  old=next;
 }
 assert.equal(other.stops,0);assert.equal(live.stops,0);assert.equal(slow.stops,0);
});

test('短号收到正确 hello 后仍须交验证明，不能用一次招呼无限占位',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 const peer=new EventEmitter(),key=await identity(),conn=new EventEmitter();
 peer.id=peerIdFor('703681');conn.open=true;
 conn.close=()=>{conn.open=false;conn.emit('close');};
 const challenge=new Promise(resolve=>conn.send=resolve);
 const reset=listenShort(peer,key,{connected(){assert.fail('缺少证明');},closed(){},message(){assert.fail();}});
 t.after(reset);
 peer.emit('connection',conn);
 t.mock.timers.tick(19000);
 conn.emit('data',{type:'hello3',nonce:'X'.repeat(32)});
 assert.equal((await challenge).type,'challenge3');
 t.mock.timers.tick(999);assert.equal(conn.open,true);
 t.mock.timers.tick(1);assert.equal(conn.open,false);
});
