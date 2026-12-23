import test from 'node:test';import assert from 'node:assert/strict';import {Room} from '../src/room.mjs';
import {prepareActionSegments} from '../src/action-segments.mjs';
const p=n=>({name:n,description:n+'的人物设定'});
function fixture(count=4){const r=Room.create(p('同名'),'host','测试');for(let i=1;i<count;i++){const id=r.join(p('同名'),'token'+i,i);r.ready(id,true);}r.start('chat',[]);return r;}
const action=(r,i)=>r.action(r.state.players[i].id,{id:'action'+i,round:r.state.round,content:'行动'+i});
const raw=count=>'共享正文\n'+Array.from({length:count},(_,i)=>`<user${i}><status>私有状态${i}</status></user${i}>`).join('\n');
test('房主和来宾保留酒馆原生的长身份与描述空白',()=>{
 const profile={name:'甲'.repeat(81),description:'\n'+'乙'.repeat(16001)+'  '};
 const room=Room.create(profile,'host','角色身份测试');
 const guest=room.join({name:'来宾',description:''},'guest');
 room.changePersona(guest,profile);
 const players=room.view(guest).players.filter(Boolean);
 for(const player of players)assert.deepEqual({name:player.name,description:player.description},profile);
});
test('纯正文回合不生成空状态或多余换行，断线重连仍是同一楼层',()=>{
 const room=fixture(2),body='第一行\n第二行\n';
 action(room,0);action(room,1);
 const result=room.commit(room.beginGeneration(),body,{requireStatus:false});
 assert.equal(result.story,body);
 assert.ok(result.players.every(p=>p.message===body&&!p.status));
 const id=room.state.players[1].id;
 room.disconnect(id);
 room.join(p('同名'),'token1',1);
 assert.equal(room.view(id).results[0].message,body);
});
test('长回合完整保存，每席只收到自己的状态栏，拒绝缺失状态栏的回复',()=>{
 const room=fixture(2);
 action(room,0);
 action(room,1);
 const attempt=room.beginGeneration(),story='長'.repeat(500001);
 assert.throws(()=>room.commit(attempt,story+'<user0><status>私有状态0</status></user0>'),/user1/);
 assert.equal(room.state.results.length,0);
 const reply=story+'\n'+raw(2);
 const result=room.commit(attempt,reply);
 assert.equal(result.raw,reply);
 assert.equal(result.story,story+'\n共享正文');
 const guest=room.view(room.state.players[1].id).results[0];
 assert.equal(guest.message,result.story+'\n\n<status>私有状态1</status>');
 assert.doesNotMatch(guest.message,/私有状态0/);
});
test('2–4人：房主先行动、全员锁定、一次提交、状态隔离',()=>{for(let count=2;count<=4;count++){const r=fixture(count);assert.throws(()=>action(r,1),/房主/);action(r,0);assert.equal(action(r,0).id,'action0');for(let i=1;i<count;i++)action(r,i);assert.equal(r.state.phase,'ready');assert.throws(()=>r.action(r.state.players[1].id,{id:'changed',round:1,content:'篡改'}),/锁定/);const attempt=r.beginGeneration();assert.throws(()=>r.beginGeneration());r.commit(attempt,raw(count));assert.equal(r.state.round,2);for(let i=0;i<count;i++){const view=r.view(r.state.players[i].id);assert.equal(view.results[0].status,`<status>私有状态${i}</status>`);for(let j=0;j<count;j++)if(i!==j)assert.ok(!JSON.stringify(view).includes('私有状态'+j));assert.ok(!JSON.stringify(view).includes('token'));}assert.throws(()=>r.commit(attempt,raw(count)));}});
test('生成失败保留冻结行动，可取消及重试，拒收过期结果',()=>{const r=fixture(2);action(r,0);action(r,1);const old=r.beginGeneration();assert.throws(()=>r.commit(old,'缺状态'));r.fail(old,'缺状态');assert.equal(r.state.results.length,0);const next=r.beginGeneration();assert.throws(()=>r.commit(old,raw(2)));r.commit(next,raw(2));assert.equal(r.state.results.length,1);});
test('原玩家重连保留角色；接管需要离线且保留身份、行动',()=>{const r=fixture(2);action(r,0);action(r,1);const id=r.state.players[1].id;r.disconnect(id);assert.equal(r.join(p('新名字'),'token1',3),id);assert.equal(r.player(id).name,'同名');assert.throws(()=>r.takeover(1,'replacement'));r.disconnect(id);assert.equal(r.takeover(1,'replacement'),id);assert.equal(r.state.actions[1].playerId,id);assert.throws(()=>r.join(p('旧人'),'token1',1));});
test('聊天去重、房主清空、结束清空、持久化失败回滚',()=>{const r=fixture(2),id=r.state.players[0].id;const m={id:'m1',content:'hello'};r.chat(id,m);r.chat(id,m);assert.equal(r.state.chat.length,1);r.clearChat();assert.equal(r.state.chat.length,0);assert.equal(r.state.chatEpoch,1);r.save=()=>{throw Error('quota');};assert.throws(()=>r.chat(id,m),/quota/);assert.equal(r.state.chat.length,0);r.save=()=>{};r.chat(id,m);r.end();assert.equal(r.state.chat.length,0);assert.throws(()=>r.chat(id,m));});
test('单人不能开始，未准备或离线不能开始',()=>{const r=Room.create(p('a'),'h','room');assert.throws(()=>r.start('x',[]));const id=r.join(p('b'),'b',1);assert.throws(()=>r.start('x',[]));r.ready(id,true);r.disconnect(id);assert.throws(()=>r.start('x',[]));});
test('暗行动：实时、历史、重连视图均仅暴露自己的行动，冻结输入保留全员行动',()=>{const r=Room.create(p('host'),'h','暗行动','hidden');const guest=r.join(p('guest'),'g',1);r.ready(guest,true);r.start('bound',[]);const host=r.state.players[0].id;assert.throws(()=>r.action(host,{id:'h',round:1,content:'明文绕过'}),/无效/);r.action(host,{id:'h',round:1,segments:prepareActionSegments('房主的秘密计划','hidden')});r.action(guest,{id:'g',round:1,segments:prepareActionSegments('来宾的秘密计划','hidden')});for(const [viewer,hiddenText]of [[host,'来宾的秘密计划'],[guest,'房主的秘密计划']]){const v=r.view(viewer);assert.ok(!JSON.stringify(v).includes(hiddenText));assert.equal(v.actions.find(a=>a.playerId!==viewer).submitted,true);}assert.equal(r.state.frozen.actions[1].segments[0].encoded,Buffer.from('来宾的秘密计划').toString('base64'));assert.doesNotMatch(JSON.stringify(r.state.frozen),/秘密计划/);const attempt=r.beginGeneration();r.commit(attempt,raw(2));assert.ok(!JSON.stringify(r.view(guest)).includes('房主的秘密计划'));r.disconnect(guest);r.join(p('guest'),'g',1);assert.ok(!JSON.stringify(r.view(guest)).includes('房主的秘密计划'));});
test('生成期间结束房间，不接收晚到回复',()=>{const r=fixture(2);action(r,0);action(r,1);const a=r.beginGeneration();r.end();assert.throws(()=>r.commit(a,raw(2)),/取消或过期/);assert.equal(r.state.results.length,0);});
test('锁位限制最低两席，锁位不能入座，开局后席位固定',()=>{const r=Room.create(p('host'),'h','room');r.lock(3,true);r.lock(2,true);assert.equal(r.view(r.state.players[0].id).capacity,2);assert.throws(()=>r.lock(1,true),/两个/);assert.throws(()=>r.lock(0,true));const id=r.join(p('guest'),'g',2);assert.equal(r.player(id).seat,1);assert.throws(()=>r.join(p('other'),'other'),/没有可用席位/);r.lock(2,false);assert.throws(()=>r.lock(1,true));r.ready(id,true);r.start('bound',[]);r.lock(3,false);assert.equal(r.seats()[3],null);assert.throws(()=>r.lock(1,true),/离线/);});
test('踢人撤销原凭据，开局前释放槽位，开局后保留角色行动，可接管',()=>{const r=Room.create(p('host'),'h','room');r.join(p('g'),'g',1);r.kick(1);assert.equal(r.state.players[1],null);assert.throws(()=>r.join(p('g'),'g',2),/移除/);const id=r.join(p('new'),'new',1);r.ready(id,true);r.start('b',[]);action(r,0);action(r,1);r.kick(1);assert.equal(r.state.players[1].id,id);assert.equal(r.state.players[1].online,false);assert.equal(r.state.actions[1].playerId,id);assert.throws(()=>r.takeover(1,'new'),/移除/);assert.equal(r.takeover(1,'replacement'),id);assert.throws(()=>r.kick(0));});

