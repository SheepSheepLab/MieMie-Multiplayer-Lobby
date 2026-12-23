import {openPeer,validateIncoming,anonymousWait,startHeartbeat,hostUnavailable,guestChannel,releaseReplacedAttempt} from './transport.mjs';
import {trackIce,watchTransportEnd,watchUnansweredOffer} from './ice.mjs';
import {roomCode,nonce,fingerprint,passwordKey,proof,verifyProof,sign,verify,transcript,parseShort} from './short-auth.mjs';
export const peerIdFor=code=>'miemie-lobby-v3-'+code;
export async function allocatePeer(config,create=openPeer,choose=roomCode,signal){
 let delay=100;
 for(;;){
  signal?.throwIfAborted();
  const code=choose();
  try{return {peer:await create(peerIdFor(code),config,signal),code};}
  catch(error){
   if(error.type!=='unavailable-id')throw error;
   // Only a newly allocated number may change. Never reconnect to a different host.
   await new Promise((resolve,reject)=>{
    signal?.throwIfAborted();
    const abort=()=>{clearTimeout(timer);reject(signal.reason);};
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},delay);
    signal?.addEventListener('abort',abort,{once:true});
   });
   delay=Math.min(2000,delay*2);
  }
 }
}
export function listenShort(peer,key,callbacks){const connections=new Map();let pending=0,windowStart=Date.now(),attempts=0;
 const hostId=peer.id??key.peerId;
 peer.on('connection',conn=>{
 if(Date.now()-windowStart>60000){windowStart=Date.now();attempts=0;}
 if(++attempts>60){conn.close();return;}
 releaseReplacedAttempt(connections,conn);
 if(pending>=16){conn.close();return;}
 pending++;
 let stage='hello',context='',serverNonce='',clientNonce='',busy=false,counted=true,closed=false;
 const release=()=>{if(counted){pending--;counted=false;}};
 const stopTransport=watchTransportEnd(conn,()=>{finish();conn.close();});
 const finish=()=>{
  if(closed)return;
  closed=true;stopTransport();guard.pause();release();connections.delete(conn);callbacks.closed(conn);
 };
 const guard=anonymousWait(conn,20000,()=>{finish();conn.close();});
 connections.set(conn,finish);
 const process=async m=>{
  if(closed)return;
  const verified=stage==='verified';
  validateIncoming(m,verified,verified&&m?.type==='action'&&callbacks.publicAction?.(conn,m),verified&&m?.type==='chat'&&callbacks.teamChat?.(conn),verified&&m?.type==='action'&&callbacks.privateAction?.(conn,m));
  if(stage==='hello'){
   if(m.type==='room-presence'&&callbacks.presence){
    const status=await callbacks.presence(m);
    if(conn.open)conn.send(status??{online:false});
    return;
   }
   if(m.type!=='hello3'||typeof m.nonce!=='string'||!/^[\w-]{32}$/.test(m.nonce))throw Error('请使用 0.3.0 或更新版本加入');
   guard.pause();
   clientNonce=m.nonce;serverNonce=nonce();
   const fp=await fingerprint(key.publicKey);
   context=transcript(hostId,clientNonce,serverNonce,fp,key.password?.salt);
   const signature=await sign(key.privateKey,context);
   if(closed||!conn.open)return;
   stage='auth';guard.resume();
   conn.send({type:'challenge3',publicKey:key.publicKey,nonce:serverNonce,salt:key.password?.salt||'',signature});
   return;
  }
  if(stage==='auth'){
   guard.pause();
   if(m.type!=='auth3'||(key.password&&!await verifyProof(key.password.key,'guest:'+context,m.proof)))throw Error('入房密码不正确');
   const response={type:'welcome3',proof:key.password?await proof(key.password.key,'host:'+context):'',signature:await sign(key.privateKey,'welcome:'+context)};
   if(callbacks.ready&&!await callbacks.ready)return;
   if(closed||!conn.open)return;
   stage='verified';release();conn.send(response);callbacks.connected(conn);return;
  }
  if(m.type==='ping'){conn.send({type:'pong'});callbacks.heartbeat?.(conn);}else await callbacks.message(conn,m);
 };
 conn.on('data',m=>{if(closed)return;if(busy&&stage!=='verified'){conn.close();return;}busy=true;Promise.resolve(process(m)).catch(e=>{if(conn.open)conn.send({type:'error',message:e.message,requestId:m?.requestId});if(stage!=='verified'){finish();setTimeout(()=>conn.close(),100);}}).finally(()=>{busy=false;});});
 conn.on('close',finish);conn.on('error',()=>{finish();conn.close();});
 });return ()=>{for(const [c,finish] of connections){finish();c.close();}};
}
export async function connectShort(peer,invitation,access,callbacks){
 callbacks.signal?.throwIfAborted();
 const info=parseShort(invitation),clientNonce=nonce(),peerId=peerIdFor(info.code);
 return new Promise((resolve,reject)=>{const conn=guestChannel(peer,peerId,callbacks);if(!conn)throw Error('信令连接已断开，请重新连接');let stage='challenge',context='',pub=null,fp='',key='',stopHeartbeat,chain=Promise.resolve(),settled=false;
 const ice=trackIce(conn,peer,()=>fail(ice.error(),false));
 const stopTransport=watchTransportEnd(conn,failed=>fail(failed?ice.error():'与房主的连接已关闭',false));
 const stopRecovery=watchUnansweredOffer(conn,callbacks.recovery,()=>fail('与房主的连接已关闭',false));
 const stopHandshake=()=>{
  callbacks.signal?.removeEventListener('abort',abort);stopTransport();stopRecovery?.();ice.stop();
  peer.off('error',peerError);peer.off('disconnected',signalingClosed);peer.off('close',signalingClosed);
 };
 const fail=(message,fatal=true)=>{
  if(!settled){settled=true;const e=message instanceof Error?message:Error(message);e.fatal=fatal;reject(e);}
  stopHandshake();stopHeartbeat?.();conn.close();
 };
 const abort=()=>fail(callbacks.signal.reason,false);
 const signalingClosed=()=>fail('与 PeerJS 信令服务的连接已断开，请检查网络或代理。',false);
 const peerError=e=>{
  if(e.type==='peer-unavailable'){
   fail(hostUnavailable(),false);
  }else if(['network','socket-error','socket-closed','disconnected','server-error'].includes(e.type))signalingClosed();
 };
 callbacks.signal?.addEventListener('abort',abort,{once:true});
 peer.on('error',peerError);peer.on('disconnected',signalingClosed);peer.on('close',signalingClosed);
 const hello=()=>{if(!settled)conn.send({type:'hello3',nonce:clientNonce});};
 const process=async m=>{if(settled&&stage!=='verified')return;if(m?.type==='error'&&stage!=='verified'){fail(m.message||'入房失败');return;}
  if(stage==='challenge'){if(m?.type!=='challenge3'||typeof m.nonce!=='string'||!/^[\w-]{32}$/.test(m.nonce)||!(m.salt===''||/^[\w-]{32}$/.test(m.salt)))throw Error('房主认证数据无效');pub=m.publicKey;fp=await fingerprint(pub);const expected=info.fingerprint||access.fingerprint;if(expected&&fp!==expected)throw Error('房间号对应的房主身份已改变，请向房主取得新的完整邀请');context=transcript(peerId,clientNonce,m.nonce,fp,m.salt);if(!await verify(pub,context,m.signature))throw Error('房主签名校验失败');if(m.salt){key=access.passwordKey?.salt===m.salt?access.passwordKey.key:await passwordKey(access.password||'',m.salt);if(settled)return;access.passwordKey={salt:m.salt,key};}else if(access.password)throw Error('此房间没有设置密码，与输入的邀请不符');const answer=m.salt?await proof(key,'guest:'+context):'';if(settled)return;stage='welcome';conn.send({type:'auth3',proof:answer});return;}
  if(stage==='welcome'){if(m?.type!=='welcome3'||!await verify(pub,'welcome:'+context,m.signature)||(key&&!await verifyProof(key,'host:'+context,m.proof)))throw Error('房主密码证明校验失败');if(settled)return;access.fingerprint=fp;access.password='';callbacks.authenticated?.(fp);if(settled)return;stage='verified';stopHandshake();stopHeartbeat=startHeartbeat(conn,callbacks.liveRecovery);settled=true;resolve(conn);return;}
  if(m?.type!=='pong')callbacks.message(m);
 };
 conn.on('data',m=>{chain=chain.then(()=>process(m)).catch(e=>fail(e.message));});
 conn.on('close',()=>{stopHandshake();stopHeartbeat?.();if(stage==='verified')callbacks.closed();if(!settled){settled=true;const e=Error('与房主的连接已关闭');e.fatal=false;reject(e);}});
 conn.on('error',e=>fail(!conn.open&&e.type==='negotiation-failed'?ice.error():e.message,false));
 if(callbacks.signal?.aborted)abort();
 else if(conn.open)hello();else conn.once('open',hello);
 });
}
