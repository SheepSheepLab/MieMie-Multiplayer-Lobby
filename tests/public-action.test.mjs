import test from 'node:test';
import assert from 'node:assert/strict';
import {Controller} from '../src/controller.mjs';
import {Room} from '../src/room.mjs';

function guestFixture(){
  const frames=[];
  const client=new Controller({}, {});
  Object.assign(client, {
    mode:'guest', connected:true, closed:false, myId:'guest-1',
    view:{id:'room-1',round:1,actionVisibility:'public',phase:'actions',revision:0,actions:[],results:[]},
    connection:{open:true,send:frame=>frames.push(frame),close(){}},
  });
  return {client,frames};
}

test('公开行动能锁定超过旧限制的完整正文，保留 Unicode 与首尾空白',()=>{
  const room=Room.create({name:'房主'},'host','测试房间');
  const guest=room.join({name:'来宾'},'guest');
  room.ready(guest,true);
  room.start('linked',[]);
  const content=' \n前标🌙'+ 't'.repeat(12001)+'末标\n ';
  room.action(room.state.players[0].id,{id:'host-action',round:1,content});
  room.action(guest,{id:'guest-action',round:1,content});
  assert.equal(room.state.phase,'ready');
  assert.deepEqual(room.state.frozen.actions.map(action=>action.content),[content,content]);
});

test('来宾公开行动只有匹配确认后完成，明确拒绝不会当成成功',async()=>{
  const {client,frames}=guestFixture();
  let done;
  const pending=client.send('action',{content:'第一份草稿'});
  assert.equal(typeof pending?.then,'function');
  void pending.then(value=>{done=value;});
  const [request]=frames;
  assert.equal(client.publicActionPending,true);
  assert.equal(client.send('action',{content:'未确认时不能发另一份'}),false);
  assert.equal(frames.length,1);
  client.guestReceive({type:'ack',requestId:'previous-request'});
  await Promise.resolve();
  assert.equal(done,undefined);
  client.guestReceive({type:'error',requestId:request.requestId,message:'房主拒绝了动作'});
  assert.equal(await pending,false);
  assert.equal(client.actionError,'房主拒绝了动作');
  assert.equal(client.publicActionPending,false);
  const retry=client.send('action',{content:'修改后的草稿'});
  client.guestReceive({type:'ack',requestId:request.requestId});
  assert.equal(client.publicActionPending,true);
  client.guestReceive({type:'ack',requestId:frames[1].requestId});
  assert.equal(await retry,true);
});

test('重连复用行动编号，已接受的行动可由房间状态确认',async()=>{
  const {client,frames}=guestFixture();
  const pending=client.send('action',{content:'断线前行动'});
  const [original]=frames;
  client.connection.open=false;
  client.connected=false;
  assert.equal(client.publicActionPending,true);
  client.connected=true;
  client.connection.open=true;
  client.resendRequests();
  assert.deepEqual(frames,[original,original]);
  const ownAction={id:original.id,round:1,playerId:client.myId,content:original.content};
  client.guestReceive({type:'state',myId:client.myId,view:{...client.view,revision:1,actions:[ownAction]}});
  assert.equal(await pending,true);
  assert.equal(client.requests.size,0);
  client.resendRequests();
  assert.equal(frames.length,2);
});

test('本轮结束但没有提交证据时保留原稿，换房不会让旧确认生效',async()=>{
  const {client,frames}=guestFixture();
  const stale=client.send('action',{content:'来不及确认的稿件'});
  client.guestReceive({type:'state',myId:client.myId,view:{...client.view,revision:1,round:2}});
  assert.equal(await stale,false);
  assert.equal(client.requests.size,0);
  const beforeLeaving=client.send('action',{content:'离开前的稿件'});
  const prior=frames[1];
  client.close();
  assert.equal(await beforeLeaving,false);
  Object.assign(client,{
    mode:'guest',connected:true,closed:false,myId:'guest-2',
    view:{id:'room-2',round:1,actionVisibility:'public',actions:[],results:[]},
    connection:{open:true,send:frame=>frames.push(frame),close(){}},
  });
  const freshResult=client.send('action',{content:'另一间房的稿件'});
  client.guestReceive({type:'ack',requestId:prior.requestId});
  assert.equal(client.publicActionPending,true);
  client.guestReceive({type:'ack',requestId:frames[2].requestId});
  assert.equal(await freshResult,true);
});

test('丢失确认时，同一已完成回合的记录能证明行动已经提交',async()=>{
  const {client,frames}=guestFixture();
  const pending=client.send('action',{content:'已锁定但确认丢失'});
  const [request]=frames;
  const action={id:request.id,round:request.round,playerId:client.myId};
  client.guestReceive({type:'state',myId:client.myId,view:{
    ...client.view,revision:1,round:2,results:[{round:1,actions:[action]}],
  }});
  assert.equal(await pending,true);
  assert.equal(client.requests.size,0);
});
