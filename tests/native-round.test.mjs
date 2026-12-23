import test from 'node:test';
import assert from 'node:assert/strict';
import {discardNativeRound,nativePendingKind,sendNativeRound,submitPublicAction} from '../src/native-round.mjs';
import {prepareActionSegments} from '../src/action-segments.mjs';
import {captureRoundResponse} from '../src/round-response.mjs';
import {roomHistory} from '../src/round-history.mjs';
import {splitReply} from '../src/context.mjs';
import {createAdapter} from '../src/adapter.mjs';

const id='536b9563-9dd8-4267-88c0-3fa3aa8a9ae3';
const raw='剧情。<user0><status>房主状态</status></user0><user1><status>成员状态</status></user1>';
const players=[{id:'host',seat:0,name:'房主',description:''},{id:'guest',seat:1,name:'成员',description:''}];
const action={seat:1,name:'成员',segments:prepareActionSegments('公开~~秘密~~','mixed')};

function fixture(finish='stop',{prepareNative,afterReceived,afterPrepare,isLive=()=>true,originalInput}={}){
 const calls=new Map();
 const events={
  makeFirst(type,listener){calls.set(type,listener);},
  on(type,listener){calls.set(type,listener);},
  removeListener(type,listener){if(calls.get(type)===listener)calls.delete(type);},
 };
 const composer={value:'原有草稿'};
 const chat=[{mes:'开场'}],files=[];
 const context={
  chat,eventSource:events,extensionPrompts:{},
  chatMetadata:{miemie_room_id:'room',integrity:'native proof'},
  eventTypes:{MESSAGE_SENT:'sent',MESSAGE_RECEIVED:'received',CHARACTER_MESSAGE_RENDERED:'rendered',CHAT_CHANGED:'changed'},
  powerUserSettings:{auto_swipe:true,auto_continue:{enabled:true}},
  setExtensionPrompt(key,text,position,depth,scan){this.extensionPrompts[key]={text,position,depth,scan};},
 };
 const body={choices:[{finish_reason:finish,message:{content:raw}}]};
 const host={
  document:{getElementById:()=>composer},location:new URL('http://127.0.0.1:8000/'),
  fetch:async()=>Response.json(body),
 };
 const fetch=host.fetch;
 const state={id:'room',attemptId:id,frozen:{players}};
 const request={id:'injection-key'};
 const native={
  hasPendingFile:()=>false,settings:{stream_openai:true,n:2,function_calling:true},
  async send(){
   chat.push({is_user:true,mes:composer.value});
   composer.value='';
   calls.get('sent')(1);
   request.sent=true;
   request.payload={messages:[{role:'user',content:'已锁定行动'}]};
   await host.fetch('/api/backends/chat-completions/generate',{body:JSON.stringify(request.payload)});
   chat.push({is_user:false,mes:raw,swipes:[raw]});
   await calls.get('received')(2,'normal');
   await afterReceived?.(chat);
   await calls.get('rendered')?.(2,'normal');
   await afterPrepare?.(chat);
   files.push(structuredClone(chat));
  },
 };
 return {host,fetch,composer,native,chat,calls,context,files,
  async generate(){
   const release=captureRoundResponse(host,request,{isCurrent:()=>true});
   try{return await sendNativeRound({host,native,state,request,context:()=>context,isCurrent:()=>true,isLive,
    input:'已锁定行动',originalInput,prompt:'联机格式',history:[],prepareNative});}
   finally{release();}
  }};
}

function actionFixture(){
 const input='房主：上船\n\n成员：拉绳',trace=[],composer={value:''};
 const eventTypes={MESSAGE_SENT:'send',USER_MESSAGE_RENDERED:'render'};
 const hooks=new Map();
 const chat=[{mes:'开场白'}],state={attemptId:id,results:[]};
 const c={name1:'房主',chat,eventTypes,eventSource:{
  makeFirst(type,fn){hooks.set(type,fn);},
  removeListener(type,fn){if(hooks.get(type)===fn)hooks.delete(type);},
  async emit(type,index){
   hooks.get(type)?.(index);
   trace.push([type,index,chat[index].mes,nativePendingKind(chat[index],id)]);
  },
 },addOneMessage(){trace.push('paint');},saveChat(){trace.push('save');}};
 const host={document:{getElementById:()=>composer}};
 const native={settings:{},hasPendingFile:()=>false,async sendUser(mes){
  const row={is_user:true,mes,extra:{keep:1}};
  chat.push(row);
  await c.eventSource.emit('send',chat.length-1);
  await c.eventSource.emit('render',chat.length-1);
  return row;
 }};
 return {options:{host,c,native,state,input,current:()=>true},chat,composer,trace,hooks};
}

