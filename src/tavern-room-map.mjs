import {guestCards} from './guest-card.mjs';
import {tavernModules} from './tavern-modules.mjs';
import {readFiles} from './resource-files.mjs';
import {PRODUCT_IDENTITY} from '../product.mjs';
import {roomResources} from './room-session.mjs';
import {activeRegexes,createRoomMapStore,resourceHash,fromBase64,toBase64,shareCard,sharePreset} from './room-map.mjs';
import {personalPresetData} from './personal-import.mjs';
import {createPersonalImportReceipt} from './personal-import-receipt.mjs';

// Only the selected visible body belongs in the guest transcript. Native swipe
// alternatives, reasoning and private lobby turn payloads stay on the host.
function ordinaryFloor(row){
  return typeof row?.mes==='string' && !row.is_system && !row.extra?.miemie_lobby_result &&
    !row.extra?.miemie_lobby_action && !row.extra?.miemie_lobby_native_attempt;
}

const filenameEncoder=new TextEncoder();
// Tavern's atomic JSON writes temporarily append a dot and a uint32 suffix.
const fitsJsonFilename=name=>typeof name==='string'&&name.trim()&&!/[<>:"/\\|?*\x00-\x1f\x80-\x9f]/.test(name)
  &&!/[. ]$/.test(name)&&!/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)
  &&filenameEncoder.encode(name+'.json.4294967295').length<=255;
const filenameKey=name=>name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();

async function personalResourceName(roomId,label,name,digest,digestLength){
  const preferred=name+' · '+digest.slice(0,digestLength);
  if(fitsJsonFilename(preferred))return preferred;
  const fallback=label+' · '+roomId+'-'+(await resourceHash([name,digest])).slice(0,12);
  return fitsJsonFilename(fallback)?fallback:label+' · '+(await resourceHash([roomId,name,digest])).slice(0,24);
}

function bookContent(book) {
  const {miemie_lobby_map,miemie_lobby_room,...data} = book;
  return data;
}

export function includesChatFile(files,name){
  if(!files||typeof files!=='object'||files.error)throw Error('暂时无法读取酒馆对话列表');
  return Object.values(files).some(file=>file?.file_id===name||file?.file_name===name+'.jsonl');
}

// TT can return HTTP 500 for a file that does not exist. Query the native
// per-character listing first; a failed read of a listed file must not overwrite it.
export async function readListedChat(read,ref,initRoomDirectory=false){
  const query={avatar_url:ref.avatar_url,simple:true};
  let files=await read('/api/characters/chats',query);
  // Native ST imports a JSON card without its chat directory. Its first chat
  // read creates the directory. Never interpret a failed listing as empty.
  if(initRoomDirectory&&files?.error){
    await read('/api/chats/get',{avatar_url:ref.avatar_url});
    files=await read('/api/characters/chats',query);
  }
  if(!includesChatFile(files,ref.file_name))return [];
  const chat=await read('/api/chats/get',ref);
  if(!Array.isArray(chat)||!chat.length)throw Error('已有同名对话，无法核验房间归属');
  return chat;
}

