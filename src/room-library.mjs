import {fingerprint,nonce,parseShort,sign,verify} from './short-auth.mjs';
import {openPeer,parseInvite} from './transport.mjs';

const guestCatalogKey='mm-lobby-guest-library-v2';

export function roomLibrary(storage,store){
  let hosts={current:null,rooms:[]};
  let written=0;
  const guests=()=>JSON.parse(storage.getItem(guestCatalogKey)??'[]');
  function list(){
    const hosted=new Set(hosts.rooms.map(row=>row.id));
    return [...hosts.rooms,...guests().filter(row=>!hosted.has(row.id))];
  }
  function remember(row){
    const rooms=guests(),index=rooms.findIndex(item=>item.id===row.id);
    if(index<0)rooms.unshift(row);
    else{
      if(JSON.stringify(rooms[index])===JSON.stringify(row))return;
      rooms[index]=row;
    }
    storage.setItem(guestCatalogKey,JSON.stringify(rooms));
  }
  return {list,remember,
    get durable(){return typeof store?.writeHost==='function';},
    async load(){
      if(!store?.readHostIndex)return;
      const version=written,index=await store.readHostIndex();
      if(version===written)hosts=index;
    },
    currentHost(){return hosts.rooms.find(row=>row.id===hosts.current&&!row.ended)??null;},
    async host(id){
      if(!store?.readHost)return null;
      if(!id)id=(await store.readHostIndex()).current;
      return id?(await store.readHost(id))??null:null;
    },
    async saveHost(saved,expected,signal,inventory,attachment){
      hosts=await store.writeHost(saved.state.id,expected,saved,signal,inventory,attachment);
      written++;
    },
    async remove(id,saved){
      if(saved){hosts=await store.writeHost(id,saved.state.revision,null);written++;}
      const rows=guests(),next=rows.filter(row=>row.id!==id);
      if(next.length!==rows.length)storage.setItem(guestCatalogKey,JSON.stringify(next));
    }
  };
}

const proofText=(roomId,challenge,online)=>JSON.stringify(['room-presence',roomId,challenge,online]);
export async function answerPresence(message,roomId,online,key){
  if(message.roomId!==roomId||typeof message.challenge!=='string'||!/^[-\w]{32}$/.test(message.challenge))return null;
  return {online,publicKey:key.publicKey,signature:await sign(key.privateKey,proofText(roomId,message.challenge,online))};
}
export async function checkPresence(row,signal){
  const legacy=row.invite.startsWith('MM1.');
  const info=legacy?parseInvite(row.invite):parseShort(row.invite);
  // This is only the library's passive status probe. Its budget never applies
  // to the player's real connection and cannot mark a slow host offline.
  const probe=new AbortController();
  const stop=()=>probe.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort',stop,{once:true});
  const budget=setTimeout(stop,10000);
  let peer;
  try{
    peer=await openPeer(undefined,row.network,probe.signal);
    const challenge=nonce();
    return await new Promise(resolve=>{
      const conn=peer.connect(legacy?info.peerId:'miemie-lobby-v3-'+info.code,{reliable:true,serialization:'binary'});
      const finish=value=>{probe.signal.removeEventListener('abort',unknown);resolve(value);};
      const unknown=()=>finish('unknown');
      probe.signal.addEventListener('abort',unknown,{once:true});
      if(probe.signal.aborted)return unknown();
      peer.on('error',e=>finish(e.type==='peer-unavailable'?'offline':'unknown'));
      conn.on('open',()=>conn.send({type:'room-presence',roomId:row.id,challenge}));
      conn.on('data',async data=>{
        try{
          const valid=typeof data?.online==='boolean'&&await fingerprint(data.publicKey)===info.fingerprint
            &&await verify(data.publicKey,proofText(row.id,challenge,data.online),data.signature);
          finish(valid?(data.online?'online':'offline'):'unknown');
        }catch{finish('unknown');}
      });
      conn.on('close',()=>finish('unknown'));
      conn.on('error',()=>finish('unknown'));
    });
  }finally{clearTimeout(budget);signal?.removeEventListener('abort',stop);peer?.destroy();}
}
