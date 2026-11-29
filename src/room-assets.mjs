import {decodeRoomMap,encodeRoomMap,fromBase64,MAP_CHUNK_SIZE,MAP_CHUNK_WINDOW,toBase64,validateMapDescriptor} from './room-map.mjs';

const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const limit=16*1024*1024;
const cache=new WeakMap();
async function digest(bytes){
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
}

// The index describes the shape of the canonical map. Each resource is independent
// of its array position, so reordering or re-enabling it reuses the downloaded bytes.
export async function indexRoomAssets(wire){
  const map=await decodeRoomMap(wire.descriptor,wire.data);
  const parts=new Map(),entries=[];
  async function store(value){
    const bytes=encoder.encode(JSON.stringify(value)),hash=await digest(bytes);
    if(!parts.has(hash))parts.set(hash,toBase64(bytes));
    return {hash,bytes:bytes.length};
  }
  async function walk(value,path){
    const name=path.at(-1);
    if(Array.isArray(value)){
      const result=[];
      for(const [index,item] of value.entries())result.push(await walk(item,[...path,index]));
      return result;
    }
    if(value&&typeof value==='object'&&(path.length===0||['card','preset','data','extensions','tavern_helper'].includes(name))){
      const result={};
      for(const [key,child] of Object.entries(value))result[key]=await walk(child,[...path,key]);
      return result;
    }
    if((value&&typeof value==='object')||typeof value==='string'&&value.length>256){
      entries.push({path,...await store(value)});return null;
    }
    return value;
  }
  const template=await walk(map,[]);
  if(entries.length>8192)return;
  const index=await store({template,entries});
  if(index.bytes>limit)return;
  wire.descriptor.assetIndex=index;
  cache.set(wire,parts);
}
export function sendAssetWindow(wire,conn,message){
  if(message.map!==wire.descriptor.hash)return;
  const data=cache.get(wire)?.get(message.hash);
  if(!data||!Number.isSafeInteger(message.start)||message.start<0||message.start%MAP_CHUNK_WINDOW
     ||typeof message.transferId!=='string'||message.transferId.length>40)return;
  for(let i=message.start;i<message.start+MAP_CHUNK_WINDOW&&i*MAP_CHUNK_SIZE<data.length;i++)
    conn.send({type:'asset-chunk',hash:message.hash,transferId:message.transferId,index:i,data:data.slice(i*MAP_CHUNK_SIZE,(i+1)*MAP_CHUNK_SIZE)});
}
async function readResource(store,sync,descriptor,fetch,current,onChunk){
  validateMapDescriptor(descriptor);
  const key='room-asset:'+sync.roomId+':'+descriptor.hash;
  const previous=await store.get(key);
  if(!current())throw Error('房间资源已切换');
  if(previous instanceof Uint8Array&&previous.length===descriptor.bytes&&await digest(previous)===descriptor.hash)
    return JSON.parse(decoder.decode(previous));
  const bytes=fromBase64(await fetch(descriptor,onChunk));
  if(bytes.length!==descriptor.bytes||await digest(bytes)!==descriptor.hash)throw Error('房间资源校验失败');
  const data=JSON.parse(decoder.decode(bytes));
  if(!current())throw Error('房间资源已切换');
  await store.put(key,bytes);return data;
}
export async function assembleRoomAssets(store,sync,fetch,current,report=()=>{}){
  const load=(descriptor,onChunk)=>readResource(store,sync,descriptor,fetch,current,onChunk);
  const {template,entries}=await load(sync.descriptor.assetIndex);
  if(!Array.isArray(entries)||entries.length>8192)throw Error('房间资源清单无效');
  const total=entries.reduce((sum,entry)=>{
    validateMapDescriptor(entry);
    return sum+entry.bytes;
  },0);
  if(total>limit)throw Error('房间资源清单超过限制');
  let completed=0;
  report(completed,total);
  for(const entry of entries){
    if(!Array.isArray(entry.path)||!entry.path.length||entry.path.length>32)throw Error('房间资源清单超过限制');
    let parent=template;
    for(const key of entry.path.slice(0,-1)){
      if(!Object.hasOwn(parent,key)||['__proto__','constructor','prototype'].includes(key))throw Error('房间资源路径无效');

      parent=parent[key];
    }
    const leaf=entry.path.at(-1);
    if(!parent||!Object.hasOwn(parent,leaf)||parent[leaf]!==null||['__proto__','constructor','prototype'].includes(leaf))throw Error('房间资源位置无效');
    parent[leaf]=await load(entry,bytes=>report(completed+bytes,total));
    completed+=entry.bytes;
    report(completed,total);
  }
  const wire=await encodeRoomMap(template);
  return decodeRoomMap(sync.descriptor,wire.data);
}
