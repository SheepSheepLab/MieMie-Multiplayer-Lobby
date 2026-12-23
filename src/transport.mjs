import Peer from 'peerjs';
import {peerIceOptions,probeRoute,trackIce,watchTransportEnd,watchUnansweredOffer} from './ice.mjs';
const enc=new TextEncoder();
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const bytes=s=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
export const secret=()=>b64(crypto.getRandomValues(new Uint8Array(24)));
// PeerJS accepts alphanumeric segments separated by a single hyphen.
const newPeerId=()=> 'mm-'+Array.from(crypto.getRandomValues(new Uint8Array(24)),byte=>byte.toString(16).padStart(2,'0')).join('');
const fingerprint=async jwk=>b64(await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify({kty:jwk.kty,crv:jwk.crv,x:jwk.x,y:jwk.y}))));
export async function identity(){if(!crypto.subtle)throw Error('创建房间需要 HTTPS 或 localhost 的安全网页环境');const k=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);return {publicKey:await crypto.subtle.exportKey('jwk',k.publicKey),privateKey:await crypto.subtle.exportKey('jwk',k.privateKey),secret:secret(),peerId:newPeerId()};}
export async function inviteFor(key){return `MM1.${key.peerId}.${key.secret}.${await fingerprint(key.publicKey)}`;}
export function parseInvite(value){const a=value.trim().split('.');if(a.length!==4||a[0]!=='MM1'||!a.slice(1).every(x=>/^[\w-]+$/.test(x)))throw Error('邀请码格式不正确');return {peerId:a[1],secret:a[2],fingerprint:a[3]};}
export function openPeer(id,config={},signal,PeerType=Peer){
 const options=peerIceOptions(config,signal);
 const open=resolved=>new Promise((resolve,reject)=>{
  signal?.throwIfAborted();
  const peer=new PeerType(id,{debug:0,...resolved});
  let settled=false;
  const cleanup=()=>{
   signal?.removeEventListener('abort',abort);
   peer.off('open',opened);peer.off('error',failed);peer.off('close',disconnected);peer.off('disconnected',disconnected);
  };
  const opened=()=>{if(settled)return;settled=true;cleanup();resolve(peer);};
  const failed=error=>{if(settled)return;settled=true;cleanup();peer.destroy();reject(error);};
  const abort=()=>failed(signal.reason);
  const disconnected=()=>failed(Error('已与信令服务断开，请检查网络。'));
  signal?.addEventListener('abort',abort,{once:true});
  peer.on('open',opened);peer.on('error',failed);peer.on('close',disconnected);peer.on('disconnected',disconnected);
  if(signal?.aborted)abort();
 });
 return options.then?options.then(open):open(options);
}

// PeerJS reassembles its binary fragments before this boundary. Validate the
// sender and channel envelope, never the serialized length of a business value.
const actionKeys=new Set(['type','id','requestId','round','content','segments']);
const chatKeys=new Set(['type','id','requestId','round','chatEpoch','content']);
const onlyFields=(value,keys)=>Object.keys(value).every(k=>keys.has(k));
export function validateIncoming(message,verified,publicActionBody,teamChatBody,privateActionBody){
 const invalid=()=>{throw Error('消息格式错误');};
 if(!message||typeof message!=='object'||Array.isArray(message)||typeof message.type!=='string')invalid();
 if(!verified){
  if(!['hello','hello3','auth3','room-presence'].includes(message.type))invalid();
  return; // The selected handshake verifies its own transcript, nonce and proof.
 }
 switch(message.type){
  case 'join':
  case 'persona':{
   const profile=message.profile;
   if(!profile||Array.isArray(profile)||typeof profile!=='object'||typeof profile.name!=='string'
    ||(profile.description!=null&&typeof profile.description!=='string')
    ||Object.keys(profile).some(k=>k!=='name'&&k!=='description')
    ||(message.type==='join'&&Object.hasOwn(message,'requestId')))invalid();
   break;
  }
  case 'action':
   if(!onlyFields(message,actionKeys))invalid();
   if(publicActionBody&&typeof message.content==='string'&&message.segments===undefined)return;
   if(privateActionBody&&Array.isArray(message.segments)&&message.content===undefined)return;
   invalid();
   break;
  case 'chat':
   if(!teamChatBody||!onlyFields(message,chatKeys)||typeof message.content!=='string')invalid();
   break;
 }
}

