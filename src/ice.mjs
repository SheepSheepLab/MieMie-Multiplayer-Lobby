// PeerJS still lists the TURN service it retired. STUN helps discover direct routes.
const publicStun=[
 {urls:'stun:stun.cloudflare.com:3478'},
 {urls:'stun:stun.l.google.com:19302'},
];
const urlsOf=server=>Array.isArray(server?.urls)?server.urls:[server?.urls];
export const hasTurn=config=>config?.iceServers?.some(server=>urlsOf(server).some(url=>/^turns?:/i.test(url??'')))??false;
const defaultTurnUrl=typeof __MIEMIE_TURN_CREDENTIAL_URL__==='string'?__MIEMIE_TURN_CREDENTIAL_URL__:'';
// The built-in coturn service signs expiring usernames. Repeated attempts
// from one room must not exhaust the shared-IP issuance quota. Keep only
// those credentials in memory, scoped to that room's network options.
const roomTurn=new WeakMap();

// WebKit rejects the explicit UDP query on plain turn: URLs. UDP is already
// the default for turn:. Keep TCP, TURN/TLS and the caller's configuration intact.
const iceUrl=url=>typeof url==='string'&&/^turn:/i.test(url)?url.replace(/\?transport=udp$/i,''):url;
const iceServer=server=>!server?server:{...server,urls:Array.isArray(server.urls)?server.urls.map(iceUrl):iceUrl(server.urls)};

export function peerIceOptions(settings,signal){
 signal?.throwIfAborted();
 const {config,turnCredentialUrl,iceServers,...options}=Array.isArray(settings)?{iceServers:settings}:settings;
 const peerOptions={...options,config:{iceServers:iceServers??publicStun,sdpSemantics:'unified-plan',...config}};
 if(Array.isArray(peerOptions.config.iceServers))peerOptions.config.iceServers=peerOptions.config.iceServers.map(iceServer);
 const endpoint=turnCredentialUrl??(config?.iceServers||iceServers?'':defaultTurnUrl);
 if(!endpoint)return peerOptions;
 const url=new URL(endpoint);
 if(url.username||url.password||!(url.protocol==='https:'||
  (url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))){
  throw Error('TURN 凭据服务需要 HTTPS 地址');
 }
 return appendTurnCredentials(peerOptions,url,signal,turnCredentialUrl==null?settings:null);
}

