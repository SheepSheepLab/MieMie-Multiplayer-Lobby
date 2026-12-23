import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Controller} from '../src/controller.mjs';
import {identity} from '../src/transport.mjs';
import {createAdapter} from '../src/adapter.mjs';

async function fixture(t) {
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const records=new Map(),ref={avatar:'her.png',chatId:'here'};
 let captures=0,floors=0,belongs=true,opening='初次',pause;
 const controller=new Controller({
  getItem:k=>records.get(k),setItem:(k,v)=>records.set(k,v),removeItem:k=>records.delete(k)
 },{
  hostChat:()=>({binding:'0:here',chatRef:ref}),matchesChat:()=>belongs,cancel(){},
  mapStore:{get:async k=>records.get(k),put:async(k,v)=>records.set(k,v),remove:async k=>records.delete(k)},
  captureRoomMap:async roomId=>{
   captures++;
   const data={schema:1,roomId,opening,card:{data:{name:'角色'}},avatar:'',
    links:{primary:'本书',chat:null,additional:[]},books:[{name:'本书',data:{entries:{}}}]};
   if(pause)await pause;
   return data;
  },
  currentScripts:()=>[{name:'第一项',scope:'global'}],floorMessage:()=>{floors++;return null;}
 },()=>{},{
  identity,allocatePeer:async()=>({peer:Object.assign(new EventEmitter(),{destroy(){}}),code:'123456'})
 });
 t.after(()=>controller.close());
 await controller.host({name:'房主'},'地图事件');
 const drain=async(ms=10)=>{
  t.mock.timers.tick(ms);
  if(controller.mapTask)await controller.mapTask;
  await Promise.resolve();
 };
 return {controller,drain,count:()=>({captures,floors}),opening:value=>opening=value,chat:value=>belongs=value,
  pause:()=>{const p=Promise.withResolvers();pause=p.promise;return ()=>{pause=null;p.resolve();};}};
}

test('房主静置两分钟不重读地图和原生楼层，脚本清单建房时可用',async t=>{
 const {controller,drain,count}=await fixture(t);
 controller.branchFloors=[{floor:1,id:'sample'}];
 for(let n=0;n<15;n++)await drain(8000);
 await drain(500);
 t.diagnostic(JSON.stringify(count()));
 assert.deepEqual(count(),{captures:1,floors:0});
 assert.deepEqual(controller.view.scripts,[{name:'第一项',scope:'global'}]);
});

test('预设在房主生成和写回期间保持原样，下一轮只读取一次最终资源',async t=>{
 const {controller:c,drain,count,opening}=await fixture(t);
 const room=c.room;
 const gate=Promise.withResolvers();
 let calls=0;
 assert.equal(c.afterPresetTurn(()=>{calls++;}),false);
 room.state.phase='generating';
 assert.equal(c.afterPresetTurn(async current=>{
  assert.equal(current(),true);
  calls++;
  await gate.promise;
  opening('最终预设');
  c.scheduleMapRefresh();
 }),true);
 for(let i=0;i<6;i++){c.scheduleMapRefresh();c.broadcast();}
 await drain(180000);
 assert.equal(calls,0);
 assert.equal(count().captures,1);
 room.state.phase='collecting';
 c.broadcast();c.broadcast();
 await drain(20000);
 assert.equal(calls,1);
 assert.equal(count().captures,1);
 const pending=Promise.all(c.presetChanges);
 gate.resolve();
 await pending;
 await drain();
 assert.equal(count().captures,2);
 assert.equal((await c.readSavedMap(room.state.id,c.mapWire)).opening,'最终预设');
 assert.equal(c.presetChanges.size,0);
});

test('回合取消或请求失败也要交接预设，保留行动且不能自行重试',async t=>{
 const {controller:c,drain,opening}=await fixture(t);
 const room=c.room;
 const actions={1:'已锁定'};
 Object.assign(room.state,{phase:'generating',attemptId:'active',frozen:actions});
 let calls=0;
 c.afterPresetTurn(async current=>{assert(current());calls++;opening('重试时的新预设');});
 room.fail('active','已停止');
 c.broadcast();c.broadcast();
 await Promise.all(c.presetChanges);await drain();
 assert.equal(calls,1);
 assert.equal(room.state.phase,'error');
 assert.deepEqual(room.state.frozen,actions);
 assert.equal((await c.readSavedMap(room.state.id,c.mapWire)).opening,'重试时的新预设');
});

test('预设交接仅属于当前房主聊天，关闭、切出或来宾均不应用旧选择',async t=>{
 const {controller:c,chat}=await fixture(t);
 c.room.state.phase='generating';
 const result=[];
 const apply=async current=>{result.push(current());};
 c.mode='guest';
 assert.equal(c.afterPresetTurn(apply),false);
 c.mode='host';
 assert.equal(c.afterPresetTurn(apply),true);
 chat(false); c.broadcast();
 await Promise.resolve();
 assert.equal(c.afterPresetTurn(apply),false);
 chat(true);
 assert.equal(c.afterPresetTurn(apply),true);
 c.close();
 await Promise.resolve();
 assert.deepEqual(result,[false,false]);
});

