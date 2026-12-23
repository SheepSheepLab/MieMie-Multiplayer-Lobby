import {generationReply,splitReply} from './context.mjs';
import {tavernModules} from './tavern-modules.mjs';
import {GenerationError} from './generation-errors.mjs';
import {visibleActionText} from './action-segments.mjs';

const pendingRound='miemie_lobby_native_attempt';
export const nativeCommitAttempt='miemie_lobby_commit_attempt';
// The native render precedes the final projection. Only changed live rows
// need painting after publication. A restored chat already shows saved text.
const repaintAfterCommit=new WeakSet();
export function takeNativeRepaint(row){return repaintAfterCommit.delete(row);}
function commitNativeFloor(row,text,extra){
 if(adoptNativeFloor(row,text,extra))repaintAfterCommit.add(row);
}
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
  const [tavern,openai,chats]=await tavernModules(host,'/script.js','/scripts/openai.js','/scripts/chats.js');
  if(typeof tavern.sendTextareaMessage==='function'&&openai.oai_settings&&typeof chats.hasPendingFileAttachment==='function'){
   return {manager:openai.promptManager,send:tavern.sendTextareaMessage,settings:openai.oai_settings,
    hasPendingFile:chats.hasPendingFileAttachment,sendUser:tavern.sendMessageAsUser,isGenerating:tavern.isGenerating};
  }
 }catch{/* Hosts without the native composer use the existing Helper compatibility path. */}
 return null;
}

export function nativeVisibleActions(actions){
 return actions.map(action=>action.name+'：'+visibleActionText(action)).join('\n\n');
}

// As in Tavern's /send followed by /trigger, make the real user floor
// available to generation listeners before they decide whether to run.
// The existing pending marker gives cancellation and recovery one owner.
export async function submitPublicAction({native,c,host,state,input,current,projected=false}){
 const composer=host.document.getElementById('send_textarea');
 if(!composer||composer.value||native.hasPendingFile()||native.isGenerating?.()||
    c.onlineStatus==='no_connection'||!current())return;
 const events=c.eventSource,type=c.eventTypes.MESSAGE_SENT,chat=c.chat;
 const mark={id:state.attemptId,kind:'action'};
 const direct=projected&&typeof c.addOneMessage==='function'&&typeof c.saveChat==='function'&&
  !host.__TAURITAVERN__?.api?.chatSurface?.isManagedOwnershipRequired?.();
 if(direct){
  // This path already publishes the pair itself. Move only the user
  // half ahead of assembly, retaining the single chat save at commit.
  const row={is_user:true,is_system:false,name:c.name1,send_date:new Date().toISOString(),
   mes:input,extra:{[pendingRound]:mark}};
  const index=chat.push(row)-1;
  const check=()=>{
   if(!current()||chat.at(-1)!==row)throw Error('本轮已取消或切换对话');
  };
  await events.emit(type,index);
  check();
  c.addOneMessage(row,{forceId:index});
  await events.emit(c.eventTypes.USER_MESSAGE_RENDERED,index);
  check();
  return row;
 }
 if(!native.sendUser||(!projected&&native.settings.send_if_empty?.trim()))return;
 const label=actionLabel(mark.id);
 let action;
 const capture=index=>{
  const row=chat[index];
  if(action||!row?.is_user||row.is_system||!current()||!row.mes.startsWith(label))return;
  action=row;
  row.mes=row.mes.slice(label.length);
  row.extra={...row.extra,[pendingRound]:mark};
 };
 events.makeFirst(type,capture);
 try{
  const sent=await native.sendUser(label+input,'');
  if(!current()||!sent?.is_user||chat.at(-1)!==sent||action&&sent!==action)throw Error('本轮已取消或切换对话');
  // An input regex may have rewritten the prefix. Only adopt the object
  // returned by the native sender, never an adjacent extension message.
  if(!action){
   action=sent;
   action.mes=action.mes.replace(label,'');
   action.extra={...action.extra,[pendingRound]:mark};
  }
  return action;
 }finally{events.removeListener(type,capture);}
}

export function nativePendingKind(row,resultId){
 const mark=nativeMark(row);
 return mark?.id===resultId?mark.kind:null;
}

export function matchesPendingAction(row,prepared,action){
 if(!row?.is_user||row.is_system||nativePendingKind(row,prepared.attempt)!=='action')return false;
 // The initial save contains the labelled submission. During assembly
 // Tavern can also save the display text with the same attempt in extra.
 return row.mes===action||row.mes===actionLabel(prepared.attempt)+action||
  (typeof prepared.pendingAction==='string'&&row.mes===prepared.pendingAction);
}

export function dropNativePending(extra){
 delete extra[pendingRound];
 return extra;
}

export function adoptNativeFloor(row,message,extra){
 const changed=row.mes!==message;
 row.mes=message;
 row.extra=extra;
 if(Array.isArray(row.swipes)){
  const index=row.swipe_id??0;
  row.swipes[index]=message;
  row.swipe_info??=[];
  row.swipe_info[index]={...row.swipe_info[index],extra};
 }
 return changed;
}

