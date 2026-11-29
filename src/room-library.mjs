import {fingerprint,nonce,parseShort,sign,verify} from './short-auth.mjs';
import {openPeer,parseInvite} from './transport.mjs';

const catalogKey='mm-lobby-room-library-v1';
const hostKey='mm-lobby-host-v1';

export function roomLibrary(storage){
  const read=key=>JSON.parse(storage.getItem(key)??'null');
  function list(){return read(catalogKey)??[];}
  function remember(row){
    const rooms=list(),index=rooms.findIndex(item=>item.id===row.id);
    if(index<0)rooms.unshift(row);
    else{
      if(JSON.stringify(rooms[index])===JSON.stringify(row))return;
      rooms[index]=row;
    }
    storage.setItem(catalogKey,JSON.stringify(rooms));
  }
  function host(id){
    const current=read(hostKey);
    return !id||current?.state.id===id?current:read(hostKey+':'+id);
  }
  return {list,remember,host,
    saveHost(saved){
      const id=saved.state.id,prior=read(hostKey);
      if(prior&&prior.state.id!==id){
        storage.setItem(hostKey+':'+prior.state.id,JSON.stringify(prior));
        remember({id:prior.state.id,title:prior.state.title,role:'host',ended:prior.state.phase==='ended'});
      }
      storage.setItem(hostKey,JSON.stringify(saved));
      storage.removeItem?.(hostKey+':'+id);
      remember({id,title:saved.state.title,role:'host',ended:saved.state.phase==='ended'});
    },
    remove(id){
      if(read(hostKey)?.state.id===id)storage.removeItem(hostKey);
      storage.removeItem?.(hostKey+':'+id);
      storage.setItem(catalogKey,JSON.stringify(list().filter(item=>item.id!==id)));
    }
  };
}

const proofText=(roomId,challenge,online)=>JSON.stringify(['room-presence',roomId,challenge,online]);
export async function answerPresence(message,roomId,online,key){
  if(message.roomId!==roomId||typeof message.challenge!=='string'||!/^[-\w]{32}$/.test(message.challenge))return null;
  return {online,publicKey:key.publicKey,signature:await sign(key.privateKey,proofText(roomId,message.challenge,online))};
}
export async function checkPresence(row){
  const legacy=row.invite.startsWith('MM1.');
  const info=legacy?parseInvite(row.invite):parseShort(row.invite);
  const peer=await openPeer(undefined,row.network);
  try{
    const challenge=nonce();
    return await new Promise(resolve=>{
      const conn=peer.connect(legacy?info.peerId:'miemie-lobby-v3-'+info.code,{reliable:true,serialization:'binary'});
      const finish=value=>{clearTimeout(timer);resolve(value);};
      const timer=setTimeout(()=>finish('unknown'),10000);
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
  }finally{peer.destroy();}
}
