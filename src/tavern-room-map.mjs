import {readFiles} from './resource-files.mjs';
import {PRODUCT_IDENTITY} from '../product.mjs';
import {roomResources} from './room-session.mjs';
import {activeRegexes,createRoomMapStore,resourceHash,fromBase64,toBase64,shareCard,sharePreset} from './room-map.mjs';

function bookContent(book) {
  const {miemie_lobby_map,miemie_lobby_room,...data} = book;
  return data;
}

// TT can return HTTP 500 for a file that does not exist. Query the native
// per-character listing first; a failed read of a listed file must not overwrite it.
export async function readListedChat(read,ref){
  const files=await read('/api/characters/chats',{avatar_url:ref.avatar_url,simple:true});
  if(!files||typeof files!=='object'||files.error)throw Error('暂时无法读取酒馆对话列表');
  if(!Object.values(files).some(file=>file?.file_id===ref.file_name||file?.file_name===ref.file_name+'.jsonl'))return [];
  const chat=await read('/api/chats/get',ref);
  if(!Array.isArray(chat)||!chat.length)throw Error('已有同名对话，无法核验房间归属');
  return chat;
}

export function createTavernMapAdapter(host, context, helper) {
  const store = createRoomMapStore(host.indexedDB);


  async function request(path, payload) {
    const headers = {...context().getRequestHeaders()};
    const multipart = payload instanceof host.FormData;
    if (multipart) delete headers['Content-Type'];
    const response = await host.fetch(path, {
      method:'POST',headers,body:multipart ? payload : JSON.stringify(payload),
    });
    if (!response.ok) throw Error('酒馆资源同步失败（'+path+'，'+response.status+'）');
    return response;
  }
  const readJson=async(path,body)=>(await request(path,body)).json();
  const readBook = async name => (await request('/api/worldinfo/get',{name})).json();

  async function readCard(avatar) {
    const {spec,spec_version,data} = await (await request('/api/characters/export',{format:'json',avatar_url:avatar})).json();
    if (!data?.name) throw Error('酒馆没有导出有效的角色卡');
    return {spec,spec_version,data};
  }

  let lastAvatar;
  async function readAvatar(avatar) {
    const response = await host.fetch('/thumbnail?type=avatar&file=' + encodeURIComponent(avatar),{
      cache:'no-cache',headers:lastAvatar?.avatar===avatar&&lastAvatar.tag?{'If-None-Match':lastAvatar.tag}:{},
    });
    if(response.status===304&&lastAvatar?.avatar===avatar)return lastAvatar.data;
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
      lastAvatar={avatar,tag:response.headers.get('etag'),data};return data;
    } finally {
      image.close();
    }
  }

  async function captureRoomMap(roomId, ref) {
    if (!ref?.avatar || /[/\\]/.test(ref.avatar)) throw Error('请先打开有效角色卡的对话');
    const links = helper?.getCharWorldbookNames?.(ref.avatar);
    if (!links || typeof helper?.getChatWorldbookName !== 'function') throw Error('地图同步需要酒馆助手 4.11.3');
    const bookLinks = {primary:links.primary || null,additional:links.additional || [],chat:helper.getChatWorldbookName('current') || null,global:helper.getGlobalWorldbookNames?.() ?? []};
    const names = [...new Set([bookLinks.primary,...bookLinks.additional,...bookLinks.global,bookLinks.chat].filter(Boolean))].sort();
    const presetName = context().mainApi === 'openai' && helper.getLoadedPresetName?.();
    const preset = presetName && helper.getPreset ? {name:presetName,data:sharePreset(helper.getPreset('in_use'))} : null;
    const [card,avatar,books] = await Promise.all([
      readCard(ref.avatar),readAvatar(ref.avatar),
      Promise.all(names.map(async name=>{
        const book=context().loadWorldInfo?await context().loadWorldInfo(name):await readBook(name);
        if(!book?.entries)throw Error('未能读取房间绑定的世界书「'+name+'」');
        return {name,data:bookContent(book)};
      })),
    ]);
    const c = context(), first = c.chat?.[0];
    if(c.characters?.[c.characterId]?.avatar!==ref.avatar || c.getCurrentChatId()!==ref.chatId) throw Error('房主已切换对话，请返回联机对话');
    const opening=first && !first.is_user && !first.is_system && !first.extra?.miemie_lobby_result && typeof first.mes==='string' ? first.mes : '';
    const settings=c.extensionSettings??{};
    const flags=settings.preset_allowed_regex;
    if(helper.isCharacterTavernRegexesEnabled?.()===false && card.data.extensions)delete card.data.extensions.regex_scripts;
    if(preset && flags && !flags[c.mainApi]?.includes(presetName))preset.data.extensions.regex_scripts=[];
    const globalRegexes=activeRegexes(settings.regex);
    function activeScripts(items){
      return (items??[]).filter(item=>item.enabled!==false && item.id!==PRODUCT_IDENTITY.scriptId)
        .map(item=>Array.isArray(item.scripts)?{...item,scripts:activeScripts(item.scripts)}:item);
    }
    const globalScripts=activeScripts(helper.getScriptTrees?.({type:'global'}));
    const sharedHistory=c.chatMetadata?.miemie_room_id===roomId ? c.chatMetadata.miemie_shared_history : undefined;
    return {schema:1,roomId,opening,...(sharedHistory?{sharedHistory}:{}),globalScripts,globalRegexes,card:shareCard(card),avatar,books,links:bookLinks,...(preset?{preset}:{})};
  }

  function localCards(name) {
    const c=context();
    return c.characters.map((card,index)=>({avatar:card.avatar,name:card.name,
      selected:card.name===name,active:String(index)===String(c.characterId)}));
  }
  const refsKey='mm-lobby-owned-chats-v1';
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
    for(const {avatar,chatId} of ownedRefs()){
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
    if(String(c.characterId)!==String(index))await c.selectCharacterById(index,{switchMenu:false});
    if(current()&&context().getCurrentChatId()!==ref.chatId)await context().openCharacterChat(ref.chatId);
  }
  async function createHostChat(roomId,ref,historyMode,isCurrent){
    const c=context();
    const selected=()=>isCurrent()&&context().getCurrentChatId()===ref.chatId&&context().characters[context().characterId]?.avatar===ref.avatar;
    if(!selected())throw Error('请返回用于开房的对话');
    const source=c.chat, continuing=historyMode==='private'||historyMode==='shared';
    const first=source[0];
    const rows=continuing?structuredClone(source):first&&!first.is_user&&!first.is_system?[structuredClone(first)]:[];
    const metadata=continuing?structuredClone(c.chatMetadata??{}):{};
    if(c.chatMetadata?.world_info)metadata.world_info=c.chatMetadata.world_info;
    delete metadata.main_chat;
    delete metadata.miemie_lobby_branch;
    delete metadata.miemie_shared_history;
    metadata.integrity=crypto.randomUUID();
    metadata.miemie_room_id=roomId;
    if(historyMode==='shared')metadata.miemie_shared_history=rows.slice(1).filter(m=>!m.is_system)
      .map(m=>({name:String(m.name??''),is_user:!!m.is_user,mes:String(m.mes??'')}));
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
    if(!binding.isolated||c?.groupId||c?.chatMetadata?.miemie_room_id!==binding.roomId||
       c.characters[c.characterId]?.avatar!==ref?.avatar||c.getCurrentChatId()!==ref.chatId||
       row?.extra?.miemie_room_opening!==binding.roomId||row.mes===binding.opening)return;
    row.mes=binding.opening;
    if(Array.isArray(row.swipes))row.swipes[row.swipe_id??0]=binding.opening;
    c.updateMessageBlock(0,row);
    return c.saveChat();
  }
  async function installRoomMap(map,hash,isCurrent,linked,choice,descriptor) {
    const resources=roomResources(map),key='isolated:'+map.roomId;
    const cached=await store.get(key),c=context();
    const cards=localCards(resources.character);
    const avatar=linked?.chatRef?.avatar??cached?.chatRef?.avatar??choice??cards.find(c=>c.selected)?.avatar??cards.find(c=>c.active)?.avatar;
    if(!cards.some(c=>c.avatar===avatar))throw Error('请先选择存放联机对话的本地角色，再同步房间资源');
    const ref=linked?.chatRef??cached?.chatRef??{avatar,chatId:'联机 · '+map.roomId};
    const original=c.characters[c.characterId]?.avatar&&c.getCurrentChatId()?{avatar:c.characters[c.characterId].avatar,chatId:c.getCurrentChatId()}:null;
    const previous=cached?.previous??original;
    const path={avatar_url:ref.avatar,file_name:ref.chatId};
    if(!isCurrent())throw Error('已退出房间');
    const prior=await readListedChat(readJson,path);
    if(!isCurrent())throw Error('已退出房间');
    if(!prior?.length){
      const chat=[{user_name:'unused',character_name:resources.character,chat_metadata:{integrity:crypto.randomUUID(),miemie_room_id:map.roomId}},
       {name:resources.character,is_user:false,is_system:false,send_date:new Date().toISOString(),mes:resources.opening,extra:{miemie_room_opening:map.roomId}},...(map.sharedHistory??[]).map(m=>({name:m.name,is_user:m.is_user,is_system:false,mes:m.mes,send_date:new Date().toISOString()}))];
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

    const c=context();
    if(saved?.previous && c?.chatMetadata?.miemie_room_id===roomId &&
       c.characters.some(card=>card.avatar===saved.previous.avatar)){
      await openRef(saved.previous,()=>context()?.chatMetadata?.miemie_room_id===roomId ||
       context()?.characters[context().characterId]?.avatar===saved.previous.avatar);
    }
  }
  async function importPersonalMap(map){
    const id=map.roomId, c=context(),names=new Map();
    // Reuse byte-identical books; a personal edit always gets its own name.
    for(const book of map.books){
      const digest=await resourceHash(book.data);
      let name=book.name;
      if(helper.getWorldbookNames().includes(name)&&await resourceHash(bookContent(await readBook(name)))!==digest)
        name=book.name+' · '+digest.slice(0,8);
      if(!helper.getWorldbookNames().includes(name)){
        if(!await helper.createWorldbook(name,[]))throw Error('无法创建世界书 '+name);
        await c.saveWorldInfo(name,book.data,true);
      }else if(await resourceHash(bookContent(await readBook(name)))!==digest)throw Error('世界书名称冲突 '+name);
      names.set(book.name,name);
    }
    const version=(await resourceHash(map)).slice(0,12);
    const prefix='MieMie-'+id+'-'+version;
    const avatar=prefix+'.png';
    const card=structuredClone(map.card);
    card.data.extensions={...card.data.extensions,world:names.get(map.links.primary)??'',miemie_personal_import:version};
    await c.getCharacters();
    const existing=context().characters.find(ch=>ch.avatar===avatar);
    if(existing&&existing.data?.extensions?.miemie_personal_import!==version)throw Error('同名个人角色卡已经存在');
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
    const additional=map.links.additional.map(n=>names.get(n));
    if(additional.length){
      const original=context();
      const previous={avatar:original.characters[original.characterId]?.avatar,chatId:original.getCurrentChatId()};
      try{
        const deadline=Date.now()+5000;
        while(context().characters[context().characterId]?.avatar!==avatar){
          const current=context(),index=current.characters.findIndex(ch=>ch.avatar===avatar);
          if(index<0||Date.now()>deadline)throw Error('酒馆暂时无法切换到个人卡，请重试导入');
          if(current.characters[current.characterId]?.avatar!==previous.avatar)throw Error('已切换到其他角色，导入已暂停');
          await current.selectCharacterById(index,{switchMenu:false});
          if(context().characters[context().characterId]?.avatar!==avatar)await new Promise(resolve=>setTimeout(resolve,100));
        }
        await helper.rebindCharWorldbooks('current',{primary:names.get(map.links.primary)??null,additional});
      }finally{
        if(previous.avatar&&context().characters[context().characterId]?.avatar===avatar)await openRef(previous,()=>true);
      }
    }
    if(map.preset){
      const name=map.preset.name+' · '+version;
      if(!helper.getPresetNames().includes(name)&&!await helper.createPreset(name,map.preset.data))throw Error('无法创建个人预设');
    }
    const chatName='个人 · '+version;
    const path={avatar_url:avatar,file_name:chatName};
    const prior=await readListedChat(readJson,path);
    if(!prior?.length){
      const metadata={integrity:crypto.randomUUID(),world_info:names.get(map.links.chat)};
      await request('/api/chats/save',{...path,ch_name:card.data.name,chat:[
        {user_name:c.name1,character_name:card.data.name,chat_metadata:metadata},
        {name:card.data.name,is_user:false,is_system:false,mes:map.opening??card.data.first_mes??'',send_date:new Date().toISOString()}]});
    }
    // Global entries remain independent copies. Do not silently execute imported scripts.
    const globalNames=(map.links.global??[]).map(n=>names.get(n));
    if(globalNames.length)await helper.rebindGlobalWorldbooks([...new Set([...helper.getGlobalWorldbookNames(),...globalNames])]);
    const settings=c.extensionSettings;
    if(map.globalRegexes?.length){
      settings.regex??=[];
      for(const rule of map.globalRegexes){
        const marker=await resourceHash(rule);
        if(!settings.regex.some(r=>r.miemie_personal_import===marker))
          settings.regex.push({...rule,id:crypto.randomUUID(),disabled:true,miemie_personal_import:marker});
      }
      c.saveSettingsDebounced();
    }
    if(map.globalScripts?.length){
      const tree=helper.getScriptTrees({type:'global'}),name='房间脚本 · '+version;
      if(!tree.some(item=>item.name===name)){
        const flatten=items=>items.flatMap(item=>item.scripts?flatten(item.scripts):[{...item,id:crypto.randomUUID(),enabled:false}]);
        helper.replaceScriptTrees([...tree,{type:'folder',enabled:false,id:crypto.randomUUID(),name,scripts:flatten(map.globalScripts)}],{type:'global'});
      }
    }
    return card.data.name;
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
    host.localStorage.setItem(refsKey,JSON.stringify(ownedRefs().filter(r=>r.roomId!==roomId)));
  }
  return {mapStore:store,rememberChat,syncGuestOpening,listFilter,importPersonalMap,deleteRoomChats,leaveRoomChat,createHostChat,captureRoomMap,installRoomMap,verifyRoomMap,localCards,
    forgetRoom:leaveRoomChat,roomAssetsEnabled:()=>true};
}