test('同一波原生更新合并，传输中更新、生成期更新和切回聊天都能补齐',async t=>{
 const {controller:c,drain,count,pause,opening,chat}=await fixture(t);
 const hash=c.view.map.hash;
 const resume=pause();
 opening('变更一');
 for(let i=0;i<12;i++)c.scheduleMapRefresh();
 t.mock.timers.tick(10);
 assert.equal(count().captures,2);
 opening('变更二');c.scheduleMapRefresh();
 const reading=c.mapTask;resume();await reading;await drain();
 assert.equal(count().captures,3);
 assert.notEqual(c.view.map.hash,hash);
 assert.equal((await c.readSavedMap(c.room.state.id,c.mapWire)).opening,'变更二');
 c.room.state.phase='generating';opening('变更三');c.scheduleMapRefresh();await drain();
 assert.equal(count().captures,3);
 c.room.state.phase='lobby';c.broadcast();await drain();
 assert.equal(count().captures,4);
 assert.equal((await c.readSavedMap(c.room.state.id,c.mapWire)).opening,'变更三');
 chat(false);c.refreshHostChat();c.scheduleMapRefresh();await drain();
 assert.equal(count().captures,4);
 chat(true);c.refreshHostChat();c.scheduleMapRefresh();await drain();
 assert.equal(count().captures,5);
 c.scheduleMapRefresh();c.close();await drain();
 assert.equal(count().captures,5);
});

test('酒馆事件按绑定的世界书、聊天和楼层分流，离开后不再读取',()=>{
 const source=new EventEmitter(),eventTypes={};
 for(const name of ['MESSAGE_UPDATED','MESSAGE_EDITED','MESSAGE_SWIPED','MESSAGE_SWIPE_DELETED','CHAT_CHANGED','WORLDINFO_UPDATED',
  'WORLDINFO_SETTINGS_UPDATED','SETTINGS_UPDATED','OAI_PRESET_CHANGED_AFTER','PRESET_CHANGED','CHARACTER_EDITED'])eventTypes[name]=name;
 let chat='here',cards=0,resources=0,opening=0;
 const floors=[];
 const context={eventSource:source,eventTypes,getCurrentChatId:()=>chat,characterId:0,characters:[{avatar:'her.png'}]};
 const a=createAdapter({SillyTavern:{getContext:()=>context}},{
  getCharWorldbookNames:()=>({primary:'本书',additional:['附加']}),getChatWorldbookName:()=>'聊天',getGlobalWorldbookNames:()=>['全局']
 });
 const sub=a.onRoomCardChange(()=>cards++,()=>resources++);
 const edits=a.onFloorChange(id=>floors.push(id),()=>opening++);
 a.resetRoomCard('room',{chatId:chat,avatar:'her.png'});
 sub.connect();edits.connect();
 source.emit('WORLDINFO_UPDATED','其他');assert.equal(resources,0);
 for(const book of ['本书','附加','聊天','全局'])source.emit('WORLDINFO_UPDATED',book);
 assert.equal(resources,4);
 for(const type of ['WORLDINFO_SETTINGS_UPDATED','SETTINGS_UPDATED','OAI_PRESET_CHANGED_AFTER'])source.emit(type);
 assert.equal(resources,7);
 source.emit('CHARACTER_EDITED',{detail:{character:{avatar:'her.png'}}});assert.equal(cards,1);
 source.emit('MESSAGE_SWIPED',0);source.emit('MESSAGE_EDITED','0');source.emit('MESSAGE_UPDATED',2);
 source.emit('MESSAGE_SWIPE_DELETED',{messageId:0});
 assert.equal(opening,3);assert.deepEqual(floors,[0,0,2,0]);
 chat='away';source.emit('WORLDINFO_UPDATED','本书');source.emit('SETTINGS_UPDATED');assert.equal(resources,7);
 sub.disconnect();edits.disconnect();chat='here';
 source.emit('SETTINGS_UPDATED');source.emit('MESSAGE_SWIPED',0);
 assert.equal(resources,7);assert.equal(opening,3);assert.equal(source.eventNames().length,0);
});

test('房主才监听原生无事件生图，同楼多次 DOM 更新不重复入队',()=>{
 let observed,stop=0,receive;
 const chat={},other={tag:'other'},changed=[];
 const host={SillyTavern:{getContext:()=>({})},document:{getElementById:()=>chat},
  MutationObserver:class {
   constructor(callback){receive=callback;}
   observe(node,options){observed=node;assert.deepEqual(options.attributeFilter,['src']);}
   disconnect(){stop++;}
  }};
 const events=createAdapter(host).onFloorChange(()=>{},()=>{},id=>changed.push(id));
 events.watchMedia(false);assert.equal(observed,undefined);
 events.watchMedia(true);events.watchMedia(true);assert.equal(observed,chat);
 const media={closest:selector=>selector.includes('.mes_media_wrapper')?media:{getAttribute:()=> '12'}};
 receive([{target:other},{target:media},{target:media}]);
 assert.deepEqual(changed,[12]);
 events.watchMedia(false);assert.equal(stop,1);
 events.watchMedia(true);events.disconnect();assert.equal(stop,2);
});

test('地图读取失败只报原错误，无热循环；下次相关事件恢复，异步关闭不串房',async t=>{
 const {controller:c,drain,count,pause,opening}=await fixture(t);
 const read=c.adapter.captureRoomMap;
 let errors=0;
 c.adapter.captureRoomMap=async()=>{errors++;throw Error('模拟世界书读取失败');};
 c.scheduleMapRefresh();t.mock.timers.tick(10);
 await Promise.resolve();await Promise.resolve();await Promise.resolve();
 assert.match(c.error,/模拟世界书读取失败/);await drain(180000);assert.equal(errors,1);
 c.adapter.captureRoomMap=read;opening('正常');c.scheduleMapRefresh();await drain();
 assert.equal((await c.readSavedMap(c.room.state.id,c.mapWire)).opening,'正常');assert.equal(c.error,'');
 const resume=pause();c.scheduleMapRefresh();t.mock.timers.tick(10);
 const old=c.mapTask;opening('不应串房');c.scheduleMapRefresh();c.close();resume();
 await old;await drain(8000);assert.equal(c.mapWire,null);assert.equal(count().captures,3);
});
