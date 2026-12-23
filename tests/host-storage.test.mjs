import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {Controller} from '../src/controller.mjs';
import {Room} from '../src/room.mjs';
import {roomLibrary} from '../src/room-library.mjs';
import {createGuestResume} from '../src/guest-resume.mjs';
import {createRoomMapStore} from '../src/room-map.mjs';
import {createAdapter} from '../src/adapter.mjs';

function storage(initial={}){
 const values=new Map(Object.entries(initial));
 return {values,getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),
  removeItem:key=>values.delete(key)};
}

test('new room and guest libraries leave the old localStorage and resume entries intact',async()=>{
 const old={'mm-lobby-host-v1':'{"state":{"id":"old-host","title":"Legacy"},"key":{}}',
  'mm-lobby-room-library-v1':'[{"id":"old-host","role":"host"},{"id":"old-guest","role":"guest"}]',
  'mm-lobby-resume-guest-v1':'{"roomId":"old-guest","invite":"fixture","profile":{"name":"Guest"}}'};
 const local=storage(old);
 const library=roomLibrary(local,{readHostIndex:async()=>({current:null,rooms:[]}),readHost:async()=>null});
 await library.load();
 assert.deepEqual(library.list(),[]);
 assert.equal(await library.host(),null);
 const resume=createGuestResume(local);
 assert.equal(resume.get(),null);
 const next={roomId:'new-guest',invite:'invite',profile:{name:'Guest'}};
 resume.set(next);
 assert.deepEqual(createGuestResume(local).get(),next);
 resume.clear();
 assert.deepEqual(Object.fromEntries(local.values),old);
});

test('an earlier index read cannot overwrite a newer successful save',async()=>{
 let resolveLoad;
 const room=Room.create({name:'Host'},'host-token','Test');
 const row={id:room.state.id,title:room.state.title,role:'host'};
 const lib=roomLibrary(storage(),{
  readHostIndex:()=>new Promise(resolve=>{resolveLoad=resolve;}),
  writeHost:async()=>({current:row.id,rooms:[row]}),
 });
 const oldRead=lib.load();
 await lib.saveHost({state:room.state},null);
 resolveLoad({current:null,rooms:[]});
 await oldRead;
 assert.deepEqual(lib.list(),[row]);
 assert.deepEqual(lib.currentHost(),row);
});

test('restored room, key, resource descriptor and chunk use the execution realm for PeerJS',async()=>{
 const parent=runInNewContext(String.raw`({
  saved:{key:{publicKey:{kty:'EC',crv:'P-256',x:'x',y:'y'}},state:{results:[{raw:'回复原文\n\nTAIL'}]}},
  map:{descriptor:{format:3,resources:{books:['原始书名']}}},
  chunk:new Uint8Array([0,127,255]),
 })`);
 const values=new Map([['host-state:id',parent.saved],['host:id:map',parent.map],['room-asset:id:hash',parent.chunk]]);
 const db={transaction:()=>{
  const tx={objectStore:()=>({get:key=>({result:values.get(key)})})};
  queueMicrotask(()=>tx.oncomplete());
  return tx;
 }};
 const store=createRoomMapStore({open:()=>{
  const request={result:db};
  queueMicrotask(()=>request.onsuccess());
  return request;
 }});
 assert.notEqual(parent.saved.key.publicKey.constructor,Object);
 const saved=await store.readHost('id');
 assert.equal(saved.key.publicKey.constructor,Object);
 assert.equal(saved.state.results.constructor,Array);
 assert.deepEqual(saved,structuredClone(parent.saved));
 assert.deepEqual(await store.get('host:id:map'),structuredClone(parent.map));
 const bytes=await store.get('room-asset:id:hash');
 assert.ok(bytes instanceof Uint8Array);
 assert.deepEqual([...bytes],[0,127,255]);
});

test('failed native room deletion keeps the room in the library for retry',async()=>{
 const room=Room.create({name:'Host'},'host-token','Test');
 const row={id:room.state.id,title:room.state.title,role:'host'};
 let fail=true,removed=false;
 const mapStore={get:async()=>null,remove:async()=>{},forgetGuestRoom:async()=>{},
  readHost:async()=>({state:room.state}),readHostIndex:async()=>({current:row.id,rooms:[row]}),
  writeHost:async()=>{removed=true;return {current:null,rooms:[]};}};
 const controller=new Controller(storage(),{mapStore,deleteRoomChats:async()=>{if(fail)throw Error('native delete failed');}});
 await controller.library.load();
 await assert.rejects(controller.deleteLocalRoom(row),/native delete failed/);
 assert.equal(removed,false);
 assert.deepEqual(controller.library.list(),[row]);
 fail=false;
 await controller.deleteLocalRoom(row);
 assert.equal(removed,true);
 assert.deepEqual(controller.library.list(),[]);
});

