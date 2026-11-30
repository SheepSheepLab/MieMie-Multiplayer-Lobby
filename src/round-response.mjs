import {GenerationError,providerFailure,providerFields} from './generation-errors.mjs';

const route='/api/backends/chat-completions/generate';
const maxReplyChars=500000;
const maxEventChars=4*1024*1024;
const streamUnavailable=()=>new GenerationError('流式接收失败','模型接口的流式回复未完整结束，本轮行动已保留。');

export function roundStreamEnabled(preference,data){
 const source=data.chat_completion_source;
 if(['openai','azure_openai','custom','xai','aimlapi','moonshot'].includes(source)&&['o1','o1-2024-12-17'].includes(data.model))return false;
 if(source==='workers_ai'&&data.json_schema)return false;
 return preference===true;
}

function textParts(parts){
 return parts.filter(part=>part&&!part.thought&&typeof part.text==='string'
  &&(part.type===undefined||['text','output_text'].includes(part.type))).map(part=>part.text).join('');
}

function chunkText(frame){
 const choice=frame.choices?.find(choice=>(choice?.index??0)===0);
 const content=choice?.delta?.content??choice?.message?.content??choice?.text
  ??frame.candidates?.[0]?.content?.parts??frame.delta?.message?.content?.text
  ??frame.delta?.text??frame.content_block?.text;
 return typeof content==='string'?content:Array.isArray(content)?textParts(content):'';
}

function stopReason(frame){
 return frame.choices?.find(choice=>(choice?.index??0)===0)?.finish_reason??frame.candidates?.[0]?.finishReason
  ??frame.delta?.stop_reason??frame.delta?.finish_reason??frame.stop_reason;
}

const reasonAliases={end_turn:'stop',stop_sequence:'stop',max_tokens:'length',tool_use:'tool_calls',refusal:'content_filter'};
const normalizedReason=reason=>{
 const key=String(reason).toLowerCase();
 return Object.hasOwn(reasonAliases,key)?reasonAliases[key]:key;
};

// This body belongs to the model connection. Tavern only receives the complete
// response, so its streaming renderer cannot expose another seat's status.
async function collect(response,onEvent){
 if(!response.body)throw streamUnavailable();
 const reader=response.body.getReader(),decoder=new TextDecoder();
 let lineBuffer='',cr='',eventLines=[],eventChars=0,text='',finished=false,doneMarker=false,terminal,usage;
 let mode='',prefix='',json='';
 function event(){
  const value=eventLines.join('\n');
  eventLines=[];eventChars=0;
  if(!value)return;
  onEvent();
  if(value.trim()==='[DONE]'){finished=true;doneMarker=true;return;}
  let frame;
  try{frame=JSON.parse(value);}catch{throw streamUnavailable();}
  if(!frame||typeof frame!=='object')throw streamUnavailable();
  const reason=stopReason(frame);
  if(reason)terminal=normalizedReason(reason);
  const fields=providerFields(frame);
  if(terminal)fields.结束原因=String(terminal).toUpperCase();
  const failure=providerFailure(fields);
  if(failure)throw failure;
  if(reason||['message_stop','message-end'].includes(frame.type))finished=true;
  text+=chunkText(frame);
  if(text.length>maxReplyChars)throw new GenerationError('回合回复过长','模型回复超过联机回合可写入的长度。');
  if(frame.usage||frame.usageMetadata)usage=frame.usage??frame.usageMetadata;
 }
 function feed(chunk){
  let clean=cr+chunk;
  cr=clean.endsWith('\r')?'\r':'';
  if(cr)clean=clean.slice(0,-1);
  const lines=(lineBuffer+clean.replace(/\r\n|\r/g,'\n')).split('\n');
  lineBuffer=lines.pop();
  if(lineBuffer.length>maxEventChars)throw streamUnavailable();
  for(const line of lines){
   if(line===''){
    event();
    if(doneMarker)break;
   }else if(line.startsWith('data:')){
    eventChars+=line.length;
    if(eventChars>maxEventChars)throw streamUnavailable();
    eventLines.push(line.slice(5).replace(/^ /,''));
   }
  }
 }
 function receive(chunk){
  if(!mode){
   prefix+=chunk;
   const initial=prefix.trimStart()[0];
   if(!initial){
    if(prefix.length>maxEventChars)throw streamUnavailable();
    return;
   }
   mode=initial==='{'||initial==='['?'JSON':'SSE';
   chunk=prefix;prefix='';
  }
  if(mode==='JSON'){
   json+=chunk;
   if(json.length>maxEventChars)throw streamUnavailable();
  }else feed(chunk);
 }
 try{
  while(!doneMarker){
   const next=await reader.read();
   if(next.done){
    receive(decoder.decode());
    if(mode==='SSE')feed('\n\n');
    break;
   }
   receive(decoder.decode(next.value,{stream:true}));
  }
  if(mode==='JSON')return {mode,body:JSON.parse(json)};
  if(!finished)throw streamUnavailable();
  return {mode,body:{choices:[{index:0,message:{role:'assistant',content:text},finish_reason:terminal??'stop'}],
   ...(usage?{usage}:{})}};
 }catch(error){
  if(error instanceof GenerationError||error?.name==='AbortError')throw error;
  throw streamUnavailable();
 }finally{
  void reader.cancel().catch(()=>{});
  reader.releaseLock();
 }
}

export function captureRoundResponse(host,request,{isCurrent,diagnostic}){
 const fetch=host.fetch;
 if(typeof fetch!=='function'||!host.location)return ()=>{};
 let attached=true,matched=false;
 const capture=async function(resource,options){
  const own=attached&&!matched&&request.payload&&typeof options?.body==='string'
   &&options.body===JSON.stringify(request.payload);
  const url=own?new URL(typeof resource==='string'?resource:resource?.url??resource,host.location.href):null;
  const roundRequest=url?.origin===host.location.origin&&url?.pathname===route;
  if(!roundRequest)return fetch.apply(this,arguments);
  const check=()=>{
   if(!isCurrent()||request.cancelled)throw new DOMException('联机请求已取消','AbortError');
  };
  matched=true;
  check();
  const transport={流式:request.payload.stream===true,收到响应头毫秒:null,首个流式事件毫秒:null,完整收到:false};
  if(diagnostic)diagnostic.transport=transport;
  const started=Date.now();
  const response=await fetch.apply(this,arguments);
  check();
  transport.收到响应头毫秒=Date.now()-started;
  if(response.ok&&transport.流式){
   const {body,mode}=await collect(response,()=>{transport.首个流式事件毫秒??=Date.now()-started;});
   check();
   transport.响应模式=mode;
   transport.完整收到=true;
   request.body=Promise.resolve(body);
   return new Response(JSON.stringify(body),{status:response.status,headers:{'Content-Type':'application/json'}});
  }
  request.body=response.clone().json().then(body=>{
   transport.完整收到=response.ok;
   return body;
  },()=>null);
  return response;
 };
 host.fetch=capture;
 return ()=>{
  attached=false;
  if(host.fetch===capture)host.fetch=fetch;
 };
}