export async function discardNativeRound(context,helper,isCurrent,keep,native){
 if(!isCurrent())return;
 const pending=row=>{
  const mark=nativeMark(row);
  const committed=row.extra?.miemie_lobby_result??row.extra?.miemie_lobby_action;
  return mark?!keep.has(mark.id):row.extra?.[nativeCommitAttempt]&&!keep.has(committed);
 };
 const chat=context.chat;
 let indexes=[];
 for(let i=0;i<chat.length;i++)if(pending(chat[i]))indexes.push(i);
 if(!indexes.length)return;
 // Helper's affected-row refresh may dereference a deleted swipe after a
 // multi-row rollback. Retract a normal pending suffix via Tavern itself.
 if(native&&indexes[0]===chat.length-indexes.length){
  const rows=indexes.map(i=>chat[i]);
  while(rows.length&&chat.at(-1)===rows.at(-1)&&pending(rows.at(-1))){
   rows.pop();
   await context.deleteLastMessage();
   // MESSAGE_DELETED listeners may replace this chat or add a floor.
   if(!isCurrent())return;
  }
  indexes=rows.map(row=>chat.indexOf(row)).filter(i=>i>=0&&pending(chat[i]));
  if(!indexes.length){
   await native.finish();
   return;
  }
 }
 // Interleaved non-room rows need their original content and new DOM IDs.
 // Managed chat surfaces stay with the Helper's own mutation contract.
 await helper.deleteChatMessages(indexes,{refresh:indexes.length>1?'all':'affected'});
}

