import {createMapMeter} from './map-meter.mjs';
import {classifyFailure,providerFields,providerFailure} from './generation-errors.mjs';
import {replySummary} from './generation-diagnostics.mjs';
import {writeFiles,readFiles,serveFileWindow} from './resource-files.mjs';
import {sendAssetWindow,assembleRoomAssets} from './room-assets.mjs';
import {roomInventory} from './sync-resources.mjs';
import {roomLibrary,answerPresence,checkPresence} from './room-library.mjs';
import {Room,uuid,chatMessageText} from './room.mjs';
import {prepareActionSegments,privateActionMode} from './action-segments.mjs';
import {createGuestResume} from './guest-resume.mjs';
import {connectWithRelay} from './ice.mjs';
import {identity,inviteFor,openPeer,listen,connect,secret,parseInvite} from './transport.mjs';
import {allocatePeer,peerIdFor,listenShort,connectShort} from './short-transport.mjs';
import {parseShort,fingerprint,passwordKey,nonce} from './short-auth.mjs';
import {createRoundProcessors} from './round-processors.mjs';
import {generationReply,splitReply} from './context.mjs';
import {createLobbyExtensionApi} from './extension-api.mjs';
import {createScriptSync,scriptSyncProtocol} from './script-sync.mjs';
import {attachmentPath,createSharedAttachments,isNativeFloorAudio,isNativeFloorImage,usesScopedNativeImage,MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES} from './shared-attachments.mjs';
import {sharedRoomMap,validateRoomMap,decodeRoomMap,describeRoomMap,encodeRoomMap,MAP_CHUNK_SIZE,MAP_CHUNK_WINDOW,roomMapAssets,validateMapDescriptor} from './room-map.mjs';
import {gameProtocol, refreshGameTable, changeGameTable, gameTableView} from './games/table.mjs';
const guestTokenPrefix='mm-lobby-guest-token-v2:';
const hostFingerprintPrefix='mm-lobby-host-fingerprint-v2:';
const returnToChat='请返回联机房间绑定的酒馆聊天';
const mapFirstChunkMs=60000;
const mapIdleMs=30000;
const hostMapKey=(id,hash)=>'host:'+id+(hash?':'+hash:'');
const mapProgress=sync=>Math.min(100,Math.floor((sync.receivedBytes!==undefined?sync.receivedBytes/sync.descriptor.bytes:sync.parts.length/sync.total)*100));
const maxJsonFrameBytes=16300;
const countdownDuration=15000;
const frameEncoder=new TextEncoder();
const nativeSource='tavern-native';
const isRoundCommand=type=>['action','propose-vote','cast-vote'].includes(type);
const resultKey=result=>result.id+':'+(result.variant??0)+':'+(result.displayRevision??0);
const transcriptKey=result=>resultKey(result)+':'+(result.moneyRevision??0);
const afterCommit=(value,apply)=>value?.then?value.then(apply):apply(value);
const awaitingMap=Symbol('awaiting the guest map receipt');
const needsMapReceipt=type=>type==='ready'||type==='action';
function publicStory(message,privateStatus) {
 if(typeof message!=='string')return null;
 const text=message.replace(/<user[0-3]>\s*<status>[\s\S]*?<\/status>\s*<\/user[0-3]>/gi,'')
  .replace(/<status>[\s\S]*?<\/status>/gi,'').trim();
 if(/<\/?(?:user\d|status)(?=[\s/>])/i.test(text)||privateStatus&&text===message.trim())return null;
 return text||null;
}
export class Controller {
 constructor(storage,adapter,notify=()=>{},transport={identity,openPeer,allocatePeer},session){
  Object.assign(this,{storage,adapter,notify,transport,connections:new Map(),waiting:new Set(),requests:new Map(),pending:[],
   teamChatReceipts:new Map(),chessInterruptedConnections:new Set(),
   resultStreams:new WeakSet(),resultFrames:new WeakMap(),
   guestResume:createGuestResume(session),hostChatPaused:false,mode:'none',view:null,connected:false,closed:true,config:{},epoch:0,actionError:'',chatError:''});
  this.meter=createMapMeter(this);
  this.diagnostics=[];
  this.library=roomLibrary(storage,adapter.mapStore);this.presence=new Map();
  this.processors=createRoundProcessors(()=>{if(this.room)this.broadcast();});
  this.extensions=createLobbyExtensionApi(this);
  this.scriptSync=createScriptSync(this);
  this.attachments=createSharedAttachments({
   store:{get:key=>this.adapter.mapStore.get(key),
    saveAttachment:(roomId,hash,bytes)=>this.adapter.mapStore.saveAttachment
     ?this.adapter.mapStore.saveAttachment(roomId,hash,bytes):this.adapter.mapStore.put('attachment:'+roomId+':'+hash,bytes)},
   view:()=>this.view,
   connection:()=>!this.view?.map||this.mapSync?.state==='ready'&&this.mapSync.sent&&this.mapSync.descriptor.hash===this.view.map.hash
    ?this.seatedConnection:null,
   changed:()=>this.emit(),
  });
 }
 mapProgressChanged(){
  this.meter.publish();
  this.notify(this,'map-progress');
 }
 emit(reason){
  if(!reason&&this.mode==='guest'&&this.mapSync)this.meter.publish();
  this.notify(this,reason);if(reason!=='game')queueMicrotask(()=>this.extensions.notify());}
 getHostResume(){return this.library.currentHost();}
 namespace(){return JSON.stringify([this.config.host||'0.peerjs.com',this.config.port||443,this.config.path||'/']);}
 commitRoom(room,change,signal,inventory,attachment){
  const writer=this.hostPersistence;
  if(!writer)return change();
  if(writer.suspending)return Promise.reject(Error('正在离开联机房间'));
  const current=()=>this.room===room&&this.hostPersistence===writer&&!writer.abort.signal.aborted;
  const result=writer.tail.then(async()=>{
   if(!current())throw Error('联机房间已切换');
   signal?.throwIfAborted();
   const staged=room.stage(change);
   if(staged.state.revision!==room.state.revision){
    const {key,invite,protocol,roomCode,config:network}=this;
    await this.library.saveHost({state:staged.state,restoredGuests:staged.restoredGuests,key,invite,protocol,roomCode,network},
     writer.revision,signal??writer.abort.signal,inventory,attachment);
    if(!current())throw Error('联机房间已切换');
    writer.revision=staged.state.revision;
    room.state=staged.state;room.restoredGuests=staged.restoredGuests;
   }
   return staged.value;
  });
  writer.tail=result.catch(()=>{});
  return result;
 }
 reportPersistenceError(result){
  const room=this.room;
  if(result?.then)void result.catch(error=>{
   if(this.room===room&&!this.closed){this.error=error.message;this.emit();}
  });
 }
 async host(profile,title,restore=false,actionVisibility='public',access={}){
  this.close();this.closed=false;this.mode='host';this.error='';this.roomCode=null;
  const abort=this.hostStartup=new AbortController();
  this.emit();
  const epoch=this.epoch,current=()=>!this.closed&&this.epoch===epoch;let peer,stagedMapKey,createdChat,readyForGuests,committedMap=false;
  try{
   let room,key,invite,protocol,roomCode=null,mapWire=null,inventory=null,scripts=[];
   let network=this.config,previousRevision=null;
   if(restore){
    const saved=await this.library.host(access.roomId);
    if(!current())return;
    if(!saved)throw Error('没有可恢复的房间');
    if(saved.state.phase==='ended')throw Error('这个房间已经结束');
    previousRevision=saved.state.revision;
    room=Room.restore(saved.state,saved.restoredGuests);
    ({key,invite}=saved);
    protocol=saved.protocol;roomCode=saved.roomCode;network=saved.network??network;
    const descriptor=room.state.mapDescriptor;
    if(descriptor){
     mapWire=await this.adapter.mapStore.get(hostMapKey(room.state.id,descriptor.hash));
     if(!current())return;
     if(mapWire?.descriptor.hash!==descriptor.hash)throw Error('本地地图存档已丢失，请重新建房');
     const storedMap=await this.readSavedMap(room.state.id,mapWire);
     if(!current())return;
     if(storedMap.roomId!==room.state.id)throw Error('本地地图与房间存档不匹配');
     if(room.state.chatRef)this.adapter.resetRoomCard?.(room.state.id,room.state.chatRef,storedMap);
     inventory=await this.readInventory(room.state.id);
     if(!current())return;
    }
    peer=await this.transport.openPeer(key.peerId,network,abort.signal);
   }
   else{
    let chat=this.adapter.hostChat();
    protocol=access.mode==='long'?'legacy':'short';if(protocol==='legacy'&&access.password)throw Error('密码功能需要 6 位房间号模式');key=await this.transport.identity();if(!current())return;
    room=Room.create(profile,secret(),title,actionVisibility,access.scene);
    if(protocol==='short'){
     if(access.password){const salt=nonce();key.password={salt,key:await passwordKey(access.password,salt)};if(!current())return;}
     const allocated=await this.transport.allocatePeer(this.config,undefined,undefined,abort.signal);peer=allocated.peer;if(!current()){peer.destroy();return;}
     roomCode=allocated.code;key.peerId=peerIdFor(roomCode);invite=`MM3.${roomCode}.${await fingerprint(key.publicKey)}`;
    }else{invite=await inviteFor(key);if(!current())return;peer=await this.transport.openPeer(key.peerId,this.config,abort.signal);}
    if(!current()){peer?.destroy();return;}
    if(chat.chatRef&&!this.adapter.matchesChat(chat))throw Error(returnToChat);
    if(chat.chatRef&&this.adapter.createHostChat){
     room.state.originChat={...chat.chatRef};
     const origin=chat.chatRef;
     const ref=await this.adapter.createHostChat(room.state.id,origin,current);
     createdChat={id:room.state.id,origin,ref};
     if(!current())return;
     chat=this.adapter.hostChat();
    }
    Object.assign(room.state,chat);
    if(chat.chatRef){
     this.mapDirty=false;
     const map=await this.adapter.captureRoomMap(room.state.id,chat.chatRef);
     if(!current())return;
     scripts=this.adapter.currentScripts?.(map)??[];
     mapWire=await this.buildMap(map);
     mapWire.descriptor.resources=describeRoomMap(map);
     inventory=await this.updateInventory(sharedRoomMap(map));
     if(!current())return;
     if(!this.adapter.matchesChat(chat))throw Error(returnToChat);
     stagedMapKey=hostMapKey(room.state.id,mapWire.descriptor.hash);
     await this.adapter.mapStore.put(stagedMapKey,mapWire);
     if(!current())return;
     room.state.mapDescriptor=mapWire.descriptor;
    }

   }
   if(!current()){peer?.destroy();return;}
   // The saved peer ID is already discoverable. Accept handshakes immediately,
   // but don't welcome guests into a room until its chat and save are ready.
   const ready=new Promise(resolve=>{readyForGuests=resolve;});
   const cancelOpening=()=>{readyForGuests(false);peer.destroy();};
   abort.signal.addEventListener('abort',cancelOpening,{once:true});
   (protocol==='short'?listenShort:listen)(peer,key,{ready,presence:m=>answerPresence(m,room.state.id,current()&&this.room===room&&room.state.phase!=='ended'&&this.adapter.matchesChat?.(room.state)!==false,key),
    heartbeat:conn=>{
     if(!current()||!this.connections.has(conn)||!this.canReadRoomMap()||this.mapDirty||this.mapTask)return;
     try{
      if(this.adapter.roomRulesChanged?.())this.scheduleMapRefresh();
     }catch(error){console.warn('[咩咩联机大厅] 无法确认房间正则变化',error.message);}
    },
    publicAction:(conn,message)=>current()&&this.acceptsPublicActionBody(conn,message),
    privateAction:(conn,message)=>current()&&this.acceptsPrivateActionBody(conn,message),
    teamChat:conn=>current()&&this.acceptsTeamChatBody(conn),connected:c=>{
    if(!current()){c.close();return;}
    c.on('iceStateChanged',state=>{if(current())this.updateChessConnection(c,state);});
    this.waiting.add(c);c.send(this.seatSnapshot());
   },message:(c,m)=>{if(current())return this.receive(c,m);},closed:c=>{
    if(!current()||this.room!==room)return;
    this.attachments.releaseSender(c);
    this.chessInterruptedConnections.delete(c);
    this.scriptSync.disconnected(c);
    const id=this.connections.get(c);
    this.connections.delete(c);this.waiting.delete(c);this.pending=this.pending.filter(p=>p.conn!==c);
    if(id)void Promise.resolve(this.commitRoom(room,()=>{
     if(!Array.from(this.connections.values()).includes(id)&&room.state.players.some(p=>p?.id===id))room.disconnect(id);
    })).then(()=>{if(current())this.broadcast();},error=>{if(current()){this.error=error.message;this.emit();}});
   }});
   if(restore&&room.state.chatRef&&this.adapter.openLinkedChat){
    await this.adapter.openLinkedChat(room.state,current);
    if(!current())return;
   }
   if(restore&&room.state.nativePrepared&&this.adapter.readPreparedNative){
    // Open the linked chat first so a saved extension edit can be verified
    // against its own live floor, never the previously active solo chat.
    const prepared=room.state.nativePrepared;
    const confirmed=await this.adapter.readPreparedNative(room.state,prepared,current);
    if(!current())return;
    if(confirmed)room.confirmNative(prepared.attempt);
   }
   if(this.library.durable){
    await this.library.saveHost({state:room.state,restoredGuests:room.restoredGuests,key,invite,protocol,roomCode,network},previousRevision,abort.signal);
    committedMap=true;
    if(!current()){peer?.destroy();return;}
    this.hostPersistence={room,abort,revision:room.state.revision,tail:Promise.resolve()};
   }
   Object.assign(this,{room,key,invite,protocol,roomCode,peer,config:network,mapWire,inventory,installedPlayers:new WeakSet(),chatStreams:new WeakSet(),
    chatSnapshotSent:new WeakSet(),votePeers:new WeakSet(),privateActionPeers:new WeakSet(),branchAcks:new WeakMap(),branchFloors:[],scripts,
    attachmentPeers:new WeakSet(),attachmentReceipts:new WeakMap(),floorReceipts:new WeakMap(),nativePending:new Map(),
    gamePeers:new WeakSet(),gameFrames:new WeakMap(),gameRestoring:restore});
   this.hostChatPaused=!!room.state.binding&&this.adapter.matchesChat?.(room.state)===false;
   this.myId=room.state.players[0].id;committedMap=true;
   abort.signal.removeEventListener('abort',cancelOpening);
   readyForGuests(true);
   const restoreSignal=()=>{
    if(!current())return;
    this.connected=false;this.broadcast();clearTimeout(this.retry);
    this.retry=setTimeout(()=>{if(current()&&!peer.destroyed&&peer.disconnected)peer.reconnect();},1000);
   };
   peer.on('disconnected',restoreSignal);
   peer.on('open',()=>{if(current()){clearTimeout(this.retry);this.retry=null;this.connected=true;this.error='';this.broadcast();}});
   peer.on('error',e=>{
    // This peer only accepts incoming connections. A late reply to a departed
    // probe can expire without a connection ID. Seat loss is tracked by closed().
    if(!current()||e.type==='peer-unavailable')return;
    this.error=e.type==='unavailable-id'?'房间号被占用，不能冒充原房间恢复；请新建房间':e.message;
    this.emit();
   });
   if(peer.disconnected)restoreSignal();else{this.connected=true;this.broadcast();}
   if(restore&&mapWire&&this.adapter.resetRoomCard)this.reportPersistenceError(this.refreshRoomMap());
  }catch(e){peer?.destroy();if(!current())return;this.close();this.error=e.message;this.emit();throw e;}
  finally{
   readyForGuests?.(false);
   if(!committedMap){
    peer?.destroy();
    if(stagedMapKey)await this.adapter.mapStore.remove(stagedMapKey);
    if(createdChat){
     const {id,origin,ref}=createdChat;
     if(this.adapter.matchesChat({chatRef:ref}))await this.adapter.openLinkedChat({chatRef:origin},()=>this.closed||current());
     await this.adapter.deleteRoomChats(id,ref);
     await this.adapter.mapStore.remove('inventory:'+id);
    }
   }
  }
 }