test('换人设只在开局前生效，原身份保留准备，新身份留在同一席并取消准备',()=>{
 const room=Room.create(p('房主'),'host','房间');
 const guest=room.join(p('身份一'),'guest');
 room.ready(guest,true);room.changePersona(guest,p('身份一'));
 assert.ok(room.canStart());
 room.changePersona(guest,p('身份二'));
 assert.equal(room.player(guest).seat,1);
 assert.equal(room.player(guest).name,'身份二');
 assert.equal(room.player(guest).ready,false);
 assert.equal(room.player(room.state.players[0].id).ready,true);
 assert.equal(room.canStart(),false);
 room.ready(guest,true);room.start('bound',[]);
 assert.throws(()=>room.changePersona(guest,p('身份三')),/锁定/);
});

test('行动可见性开局前可切换，保留准备，开局后锁定',()=>{
 const room=Room.create(p('房主'),'host','房间');
 const guest=room.join(p('队友'),'guest');
 room.ready(guest,true);room.setActionMode('mixed');
 assert.equal(room.view(guest).encodeHiddenActions,true);
 assert.equal(room.player(guest).ready,true);
 room.setActionMode('mixed');
 assert.ok(room.canStart());
 room.setActionMode('hidden');assert.equal(room.player(guest).ready,true);
 assert.equal(room.view(guest).encodeHiddenActions,true);
 room.start('chat',[]);
 assert.throws(()=>room.setActionMode('public'),/锁定/);
 assert.equal(room.view(guest).actionVisibility,'hidden');
});