async function appendTurnCredentials(options,url,signal,room){
 const attach=servers=>({...options,config:{...options.config,iceServers:[...options.config.iceServers,...servers]}});
 const cached=room&&roomTurn.get(room);
 if(cached&&cached.until>Date.now())return attach(cached.servers);
 try{
  const response=await fetch(url,{credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal});
  if(!response.ok)throw Error();
  const {iceServers}=await response.json();
  signal?.throwIfAborted();
  if(!Array.isArray(iceServers))throw Error();
  const servers=[];
  for(const server of iceServers){
   const urls=urlsOf(server).filter(url=>typeof url==='string'&&/^turns?:[^\s@/?#]+(?:\?transport=(?:udp|tcp))?$/i.test(url));
   if(urls.length&&typeof server.username==='string'&&server.username&&typeof server.credential==='string'&&server.credential){
    servers.push({urls:urls.map(iceUrl),username:server.username,credential:server.credential});
   }
  }
  if(!servers.length)throw Error();
  if(room){
   const until=servers.reduce((min,s)=>Math.min(min,Number(/^(\d+):/.exec(s.username)?.[1])*1000),Infinity);
   if(Number.isSafeInteger(until)&&until>Date.now())roomTurn.set(room,{servers,until});
  }
  return attach(servers);
 }catch{
  signal?.throwIfAborted();
  if(options.config.iceTransportPolicy==='relay'&&!hasTurn(options.config))throw Error('无法取得 TURN 连接凭据，请检查中继服务是否在线');
  return {...options,turnServiceUnavailable:true};
 }
}

// A failed DTLS transport need not produce an ICE failure. PeerJS also omits
// DataConnection.close if the browser closes the PC before the channel opens.
// "disconnected" is recoverable, so don't tear the connection down on it.
export function watchTransportEnd(conn,end){
 const pc=conn.peerConnection;
 if(!pc?.addEventListener)return ()=>{};
 const events=['connectionstatechange','iceconnectionstatechange','signalingstatechange'];
 const stop=()=>{for(const name of events)pc.removeEventListener(name,changed);};
 function changed(){
  const failed=pc.connectionState==='failed'||pc.iceConnectionState==='failed';
  if(!failed&&pc.connectionState!=='closed'&&pc.iceConnectionState!=='closed'&&pc.signalingState!=='closed')return;
  stop();end(failed);
 }
 for(const name of events)pc.addEventListener(name,changed);
 return stop;
}

export function trackIce(connection,peer,onEmpty){
 const pc=connection.peerConnection;
 const types=new Set(),codes=new Set();
 // Trickle ICE can stay in "new" indefinitely when gathering finishes with
 // zero local candidates. Do not infer this from a delay or missing remote
 // candidates. An answered offer with no local route needs fresh gathering.
 const checkRoutes=()=>{
  if(!onEmpty||connection.open||!pc?.remoteDescription||pc.iceGatheringState!=='complete'||
   pc.iceConnectionState!=='new'||types.size||/^a=candidate:/m.test(pc.localDescription?.sdp??''))return;
  onEmpty();
 };
 const candidate=event=>{
  const type=event.candidate?.type;
  if(['host','srflx','prflx','relay'].includes(type))types.add(type);
  if(!event.candidate)checkRoutes();
 };
 const failure=event=>{if(Number.isInteger(event.errorCode))codes.add(event.errorCode);};
 pc?.addEventListener?.('icecandidate',candidate);
 pc?.addEventListener?.('icecandidateerror',failure);
 pc?.addEventListener?.('icegatheringstatechange',checkRoutes);
 pc?.addEventListener?.('signalingstatechange',checkRoutes);
 return {
  get answered(){return !!pc?.remoteDescription;},
  stop(){
   pc?.removeEventListener?.('icecandidate',candidate);
   pc?.removeEventListener?.('icecandidateerror',failure);
   pc?.removeEventListener?.('icegatheringstatechange',checkRoutes);
   pc?.removeEventListener?.('signalingstatechange',checkRoutes);
  },
  error(){
   const remote=new Set(Array.from((pc?.remoteDescription?.sdp??'').matchAll(/ typ (host|srflx|prflx|relay)\b/g),match=>match[1]));
   const route=set=>[set.has('host')?'本机':'',set.has('srflx')||set.has('prflx')?'公网':'',set.has('relay')?'中继':''].filter(Boolean).join('、')||'无';
   const details=`本端候选 ${route(types)}，房主候选 ${route(remote)}${codes.size?`，ICE 错误码 ${[...codes].join('、')}`:''}`;
   const hint=peer.options?.turnServiceUnavailable?'TURN 中继服务暂时不可用。':
    hasTurn(peer.options?.config)?'TURN 中继也未能接通。':'当前没有可用的 TURN 中继配置。';
   const prefix=pc?.remoteDescription?'已收到房主回应，但 ':'';
   const error=Error(`${prefix}WebRTC 未能建立数据通道。${hint}（${details}）`);
   return Object.assign(error,{code:'webrtc-ice-failed',fatal:false,connectionId:connection.connectionId});
  },
 };
}

// Keep the old route until an alternate data channel actually opens. The
// probe carries no room password, identity, join request or player data.
export function probeRoute(conn,recovery,needed,finish){
 const attempt=new AbortController();
 let peer,channel,timer,done=false,stopTransport;
 const release=()=>{
  done=true;clearTimeout(timer);stopTransport?.();
  peer?.off('disconnected',cancel);peer?.off('close',cancel);peer?.off('error',cancel);
  channel?.off('close',cancel);channel?.off('error',cancel);channel?.off('open',opened);
 };
 const cancel=()=>{
  if(done)return;
  release();attempt.abort();peer?.destroy();finish();
 };
 const opened=()=>{
  if(done)return;
  if(!needed()){cancel();return;}
  release();recovery.adopt({peer,channel});
 };
 async function connect(){
  try{
   peer=await recovery.open(attempt.signal);
   if(done){peer.destroy();return;}
   if(!needed()){cancel();return;}
   peer.on('disconnected',cancel);peer.on('close',cancel);peer.on('error',cancel);
   channel=peer.connect(conn.peer,{reliable:true,serialization:'binary'});
   if(!channel||done){cancel();return;}
   channel.on('close',cancel);channel.on('error',cancel);
   stopTransport=watchTransportEnd(channel,cancel);
   // Retire only unanswered speculative probes. A slow real handshake
   // never expires, even if an answer arrives after a background pause.
   timer=setTimeout(()=>{
    const pc=channel.peerConnection;
    if(!channel.open&&(!pc?.remoteDescription||pc.signalingState==='closed'))cancel();
   },10000);
   if(channel.open)opened();else channel.once('open',opened);
  }catch{cancel();}
 }
 // Install the cancellation handle before open() can throw synchronously.
 queueMicrotask(()=>{if(!done)void connect();});
 return cancel;
}

// A lost OFFER can sit in have-local-offer forever. Only a known room can
// probe another route, and an answer immediately cancels the probe.
export function watchUnansweredOffer(conn,recovery,onClosed){
 const pc=conn.peerConnection;
 if(!recovery||!pc||conn.open)return;
 let timer,cancelProbe,stopped=false;
 const needed=()=>!stopped&&!conn.open&&!pc.remoteDescription&&pc.signalingState==='have-local-offer';
 const stop=()=>{
  if(stopped)return;
  stopped=true;clearTimeout(timer);
  pc.removeEventListener?.('signalingstatechange',changed);
  conn.off('open',stop);
  cancelProbe?.();
 };
 const changed=()=>{
  if(stopped)return;
  if(!conn.open&&pc.signalingState==='closed'){stop();onClosed();return;}
  if(conn.open)stop();
  else if(pc.remoteDescription)cancelProbe?.();
 };
 // PeerJS can silently close a connection before open, even after an answer.
 const schedule=()=>{if(!stopped&&!conn.open)timer=setTimeout(check,8000);};
 function check(){
  changed();if(stopped)return;
  if(!needed()){schedule();return;}
  cancelProbe=probeRoute(conn,{...recovery,adopt:route=>{stop();recovery.adopt(route);}},needed,schedule);
 }
 pc.addEventListener?.('signalingstatechange',changed);
 conn.on('open',stop);
 schedule();
 return stop;
}

// ICE normally tries direct and relay candidates in the same negotiation.
// Retry with relay candidates alone when the initial negotiation stalls.
export async function connectWithRelay(peer,join,onRetry){
 try{
  return await join();
 }catch(error){
  const options=peer.options,rtc=options?.config;
  if(error.code!=='webrtc-ice-failed'||peer.destroyed||peer.disconnected||!hasTurn(rtc)||rtc.iceTransportPolicy==='relay')throw error;
  onRetry(error.connectionId);
  options.config={...rtc,iceTransportPolicy:'relay'};
  let retry;
  try{retry=join();}
  finally{options.config=rtc;}
  return await retry;
 }
}
