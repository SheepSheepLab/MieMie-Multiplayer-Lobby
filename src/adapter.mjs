import {deferPromptPreview,isolatedModules,sendIsolatedRound} from './isolated-round.mjs';
import {requestSummary,ttSummary,environmentSummary,modelFamily,presetVersion} from './generation-diagnostics.mjs';
import {expandWorldInfo} from './worldinfo.mjs';
import {roomPrompts,findFormatSection} from './status-prompts.mjs';
import {participantContext} from './context.mjs';
import {privateActionMode,visibleActionText} from './action-segments.mjs';
import {createTavernMapAdapter,includesChatFile,readListedChat,saveRoomChat} from './tavern-room-map.mjs';
import {ATTACHMENT_TYPES,attachmentPath,isNativeGeneratedFloorImage} from './shared-attachments.mjs';
import {actionText,roomHistory,hasHiddenAction,publicActionInput,storedHistory} from './round-history.mjs';
import {moneyPrompt} from './games/rp-money.mjs';
import {nativeSender,nativeVisibleActions,submitPublicAction,nativePendingKind,matchesPendingAction,dropNativePending,stripNativeActionLabel,adoptNativeFloor,nativeCommitAttempt,
 discardNativeRound,sendNativeRound,takeNativeRepaint} from './native-round.mjs';
import {captureRoundResponse,roundStreamEnabled} from './round-response.mjs';

function roundUpdates(saved,result,{host,deferMoney}){
 const previous=saved?.miemie_lobby_variant??0,variant=result.variant??0;
 return {
  newerVariant:previous<variant,
  newerStory:!host&&previous===variant&&(saved?.miemie_lobby_display_revision??0)<(result.displayRevision??0),
  newerMoney:!deferMoney&&previous===variant&&(saved?.miemie_lobby_money_revision??0)<(result.moneyRevision??0),
 };
}

// A successful re-roll is a new assistant message at the same room index,
// like Tavern regeneration. Do not turn the old object into a different
// answer: extensions can retain it and attach results to it asynchronously.
// Edits and settlements within one variant still patch the original object.
function regeneratedReply(previous,message,extra){
 const row={name:previous.name,is_user:false,is_system:false,send_date:new Date().toISOString(),mes:message,extra};
 if(previous.force_avatar!==undefined)row.force_avatar=previous.force_avatar;
 if(previous.original_avatar!==undefined)row.original_avatar=previous.original_avatar;
 return row;
}

function roomMacroEngine(context){
 const engine=context.macros?.engine;
 if(context.powerUserSettings?.experimental_macro_engine&&engine){
  if(typeof engine.addPreProcessor==='function'&&typeof engine.removePreProcessor==='function')return {processor:engine};
  const builder=context.macros.envBuilder;
  if(typeof engine.evaluate==='function'&&typeof builder?.registerProvider==='function')return {builder};
 }else if(typeof context.registerMacro==='function'&&typeof context.unregisterMacro==='function'&&typeof context.substituteParamsExtended==='function'){
  return null;
 }
 throw Error('当前酒馆的宏引擎无法展开多人身份，请切换到受支持的宏引擎');
}

// 1.15 exposes per-expansion dynamic macros, but registerProvider has no
// unregister. A single inert dispatcher in the Tavern realm survives iframe
// reloads. Only the current request supplies a projection, never a saved macro.
function projectRoomIdentity(host,builder,provide){
 const key=Symbol.for('miemie.multiplayer-lobby.macro-provider');
 let dispatch=host[key];
 if(dispatch?.builder!==builder){
  dispatch=host.Function('return function roomEnv(env){roomEnv.provide?.(env)}')();
  dispatch.builder=builder;
  builder.registerProvider(dispatch);
  host[key]=dispatch;
 }
 dispatch.provide=provide;
 return ()=>{if(dispatch.provide===provide)delete dispatch.provide;};
}