test('混合行动按字数遮挡，仅作者原连接可见，开局后锁位禁止接管',()=>{
 const room=Room.create(p('房主'),'host','房间','mixed');
 const guest=room.join(p('来宾'),'guest');
 const host=room.state.players[0].id;
 room.ready(guest,true);room.start('bound',[]);
 assert.throws(()=>prepareActionSegments('错误~~片段','mixed'),/成对/);
 assert.throws(()=>room.action(host,{id:'h',round:1,segments:[{hidden:true,text:'隐藏'}]}),/提交端编码/);
 room.action(host,{id:'h',round:1,segments:prepareActionSegments('前段 ~~隐藏🧑‍🦰~~ 后段','mixed')});
 room.action(guest,{id:'g',round:1,segments:prepareActionSegments('~~玩家秘密~~','mixed')});
 assert.deepEqual(room.view(guest).actions[0].segments,[{text:'前段 '},{length:3},{text:' 后段'}]);
 assert.doesNotMatch(JSON.stringify(room.view(guest)),/隐藏🧑/);
 assert.doesNotMatch(JSON.stringify(room.view(host)),/玩家秘密/);
 assert.equal(room.state.frozen.actions[1].segments[0].encoded,Buffer.from('玩家秘密').toString('base64'));
 assert.doesNotMatch(JSON.stringify(room.state.frozen),/玩家秘密/);
 room.commit(room.beginGeneration(),raw(2));
 room.kick(1);room.lock(1,true);
 assert.equal(room.seats()[1].locked,true);
 assert.throws(()=>room.takeover(1,'replacement'),/不能接管/);
 room.lock(1,false);assert.equal(room.takeover(1,'replacement'),guest);
 assert.doesNotMatch(JSON.stringify(room.view(guest)),/玩家秘密/);
 assert.deepEqual(room.view(guest).results[0].actions[1].segments,[{length:4}]);
});

test('旧存档恢复时将历次暗行动和旧版混合行动的隐藏段转成编码',()=>{
 const secret='旧存档不可外传',bytes=Buffer.from(secret).toString('base64');
 for(const mode of ['hidden','mixed']){
  const room=Room.create(p('房主'),'host','房间',mode),state=room.state;
  const playerId=state.players[0].id;
  state.encodeHiddenActions=false;
  const action={playerId,...(mode==='hidden'?{content:secret}:{segments:[{text:'公开',hidden:false},{text:secret,hidden:true}]})};
  state.actions=[action];state.frozen={actions:[action]};state.results=[{actions:[action]}];
  const restored=Room.restore(structuredClone(state)).state;
  for(const entry of [...restored.actions,...restored.frozen.actions,...restored.results[0].actions]){
   assert.equal(entry.segments.at(-1).encoded,bytes);
   assert.doesNotMatch(JSON.stringify(entry),/旧存档不可外传/);
  }
  assert.deepEqual(Room.restore(structuredClone(restored)).state.actions,restored.actions);
 }
});