// Native generation writes its own floors. Capture and redact them before rendering,
// then let commit adopt the same floors after the usual round validation.
export async function sendNativeRound({host,context,native,state,isCurrent,isLive=()=>true,request,input,originalInput=input,prompt,prepareNative,sendIsolated}){
 const c=context(),events=c.eventSource,types=c.eventTypes;
 const composer=host.document.getElementById('send_textarea');
 if(!composer||!isCurrent())throw Error('请打开联机对话后重试');
 if(c.onlineStatus==='no_connection')throw new GenerationError('酒馆未连接','酒馆尚未连接聊天补全接口，请房主连接后重试');
 // The native composer consumes and resets the entire attachment form. Decide
 // after asynchronous floor cleanup, before changing any native setting or draft.
 if(native.hasPendingFile()){
  if(typeof sendIsolated!=='function')throw Error('当前生成接口不能隔离私人附件，已保留输入区内容');
  return sendIsolated();
 }
 if(sendIsolated&&composer.value)return sendIsolated();
 const chat=c.chat,originalRows=new Set(chat),draft=composer.value;
 const toolsBefore=native.settings.function_calling;
 const actionMark={id:state.attemptId,kind:'action'},replyMark={id:state.attemptId,kind:'reply'};
 const settingKeys=[[native.settings,'stream_openai'],[native.settings,'n'],[c.powerUserSettings,'auto_swipe'],[c.powerUserSettings?.auto_continue,'enabled'],[native.settings,'function_calling']];
 const originalSettings=settingKeys.map(([target,key])=>[target,key,target?.[key]]);
 const values=[false,1,false,false,false];
 const hooks=[];
 const listen=(type,handler)=>{
  events.makeFirst(type,handler);
  hooks.push(()=>events.removeListener(type,handler));
 };
 // A slow upstream may settle after the player has already returned to solo play.
 // Do not hold the room prompts or restore over later changes in the new chat.
 let released=false;
 const releaseOverrides=()=>{
  if(released)return;
  released=true;
  delete request.stop;
  for(const remove of hooks)remove();
  if(prompt)delete c.extensionPrompts[request.id];
  for(const [index,[target,key,value]] of originalSettings.entries()){
   if(value!==undefined&&target[key]===values[index])target[key]=value;
  }
 };
 let actionRow=request.submitted,replyRow,raw,failure,projection;
 request.ownsNativeRequest=()=>!!actionRow&&!replyRow&&isCurrent();
 request.nativeAction=()=>actionRow;
 try{
  // Keep the native renderer on its complete-reply path while the adapter
  // selects the actual transport mode from the host's preference.
  for(const [index,[target,key,value]] of originalSettings.entries())if(value!==undefined)target[key]=values[index];
  if(prompt)c.setExtensionPrompt(request.id,prompt,1,0,true);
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
    const parsed=splitReply(raw,state.frozen.players,request.output);
    visible=parsed.players.find(player=>player.seat===0)?.message??parsed.story;
   }catch(error){failure=error;}
   projection=visible;
   row.mes=visible;
   row.swipes=[visible];
   row.swipe_id=0;
   row.swipe_info=[];
   row.extra={...row.extra,[pendingRound]:replyMark};
  });
  if(prepareNative&&types.CHARACTER_MESSAGE_RENDERED&&events.on){
   const finalize=async(index,type)=>{
    if(type==='extension'||failure||!raw||!actionRow||!replyRow||chat[index]!==replyRow||
       nativePendingKind(replyRow,state.attemptId)!=='reply')return;
    const integrity=context().chatMetadata?.integrity;
    if(typeof integrity!=='string'||!integrity)return;
    const owned=()=>isCurrent()&&isLive()&&!request.cancelled&&chat.includes(actionRow)&&chat[index]===replyRow&&
     context().chatMetadata?.miemie_room_id===state.id&&context().chatMetadata?.integrity===integrity;
    if(!owned())return;
    // The full reply was already rendered through Tavern's normal events.
    // Tavern awaits this tail listener before serializing its native save.
    events.removeListener(types.CHARACTER_MESSAGE_RENDERED,finalize);
    try{
     // Assembly strips the label and restores literal macros for the screen.
     // Keep the submitted form when it cannot be derived from the action.
     const pendingAction=input!==originalInput?submitted:
      actionRow.mes===submitted||actionRow.mes===originalInput?undefined:actionRow.mes;
     const prepared=await prepareNative(raw,{integrity,pendingAction});
     if(!owned())throw Error('本轮已取消或切换对话');
     if(!prepared)return;
     const result=prepared.result,seat=result.players.find(player=>player.seat===0);
     if(prepared.attempt!==state.attemptId||!seat)throw Error('无法核验房主回合');
     const actionText=nativeVisibleActions(result.actions)||'本轮行动已锁定';
     commitNativeFloor(actionRow,actionText,dropNativePending({...actionRow.extra,
      miemie_lobby_action:result.id,[nativeCommitAttempt]:prepared.attempt}));
     // Render listeners may edit the visible host reply while processors run.
     // A processor's revised projection still takes precedence.
     const edited=seat.message===projection&&typeof replyRow.mes==='string'&&replyRow.mes.trim();
     commitNativeFloor(replyRow,edited?replyRow.mes:seat.message,dropNativePending({...replyRow.extra,
      miemie_lobby_result:result.id,miemie_lobby_variant:result.variant,miemie_lobby_display_revision:result.displayRevision??0,
      ...(result.moneyRevision?{miemie_lobby_money_revision:result.moneyRevision}:{}),
      [nativeCommitAttempt]:prepared.attempt}));
    }catch(error){failure=error;}
   };
   events.on(types.CHARACTER_MESSAGE_RENDERED,finalize);
   hooks.push(()=>events.removeListener(types.CHARACTER_MESSAGE_RENDERED,finalize));
  }
  listen(types.CHAT_CHANGED,()=>{
   if(released||isCurrent())return;
   const stop=request.cancelled?null:request.stop;
   request.cancelAssembly?.();
   releaseOverrides();
   stop?.();
  });
  const submitted=actionLabel(state.attemptId)+input;
  const integrity=c.chatMetadata?.integrity;
  if(types.GENERATION_AFTER_COMMANDS&&typeof integrity==='string'&&integrity&&
     c.chatMetadata?.miemie_room_id===state.id){
   let command,payload,approved=false;
   const current=()=>{
    const active=context();
    return isLive()&&isCurrent()&&!request.cancelled&&active.chat===chat&&
      active.chatMetadata?.integrity===integrity&&active.chatMetadata?.miemie_room_id===state.id;
   };
   const noTools=()=>!Object.hasOwn(payload,'tools')&&!Object.hasOwn(payload,'tool_choice');
   const proof=Object.freeze({id:request.id,approve(candidate){
    if(candidate!==payload||!payload||approved||!current()||!noTools())return false;
    approved=true;
    request.validateToolProjection=()=>current()&&noTools();
    return true;
   }});
   const observeCommands=(type,options,dryRun)=>{
    if(dryRun===true)return;
    if(command||type!=='normal'||!options||typeof options!=='object'||
       !current()||(request.submitted?chat.at(-1)!==request.submitted:composer.value!==submitted)||native.settings.function_calling!==false){
     command=null;
     delete request.command;
     events.removeListener(types.GENERATION_AFTER_COMMANDS,observeCommands);
     return;
    }
    request.command=command=options;
   };
   request.toolProjection=subject=>toolsBefore===true&&current()&&command&&
      (subject===command||payload&&subject===payload)?proof:null;
   request.claimToolProjection=(candidate,row)=>{
    if(command&&!payload&&current()&&row===actionRow&&nativePendingKind(row,state.attemptId)==='action'&&
       (row===request.submitted||row.mes.startsWith(actionLabel(state.attemptId))))payload=candidate;
   };
   listen(types.GENERATION_AFTER_COMMANDS,observeCommands);
  }
  if(!request.submitted)composer.value=submitted;
  request.stop=()=>c.stopGeneration?.();
  try{await native.send();}
  catch(error){
   const envelope=await request.body;
   if(envelope)generationReply(envelope);
   throw error;
  }
  if(!isCurrent())throw Error('房主已切换联机对话');
  if(!request.sent)throw new GenerationError('未识别到本轮请求','大厅未收到酒馆的本轮请求组装通知，行动已保留。');
  if(failure)throw failure;
  return generationReply(raw??await request.body);
 }finally{
  delete request.command;
  delete request.toolProjection;
  delete request.claimToolProjection;
  delete request.validateToolProjection;
  if(isCurrent()&&(composer.value===actionLabel(state.attemptId)+input||!composer.value))composer.value=draft;
  releaseOverrides();
 }
}
