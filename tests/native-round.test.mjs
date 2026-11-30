import test from 'node:test';
import assert from 'node:assert/strict';
import {discardNativeRound,nativeHiddenContext,nativePendingKind,sendNativeRound} from '../src/native-round.mjs';
import {prepareActionSegments} from '../src/action-segments.mjs';
import {captureRoundResponse} from '../src/round-response.mjs';

const id='536b9563-9dd8-4267-88c0-3fa3aa8a9ae3';
const raw='剧情。<user0><status>房主状态</status></user0><user1><status>成员状态</status></user1>';
const players=[{id:'host',seat:0,name:'房主',description:''},{id:'guest',seat:1,name:'成员',description:''}];
const action={seat:1,name:'成员',segments:prepareActionSegments('公开~~秘密~~','mixed')};

function fixture(finish='stop'){
 const calls=new Map();
 const events={
  makeFirst(type,listener){calls.set(type,listener);},
  removeListener(type,listener){if(calls.get(type)===listener)calls.delete(type);},
 };
 const composer={value:'原有草稿'};
 const chat=[{mes:'开场'}];
 const context={
  chat,eventSource:events,extensionPrompts:{},
  eventTypes:{MESSAGE_SENT:'sent',MESSAGE_RECEIVED:'received',CHAT_CHANGED:'changed'},
  powerUserSettings:{auto_swipe:true,auto_continue:{enabled:true}},
  setExtensionPrompt(key,text,position,depth,scan){this.extensionPrompts[key]={text,position,depth,scan};},
 };
 const body={choices:[{finish_reason:finish,message:{content:raw}}]};
 const host={
  document:{getElementById:()=>composer},location:new URL('http://127.0.0.1:8000/'),
  fetch:async()=>Response.json(body),
 };
 const fetch=host.fetch;
 const state={attemptId:id,frozen:{players}};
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
  },
 };
 return {host,fetch,composer,native,chat,calls,context,
  async generate(){
   const release=captureRoundResponse(host,request,{isCurrent:()=>true});
   try{return await sendNativeRound({host,native,state,request,context:()=>context,isCurrent:()=>true,
    input:'已锁定行动',prompt:'联机格式',history:[]});}
   finally{release();}
  }};
}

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

test('native context preserves private actions and previous member statuses at their history depth',()=>{
 const {current,history}=nativeHiddenContext({
  frozen:{actions:[action]},results:[{id,round:1,actions:[action],players:[
   {...players[0],status:'<status>显示在房主原生楼层</status>'},
   {...players[1],status:'<status>仅供裁判续写</status>'},
  ]}],
 },[{mes:'开场'},{extra:{miemie_lobby_result:id}},{mes:'其他本地楼层'}]);
 assert.match(current,/UTF-8 Base64/);
 assert.doesNotMatch(current,/秘密~~/);
 assert.equal(history[0].depth,2);
 assert.match(history[0].text,/仅供裁判续写/);
 assert.doesNotMatch(history[0].text,/显示在房主原生楼层/);
});