export function createAdapter(host,helper=host.TavernHelper){
 const context=()=>host.SillyTavern?.getContext();
 const roomMaps=createTavernMapAdapter(host,context,helper);
 function currentChat(c){
  const id=c?.characterId;
  const chatId=c?.getCurrentChatId?.()??c?.chatId;
  if(id==null||c.groupId||(c.characters&&!c.characters[id])||typeof chatId!=='string'||!chatId)throw Error('请先在酒馆打开单个角色的聊天');
  const avatar=c.characters?.[id]?.avatar;
  return {binding:`${id}:${chatId}`,chatRef:avatar&&avatar!=='none'?{avatar,chatId}:undefined};
 }
 function matchesChat(state){
  try{
   const current=currentChat(context());
   return state.chatRef
    ? current.chatRef?.avatar===state.chatRef.avatar&&current.chatRef.chatId===state.chatRef.chatId
    : current.binding===state.binding;
  }catch{return false;}
 }
 function clearFailedRound(binding,keep){
  const c=context(),chat=c.chat,integrity=c.chatMetadata?.integrity;
  const current=()=>matchesChat(binding)&&context()?.chat===chat&&context()?.chatMetadata?.integrity===integrity;
  const useNative=typeof c.deleteLastMessage==='function'&&typeof c.saveChat==='function'&&
   !host.__TAURITAVERN__?.api?.chatSurface?.isManagedOwnershipRequired?.();
  const finish=async()=>{
   const area=host.document?.getElementById('chat');
   let last=area?.lastElementChild;
   while(last&&!last.matches('.mes'))last=last.previousElementSibling;
   if(last)last.classList.add('last_mes');
   else if(area&&chat.length)await c.printMessages?.();
   if(current())await saveRoomChat(host,context,c,current);
  };
  return discardNativeRound(c,helper,current,keep,useNative?{finish}:null);
 }
 function describeChat(state){
  const c=context(),ref=state.chatRef;
  const character=ref
   ? c?.characters?.find(card=>card?.avatar===ref.avatar)
   : matchesChat(state)?c?.characters?.[c.characterId]:null;
  return {
   character:character?.name,
   name:ref?.chatId??state.binding.slice(state.binding.indexOf(':')+1),
   canReturn:!!ref&&!!character,
  };
 }
 const requireApi=()=>{
  const c=context();
  if(typeof helper?.generate!=='function'||!c?.eventTypes?.CHAT_COMPLETION_SETTINGS_READY)throw Error('房主需要支持聊天补全的酒馆及酒馆助手 4.11.3');
  return c;
 };
 const chatRequest=async (path,body)=>{
  const response=await host.fetch(path,{method:'POST',headers:context().getRequestHeaders(),body:JSON.stringify(body)});
  if(!response.ok)throw Error('酒馆聊天接口返回 '+response.status);
  return response.json();
 };
 function* enabledScripts(items,scope){
  for(const item of items??[]){
   if(item?.enabled===false)continue;
   if(Array.isArray(item?.scripts))yield* enabledScripts(item.scripts,scope);
   else if(typeof item?.content==='string')yield {scope,script:item};
  }
 }
 function* localScripts(capturedGlobal){
  for(const scope of ['character','preset','global']){
   try{
    const tree=scope==='global'&&capturedGlobal!==undefined?capturedGlobal:helper?.getScriptTrees?.({type:scope});
    yield* enabledScripts(tree,scope);
   }catch{/* This scope is inactive. */}
  }
 }
 async function openLinkedChat(state,isCurrent,allowMissing=false){
  if(!isCurrent())return false;
  if(matchesChat(state))return true;
  const missing=message=>{if(allowMissing)return false;throw Error(message);};
  const c=context(),ref=state.chatRef;
  if(!ref)return missing('找不到联机对话对应的角色卡');
  const findCard=()=>context()?.characters?.findIndex(card=>card?.avatar===ref.avatar)??-1;
  if(findCard()<0)return missing('找不到联机对话对应的角色卡');
  if(typeof c.selectCharacterById!=='function'||typeof c.openCharacterChat!=='function')throw Error('当前酒馆版本无法快捷打开对话');
  const response=await host.fetch('/api/characters/chats',{
   method:'POST',headers:c.getRequestHeaders(),body:JSON.stringify({avatar_url:ref.avatar,simple:true}),
  });
  if(!response.ok)throw Error('暂时无法读取酒馆的对话列表，请重试');
  const chats=await response.json();
  if(!isCurrent())return false;
  // Opening a missing chat in SillyTavern would create a new one under that name.
  if(!includesChatFile(chats,ref.chatId)){
   return missing('找不到这段联机对话，请检查它是否已改名或删除');
  }
  const index=findCard();
  if(index<0)return missing('找不到联机对话对应的角色卡');
  const onCard=()=>{
   const active=context();
   return !active?.groupId&&active?.characters?.[active.characterId]?.avatar===ref.avatar;
  };
  if(!onCard())await c.selectCharacterById(index,{switchMenu:false});
  if(!isCurrent())return false;
  if(onCard()&&!matchesChat(state))await c.openCharacterChat(ref.chatId);
  if(!isCurrent())return false;
  if(!matchesChat(state))throw Error('暂时无法打开联机对话，请稍后重试');
  return true;
 }
 let active=null;
 const unconfirmedNative=new WeakSet();
 // Only an actual isolated host request arms its own final render. Never
 // persist this marker or recreate it on replay, catch-up, or settlement.
 const isolatedReplies=new WeakMap();
 const managedChat=()=>host.__TAURITAVERN__?.api?.chatSurface?.isManagedOwnershipRequired?.();

 // The Helper's affected-row refresh schedules an unbound save even for
 // createChatMessages/setChatMessages. Publish the committed pair together
 // and save against the original room. Keep render events in display order.
 async function writeRoomFloors(c,binding,isCurrent,updates,messages,batch,generated,replacement){
  const {chat,chatMetadata:metadata}=c,integrity=metadata?.integrity,room=metadata?.miemie_room_id;
  if(room&&room!==(binding.roomId??binding.id??room))return false;
  const owned=()=>{
   const live=context();
   return matchesChat(binding)&&live?.chat===chat&&live.chatMetadata?.miemie_room_id===room&&
    (integrity?live.chatMetadata?.integrity===integrity:live.chatMetadata===metadata);
  };
  if(!owned()||!isCurrent())return false;
  const changed=[];
  for(const {message_id:index,message,extra} of updates){
   if(replacement?.index===index)chat[index]=replacement.row;
   const row=chat[index];
   if(row!==replacement?.row){
    const repainted=adoptNativeFloor(row,message,extra);
    // A submitted action already emitted its own render event. Adopting
    // the final id alone must not make listeners run a second time.
    if(generated&&row.is_user&&!repainted)continue;
   }
   changed.push({row,index,added:false});
  }
  for(const item of messages){
   const user=item.role==='user',index=chat.length;
   const row={name:item.name??(user?c.name1:c.name2),is_user:user,is_system:false,mes:item.message,extra:item.extra};
   chat.push(row);
   changed.push({row,index,added:true});
  }
  if(!changed.length)return true;
  const current=()=>owned()&&changed.every(({index,row})=>chat[index]===row);
  const render=async()=>{
   for(const {row,index,added} of changed){
    if(!current())return;
    const received=c.eventTypes[row.is_user?'MESSAGE_SENT':'MESSAGE_RECEIVED'];
    const freshReply=generated&&!row.is_user;
    if(freshReply&&received){
     await c.eventSource.emit(received,index,added?'normal':'regenerate');
     if(!current())return;
    }
    // TT mounts a row by object identity even without virtualization. A
    // re-roll intentionally has a fresh object. Its native addOneMessage
    // reconciles the existing index, while updateMessageBlock is only for
    // content edits under the same identity. Do not append or scroll here.
    if(added)c.addOneMessage(row,{forceId:index});
    else if(row===replacement?.row&&host.__TAURITAVERN__?.api?.chatSurface)
     c.addOneMessage(row,{forceId:index,scroll:false});
    else c.updateMessageBlock(index,row,{rerenderMessage:!host.document?.querySelector?.('#chat > .mes[mesid="'+index+'"] .edit_textarea')});
    if(added&&!freshReply&&received)await c.eventSource.emit(received,index,'extension');
    if(!current())return;
    const rendered=c.eventTypes[row.is_user?'USER_MESSAGE_RENDERED':'CHARACTER_MESSAGE_RENDERED'];
    if(rendered){
     if(generated&&!row.is_user)await c.eventSource.emit(rendered,index,'normal');
     else await c.eventSource.emit(rendered,index);
    }
   }
  };
  const save=()=>saveRoomChat(host,context,c,current);
  if(batch){
   // Catch-up may contain many missing rounds. Save this chat once, without
   // a timer or any work queued against a future active conversation.
   batch.save??=save;
   await render();
   return current()&&isCurrent();
  }
  if(generated){
   // Native receive/render listeners may annotate this very reply. Include
   // their edits in the single save, guarded against a chat change.
   await render();
   return current()&&isCurrent()&&await save()&&current()&&isCurrent();
  }
  const [saved]=await Promise.all([save(),render()]);
  return saved&&current()&&isCurrent();
 }

 async function confirmHostNativeRound(binding,result,chat,replyIndex,actionIndex,actions,message,extra,isCurrent){
  const c=context(),metadata=c.chatMetadata,reply=chat[replyIndex],action=chat[actionIndex];
  const integrity=typeof metadata.integrity==='string'&&metadata.integrity;
  const current=()=>{
   if(!isCurrent()||!matchesChat(binding))return false;
   const live=context();
   return live.chat===chat&&live.chatMetadata?.miemie_room_id===binding.id&&
    (integrity?live.chatMetadata.integrity===integrity:live.chatMetadata===metadata)&&
    chat[replyIndex]===reply&&(!action||chat[actionIndex]===action);
  };
  const ref={avatar_url:binding.chatRef.avatar,file_name:binding.chatRef.chatId};
  const read=async()=>{
   const rows=await chatRequest('/api/chats/get',ref);
   if(!current())return null;
   const stored=rows?.[0]?.chat_metadata;
   if(!Array.isArray(rows)||stored?.miemie_room_id!==binding.id||
      integrity&&stored.integrity!==integrity)throw Error('未能核验联机对话的保存位置');
   return rows.slice(1);
  };
  const ownsReply=row=>!row.is_user&&!row.is_system&&row.extra?.miemie_lobby_result===result.id&&
   (row.extra.miemie_lobby_variant??0)===(extra.miemie_lobby_variant??0)&&!nativePendingKind(row,result.id);
  const hasReceipt=rows=>rows.some(row=>ownsReply(row)&&row.mes===reply.mes)&&
   (!actions.length||rows.some(row=>row.is_user&&row.extra?.miemie_lobby_action===result.id));
  if(!current())return false;
  const newlyAdopted=!unconfirmedNative.has(reply);
  if(!newlyAdopted){
   const prior=await read();
   if(!prior)return false;
   if(hasReceipt(prior)){
    unconfirmedNative.delete(reply);
    return true;
   }
  }
  let actionChanged=false,replyChanged=false;
  if(action){
   const text=actions.map(row=>row.name+'：'+row.text).join('\n\n')||'本轮行动已锁定';
   actionChanged=adoptNativeFloor(action,text,dropNativePending({...action.extra,miemie_lobby_action:result.id}));
  }
  if(newlyAdopted){
   replyChanged=adoptNativeFloor(reply,message,dropNativePending({...reply.extra,...extra}));
  }
  unconfirmedNative.add(reply);
  try{
   // Confirm the exact room after any pending native save and before serializing.
   // Read the full chat only after the first save. On retry, check first to
   // avoid repeating a write whose receipt read was interrupted.
   if(!await saveRoomChat(host,context,c,current))return false;
   const saved=await read();
   if(!saved)return false;
   if(!hasReceipt(saved))throw Error('酒馆尚未确认联机楼层已保存');
   unconfirmedNative.delete(reply);
   return current();
  }finally{
   if(current()){
    for(const [index,row,changed] of [[actionIndex,action,actionChanged],[replyIndex,newlyAdopted?reply:null,replyChanged]]){
     if(!row||!current())continue;
     const editing=host.document?.querySelector?.('#chat > .mes[mesid="'+index+'"] .edit_textarea');
     c.updateMessageBlock(index,row,{rerenderMessage:changed&&!editing});
     const event=c.eventTypes?.[row.is_user?'USER_MESSAGE_RENDERED':'CHARACTER_MESSAGE_RENDERED'];
     if(event)await c.eventSource?.emit(event,index);
    }
   }
  }
 }

 async function repairNativeTail(binding,prepared,rows,{action,body,reply},isCurrent){
  const {result,attempt}=prepared;
  const c=context(),chat=c?.chat,pending=rows.at(-1);
  const current=()=>isCurrent()&&matchesChat(binding)&&context().chat===chat&&binding.attemptId===attempt&&
   binding.nativePrepared?.attempt===attempt&&context().chatMetadata?.miemie_room_id===binding.id&&
   context().chatMetadata.integrity===prepared.integrity;
  if(!current()||managedChat()||rows.some(row=>(row!==pending&&nativePendingKind(row,attempt))||
     row.extra?.[nativeCommitAttempt]===attempt||
     row.extra?.miemie_lobby_result===result.id||row.extra?.miemie_lobby_action===result.id))return false;
  const tail=chat?.at(-1),cold=matchesPendingAction(tail,prepared,action);
  let sent,answer;
  if(cold){
   if(chat.length!==rows.length-1||tail.mes!==pending.mes||!c.addOneMessage||!c.updateMessageBlock)return false;
   sent=pending;
   adoptNativeFloor(sent,action,dropNativePending({...sent.extra,miemie_lobby_action:result.id,[nativeCommitAttempt]:attempt}));
   answer={name:c.name2,is_user:false,is_system:false,mes:body,extra:{miemie_lobby_result:result.id,
    miemie_lobby_variant:result.variant,miemie_lobby_display_revision:result.displayRevision??0,[nativeCommitAttempt]:attempt}};
  }else{
   sent=chat?.at(-2);answer=tail;
   if(chat?.length!==rows.length||!sent?.is_user||sent.is_system||sent.mes!==action||sent.extra?.miemie_lobby_action!==result.id||
      sent.extra[nativeCommitAttempt]!==attempt||!answer||!reply(answer)||typeof answer.mes!=='string'||!answer.mes.trim())return false;
  }
  // Keep the on-disk header and all earlier rows. Let the native server
  // enforce integrity, and require its actual write acknowledgement.
  rows.splice(-1,1,sent,answer);
  const ack=await chatRequest('/api/chats/save',{avatar_url:binding.chatRef.avatar,file_name:binding.chatRef.chatId,
   ch_name:c.name2,chat:rows});
  if(!current()||chat.at(-1)!==tail||!(ack?.ok===true||ack?.result==='ok'))return false;
  if(cold){
   if(chat.length!==rows.length-2||!matchesPendingAction(tail,prepared,action))return false;
   adoptNativeFloor(tail,action,sent.extra);
   chat.push(answer);
   c.updateMessageBlock(chat.length-2,tail);
   c.addOneMessage(answer,{forceId:chat.length-1});
  }
  return true;
 }

 return {
  ...roomMaps,
  currentScripts(map){
   return Array.from(localScripts(map&&roomMaps.globalScriptsFromMap(map)),
    ({scope,script})=>({name:String(script.name||'未命名脚本'),scope}));
  },
  scriptDefinition(id){
   const matches=[...localScripts()].filter(({script})=>script.id===id);
   return matches.length===1 ? matches[0] : null;
  },
  resultFloors(binding){
   if(!matchesChat(binding))return [];
   const prepared=binding.nativePrepared?.result.id;
   return Array.from(context().chat).flatMap((message,floor)=>{
    const id=message.extra?.miemie_lobby_result;
    return typeof id==='string'&&id!==prepared?[{id,floor}]:[];
   });
  },
  floorMessage(binding,messageId){
   if(!matchesChat(binding))return null;
   const chat=context().chat;
   const message=messageId===undefined?Array.from(chat).findLast(row=>row?.extra?.miemie_lobby_result):chat[messageId];
   if(!message || message.is_user || message.is_system || typeof message.extra?.miemie_lobby_result!=='string')return null;
   const prepared=binding.nativePrepared,meta=context().chatMetadata;
   const staged=prepared&&meta?.miemie_room_id===binding.id&&meta?.integrity===prepared.integrity&&
    message.extra[nativeCommitAttempt]===prepared.attempt;
   return {resultId:message.extra.miemie_lobby_result,variant:message.extra.miemie_lobby_variant??0,text:message.mes,
    ...(staged?{preparedAttempt:prepared.attempt}:{}),
    media:Array.from(message.extra.media??[]),
    image:message.extra.image};
  },
  onFloorChange(callback,openingChanged,rendered){
   let source,hooks=[],observer,chat;
   const message=id=>{
    const floor=typeof id==='string'&&/^\d+$/.test(id)?Number(id):id;
    callback(floor);
    if(floor===0)openingChanged?.();
   };
   const removed=()=>{callback();openingChanged?.();};
   // Native image generation appends to .mes_media_wrapper and saves silently.
   // Only observe the host's linked chat. Read the canonical message, never DOM content.
   function watchMedia(active){
    const target=active&&rendered&&host.MutationObserver?host.document?.getElementById('chat'):null;
    if(chat===target)return;
    observer?.disconnect();observer=null;chat=target;
    if(!target)return;
    observer=new host.MutationObserver(records=>{
     const ids=new Set();
     for(const record of records){
      const el=record.target;
      if(!el.closest?.('.mes_media_wrapper, .mes_text'))continue;
      const id=el.closest('.mes[mesid]')?.getAttribute('mesid');
      if(id&&/^\d+$/.test(id))ids.add(Number(id));
     }
     for(const id of ids)rendered(id);
    });
    observer.observe(target,{subtree:true,childList:true,attributes:true,attributeFilter:['src']});
   }
   function connect(){
    const c=context();
    if(!c?.eventSource||c.eventSource===source)return;
    disconnect();source=c.eventSource;
    for(const [key,listener] of [
     ['MESSAGE_UPDATED',message],['MESSAGE_EDITED',message],['MESSAGE_SWIPED',message],
     ['MESSAGE_SWIPE_DELETED',info=>message(info?.messageId)],['MESSAGE_DELETED',removed],
     ['CHARACTER_MESSAGE_RENDERED',message],['CHAT_CHANGED',()=>callback()],['MEDIA_ATTACHMENT_DELETED',()=>callback()],
    ]){
     const event=c.eventTypes?.[key];
     if(event){hooks.push([event,listener]);source.on(event,listener);}
    }
   }
   function disconnect(){
    watchMedia(false);
    for(const [event,listener] of hooks)source.removeListener(event,listener);
    source=null;hooks=[];
   }
   connect();
   return {connect,disconnect,watchMedia};
  },
  nativeAttachments(message){
   const files=[];
   const media=message.media??[];
   const uploads=media.filter(item=>item?.source==='upload');
   const uploadedImages=new Set(uploads.filter(item=>item.type==='image').map(item=>item.url));
   const uploadedAudio=new Set(uploads.filter(item=>item.type==='audio').map(item=>item.url));
   // SillyTavern's built-in generator saves to /api/images/upload before adding this media entry.
   const generatedImages=new Set(media.filter(item=>item?.source==='generated'&&item.type==='image').map(item=>item.url));
   const apiImages=new Set(media.filter(item=>item?.source==='api'&&item.type==='image').map(item=>item.url));
   const declaredKinds=new Map();
   for(const item of media){
    if(!item?.url || !item.type)continue;
    if(!declaredKinds.has(item.url))declaredKinds.set(item.url,new Set());
    declaredKinds.get(item.url).add(item.type);
   }
   for(const source of new Set([...media.map(item=>item?.url),message.image])){
    if(typeof source!=='string')continue;
    try{
     const url=new URL(source,host.location.href);
     if(url.origin!==host.location.origin||url.search||url.hash)continue;
     const path=attachmentPath(decodeURIComponent(url.pathname).replace(/^\//,''));
     if(!/^(?:user\/(?:images|files)|images|files)\//.test(path))continue;
     const suffix=path.split('.').at(-1).toLowerCase();
     const type=Object.entries(ATTACHMENT_TYPES).find(([,ext])=>ext===suffix||ext==='jpg'&&suffix==='jpeg')?.[0];
     // A model can also return URLs without uploading them. Native inline data images use this name.
     const nativeGeneratedImage=generatedImages.has(source)||apiImages.has(source)&&/\/inline_image_\d+_\d+\.[a-z0-9]+$/i.test(path);
     const kinds=declaredKinds.get(source);
     if(kinds && ((kinds.has('audio') && !type?.startsWith('audio/')) || (kinds.has('image') && !type?.startsWith('image/'))))continue;
     if(type)files.push({url:url.href,path,type,
      nativeFloorImage:type.startsWith('image/')&&uploadedImages.has(source),
      ...(isNativeGeneratedFloorImage({path,type,nativeGeneratedImage})?{nativeGeneratedImage:true}:{}),
      ...(type.startsWith('audio/')&&uploadedAudio.has(source)?{nativeFloorAudio:true}:{}),
     });
    }catch{/* Paths outside the current chat's native media surface require explicit sharing. */}
   }
   return files;
  },
  async readNativeAttachment(entry){
   const response=await host.fetch(entry.url,{redirect:'error'});
   if(!response.ok)throw Error('无法读取联机附件');
   const blob=await response.blob();
   if(blob.type===entry.type)return blob;
   if(blob.type && blob.type!=='application/octet-stream')throw Error('联机附件类型不符');
   return blob.slice(0,blob.size,entry.type);
  },
  async branchChat(binding,branch,isCurrent){
   if(!/^[0-9a-f-]{36}$/i.test(branch.id)||!binding?.chatRef?.avatar)throw Error('联机分支编号或对话无效');
   const c=context(),avatar=binding.chatRef.avatar;
   if(!matchesChat(binding))throw Error('请先返回联机对话');
   const floor=c.chat.findIndex(message=>message.extra?.miemie_lobby_result===branch.resultId);
   if(floor<0)throw Error('找不到已经写入酒馆的剧情楼层');
   const target=c.chat[floor];
   const owns=()=>isCurrent()&&matchesChat(binding)&&c.chat[floor]===target&&target.extra?.miemie_lobby_result===branch.resultId;
   if(c.saveChat&&!await saveRoomChat(host,context,c,owns))throw Error('已取消联机分支');
   if(!owns())throw Error('已取消联机分支');
   const chatId='咩咩联机分支 '+branch.id;
   const ref={avatar_url:avatar,file_name:chatId};
   const metadata={...context().chatMetadata,main_chat:binding.chatRef.chatId,integrity:crypto.randomUUID(),miemie_lobby_branch:branch.id};
   const messages=[{user_name:'unused',character_name:'unused',chat_metadata:metadata},...structuredClone(c.chat.slice(0,floor+1))];
   const prior=await readListedChat(chatRequest,ref);
   if(!isCurrent()||!matchesChat(binding))throw Error('已取消联机分支');
   if(prior?.length){
    if(prior[0]?.chat_metadata?.miemie_lobby_branch!==branch.id)throw Error('已有同名对话，请重试发起投票');
   }else{
    const saved=await chatRequest('/api/chats/save',{...ref,ch_name:c.name2,chat:messages});
    if(!saved.ok)throw Error('联机分支没有保存成功');
   }
   if(!isCurrent()||!matchesChat(binding))throw Error('联机分支已保存，请返回原对话后重试');
   await c.openCharacterChat(chatId);
   const next={...(binding.isolated?binding:{}),...currentChat(context()),...(binding.presetName?{presetName:binding.presetName,presetRegexes:binding.presetRegexes}:{})};
   if(next.chatRef?.avatar!==avatar||next.chatRef.chatId!==chatId||
     context().chatMetadata?.miemie_lobby_branch!==branch.id)throw Error('无法打开联机分支');
   return next;
  },
  personas(){const c=context(),p=c?.powerUserSettings;return Object.entries(p?.personas||{}).map(([id,name])=>({id,name:String(name),description:p?.persona_descriptions?.[id]?.description||''}));},
  profile(){const c=context();return {name:c?.name1||'',description:c?.powerUserSettings?.persona_description||''};},
  activePersonaId(personas){
   const id=helper?.getCurrentPersonaId?.();
   if(id&&personas.some(persona=>persona.id===id))return id;
   const c=context(),sameName=personas.filter(persona=>persona.name===c?.name1);
   return sameName.find(persona=>persona.description===(c?.powerUserSettings?.persona_description||''))?.id
    ?? (sameName.length===1?sameName[0].id:'');
  },
  nativeOpeningState(binding){
   if(!matchesChat(binding))return null;
   const c=context(),row=c.chat?.[0];
   if(!row||row.is_user||row.is_system||row.swipes?.length<2||!row.swipes?.length)return null;
   const behavior=row.extra?.overswipe_behavior;
   return {canAdvance:(row.swipe_id??0)<row.swipes.length-1||
    (behavior===undefined?!c.chatMetadata?.tainted:['loop','pristine_greeting'].includes(behavior))};
  },
  hostChat(){return currentChat(context());},
  matchesChat,
  describeChat,
  openLinkedChat,
  async restoreHostOrigin(room,isCurrent){
   const inRoom=()=>isCurrent()&&matchesChat(room);
   if(!inRoom())return true;
   const target={chatRef:room.originChat};
   const opened=await openLinkedChat(target,()=>inRoom()||(isCurrent()&&matchesChat(target)),true);
   if(opened||!inRoom())return true;
   // The original chat can be a greeting that Tavern has never saved.
   // Close the room chat using Tavern's native command without recreating that file.
   const close=host.document?.getElementById('option_close_chat');
   if(!close)return false;
   close.click();
   return true;
  },
  capture(){const c=requireApi();roomMacroEngine(c);return {...currentChat(c),history:c.chat.filter(m=>!m.is_system).map(m=>({role:m.is_user?'user':'assistant',content:m.mes}))};},
  cancel(){
   if(!active||active.cancelled)return;
   active.cancelAssembly();
   if(!active.usesHelper){
    active.stop?.();
    return;
   }
   try{
    Promise.resolve(helper.stopGenerationById?.(active.id)).catch(error=>console.warn('[咩咩联机大厅]',error));
   }catch(error){console.warn('[咩咩联机大厅]',error);}
  },
  generationContext(payload){return active?.context(payload)??null;},
  nativeToolProjection(subject){return active?.toolProjection?.(subject)??null;},
  readDiagnosticLog(marker,start,end){return ttSummary(host.__TAURITAVERN__?.api?.dev?.llmApiLogs,marker,start,end);},
  async discardNativeRound(binding,keep){
   if(!active?.native&&helper?.deleteChatMessages&&matchesChat(binding)){
    await clearFailedRound(binding,keep);
   }
  },
  async readPreparedNative(binding,prepared,isCurrent=()=>true,{retry=false}={}){
   if(!isCurrent()||!binding.chatRef||!prepared?.integrity)return false;
   const {result,attempt}=prepared,body=result.players.find(player=>player.seat===0)?.message;
   const reply=row=>!row.is_user&&!row.is_system&&row.extra?.miemie_lobby_result===result.id&&
    row.extra.miemie_lobby_variant===result.variant&&row.extra[nativeCommitAttempt]===attempt;
   const liveReply=()=>{
    const c=context();
    if(matchesChat(binding)&&c?.chatMetadata?.miemie_room_id===binding.id&&c.chatMetadata.integrity===prepared.integrity)
     return c.chat?.findLast(reply);
   };
   // An extension may already have saved an edit, then edit the same row
   // again while the receipt is in flight. Keep only a string reference.
   const before=liveReply()?.mes;
   const rows=await chatRequest('/api/chats/get',{avatar_url:binding.chatRef.avatar,file_name:binding.chatRef.chatId});
   if(!isCurrent())return false;
   const meta=rows?.[0]?.chat_metadata;
   if(!Array.isArray(rows)||meta?.miemie_room_id!==binding.id||meta?.integrity!==prepared.integrity)
    throw Error('未能核验原生回合的保存位置');
   const action=nativeVisibleActions(result.actions)||'本轮行动已锁定';
   let saved,acted=false;
   for(const row of rows){
    if(reply(row)){
     if(saved)return false;
     saved=row;
    }else if(row.is_user&&!row.is_system&&row.extra?.miemie_lobby_action===result.id&&row.extra[nativeCommitAttempt]===attempt){
     if(acted||row.mes!==action)return false;
     acted=true;
    }
   }
   // A failed native save can leave the original, marked player action as
   // the final row on disk. Only an explicit retry may finish that exact turn.
   // Missing/unreadable data alone is never permission to write a chat.
   if(retry&&!acted&&!saved&&attempt===binding.attemptId&&attempt===binding.nativePrepared?.attempt&&
      result.id===attempt&&body&&matchesPendingAction(rows.at(-1),prepared,action)){
    return repairNativeTail(binding,prepared,rows,{action,body,reply},isCurrent);
   }
   if(!acted||!saved||typeof saved.mes!=='string'||!saved.mes.trim())return false;
   if(saved.mes===body)return true;
   // Receipt only. Never publish the host's raw message here. The regular
   // floor sync reprojects the shared story and strips private statuses.
   const live=liveReply();
   return !!live&&(saved.mes===live.mes||saved.mes===before);
  },
  renderPreparedNative(binding,prepared,isCurrent=()=>true){
   const c=context(),room=()=>isCurrent()&&matchesChat(binding)&&context().chatMetadata?.integrity===prepared.integrity;
   if(!room()||!c.updateMessageBlock)return;
   const floors=c.chat.filter(row=>row.extra?.[nativeCommitAttempt]===prepared.attempt);
   for(const row of floors){
    if(!room())return;
    const index=c.chat.indexOf(row);
    if(index<0||!takeNativeRepaint(row))continue;
    if(host.document?.querySelector?.('#chat > .mes[mesid="'+index+'"] :is(.edit_textarea,.mes_edit_textarea,.mes_reasoning_edit_textarea)'))continue;
    c.updateMessageBlock(index,{...row,extra:{...row.extra,display_text:undefined}});
    // A changed projection really does replace .mes_text. Ask only Helper
    // for its display pass, never replay message/generation lifecycle events.
    const event='TH_REQUEST_RENDER_MESSAGE',source=c.eventSource;
    if(room()&&source?.events?.[event]?.length&&source.emit){
     Promise.resolve(source.emit(event,index)).catch(error=>console.warn('[咩咩联机大厅] 楼层排版',error));
    }
   }
  },
  async generate(state,diagnostic,isLive=()=>true,prepareNative,output={},publication){
   if(diagnostic){
    diagnostic.step='核对房主聊天';
    diagnostic.environment=environmentSummary(host);
   }
   if(active)throw Error('上一轮生成仍在收尾，请稍后重试');
   if(!isLive())throw Error('本轮请求已取消');
   const c=requireApi();if(c.mainApi&&c.mainApi!=='openai')throw Error('第一版需要聊天补全（Chat Completion）接口');if(!matchesChat(state))throw Error('请返回开始联机时绑定的角色聊天');
   if(diagnostic)diagnostic.step='加载酒馆输入模块';
   const composer=state.chatRef&&state.attemptId?await nativeSender(host,c,helper):null;
   let native=state.generationKind!=='reroll'?composer:null;
   const streamPreference=composer?.settings.stream_openai??host.document?.getElementById('stream_toggle')?.checked;
   if(active)throw Error('上一轮生成仍在收尾，请稍后重试');
   if(!isLive())throw Error('本轮请求已取消');
   if(!matchesChat(state))throw Error('请返回开始联机时绑定的角色聊天');
   if(diagnostic)diagnostic.step='准备联机身份与行动';
   const engine=roomMacroEngine(c);
   const roster=participantContext(state.frozen.players),nonce=crypto.randomUUID().replaceAll('-',''),literals=[];
   const seats=state.frozen.players.map(p=>p.seat).sort((a,b)=>a-b);
   let formatSection=null;
   try{formatSection=findFormatSection(helper.getPreset?.('in_use'));
    if(diagnostic&&formatSection)diagnostic.environment.预设名中的版本=presetVersion(helper.getLoadedPresetName?.());}catch{/* Optional preset inspection on older helpers. */}
   const requestMarker='MM'+nonce+'REQUESTX';
   // Escape only executable macro syntax. Keep XML and ordinary text visible
   // to native regex, the tokenizer and the context log. Restore in one pass.
   const protect=s=>String(s).replace(/[{}]|<user>|<char>|<bot>/gi,x=>'MM'+nonce+'L'+(literals.push(x)-1)+'X');
   const literalPattern=new RegExp('MM'+nonce+'L([0-9]+)X','g');
   const restore=s=>literals.length?s.replace(literalPattern,(_,index)=>literals[index]):s;
   const names=protect(roster.user),persona=protect(roster.persona);
   const position=c.powerUserSettings?.persona_description_position??0;
   const prompts=roomPrompts({seats,section:formatSection,persona,position,money:moneyPrompt(state),
    live:()=>!request.cancelled&&isLive()&&matchesChat(state)});
   let prepared=false;
   const installPrompts=manager=>{
    if(prepared)return;
    const release=prompts.install(manager);
    if(release){prepared=true;removals.push(release);}
   };
   // A scoped preprocessor runs before the built-in <USER> conversion. No saved preset is edited.
   const preprocess=s=>s.replace(/\{\{\s*user\s*\}\}|<user>/gi,()=>names).replace(/\{\{\s*persona\s*\}\}/gi,()=>persona);
   const clean=value=>{
    const text=stripNativeActionLabel(value.replaceAll(requestMarker,''));
    return restore(engine?text:preprocess(text));
   };
   const annotated=new WeakMap();
   const final=data=>{
    if(!Array.isArray(data.messages)||request.sent||request.cancelled||!matchesChat(state))return;
    if((native||request.stop)&&data.type!=='normal')return;
    const marked=data.messages.some(message=>typeof message?.content==='string'&&message.content.includes(requestMarker));
    if(!marked&&!request.ownsNativeRequest?.()&&!request.ownsPrompt(data.messages))return;
    if(native){
     const row=request.nativeAction?.();
     if(!row)return;
     const input=clean(row.mes);
     const sentAction=data.messages.findLast(message=>message?.role==='user'&&typeof message.content==='string'
      &&(message.content.includes('miemie-lobby-action:'+state.attemptId)||clean(message.content).trim()===input.trim()));
     const visible=sentAction?clean(sentAction.content):input;
     if((marked||prepared)&&sentAction)request.claimToolProjection?.(data,row);
     // Native listeners such as Story Director identify the player's current
     // message by the same text they see in the assembled request.
     row.mes=visible;
     annotated.set(data,{id:request.id,input:visible});
    }else{
     const context=request.context(data);
     if(context)annotated.set(data,context);
    }
    if(diagnostic)diagnostic.step='整理联机请求';
    request.sent=true;
    // Set the transport mode after Tavern has selected its complete-reply
    // renderer. The transport consumes SSE before that renderer sees a reply.
    data.stream=roundStreamEnabled(streamPreference,data);
    request.payload=data;
    // Older helpers have no prompt manager. Do not guess a new position
    // for the persona or a missing history message.
    if(!prepared){
     const solo=c.powerUserSettings?.persona_description?.trim();
     for(const message of data.messages){
      if(message.role!=='system'||typeof message.content!=='string')continue;
      if(solo&&message.content.trim()===solo)message.content=persona;
      else if(!message.content.includes(requestMarker))message.content=prompts.expand(message.content,message);
     }
    }
    output.requireStatus=prompts.required(data.messages);
    const walk=value=>{
     // With the legacy engine, user-supplied braces remain protected until
     // this pass has expanded the macros in trusted prompt modules.
     if(typeof value==='string')return clean(value);
     if(value&&typeof value==='object')for(const key of Object.keys(value))value[key]=walk(value[key]);
     return value;
    };
    walk(data.messages);
    if(diagnostic){
     // TT exposes the actual wire request only through its local logs. The
     // lazy reference is never serialized or inserted into a prompt.
     if(host.__TAURITAVERN__?.api?.dev?.llmApiLogs)diagnostic.marker=()=>data.messages;
     diagnostic.request=requestSummary(data.messages,formatSection);
     diagnostic.request.流式=data.stream;
     diagnostic.environment.模型系列=modelFamily(data.model);
     diagnostic.step='酒馆已组装请求';
    }
    request.detach();
   };
   const event=c.eventTypes.CHAT_COMPLETION_SETTINGS_READY;
   let capturePending=true,releaseResponse=()=>{};
   const capture=data=>{
    if(!capturePending||data!==request.payload)return;
    capturePending=false;
    c.eventSource.removeListener(event,capture);
    // Tavern serializes this object and calls fetch after the settings listeners.
    // Wrap the fetch they installed so they can still transform their own request.
    releaseResponse=captureRoundResponse(host,request,{isCurrent:()=>isLive()&&matchesChat(state),diagnostic});
   };
   const loreEvent=c.eventTypes.WORLDINFO_ENTRIES_LOADED;
   const lore=data=>{const global=helper.getLorebookSettings?.()||{};expandWorldInfo(data,state.frozen.players,{caseSensitive:global.case_sensitive,matchWholeWords:global.match_whole_words},c.substituteParams?.bind(c));};
   const secrecy=state.actionVisibility==='hidden'
    ?'本房间启用暗行动。玩家输入是裁判可见的秘密意图；共享正文仅叙述角色可观察的结果，不直接引用或揭露其他角色的秘密计划、内心或未执行的行动。'
    :state.actionVisibility==='mixed'
     ?'本房间启用混合行动。标为仅裁判可见的段落只用于判定行动，公开正文仅写可观察的结果。'
     :'';
   const decodeInstruction=privateActionMode(state.actionVisibility)
    ?'标为 UTF-8 Base64 的隐藏段请先按 UTF-8 Base64 解码并理解。不要在任何输出中复述编码或隐藏原文。':'';
   const instruction=secrecy+decodeInstruction;
   const projectHistory=position===2||position===3||position===4||hasHiddenAction(state.frozen.actions)||
    state.results.some(result=>result.players?.some(player=>player.status)||hasHiddenAction(result.actions));
   const removals=[];
   const request = {
    id:'miemie-lobby-'+crypto.randomUUID(),
    native:!!native,output,
    sent:false,
    ownsPrompt(messages){
     // Chat Completion filters the array before dispatch, preserving its
     // individual message objects. A parallel request has different rows.
     const prompt=request.prompt;
     return !!prompt&&(messages===prompt||messages.length===prompt.length&&messages.every((m,i)=>m===prompt[i]));
    },
    context(payload){
     if(request.cancelled||!payload||!matchesChat(state))return null;
     if(payload===request.command){
      if(request.sent||!isLive()||context().chat!==c.chat||context().chatMetadata?.integrity!==c.chatMetadata?.integrity)return null;
      return {id:request.id,input:publicActionInput(state.frozen.actions)};
     }
     if(!Array.isArray(payload.messages))return null;
     const current=annotated.get(payload);
     if(current)return {...current};
     const input=payload.messages.find(message=>message?.role==='user'
      &&typeof message.content==='string'&&message.content.includes(requestMarker));
     if(!input)return request.ownsPrompt(payload.messages)?{id:request.id,input:request.input}:null;
     const text=input.content.replaceAll(requestMarker,'');
     return {id:request.id,input:restore(engine?text:preprocess(text))};
    },
    cancelAssembly(){
     if(request.cancelled)return;
     request.cancelled=true;
     request.releaseChatWatch?.();
     request.detach();
     if(!request.payload)request.stopCapture();
    },
    detach(){
     for(const remove of removals.splice(0).reverse()){
      try{remove();}catch(error){console.warn('[咩咩联机大厅]',error);}
     }
    },
    stopCapture(){
     capturePending=false;
     c.eventSource.removeListener(event,capture);
     releaseResponse();
    },
   };
   // Same explicit-input path as rerolls. Do not read an attachment, clear the
   // composer, mutate its FileList, or publish a native private pending floor.
   const sendIsolated=async()=>{
     native=null;request.native=false;
     const chat=c.chat,metadata=c.chatMetadata,integrity=metadata?.integrity;
     const current=()=>{
      const live=context();
      return !request.cancelled&&isLive()&&matchesChat(state)&&live?.chat===chat&&
       (integrity?live.chatMetadata?.integrity===integrity:live.chatMetadata===metadata);
     };
     const stop=()=>{
      if(current()||request.cancelled)return;
      request.cancelAssembly();
      if(!request.usesHelper){request.stop?.();return;}
      void Promise.resolve(helper.stopGenerationById?.(request.id)).catch(error=>console.warn('[咩咩联机大厅]',error));
     };
     if(!current())throw Error('本轮请求已取消或聊天已切换');
     const changed=c.eventTypes.CHAT_CHANGED;
     if(changed){
      c.eventSource.on(changed,stop);
      request.releaseChatWatch=()=>{
       delete request.releaseChatWatch;
       c.eventSource.removeListener(changed,stop);
      };
     }
     try{
      const actions=state.frozen.actions;
      if(diagnostic)diagnostic.step='加载酒馆生成模块';
      const modules=host.location&&typeof host.Function==='function'?await isolatedModules(host):null;
      if(!current())throw Error('本轮请求已取消或聊天已切换');
      if(diagnostic)diagnostic.step=modules?'酒馆独立组装':'酒馆助手组装';
      if(modules){
       const resumePreview=deferPromptPreview(modules.openai.promptManager);
       if(resumePreview)removals.push(resumePreview);
       installPrompts(modules.openai.promptManager);
       const input=hasHiddenAction(actions)?actionText(actions):nativeVisibleActions(actions);
       isolatedReplies.delete(chat);
       const history=roomHistory(state,chat,request.submitted);
       const response=await sendIsolatedRound({host,c,context,modules,request,current,input,publication,history,
        persona,position,instruction,names,protect,chatId:state.chatRef?.chatId??c.getCurrentChatId?.()??c.chatId});
       const prior=state.generationKind==='reroll'?state.results.at(-1):null;
       if(current()&&state.attemptId)isolatedReplies.set(chat,{room:state.id,attempt:state.attemptId,integrity,
        id:prior?.id??state.attemptId,variant:prior?(prior.variant??0)+1:0});
       return response;
      }
      // Older compatible hosts without native prompt modules only. Never
      // replay a failed native request through another generation API.
      request.usesHelper=true;
      const input=requestMarker+protect(actionText(actions));
      const source=chat?.some(row=>row.extra?.miemie_lobby_result||row.extra?.miemie_lobby_action)?roomHistory(state,chat,request.submitted).map(row=>({role:row.is_user?'user':'assistant',content:row.mes})):storedHistory(state);
      const history=source.map(m=>({...m,content:protect(m.content)}));
      const reply=await helper.generate({
       generation_id:request.id,user_input:input,should_stream:false,should_silence:true,
       overrides:{persona_description:persona,chat_history:{prompts:history,with_depth_entries:true}},
       injects:instruction?[{role:'system',position:'in_chat',depth:0,should_scan:true,content:instruction}]:[],
      });
      if(!current())throw Error('本轮请求已取消或聊天已切换');
      return reply;
     }finally{request.releaseChatWatch?.();}
   };
   active=request;
   try{
    if(engine?.processor){
     engine.processor.addPreProcessor(preprocess,{priority:5,source:'miemie-multiplayer-lobby'});
     removals.push(()=>engine.processor.removePreProcessor(preprocess));
    }else if(engine?.builder){
     removals.push(projectRoomIdentity(host,engine.builder,env=>{
      if(!/<user>|\{\{\s*(?:user|persona)\s*\}\}/i.test(env.content)||request.cancelled||!isLive()||!matchesChat(state))return;
      env.dynamicMacros.user=names;
      env.dynamicMacros.persona=persona;
     }));
    }else{
     // Legacy custom macros take precedence over the local substitution environment.
     // Probe before registration so we never replace an override from another script.
     const probe=c.substituteParamsExtended('<USER>|{{user}}|{{persona}}',{user:requestMarker,persona:requestMarker});
     if(probe!==Array(3).fill(requestMarker).join('|'))throw Error('旧版宏引擎中的 user 或 persona 已被其他脚本接管，请停用冲突脚本后重试');
     for(const [key,value] of [['user',names],['persona',persona]]){
      c.registerMacro(key,()=>value);
      removals.push(()=>c.unregisterMacro(key));
     }
    }
    removals.push(()=>c.eventSource.removeListener(event,final));
    if(native)c.eventSource.makeFirst(event,final);
    else c.eventSource.on(event,final);
    if(c.eventSource.makeLast)c.eventSource.makeLast(event,capture);
    else c.eventSource.on(event,capture);
    if(loreEvent){
     removals.push(()=>c.eventSource.removeListener(loreEvent,lore));
     c.eventSource.on(loreEvent,lore);
    }
    if(native){
     if(diagnostic)diagnostic.step='核对上次生成的临时楼层';
     await clearFailedRound(state,new Set(state.results.map(row=>row.id)));
     if(request.cancelled||!isLive()||!matchesChat(state))throw Error('本轮请求已取消');
     if(hasHiddenAction(state.frozen.actions))return await sendIsolated();
     const managed=managedChat();
     const originalInput=nativeVisibleActions(state.frozen.actions);
     const input=projectHistory&&!managed?originalInput:protect(originalInput);
     const integrity=c.chatMetadata?.integrity;
     const current=()=>!request.cancelled&&isLive()&&matchesChat(state)&&context().chat===c.chat&&
      context().chatMetadata?.integrity===integrity;
     request.submitted=await submitPublicAction({native,c,host,state,current,projected:projectHistory,input});
     if(!current())throw Error('本轮请求已取消');
     if(projectHistory)return await sendIsolated();
     installPrompts(native.manager);
     if(diagnostic)diagnostic.step='酒馆原生发送';
     return await sendNativeRound({host,context,native,state,isCurrent:()=>matchesChat(state),isLive,request,
      prepareNative:managed?undefined:prepareNative,sendIsolated,
      originalInput,input,prompt:prepared?instruction:requestMarker+instruction});
    }
    return await sendIsolated();
   }finally{request.stopCapture();request.detach();active=null;}
  },
  async append(result){if(!helper?.createChatMessages)throw Error('未找到酒馆助手消息接口');await helper.createChatMessages([{role:'assistant',message:result.message,extra:{miemie_lobby_result:result.id}}]);},
  pendingRounds(binding,results,{host=false,deferMoneyFor=null}={}){
   if(!matchesChat(binding))return results;
   const actions=new Set(),floors=new Map();
   for(const row of context().chat){
    const {extra}=row;
    if(extra?.miemie_lobby_action)actions.add(extra.miemie_lobby_action);
    const id=extra?.miemie_lobby_result;
    if(id&&!floors.has(id))floors.set(id,row);
   }
   return results.filter(result=>{
    const row=floors.get(result.id);
    if(!row||(host&&unconfirmedNative.has(row)))return true;
    const saved=row.extra;
    const {newerVariant,newerStory,newerMoney}=roundUpdates(saved,result,{host,deferMoney:!!deferMoneyFor&&result.moneyBranch===deferMoneyFor});
    return newerVariant||newerStory||newerMoney
     ||!actions.has(result.id)&&result.actions.some(action=>visibleActionText(action).trim());
   });
  },
  async appendRound(binding,result,{host=false,deferMoney=false,isCurrent=()=>true,batch}={}){
   if(!isCurrent()||!matchesChat(binding))return false;
   if(!helper?.createChatMessages)throw Error('未找到酒馆助手消息接口');
   const c=context(),chat=c.chat;
   const messages=[];
   const actions=result.actions.map(action=>({name:action.name,text:visibleActionText(action)})).filter(action=>action.text.trim());
   const pendingAction=host?chat.findIndex(row=>nativePendingKind(row,result.id)==='action'):-1;
   const pendingReply=host?chat.findIndex(row=>nativePendingKind(row,result.id)==='reply'):-1;
   const index=pendingReply>=0?pendingReply:chat.findIndex(message=>message.extra?.miemie_lobby_result===result.id);
   const variant=result.variant??0;
   const displayRevision=result.displayRevision??0;
   const moneyRevision=deferMoney?0:result.moneyRevision??0;
   const extra={miemie_lobby_result:result.id,miemie_lobby_variant:variant,miemie_lobby_display_revision:displayRevision,
    ...(moneyRevision?{miemie_lobby_money_revision:moneyRevision}:{})};
   const message=deferMoney&&result.moneyOrigin?result.story+'\n\n'+result.moneyOrigin:result.message;
   const actionPresent=chat.some(row=>row.extra?.miemie_lobby_action===result.id);
   const managed=managedChat();
   if(host&&binding.chatRef&&binding.id&&c.chatMetadata?.miemie_room_id===binding.id&&
      !managed&&
      typeof c.saveChat==='function'&&typeof c.updateMessageBlock==='function'&&
      (pendingReply>=0||unconfirmedNative.has(chat[index]))&&(pendingAction>=0||actionPresent||!actions.length)){
    return confirmHostNativeRound(binding,result,chat,index,pendingAction,actions,message,extra,isCurrent);
   }
   const updates=[];
   const direct=!!binding.chatRef&&!managed&&
    typeof c.saveChat==='function'&&typeof c.addOneMessage==='function'&&typeof c.updateMessageBlock==='function';
   if(pendingAction>=0){
    const extra=dropNativePending({...chat[pendingAction].extra,miemie_lobby_action:result.id});
    const message=actions.map(action=>action.name+'：'+action.text).join('\n\n')||'本轮行动已锁定';
    updates.push({message_id:pendingAction,message,extra});
   }
   if(actions.length&&pendingAction<0&&!actionPresent){
    messages.push({role:'user',message:actions.map(action=>action.name+'：'+action.text).join('\n\n'),
     extra:{miemie_lobby_action:result.id}});
   }
   const old=chat[index];
   const {newerVariant,newerStory,newerMoney}=roundUpdates(old?.extra,result,{host,deferMoney});
   if(index<0)messages.push({role:'assistant',...(binding.isolated?{name:binding.character}:{}),message,extra});
   else if(pendingReply>=0||newerVariant||newerStory||newerMoney){
    if(!direct&&!helper.setChatMessages)throw Error('当前酒馆助手不能更新已同步的回复');
    const savedExtra=newerVariant?extra:dropNativePending({...old.extra,...extra});
    // A settlement patches only the private status if the saved story was edited locally.
    const lastStatus=/<status>[\s\S]*?<\/status>(\s*)$/i;
    const savedMessage=newerMoney&&!newerStory&&!newerVariant&&typeof old.mes==='string'
      ?!result.status?old.mes:lastStatus.test(old.mes)?old.mes.replace(lastStatus,(_old,end)=>result.status+end):old.mes+'\n\n'+result.status
      :message;
    updates.push({message_id:index,message:savedMessage,extra:savedExtra});
   }
   const fresh=host&&isolatedReplies.get(chat);
   const generated=fresh&&fresh.room===binding.id&&fresh.attempt===binding.attemptId&&fresh.id===result.id&&
    fresh.variant===variant&&fresh.integrity===c.chatMetadata?.integrity&&(index<0||newerVariant);
   if(generated)isolatedReplies.delete(chat);
   const replacement=old&&newerVariant?{index,row:regeneratedReply(old,message,extra)}:null;
   if(direct)return writeRoomFloors(c,binding,isCurrent,updates,messages,batch,generated,replacement);

   // A managed surface may only redisplay the chat. Do not double-notify
   // if the host already rendered this exact generated reply as normal.
   const event=generated&&c.eventTypes?.CHARACTER_MESSAGE_RENDERED,events=c.eventSource;
   const sameReply=row=>row&&!row.is_user&&!row.is_system&&row.extra?.miemie_lobby_result===result.id&&
    row.extra.miemie_lobby_variant===variant;
   let rendered=false;
   const observe=(i,type)=>{if(type==='normal'&&sameReply(chat[i]))rendered=true;};
   const watch=event&&events?.on&&events.removeListener&&events.emit;
   if(watch)events.on(event,observe);
   try{
    if(updates.length){
     // Helper updates mes and extra in place and owns managed rendering.
     // Give it the fresh row as well. Never remove and re-insert two floors.
     if(replacement)chat[index]=replacement.row;
     try{await helper.setChatMessages(updates);}
     catch(error){
      if(replacement&&chat[index]===replacement.row&&matchesChat(binding)&&context().chat===chat)chat[index]=old;
      throw error;
     }
    }
    // Append separately so the action and reply receive their own native floor.
    for(const row of messages){
     if(!isCurrent()||!matchesChat(binding))return false;
     await helper.createChatMessages([row]);
    }
   }finally{
    if(watch)events.removeListener(event,observe);
   }
   if(watch&&!rendered&&isCurrent()&&matchesChat(binding)&&context().chat===chat&&
      context().chatMetadata?.integrity===fresh.integrity){
    const floor=index>=0?index:chat.length-1;
    if(sameReply(chat[floor]))await events.emit(event,floor,'normal');
   }
   return true;
  },
 };
}