// Classic ST's context.saveChat resolves the filename and rows *after* a
// timer. openCharacterChat may have cleared the shared array in the meantime.
// The exported single-chat writer snapshots its request before the first await.
export async function saveRoomChat(host,context,c,owns){
  const rows=c.chat,metadata=c.chatMetadata,id=c.getCurrentChatId?.()??c.chatId;
  const integrity=metadata?.integrity;
  const current=()=>{
    const live=context();
    return live&&!live.groupId&&live.chat===rows&&
      (integrity?live.chatMetadata?.integrity===integrity:live.chatMetadata===metadata)&&
      (live.getCurrentChatId?.()??live.chatId)===id&&owns();
  };
  if(!current())return false;
  if(typeof host.Function!=='function'||'__TAURITAVERN_HOST__' in host){
    await c.saveChat();
    return current();
  }
  const [native]=await tavernModules(host,'/script.js');
  while(native.isChatSaving){
    if(!current())return false;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(!current())return false;
  if(native.chat!==rows||native.chat_metadata!==context().chatMetadata||typeof native.saveChat!=='function')
    throw Error('酒馆没有提供当前联机对话的保存入口，未写入其他聊天。');
  await native.saveChat();
  return current();
}

export function createTavernMapAdapter(host, context, helper) {
  const store = createRoomMapStore(host.indexedDB);
  const capturedGlobalScripts = new WeakMap();
  const confirmPersonalImport=createPersonalImportReceipt(host,context);


  async function request(path, payload) {
    const headers = {...context().getRequestHeaders()};
    const multipart = payload instanceof host.FormData;
    if (multipart) delete headers['Content-Type'];
    const response = await host.fetch(path, {
      method:'POST',headers,body:multipart ? payload : JSON.stringify(payload),
    });
    if(!response.ok){
      const stage=path==='/api/characters/import'?'导入角色卡':path==='/api/characters/edit-avatar'?'写入角色头像':'';
      const message=stage?'酒馆未能'+stage+'（HTTP '+response.status+'），请检查酒馆服务和写入权限后重试。'
        :'酒馆资源同步失败（'+path+'，'+response.status+'）';
      throw Object.assign(Error(message),{status:response.status});
    }
    return response;
  }
  const readJson=async(path,body)=>(await request(path,body)).json();
  const readBook = async name => (await request('/api/worldinfo/get',{name})).json();

  async function readCard(avatar) {
    // Helper 4.12 treats the relative URL used by Tavern's manual export as
    // its export completion event. A room read must not run that save hook.
    const url = new URL('/api/characters/export',host.location.href);
    const {spec,spec_version,data} = await (await request(url.href,{format:'json',avatar_url:avatar})).json();
    if (!data?.name) throw Error('酒馆没有导出有效的角色卡');
    return {spec,spec_version,data};
  }

  async function readAvatar(avatar, previous) {
    const response = await host.fetch('/thumbnail?type=avatar&file=' + encodeURIComponent(avatar),{
      cache:'no-cache',headers:previous?.tag?{'If-None-Match':previous.tag}:{},
    });
    if(response.status===304&&previous)return previous;
    if (!response.ok) throw Error('未能读取角色头像');
    // Some Tavern hosts return the full card PNG when thumbnail generation fails.
    // Strip embedded card metadata and hash the visible image only.
    const image = await host.createImageBitmap(await response.blob());
    try {
      const canvas = host.document.createElement('canvas');
      const scale = Math.min(1,512/Math.max(image.width,image.height));
      canvas.width = Math.max(1,Math.round(image.width*scale));
      canvas.height = Math.max(1,Math.round(image.height*scale));
      canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
      const png = await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if (!png) throw Error('无法打包角色头像');
      const data=toBase64(new Uint8Array(await png.arrayBuffer()));
      return {tag:response.headers.get('etag'),data};
    } finally {
      image.close();
    }
  }

  let roomCard;
  const currentCharacter=c=>c?.characters?.[c.characterId];
  const cardVersion=character=>character?.json_data??character?.data;
  const matchesRoomCard=(c,ref)=>!c?.groupId&&currentCharacter(c)?.avatar===ref.avatar&&c.getCurrentChatId()===ref.chatId;
  const openingOf=row=>ordinaryFloor(row)&&!row.is_user?row.mes:undefined;
  function resetRoomCard(roomId,ref,saved){
    roomCard=ref?{roomId,ref:{...ref},revision:0,readRevision:-1,card:saved?.card,portrait:saved&&{data:saved.avatar},
      opening:saved?.hasOpening===false?undefined:saved?.opening}:undefined;
    return roomCard;
  }
  async function readRoomCard(roomId,ref){
    const cached=roomCard?.roomId===roomId&&roomCard.ref.avatar===ref.avatar&&roomCard.ref.chatId===ref.chatId
      ?roomCard:resetRoomCard(roomId,ref);
    for(;;){
      const c=context();
      if(roomCard!==cached||!matchesRoomCard(c,ref))throw Error('房主已切换对话，请返回联机对话');
      const revision=cached.revision,version=cardVersion(currentCharacter(c));
      const edited=cached.readRevision!==revision;
      const reloadCard=edited||cached.version!==version||!cached.card;
      const reloadAvatar=edited||!cached.portrait;
      if(!reloadCard&&!reloadAvatar)return cached;
      const [card,portrait]=await Promise.all([
        reloadCard?readCard(ref.avatar):cached.card,
        reloadAvatar?readAvatar(ref.avatar,cached.portrait):cached.portrait,
      ]);
      if(roomCard!==cached||!matchesRoomCard(context(),ref))throw Error('房主已切换对话，请返回联机对话');
      if(cached.revision!==revision||cardVersion(currentCharacter(context()))!==version)continue;
      Object.assign(cached,{card,portrait,version,readRevision:revision});
      return cached;
    }
  }
  // Direct additions to extensionSettings.regex need not emit SETTINGS_UPDATED.
  // Compare only the native list identity and count on an existing guest heartbeat.
  function roomRulesChanged(){
    if(!roomCard?.rules)return false;
    const c=context();
    if(!matchesRoomCard(c,roomCard.ref))return false;
    const list=c.extensionSettings?.regex;
    return roomCard.rules.list!==list||roomCard.rules.length!==list?.length;
  }
  function roomBookLinks(ref){
    const links=helper?.getCharWorldbookNames?.(ref.avatar);
    if(!links||typeof helper?.getChatWorldbookName!=='function')throw Error('地图同步需要酒馆助手 4.11.3');
    const bookLinks={primary:links.primary||null,additional:links.additional||[],chat:helper.getChatWorldbookName('current')||null,global:helper.getGlobalWorldbookNames?.()??[]};
    const names=[...new Set([bookLinks.primary,...bookLinks.additional,...bookLinks.global,bookLinks.chat].filter(Boolean))];
    return {bookLinks,names};
  }
  function onRoomCardChange(callback,resourcesChanged){
    let source,events=[];
    function disconnect(){
      for(const [event,listener] of events)source.removeListener(event,listener);
      source=undefined;events=[];
    }
    const edited=event=>{
      const avatar=event?.detail?.character?.avatar??event?.character?.avatar??currentCharacter(context())?.avatar;
      if(!roomCard||roomCard.ref.avatar!==avatar)return;
      roomCard.revision++;
      callback();
    };
    const settings=()=>{
      const c=context();
      if(!roomCard||!matchesRoomCard(c,roomCard.ref))return;
      if(roomCard.version!==cardVersion(currentCharacter(c)))callback();
      else resourcesChanged?.();
    };
    const resources=()=>{
      if(roomCard&&matchesRoomCard(context(),roomCard.ref))resourcesChanged?.();
    };
    // A regex toggle calls reloadCurrentChat, which temporarily clears chat[]
    // without deleting anything. Only a completed chat load or an actual
    // deletion confirms an empty room. Keep the opening scoped to this chat.
    const rememberOpening=()=>{
      const c=context();
      if(roomCard&&matchesRoomCard(c,roomCard.ref))roomCard.opening=openingOf(c.chat?.[0]);
    };
    const changed=(...args)=>{rememberOpening();callback(...args);};
    const book=name=>{
      if(!roomCard||!matchesRoomCard(context(),roomCard.ref))return;
      try{
        if(typeof name==='string'&&name&&!roomBookLinks(roomCard.ref).names.includes(name))return;
      }catch{/* Let the normal refresh report an unavailable helper, without breaking the native save. */}
      resourcesChanged?.();
    };
    function connect(){
      const c=context();
      if(!c?.eventSource||c.eventSource===source)return;
      disconnect();source=c.eventSource;
      const hooks=[['CHARACTER_EDITED',edited],['CHAT_CHANGED',changed],['MESSAGE_DELETED',rememberOpening],['SETTINGS_UPDATED',settings]];
      if(resourcesChanged)hooks.push(['WORLDINFO_UPDATED',book],['WORLDINFO_SETTINGS_UPDATED',resources],
        ['OAI_PRESET_CHANGED_AFTER',resources],['PRESET_CHANGED',resources]);
      for(const [key,listener] of hooks){
        const event=c.eventTypes?.[key];
        if(event){events.push([event,listener]);source.on(event,listener);}
      }
    }
    connect();
    return {connect,disconnect};
  }

  async function captureRoomMap(roomId, ref) {
    if (!ref?.avatar || /[/\\]/.test(ref.avatar)) throw Error('请先打开有效角色卡的对话');
    const {bookLinks,names}=roomBookLinks(ref);
    names.sort();
    const presetName = context().mainApi === 'openai' && helper.getLoadedPresetName?.();
    const preset = presetName && helper.getPreset ? {name:presetName,data:sharePreset(helper.getPreset('in_use'))} : null;
    const [material,books] = await Promise.all([
      readRoomCard(roomId,ref),
      Promise.all(names.map(async name=>{
        const book=context().loadWorldInfo?await context().loadWorldInfo(name):await readBook(name);
        if(!book?.entries)throw Error('未能读取房间绑定的世界书「'+name+'」');
        return {name,data:bookContent(book)};
      })),
    ]);
    const c = context(), first = c.chat?.[0];
    if(!matchesRoomCard(c,ref)) throw Error('房主已切换对话，请返回联机对话');
    const card=shareCard(material.card),avatar=material.portrait.data;
    if(c.chat?.length)material.opening=openingOf(first);
    const hasOpening=material.opening!==undefined,opening=material.opening??'';
    const settings=c.extensionSettings??{};
    const flags=settings.preset_allowed_regex;
    if(helper.isCharacterTavernRegexesEnabled?.()===false && card.data.extensions)delete card.data.extensions.regex_scripts;
    if(preset && flags && !flags[c.mainApi]?.includes(presetName))preset.data.extensions.regex_scripts=[];
    const globalRegexes=activeRegexes(settings.regex);
    material.rules={list:settings.regex,length:settings.regex?.length};
    function activeScripts(items){
      return (items??[]).filter(item=>item.enabled!==false && item.id!==PRODUCT_IDENTITY.scriptId)
        .map(item=>Array.isArray(item.scripts)?{...item,scripts:activeScripts(item.scripts)}:item);
    }
    const sourceScripts=helper.getScriptTrees?.({type:'global'})??[];
    const globalScripts=activeScripts(sourceScripts);
    const sharedHistory=c.chatMetadata?.miemie_room_id===roomId ? c.chatMetadata.miemie_shared_history : undefined;
    const map={schema:1,roomId,opening,...(!hasOpening?{hasOpening:false}:{}),...(sharedHistory?{sharedHistory}:{}),globalScripts,globalRegexes,card,avatar,books,links:bookLinks,...(preset?{preset}:{})};
    // Keep the unfiltered tree local. The catalog includes scripts that the map omits.
    capturedGlobalScripts.set(map,sourceScripts);
    return map;
  }

  const carriers=guestCards(host,context,request,store);
  const refsKey='mm-lobby-owned-chats-v2';
  const ownedRefs=()=>JSON.parse(host.localStorage.getItem(refsKey)??'[]');
  function rememberChat(roomId,ref){
    if(!ref||context().chatMetadata?.miemie_room_id!==roomId)return;
    const refs=ownedRefs();
    if(refs.some(r=>r.roomId===roomId&&r.avatar===ref.avatar&&r.chatId===ref.chatId))return;
    host.localStorage.setItem(refsKey,JSON.stringify([...refs,{roomId,...ref}]));
  }
  function listFilter(){
    const c=context(),active=c?.characters?.[c.characterId]?.avatar;
    const selectors=[];
    const hidden=new Set();
    for(const {avatar,chatId,owner} of ownedRefs()){
      if(owner&&avatar==='MieMie-Room-'+owner+'.png'&&!hidden.has(avatar)){
        hidden.add(avatar);
        selectors.push('.character_select:has(.avatar[title$="'+host.CSS.escape(avatar)+'"])');
      }
      const attr=value=>host.CSS.escape(value);
      selectors.push('.recentChat[data-avatar="'+attr(avatar)+'"][data-file="'+attr(chatId)+'"]');
      if(!c?.groupId&&avatar===active)for(const file of [chatId,chatId+'.jsonl'])
        selectors.push('#select_chat_div .select_chat_block_wrapper:has(.select_chat_block[file_name="'+attr(file)+'"])');
    }
    return selectors.length?selectors.join(',')+'{display:none!important}':'';
  }
  async function openRef(ref,current){
    const c=context(),index=c.characters.findIndex(card=>card.avatar===ref.avatar);
    if(index<0)throw Error('找不到承载房间对话的本地角色');
    if(!current())return;
    if(String(c.characterId)!==String(index)){
      // Select the actual room file directly, without creating a default solo greeting.
      if(ref.owner)c.characters[index].chat=ref.chatId;
      await c.selectCharacterById(index,{switchMenu:false});
    }
    if(current()&&(context().groupId||context().characters[context().characterId]?.avatar!==ref.avatar))
      throw Error('酒馆尚未切到联机对话，原聊天已保留，请重新同步。');
    if(current()&&context().getCurrentChatId()!==ref.chatId)await context().openCharacterChat(ref.chatId);
  }
  async function createHostChat(roomId,ref,isCurrent){
    const c=context();
    const selected=()=>isCurrent()&&context().getCurrentChatId()===ref.chatId&&context().characters[context().characterId]?.avatar===ref.avatar;
    if(!selected())throw Error('请返回用于开房的对话');
    const rows=structuredClone(c.chat);
    const metadata=structuredClone(c.chatMetadata??{});
    delete metadata.main_chat;
    delete metadata.miemie_lobby_branch;
    metadata.integrity=crypto.randomUUID();
    metadata.miemie_room_id=roomId;
    metadata.miemie_shared_history=rows
      .filter((row,index)=>ordinaryFloor(row)&&(index!==0||row.is_user))
      .map(row=>({name:String(row.name??''),is_user:!!row.is_user,mes:row.mes}));
    const chatId='联机 · '+roomId;
    const path={avatar_url:ref.avatar,file_name:chatId};
    const existing=await readListedChat(readJson,path);
    if(existing?.length)throw Error('已有同名对话，无法创建房间');
    if(!selected())throw Error('开房时已切换对话');
    const chat=[{user_name:c.name1,character_name:c.name2,chat_metadata:metadata},...rows];
    await request('/api/chats/save',{...path,ch_name:c.name2,chat});
    if(!selected())throw Error('联机对话已创建，但当前对话已经切换');
    await c.openCharacterChat(chatId);
    if(context().chatMetadata?.miemie_room_id!==roomId)throw Error('未能打开房间专属对话');
    rememberChat(roomId,{avatar:ref.avatar,chatId});
    return {avatar:ref.avatar,chatId};
  }
  function syncGuestOpening(binding){
    const c=context(),ref=binding.chatRef,row=c?.chat?.[0];
    if(!binding.isolated||binding.hasOpening===false||c?.groupId||c?.chatMetadata?.miemie_room_id!==binding.roomId||
       c.characters[c.characterId]?.avatar!==ref?.avatar||c.getCurrentChatId()!==ref.chatId||
       row?.extra?.miemie_room_opening!==binding.roomId||row.mes===binding.opening)return;
    row.mes=binding.opening;
    if(Array.isArray(row.swipes))row.swipes[row.swipe_id??0]=binding.opening;
    c.updateMessageBlock(0,row);
    return saveRoomChat(host,context,c,()=>c.chat[0]===row&&row.mes===binding.opening&&
      context().chatMetadata?.miemie_room_id===binding.roomId&&context().characters[c.characterId]?.avatar===ref.avatar);
  }
  async function installRoomMap(map,hash,isCurrent,linked,descriptor) {
    const resources=roomResources(map),key='isolated:'+map.roomId;
    const cached=await store.get(key),c=context();
    const original=c.characters[c.characterId]?.avatar&&c.getCurrentChatId()?{avatar:c.characters[c.characterId].avatar,chatId:c.getCurrentChatId()}:null;
    const previous=cached?.previous??original;
    const ref=linked?.chatRef??cached?.chatRef??await carriers.ensure(map,isCurrent);
    const path={avatar_url:ref.avatar,file_name:ref.chatId};
    if(!isCurrent())throw Error('已退出房间');
    const prior=await readListedChat(readJson,path,!!ref.owner&&!('__TAURITAVERN_HOST__' in host));
    if(!isCurrent())throw Error('已退出房间');
    if(!prior?.length){
      const guestRows=(map.sharedHistory??[]).map(m=>({
        name:m.name,is_user:m.is_user,is_system:false,mes:m.mes,send_date:new Date().toISOString(),
      }));
      if(map.hasOpening!==false)guestRows.unshift({
        name:resources.character,is_user:false,is_system:false,send_date:new Date().toISOString(),
        mes:resources.opening,extra:{miemie_room_opening:map.roomId},
      });
      // Opening a header-only chat would insert the carrier character's unrelated
      // default greeting. This guest-local hidden system row keeps an empty view.
      if(!guestRows.length)guestRows.push({
        name:'',is_user:false,is_system:true,send_date:new Date().toISOString(),mes:'',
        extra:{type:'miemie-lobby-empty-history'},
      });
      const chat=[{user_name:'unused',character_name:resources.character,
        chat_metadata:{integrity:crypto.randomUUID(),miemie_room_id:map.roomId}},...guestRows];
      await request('/api/chats/save',{...path,ch_name:resources.character,chat});
    }else if(prior[0]?.chat_metadata?.miemie_room_id!==map.roomId)throw Error('已有同名原生对话，已保留其内容');
    if(!isCurrent())throw Error('已退出房间');
    await store.put(key,{hash,...(descriptor?.format===3?{descriptor}:{map}),chatRef:ref,previous});
    if(!linked)await openRef(ref,isCurrent);
    const binding={...resources,hash,chatRef:ref,binding:ref.avatar+':'+ref.chatId};
    if(isCurrent()){
      rememberChat(map.roomId,ref);
      await syncGuestOpening(binding);
    }
    return binding;
  }
  async function verifyRoomMap(roomId,hash,isCurrent,linked) {
    const saved=await store.get('isolated:'+roomId);
    if(saved?.hash!==hash||!saved.chatRef||!isCurrent())return null;
    const ref=linked?.chatRef??saved.chatRef;
    const data=await (await request('/api/chats/get',{avatar_url:ref.avatar,file_name:ref.chatId})).json();
    if(data?.[0]?.chat_metadata?.miemie_room_id!==roomId||!isCurrent())return null;
    if(!linked)await openRef(ref,isCurrent);
    return {...roomResources(saved.descriptor?await readFiles(store,roomId,saved.descriptor,{current:isCurrent}):saved.map),hash,chatRef:ref,binding:ref.avatar+':'+ref.chatId};
  }
  async function leaveRoomChat(roomId){
    const saved=await store.get('isolated:'+roomId);
    const inRoom=()=>context()?.chatMetadata?.miemie_room_id===roomId;
    if(!inRoom())return;
    const previous=saved?.previous;
    if(previous&&context().characters.some(card=>card.avatar===previous.avatar)){
      const files=await readJson('/api/characters/chats',{avatar_url:previous.avatar,simple:true});
      if(!inRoom())return;
      if(includesChatFile(files,previous.chatId)){
        await openRef(previous,()=>inRoom()||
          context()?.characters[context().characterId]?.avatar===previous.avatar);
        return;
      }
    }
    host.document?.getElementById('option_close_chat')?.click();
  }
  let bindingPersonalCard=Promise.resolve();
  // In ST 1.14–1.19 the primary book is already part of the imported card.
  // Only its extra books live in world_info.charLore, keyed by PNG basename.
  // Helper's setter requires changing the player's active chat. Prefer the
  // native record for a new card and leave the current chat entirely alone.
  async function nativeCardLinks(){
    if(!host.document||typeof host.Function!=='function'||typeof context().saveSettingsDebounced!=='function')return;
    try{
      const [module]=await tavernModules(host,'/scripts/world-info.js');
      const info=module.world_info;
      if(info&&typeof info==='object'&&(info.charLore==null||Array.isArray(info.charLore)))return module;
    }catch{/* Older hosts may expose only the Helper setter. */}
  }

  function bindPersonalBooks(avatar,primary,additional){
    const selected=()=>{
      const c=context();
      return {avatar:c.characters[c.characterId]?.avatar,chatId:c.getCurrentChatId(),group:c.groupId??null};
    };
    const task=bindingPersonalCard.then(async()=>{
      const previous=selected(),c=context(),index=c.characters.findIndex(entry=>entry.avatar===avatar);
      if(index<0)throw Error('酒馆暂时无法切换到个人卡，请重试导入');
      await c.selectCharacterById(index,{switchMenu:false});
      const target=selected();
      if(target.group!==null||target.avatar!==avatar)throw Error('未能切换到个人卡，无法绑定附加世界书');
      try{
        await helper.rebindCharWorldbooks('current',{primary,additional});
      }finally{
        const current=selected();
        if(previous.group===null&&previous.avatar&&previous.chatId&&
          current.group===null&&current.avatar===target.avatar&&current.chatId===target.chatId){
          await openRef(previous,()=>{
            const chat=selected();
            return chat.group===null&&(chat.avatar===previous.avatar||
              chat.avatar===target.avatar&&chat.chatId===target.chatId);
          });
        }
      }
    });
    bindingPersonalCard=task.catch(()=>{});
    return task;
  }

  async function importPersonalMap(map,signal){
    signal?.throwIfAborted();
    // A one-file import may also receive an optimistic response or be clicked twice.
    const lore=map.card&&map.links?.additional?.length?await nativeCardLinks():undefined;
    if(map.card&&map.links?.additional?.length&&!lore&&typeof helper?.rebindCharWorldbooks!=='function')
      throw Error('酒馆助手无法绑定附加世界书，未导入这组角色资源。其余独立资源可单独导入。');
    // Global resources reuse the same personal copy across rooms. Cards keep
    // their original room-specific import identity.
    const key=await resourceHash(map.card||map.books?.length||map.preset?map:[map.globalRegexes,map.globalScripts]);
    signal?.throwIfAborted();
    await confirmPersonalImport(key,signal,()=>writePersonalMap(map,lore));
  }

  async function writePersonalMap(map,lore){
    let scheduled=false;
    const id=map.roomId,c=context(),names=new Map(),checks=[],files=[],bookNames=[];
    if(map.books?.length){
      const list=()=>c.getWorldInfoNames?.()??helper?.getWorldbookNames?.();
      const known=list();
      if(!Array.isArray(known))throw Error('酒馆未提供世界书文件列表，无法确认是否会覆盖个人世界书。');
      const indexed=new Map(known.map(name=>[filenameKey(name),name]));
      const batch=typeof c.getWorldInfoNames==='function'&&typeof c.updateWorldInfoList==='function';
      let checked=false,refresh=false;
      try{
        for(const book of map.books){
          const digest=await resourceHash(book.data);
          let name=book.name,existing=false,attempt=0;
          // Resolve collisions on the file actually read, including edited copies.
          // A matching book is already verified. Never fetch it twice for this decision.
          for(;;){
            const saved=indexed.get(filenameKey(name));
            if(saved&&saved===name&&await resourceHash(bookContent(await readBook(saved)))===digest){
              existing=true;break;
            }
            if(!saved&&fitsJsonFilename(name)){
              if(!batch||checked)break;
              // New personal files are the only place a stale directory can overwrite
              // another device's copy. Check the name list once for this write batch.
              const latest=await readJson('/api/worldinfo/list',{});
              if(!Array.isArray(latest)||latest.some(file=>typeof file?.file_id!=='string'))
                throw Error('酒馆尚未确认世界书文件名，未覆盖已有文件。');
              for(const {file_id:file} of latest)indexed.set(filenameKey(file),file);
              checked=true;
              if(!indexed.has(filenameKey(name)))break;
              refresh=true;
              continue;
            }
            const suffix=attempt===0?digest:await resourceHash([book.name,digest,attempt]);
            name=await personalResourceName(id,'房间世界书',book.name,suffix,8);
            attempt++;
          }
          if(!existing){
            if(batch){
              // This is a new file only. Avoid creating an empty intermediate book,
              // changing the active editor or cancelling the user's debounced edit.
              await request('/api/worldinfo/edit',{name,data:book.data});
              refresh=true;
            }else{
              if(!await helper?.createWorldbook?.(name,[]))throw Error('未能在酒馆新建世界书「'+name+'」，已保留同名文件。');
              await c.saveWorldInfo(name,book.data,true);
            }
            indexed.set(filenameKey(name),name);
            files.push({path:'/api/worldinfo/get',body:{name},label:'世界书「'+name+'」',
              verify:async data=>!!data?.entries&&await resourceHash(bookContent(data))===digest});
          }
          // /get returns an empty template even for a missing file. Empty
          // imports also need positive directory evidence on legacy hosts.
          if(!batch&&Object.keys(book.data).length===1&&!Array.isArray(book.data.entries)&&
            !Object.keys(book.data.entries).length)bookNames.push(name);
          names.set(book.name,name);
        }
      }finally{
        if(refresh)await c.updateWorldInfoList();
      }
      if(refresh){
        const listed=new Set(list());
        for(const name of names.values())if(!listed.has(name))throw Error('酒馆尚未确认世界书「'+name+'」，未继续绑定。');
      }
    }
    if(map.card){
      const version=(await resourceHash([map.card,map.avatar,map.links,map.books])).slice(0,12);
      const base='MieMie-'+id+'-'+version;
      const card=structuredClone(map.card);
      const primary=names.get(map.links?.primary)??null;
      const additional=(map.links?.additional??[]).map(name=>names.get(name));
      card.data.extensions={...card.data.extensions,world:primary??'',miemie_personal_import:version};
      await c.getCharacters();
      const taken=new Map(context().characters.map(ch=>[filenameKey(ch.avatar),ch]));
      let prefix,avatar,existing;
      const localExtras=()=>lore?.world_info?.charLore?.find(row=>row.name===prefix)?.extraBooks
        ??helper?.getCharWorldbookNames?.(avatar)?.additional;
      for(let i=0;;i++){
        prefix=i===0?base:base+'-'+i;
        avatar=prefix+'.png';
        existing=taken.get(filenameKey(avatar));
        if(!existing){
          if(lore?.world_info?.charLore?.some(row=>row.name===prefix))continue;
          break;
        }
        if(existing.avatar!==avatar||existing.data?.extensions?.miemie_personal_import!==version)continue;
        if((existing.data.extensions.world||null)!==primary)continue;
        if(additional.length&&JSON.stringify(localExtras())!==JSON.stringify(additional))continue;
        break;
      }
      if(!existing){
        const form=new host.FormData();
        form.set('file_type','json');form.set('preserved_name',avatar);
        form.set('avatar',new host.Blob([JSON.stringify(card)],{type:'application/json'}),prefix+'.json');
        const result=await (await request('/api/characters/import',form)).json();
        if(result.file_name!==prefix&&result.file_name!==avatar)throw Error('未能确认个人卡的存储名称');
        await c.getCharacters();
      }
      if(map.avatar&&!existing){
        const image=new host.FormData();
        image.set('avatar_url',avatar);
        image.set('avatar',new host.Blob([fromBase64(map.avatar)],{type:'image/png'}),avatar);
        await request('/api/characters/edit-avatar',image);
      }
      // Tavern Helper treats a card export as a user action and may save the
      // currently selected card. The native getter reads the explicit avatar.
      files.push({path:'/api/characters/get',body:{avatar_url:avatar},label:'个人角色卡',
        verify:card=>card?.avatar===avatar&&card?.data?.extensions?.miemie_personal_import===version&&
          (card.data.extensions.world||null)===primary});
      if(additional.length){
        const filename=prefix;
        if(!existing){
          if(lore){
            const info=lore.world_info;
            const previous=info.charLore??[];
            if(previous.some(entry=>entry.name===filename))throw Error('个人卡绑定已变化，未覆盖当前的附加世界书。');
            info.charLore=[...previous,{name:filename,extraBooks:[...additional]}];
            c.saveSettingsDebounced();
            scheduled=true;
          }else await bindPersonalBooks(avatar,primary,additional);
        }
        checks.push({value:additional,
          saved:settings=>settings.world_info_settings?.world_info?.charLore?.find?.(entry=>entry.name===filename)?.extraBooks,
          local:lore||helper?.getCharWorldbookNames?localExtras:undefined,
        });
      }
    }
    if(map.preset){
      const digest=await resourceHash(map.preset.data);
      const indexed=new Map(helper.getPresetNames().map(name=>[filenameKey(name),name]));
      for(let attempt=0;;attempt++){
        const suffix=attempt?await resourceHash([map.preset.name,digest,attempt]):digest;
        const name=await personalResourceName(id,'房间预设',map.preset.name,suffix,12);
        const existing=indexed.get(filenameKey(name));
        if(existing){
          // A matching filename can point to an edited copy. Only read the
          // colliding entry, never overwrite it or silently claim a match.
          if(existing===name&&helper.getPreset){
            let copy;
            try{copy=helper.getPreset(existing);}catch{/* An unreadable local entry stays untouched. */}
            if(copy&&await resourceHash(personalPresetData(copy))===digest)break;
          }
          continue;
        }
        if(!await helper.createPreset(name,map.preset.data))throw Error('无法创建个人预设');
        break;
      }
    }
    if(map.globalRegexes?.length){
      const markers=await Promise.all(map.globalRegexes.map(resourceHash));
      const settings=context().extensionSettings;
      settings.regex??=[];
      let added=false;
      for(const [index,marker] of markers.entries()){
        let copy=settings.regex.find(rule=>rule.miemie_personal_import===marker);
        if(!copy){
          copy={...map.globalRegexes[index],id:crypto.randomUUID(),disabled:true,miemie_personal_import:marker};
          settings.regex.push(copy);
          added=true;
        }
        const id=copy.id,find=items=>items?.find?.(rule=>rule.id===id&&rule.miemie_personal_import===marker);
        checks.push({value:structuredClone(copy),saved:settings=>find(settings.extension_settings?.regex),
          local:()=>find(context().extensionSettings.regex)});
      }
      if(added){c.saveSettingsDebounced();scheduled=true;}
    }
    if(map.globalScripts?.length){
      const digest=await resourceHash(map.globalScripts);
      const label='房间脚本 · '+digest.slice(0,12);
      // Keep the folder identity separate from its editable display name.
      // UUIDv8 from the content digest, with a fresh UUID for each child.
      const folderId=[digest.slice(0,8),digest.slice(8,12),'8'+digest.slice(13,16),
        (8+(parseInt(digest[16],16)&3)).toString(16)+digest.slice(17,20),digest.slice(20,32)].join('-');
      const globalTrees=()=>helper.getScriptTrees({type:'global'});
      const tree=globalTrees();
      let folder=tree.find(item=>item.type==='folder'&&item.id===folderId);
      if(!folder){
        const names=new Set(tree.map(item=>item.name));
        let name=label;
        for(let i=2;names.has(name);i++)name=label+' ('+i+')';
        const flatten=items=>items.flatMap(item=>item.scripts?flatten(item.scripts):[{...item,id:crypto.randomUUID(),enabled:false}]);
        helper.replaceScriptTrees([...tree,{type:'folder',enabled:false,id:folderId,name,scripts:flatten(map.globalScripts)}],{type:'global'});
        scheduled=true;
        // The public setter normalizes fields and fills defaults before saving.
        folder=globalTrees().find(item=>item.type==='folder'&&item.id===folderId);
      }
      if(!folder)throw Error('酒馆助手未能创建个人脚本副本');
      const id=folder.id,find=items=>items?.find?.(item=>item.type==='folder'&&item.id===id);
      checks.push({value:folder,saved:settings=>find(settings.extension_settings?.tavern_helper?.script?.scripts),
        local:()=>find(globalTrees())});
    }
    return {checks,files,bookNames,scheduled};
  }
  async function deleteRoomChats(roomId,ref){
    const refs=ownedRefs().filter(r=>r.roomId===roomId);
    if(ref&&!refs.some(r=>r.avatar===ref.avatar&&r.chatId===ref.chatId))refs.push(ref);
    for(const {avatar,chatId} of refs){
      const c=context();
      const path={avatar_url:avatar,file_name:chatId};
      const chat=await readListedChat(readJson,path);
      if(!chat.length||chat[0]?.chat_metadata?.miemie_room_id!==roomId)continue;
      if(c.characters?.[c.characterId]?.avatar===avatar&&c.getCurrentChatId()===chatId)
        throw Error('请先切离待删除的酒馆聊天');
      await request('/api/chats/delete',{avatar_url:avatar,chatfile:chatId+'.jsonl'});
    }
    await carriers.remove(roomId);
    host.localStorage.setItem(refsKey,JSON.stringify(ownedRefs().filter(r=>r.roomId!==roomId)));
  }
  return {mapStore:store,rememberChat,syncGuestOpening,listFilter,importPersonalMap,deleteRoomChats,leaveRoomChat,createHostChat,captureRoomMap,globalScriptsFromMap:map=>capturedGlobalScripts.get(map),resetRoomCard,roomRulesChanged,onRoomCardChange,installRoomMap,verifyRoomMap,
    forgetRoom:leaveRoomChat,roomAssetsEnabled:()=>true};
}
