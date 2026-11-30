import {generationReply,splitReply} from './context.mjs';
import {modelActionText,visibleActionText} from './action-segments.mjs';

const pendingRound='miemie_lobby_native_attempt';
const sentAction=/^<!-- miemie-lobby-action:([\da-f-]{36}) -->\n/;
const actionLabel=id=>'<!-- miemie-lobby-action:'+id+' -->\n';

function nativeMark(row){
 return row?.extra?.[pendingRound]??(row?.is_user&&sentAction.test(row.mes)
  ?{id:sentAction.exec(row.mes)[1],kind:'action'}:null);
}

export function stripNativeActionLabel(value){
 return value.replace(/<!-- miemie-lobby-action:[\da-f-]{36} -->\n?/g,'');
}

export async function nativeSender(host,context,helper){
 if(!context.eventSource?.makeFirst||!context.setExtensionPrompt||!context.extensionPrompts||
    !helper.deleteChatMessages||!helper.setChatMessages||!host.location||!host.document?.getElementById('send_textarea'))return null;
 try{
  // The Helper runs global scripts in an iframe. Load the same module instances
  // that back the Tavern page and its native input, from the parent realm.
  const load=host.Function('return Promise.all([import("/script.js"),import("/scripts/openai.js"),import("/scripts/chats.js")])');
  const [tavern,openai,chats]=await load();
  if(typeof tavern.sendTextareaMessage==='function'&&openai.oai_settings&&typeof chats.hasPendingFileAttachment==='function'){
   return {send:tavern.sendTextareaMessage,settings:openai.oai_settings,hasPendingFile:chats.hasPendingFileAttachment};
  }
 }catch{/* Hosts without the native composer use the existing Helper compatibility path. */}
 return null;
}

function privateActions(actions){
 return actions.filter(action=>action.segments?.some(part=>part.hidden))
  .map(action=>'[user'+action.seat+' '+action.name+']\n'+modelActionText(action)).join('\n\n');
}

export function nativeHiddenContext(state,chat){
 const current=privateActions(state.frozen.actions);
 const floors=chat.filter(row=>!row.is_system);
 const indexByResult=new Map(floors.flatMap((row,index)=>row.extra?.miemie_lobby_result?[[row.extra.miemie_lobby_result,index]]:[]));
 const history=state.results.flatMap((result,index)=>{
  const floor=indexByResult.get(result.id);
  const actions=privateActions(result.actions);
  const statuses=result.players?.filter(player=>(floor===undefined||player.seat!==0)&&player.status)
   .map(player=>'<user'+player.seat+'>'+player.status+'</user'+player.seat+'>').join('\n')??'';
  const parts=[floor===undefined?result.story:'',actions,statuses].filter(Boolean);
  if(!parts.length)return [];
  // Keep supplements next to their round in the history so Tavern can clip older
  // history to its token budget instead of reserving space for an ever-growing prompt.
  const depth=floor===undefined?2*(state.results.length-index):floors.length-floor;
  return [{depth,text:'第 '+result.round+' 回合的裁判记录，秘密部分不得写入共享剧情。\n'+parts.join('\n')}];
 });
 return {history,current:current?'本轮仅裁判可见的完整行动。按席位补充玩家消息中已遮住的部分，不要重复执行公开段。\n'+current:''};
}

export function nativeVisibleActions(actions){
 return actions.map(action=>action.name+'：'+visibleActionText(action)).join('\n\n');
}

export function nativePendingKind(row,resultId){
 const mark=nativeMark(row);
 return mark?.id===resultId?mark.kind:null;
}

export function dropNativePending(extra){
 delete extra[pendingRound];
 return extra;
}

export async function discardNativeRound(context,helper,isCurrent,keep){
 if(!isCurrent())return;
 const indexes=context.chat.flatMap((row,index)=>{
  const mark=nativeMark(row);
  return mark&&!keep.has(mark.id)?[index]:[];
 });
 if(indexes.length)await helper.deleteChatMessages(indexes);
}

