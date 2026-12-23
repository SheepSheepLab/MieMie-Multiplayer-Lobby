import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {pack,unpack} from 'peerjs-js-binarypack';
import {Controller} from '../src/controller.mjs';
import {Room} from '../src/room.mjs';
import {ownHiddenActionText,prepareActionSegments} from '../src/action-segments.mjs';
import {fingerprint,nonce,passwordKey,proof,transcript,verify} from '../src/short-auth.mjs';
import {listenShort} from '../src/short-transport.mjs';
import {identity,listen} from '../src/transport.mjs';

function fixtureConnection(peer,t){
  const conn=new EventEmitter();
  conn.open=true;
  conn.send=frame=>conn.emit('outgoing',frame);
  conn.close=()=>{
    if(!conn.open)return;
    conn.open=false;
    conn.emit('close');
  };
  peer.emit('connection',conn);
  t.after(()=>conn.close());
  return conn;
}

async function exchange(conn,frame){
  const response=once(conn,'outgoing');
  conn.emit('data',frame);
  return (await response)[0];
}

async function authenticate(protocol,conn,peer,key,password){
  const hello=nonce();
  if(protocol==='long'){
    const answer=await exchange(conn,{type:'hello',secret:password,nonce:hello});
    if(answer.type==='welcome'){
      assert.equal(await fingerprint(answer.publicKey),await fingerprint(key.publicKey));
      assert.equal(await verify(answer.publicKey,`${key.peerId}:${hello}`,answer.signature),true);
    }
    return answer;
  }
  const challenge=await exchange(conn,{type:'hello3',nonce:hello});
  const fp=await fingerprint(challenge.publicKey);
  assert.equal(fp,await fingerprint(key.publicKey));
  const context=transcript(peer.id,hello,challenge.nonce,fp,challenge.salt);
  assert.equal(await verify(challenge.publicKey,context,challenge.signature),true);
  const guestKey=await passwordKey(password,challenge.salt);
  const answer=await exchange(conn,{type:'auth3',proof:await proof(guestKey,'guest:'+context)});
  if(answer.type==='welcome3')assert.equal(await verify(challenge.publicKey,'welcome:'+context,answer.signature),true);
  return answer;
}