test('公开行动占用同一个临时楼层，生成事件只看到裸正文，历史不重复追加',async()=>{
 for(const projected of [true,false]){
  const {options,chat,composer,trace,hooks}=actionFixture();
  const row=await submitPublicAction({...options,projected});
  assert.equal(row,chat.at(-1));
  assert.deepEqual(trace,[
   ['send',1,options.input,'action'],...projected?['paint']:[],['render',1,options.input,'action'],
  ]);
  assert.deepEqual(roomHistory(options.state,chat,row),[{mes:'开场白'}]);
  assert.equal(chat.length,2);
  assert.equal(composer.value,'');
  assert.equal(hooks.size,0);
  if(!projected)assert.equal(row.extra.keep,1);
 }
});

test('有私有输入或待发附件不借用原生输入框，取消和忙碌状态不抢发行动',async()=>{
 for(const which of ['draft','file','cancel','generating','default-input']){
  const {options,composer,trace,chat}=actionFixture();
  if(which==='draft')composer.value='个人草稿';
  if(which==='file')options.native.hasPendingFile=()=>true;
  if(which==='cancel')options.current=()=>false;
  if(which==='generating')options.native.isGenerating=()=>true;
  if(which==='default-input')options.native.settings.send_if_empty='默认消息';
  assert.equal(await submitPublicAction(options),undefined);
  assert.equal(composer.value,which==='draft'?'个人草稿':'');
  assert.deepEqual(trace,[]);
  assert.equal(chat.length,1);
 }
});

test('公开行动事件中切聊，不再往新聊天渲染，取消只移除这一次的临时楼层',async()=>{
 const {options,trace,chat}=actionFixture();
 let current=true;
 options.current=()=>current;
 options.c.eventSource.emit=async()=>{current=false;};
 await assert.rejects(submitPublicAction({...options,projected:true}),/切换对话/);
 assert.deepEqual(trace,[]);
 assert.equal(nativePendingKind(chat.at(-1),id),'action');
 options.c.deleteLastMessage=async()=>{chat.pop();};
 await discardNativeRound(options.c,{},()=>true,new Set(),{finish:async()=>{}});
 assert.deepEqual(chat,[{mes:'开场白'}]);
});

test('the first native save of the processed reply carries the final identifiers without leaking other seats',async()=>{
 const text='山'.repeat(524300)+'_TAIL\n\n<status>处理后房主状态</status>';
 const f=fixture('stop',{
  afterReceived(chat){
   assert.equal(nativePendingKind(chat[2],id),'reply');
   assert.doesNotMatch(chat[2].mes,/成员状态/);
  },
  async prepareNative(content,{integrity}){
   assert.equal(content,raw);
   assert.equal(integrity,'native proof');
   await Promise.resolve();
   return {attempt:id,result:{id,variant:0,actions:[action],players:[{seat:0,message:text}]}};
  },
 });
 await f.generate();
 assert.equal(f.files.length,1);
 const [,actionFloor,reply]=f.files[0];
 assert.equal(actionFloor.extra.miemie_lobby_action,id);
 assert.equal(reply.extra.miemie_lobby_result,id);
 assert.equal(nativePendingKind(reply,id),null);
 assert.equal(reply.mes,text);
 assert.equal(reply.swipes[0],text);
});

for(const changed of [false,true])test('published native floors keep Helper cards and repaint only changed projections: '+changed,async()=>{
 const f=fixture('stop',{prepareNative(){
  const message=(changed?'修订':'剧情。')+'\n\n<status>房主状态</status>';
  return {attempt:id,result:{id,variant:0,actions:[action],players:[{seat:0,message}]}};
 }});
 await f.generate();
 const calls=[],c=f.context;
 const adapter=createAdapter({...f.host,SillyTavern:{getContext:()=>c}},{});
 c.characterId=0;c.getCurrentChatId=()=>'host';
 c.updateMessageBlock=(i,row)=>{calls.push('paint '+i);assert.doesNotMatch(row.mes,/成员状态|秘密/);};
 c.eventSource.events={TH_REQUEST_RENDER_MESSAGE:[true]};
 c.eventSource.emit=(name,i)=>{calls.push(name+' '+i);};
 const paint=()=>adapter.renderPreparedNative({binding:'0:host'},{attempt:id,integrity:'native proof'});
 paint();paint();
 await Promise.resolve();
 const expected=['paint 1','TH_REQUEST_RENDER_MESSAGE 1'];
 if(changed)expected.push('paint 2','TH_REQUEST_RENDER_MESSAGE 2');
 assert.deepEqual(calls,expected);
 c.chat=structuredClone(c.chat);
 paint();
 assert.deepEqual(calls,expected);
});

test('a processor failure leaves only a provisional private native reply',async()=>{
 const f=fixture('stop',{async prepareNative(){throw Error('处理器失败');}});
 await assert.rejects(f.generate(),/处理器失败/);
 const reply=f.files[0][2];
 assert.equal(nativePendingKind(reply,id),'reply');
 assert.equal(reply.extra.miemie_lobby_result,undefined);
 assert.doesNotMatch(JSON.stringify(reply),/成员状态/);
});

