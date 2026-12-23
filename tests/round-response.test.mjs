import test from 'node:test';
import assert from 'node:assert/strict';
import {captureRoundResponse,roundStreamEnabled} from '../src/round-response.mjs';
import {generationReply,splitReply} from '../src/context.mjs';

const route='/api/backends/chat-completions/generate';
const encoder=new TextEncoder();
const frame=body=>'data: '+JSON.stringify(body)+'\r\n\r\n';
const delta=(content,finish_reason=null)=>({choices:[{index:0,delta:{content},finish_reason}]});
const players=[
 {id:'host',seat:0,name:'房主',description:''},
 {id:'guest',seat:1,name:'来宾',description:''},
];
const completeReply='共同剧情<user0><status>房主状态</status></user0><user1><status>来宾状态</status></user1>';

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
  write:text=>upstream.enqueue(encoder.encode(text)),close:()=>upstream.close(),fail:error=>upstream.error(error)};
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

test('a long SSE reply is collected without discarding text across events',async()=>{
 const f=fixture(),pending=f.send();
 const first='长'.repeat(300000),last='続'.repeat(250000);
 f.write(frame(delta(first)));
 f.write(frame(delta(last,'stop'))+'data: [DONE]\n\n');
 f.close();
 const body=await (await pending).json();
 assert.equal(body.choices[0].message.content,first+last);
 f.release();
});

test('a large SSE event preserves its text even when provider metadata makes the event large',async()=>{
 const f=fixture(),pending=f.send();
 const body={...delta('完整正文','stop'),metadata:'x'.repeat(4*1024*1024)};
 const line=frame(body);
 f.write(line.slice(0,-4));
 f.write(line.slice(-4));
 f.close();
 assert.equal((await (await pending).json()).choices[0].message.content,'完整正文');
 f.release();
});

test('a large JSON reply is preserved when the provider falls back from SSE',async()=>{
 const f=fixture({type:'application/json'}),pending=f.send();
 const content='长'.repeat(4*1024*1024+1);
 const payload={choices:[{message:{content},finish_reason:'stop'}]};
 const json=JSON.stringify(payload);
 f.write(json.slice(0,json.length/2));
 f.write(json.slice(json.length/2));
 f.close();
 assert.deepEqual(await (await pending).json(),payload);
 f.release();
});

for(const native of [false,true])test('a large nonstreaming reply remains intact in the native response and round capture'+(native?' (native renderer)':''),async()=>{
 const f=fixture({stream:false});
 f.request.native=native;
 const pending=f.send();
 const content='x'.repeat(17*1024*1024);
 const payload={choices:[{message:{content},finish_reason:'stop'}]};
 f.write(JSON.stringify(payload));f.close();
 assert.deepEqual(await (await pending).json(),payload);
 assert.deepEqual(await f.request.body,payload);
 f.release();
});

test('clean EOF completes delimited SSE for a valid round without inventing a finish reason',async()=>{
 for(const separator of ['\n\n','\r\n\r\n','\r\r']){
  const f=fixture(),pending=f.send();
  const event='data: '+JSON.stringify(delta(completeReply))+separator;
  f.write(event.slice(0,-1));f.write(event.slice(-1));f.close();
  const {choices:[choice]}=await (await pending).json();
  assert.equal(choice.finish_reason,null);
  assert.equal(choice.message.content,completeReply);
  assert.equal(splitReply(choice.message.content,players).players[1].message,'共同剧情\n\n<status>来宾状态</status>');
  f.release();
 }
});

test('a clean EOF with no finish reason still requires a real reply and all expected seats',async()=>{
 const empty=fixture(),emptyResponse=empty.send();
 empty.write(frame(delta('  ')));empty.close();
 await assert.rejects(emptyResponse,error=>error.category==='流式接收失败');
 empty.release();
 const missing=fixture(),missingResponse=missing.send();
 missing.write(frame(delta('共同剧情<user0><status>房主状态</status></user0>')));
 missing.close();
 const {choices:[choice]}=await (await missingResponse).json();
 assert.throws(()=>splitReply(choice.message.content,players),/user1/);
 missing.release();
});

test('clean EOF does not flush an unfinished event even after a valid seat response or stop frame',async()=>{
 for(const event of [
  'data: '+JSON.stringify(delta(completeReply,'stop'))+'\n',
  frame(delta(completeReply,'stop'))+'data: {"choices":',
  frame(delta(completeReply))+'data: }\n\n',
 ]){
  const f=fixture(),pending=f.send();
  f.write(event);f.close();
  await assert.rejects(pending,error=>error.category==='流式接收失败');
  assert.equal(f.request.body,undefined);
  f.release();
 }
});

test('a stream read failure does not commit a previously received complete seat response',async()=>{
 const f=fixture(),pending=f.send();
 f.write(frame(delta(completeReply,'stop')));
 while(f.diagnostic.transport.首个流式事件毫秒===null)await new Promise(resolve=>setImmediate(resolve));
 f.fail(new TypeError('fixture stream interrupted'));
 await assert.rejects(pending,error=>error.category==='流式接收失败');
 assert.equal(f.request.body,undefined);
 f.release();
});

test('a filter and an incomplete stream fail before Tavern can render a reply',async()=>{
 for(const finish of ['content_filter',null]){
  const f=fixture();
  const pending=f.send();
  f.write(finish?frame(delta('已有的片段',finish)):'data: {"choices":');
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

test('real HTTP status survives a redacted or non-JSON error and never overwrites a provider status',async()=>{
 for(const stream of [true,false]){
  for(const [body,code] of [['<html>bad gateway</html>',524],['{"error":{"message":"接口暂不可用"}}',524],['{"error":{"code":429}}',429]]){
   const original=new Response(body,{status:524});
   const host={location:new URL('http://127.0.0.1:8000/'),fetch:async()=>original};
   const payload={stream,messages:[{role:'user',content:'test'}]};
   const request={payload};
   const release=captureRoundResponse(host,request,{isCurrent:()=>true});
   try {
    const result=await host.fetch(route,{body:JSON.stringify(payload)});
    assert.equal(result,original);
    assert.equal(await result.text(),body);
    const captured=await request.body;
    assert.throws(()=>generationReply(captured),e=>e.category===String(code));
   }finally{release();}
  }
 }
});

test('late native JSON cannot reach the renderer if the chat changed after response headers',async()=>{
 const f=fixture({stream:false});
 f.request.native=true;
 try{
  const output=f.send().then(response=>response.json());
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.request.body);
  f.request.cancelled=true;
  f.write(JSON.stringify({choices:[{message:{content:completeReply}}]}));
  f.close();
  await assert.rejects(output,{name:'AbortError'});
 }finally{f.release();}
});