test('public scene contains only approved fields and survives rejoin; a pregame leave frees the seat',()=>{
 const scene={intro:'  营地  ',rules:'休息后出发',opening:'<img src=x>',privateCard:'secret card',scripts:['code']};
 const room=Room.create({name:'Host',description:'host'},'host-token','Test','hidden',scene);
 const guest=room.join({name:'Guest',description:'guest'},'guest-token',1);
 assert.deepEqual(room.view(guest).scene,{intro:'营地',rules:'休息后出发',opening:'<img src=x>'});
 room.leave(guest);
 assert.equal(room.seats()[1],null);
 const replacement=room.join({name:'Next',description:'guest'},'next-token',1);
 assert.deepEqual(room.view(replacement).scene,room.view(room.state.players[0].id).scene);
 const legacy=structuredClone(room.state);
 delete legacy.scene;
 assert.deepEqual(new Room(legacy).view(replacement).scene,{});
 assert.throws(()=>Room.create({name:'Host',description:'host'},'host-token','Test','public',{opening:['无效开场白']}),/开场白/);
});

test('first available seat is assigned at join; moving is atomic and keeps the seat through reconnect',()=>{
 const room=Room.create(p('Host'),'host','房间');
 const host=room.state.players[0].id;
 room.lock(1,true);
 const first=room.join(p('First'),'first',3);
 const second=room.join(p('Second'),'second',1);
 assert.equal(room.player(first).seat,2);
 assert.equal(room.player(second).seat,3);
 assert.throws(()=>room.join(p('Third'),'third'),/没有可用席位/);
 assert.throws(()=>room.move(first,1),/已被占用或锁定/);
 assert.throws(()=>room.move(first,3),/已被占用或锁定/);
 room.lock(1,false);
 assert.throws(()=>room.move(host,1),/房主席位固定/);
 room.ready(first,true);
 room.move(first,1);
 assert.equal(room.state.players[2],null);
 assert.equal(room.player(first).ready,false);
 assert.throws(()=>room.move(second,1),/已被占用或锁定/);
 room.disconnect(first);
 assert.equal(room.join(p('New profile'),'first'),first);
 assert.equal(room.player(first).seat,1);
 assert.equal(room.player(first).name,'First');
 room.ready(first,true);
 room.ready(second,true);
 room.start('bound',[]);
 assert.throws(()=>room.move(second,2),/开局后席位固定/);
});

test('恢复尚未开始的房间只显示现有连接，原队友返回后重新准备',()=>{
 const room=Room.create(p('主机'),'host','房间');
 const id=room.join(p('来宾'),'guest');
 room.ready(id,true);
 const restored=Room.restore(structuredClone(room.state));
 assert.equal(restored.seats()[1],null);
 assert.equal(restored.join(p('临时身份'),'guest'),id);
 assert.equal(restored.player(id).name,'来宾');
 assert.equal(restored.player(id).ready,false);
});