test('a saved pregame seat can still reconnect after two host refreshes',()=>{
 const room=Room.create({name:'Host'},'host-token','Test');
 const guest=room.join({name:'Guest'},'guest-token');
 const first=Room.restore(structuredClone(room.state));
 const second=Room.restore(structuredClone(first.state),structuredClone(first.restoredGuests));
 assert.equal(second.join({name:'Changed'},'guest-token'),guest);
 assert.equal(second.player(guest).name,'Guest');
});

test('round amount and results stay unpublished until durable storage commits, and an interrupted commit can be retried',async()=>{
 const room=Room.create({name:'Host'},'host-token','Test');
 const host=room.state.players[0].id,guest=room.join({name:'Guest'},'guest-token');
 room.ready(guest,true);
 room.start('fixture-chat',[]);
 room.action(host,{id:'a',round:1,content:'One'});
 room.action(guest,{id:'b',round:1,content:'Two'});
 const attempt=room.beginGeneration(),revision=room.state.revision;
 const text='x'.repeat(17*1024*1024)+'<user0><status>H</status></user0><user1><status>G</status></user1>';
 const pending=[];
 let saved;
 const store={writeHost:(id,expected,snapshot)=>new Promise((resolve,reject)=>{
  pending.push({id,expected,snapshot,resolve:()=>{saved=structuredClone(snapshot);resolve({current:id,rooms:[]});},reject});
 })};
 const controller=new Controller(storage(),{mapStore:store});
 Object.assign(controller,{mode:'host',closed:false,room,myId:host,hostPersistence:{room,tail:Promise.resolve(),revision,abort:new AbortController()}});
 const first=controller.commitRoom(room,()=>room.commit(attempt,text));
 await Promise.resolve();
 assert.equal(room.state.phase,'generating');
 assert.equal(room.state.results.length,0);
 assert.equal(pending[0].expected,revision);
 pending[0].reject(new DOMException('Interrupted transaction','AbortError'));
 await assert.rejects(first,/Interrupted transaction/);
 assert.equal(saved,undefined);
 assert.equal(room.state.attemptId,attempt);
 assert.equal(room.state.frozen.actions.length,2);
 const retry=controller.commitRoom(room,()=>room.commit(attempt,text));
 await Promise.resolve();
 assert.equal(room.state.round,1);
 pending[1].resolve();
 await retry;
 assert.equal(room.state.round,2);
 assert.equal(saved.state.results[0].raw,text);
 const restored=Room.restore(saved.state,saved.restoredGuests);
 assert.equal(restored.state.results.length,1);
 assert.throws(()=>restored.commit(attempt,text),/过期/);
 assert.deepEqual(restored.state.rpMoney,room.state.rpMoney);
});

