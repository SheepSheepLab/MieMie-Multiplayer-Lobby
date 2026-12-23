// Local presentation state: never changes room state or reveals hidden actions.
export function turnState(view,myId,connected,isHost){
 const mine=view?.players.find(p=>p?.id===myId),submitted=view?.actions.some(a=>a.playerId===myId);
 if(!view)return {attention:false,label:'尚未加入房间',canAct:false};
 if(!connected)return {attention:false,label:'连接中 · 等待恢复',canAct:false};
 if(view.vote)return {attention:!view.vote.yes.includes(myId)&&view.vote.voters.includes(myId),label:'队伍正在投票',canAct:false};
 if(view.operation==='branch'||view.branchPending)return {attention:false,label:'队伍正在打开联机分支',canAct:false};
 if(view.operation==='reroll')return {attention:false,label:'正在重 Roll 上轮剧情',canAct:false};
 if(view.mapsReady===false&&view.map&&view.phase!=='lobby')return {attention:false,label:'等待地图同步',canAct:false};
 const canAct=!!mine&&!submitted&&((view.phase==='host-action'&&isHost)||(view.phase==='actions'&&!isHost));
 if(canAct)return {attention:true,label:'轮到你行动',canAct:true};
 if(view.hostChatPaused&&['ready','error'].includes(view.phase))
  return {attention:false,label:isHost?'返回联机聊天后继续':'等待房主返回联机聊天',canAct:false};
 if(isHost&&view.phase==='error')return {attention:true,label:'需要重试生成',canAct:false};
 return {attention:false,canAct:false,label:({lobby:'等待队伍集结','host-action':'等待房主先行动',actions:submitted?'行动已锁定 · 等待队友':'等待队友行动',ready:'行动已锁定 · 即将自动生成',generating:'剧情正在生成',error:'等待房主重试',ended:'联机已结束'})[view.phase]||'等待下一回合'};
}
export function teamChatMessageKey({playerId,id}){return `${playerId}:${id}`;}
export function createActivityTracker(storage){
 // One local read position per room. Never put chat text or read receipts in a room snapshot.
 const key=id=>'mm-lobby-chat-read-v1:'+id, fallback=new Map();
 let roomId=null,reader,epoch,readThrough,storyVersion=null,chatState;
 function load(id){
  if(fallback.has(id))return fallback.get(id);
  try{return JSON.parse(storage?.getItem(key(id))??'null');}catch{return null;}
 }
 function remember(id,position){
  if(storage)try{
   storage.setItem(key(id),JSON.stringify(position));
   fallback.delete(id);return;
  }catch{/* A full or unavailable store must not block chat. */}
  fallback.set(id,position);
 }
 function forget(id){
  if(id===roomId){readThrough=undefined;chatState=undefined;}
  fallback.delete(id);
  try{storage?.removeItem(key(id));}catch{/* Read positions are optional. */}
 }
 function update(view,myId,{chatOpen=false,actionOpen=false}={}){
  if(!view){roomId=null;reader=epoch=readThrough=chatState=undefined;storyVersion=null;return {chatUnread:0,storyUnread:false};}
  if(roomId!==view.id||reader!==myId||epoch!==view.chatEpoch){
   if(roomId!==view.id||reader!==myId)storyVersion=null;
   roomId=view.id;reader=myId;epoch=view.chatEpoch;chatState=undefined;
   const saved=load(roomId);
   if(saved&&saved.epoch!==epoch)forget(roomId);
   // Leaving before the game starts frees the seat. Rejoining it can assign
   // this local guest a new ID. In play, a takeover only sees its own slice.
   const rejoined=saved?.lobby&&saved.reader!==myId&&view.phase==='lobby'&&!view.players.some(p=>p?.id===saved.reader);
   readThrough=saved&&saved.epoch===epoch&&(saved.reader===myId||rejoined)?saved.message:undefined;
   // Starting play locks this new seat ID even if chat stays closed.
   if(rejoined&&readThrough)remember(roomId,{reader,epoch,message:readThrough,lobby:true});
  }
  const chat=view.chat,length=chat.length,tail=chat.at(-1);
  // Chat is append-only until it is cleared. Match sender and message ID,
  // never a timestamp or a position in another player's history.
  if(chatState?.chat!==chat||chatState.length!==length||chatState.tail!==tail||chatOpen&&!chatState.open){
   let unread=0;
   if(chatOpen&&tail){
    const message=teamChatMessageKey(tail);
    if(message!==readThrough){
     readThrough=message;
     remember(roomId,{reader,epoch,message,lobby:view.phase==='lobby'});
    }
   }else{
    for(let i=length-1;i>=0;i--){
     const message=chat[i];
     if(readThrough&&teamChatMessageKey(message)===readThrough)break;
     if(message.playerId!==myId)unread++;
    }
   }
   chatState={chat,length,tail,open:chatOpen,unread};
  }
  const last=view.results.at(-1),latest=last?JSON.stringify([last.id??last.round,last.variant??0,view.branch?.id]):null;
  if(actionOpen)storyVersion=latest;
  return {chatUnread:chatState.unread,storyUnread:!!latest&&latest!==storyVersion};
 }
 return {update,forget};
}