for(const protocol of ['short','long'])test(`${protocol} 邀请认证后保留长身份，其他包和原入房权限仍按既有判据`,{timeout:8000},async t=>{
  const room=Room.create({name:'房主'},'fixture-host','测试房间');
  const controller=new Controller({},{}),peer=new EventEmitter();
  controller.room=room;
  const key=await identity(),password=protocol==='short'?'fixture password':key.secret;
  peer.id=key.peerId;
  if(protocol==='short'){
    const salt=nonce();
    key.password={salt,key:await passwordKey(password,salt)};
  }
  const profile={name:' 来宾身份 ',description:' 多行原文\n'.repeat(12000)+'\n尾标'};
  assert.ok(profile.description.length>70000);
  const token=nonce(),joins=[];
  const teardown=(protocol==='short'?listenShort:listen)(peer,key,{
    connected(){},closed(){},
    publicAction:(conn,frame)=>controller.acceptsPublicActionBody(conn,frame),
    privateAction:(conn,frame)=>controller.acceptsPrivateActionBody(conn,frame),
    message(conn,frame){
      joins.push(frame.type);
      controller.broadcast=()=>conn.send({type:'state'});
      return controller.receive(conn,frame);
    },
  });
  t.after(teardown);
  const join={type:'join',token,expectedRoom:room.state.id,profile};
  const unverified=fixtureConnection(peer,t);
  assert.equal((await exchange(unverified,join)).message,'消息格式错误');
  const wrong=fixtureConnection(peer,t);
  assert.match((await authenticate(protocol,wrong,peer,key,'wrong')).message,/入房密码不正确|邀请码无效/);
  assert.deepEqual(joins,[]);

  const conn=fixtureConnection(peer,t);
  assert.match((await authenticate(protocol,conn,peer,key,password)).type,/^welcome3?$/);
  assert.equal((await exchange(conn,{type:'persona',profile})).message,'请先加入房间');
  assert.equal((await exchange(conn,{...join,expectedRoom:'wrong-room'})).message,'主机暂时无法接受本房间的重连');
  assert.equal((await exchange(conn,{...join,token:'invalid'})).message,'重连凭据无效');
  assert.equal((await exchange(conn,{...join,profile:{...profile,description:{content:profile.description}}})).message,'消息格式错误');
  assert.equal((await exchange(conn,{...join,profile:{...profile,extra:profile.description}})).message,'消息格式错误');
  assert.equal((await exchange(conn,{...join,requestId:profile.description})).message,'消息格式错误');
  assert.equal((await exchange(conn,{type:'action',profile})).message,'消息格式错误');
  assert.equal(room.state.players.filter(Boolean).length,1);

  assert.equal((await exchange(conn,join)).type,'state');
  const guestId=controller.connections.get(conn);
  assert.equal(room.player(guestId).name,profile.name);
  assert.equal(room.player(guestId).description,profile.description);
  const changed={name:'新身份',description:profile.description+'\n变更尾标'};
  assert.equal((await exchange(conn,{type:'persona',profile:changed})).type,'ack');
  assert.equal(room.player(guestId).description,changed.description);
  assert.equal((await exchange(conn,{type:'persona',profile:{name:'无描述旧用法'}})).type,'ack');
  assert.equal(room.player(guestId).description,'');
  room.ready(guestId,true);
  room.start('linked chat',[]);
  assert.equal((await exchange(conn,{type:'persona',profile})).message,'开局后本局身份已锁定');
  assert.equal(room.player(guestId).name,'无描述旧用法');
  const action={type:'action',id:'guest-action'+'a'.repeat(71000),requestId:'action-request'+'b'.repeat(82000),round:1,content:profile.description};
  const stranger=fixtureConnection(peer,t);
  assert.equal((await exchange(stranger,action)).message,'消息格式错误');
  const unseated=fixtureConnection(peer,t);
  assert.match((await authenticate(protocol,unseated,peer,key,password)).type,/^welcome3?$/);
  assert.equal((await exchange(unseated,action)).message,'消息格式错误');
  assert.equal((await exchange(conn,{...action,round:2})).message,'消息格式错误');
  assert.equal((await exchange(conn,{...action,unknownControlField:profile.description})).message,'消息格式错误');
  assert.equal((await exchange(conn,{...action,segments:[]})).message,'消息格式错误');
  assert.equal((await exchange(conn,action)).message,'请等待房主先公布行动');
  room.action(room.state.players[0].id,{id:'host-action',round:1,content:'房主先行动'});
  assert.equal((await exchange(conn,action)).type,'ack');
  assert.equal(room.state.actions[1].content,profile.description);
  assert.equal(room.state.actions[1].id,action.id);
  for(const visibility of ['hidden','mixed']){
    const privateRoom=Room.create({name:'房主'},'host-private','测试隐私房间',visibility);
    const privateGuest=privateRoom.join({name:'来宾'},token);
    privateRoom.ready(privateGuest,true);
    privateRoom.start('linked chat',[]);
    controller.room=privateRoom;
    controller.connections.set(conn,privateGuest);
    assert.equal((await exchange(conn,action)).message,'消息格式错误');
    assert.equal(privateRoom.state.actions.length,0);
    const hostId=privateRoom.state.players[0].id;
    privateRoom.action(hostId,{id:'host-first',round:1,segments:prepareActionSegments('房主先行动',visibility)});
    const secretText='暗幕🌙 '.repeat(15000)+'章节尾标';
    const command=visibility==='hidden'?secretText:'街道仍亮着。~~'+secretText+'~~就此出发。';
    const frame={type:'action',id:'private-action',requestId:'private-action-request',round:1,segments:prepareActionSegments(command,visibility)};
    assert.ok(JSON.stringify(frame).length>70000);
    assert.equal((await exchange(conn,frame)).message,'消息格式错误','未协商隐私能力的连接不接收大隐私包');
    controller.privateActionPeers=new WeakSet([conn]);
    assert.equal((await exchange(unseated,frame)).message,'消息格式错误');
    assert.equal((await exchange(conn,{...frame,round:2})).message,'消息格式错误');
    assert.equal((await exchange(conn,{...frame,unexpected:secretText})).message,'消息格式错误');
    assert.equal((await exchange(conn,{...frame,segments:[{hidden:true,encoded:'wrong!',length:3}]})).message,'隐藏段落必须由提交端编码');
    assert.equal((await exchange(conn,unpack(pack(frame)))).type,'ack');
    assert.deepEqual(privateRoom.state.actions[1].segments,frame.segments);
    assert.equal(ownHiddenActionText(privateRoom.view(privateGuest).actions[1].segments.find(part=>part.hidden)),secretText);
    assert.ok(!JSON.stringify(privateRoom.view(hostId).actions[1]).includes(frame.segments.find(part=>part.hidden).encoded));
    controller.privateActionPeers=new WeakSet();
  }
});

for(const protocol of ['short','long'])test(`${protocol} 未认证的空闲连接会释放，已认证连接的入房处理不设累计时限`,async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const peer=new EventEmitter(),key=await identity();
  peer.id=key.peerId;
  const password=protocol==='short'?'合成房间密码':key.secret;
  if(protocol==='short'){
    const salt=nonce();
    key.password={salt,key:await passwordKey(password,salt)};
  }
  const events=[];
  let done;
  const pending=new Promise(resolve=>{done=resolve;});
  const reset=(protocol==='short'?listenShort:listen)(peer,key,{
    connected(){events.push('connected');},
    closed(){events.push('closed');},
    async message(conn,m){
      assert.equal(m.type,'join');
      events.push('arrived');
      await pending;
      events.push('accepted');
      conn.send({type:'state'});
    },
  });
  t.after(reset);
  const idle=fixtureConnection(peer,t);
  const verified=fixtureConnection(peer,t);
  assert.match((await authenticate(protocol,verified,peer,key,password)).type,/^welcome3?$/);
  await new Promise(resolve=>setImmediate(resolve));
  const response=exchange(verified,{type:'join',token:nonce(),profile:{name:'合法的来宾'}});
  assert.deepEqual(events,['connected','arrived']);
  t.mock.timers.tick(181000);
  assert.equal(idle.open,false);
  assert.equal(verified.open,true);
  assert.deepEqual(events,['connected','arrived','closed']);
  done();
  assert.equal((await response).type,'state');
  assert.deepEqual(events,['connected','arrived','closed','accepted']);
  assert.deepEqual(await exchange(verified,{type:'ping'}),{type:'pong'});
});