// PeerJS announces an incoming connection before WebRTC can carry any proof.
// Charge only time spent waiting for an anonymous peer on an open channel.
export function anonymousWait(conn,remaining,expire){
 let timer,started;
 const resume=()=>{
  if(timer!==undefined||!conn.open)return;
  started=Date.now();
  timer=setTimeout(expire,remaining);
 };
 const pause=()=>{
  conn.off('open',resume);
  if(timer===undefined)return;
  clearTimeout(timer);timer=undefined;
  remaining=Math.max(0,remaining-Math.max(0,Date.now()-started));
 };
 if(conn.open)resume();else conn.once('open',resume);
 return {resume,pause};
}

// The keepalive protocol only exists after receipt of a verified welcome.
export function startHeartbeat(conn,recovery){
 // Background tabs may suspend timers and message delivery together. A late
 // ping says nothing about the channel. Let the browser report actual loss.
 const stop=watchTransportEnd(conn,()=>conn.close());
 const pc=conn.peerConnection;
 let pending=false,cancelProbe;
 const interrupted=()=>conn.open&&recovery?.seated()&&
  (pc?.iceConnectionState==='disconnected'||pc?.connectionState==='disconnected');
 const resumed=()=>{
  pending=false;cancelProbe?.();
  conn.off('data',resumed);
  pc?.removeEventListener?.('iceconnectionstatechange',changed);
  pc?.removeEventListener?.('connectionstatechange',changed);
 };
 const changed=()=>{if(!interrupted())resumed();};
 const timer=setInterval(()=>{
  if(!conn.open)return;
  // One unanswered ping while WebRTC itself reports disconnection justifies
  // looking for a route, never dropping the seat. Any reply cancels the probe.
  if(interrupted()){
   if(!pending){
    pending=true;conn.on('data',resumed);
    pc.addEventListener?.('iceconnectionstatechange',changed);
    pc.addEventListener?.('connectionstatechange',changed);
   }else if(!cancelProbe){
    cancelProbe=probeRoute(conn,recovery,interrupted,()=>{cancelProbe=null;});
   }
  }else if(pending)resumed();
  conn.send({type:'ping'});
 },10000);
 return ()=>{clearInterval(timer);stop();resumed();};
}

export function guestChannel(peer,host,callbacks){
 if(callbacks.channel)return callbacks.channel;
 const options={reliable:true,serialization:'binary'};
 if(callbacks.replaces)options.metadata={replaces:callbacks.replaces};
 return peer.connect(host,options);
}

// PeerJS doesn't notify the other side when a channel fails before open.
// A relay retry uses the same signaling peer and identifies its own failed
// attempt. It cannot replace a working channel or another peer's offer.
export function releaseReplacedAttempt(connections,conn){
 const id=conn.metadata?.replaces;
 if(!conn.peer||typeof id!=='string'||!id)return;
 for(const [old,finish] of connections){
  if(old.peer!==conn.peer||old.connectionId!==id||old.open)continue;
  finish();old.close();break;
 }
}