 async join(invite,profile,seat,access={}){
  this.close();this.error='';this.invite=invite.trim();this.protocol=this.invite.startsWith('MM1.')?'legacy':'short';this.profile=profile;this.seat=seat;this.access={password:access.password||''};this.expectedRoom=access.roomId||null;
  this.retryRevokedJoin=!this.expectedRoom;
  if(this.protocol==='short'){const info=parseShort(this.invite);this.roomCode=info.code;this.pinKey=hostFingerprintPrefix+this.namespace()+':'+info.code;const pin=this.storage.getItem(this.pinKey);this.access.fingerprint=info.fingerprint||pin||undefined;}
  else{parseInvite(this.invite);if(access.password)throw Error('旧版邀请码不支持密码');this.roomCode=null;}
  this.closed=false;this.mode='guest';await this.reconnect();
 }
 readGuestToken(key){
  this.guestTokenKey=key;
  this.token=this.storage.getItem(key)||secret();
  this.storage.setItem(key,this.token);
 }
 get waitingForHost(){return !!this.view&&this.retryFailure?.code==='peer-unavailable';}
 scheduleReconnect(){
  if(this.closed||this.leaving||this.mode!=='guest'||this.retry!=null)return;
  const epoch=this.epoch;
  const delay=this.retryDelay??1500;
  this.retryDelay=Math.min(delay*2,8000);
  this.retry=setTimeout(()=>{if(this.epoch===epoch)this.resumeConnection();},delay);
 }
 resumeConnection(){
  // Online/foreground events may bring forward a pending retry, never replace
  // a live connection or an in-flight attempt (including a slow handshake).
  if(this.mode!=='guest'||this.closed||this.leaving||this.connected||this.retry==null)return;
  void this.reconnect().catch(()=>{});
 }
 async reconnect(standby){
  if(this.mode!=='guest'||this.closed||this.leaving){standby?.peer.destroy();return;}
  // A click may bring forward a scheduled attempt. Once one is running,
  // never discard a live offer, verified channel or pending seat snapshot.
  if(!standby&&this.view&&(this.connected||this.retryStage))return;
  const epoch=++this.epoch;
  const replaced=standby&&this.seatedConnection;
  if(replaced)this.scriptSync.disconnected(replaced);
  if(this.error===this.retryFailure?.message)this.error='';
  this.retryFailure=null;
  this.retryStage=this.view?(standby?'seating':'signaling'):null;
  clearTimeout(this.retry);this.retry=null;this.seatedConnection=null;
  this.connection?.close();this.peer?.destroy();this.connected=false;
  if(!standby||replaced){
   this.gameRequest?.finish();this.gameRequest=null;this.gameError='';
   this.attachments.reset();
   this.scriptSync.restart();
   if(this.mapSync?.state!=='installing')this.resetMapSync();
   this.emit();
  }
  this.guestStartup?.abort();
  const opening=this.guestStartup=new AbortController();
  let initialSeats,sendJoin,timer,sent=false,disconnected=false;
  try{const p=standby?.peer??await this.transport.openPeer(undefined,this.config,opening.signal);if(this.closed||this.epoch!==epoch){p.destroy();return;}this.peer=p;
   if(this.view&&!standby){this.retryStage='connecting';this.emit();}
   if(this.protocol==='legacy')this.readGuestToken(guestTokenPrefix+'invite:'+this.invite);
   const recovery={
    seated:()=>this.epoch===epoch&&!disconnected&&!this.leaving&&this.connected&&!!this.seatedConnection,
    open:signal=>this.transport.openPeer(undefined,this.config,signal),
    adopt:route=>{
     if(this.epoch!==epoch||disconnected){route.peer.destroy();return;}
     void this.reconnect(route).catch(()=>{});
    },
   };
   const callbacks={signal:opening.signal,channel:standby?.channel,liveRecovery:recovery,
    recovery:this.expectedRoom&&!standby?recovery:undefined,message:m=>{
    if(this.epoch!==epoch||disconnected)return;
    if(m.type==='seats'&&(!sent||this.resend&&m.accepting===false)){
     initialSeats=m;sent=false;sendJoin?.();
     if(this.epoch!==epoch)return;
    }
    this.guestReceive(m);
   },closed:()=>{
    if(this.epoch!==epoch||disconnected)return;
    disconnected=true;clearTimeout(timer);
    this.gameRequest?.finish();this.gameRequest=null;
    this.connected=false;this.seatedConnection=null;this.retryStage=null;
    this.scriptSync.disconnected(this.connection);
    this.scheduleReconnect();this.emit();
   },authenticated:fp=>{if(this.epoch!==epoch)return;this.storage.setItem(this.pinKey,fp);this.readGuestToken(guestTokenPrefix+'short:'+this.namespace()+':'+fp);}};
   const connection=await connectWithRelay(p,()=>this.protocol==='short'?connectShort(p,this.invite,this.access,callbacks):connect(p,this.invite,callbacks),previous=>{
    callbacks.channel=undefined;callbacks.replaces=previous;
    if(this.view)this.retryStage='relay';
    else this.error='正在尝试通过 TURN 中继重新连接…';
    this.emit();
   });
   if(this.closed||this.epoch!==epoch||disconnected){connection.close();return;}
   this.connection=connection;this.retryFailure=null;this.error='';this.resend=true;
   if(this.view)this.retryStage='seating';
   sendJoin=()=>{
    if(sent||disconnected||this.epoch!==epoch||!connection.open)return;
    clearTimeout(timer);
    if(this.expectedRoom&&initialSeats?.roomId&&initialSeats.roomId!==this.expectedRoom){
     this.close();this.error='原房间已变更，请确认新的邀请';this.emit();return;
    }
    if(initialSeats?.phase==='ended'){
     this.forgetGuestRoom();this.close();this.error='房主已结束联机，本地资源已保留';this.emit();return;
    }
    if(this.expectedRoom&&initialSeats?.accepting===false){
     // Stay on the authenticated channel. Returning to the linked chat
     // broadcasts a new seat snapshot to waiting guests.
     this.connected=false;if(this.view)this.retryStage='waiting';
     this.error='房主暂时离开，返回原对话后将自动重连。';return;
    }
    sent=true;this.error='';if(this.view)this.retryStage='seating';
    const request={type:'join',expectedRoom:this.expectedRoom,profile:this.profile,token:this.token,mapProtocol:1,mapSyncVersion:2,mapMeter:1,roomIsolation:1,resourceFiles:1,chatStream:1,resultStream:1,voteProtocol:1,collaborationProtocol:1,scriptSyncProtocol,scriptSyncRecipients:1,mixedActions:1,privateActions:1,gameProtocol};
    // Hosts before 0.6.1 still require a seat hint from their authenticated snapshot.
    if(!initialSeats?.autoSeat){
     const first=initialSeats?.seats?.findIndex((slot,index)=>index>0&&!slot);
     request.seat=this.seat??(first>0?first:1);
    }
    connection.send(request);
   };
   if(initialSeats)sendJoin();
   else timer=setTimeout(sendJoin,800);
   this.emit();
  }catch(e){
   if(this.epoch!==epoch)return;
   this.retryStage=null;
   if(e.fatal)this.close();
   else{this.peer?.destroy();this.scheduleReconnect();}
   this.retryFailure=e;
   this.error=this.waitingForHost?'':e.message;this.emit();throw e;
  }
 }
 resumeGuest(password){
  const saved=this.guestResume.get();
  if(!saved)throw Error('没有可继续的来宾房间');
  if(saved.needsPassword&&!password)throw Error('请输入原房间的密码');
  this.config=saved.network??{};
  return this.join(saved.invite,saved.profile,saved.seat,{password,roomId:saved.roomId});
 }
 rememberGuest(){
  const seat=this.view.players.findIndex(p=>p?.id===this.myId);
  if(seat<1||this.leaving)return;
  const invite=this.protocol==='short'?`MM3.${this.roomCode}.${this.access.fingerprint}`:this.invite;
  const saved={invite,roomId:this.view.id,seat,profile:this.profile,network:this.config,needsPassword:!!this.access.passwordKey};
  this.guestResume.set(saved);
  this.library.remember({...saved,tokenKey:this.guestTokenKey,id:this.view.id,title:this.view.title,role:'guest',ended:this.view.phase==='ended'});
 }
 guestReceive(m){
  if(this.leaving){
   if(m.requestId===this.leaving.requestId&&['ack','error'].includes(m.type))this.leaving.finish();
   return;
  }
  if(m.type==='map-meters')return this.meter.onSnapshot(m);
  if(this.scriptSync.receiveGuest(m))return;
  if(m.type==='kicked'){
   if(this.guestTokenKey&&this.storage.getItem(this.guestTokenKey)===this.token)this.storage.removeItem(this.guestTokenKey);
   this.forgetGuestRoom();
   if(this.retryRevokedJoin&&!this.view){
    this.retryRevokedJoin=false;
    this.error='旧凭据已失效，正在重新申请入房…';
    void this.reconnect().catch(()=>{});
   }else{
    this.close();
    this.error='你已被房主移出。可重新输入房间号与密码加入。';
    this.emit();
   }
   return;
  }
  if(m.type==='game-state'){
   if(this.view?.id!==m.roomId||this.view.gameProtocol!==gameProtocol)return;
   if(!Number.isSafeInteger(m.revision)||m.revision<(this.gameRevision??0))return;
   this.gameRevision=m.revision;
   this.gameView=m.table;
   if(this.gameView&&Number.isFinite(m.now)){
    const now=Date.now();
    for(const seat of this.gameView.seats){
     if(seat?.offlineUntil!=null)seat.offlineUntil=now+Math.max(0,seat.offlineUntil-m.now);
    }
    const pending=this.gameView.match?.pending;
    if(Number.isFinite(pending?.until))pending.until=now+Math.max(0,pending.until-m.now);
    if(Number.isFinite(this.gameView.turnDeadline))this.gameView.turnDeadline=now+this.gameView.turnDeadline-m.now;
    const chessClock=this.gameView.chessClock;
    if(Number.isFinite(chessClock?.freeUntil))chessClock.freeUntil=now+chessClock.freeUntil-m.now;
   }
   this.emit('game');
   return;
  }
  if(this.gameRequest&&this.gameRequest.id===m.requestId&&['ack','error'].includes(m.type)){
   const request=this.gameRequest;
   this.gameRequest=null;
   if(m.type==='error')this.gameError=m.message;
   else if(request.slow)this.gameError='';
   request.finish();
   this.emit('game');
   return;
  }
  if(m.type==='ack'||m.type==='error'){
   const requestType=this.requests.get(m.requestId)?.type;
   const chat=requestType==='chat';
   this.requests.delete(m.requestId);
   const receipt=this.actionReceipt;
   if(receipt?.request.requestId===m.requestId){
    this.finishAction(m.type==='ack'&&this.view?.id===receipt.roomId
      &&this.myId===receipt.playerId&&this.view.round===receipt.request.round);
   }
   const teamChat=this.teamChatReceipts.get(m.requestId);
   if(teamChat)this.finishTeamChat(m.requestId,m.type==='ack'&&this.currentTeamChat(teamChat));
   if(m.type==='error'){
    if(!m.requestId&&this.retryStage==='seating')this.retryStage=null;
    if(chat)this.chatError=m.message;
    else if(isRoundCommand(requestType))this.actionError=m.message;
    else this.error=m.message;
   }
   this.emit(chat?'chat':undefined);
   return;
  }
  if(m.type==='state'){
   if(this.expectedRoom&&m.view.id!==this.expectedRoom){
    this.forgetGuestRoom();this.close();this.error='原房间已变更，请确认新的邀请';this.emit();return;
   }
   this.error='';
   this.retryRevokedJoin=false;
   this.retryDelay=undefined;
   this.retryStage=null;
   this.seatedConnection=this.connection;
   if(this.connection?.open)this.connected=true;
   if(!this.view||m.view.id!==this.view.id||m.view.revision>=this.view.revision){
    const sameRoom=this.view?.id===m.view.id;
    if(!sameRoom||m.view.round!==this.view.round||m.view.phase!==this.view.phase)this.actionError='';
    if(!Array.isArray(m.view.results)){
     if(!sameRoom||this.myId!==m.myId)return;
     m.view.results=this.view.results;
    }
    const keepChat=sameRoom&&this.myId===m.myId&&(this.chatRevision>m.view.revision||!Array.isArray(m.view.chat)&&m.view.chatEpoch===this.view.chatEpoch);
    if(keepChat){
     m.view.chat=this.view.chat;
     m.view.chatEpoch=this.view.chatEpoch;
    }else{
     m.view.chat??=[];
     this.chatRevision=m.view.revision;
    }
    if(sameRoom&&this.view.map?.hash!==m.view.map?.hash)this.attachments.pauseReceiving();
    // Commands belong to the seat that issued them, even between reconnect and join.
    if(this.view&&(!sameRoom||this.myId!==m.myId))this.requests.clear();
    if(m.view.map&&m.view.mapMeters)m.view.mapMeters=this.meter.roster(m.view.mapMeters,m.view.map);
    this.view=m.view;this.myId=m.myId;
    this.view.startAt=m.view.startInMs==null?null:Date.now()+Math.max(0,m.view.startInMs);
    this.reconcileAction();
    this.reconcileTeamChat();
    this.scriptSync.syncView();
   }
   if(this.view.phase==='ended'){
    this.rememberGuest();this.forgetGuestRoom();this.close();this.error='房主已结束联机，本地资源已保留';
   }else{
    this.expectedRoom=this.view.id;
    if(this.resend){
     this.resend=false;this.rememberGuest();
     // Restore independent messages after seat/epoch reconciliation, even
     // if the new map still needs a download or player consent.
     this.resendRequests(type=>!this.view.map||!needsMapReceipt(type));
    }
    if(this.view.map&&this.connection?.open){
     if(this.mapSync?.descriptor?.hash!==this.view.map.hash){
      if(this.mapSync?.state!=='installing')this.prepareRoomMap();
     }
     else if(this.mapSync.state==='ready'&&!this.mapSync.sent){
      this.mapSync.sent=true;this.connection.send({type:'map-ready',hash:this.view.map.hash});this.resendRequests(needsMapReceipt);
      this.scriptSync.mapReady();
     }
    }
    void this.attachments.pump();
   }
  }
  else if(m.type==='chat-update'){
   if(!this.view||m.roomId!==this.view.id||m.revision<=this.chatRevision||m.chatEpoch<this.view.chatEpoch)return;
   const sameEpoch=m.chatEpoch===this.view.chatEpoch;
   const chat=sameEpoch?this.view.chat:[];
   this.chatRevision=m.revision;
   this.view={...this.view,chatEpoch:m.chatEpoch,chat:m.message?[...chat,m.message]:[]};
   // The host publishes this update after committing the message. Match only
   // the new row here, without scanning the entire team history per message.
   if(!sameEpoch)this.reconcileTeamChat();
   else if(m.message?.playerId===this.myId)this.reconcileTeamChat([m.message]);
   this.emit('chat');
   return;
  }
  else if(m.type==='asset-failure'){this.mapSync?.rejectAsset?.(m);return;}
  else if(m.type==='asset-chunk'||m.type==='asset-directory'){this.mapSync?.acceptChunk?.(m);return;}
  else if(m.type==='map-chunk'){void this.receiveMapChunk(m);return;}
  else if(m.type==='attachment-chunk'||m.type==='attachment-error'){void this.attachments.receive(m);return;}
  else if(m.type==='seats'){this.seats=m.seats;this.seatPhase=m.phase;}
  this.emit();
 }
 resendRequests(allowed=()=>true){
  for(const request of this.requests.values())if(allowed(request.type))this.connection?.send(request);
 }
 currentTeamChat(receipt){
  return this.view?.id===receipt.roomId&&this.myId===receipt.playerId&&this.view.chatEpoch===receipt.request.chatEpoch;
 }
 finishTeamChat(requestId,accepted){
  const receipt=this.teamChatReceipts.get(requestId);
  if(!receipt)return;
  this.teamChatReceipts.delete(requestId);
  this.requests.delete(requestId);
  receipt.resolve(accepted);
 }
 reconcileTeamChat(rows=this.view?.chat){
  for(const [requestId,receipt] of this.teamChatReceipts){
   if(!this.currentTeamChat(receipt))this.finishTeamChat(requestId,false);
   else if(rows?.some(row=>row.id===receipt.request.id&&row.playerId===receipt.playerId))
    this.finishTeamChat(requestId,true);
  }
 }
 get actionPending(){return this.actionReceipt!==undefined;}
 get publicActionPending(){return this.actionPending&&!privateActionMode(this.view?.actionVisibility);}
 finishAction(accepted){
  const receipt=this.actionReceipt;
  if(!receipt)return;
  this.actionReceipt=undefined;
  this.requests.delete(receipt.request.requestId);
  receipt.resolve(accepted);
 }
 reconcileAction(){
  const receipt=this.actionReceipt;
  if(!receipt)return;
  const view=this.view;
  if(view.id!==receipt.roomId||this.myId!==receipt.playerId){
   this.finishAction(false);
   return;
  }
  const {id,round}=receipt.request;
  const accepted=actions=>actions?.some(action=>action.id===id&&action.round===round&&action.playerId===receipt.playerId);
  if(accepted(view.actions)||view.round!==round&&view.results.some(result=>result.round===round&&accepted(result.actions))){
   this.finishAction(true);
  }else if(view.round!==round||view.phase==='ended')this.finishAction(false);
 }
 stopMapDownload(sync){
  clearTimeout(sync?.idleTimer);
 }
 resetMapSync(){
  this.meter.reset();
  this.mapSync?.cancelAsset?.();
  this.stopMapDownload(this.mapSync);
  this.mapSync=null;
 }
 prepareRoomMap(){
  const descriptor=this.view?.map;
  if(!descriptor||!this.connection?.open)return;
  if(!this.adapter.verifyRoomMap){this.requestRoomMap();return;}
  this.resetMapSync();
  const sync=this.mapSync={state:'checking',descriptor,roomId:this.view.id};
  this.mapProgressChanged();
  const current=()=>this.mapSync===sync&&!this.closed&&!this.leaving&&this.view?.id===sync.roomId&&this.view.map?.hash===descriptor.hash;
  void (async()=>{
   try{
    const branch=await this.adapter.mapStore.get('guest-branch:'+sync.roomId);
    if(current()&&branch?.binding&&(!this.adapter.forgetRoom||branch.binding.isolated)&&!this.mapChat){
     this.mapChat=branch.binding;this.appliedBranch=branch.id;
    }
    const isolated=!!this.adapter.forgetRoom;
    const allowed=isolated||await this.adapter.mapStore.get('installed:'+descriptor.hash);
    if(current()&&allowed){
     const binding=await this.adapter.verifyRoomMap(sync.roomId,descriptor.hash,current,this.mapChat);
     if(current()&&binding){
      const groups=await this.readInventory(sync.roomId);
      if(!current())return;
      this.inventory=groups;
      this.mapChat=binding;sync.assets=binding.assets??allowed;sync.state='enable-assets';await this.checkRoomAssets();this.emit();return;
     }
    }
    if(current()&&descriptor.format!==3&&descriptor.resources&&this.adapter.findLocalRoomMap){
     const map=await this.adapter.findLocalRoomMap(sync.roomId,descriptor,current);
     if(current()&&map){sync.state='verifying';this.mapProgressChanged();await this.acceptRoomMap(sync,map);return;}
    }
   }catch{/* A missing or stale local map is repaired by the transfer. */}
   if(current()&&descriptor.format===3){
    try{
     sync.state='downloading';sync.receivedBytes=0;this.emit();
     const value=await readFiles(this.adapter.mapStore,sync.roomId,descriptor,{
      current,fetch:(part,progress,base)=>this.fetchRoomAsset(sync,part,progress,base),
      progress:(bytes,total,cached,all)=>{
       if(!current())return;
       Object.assign(sync,{receivedBytes:bytes,resourceBytes:total,cachedBytes:cached,allBytes:all});
       this.mapProgressChanged();
      },
     });
     if(current()){sync.state='verifying';this.mapProgressChanged();await this.acceptRoomMap(sync,validateRoomMap(value));}
    }catch(error){if(current())this.failMap(sync,error.message);}
    return;
   }
   if(current()&&descriptor.assetIndex&&this.adapter.mapStore){
    try{
     sync.state='downloading';sync.receivedBytes=0;sync.parts=[];sync.total=validateMapDescriptor(descriptor);this.emit();
     const map=await assembleRoomAssets(this.adapter.mapStore,sync,(part,onChunk)=>this.fetchRoomAsset(sync,part,onChunk),current,(bytes,total)=>{
      if(!current())return;
      sync.receivedBytes=bytes;sync.resourceBytes=total;this.mapProgressChanged();
     });
     if(current()){sync.state='verifying';this.mapProgressChanged();await this.acceptRoomMap(sync,map);}
    }catch(error){if(current())this.failMap(sync,error.message);}
    return;
   }
   if(current())this.requestRoomMap();
  })();
 }
 fetchRoomAsset(sync,part,onChunk,directoryBase){
  const count=validateMapDescriptor(part),transferId=uuid(),chunks=[];
  return new Promise((resolve,reject)=>{
   let timer;
   const finish=(fn,value)=>{
    clearTimeout(timer);delete sync.slow;delete sync.cancelAsset;delete sync.acceptChunk;delete sync.rejectAsset;fn(value);
   };
   const request=()=>{
    clearTimeout(timer);
    timer=setTimeout(()=>{
     if(this.mapSync!==sync)return;
     sync.slow='资源传输较慢，仍在接收…';this.mapProgressChanged();
    },mapIdleMs);
    const message={type:'asset-window',map:sync.descriptor.hash,hash:part.hash,transferId,start:chunks.length};
    if(directoryBase&&!chunks.length)message.directoryBase=directoryBase;
    try{this.connection.send(message);}
    catch(error){finish(reject,error);}
   };
   sync.rejectAsset=m=>{if(m.transferId===transferId)finish(reject,Error(String(m.message??'房主读取资源失败')));};
   sync.cancelAsset=()=>finish(reject,Error('已切换联机房间'));
   sync.acceptChunk=m=>{
    if(m.transferId!==transferId)return;
    if(m.type==='asset-directory'){
     if(directoryBase&&!chunks.length)finish(resolve,m);
     else finish(reject,Error('资源清单响应无效'));
     return;
    }
    if(m.hash!==part.hash)return;
    if(m.index!==chunks.length||typeof m.data!=='string'||m.data.length>MAP_CHUNK_SIZE){
     finish(reject,Error('资源分片无效'));return;
    }
    if(sync.slow){delete sync.slow;this.mapProgressChanged();}
    chunks.push(m.data);
    onChunk?.(Math.min(part.bytes,Math.floor(((chunks.length-1)*MAP_CHUNK_SIZE+m.data.length)*3/4)));
    if(chunks.length===count)finish(resolve,chunks.join(''));
    else if(chunks.length%MAP_CHUNK_WINDOW===0)request();
   };
   request();
  });
 }
 requestRoomMap(){
  if(!this.view?.map||!this.connection?.open)return;
  this.resetMapSync();
  let total;
  try{total=validateMapDescriptor(this.view.map);}
  catch(error){this.mapSync={state:'error',descriptor:this.view.map,error:error.message};this.emit();return;}
  const sync=this.mapSync={state:'downloading',parts:[],total,descriptor:this.view.map,roomId:this.view.id,transferId:uuid()};
  this.watchMapProgress(sync);
  try{this.requestMapWindow(sync);}catch(error){this.failMap(sync,error.message);return;}
  this.emit();
 }
 requestMapWindow(sync){
  this.connection.send({type:'map-window',start:sync.parts.length,transferId:sync.transferId,hash:sync.descriptor.hash});
 }
 watchMapProgress(sync){
  clearTimeout(sync.idleTimer);
  const started=sync.parts.length>0;
  sync.idleTimer=setTimeout(()=>{
   if(this.mapSync!==sync||sync.state!=='downloading')return;
   sync.slow=started?`地图已接收 ${mapProgress(sync)}%，正在等待下一片…`:'仍在等待房主发送地图首个分片…';
   this.mapProgressChanged();
  },started?mapIdleMs:mapFirstChunkMs);
 }
 failMap(sync,error){
  if(this.mapSync!==sync)return;
  this.stopMapDownload(sync);
  sync.state='error';sync.error=error;sync.parts=[];
  this.emit();
 }
 async receiveMapChunk(message){
  const sync=this.mapSync;
  if(sync?.state!=='downloading'||(message.transferId!==undefined&&message.transferId!==sync.transferId))return;
  try{
   if(message.index!==sync.parts.length||typeof message.data!=='string'||message.data.length>MAP_CHUNK_SIZE
     ||(message.index<sync.total-1&&message.data.length!==MAP_CHUNK_SIZE))throw Error('收到的地图分片无效');
   const previousProgress=sync.slow?-1:mapProgress(sync);delete sync.slow;
   sync.parts.push(message.data);
   sync.resourceBytes=sync.descriptor.bytes;
   sync.receivedBytes=Math.min(sync.resourceBytes,sync.parts.length*MAP_CHUNK_SIZE*3/4);
   if(sync.parts.length===sync.total){
    this.stopMapDownload(sync);sync.state='verifying';this.emit();
    const data=sync.parts.join('');sync.parts=[];
    const map=await decodeRoomMap(sync.descriptor,data);
    if(this.mapSync!==sync)return;
    await this.acceptRoomMap(sync,map);
   }else{
    this.watchMapProgress(sync);
    if(sync.parts.length%MAP_CHUNK_WINDOW===0)this.requestMapWindow(sync);
    if(sync.parts.length===1||mapProgress(sync)!==previousProgress)this.mapProgressChanged();
   }
  }catch(error){this.failMap(sync,error.message);}
 }
 async acceptRoomMap(sync,map){
  if(map.roomId!==sync.roomId)throw Error('地图属于另一个房间');
  if(this.mapSync!==sync||this.closed||this.leaving||this.view?.id!==sync.roomId)return;
  sync.map=map;
  // Joining already selects the guest's isolated room. Nothing here grants
  // permission to install scripts or change the user's personal library.
  if(!this.adapter.forgetRoom){
   sync.assets=roomMapAssets(map);
   if(sync.assets.requiresConsent&&!await this.adapter.mapStore.get('allow:'+sync.descriptor.hash)){
    if(this.mapSync===sync){sync.state='confirm';this.emit();}
    return;
   }
  }
  if(this.mapSync===sync)await this.installRoomMap();
 }
 async installRoomMap(){
  const sync=this.mapSync;
  if(!sync?.map||!['confirm','verifying'].includes(sync.state))return;
  const current=()=>this.mapSync===sync&&!this.closed&&!this.leaving&&this.view?.id===sync.roomId;
  sync.state='installing';this.emit();
  try{
   const binding=await this.adapter.installRoomMap(sync.map,sync.descriptor.hash,current,this.mapChat,sync.descriptor);
   if(!current())return;
   sync.assets??=binding.assets??roomMapAssets(sync.map);
   if(!binding.isolated&&sync.assets.requiresConsent)await this.adapter.mapStore.put('allow:'+sync.descriptor.hash,true);
   if(!binding.isolated&&this.adapter.verifyRoomMap)await this.adapter.mapStore.put('installed:'+sync.descriptor.hash,sync.assets);
   if(!current())return;
   const inventory=await this.updateInventory(sync.map);
   if(!current())return;
   this.inventory=inventory;
   this.mapChat=binding;
   sync.state='enable-assets';sync.map=null;
   if(this.view.map?.hash!==sync.descriptor.hash)this.prepareRoomMap();
   else await this.checkRoomAssets();
  }catch(error){this.failMap(sync,error.message);}
  this.emit();
 }
 async checkRoomAssets(){
  const sync=this.mapSync,binding=this.mapChat;
  if(sync?.state==='refreshing-assets'||sync?.state==='ready')return true;
  const current=()=>this.mapSync===sync&&!this.closed&&!this.leaving&&this.view?.id===sync.roomId
   &&this.view?.map?.hash===sync.descriptor.hash&&(binding?.isolated||this.adapter.matchesChat?.(binding)!==false);
  if(!['enable-assets','asset-error'].includes(sync?.state)||!binding||!current()||!this.adapter.roomAssetsEnabled(binding,sync.assets))return false;
  if(this.adapter.redrawRoomRegexes&&(sync.assets.enableRegexes||sync.assets.enablePresetRegexes)){
   sync.state='refreshing-assets';sync.error='';this.emit();
   try{
    await this.adapter.redrawRoomRegexes(binding,sync.assets,current);
   }catch(error){
    if(current()){sync.state='asset-error';sync.error=error.message;this.emit();return false;}
   }
   if(!current()){
    if(this.mapSync===sync){sync.state='enable-assets';this.emit();}
    return false;
   }
  }
  sync.state='ready';this.meter.reset();sync.sent=!!this.connection?.open&&this.seatedConnection===this.connection;
  if(sync.sent){this.connection.send({type:'map-ready',hash:sync.descriptor.hash});this.resendRequests(needsMapReceipt);this.scriptSync.mapReady();}
  if(sync.sent)void this.attachments.pump();
  this.emit();return true;
 }
 chatBinding(){
  if(this.mode==='host'&&this.room?.state.binding)return this.room.state;
  if(this.mode==='guest')return this.mapChat??null;
  return null;
 }
 linkedHostChat(){
  const binding=this.chatBinding();
  return binding?this.adapter.describeChat?.(binding):null;
 }
 async returnToLinkedChat(){
  const roomId=this.view?.id,state=this.chatBinding();
  const isCurrent=()=>!!roomId&&this.view?.id===roomId&&!this.closed&&this.view.phase!=='ended';
  if(!state||!isCurrent())return false;
  const opened=await this.adapter.openLinkedChat(state,isCurrent);
  if(!opened||!isCurrent())return false;
  this.refreshHostChat();
  void this.syncTranscript();
  return true;
 }
 async syncTranscript(waitForPublication=false){
  // A render can already be publishing this exact snapshot. Join that write
  // only for the generation owner. UI refreshes must not queue more work.
  if(this.transcriptTask){
   if(waitForPublication)return this.transcriptTask.done??=new Promise(resolve=>{this.transcriptTask.resolve=resolve;});
   return;
  }
  const binding=this.chatBinding(),view=this.view;
  if(this.transcriptError||!binding||!view?.map||!this.adapter.matchesChat(binding)
    ||(!view.results.length&&this.mode!=='host')
    ||(this.mode==='guest'&&this.mapSync?.state!=='ready')||this.room?.state.operation?.kind==='branch')return;
  const task=this.transcriptTask={};
  const current=()=>this.transcriptTask===task&&view.id===this.view?.id&&!this.closed;
  try{
   const switchingBranch=this.mode==='guest'&&view.branch&&this.appliedBranch!==view.branch.id;
   const branchFloor=switchingBranch?view.results.findIndex(result=>result.id===view.branch.resultId):-1;
   const results=branchFloor<0?view.results:view.results.slice(0,branchFloor+1);
   const host=this.mode==='host',deferMoneyFor=switchingBranch?view.branch.id:null;
   if(host&&view.phase!=='generating'&&this.adapter.discardNativeRound){
    const keep=new Set(results.map(row=>row.id));
    if(binding.nativePrepared)keep.add(binding.nativePrepared.result.id);
    await this.adapter.discardNativeRound(binding,keep);
    if(!current())return;
   }
   const pending=this.adapter.pendingRounds?.(binding,results,{host,deferMoneyFor})??results;
   const deliver=async(target,rounds,deferBranch)=>{
    const batch=rounds.length>1?{}:null;
    for(const result of rounds){
     if(!current()||!await this.adapter.appendRound(target,result,{host,isCurrent:current,batch,
      deferMoney:!!deferBranch&&result.moneyBranch===deferBranch}))return false;
    }
    return (!batch?.save||await batch.save())&&current();
   };
   if(!await deliver(binding,pending,deferMoneyFor))return;
   if(this.mode==='host'){
    const floors=this.adapter.resultFloors?.(binding)??[];
    if(JSON.stringify(floors)!==JSON.stringify(this.branchFloors)){
     this.branchFloors=floors;this.scheduleNativeSync();this.broadcast();
    }
   }else if(view.branch&&view.branch.id===this.view.branch?.id){
    if(this.appliedBranch!==view.branch.id){
     const branched=await this.adapter.branchChat(binding,view.branch,()=>current()&&view.branch.id===this.view.branch?.id);
     if(!current())return;
     this.mapChat=branched;this.appliedBranch=view.branch.id;
     await this.adapter.mapStore.put('guest-branch:'+view.id,{id:view.branch.id,binding:branched});
     if(!await deliver(branched,view.results.slice(Math.max(0,branchFloor))))return;
    }
    if(current()&&this.connection?.open&&(this.branchAcknowledged?.connection!==this.connection||this.branchAcknowledged?.id!==view.branch.id)){
     this.connection.send({type:'branch-ready',branchId:view.branch.id});
     this.branchAcknowledged={connection:this.connection,id:view.branch.id};
    }
   }
   if(this.mode==='guest'&&current()&&view.extensions&&this.connection?.open){
    if(this.floorAcknowledged?.connection!==this.connection)this.floorAcknowledged={connection:this.connection,keys:new Set()};
    const {keys}=this.floorAcknowledged;
    for(const result of view.results){
     const key=resultKey(result);
     if(!result.displayRevision||keys.has(key))continue;
     this.connection.send({type:'floor-ready',resultId:result.id,variant:result.variant,revision:result.displayRevision});
     keys.add(key);
    }
   }
  }catch(error){
   if(view.id===this.view?.id){this.transcriptError=error.message;this.emit();}
  }finally{
   if(this.transcriptTask===task)this.transcriptTask=null;
   const latest=this.view;
   let next;
   // A failed generation leaves the committed results unchanged. A refresh
   // started before the failure must still retract its provisional floors.
   const settled=this.mode==='host'&&view.phase==='generating'&&latest?.phase!=='generating';
   if(latest?.id===view.id&&(settled||latest.results!==view.results&&(latest.results.length!==view.results.length
    ||latest.results.some((result,index)=>transcriptKey(result)!==transcriptKey(view.results[index])))
    ||latest.branch?.id!==view.branch?.id)){
    next=this.syncTranscript(!!task.resolve);
   }
   task.resolve?.(next);
  }
 }
 forgetGuestRoom(){
  this.resetMapSync();
  this.attachments.reset(true);
  this.guestResume.clear();
  const roomId=this.view?.id??this.expectedRoom;
  if(roomId && this.adapter.leaveRoomChat)void this.adapter.leaveRoomChat(roomId).catch(error=>console.warn('[咩咩联机大厅] 清理房间缓存失败',error));
 }
 async leave(){
  if(this.leaving||this.mode!=='guest')return;
  this.forgetGuestRoom();
  const connection=this.connection;
  if(!this.view||!this.connected||!connection?.open){this.close();return;}
  const requestId=uuid();
  let leave;
  try{
   await new Promise(resolve=>{
    const timer=setTimeout(resolve,4000);
    leave=this.leaving={requestId,finish(){clearTimeout(timer);resolve();}};
    try{connection.send({type:'leave',requestId});}catch{leave.finish();}
   });
  }finally{
   if(this.leaving===leave)this.close();
  }
 }
 acceptsPublicActionBody(conn,message){
  const state=this.room?.state,playerId=this.connections.get(conn);
  return !!state&&conn.open&&!!playerId&&(state.actionVisibility??'public')==='public'
    &&message.round===state.round&&state.members.includes(playerId);
 }
 acceptsPrivateActionBody(conn,message){
  const state=this.room?.state,playerId=this.connections.get(conn);
  return !!state&&conn.open&&!!playerId&&this.privateActionPeers?.has(conn)&&privateActionMode(state.actionVisibility)
    &&message.round===state.round&&state.members.includes(playerId);
 }
 acceptsTeamChatBody(conn){
  const state=this.room?.state,playerId=this.connections.get(conn);
  return !!state&&state.phase!=='ended'&&conn.open&&!!playerId&&state.players.some(player=>player?.id===playerId);
 }
 receive(conn,m){
  const id=this.connections.get(conn),room=this.room;
  const attached=()=>this.room===room&&conn.open&&this.connections.get(conn)===id;
  if(m.type==='join'||m.type==='takeover'){
   // The host may have switched chats between the snapshot and the join.
   if(m.type==='join'&&m.expectedRoom===room.state.id&&this.hostChatPaused&&room.state.phase!=='ended'&&this.waiting.has(conn)){
    conn.send(this.seatSnapshot());return;
   }
   if(m.expectedRoom&&(m.expectedRoom!==this.room.state.id||this.hostChatPaused||this.room.state.phase==='ended'))
    throw Error('主机暂时无法接受本房间的重连');
   if(privateActionMode(this.room.state.actionVisibility)&&m.privateActions!==1)throw Error('请更新联机大厅后加入暗行动或混合行动房间');
   if(this.mapWire&&this.adapter.forgetRoom&&m.roomIsolation!==1)throw Error('这个房间使用隔离对话，请先更新成员端的咩咩联机大厅。');
   if(this.mapWire?.descriptor.format===3&&m.resourceFiles!==1)throw Error('此房间逐项同步资源，请先更新成员端至咩咩联机大厅 1.1.1 或更新版本');
   if(this.mapWire&&(m.mapSyncVersion!==2||m.collaborationProtocol!==1))throw Error('新版地图房间需要咩咩联机大厅 0.9.0 或更新版本');
   if(typeof m.token!=='string'||!/^[\w-]{32}$/.test(m.token))throw Error('重连凭据无效');
   if(this.room.state.revokedTokens?.includes(m.token)){conn.send({type:'kicked'});setTimeout(()=>conn.close(),100);return;}
   if(m.mapMeter===1)this.meter.peers.add(conn);
   if(m.privateActions===1)this.privateActionPeers?.add(conn);
   if(m.chatStream===1)this.chatStreams?.add(conn);
   this.chatSnapshotSent?.delete(conn);
   this.resultFrames.delete(conn);
   if(m.resultStream===1)this.resultStreams.add(conn);
   else this.resultStreams.delete(conn);
   if(m.voteProtocol===1)this.votePeers?.add(conn);
   if(m.collaborationProtocol===1)this.attachmentPeers?.add(conn);
   if(m.scriptSyncProtocol===scriptSyncProtocol)this.scriptSync.peer(conn,m.scriptSyncRecipients===1);
   if(m.gameProtocol===gameProtocol)this.gamePeers?.add(conn);
   if(this.room.state.branch&&m.voteProtocol!==1)throw Error('此房间已进入联机分支，请更新联机大厅后再加入');
  }
  if(m.type==='join')return afterCommit(this.commitRoom(room,()=>{
   if(!conn.open)throw Error('联机连接已关闭');
   return room.join(m.profile,m.token);
  }),playerId=>{
   if(!conn.open){
    if(![...this.connections.values()].includes(playerId))
     return afterCommit(this.commitRoom(room,()=>room.disconnect(playerId)),()=>this.broadcast());
    return;
   }
   for(const [other,otherId]of this.connections)if(otherId===playerId&&other!==conn){this.connections.delete(other);other.close();}
   this.waiting.delete(conn);this.connections.set(conn,playerId);this.broadcast();
  });
  if(m.type==='takeover'){if(id)throw Error('已入座的玩家不能接管');if(['lobby','generating','ended'].includes(this.room.state.phase))throw Error('当前不能接管角色');if(![1,2,3].includes(m.seat)||!this.room.state.players[m.seat]||this.room.state.players[m.seat].online||this.room.state.lockedSeats?.[m.seat])throw Error('只能申请接管未锁定的离线角色');this.pending=this.pending.filter(p=>p.conn!==conn);this.pending.push({conn,seat:m.seat,token:m.token});this.emit();return;}
  if(!id)throw Error('请先加入房间');
  if(m.type==='map-progress')return this.meter.onReport(conn,m);
  if(this.scriptSync.receiveHost(conn,m,id))return;
  if(m.type==='game-command'){
   if(!this.gamePeers?.has(conn))throw Error('请更新联机大厅后再使用游戏室');
   return afterCommit(this.hostGameCommand(id,m,attached),()=>{if(attached())conn.send({type:'ack',requestId:m.requestId});});
  }
  if(m.type==='asset-window'&&this.mapWire){
   if(m.map!==this.mapWire.descriptor.hash){this.sendState(conn,id);return;}
   if(this.mapWire.descriptor.format===3){
    return serveFileWindow(this.adapter.mapStore,this.room.state.id,this.mapWire,conn,m).catch(error=>{
     if(conn.open)conn.send({type:'asset-failure',transferId:m.transferId,message:error.message});
    });
   }
   sendAssetWindow(this.mapWire,conn,m);return;
  }
  if(m.type==='map-window'){
   if(!this.mapWire||!Number.isSafeInteger(m.start)||m.start<0||m.start%MAP_CHUNK_WINDOW!==0)throw Error('无效的地图分片请求');
   const {data,descriptor}=this.mapWire;
   if(descriptor?.format===3)throw Error('请更新成员端以同步房间资源');
   if(m.hash&&descriptor&&m.hash!==descriptor.hash){this.sendState(conn,id);return;}
   const transfer=typeof m.transferId==='string'&&/^[\da-f-]{36}$/i.test(m.transferId)?{transferId:m.transferId}:{};
   for(let i=m.start;i<m.start+MAP_CHUNK_WINDOW&&i*MAP_CHUNK_SIZE<data.length;i++){
    conn.send({type:'map-chunk',index:i,data:data.slice(i*MAP_CHUNK_SIZE,(i+1)*MAP_CHUNK_SIZE),...transfer});
   }
   return;
  }
  if(m.type==='map-ready'){
   if(!this.mapWire||m.hash!==this.mapWire.descriptor.hash){this.sendState(conn,id);return;}
   this.installedPlayers.add(conn);this.broadcast();return;
  }
  if(m.type==='branch-ready'){
   if(this.room.state.branch?.id===m.branchId){this.branchAcks.set(conn,m.branchId);this.broadcast();}
   return;
  }
  if(m.type==='attachment-window') {
   if(!this.attachmentPeers?.has(conn)||this.mapWire&&!this.installedPlayers.has(conn))throw Error('请先同步房间');
   const room=this.room;
   return this.attachments.sendWindow(conn,room.state.id,m,()=>this.room===room&&room.state.phase!=='ended'&&conn.open&&this.connections.get(conn)===id);
  }
  if(m.type==='attachment-ready') {
   if(!this.attachmentPeers?.has(conn)||!this.room.state.results.some(result=>result.attachments?.some(entry=>entry.hash===m.hash)))return;
   const received=this.attachmentReceipts.get(conn)??new Set();
   if(received.has(m.hash))return;
   received.add(m.hash);this.attachmentReceipts.set(conn,received);this.broadcast();return;
  }
  if(m.type==='floor-ready'){
   if(!this.attachmentPeers?.has(conn))return;
   const floor=this.room.state.results.find(result=>result.id===m.resultId);
   if(!floor||floor.variant!==m.variant||floor.displayRevision!==m.revision)return;
   const receipts=this.floorReceipts.get(conn)??new Map(), key=resultKey(floor);
   if(receipts.get(floor.id)===key)return;
   receipts.set(floor.id,key);this.floorReceipts.set(conn,receipts);this.broadcast();return;
  }
  if(m.type==='chat'){
   return afterCommit(this.sendChat(m,id,attached),()=>{if(attached())conn.send({type:'ack',requestId:m.requestId});});
  }
  const leave=m.type==='leave';
  const result=leave?this.commitRoom(room,()=>{
   if(!attached())throw Error('联机席位已变更');
   room.leave(id);
  }):this.command(m,id,attached,conn);
  return afterCommit(result,outcome=>{
   if(outcome===awaitingMap){
    // A map refresh can overtake an in-flight action. Do not acknowledge
    // or apply it. The verified map-ready path resumes the original ID.
    if(attached())this.sendState(conn,id);
    return;
   }
   if(attached()){
    if(leave)this.connections.delete(conn);
    conn.send({type:'ack',requestId:m.requestId});
   }
   this.broadcast();
  });
 }
 command(m,id=this.myId,current=()=>true,conn){
  const room=this.room;
  if(m.type==='propose-vote')return this.proposeVote(id,m.kind,m.resultId,current);
  const result=this.commitRoom(room,()=>{
   if(!current())throw Error('联机席位已变更');
   if(conn&&this.mapWire&&needsMapReceipt(m.type)&&
    (!this.installedPlayers.has(conn)||room.state.mapDescriptor&&room.state.mapDescriptor.hash!==this.mapWire.descriptor.hash))return awaitingMap;
   if(m.type==='ready')return room.ready(id,m.ready);
   if(m.type==='move')return room.move(id,m.seat);
   if(m.type==='persona')return room.changePersona(id,m.profile);
   if(m.type==='action'){
    if(!this.branchesReady())throw Error('请等待在线队友打开联机分支');
    return room.action(id,m);
   }
   if(m.type==='cast-vote')return room.castVote(id,m.voteId,m.yes);
   throw Error('不支持的操作');
  });
  if(m.type==='cast-vote')return afterCommit(result,operation=>{
   if(!this.room.state.vote)clearTimeout(this.voteTimer);
   if(operation)this.reportPersistenceError(this.runOperation(operation));
  });
  return result;
 }
 send(type,fields={}){
  if(type==='chat'){
   this.chatError='';
   fields={...fields,content:chatMessageText(fields.content)};
  }else if(isRoundCommand(type))this.actionError='';
  else this.error='';
  if(type==='action'&&privateActionMode(this.view?.actionVisibility)){
   if(!this.view.encodeHiddenActions)throw Error('请让房主更新联机大厅后再提交隐藏行动');
   fields={segments:prepareActionSegments(fields.content,this.view.actionVisibility)};
  }
  const m={type,id:uuid(),requestId:uuid(),round:this.view?.round,...fields};
  if(type==='chat'&&this.view)m.chatEpoch=this.view.chatEpoch;
  if(this.mode==='host'){
   if(type==='chat')return this.sendChat(m,this.myId);
   return afterCommit(this.command(m),()=>this.broadcast());
  }
  if(this.leaving||!this.connected||!this.connection?.open)throw Error('连接尚未恢复');
  let receipt;
  if(type==='action'){
   if(this.actionPending)return false;
   receipt=new Promise(resolve=>{
    this.actionReceipt={request:m,roomId:this.view.id,playerId:this.myId,resolve};
   });
  }
  if(type==='chat'){
   if(!this.view)throw Error('请先加入房间');
   receipt=new Promise(resolve=>{
    this.teamChatReceipts.set(m.requestId,{request:m,roomId:this.view.id,playerId:this.myId,resolve});
   });
  }
  this.requests.set(m.requestId,m);
  try{
   const sync=this.mapSync;
   const waitForMap=needsMapReceipt(type)&&this.view?.map&&
     (!sync?.sent||sync.state!=='ready'||sync.descriptor.hash!==this.view.map.hash);
   if(!this.resend&&!waitForMap)this.connection.send(m);
  }
  catch(error){
   this.requests.delete(m.requestId);
   if(type==='chat')this.finishTeamChat(m.requestId,false);
   else if(receipt)this.finishAction(false);
   throw error;
  }
  this.emit(type==='chat'?'chat':undefined);
  return receipt;
 }
 sendChat(command,id,current=()=>true){
  const room=this.room;
  return afterCommit(this.commitRoom(room,()=>{
   if(!current())throw Error('联机席位已变更');
   if(command.chatEpoch!==undefined&&command.chatEpoch!==room.state.chatEpoch)throw Error('聊天记录已清空，请重发这条消息');
   return room.chat(id,command);
  }),message=>{if(message)this.broadcastChat(message);});
 }
 requireHost(){if(this.mode!=='host'||!this.room)throw Error('只有房主可以执行此操作');}
 setActionMode(visibility){
  this.requireHost();
  const room=this.room;
  return afterCommit(this.commitRoom(room,()=>{
   if(privateActionMode(visibility)&&[...this.connections.keys()].some(conn=>conn.open&&!this.privateActionPeers.has(conn)))
    throw Error('请让队友更新联机大厅后再切换为暗行动或混合行动');
   const revision=room.state.revision;
   room.setActionMode(visibility);
   return room.state.revision!==revision;
  }),changed=>{if(changed)this.stopCountdown();this.broadcast();});
 }
 lock(seat,locked){
  this.requireHost();
  const room=this.room;
  return afterCommit(this.commitRoom(room,()=>room.lock(seat,locked)),()=>{
   if(locked)this.pending=this.pending.filter(request=>request.seat!==seat);
   this.broadcast();
  });
 }
 kick(seat){
  this.requireHost();
  const room=this.room;
  return afterCommit(this.commitRoom(room,()=>room.kick(seat)),id=>{
   for(const [conn,player]of this.connections)if(player===id){this.connections.delete(conn);conn.send({type:'kicked'});setTimeout(()=>conn.close(),150);}
   this.broadcast();
  });
 }
 skip(seat){
  this.requireHost();
  const room=this.room;
  return afterCommit(this.commitRoom(room,()=>{
   const player=room.state.players[seat];
   if(!player||player.online||seat===0)throw Error('只能跳过离线队友');
   room.action(player.id,{id:uuid(),round:room.state.round},true);
  }),()=>this.broadcast());
 }
 requestTakeover(seat){if(!this.connection?.open)throw Error('请先连接房间');this.connection.send({type:'takeover',seat,token:this.token,mapProtocol:1,mapSyncVersion:2,mapMeter:1,roomIsolation:1,resourceFiles:1,chatStream:1,resultStream:1,voteProtocol:1,collaborationProtocol:1,scriptSyncProtocol,scriptSyncRecipients:1,mixedActions:1,privateActions:1,gameProtocol});this.error='已申请接管，等待房主批准';this.emit();}
 approve(index){
  this.requireHost();
  const room=this.room,request=this.pending[index];
  return afterCommit(this.commitRoom(room,()=>{
   if(!request?.conn.open||!this.pending.includes(request))throw Error('申请者已离线');
   return room.takeover(request.seat,request.token);
  }),id=>{
   this.waiting.delete(request.conn);
   this.pending=this.pending.filter(row=>row!==request);
   if(request.conn.open)this.connections.set(request.conn,id);
   else return afterCommit(this.commitRoom(room,()=>room.disconnect(id)),()=>this.broadcast());
   this.broadcast();
  });
 }
 seatSnapshot(){return {type:'seats',roomId:this.room.state.id,accepting:!this.hostChatPaused&&this.room.state.phase!=='ended',seats:this.room.seats(),autoSeat:true,phase:this.room.state.phase};}
 mapsReady(includeOffline=true){
  return !this.mapWire||this.room.state.players.filter(p=>p?.seat>0&&(includeOffline||p.online)).every(p=>
   [...this.connections].some(([conn,id])=>id===p.id&&conn.open&&this.installedPlayers.has(conn)));
 }
 branchesReady(){
  const branch=this.room.state.branch;
  return !branch||this.room.state.players.filter(p=>p?.seat>0&&p.online).every(p=>
   [...this.connections].some(([conn,id])=>id===p.id&&conn.open&&this.branchAcks.get(conn)===branch.id));
 }
 viewExtras(){
  return {hostChatPaused:this.hostChatPaused,branchFloors:this.branchFloors,branchPending:!this.branchesReady(),
   scripts:this.scripts,processors:this.processors.list(this.room.state.disabledProcessors,this.room.state.round),
   extensions:this.extensions.list(),startInMs:this.countdown?Math.max(0,this.countdown.at-Date.now()):null};
 }
 updateChessConnection(connection,state){
  const id=this.connections.get(connection);
  if(!id)return;
  const interrupted=this.chessInterruptedConnections;
  if(state==='disconnected'){
   if(interrupted.has(connection))return;
   interrupted.add(connection);
  }else if(state==='connected'||state==='completed'){
   if(!interrupted.delete(connection))return;
  }else return;
  const table=this.room?.state.gameTable;
  if(table?.phase==='playing'&&table.chessClock&&table.seats.some(seat=>seat?.id===id)){
   this.reportPersistenceError(this.broadcastGame());
  }
 }
 gamePlayers(){
  let players=this.room.state.players.filter(Boolean);
  const table=this.room.state.gameTable;
  if(table?.phase==='playing'&&table.chessClock&&this.chessInterruptedConnections.size){
   const interrupted=new Set();
   for(const [connection,id]of this.connections)if(this.chessInterruptedConnections.has(connection))interrupted.add(id);
   if(interrupted.size)players=players.map(player=>interrupted.has(player.id)?{...player,chessConnectionInterrupted:true}:player);
  }
  // A restored pregame lobby reclaims guests by credential as they return.
  return players.concat((this.room.restoredGuests??[])
   .filter(guest=>!players.some(player=>player.id===guest.id))
   .map(guest=>({...guest,online:false})));
 }
 hostGameCommand(id,command,current=()=>true){
  const room=this.room;
  return afterCommit(this.broadcastGame(false),()=>afterCommit(this.commitRoom(room,()=>{
   if(!current())throw Error('联机席位已变更');
   changeGameTable(room,this.gamePlayers(),id,command,Date.now());
  }),()=>this.broadcastGame()));
 }
 submitGame(action,fields={}){
  if(!this.connected||!this.view?.gameProtocol)throw Error('游戏室尚未连接');
  if(this.gameRequest)throw Error('上一项桌局操作仍在同步');
  this.gameError='';
  const m={...fields,type:'game-command',action,requestId:uuid(),
   tableId:this.gameView?.id??null,revision:this.gameView?.revision??0,
   round:this.gameView?.round,window:this.gameView?.match?.window};
  if(this.mode==='host'){
   return this.hostGameCommand(this.myId,m);
  }
  if(!this.seatedConnection?.open)throw Error('请等待重新连接');
  const timer=setTimeout(()=>{
   if(this.gameRequest?.id!==m.requestId)return;
   this.gameRequest.slow=true;this.gameError='正在等待房主确认桌局操作…';this.emit('game');
  },5000);
  this.gameRequest={id:m.requestId,finish:()=>clearTimeout(timer)};
  try{this.seatedConnection.send(m);}
  catch(error){this.gameRequest.finish();this.gameRequest=null;throw error;}
  this.emit('game');
 }
 broadcastGame(emit=true,now=Date.now()){
  const room=this.room;
  if(!room)return;
  clearTimeout(this.gameTimer);
  if(!room.state.gameTable)return this.sendGameState(room,null,emit,now);
  return afterCommit(this.commitRoom(room,()=>refreshGameTable(room,this.gamePlayers(),now,this.gameRestoring)),
   deadline=>this.sendGameState(room,deadline,emit,now));
 }
 sendGameState(room,deadline,emit,now){
  if(this.room!==room)return;
  const players=this.gamePlayers();
  this.gameRestoring=false;
  if(deadline!==null){
   this.gameTimer=setTimeout(()=>{
    if(this.room===room)this.reportPersistenceError(this.broadcastGame());
   },Math.max(0,deadline-now));
  }
  this.gameView=gameTableView(room,players,this.myId);
  for(const [conn,id] of this.connections){
   if(!conn.open||!this.gamePeers?.has(conn))continue;
   const table=gameTableView(room,players,id);
   const signature=JSON.stringify(table);
   if(this.gameFrames.get(conn)===signature)continue;
   conn.send({type:'game-state',roomId:room.state.id,revision:room.state.revision,table,now});
   this.gameFrames.set(conn,signature);
  }
  if((room.state.rpMoney?.revision??0)!==(this.view?.moneyRevision??0)){
   if(emit)this.broadcast();
   else queueMicrotask(()=>{
    if(this.room===room&&(room.state.rpMoney?.revision??0)!==(this.view?.moneyRevision??0))this.broadcast();
   });
   return;
  }
  if(emit)this.emit('game');
 }
 resultSnapshot(){
  const {room}=this;
  const {players,results,actionVisibility}=room.state;
  const guests=players.filter(player=>player?.seat>0);
  const connected=[...this.connections].filter(([conn])=>conn.open);
  const receipts=check=>({sent:guests.filter(player=>connected.some(([conn,id])=>id===player.id&&check(conn))).length,total:guests.length});
  const delivery=results.map(result=>{
   const row={};
   if(result.displayRevision){
    const key=resultKey(result);
    row.displayReceipts=receipts(conn=>this.floorReceipts?.get(conn)?.get(result.id)===key);
   }
   if(result.attachments?.length)row.attachments=result.attachments.map(({owner,path,type,hash,bytes,nativeFloorImage,nativeFloorAudio})=>({
    path,type,hash,bytes,receipts:receipts(conn=>this.attachmentReceipts?.get(conn)?.has(hash)),
    ...(owner===nativeSource&&nativeFloorImage===true&&bytes>MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES?{nativeFloorImage:true}:{}),
    ...(owner===nativeSource&&isNativeFloorAudio({path,type,nativeFloorAudio})&&bytes>MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES?{nativeFloorAudio:true}:{}),
   }));
   return row;
  });
  // Text, actions and private status change through their corresponding result revisions.
  const key=JSON.stringify([actionVisibility,results.map(result=>[resultKey(result),result.moneyRevision]),delivery]);
  if(this.resultCache?.room!==room||this.resultCache.key!==key){
   this.resultCache={room,key,delivery,views:new Map()};
  }
  return this.resultCache;
 }
 roomView(id,extras,snapshot=this.resultSnapshot(),chat=true) {
  const viewer=this.room.player(id);
  const owner=viewer.actionOwner??id;
  const cached=snapshot.views.get(id);
  const results=cached?.owner===owner?cached.results:
   this.room.resultViews(id).map((result,index)=>Object.assign(result,snapshot.delivery[index]));
  if(cached?.owner!==owner)snapshot.views.set(id,{owner,results});
  const view={...this.room.view(id,{chat,results:false}),...extras,results};
  return view;
 }
 captureFloor(messageId,allowPrepared=false) {
  const room=this.room,binding=this.chatBinding();
  const state=this.mode==='host'?room?.state:this.view;
  if(this.closed||!binding||!state||state.phase==='ended'||room?.state.operation?.kind==='branch')return null;
  if(messageId!==undefined&&(!Number.isSafeInteger(messageId)||messageId<0))return null;
  const message=this.adapter.floorMessage?.(binding,messageId);
  if(!message)return null;
  const same=row=>row.id===message.resultId&&(row.variant??0)===message.variant;
  const result=state.results.find(same);
  const prepared=allowPrepared&&this.mode==='host'&&!result&&state.nativePrepared;
  if(!result&&!(prepared&&prepared.attempt===state.attemptId&&prepared.attempt===message.preparedAttempt&&
    same(prepared.result)))return null;
  return {room,roomId:state.id,role:this.mode,branch:state.branch?.id??null,resultId:message.resultId,variant:message.variant,
   ...(prepared?{preparedAttempt:prepared.attempt}:{})};
 }
 isCurrentFloor(target) {
  const state=target.role==='host'?this.room?.state:this.view,binding=this.chatBinding();
  return !this.closed&&this.mode===target.role&&this.room===target.room&&binding&&state?.id===target.roomId
   &&state.phase!=='ended'&&state.operation?.kind!=='branch'
   &&(state.branch?.id??null)===target.branch&&this.adapter.matchesChat?.(binding)!==false
   &&state.results.some(row=>row.id===target.resultId&&(row.variant??0)===target.variant);
 }
 async publishAttachment(target,owner,path,file,kind,current=()=>this.isCurrentFloor(target),nativeUpload={}) {
  if(target.role!=='host'||!current())throw Error('只有房主能向当前楼层共享附件');
  const provenance={...nativeUpload,path,type:file?.type};
  const nativeImage=owner===nativeSource&&usesScopedNativeImage(provenance,file?.size);
  const nativeAudio=owner===nativeSource&&isNativeFloorAudio(provenance);
  const {entry,blob}=await this.attachments.prepare(path,file,kind,nativeImage,nativeAudio);
  const record={...entry,owner};
  const inspect=()=>{
   if(!current())throw Error('联机楼层已切换或过期');
   const result=target.room.state.results.find(row=>row.id===target.resultId);
   const entries=result.attachments??[];
   const previous=entries.find(row=>row.path.toLowerCase()===entry.path.toLowerCase());
   if(previous&&previous.owner!==owner)throw Error('该楼层的附件路径已被其他扩展使用');
   return {result,entries,previous};
  };
  inspect();
  await this.attachments.save(target.room.state.id,entry,blob);
  const changed=await this.commitRoom(target.room,()=>{
   const {result,entries,previous}=inspect();
   const sameFile=previous?.path===entry.path&&previous.hash===entry.hash&&previous.type===entry.type;
   if(sameFile&&previous.nativeFloorImage===record.nativeFloorImage&&previous.nativeFloorAudio===record.nativeFloorAudio)return false;
   target.room.change(()=>{
    result.attachments=sameFile?entries.map(row=>row===previous?record:row):[...entries.filter(row=>row!==previous),record];
   });
   return true;
  });
  if(changed)this.broadcast();
  return entry;
 }
 removeAttachment(target,owner,path) {
  const relative=attachmentPath(path);
  return afterCommit(this.commitRoom(target.room,()=>{
   if(target.role!=='host'||!this.isCurrentFloor(target))throw Error('只有房主能移除当前楼层的共享附件');
   const result=target.room.state.results.find(row=>row.id===target.resultId);
   const entries=result.attachments??[];
   const rest=entries.filter(entry=>entry.owner!==owner||entry.path!==relative);
   if(rest.length===entries.length)return false;
   target.room.change(()=>{result.attachments=rest;});
   return true;
  }),changed=>{if(changed)this.broadcast();return changed;});
 }
 scheduleNativeSync(messageId,refreshFile=true) {
  if(!this.room||this.closed||!this.adapter.floorMessage||!this.nativePending||this.adapter.matchesChat?.(this.room.state)===false)return;
  if(Number.isSafeInteger(messageId)&&messageId>=0)this.nativePending.set(messageId,refreshFile||!!this.nativePending.get(messageId));
  else for(const {floor} of this.branchFloors??[])if(!this.nativePending.has(floor))this.nativePending.set(floor,false);
  this.schedulePendingFloors();
 }
 schedulePendingFloors(){
  if(this.nativeWork||!this.nativePending.size||this.nativeTimer)return;
  this.nativeTimer=setTimeout(()=>{
   this.nativeTimer=null;
   void this.syncNativeFloors();
  },450);
 }
 async syncNativeFloors(){
  const room=this.room,queue=this.nativePending;
  if(this.nativeWork||!room||!queue?.size)return;
  const work=this.nativeWork={};
  const batch=[...queue];
  queue.clear();
  try{
   for(const [messageId,refreshFile] of batch){
    if(this.room!==room||this.nativeWork!==work)return;
    const target=this.captureFloor(messageId);
    if(!target||!this.isCurrentFloor(target))continue;
    const message=this.adapter.floorMessage(room.state,messageId);
    const result=room.state.results.find(row=>row.id===target.resultId);
    const ownerStatus=result.players.find(player=>player.playerId===this.myId)?.status;
    const story=publicStory(message.text,ownerStatus);
    if(story&&story!==(result.displayStory??result.story)){
     const changed=await this.commitRoom(room,()=>{
      if(!this.isCurrentFloor(target)||this.adapter.floorMessage(room.state,messageId)?.text!==message.text)return false;
      const row=room.state.results.find(entry=>entry.id===target.resultId);
      room.change(()=>{row.displayStory=story;row.displayRevision=(row.displayRevision??0)+1;});
      return true;
     });
     if(changed)this.broadcast();
    }
    const native=this.adapter.nativeAttachments?.(message)??[];
    const existing=result.attachments?.filter(entry=>entry.owner===nativeSource)??[];
    for(const entry of existing){
     const file=native.find(file=>file.path===entry.path);
     if((!file||isNativeFloorAudio(entry)&&!isNativeFloorAudio(file)||
         entry.bytes>MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES&&isNativeFloorImage(entry)&&!usesScopedNativeImage(file,entry.bytes))&&this.isCurrentFloor(target))
      await this.removeAttachment(target,nativeSource,entry.path);
    }
    for(const file of native){
     const recorded=existing.find(entry=>entry.path===file.path);
     // Keep the scope of the current floor when reusing an already captured file.
     if(!refreshFile&&recorded&&isNativeFloorImage(recorded)===usesScopedNativeImage(file,recorded.bytes))continue;
     try{
      const current=()=>this.isCurrentFloor(target)
       &&this.adapter.nativeAttachments(this.adapter.floorMessage(room.state,messageId)??{})
        .some(entry=>entry.url===file.url&&entry.nativeFloorImage===file.nativeFloorImage&&
          entry.nativeGeneratedImage===file.nativeGeneratedImage&&entry.nativeFloorAudio===file.nativeFloorAudio);
      if(!current())continue;
      const blob=await this.adapter.readNativeAttachment(file);
      if(current())await this.publishAttachment(target,nativeSource,file.path,blob,file.type.split('/')[0],current,file);
     }catch(error){console.warn('[咩咩联机大厅] 酒馆附件同步失败',error.message);}
    }
   }
  }catch(error){console.warn('[咩咩联机大厅] 酒馆楼层同步失败',error.message);}
  finally{
   if(this.nativeWork===work){
    this.nativeWork=null;
    if(queue.size)this.schedulePendingFloors();
   }
  }
 }
 // Internal handoff to the preset manager. Only the host of this particular
 // chat owns a turn. Native GENERATION_ENDED can precede postprocessing and
 // the durable room commit, so it is too early to apply the next preset.
 hostPresetChat(room=this.room){
  return this.mode==='host'&&!this.closed&&!!room&&this.room===room&&!this.hostChatPaused&&
   room.state.phase!=='ended'&&this.adapter.matchesChat?.(room.state)===true;
 }
 get hostPresetTurn(){
  return this.room?.state.phase==='generating'&&this.hostPresetChat();
 }
 afterPresetTurn(apply){
  if(!this.hostPresetTurn)return false;
  (this.presetWaiters??=new Set()).add(apply);
  return true;
 }
 trackPresetChange(task){
  if(!this.hostPresetChat())return;
  const room=this.room;
  this.presetRevision=(this.presetRevision??0)+1;
  const change=Promise.resolve(task).catch(()=>{}).finally(()=>{
   if(!this.presetChanges?.delete(change)||this.presetChanges.size||this.room!==room)return;
   this.scheduleMapRefresh();
   this.scheduleGeneration();
  });
  (this.presetChanges??=new Set()).add(change);
 }
 finishPresetTurn(){
  const waiting=this.presetWaiters,room=this.room;
  if(!waiting||room?.state.phase==='generating'&&this.hostPresetChat(room))return;
  this.presetWaiters=null;
  for(const apply of waiting){
   const task=Promise.resolve().then(()=>apply(()=>this.hostPresetChat(room)));
   this.trackPresetChange(task);
   this.reportPersistenceError(task);
  }
 }
 // Native events can arrive together, or while a map, a branch or a round is in flight.
 // Keep one pending change until this room is available. No idle rescan.
 scheduleMapRefresh(){
  if(this.mode!=='host'||this.closed||this.room?.state.phase==='ended')return;
  this.mapDirty=true;
  this.flushMapRefresh();
 }
 canReadRoomMap(){
  return this.room&&this.mapWire&&!this.closed&&!this.hostChatPaused&&!this.room.state.operation&&!this.presetChanges?.size&&
   !['generating','ended'].includes(this.room.state.phase)&&this.adapter.matchesChat?.(this.room.state)!==false;
 }
 flushMapRefresh(){
  if(!this.mapDirty||this.mapTimer||this.mapTask||!this.canReadRoomMap())return;
  this.mapTimer=setTimeout(()=>{
   this.mapTimer=null;
   if(this.mapDirty)this.reportPersistenceError(this.refreshRoomMap());
  },0);
 }
 async refreshRoomMap(){
  const room=this.room,previous=this.mapWire;
  if(this.mapTask)return this.mapTask;
  if(!this.canReadRoomMap())return;
  this.mapDirty=false;
  const current=()=>this.room===room&&this.mapWire===previous&&!this.closed;
  const task=(async()=>{
   try{
    const map=await this.adapter.captureRoomMap(room.state.id,room.state.chatRef);
    if(!current()||this.adapter.matchesChat?.(room.state)===false)return;
    const updated=await this.buildMap(map,previous);
    updated.descriptor.resources=describeRoomMap(map);
    if(!current()||this.adapter.matchesChat?.(room.state)===false)return;
    const scripts=this.adapter.currentScripts?.(map)??[];
    const scriptsChanged=JSON.stringify(scripts)!==JSON.stringify(this.scripts);
    if(updated.descriptor.hash===previous.descriptor.hash){
     if(scriptsChanged){
      await this.commitRoom(room,()=>room.change(()=>{}));
      if(!current())return;
      this.scripts=scripts;this.broadcast();
     }
     return;
    }
    if(!current())return;
    const key=hostMapKey(room.state.id,updated.descriptor.hash);
    await this.adapter.mapStore.put(key,updated);
    if(!current())return;
    const inventory=await this.prepareInventory(sharedRoomMap(map));
    if(!current())return;
    try{await this.commitRoom(room,()=>room.change(s=>{
     if(!current()||this.adapter.matchesChat?.(room.state)===false)throw Error(returnToChat);
     s.mapDescriptor=updated.descriptor;
     if(map.hasOpening!==false&&typeof map.opening==='string'&&s.baseHistory?.[0]?.role==='assistant')s.baseHistory[0].content=map.opening;
    }),undefined,inventory.record);}
    catch(error){
     // An aborted controller continuation can follow a successful durable transaction.
     const saved=await this.library.host(room.state.id).catch(()=>undefined);
     if(saved?.state.mapDescriptor?.hash!==updated.descriptor.hash&&current())await this.adapter.mapStore.remove(key);
     throw error;
    }
    if(!current())return;
    if(!this.hostPersistence)await this.adapter.mapStore.put?.('inventory:'+room.state.id,inventory.record);
    if(!current())return;
    void this.adapter.mapStore.remove(hostMapKey(room.state.id,previous.descriptor.hash)).catch(()=>{});
    void this.adapter.mapStore.remove(hostMapKey(room.state.id)).catch(()=>{});
    this.scripts=scripts;this.inventory=inventory.groups;this.inventoryWire=inventory.wire;this.mapWire=updated;this.installedPlayers=new WeakSet();
    this.broadcast();
   }catch(error){
    if(current()&&this.adapter.matchesChat?.(room.state)!==false)throw error;
   }
  })();
  this.mapTask=task;
  try{
   await task;
   if(this.mapTask===task&&this.mapReadError){
    if(this.error===this.mapReadError){this.error='';this.emit();}
    this.mapReadError=null;
   }
  }catch(error){
   if(this.mapTask===task)this.mapReadError=error.message;
   throw error;
  }finally{if(this.mapTask===task){this.mapTask=null;this.flushMapRefresh();}}
 }
 sendState(conn,id,snapshot){
  const frame={type:'state',myId:id,view:this.roomView(id,{...this.viewExtras(),mapsReady:this.mapsReady(false)},snapshot,!this.chatSnapshotSent?.has(conn))};
  if(this.mapWire&&this.meter.peers.has(conn))frame.view.mapMeters=this.meter.snapshot();
  const {results}=frame.view;
  if(this.gamePeers?.has(conn))frame.view.gameProtocol=gameProtocol;
  if(this.resultStreams.has(conn)&&this.resultFrames.get(conn)===results)delete frame.view.results;
  if(conn.serialization==='json'&&frameEncoder.encode(JSON.stringify(frame)).length>=maxJsonFrameBytes){
   conn.send({type:'error',message:'房间记录已超过旧版传输上限，请更新联机大厅后重连。'});
   return;
  }
  conn.send(frame);
  if(this.chatStreams?.has(conn))this.chatSnapshotSent?.add(conn);
  if(this.resultStreams.has(conn))this.resultFrames.set(conn,results);
 }
 broadcast(){
  if(!this.room)return;
  this.finishPresetTurn();
  this.flushMapRefresh();
  this.syncCountdown();
  const snapshot=this.resultSnapshot();
  const {id,chat,chatEpoch,phase}=this.room.state;
  const previous=this.view;
  // The local UI already consumes immutable messages from broadcastChat.
  // Other room updates keep that same history within an epoch.
  const localChat=previous?.id===id&&previous.chatEpoch===chatEpoch&&previous.chat.length===chat.length?previous.chat:chat;
  this.view=this.roomView(this.myId,{...this.viewExtras(),chat:localChat,startAt:this.countdown?.at??null,mapsReady:this.mapsReady(phase==='lobby')},snapshot,false);
  this.view.gameProtocol=gameProtocol;
  for(const [conn,id]of this.connections)if(conn.open)this.sendState(conn,id,snapshot);
  this.scriptSync.publish();
  for(const conn of this.waiting)if(conn.open)conn.send(this.seatSnapshot());
  this.reportPersistenceError(this.broadcastGame(false));
  this.emit();
  this.scheduleGeneration();
 }
 broadcastChat(message){
  const {id:roomId,chatEpoch,revision,chat}=this.room.state;
  this.view={...this.view,chatEpoch,revision,chat};
  const update={type:'chat-update',roomId,chatEpoch,revision,message:message??null};
  for(const [conn,id]of this.connections){
   if(!conn.open)continue;
   if(this.chatStreams?.has(conn))conn.send(update);
   else this.sendState(conn,id);
  }
  this.emit('chat');
 }
 canStart(){
  return this.connected&&!this.hostChatPaused&&this.room?.canStart()&&this.mapsReady();
 }
 stopCountdown(){
  clearTimeout(this.countdown?.timer);
  this.countdown=null;
 }
 syncCountdown(){
  if(!this.canStart()){
   this.stopCountdown();
   return;
  }
  if(this.countdown||this.startTask)return;
  const countdown={at:Date.now()+countdownDuration};
  this.countdown=countdown;
  countdown.timer=setTimeout(()=>{
   if(this.countdown!==countdown)return;
   void this.start().catch(error=>{
    if(this.countdown!==countdown)return;
    this.stopCountdown();
    this.view={...this.view,startAt:null,startInMs:null};
    this.error=error.message;
    this.emit();
   });
  },countdownDuration);
 }
 async start(){
  this.requireHost();
  if(this.startTask)return this.startTask;
  const room=this.room,countdown=this.countdown;
  const task=(async()=>{
   this.refreshHostChat();
   if(this.hostChatPaused)throw Error(returnToChat);
   if(!room.canStart())throw Error('请等待至少两名玩家上线并准备');
   if(this.mapWire)await this.refreshRoomMap();
   if(this.room!==room||this.closed||countdown&&this.countdown!==countdown)return false;
   if(!this.mapsReady())throw Error('请等待所有玩家完成地图同步');
   const s=this.adapter.capture();
   const saved=this.commitRoom(room,()=>{
    if(this.adapter.matchesChat?.(s)===false)throw Error(returnToChat);
    if(!this.mapsReady())throw Error('请等待所有玩家完成地图同步');
    room.start(s.binding,s.history,s.chatRef);
   });
   if(saved?.then)await saved;
   this.hostChatPaused=false;
   this.broadcast();
   this.scriptSync.publish(true);
   return true;
  })();
  this.startTask=task;
  try{return await task;}finally{
   if(this.startTask===task){
    this.startTask=null;
    if(this.room===room&&this.countdown!==countdown&&this.canStart())this.broadcast();
   }
  }
 }
 refreshHostChat(){
  const room=this.room;
  if(this.mode!=='host'||!room?.state.binding||room.state.phase==='ended')return;
  const paused=this.adapter.matchesChat?.(room.state)===false;
  if(paused===this.hostChatPaused)return;
  this.hostChatPaused=paused;
  if(paused&&room.state.phase==='generating'){
   this.roundAbort?.abort();
   this.adapter.cancel();this.processors.cancel();
   const attempt=room.state.attemptId,notice='房主切换了聊天，本轮行动已保留，可以重试';
   this.reportPersistenceError(afterCommit(this.commitRoom(room,()=>room.fail(attempt,notice,{notice})),
    ()=>this.broadcast()));
  }
  this.broadcast();
 }
 scheduleGeneration(){
  const room=this.room;
  const ready=()=>this.mode==='host'&&this.room===room&&this.connected&&!this.hostChatPaused
   &&room?.state.phase==='ready'&&!this.presetChanges?.size&&this.mapsReady(false)&&this.generationPreparation?.room!==room;
  if(!ready()||this.queuedGeneration===room)return;
  this.queuedGeneration=room;
  queueMicrotask(()=>{
   if(this.queuedGeneration!==room)return;
   this.queuedGeneration=null;
   if(ready())this.reportPersistenceError(this.generate({automatic:true}));
  });
 }
 async generate({automatic=false}={}){
  this.requireHost();
  const room=this.room;
  if(this.generationPreparation?.room===room)return;
  const preparation={room};
  this.generationPreparation=preparation;
  let retryPreparation=true;
  try{
   this.refreshHostChat();
   if(this.hostChatPaused){
    if(automatic)return;
    throw Error(returnToChat);
   }
   let revision;
   do{
    while(this.room===room&&this.presetChanges?.size)await Promise.all(this.presetChanges);
    if(this.room!==room||this.closed)return;
    revision=this.presetRevision;
    if(this.mapWire)await this.refreshRoomMap();
   }while(this.room===room&&!this.closed&&revision!==this.presetRevision);
   if(this.room!==room||this.closed)return;
   this.refreshHostChat();
   if(this.hostChatPaused||!this.mapsReady(false)){
    if(automatic)return;
    throw Error(this.hostChatPaused?returnToChat:'请等待在线队友完成地图同步');
   }
   if(room.state.nativePrepared){
    const prepared=room.state.nativePrepared;
    const current=()=>this.room===room&&!this.closed&&room.state.nativePrepared?.attempt===prepared.attempt&&
     this.adapter.matchesChat(room.state);
    const confirmed=await this.adapter.readPreparedNative(room.state,prepared,current,{retry:!automatic});
    if(!current())return;
    if(!confirmed)throw Error('酒馆尚未确认上次联机楼层已保存，可以重试确认');
    await this.commitRoom(room,()=>{
     if(!current())throw Error(returnToChat);
     room.confirmNative(prepared.attempt);
    });
    if(this.room!==room||this.closed)return;
    this.broadcast();
    this.adapter.renderPreparedNative?.(room.state,prepared,()=>this.room===room&&!this.closed);
    return;
   }
   if(automatic&&room.state.phase!=='ready')return;
   const saved=this.commitRoom(room,()=>{
    if(this.hostChatPaused||this.adapter.matchesChat?.(room.state)===false)throw Error(returnToChat);
    return room.beginGeneration();
   });
   const attempt=saved?.then?await saved:saved;
   this.generationPreparation=null;
   await this.generateAttempt(room,attempt);
  }catch(error){
   if(!automatic)throw error;
   retryPreparation=false;
   if(this.room===room&&!this.closed&&room.state.phase==='ready'){
    await this.commitRoom(room,()=>room.failBeforeGeneration(error?.message??error));
    this.broadcast();
   }
  }finally{
   if(this.generationPreparation===preparation){
    this.generationPreparation=null;
    if(retryPreparation)this.scheduleGeneration();
   }
  }
 }
 toggleProcessor(id){
  this.requireHost();
  const room=this.room;
  return afterCommit(this.commitRoom(room,()=>{
   if(room.state.phase==='generating')throw Error('请等本轮处理完毕');
   if(!this.processors.list().some(entry=>entry.id===id))throw Error('找不到已注册的联机脚本');
   room.change(s=>{
    const disabled=new Set(s.disabledProcessors??[]);
    if(disabled.has(id))disabled.delete(id);else disabled.add(id);
    s.disabledProcessors=[...disabled];
   });
  }),()=>this.broadcast());
 }
 async generateAttempt(room,attempt){
  const abort=this.roundAbort=new AbortController();
  const output={requireStatus:true},publication={};
  const reroll=room.state.generationKind==='reroll';
  const diagnostic={start:Date.now()};
  let stage='房主生成',processed;
  this.broadcast();
  const current=()=>!abort.signal.aborted&&this.room===room&&!this.closed&&room.state.phase==='generating'&&room.state.attemptId===attempt;
  try{
   const state=room.state;
   const processReply=async(raw)=>{
    if(!current())throw Error('本轮已取消或过期');
    diagnostic.reply=replySummary(raw);
    const content=generationReply(raw);
    if(content!==raw)diagnostic.reply=replySummary(content);
    stage='状态栏校验';
    splitReply(content,state.frozen.players,output);
    stage='回合处理与写入';
    return this.processors.run(content,reroll?room.state.round-1:room.state.round,attempt,
     reroll?'reroll':'round',room.state.disabledProcessors??[],()=>{if(current())this.broadcast();});
   };
   const canPrepare=!!this.hostPersistence&&!reroll&&!state.rpMoney&&!state.gameTable?.stake&&
    !!this.adapter.readPreparedNative;
   const prepare=canPrepare?async(raw,{integrity,pendingAction})=>{
    processed=await processReply(raw);
    return this.commitRoom(room,()=>{
     if(!current()||!this.adapter.matchesChat(room.state))throw Error(returnToChat);
     return room.prepareNative(attempt,processed,integrity,output,pendingAction);
    },abort.signal);
   }:undefined;
   let raw;
   try{raw=await this.adapter.generate(state,diagnostic,current,prepare,output,publication);}
   catch(error){
    if(stage!=='房主生成')throw error;
    throw providerFailure(providerFields(error?.response?.data??error,error))??error;
   }
   if(!current())return;
   this.refreshHostChat();
   if(!current())return;
   const prepared=room.state.nativePrepared;
   if(prepared?.attempt===attempt){
    stage='原生回合存档确认';
    const confirmed=await this.adapter.readPreparedNative(room.state,prepared,
     ()=>current()&&this.adapter.matchesChat(room.state));
    if(!current())return;
    if(!confirmed)throw Error('酒馆尚未确认联机楼层已保存，重试会核对存档，不会重新生成');
    await this.commitRoom(room,()=>{
     if(!current()||!this.adapter.matchesChat(room.state))throw Error(returnToChat);
     room.confirmNative(attempt);
    },abort.signal);
    if(this.room!==room||this.closed)return;
    this.broadcast();
    this.adapter.renderPreparedNative?.(room.state,prepared,()=>this.room===room&&!this.closed);
    return;
   }else{
    processed??=await processReply(raw);
   }
   if(!current())return;
   this.refreshHostChat();
   if(current()){
    const saved=this.commitRoom(room,()=>{
     if(!current()||this.adapter.matchesChat?.(room.state)===false)throw Error(returnToChat);
     room.commit(attempt,processed,output);
    },abort.signal);
    if(saved?.then)await saved;
    if(publication.end&&this.room===room&&!this.closed){
     // Publish exactly once. Both the managed and native render paths must
     // expose the committed floor before GENERATION_ENDED can read it.
     this.broadcast();
     await this.syncTranscript(true);
     return;
    }
   }
  }catch(e){
   if(!current())return;
   this.refreshHostChat();
   if(!current())return;
   const end=Date.now();
   // Fold an already available reason into the one failure transaction.
   // Slower TT diagnostics continue locally, without holding the retry button.
   const pending=diagnostic.marker&&this.adapter.readDiagnosticLog?this.failureLog(diagnostic,end):null;
   const log=pending?await Promise.race([pending,new Promise(resolve=>setTimeout(resolve,0))]):'无可用日志接口';
   if(!current())return;
   this.refreshHostChat();
   if(!current())return;
   const failure=classifyFailure(e,log,stage,diagnostic.reply);
   const record={开始时间:new Date(diagnostic.start).toISOString(),耗时毫秒:end-diagnostic.start,
    回合:reroll?room.state.round-1:room.state.round,席位:room.state.frozen?.players.map(p=>'user'+p.seat),
    阶段:stage,提示类别:failure.category,环境:diagnostic.environment??null,请求:diagnostic.request??null,
    ...(stage==='房主生成'&&diagnostic.step?{生成步骤:diagnostic.transport?'请求传输':diagnostic.step}:{}),
    ...(diagnostic.transport?{传输:diagnostic.transport}:{}),
    大厅收到的正文:diagnostic.reply??null,TT日志:log??'正在读取'};
   this.diagnostics=[record,...this.diagnostics].slice(0,3);
   // A missing receipt does not mean the provider failed. Retry the
   // existing staged result without paying for another story or processors.
   const preserveNative=room.state.nativePrepared?.attempt===attempt;
   const saved=this.commitRoom(room,()=>room.fail(attempt,failure.message,{preserveNative,notice:failure.notice}));
   if(saved?.then)await saved;
   if(pending&&log===undefined)void pending.then(result=>{
    if(this.room!==room||this.closed||!this.diagnostics.includes(record))return;
    const reason=stage==='回合处理与写入'?failure:classifyFailure(failure,result,stage,diagnostic.reply);
    record.TT日志=result;
    record.提示类别=reason.category;
    if(reason.message===failure.message||this.diagnostics[0]!==record||
     !room.explainFailure?.(attempt,failure.notice,reason.message))return;
    if(this.view?.error===failure.message){
     this.view={...this.view,error:reason.message};
     this.emit();
    }
   });
  }finally{
   if(this.roundAbort===abort)this.roundAbort=null;
   if(publication.end){
    if(this.room===room&&!this.closed&&room.state.attemptId===attempt&&this.adapter.matchesChat(room.state)){
     try{await publication.end();}catch(error){console.warn('[咩咩联机大厅] 生成结束通知',error);}
    }
   }else if(!current()&&this.room===room&&!this.closed&&this.view?.phase!=='generating'){
    // A cancellation may already have published its new view. For ordinary
    // failures broadcast below refreshes the view before transcript cleanup.
    void this.syncTranscript();
   }
  }
  this.broadcast();
 }
 async failureLog(diagnostic,end){
  if(!diagnostic.marker||!this.adapter.readDiagnosticLog)return '无可用日志接口';
  const room=this.room;
  const get=()=>this.adapter.readDiagnosticLog(diagnostic.marker,diagnostic.start,end);
  try{
   let log=await get();
   if(log==='未找到本次调用的日志'){
    await new Promise(resolve=>setTimeout(resolve,150));
    if(!this.closed&&this.room===room)log=await get();
   }
   return log??'日志不可读取';
  }catch{return '日志不可读取';}
 }
 proposeVote(id,kind,resultId,current=()=>true){
  const room=this.room;
  return afterCommit(this.commitRoom(room,()=>{
   if(!current())throw Error('联机席位已变更');
   if(this.hostChatPaused||this.transcriptError||!this.mapsReady(false)||!this.branchesReady())throw Error('请先恢复联机对话并同步地图');
   if([...this.connections.keys()].some(conn=>conn.open&&!this.votePeers?.has(conn)))throw Error('请让全队升级联机大厅后再发起投票');
   if(!this.branchFloors?.some(target=>target.id===resultId))throw Error('请等待剧情写入酒馆后再投票');
   return room.proposeVote(id,kind,resultId);
  }),vote=>{
   clearTimeout(this.voteTimer);
   this.voteTimer=setTimeout(()=>{
    if(this.room!==room||room.state.vote?.id!==vote.id)return;
    this.reportPersistenceError(afterCommit(this.commitRoom(room,()=>room.expireVote(vote.id)),()=>this.broadcast()));
   },Math.max(0,vote.expires-Date.now()));
  });
 }
 async runOperation(operation){
  const room=this.room;
  const original=room.state.chatRef;
  const current=()=>this.room===room&&!this.closed&&room.state.operation?.id===operation.id;
  try{
   this.refreshHostChat();
   if(this.hostChatPaused)throw Error(returnToChat);
   if(operation.kind==='reroll'){
    while(current()&&this.presetChanges?.size)await Promise.all(this.presetChanges);
    if(!current())return;
    const attempt=await this.commitRoom(room,()=>{
     if(!current())throw Error('联机回合已变更');
     return room.beginReroll(room.state.operation);
    });
    await this.generateAttempt(room,attempt);
   }else{
    this.broadcast();
    const binding=await this.adapter.branchChat(room.state,operation,current);
    if(!current())return;
    await this.commitRoom(room,()=>{
     if(!current())throw Error('联机回合已变更');
     room.commitBranch(room.state.operation,binding);
    });
    this.hostChatPaused=false;this.branchFloors=this.adapter.resultFloors(binding);
   }
  }catch(error){
   if(current()){
    if(operation.kind==='branch'&&original&&this.adapter.matchesChat?.(room.state)===false){
     try{await this.adapter.openLinkedChat({chatRef:original},current);}catch{/* The original chat remains on disk. */}
    }
    if(current())await this.commitRoom(room,()=>{
     if(current())room.failOperation(room.state.operation,error.message);
    });
   }
  }
  if(this.room===room)this.broadcast();
 }
 cancel(){
  this.requireHost();
  const room=this.room,attempt=room.state.attemptId;
  this.roundAbort?.abort();this.adapter.cancel();this.processors.cancel();
  const notice='已取消生成，可以重试';
  return afterCommit(this.commitRoom(room,()=>room.fail(attempt,notice,{notice})),()=>this.broadcast());
 }
 clearChat(){
  this.requireHost();
  const room=this.room;
  return afterCommit(this.commitRoom(room,()=>room.clearChat()),()=>this.broadcastChat());
 }
 async suspendHost(){
  this.requireHost();const room=this.room;
  const writer=this.hostPersistence;
  if(writer?.suspending)return false;
  if(writer)writer.suspending=true;
  let previous,linked;
  try{
   if(writer)await writer.tail;
   if(this.room!==room)return false;
   if(room.state.phase==='generating'||room.state.operation)throw Error('请等待本轮处理完成');
   previous=room.state.originChat;
   linked=this.adapter.matchesChat?.(room.state);
   this.close();
  }finally{
   if(writer)writer.suspending=false;
  }
  if(!previous||!linked)return true;
  const epoch=this.epoch;
  const current=()=>this.closed&&this.epoch===epoch;
  try{
   return await this.adapter.restoreHostOrigin(room.state,current);
  }catch(error){
   console.warn('[咩咩联机大厅] 已退房，恢复单人对话失败',error);
   return !current();
  }
 }
 async end(){
  this.requireHost();const room=this.room;
  this.roundAbort?.abort();this.adapter.cancel();this.processors.cancel();
  await this.commitRoom(room,()=>room.end());this.broadcast();
  await new Promise(resolve=>setTimeout(resolve,300));
  if(this.room===room)this.close();
 }
 async probeRoom(row){
  const prior=this.presence.get(row.id);
  if(prior?.pending)return;
  // Repainting a different room must not replace a still-current verdict with
  // "checking". Keep its original timestamp so a refresh never extends it.
  const status={pending:true,state:prior?.state??'unknown',at:prior?.at??0,abort:new AbortController()};
  this.presence.set(row.id,status);
  try{status.state=await checkPresence(row,status.abort.signal);}catch{status.state='unknown';}
  if(status.abort.signal.aborted){if(this.presence.get(row.id)===status)this.presence.delete(row.id);return;}
  status.pending=false;status.at=Date.now();
  if(!this.view)this.emit();
 }
 async resumeRoom(row,password){
  if(row.ended)throw Error('本局已经结束');
  if(row.role==='host')return this.host(null,null,true,'public',{roomId:row.id});
  // Presence is a hint. The authenticated handshake checks the pinned host, actual
  // room ID and whether it is accepting guests before any room state is joined.
  if(row.needsPassword&&!password)throw Error('请输入原房间密码');
  this.config=row.network??{};
  return this.join(row.invite,row.profile,row.seat,{password,roomId:row.id});
 }
 async buildMap(map,previous){
  return this.adapter.createHostChat?writeFiles(this.adapter.mapStore,map.roomId,sharedRoomMap(map),previous,{reuseSnapshot:true}):encodeRoomMap(map);
 }
 async readSavedMap(id,wire){
  return wire.descriptor.format===3?validateRoomMap(await readFiles(this.adapter.mapStore,id,wire.descriptor,{serve:wire})):decodeRoomMap(wire.descriptor,wire.data);
 }
 async readInventory(id){
  const stored=await this.adapter.mapStore.get?.('inventory:'+id);
  return stored?.format===3?readFiles(this.adapter.mapStore,id,stored,{channel:'inventory'}):stored;
 }
 async prepareInventory(map){
  const groups=roomInventory(map,await this.readInventory(map.roomId));
  const wire=this.adapter.createHostChat?await writeFiles(this.adapter.mapStore,map.roomId,groups,this.inventoryWire,{localOnly:true}):null;
  return {groups,wire,record:wire?.descriptor??groups};
 }
 async updateInventory(map){
  const {groups,wire,record}=await this.prepareInventory(map);
  await this.adapter.mapStore.put?.('inventory:'+map.roomId,record);
  this.inventoryWire=wire;
  return groups;
 }
 async storedMap(row){
  if(row.role==='guest'){
   const record=await this.adapter.mapStore.get('isolated:'+row.id);
   return record?.descriptor?this.readSavedMap(row.id,record):record?.map;
  }
  const saved=await this.library.host(row.id);
  const descriptor=saved?.state.mapDescriptor;
  if(!descriptor)return null;
  const wire=await this.adapter.mapStore.get(hostMapKey(row.id,descriptor.hash));
  return wire?this.readSavedMap(row.id,wire):null;
 }
 async deleteLocalRoom(row){
  if(this.view?.id===row.id)throw Error('请先离开这个房间');
  const saved=row.role==='host'?await this.library.host(row.id):null;
  const cached=await this.adapter.mapStore.get('isolated:'+row.id);
  if(this.view?.id===row.id||this.room?.state.id===row.id)throw Error('请先离开这个房间');
  await this.adapter.deleteRoomChats(row.id,saved?.state.chatRef??cached?.chatRef);
  await this.adapter.mapStore.forgetGuestRoom(row.id);
  if(saved?.state.mapDescriptor)await this.adapter.mapStore.remove(hostMapKey(row.id,saved.state.mapDescriptor.hash));
  if(this.guestResume.get()?.roomId===row.id)this.guestResume.clear();
  await this.adapter.mapStore.remove('inventory:'+row.id);
  await this.library.remove(row.id,saved);
  if(row.tokenKey?.startsWith(guestTokenPrefix)&&!this.library.list().some(r=>r.tokenKey===row.tokenKey))
    this.storage.removeItem(row.tokenKey);
  this.presence.get(row.id)?.abort?.abort();
  this.presence.delete(row.id);this.emit();
 }
 close(){
  const pendingPresets=this.presetWaiters;
  this.presetWaiters=this.presetChanges=null;
  for(const apply of pendingPresets??[])void Promise.resolve().then(()=>apply(()=>false)).catch(()=>{});
  this.retryFailure=null;this.retryStage=null;this.seatedConnection=null;
  this.finishAction(false);
  for(const requestId of this.teamChatReceipts.keys())this.finishTeamChat(requestId,false);
  this.chessInterruptedConnections.clear();
  this.roundAbort?.abort();this.roundAbort=null;
  this.hostStartup?.abort();this.hostStartup=null;
  this.guestStartup?.abort();this.guestStartup=null;
  for(const status of this.presence.values())status.abort?.abort();
  this.adapter.resetRoomCard?.();
  this.hostPersistence=null;
  this.diagnostics=[];
  this.queuedGeneration=null;this.generationPreparation=null;
  this.inventoryWire=null;this.inventory=null;this.actionError='';this.chatError='';
  this.resultCache=null;
  clearTimeout(this.gameTimer);this.gameRequest?.finish();this.gameRequest=null;
  this.gameView=null;this.gameError='';this.gameRevision=0;this.gameRestoring=false;
  if(this.mode==='host')this.adapter.cancel();this.processors.cancel();this.adapter.releaseMapPreset?.();clearTimeout(this.mapTimer);this.mapTimer=null;this.mapDirty=false;this.mapReadError=null;this.stopCountdown();this.startTask=null;clearTimeout(this.voteTimer);clearTimeout(this.nativeTimer);this.nativeTimer=null;this.nativePending?.clear();this.nativeWork=null;this.attachments.reset(true);this.floorAcknowledged=null;this.mapTask=null;this.leaving?.finish();this.leaving=null;this.expectedRoom=null;this.guestTokenKey=null;this.retryRevokedJoin=false;this.hostChatPaused=false;this.resend=false;this.closed=true;this.epoch++;clearTimeout(this.retry);this.retry=null;this.retryDelay=undefined;this.connection?.close();this.peer?.destroy();this.connections.clear();this.waiting.clear();this.requests.clear();this.pending=[];this.connected=false;this.view=null;this.room=null;this.mode='none';this.seats=[];this.seatPhase=null;this.access=null;this.resetMapSync();this.mapWire=null;this.mapChat=null;this.appliedBranch=null;this.branchAcknowledged=null;this.transcriptTask=null;this.transcriptError='';this.scriptSync.close();this.emit();
 }
}