test('重 Roll 或指定楼层分支需在线队友一致同意，撤销保留原剧情',()=>{
 const room=fixture(3);
 const [host,guest,third]=room.state.players;
 const generate=()=>{
  for(let i=0;i<3;i++)action(room,i);
  return room.commit(room.beginGeneration(),raw(3));
 };
 const first=generate(), second=generate();
 assert.throws(()=>room.proposeVote(host.id,'reroll',first.id),/楼层/);
 const denied=room.proposeVote(host.id,'reroll',second.id);
 assert.throws(()=>action(room,0),/投票/);
 assert.equal(room.castVote(guest.id,denied.id,true),null);
 room.castVote(third.id,denied.id,false);
 assert.equal(room.state.results.at(-1),second);
 const overtaken=room.proposeVote(host.id,'reroll',second.id,0);
 assert.throws(()=>room.castVote(guest.id,overtaken.id,true,60000),/失效/);
 room.expireVote(overtaken.id);
 const yes=room.proposeVote(host.id,'reroll',second.id);
 room.castVote(guest.id,yes.id,true);
 const op=room.castVote(third.id,yes.id,true);
 const failed=room.beginReroll(op);
 room.fail(failed,'失败');
 assert.equal(room.state.results.at(-1),second);
 const again=room.proposeVote(host.id,'reroll',second.id);
 room.castVote(guest.id,again.id,true);
 const attempt=room.beginReroll(room.castVote(third.id,again.id,true));
 const result=room.commit(attempt,raw(3).replace('共享正文','重写'));
 assert.equal(result.id,second.id);
 assert.equal(result.variant,1);
 assert.equal(room.state.round,3);
 const branch=room.proposeVote(guest.id,'branch',first.id);
 room.castVote(host.id,branch.id,true);
 const branchOp=room.castVote(third.id,branch.id,true);
 room.commitBranch(branchOp,{binding:'new-chat'});
 assert.deepEqual(room.state.results,[first]);
 assert.equal(room.state.round,2);
 assert.equal(room.state.binding,'new-chat');
 assert.equal(room.state.branch.resultId,first.id);
 assert.equal(room.state.players[1].id,guest.id);
});
test('large room labels and scene fields stay intact through the guest view and restore',()=>{
  const title='这一次的标题'.repeat(40)+'结尾🌙';
  const scene={intro:'房间简介\n'.repeat(1000)+'简介末行',rules:'队伍规则\n'.repeat(2000)+'规则末行',opening:'酒馆开场白\n'.repeat(13000)+'开场末行'};
  const room=Room.create({name:'房主'},'host',title,'public',scene);
  const guest=room.join({name:'来宾'},'guest');
  assert.equal(room.view(guest).title,title);
  assert.deepEqual(room.view(guest).scene,scene);
  const restored=Room.restore(structuredClone(room.state));
  assert.deepEqual(restored.view(restored.join({name:'来宾'},'guest')).scene,scene);
  assert.throws(()=>Room.create({name:'房主'},'host','  '),/房间名称为空或无效/);
  assert.throws(()=>Room.create({name:'房主'},'host',title,'public',{intro:{body:scene.intro}}),/场景简介为空或无效/);
});

test('非公开的失败细节不随房间视图发给来宾，保留操作原因与重试',()=>{
 const marker='QA_PRIVATE_ROUND_TOKEN';
 const r=fixture(2),guest=r.state.players[1].id;
 action(r,0);action(r,1);
 const reason=marker+' '+raw(2)+' '+('长'.repeat(510))+'末尾';
 function checkFailure(hint){
  assert.doesNotMatch(JSON.stringify(r.view(guest)),/QA_PRIVATE_ROUND_TOKEN|私有状态0/);
  assert.match(r.view(guest).error,hint);
  assert.ok(r.view(r.state.players[0].id).error.includes('末尾'));
 }
 r.failBeforeGeneration(reason);
 checkFailure(/准备/);
 const failed=r.beginGeneration();
 r.fail(failed,reason);
 checkFailure(/生成/);
 const attempt=r.beginGeneration();
 r.commit(attempt,raw(2));
 assert.equal(r.view(guest).error,'');
 const vote=r.proposeVote(r.state.players[0].id,'branch',r.state.results.at(-1).id);
 const operation=r.castVote(guest,vote.id,true);
 r.failOperation(operation,reason);
 checkFailure(/分支/);
});

test('联机回合处理失败只留房主本机，保存、回滚、刷新不把异常带给队友',async()=>{
 const {Controller}=await import('../src/controller.mjs');
 const r=fixture(2),[host,guest]=r.state.players;
 action(r,0);action(r,1);
 const marker='QA_LOCAL_PROCESSOR_ONLY';
 const c=new Controller({},{generate:async()=>raw(2)});
 Object.assign(c,{room:r,closed:false,refreshHostChat(){},broadcast(){}});
 c.processors.register({id:'private.fixture',name:'本机处理器',process:()=>{throw Error(marker);}});
 await c.generateAttempt(r,r.beginGeneration());
 assert.equal(r.state.phase,'error');
 assert.match(r.view(guest.id).error,/回复处理或写入失败/);
 assert.ok(r.view(host.id).error.includes(marker));
 assert.ok(!JSON.stringify(r.view(guest.id)).includes(marker));
 assert.ok(!JSON.stringify(r.state).includes(marker));
 const pending=r.stage(()=>r.change(s=>{s.title='新标题';}));
 assert.ok(r.view(host.id).error.includes(marker));
 r.state=pending.state;
 assert.ok(r.view(host.id).error.includes(marker));
 const replacement=r.stage(()=>r.beginGeneration());
 assert.equal(replacement.state.error,'');
 assert.ok(r.view(host.id).error.includes(marker));
 const restored=Room.restore(structuredClone(r.state));
 assert.ok(!restored.view(host.id).error.includes(marker));
 assert.match(restored.view(guest.id).error,/回复处理或写入失败/);
});