function preparedRoomFixture({interrupt=false, lostReceipt=false, wallet=false}={}){
 const room=Room.create({name:'Host'},'host-token','Trial');
 const host=room.state.players[0].id,guest=room.join({name:'Guest'},'guest-token');
 room.ready(guest,true);
 room.start('bound',[],{avatar:'fixture.png',chatId:'room-chat'});
 if(wallet)room.state.rpMoney={accounts:{},revision:1,transactions:[]};
 room.action(host,{id:'a',round:1,content:'Host action'});
 room.action(guest,{id:'b',round:1,content:'Guest action'});
 const attempt=room.beginGeneration();
 const raw='原始故事。<user0><status>房主状态</status></user0><user1><status>来宾状态</status></user1>';
 const processed=raw.replace('原始故事','处理后故事');
 const timeline=[];
 let files=0,processors=0,readable=true,coldSaved,preparedArgument;
 let saved={state:structuredClone(room.state),key:{peerId:'fixture'},invite:'fixture',protocol:'legacy'};
 const peer={on(){},destroy(){}};
 const makeController=()=>{
  const adapter={mapStore:{
   async writeHost(id,revision,update){
    assert.equal(revision,saved.state.revision);
    if(interrupt&&update.state.results.length&&!coldSaved)throw Error('退出时房间写入中断');
    timeline.push(update.state.results.length?'publishable room write':update.state.nativePrepared?'stage write':'room write');
    saved=structuredClone(update);
    return {current:id,rooms:[]};
   },
   async readHost(){return structuredClone(saved);},
  },matchesChat:()=>true,openLinkedChat:async()=>true,async cancel(){},
  async generate(state,diagnostic,current,prepare){
   preparedArgument=prepare;
   if(prepare){
    const staged=await prepare(raw,{integrity:'trial'});
    assert.ok(current());
    assert.equal(room.state.results.length,0);
    assert.equal(saved.state.nativePrepared.result.id,attempt);
    assert.equal(staged.result.players[0].message,'处理后故事。\n\n<status>房主状态</status>');
    files++;
    timeline.push('native write');
    // SillyTavern's conditional save handles a rejected response locally.
    // Returning from generate does not give the room a save acknowledgement.
    if(lostReceipt)timeline.push('native HTTP reply lost');
   }
   return raw;
  },
  async readPreparedNative(binding,prepared,current){
   timeline.push('native read');
   return readable&&current()&&files===1&&binding.chatRef.avatar==='fixture.png'&&
    prepared.attempt===attempt&&prepared.result.raw===processed;
  },
  renderPreparedNative(){timeline.push('render');}};
  const controller=new Controller(storage(),adapter,()=>{},{openPeer:async()=>peer});
  controller.broadcast=()=>{
   if(controller.room.state.results.length)timeline.push('broadcast result');
  };
  controller.syncTranscript=async()=>{};
  return controller;
 };
 const active=makeController();
 Object.assign(active,{mode:'host',closed:false,room,myId:host,key:{peerId:'fixture'},invite:'fixture',protocol:'legacy',
  hostPersistence:{room,tail:Promise.resolve(),revision:room.state.revision,abort:new AbortController()}});
 active.processors.run=async input=>{assert.equal(input,raw);processors++;return processed;};
 return {active,room,attempt,timeline,getSaved:()=>saved,getFiles:()=>files,getProcessors:()=>processors,
  getPrepare:()=>preparedArgument,setReadable:value=>{readable=value;},cold(){
   coldSaved=true;
   const controller=makeController();
   controller.processors.run=async()=>{throw Error('不可重复运行处理器');};
   return controller;
  }};
}

test('the native save receipt precedes the durable room result, render and broadcast',async()=>{
 const f=preparedRoomFixture();
 await f.active.generateAttempt(f.room,f.attempt);
 assert.deepEqual(f.timeline,['stage write','native write','native read','publishable room write','broadcast result','render']);
 assert.equal(f.getFiles(),1);
 assert.equal(f.getProcessors(),1);
 assert.equal(f.getSaved().state.results[0].id,f.attempt);
 assert.equal(f.getSaved().state.nativePrepared,undefined);
});

test('a lost browser save response resumes by reading the verified native file without rewriting it',async()=>{
 const f=preparedRoomFixture({lostReceipt:true});
 await f.active.generateAttempt(f.room,f.attempt);
 assert.deepEqual(f.timeline,['stage write','native write','native HTTP reply lost','native read',
  'publishable room write','broadcast result','render']);
 assert.equal(f.getFiles(),1);
 assert.equal(f.getProcessors(),1);
 assert.equal(f.getSaved().state.results[0].id,f.attempt);
});

test('reopening after the native save but before the room write recovers exactly once without rerunning work',async()=>{
 const f=preparedRoomFixture({interrupt:true});
 await f.active.generateAttempt(f.room,f.attempt);
 assert.equal(f.getSaved().state.results.length,0);
 assert.equal(f.getSaved().state.nativePrepared.attempt,f.attempt);
 assert.equal(f.timeline.includes('broadcast result'),false);
 const cold=f.cold();
 await cold.host(null,null,true,'public',{roomId:f.room.state.id});
 assert.equal(cold.room.state.results[0].id,f.attempt);
 assert.equal(f.getSaved().state.nativePrepared,undefined);
 const again=f.cold();
 await again.host(null,null,true,'public',{roomId:f.room.state.id});
 assert.equal(again.room.state.results.length,1);
 assert.equal(f.getFiles(),1);
 assert.equal(f.getProcessors(),1);
});

test('a missing native receipt after reopening keeps the staged result private and usable by the original retry',async()=>{
 const f=preparedRoomFixture({interrupt:true});
 await f.active.generateAttempt(f.room,f.attempt);
 f.setReadable(false);
 const cold=f.cold();
 await cold.host(null,null,true,'public',{roomId:f.room.state.id});
 assert.equal(cold.room.state.results.length,0);
 assert.equal(cold.room.state.nativePrepared.attempt,f.attempt);
 assert.equal(cold.room.state.phase,'error');
 f.setReadable(true);
 await cold.generate();
 assert.equal(cold.room.state.results[0].id,f.attempt);
 assert.equal(f.getFiles(),1);
 assert.equal(f.getProcessors(),1);
});