test('a single-save preparation released after cancellation cannot adopt either native floor',async()=>{
 let live=true,release,started;
 const prepared=new Promise(resolve=>{release=resolve;});
 const entered=new Promise(resolve=>{started=resolve;});
 const f=fixture('stop',{isLive:()=>live,prepareNative(){started();return prepared;}});
 const task=f.generate();
 await entered;
 live=false;
 release({attempt:id,result:{id,variant:0,actions:[action],players:[{seat:0,message:'迟到正文'}]}});
 await assert.rejects(task,/已取消/);
 assert.equal(f.files[0][1].extra.miemie_lobby_action,undefined);
 assert.equal(f.files[0][2].extra.miemie_lobby_result,undefined);
 assert.doesNotMatch(f.files[0][2].mes,/迟到正文/);
});

test('native response is split before rendering, with one staged action and reply',async()=>{
 const f=fixture();
 assert.equal(await f.generate(),raw);
 assert.equal(nativePendingKind(f.chat[1],id),'action');
 assert.equal(nativePendingKind(f.chat[2],id),'reply');
 assert.match(f.chat[2].mes,/房主状态/);
 assert.doesNotMatch(JSON.stringify(f.chat[2]),/成员状态/);
 assert.equal(f.composer.value,'原有草稿');
 assert.equal(f.host.fetch,f.fetch);
 assert.equal(f.calls.size,0);
 assert.deepEqual(f.context.extensionPrompts,{});
 assert.deepEqual(f.native.settings,{stream_openai:true,n:2,function_calling:true});
});

test('native filtered replies are redacted and their staged floors can be removed without touching other rows',async()=>{
 const f=fixture('content_filter');
 await assert.rejects(f.generate(),error=>error.category==='内容过滤');
 assert.equal(f.chat[2].mes,'');
 await discardNativeRound(f.context,{
  async deleteChatMessages(indexes){for(const index of indexes.reverse())f.chat.splice(index,1);},
 },()=>true,new Set());
 assert.deepEqual(f.chat,[{mes:'开场'}]);
});

test('native context keeps private actions and all seat statuses in their own source floors',()=>{
 const result={id,round:1,actions:[action],raw,...splitReply(raw,players)};
 const chat=[{mes:'开场'},{is_user:true,mes:'公开',extra:{miemie_lobby_action:id}},
   {mes:result.players[0].message,extra:{miemie_lobby_result:id}},{mes:'其他本地楼层'}];
 const history=roomHistory({results:[result]},chat);
 assert.equal(history.length,4);
 assert.match(history[1].mes,/UTF-8 Base64/);
 assert.doesNotMatch(history[1].mes,/秘密~~/);
 assert.equal(history[2].mes,raw);
 assert.doesNotMatch(chat[2].mes,/成员状态/);
 assert.equal(history[3].mes,'其他本地楼层');
 assert.deepEqual(roomHistory({results:[result],generationKind:'reroll'},chat),[chat[0],chat[3]]);
});

test('native stamping preserves a visible plug-in edit before preparation when processors left the projection intact',async()=>{
 for(const processor of [false,true]){
  const f=fixture('stop',{
   afterReceived(chat){chat[2].mes+='\n<illustration />';},
   prepareNative(){
    const message=(processor?'替换正文':'剧情。')+'\n\n<status>房主状态</status>';
    return {attempt:id,result:{id,variant:0,actions:[action],players:[{seat:0,message}]}};
   },
  });
  await f.generate();
  const row=f.files[0][2];
  assert.equal(row.mes,processor?'替换正文\n\n<status>房主状态</status>':'剧情。\n\n<status>房主状态</status>\n<illustration />');
  assert.equal(row.swipes[0],row.mes);
  assert.equal(row.extra.miemie_lobby_commit_attempt,id);
  assert.doesNotMatch(row.mes,/成员状态/);
 }
});


test('仅为原生输入已经替换过的本轮保留待处理文本，常规行动不重复存储',async()=>{
 for(const changed of [false,true]){
  let pending;
  const f=fixture('stop',{
   afterReceived(chat){if(changed)chat[1].mes+='（本轮）';},
   prepareNative(_body,options){
    pending=options.pendingAction;
    return {attempt:id,result:{id,variant:0,actions:[action],players:[{seat:0,message:'正文'}]}};
   },
  });
  await f.generate();
  assert.equal(pending,changed?'<!-- miemie-lobby-action:'+id+' -->\n已锁定行动（本轮）':undefined);
 }
});


test('准备回执时屏幕已移除本轮内部标记，但补存比对的仍是首次原生写入的行动',async()=>{
 for(const originalInput of ['已锁定行动','{{user}}']){
  let pending,firstWrite;
  const f=fixture('stop',{
   originalInput,
   afterReceived(chat){firstWrite=chat[1].mes;chat[1].mes=originalInput;},
   prepareNative(_body,options){
    pending=options.pendingAction;
    return {attempt:id,result:{id,variant:0,actions:[action],players:[{seat:0,message:'正文'}]}};
   },
  });
  await f.generate();
  assert.equal(pending,originalInput==='已锁定行动'?undefined:firstWrite);
 }
});