test('只有来自真实状态字段的 429 和 524 提示可以直接给队友',async()=>{
 const {classifyFailure}=await import('../src/generation-errors.mjs');
 for(const code of [429,524]){
  const r=fixture(2),[host,guest]=r.state.players;
  action(r,0);action(r,1);
  const failure=classifyFailure(Error('QA_PRIVATE'),{返回码:code},'房主生成');
  r.fail(r.beginGeneration(),failure.message,{notice:failure.notice});
  assert.match(r.view(guest.id).error,new RegExp('（'+code+'）'));
  assert.equal(r.view(host.id).error,r.view(guest.id).error);
  assert.ok(!JSON.stringify(r.state).includes('QA_PRIVATE'));
 }
});

test('慢 TT 诊断不挡重试，只更新同一失败的房主提示，不重复写盘或覆盖下一轮',async()=>{
 const {Controller}=await import('../src/controller.mjs');
 for(const next of [false,true]){
  const r=fixture(2),[host,guest]=r.state.players;
  action(r,0);action(r,1);
  const result=Promise.withResolvers(),waiting=Promise.withResolvers();
  const c=new Controller({},{
   generate:async(_state,diagnostic)=>{diagnostic.marker='case';return '缺少席位';},
   readDiagnosticLog:()=>{waiting.resolve();return result.promise;},
  });
  Object.assign(c,{room:r,closed:false,refreshHostChat(){},broadcast(){this.view=r.view(host.id);}});
  const task=c.generateAttempt(r,r.beginGeneration());
  await waiting.promise;
  await new Promise(resolve=>setTimeout(resolve,40));
  const ready=r.state.phase;
  if(next&&ready==='error') r.beginGeneration();
  const revision=r.state.revision;
  result.resolve({结束原因:'CONTENT_FILTER'});
  await task;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ready,'error');
  assert.equal(r.state.revision,revision);
  assert.equal(r.state.phase,next?'generating':'error');
  assert.equal(c.diagnostics.length,1);
  assert.equal(c.diagnostics[0].提示类别,'内容过滤');
  assert.equal(r.view(host.id).error.includes('CONTENT_FILTER'),!next);
  assert.equal(c.view.error.includes('CONTENT_FILTER'),!next);
  assert(!JSON.stringify(r.state).includes('CONTENT_FILTER'));
  assert(!r.view(guest.id).error.includes('CONTENT_FILTER'));
 }
});

test('TT 记录晚于旧期限仍补回当次诊断，退出后不带进别的房间',async()=>{
 const {Controller}=await import('../src/controller.mjs');
 const setups=await Promise.all([false,true].map(async leave=>{
  const r=fixture(2);
  action(r,0);action(r,1);
  const c=new Controller({},{
   generate:async(_state,d)=>{d.marker='case';throw Error('主机拒绝');},
   readDiagnosticLog:async()=>{await new Promise(resolve=>setTimeout(resolve,2700));return {返回码:429};},
  });
  Object.assign(c,{room:r,closed:false,refreshHostChat(){},broadcast(){}});
  await c.generateAttempt(r,r.beginGeneration());
  assert.equal(r.state.phase,'error');
  assert.equal(c.diagnostics[0].TT日志,'正在读取');
  if(leave)c.room=fixture(2);
  return {c,leave};
 }));
 await new Promise(resolve=>setTimeout(resolve,2900));
 for(const {c,leave} of setups){
  const report=c.diagnostics[0];
  assert.equal(report.提示类别,leave?'生成失败':'429');
  if(!leave)assert.equal(report.TT日志.返回码,429);
  else assert.equal(c.room.state.error,'');
 }
});