// Native generation writes its own floors. Capture and redact them before rendering,
// then let commit adopt the same floors after the usual round validation.
export async function sendNativeRound({host,context,native,state,isCurrent,request,input,prompt,history}){
 const c=context(),events=c.eventSource,types=c.eventTypes;
 const composer=host.document.getElementById('send_textarea');
 if(!composer||!isCurrent())throw Error('请打开联机对话后重试');
 if(c.onlineStatus==='no_connection')throw Error('酒馆尚未连接聊天补全接口，请房主连接后重试');
 if(native.hasPendingFile())throw Error('请先处理酒馆输入区里的待发送附件，再重试本轮');
 const chat=c.chat,originalRows=new Set(chat),draft=composer.value;
 const actionMark={id:state.attemptId,kind:'action'},replyMark={id:state.attemptId,kind:'reply'};
 const settingKeys=[[native.settings,'stream_openai'],[native.settings,'n'],[c.powerUserSettings,'auto_swipe'],[c.powerUserSettings?.auto_continue,'enabled'],[native.settings,'function_calling']];
 const originalSettings=settingKeys.map(([target,key])=>[target,key,target?.[key]]);
 const values=[false,1,false,false,false];
 const promptKeys=[request.id,...history.map((_,index)=>request.id+'-round-'+index)];
 const hooks=[];
 const listen=(type,handler)=>{
  events.makeFirst(type,handler);
  hooks.push(()=>events.removeListener(type,handler));
 };
 let actionRow,replyRow,raw,failure;
 request.ownsNativeRequest=()=>!!actionRow&&!replyRow&&isCurrent();
 request.nativeAction=()=>actionRow;
 try{
  // Keep the native renderer on its complete-reply path while the adapter
  // selects the actual transport mode from the host's preference.
  for(const [index,[target,key,value]] of originalSettings.entries())if(value!==undefined)target[key]=values[index];
  c.setExtensionPrompt(request.id,prompt,1,0,true);
  for(const [index,{text,depth}] of history.entries())c.setExtensionPrompt(promptKeys[index+1],text,1,depth,false);
  listen(types.MESSAGE_SENT,index=>{
   const row=chat[index];
   if(actionRow||!isCurrent()||originalRows.has(row)||!row?.is_user)return;
   actionRow=row;
   row.extra={...row.extra,[pendingRound]:actionMark};
  });
  listen(types.MESSAGE_RECEIVED,async(index,type)=>{
   const row=chat[index];
   if(!actionRow||replyRow||!request.sent||!isCurrent()||originalRows.has(row)||!row||row.is_user||type==='extension')return;
   replyRow=row;
   const envelope=await request.body;
   let visible='';
   try{
    if(request.cancelled)throw Error('已取消生成，可以重试');
    raw=generationReply(envelope??row.mes);
    const parsed=splitReply(raw,state.frozen.players);
    visible=parsed.players.find(player=>player.seat===0)?.message??parsed.story;
   }catch(error){failure=error;}
   row.mes=visible;
   row.swipes=[visible];
   row.swipe_id=0;
   row.swipe_info=[];
   row.extra={...row.extra,[pendingRound]:replyMark};
  });
  listen(types.CHAT_CHANGED,()=>{if(!isCurrent())c.stopGeneration?.();});
  const submitted=actionLabel(state.attemptId)+input;
  composer.value=submitted;
  try{await native.send();}
  catch(error){
   const envelope=await request.body;
   if(envelope)generationReply(envelope);
   throw error;
  }
  if(!isCurrent())throw Error('房主已切换联机对话');
  if(!request.sent)throw Error('酒馆未发送本轮联机请求');
  if(failure)throw failure;
  return generationReply(raw??await request.body);
 }finally{
  if(isCurrent()&&(composer.value===actionLabel(state.attemptId)+input||!composer.value))composer.value=draft;
  for(const remove of hooks)remove();
  for(const key of promptKeys)delete c.extensionPrompts[key];
  for(const [index,[target,key,value]] of originalSettings.entries()){
   if(value!==undefined&&target[key]===values[index])target[key]=value;
  }
 }
}
