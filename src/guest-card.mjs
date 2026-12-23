import {fromBase64} from './room-map.mjs';

// Only an inert native chat container. The untrusted card body, books, scripts,
// regexes and preset stay in the room store, never in the personal registry.
function owns(card,roomId,ref){
 const tag=card?.data?.extensions?.miemie_guest_room;
 return !!ref.owner&&card?.avatar===ref.avatar&&ref.avatar==='MieMie-Room-'+ref.owner+'.png'&&
  tag?.id===roomId&&tag.owner===ref.owner;
}
export function guestCards(host,context,request,store){
 const pending=new Map();
 const tt='__TAURITAVERN_HOST__' in host||!!host.__TAURITAVERN__;
 async function create(map,current){
  const key='carrier:'+map.roomId;
  let ref=await store.get(key);
  if(!current())throw Error('已退出房间');
  let card=ref&&context().characters.find(ch=>ch.avatar===ref.avatar);
  // Resume after an interrupted install, including a response lost after import.
  if(ref&&!card){
   try{card=await (await request('/api/characters/get',{avatar_url:ref.avatar})).json();}
   catch(error){if(error.status!==404)throw error;}
  }
  if(ref&&card&&!owns(card,map.roomId,ref)){
   if(card.shallow||!card.data?.extensions)card=await (await request('/api/characters/get',{avatar_url:ref.avatar})).json();
   if(!owns(card,map.roomId,ref))card=null;
  }
  if(!card){
   const chatId='联机 · '+map.roomId;
   if(!current())throw Error('已退出房间');
   // The filename is generated locally, never from an untrusted room or display name.
   let owner,base,avatar;
   do{
    owner=crypto.randomUUID();base='MieMie-Room-'+owner;avatar=base+'.png';
   }while(context().characters.some(ch=>ch.avatar===avatar));
   // TT treats preserved_name as a replace request, even on first import.
   // Its new-card path derives the file name from the title. Use our local
   // identifier there and set the display title only after verifying ownership.
   ref={owner,avatar,chatId,...(tt?{pendingTitle:true}:{})};
   await store.put(key,ref);
   if(!current())throw Error('已退出房间');
   const data={name:tt?base:map.card.data.name,description:'',first_mes:'',personality:'',scenario:'',mes_example:'',
    creator_notes:'联机大厅 · 房间专属对话',extensions:{miemie_guest_room:{id:map.roomId,owner}}};
   const file={spec:'chara_card_v2',spec_version:'2.0',data,chat:chatId};
   const form=new host.FormData();
   form.set('file_type','json');
   if(!tt)form.set('preserved_name',avatar);
   form.set('avatar',new host.Blob([JSON.stringify(file)],{type:'application/json'}),base+'.json');
   const result=await (await request('/api/characters/import',form)).json();
   if(result.file_name!==base&&result.file_name!==avatar)throw Error('酒馆没有确认房间专属卡，未写入其他角色。');
   card=result.character??await (await request('/api/characters/get',{avatar_url:avatar})).json();
   if(!owns(card,map.roomId,ref))throw Error('房间专属卡标识不匹配，未写入其他角色。');
  }
  if(!current())throw Error('已退出房间');
  if(ref.pendingTitle){
   const name=map.card.data.name;
   // A lost response is recoverable without a second import or overwriting a
   // title that has since been edited by the owner of this local character.
   if(card.name===ref.avatar.slice(0,-4)&&card.name!==name){
    await request('/api/characters/merge-attributes',{avatar:ref.avatar,name,data:{name}});
   }
   delete ref.pendingTitle;
   await store.put(key,ref);
   if(!current())throw Error('已退出房间');
  }
  if(map.avatar&&!ref.hasPortrait){
   const image=new host.FormData();
   image.set('avatar_url',ref.avatar);
   image.set('avatar',new host.Blob([fromBase64(map.avatar)],{type:'image/png'}),ref.avatar);
   await request('/api/characters/edit-avatar',image);
   ref.hasPortrait=true;
   await store.put(key,ref);
  }
  // getOneCharacter only replaces existing entries. A new native character
  // needs the host's own registry refresh once, never on ordinary map updates.
  if(current()&&!context().characters.some(ch=>ch.avatar===ref.avatar))await context().getCharacters();
  if(!current())throw Error('已退出房间');
  const local=context().characters.find(ch=>ch.avatar===ref.avatar);
  if(local?.data?.extensions&&!local.shallow&&!owns(local,map.roomId,ref))throw Error('房间专属卡的归属发生变化，已保留原角色和聊天。');
  if(!local)throw Error('酒馆尚未载入房间专属卡，请重试同步。');
  return {avatar:ref.avatar,chatId:ref.chatId,owner:ref.owner};
 }
 function ensure(map,current){
  if(!pending.has(map.roomId)){
   const task=create(map,current).finally(()=>pending.delete(map.roomId));
   pending.set(map.roomId,task);
  }
  return pending.get(map.roomId);
 }
 async function remove(roomId){
  await pending.get(roomId)?.catch(()=>{});
  const ref=await store.get('carrier:'+roomId);
  if(!ref)return;
  const {avatar}=ref;
  if(context().characters[context().characterId]?.avatar===avatar)return;
  const listed=await (await request('/api/characters/chats',{avatar_url:avatar,simple:true})).json();
  // A user-created conversation makes this card non-disposable.
  if(!listed||typeof listed!=='object'||Object.keys(listed).length)return;
  let card;
  try{card=await (await request('/api/characters/get',{avatar_url:avatar})).json();}
  catch(error){if(error.status===404)return;throw error;}
  if(!owns(card,roomId,ref)||context().characters[context().characterId]?.avatar===avatar)return;
  await request('/api/characters/delete',{avatar_url:avatar,delete_chats:false});
  await context().getCharacters();
 }
 return {ensure,remove};
}