export function listen(peer,key,callbacks){
 const pending=new Map();
 peer.on('connection',conn=>{
  releaseReplacedAttempt(pending,conn);
  let verified=false,signing=false;
  const guard=anonymousWait(conn,15000,()=>conn.close());
  const stopTransport=watchTransportEnd(conn,()=>{finish();conn.close();});
  const finish=()=>{
   guard.pause();stopTransport();
   if(pending.delete(conn))callbacks.closed(conn);
  };
  pending.set(conn,finish);
  conn.on('data',async m=>{
   if(!pending.has(conn))return;
   try{
    validateIncoming(m,verified,verified&&m?.type==='action'&&callbacks.publicAction?.(conn,m),
     verified&&m?.type==='chat'&&callbacks.teamChat?.(conn),verified&&m?.type==='action'&&callbacks.privateAction?.(conn,m));
    if(!verified){
     if(signing){conn.close();return;}
     if(m.type==='room-presence'&&callbacks.presence){
      const status=await callbacks.presence(m);
      if(conn.open)conn.send(status??{online:false});
      return;
     }
     if(m.type!=='hello'||m.secret!==key.secret||typeof m.nonce!=='string'||m.nonce.length>100)throw Error('邀请码无效');
     signing=true;guard.pause();
     const privateKey=await crypto.subtle.importKey('jwk',key.privateKey,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
     const signature=b64(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,enc.encode(`${key.peerId}:${m.nonce}`)));
     if(callbacks.ready&&!await callbacks.ready)return;
     if(!pending.has(conn)||!conn.open)return;
     verified=true;
     conn.send({type:'welcome',publicKey:key.publicKey,signature});
     callbacks.connected(conn);
    }else if(m.type==='ping'){
     conn.send({type:'pong'});callbacks.heartbeat?.(conn);
    }else await callbacks.message(conn,m);
   }catch(e){
    if(conn.open)conn.send({type:'error',message:e.message,requestId:m?.requestId});
    if(!verified)conn.close();
   }
  });
  conn.on('close',finish);
  conn.on('error',()=>{finish();conn.close();});
 });
 return ()=>{for(const [c,finish] of pending){finish();c.close();}};
}
// A functioning signal server can report that the host is not registered.
// This is distinct from losing our own connection to the signal server.
export function hostUnavailable(){
 return Object.assign(Error('信令服务未找到房主。请确认房间号、房主大厅在线，且两端使用同一个信令服务。'),{code:'peer-unavailable'});
}
export async function connect(peer,invite,callbacks){
 callbacks.signal?.throwIfAborted();
 const info=parseInvite(invite),nonce=secret();
 return new Promise((resolve,reject)=>{
  const conn=guestChannel(peer,info.peerId,callbacks);
  if(!conn)throw Error('信令连接已断开，请重新连接');
  const ice=trackIce(conn,peer,()=>fail(ice.error()));
  const stopTransport=watchTransportEnd(conn,failed=>fail(failed?ice.error():Error('连接已关闭')));
  const stopRecovery=watchUnansweredOffer(conn,callbacks.recovery,()=>fail(Error('连接已关闭')));
  let verified=false,finished=false,stopHeartbeat;
  const stopHandshake=()=>{
   stopTransport();stopRecovery?.();ice.stop();peer.off('error',peerError);peer.off('disconnected',signalingClosed);peer.off('close',signalingClosed);
   callbacks.signal?.removeEventListener('abort',abort);
  };
  const fail=error=>{
   if(finished)return;
   finished=true;stopHandshake();stopHeartbeat?.();
   if(!verified)reject(error);
   conn.close();
  };
  const abort=()=>fail(callbacks.signal.reason);
  const signalingClosed=()=>fail(Error('与 PeerJS 信令服务的连接已断开，请检查网络或代理。'));
  const peerError=error=>{
   if(error.type==='peer-unavailable')fail(hostUnavailable());
   else if(['network','socket-error','socket-closed','disconnected','server-error'].includes(error.type))signalingClosed();
  };
  peer.on('error',peerError);peer.on('disconnected',signalingClosed);peer.on('close',signalingClosed);
  callbacks.signal?.addEventListener('abort',abort,{once:true});
  const hello=()=>{if(!finished)conn.send({type:'hello',secret:info.secret,nonce});};
  // A seat snapshot can arrive while the welcome signature is being verified.
  let chain=Promise.resolve();
  const process=async m=>{
   if(finished)return;
   try{
    if(!verified){
     if(m.type!=='welcome'||await fingerprint(m.publicKey)!==info.fingerprint)throw Error('房主身份校验失败');
     const pub=await crypto.subtle.importKey('jwk',m.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
     if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},pub,bytes(m.signature),enc.encode(`${info.peerId}:${nonce}`)))throw Error('房主签名无效');
     if(finished||verified)return;
     verified=true;stopHandshake();stopHeartbeat=startHeartbeat(conn,callbacks.liveRecovery);resolve(conn);
    }else if(m.type!=='pong')callbacks.message(m);
   }catch(e){if(!verified)e.fatal=true;fail(e);}
  };
  conn.on('data',m=>{chain=chain.then(()=>process(m));});
  conn.on('close',()=>{if(verified)callbacks.closed();fail(Error('连接已关闭'));});
  conn.on('error',e=>fail(!conn.open&&e.type==='negotiation-failed'?ice.error():e));
  if(callbacks.signal?.aborted)abort();
  else if(conn.open)hello();else conn.once('open',hello);
 });
}
