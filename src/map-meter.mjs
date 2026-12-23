// Cosmetic only. The host's map-ready receipt is the only authority for readiness.
// Never serialize the transfer object: it also contains private resources and errors.
const phases=new Set(['checking','downloading','slow','verifying','confirm','installing','enable-assets','refreshing-assets','error']);
const count=n=>Number.isSafeInteger(n)&&n>=0;

export function meterReading(sync){
 const state=sync.state==='asset-error'?'error':sync.slow&&sync.state==='downloading'?'slow':sync.state;
 const reading={state};
 if(count(sync.resourceBytes)){
  reading.total=sync.resourceBytes;
  reading.received=Math.min(sync.receivedBytes??0,reading.total);
  if(count(sync.cachedBytes))reading.cached=sync.cachedBytes;
 }else if(sync.parts&&sync.total&&!sync.descriptor.assetIndex){
  reading.total=sync.descriptor.bytes;
  reading.received=sync.receivedBytes??0;
 }
 return reading;
}
function clean(value,descriptor){
 if(!value||!phases.has(value.state))return;
 const {state,received,total,cached}=value;
 if(total===undefined)return {state};
 if(!count(total)||!count(received)||received>total)return;
 if(descriptor.format===3){
  if(!count(cached)||cached+total!==descriptor.bytes)return;
  return {state,received,total,cached};
 }
 return {state,received,total};
}
function send(conn,message){
 // A dropped progress update must not interrupt the transfer or a room command.
 if(conn?.open)try{conn.send(message);}catch{/* The next room snapshot restores the meter. */}
}

export function createMapMeter(c){
 const peers=new WeakSet(),reports=new WeakMap();
 let timer,last,source,connection;
 function reset(){
  clearTimeout(timer);timer=last=source=connection=undefined;
 }
 function publish(){
  const s=c.mapSync,conn=c.seatedConnection;
  if(!s||s.state==='ready'||!conn?.open||conn!==c.connection||!c.view?.mapMeters||
    s.roomId!==c.view.id||s.descriptor.hash!==c.view.map?.hash||c.leaving)return;
  if(source!==s||connection!==conn){reset();source=s;connection=conn;}
  const reading=meterReading(s);
  if(last?.state===reading.state&&last.total===reading.total){
   if(last.received===reading.received)return;
   // Coalesce bursts, including a trailing sample on a stalled download.
   const wait=80-(performance.now()-last.at);
   if(wait>0&&reading.received!==reading.total){
    timer??=setTimeout(()=>{timer=undefined;publish();},wait);
    return;
   }
  }
  clearTimeout(timer);timer=undefined;
  last={...reading,at:performance.now()};
  send(conn,{type:'map-progress',roomId:s.roomId,hash:s.descriptor.hash,reading});
 }
 function snapshot(){
  const descriptor=c.mapWire?.descriptor;
  if(!descriptor)return;
  const entries=[];
  for(const [conn,id] of c.connections){
   if(!conn.open)continue;
   const report=reports.get(conn);
   const reading=c.installedPlayers?.has(conn)?{state:'ready'}:
    report?.descriptor===descriptor?report.reading:{state:peers.has(conn)?'checking':'pending'};
   entries.push({id,...reading});
  }
  return entries;
 }
 function onReport(conn,m){
  const descriptor=c.mapWire?.descriptor,id=c.connections.get(conn);
  if(!id||!conn.open||!peers.has(conn)||!descriptor||m.roomId!==c.room?.state.id||
    m.hash!==descriptor.hash||c.installedPlayers?.has(conn))return;
  const reading=clean(m.reading,descriptor);
  if(!reading)return;
  const prev=reports.get(conn);
  if(prev?.descriptor===descriptor&&prev.reading.state===reading.state&&prev.reading.received===reading.received
    &&prev.reading.total===reading.total&&prev.reading.cached===reading.cached)return;
  reports.set(conn,{descriptor,reading});
  const entries=snapshot();
  for(const target of c.connections.keys())if(target!==conn&&peers.has(target))
   send(target,{type:'map-meters',roomId:m.roomId,hash:descriptor.hash,entries});
  c.notify(c,'map-progress');
 }
 // Peers can only contribute a reading to their own seat. Only the host
 // supplies the roster, and no status is consulted by gameplay or installation.
 function roster(entries,descriptor){
  if(!Array.isArray(entries))return [];
  const result=[];
  for(const entry of entries){
   if(typeof entry?.id!=='string')continue;
   const reading=entry.state==='ready'||entry.state==='pending'?{state:entry.state}:clean(entry,descriptor);
   if(reading)result.push({id:entry.id,...reading});
  }
  return result;
 }
 function onSnapshot(m){
  const view=c.view;
  if(!view?.mapMeters||!view.map||view.id!==m.roomId||view.map.hash!==m.hash||!Array.isArray(m.entries))return;
  view.mapMeters=roster(m.entries,view.map);
  c.notify(c,'map-progress');
 }
 function readings(){
  if(!c.view?.map)return [];
  if(c.mode==='host')return snapshot()??[];
  const entries=c.view.mapMeters??[];
  const sync=c.mapSync;
  if(!sync||sync.roomId!==c.view.id||sync.descriptor.hash!==c.view.map.hash)return entries;
  return [...entries.filter(item=>item.id!==c.myId),{id:c.myId,...meterReading(sync)}];
 }
 return {reset,publish,peers,snapshot,onReport,onSnapshot,readings,roster};
}