test('wallet rounds still follow the existing settlement path',async()=>{
 const f=preparedRoomFixture({wallet:true});
 await f.active.generateAttempt(f.room,f.attempt);
 assert.equal(f.getPrepare(),undefined);
 assert.equal(f.getSaved().state.rpMoney.revision,2);
 assert.equal(f.getSaved().state.results[0].moneyRevision,2);
 assert.equal(f.getSaved().state.nativePrepared,undefined);
 assert.equal(f.getProcessors(),1);
});

test('a saved native round keeps its floors through failed and cancelled rerolls, then updates the same id',async()=>{
 const f=preparedRoomFixture();
 await f.active.generateAttempt(f.room,f.attempt);
 const original=f.room.state.results[0];
 const [host,guest]=f.room.state.members;
 const mark={miemie_lobby_commit_attempt:f.attempt};
 const chat=[{mes:'开场'},
  {is_user:true,mes:'Host action',extra:{...mark,miemie_lobby_action:original.id}},
  {is_user:false,mes:original.players[0].message,extra:{...mark,miemie_lobby_result:original.id,miemie_lobby_variant:0}}];
 const context={characterId:0,characters:[{avatar:'fixture.png'}],getCurrentChatId:()=> 'room-chat',chat};
 const native=createAdapter({SillyTavern:{getContext:()=>context}}, {
  async deleteChatMessages(indexes){for(const index of indexes.reverse())chat.splice(index,1);},
  async createChatMessages(){throw Error('the existing floor must be reused');},
  async setChatMessages(rows){for(const {message_id,message,extra} of rows)Object.assign(chat[message_id],{mes:message,extra});},
 });
 const next='重 Roll 故事。<user0><status>房主状态</status></user0><user1><status>来宾状态</status></user1>';
 f.active.processors.run=async input=>input;
 for(const outcome of ['failed','cancelled','saved']){
  const attempt=await f.active.commitRoom(f.room,()=>{
   const vote=f.room.proposeVote(host,'reroll',original.id);
   return f.room.beginReroll(f.room.castVote(guest,vote.id,true));
  });
  f.active.adapter.generate=async (binding,_diagnostic,current,prepare)=>{
   assert.equal(prepare,undefined);
   assert.deepEqual(binding.results.map(result=>result.id),[original.id]);
   await native.discardNativeRound(binding,new Set(binding.results.map(result=>result.id)));
   assert.equal(chat.length,3);
   if(outcome==='failed')throw Error('本次上游失败');
   if(outcome==='cancelled'){
    await f.active.cancel();
    assert.equal(current(),false);
   }
   return next;
  };
  await f.active.generateAttempt(f.room,attempt);
  const [result]=f.room.state.results;
  assert.equal(result.id,original.id);
  const wanted=result.players[0].message;
  assert.equal(await native.appendRound(f.room.state,{...result,message:wanted},{host:true}),true);
  assert.equal(chat.length,3);
  assert.equal(chat[1].extra.miemie_lobby_action,original.id);
  assert.equal(chat[2].extra.miemie_lobby_result,original.id);
  assert.equal(chat[2].extra.miemie_lobby_variant,outcome==='saved'?1:0);
  assert.equal(chat[2].mes,outcome==='saved'?'重 Roll 故事。\n\n<status>房主状态</status>':original.players[0].message);
 }
});

test('本次回执尚不可见时也保留已处理回合，点击重试只复核，不再生成或写楼层',async()=>{
 const f=preparedRoomFixture();
 f.setReadable(false);
 await f.active.generateAttempt(f.room,f.attempt);
 assert.equal(f.room.state.phase,'error');
 assert.equal(f.room.state.results.length,0);
 assert.equal(f.getSaved().state.nativePrepared?.attempt,f.attempt);
 await assert.rejects(f.active.generate(),/确认/);
 f.setReadable(true);
 await f.active.generate();
 assert.equal(f.room.state.results.length,1);
 assert.equal(f.room.state.results[0].id,f.attempt);
 assert.equal(f.getFiles(),1);
 assert.equal(f.getProcessors(),1);
 assert.equal(f.timeline.filter(x=>x==='native read').length,3);
});
