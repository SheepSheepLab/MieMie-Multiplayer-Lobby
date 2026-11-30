import test from 'node:test';
import assert from 'node:assert/strict';
import {captureRoundResponse,roundStreamEnabled} from '../src/round-response.mjs';

const route='/api/backends/chat-completions/generate';
const encoder=new TextEncoder();
const frame=body=>'data: '+JSON.stringify(body)+'\r\n\r\n';
const delta=(content,finish_reason=null)=>({choices:[{index:0,delta:{content},finish_reason}]});

function fixture({stream=true,type=stream?'text/event-stream':'application/json'}={}){
 let upstream;
 const response=new Response(new ReadableStream({start(controller){upstream=controller;}}),{
  headers:{'content-type':type},
 });
 const payload={stream,messages:[{role:'user',content:'只在测试中使用'}]};
 const request={payload};
 const fetch=async()=>response;
 const host={location:new URL('http://127.0.0.1:8000/'),fetch};
 const diagnostic={};
 const release=captureRoundResponse(host,request,{isCurrent:()=>true,diagnostic});
 return {diagnostic,host,request,release,fetch,
  send:()=>host.fetch(route,{body:JSON.stringify(payload)}),
  write:text=>upstream.enqueue(encoder.encode(text)),close:()=>upstream.close()};
}

test('a streamed provider response stays invisible to Tavern until the turn is complete',async()=>{
 const f=fixture({type:'text/plain'}),prompt='共同正文。<user1><status>成员专属</status></user1>';
 let returned=false;
 const pending=f.send().then(async response=>{returned=true;return response.json();});
 const first=frame(delta(prompt.slice(0,8)));
 f.write(first.slice(0,-1));f.write(first.slice(-1));
 while(f.diagnostic.transport.首个流式事件毫秒===null)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(returned,false);
 f.write(frame(delta(prompt.slice(8),'stop'))+'data: [DONE]\n\n');
 assert.deepEqual(await pending,{choices:[{index:0,message:{role:'assistant',content:prompt},finish_reason:'stop'}]});
 assert.equal(f.diagnostic.transport.流式,true);
 assert.equal(f.diagnostic.transport.响应模式,'SSE');
 assert.equal(f.diagnostic.transport.完整收到,true);
 f.release();
 assert.equal(f.host.fetch,f.fetch);
});

test('an endpoint that replies with complete JSON still works when the request was streamed',async()=>{
 const f=fixture({type:'application/json'}),result=f.send();
 const body={choices:[{message:{content:'完整正文'},finish_reason:'stop'}]};
 f.write(' \n');f.write(JSON.stringify(body));f.close();
 assert.deepEqual(await (await result).json(),body);
 assert.equal(f.diagnostic.transport.响应模式,'JSON');
 assert.equal(f.diagnostic.transport.首个流式事件毫秒,null);
 f.release();
});

test('a filter and an incomplete stream fail before Tavern can render a reply',async()=>{
 for(const finish of ['content_filter',null]){
  const f=fixture();
  const pending=f.send();
  f.write(frame(delta('已有的片段',finish)));
  f.close();
  await assert.rejects(pending,error=>error.category===(finish?'内容过滤':'流式接收失败'));
  assert.equal(f.diagnostic.transport.完整收到,false);
  assert.equal(f.request.body,undefined);
  f.release();
 }
});

test('provider-shaped Gemini and Claude stream chunks preserve visible text and finish reasons',async()=>{
 const mixed=[
  [{candidates:[{content:{parts:[{thought:true,text:'内部推理'},{text:'甲'}]}}]},
   {candidates:[{content:{parts:[{text:'乙'}]},finishReason:'STOP'}]}],
  [{type:'content_block_delta',delta:{thinking:'内部推理'}},
   {type:'content_block_delta',delta:{text:'甲乙'}},{type:'message_delta',delta:{stop_reason:'end_turn'}},
   {type:'message_stop'}],
 ];
 for(const frames of mixed){
  const f=fixture(),result=f.send();
  for(const part of frames)f.write(frame(part));
  f.close();
  assert.equal((await (await result).json()).choices[0].message.content,'甲乙');
  f.release();
 }
});

test('closing a room during a stream prevents its late reply from reaching Tavern',async()=>{
 const f=fixture(),result=f.send();
 f.write(frame(delta('半段')));
 f.request.cancelled=true;
 f.write(frame(delta('结束','stop')));f.close();
 await assert.rejects(result,{name:'AbortError'});
 assert.equal(f.request.body,undefined);
 f.release();
});

test('the wire preference follows the host and respects provider restrictions',()=>{
 assert.equal(roundStreamEnabled(true,{chat_completion_source:'custom',model:'Gemini'}),true);
 assert.equal(roundStreamEnabled(false,{chat_completion_source:'custom',model:'Gemini'}),false);
 assert.equal(roundStreamEnabled(true,{chat_completion_source:'openai',model:'o1'}),false);
 assert.equal(roundStreamEnabled(true,{chat_completion_source:'workers_ai',json_schema:{}}),false);
});
