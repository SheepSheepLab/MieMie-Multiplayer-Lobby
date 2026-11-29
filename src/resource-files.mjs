// The room record points to a tree of independently cached directory pages. Each directory
// entry describes one JSON container, scalar, or segmented string at its path.
import {fromBase64,toBase64,MAP_CHUNK_SIZE,MAP_CHUNK_WINDOW,validateMapDescriptor} from './room-map.mjs';

const encoder=new TextEncoder(), decoder=new TextDecoder('utf-8',{fatal:true});
const chunkChars=64*1024;
const key=(room,hash)=>'room-asset:'+room+':'+hash;
const isBytes=value=>ArrayBuffer.isView(value)&&Object.prototype.toString.call(value)==='[object Uint8Array]';
const forbidden=new Set(['constructor','prototype','__proto__']);
const compiled=new WeakMap(), restored=new WeakMap();
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
function checkPart(part){
  validateMapDescriptor(part);
  return part;
}

export async function writeFiles(store,room,value,previous){
  const last=compiled.get(previous),old=last?.room===room?last:null;
  const texts=new Map(),parts=new Map(),strings=new Map(),rows=[];
  const available=await store.roomAssetHashes?.(room);
  async function block(text){
    let ref=texts.get(text)??old?.texts.get(text);
    if(!ref||available&&!available.has(ref.hash)){
      const bytes=encoder.encode(text);
      ref=checkPart({hash:await hash(bytes),bytes:bytes.length});
      if(!(available?available.has(ref.hash):await store.has?.(key(room,ref.hash)))){
        await store.put(key(room,ref.hash),bytes);
        available?.add(ref.hash);
      }
    }
    texts.set(text,ref);parts.set(ref.hash,ref);
    return ref;
  }
  async function walk(value,path){
    if(path.length>96)throw Error('房间资源嵌套过深');
    if(typeof value==='string'&&value.length>chunkChars){
      const known=strings.get(value)??old?.strings.get(value);
      if(known&&(!available||known.every(ref=>available.has(ref.hash)))){
        strings.set(value,known);
        for(const ref of known)parts.set(ref.hash,ref);
        rows.push([path,'text',known]);return;
      }
      const refs=[];
      for(let offset=0;offset<value.length;offset+=chunkChars)
        refs.push(await block(JSON.stringify(value.slice(offset,offset+chunkChars))));
      strings.set(value,refs);rows.push([path,'text',refs]);return;
    }
    const container=value!==null&&typeof value==='object';
    const kind=container?(Array.isArray(value)?'array':'object'):'value';
    const inline=[],children=[];
    if(container){
      for(const name of Object.keys(value).sort()){
        if(forbidden.has(name)||value[name]===undefined)continue;
        const child=value[name];
        if(child!==null&&typeof child==='object'||typeof child==='string'&&child.length>512)children.push(name);
        else inline.push([name,child]);
      }
    }
    // Page wide containers as well as long strings. A resource total never
    // enters the per-block decoder or the legacy monolithic map codec.
    const refs=[];
    if(container){
      for(let i=0;i<inline.length;i+=64)refs.push(await block(JSON.stringify(inline.slice(i,i+64))));
    }else refs.push(await block(JSON.stringify(value)));
    rows.push([path,kind,refs]);
    for(const name of children)await walk(value[name],[...path,name]);
  }
  await walk(value,[]);
  const bytes=[...parts.values()].reduce((n,p)=>n+p.bytes,0);
  let pages=[],page=[],size=0;
  async function flush(){
    pages.push(await block('{"rows":['+page.join(',')+']}'));
    page=[];size=0;
  }
  for(const entry of rows){
    const row=JSON.stringify(entry);
    if(page.length&&size+row.length>chunkChars)await flush();
    page.push(row);size+=row.length;
  }
  await flush();
  while(pages.length>1){
    const parents=[];
    for(let i=0;i<pages.length;i+=128)
      parents.push(await block(JSON.stringify({pages:pages.slice(i,i+128)})));
    pages=parents;
  }
  const root=pages[0];
  const wire={descriptor:{format:3,hash:root.hash,bytes,root}};
  compiled.set(wire,{room,texts,parts,strings});
  return wire;
}

export async function serveFileWindow(store,room,wire,conn,msg){
  const ref=compiled.get(wire)?.parts.get(msg.hash);
  if(msg.map!==wire.descriptor.hash||!ref||!Number.isSafeInteger(msg.start)||msg.start<0||
    msg.start%MAP_CHUNK_WINDOW||typeof msg.transferId!=='string'||msg.transferId.length>40)return;
  const stride=MAP_CHUNK_SIZE*3/4;
  if(msg.start*stride>=ref.bytes)return;
  const bytes=await store.get(key(room,msg.hash));
  if(!isBytes(bytes)||bytes.length!==ref.bytes)throw Error('本地房间资源缺失，请重新打开房间');
  for(let i=msg.start;i<msg.start+MAP_CHUNK_WINDOW&&i*stride<bytes.length;i++)
    conn.send({type:'asset-chunk',hash:msg.hash,transferId:msg.transferId,index:i,data:toBase64(bytes.subarray(i*stride,(i+1)*stride))});
}

export async function readFiles(store,room,descriptor,{fetch,current=()=>true,progress=()=>{},channel='map'}={}){
  const cache=restored.get(store)?.get(channel), previous=cache?.room===room?cache:null;
  const available=await store.roomAssetHashes?.(room);
  const values=new Map(), rows=[], pages=new Set(), refs=new Map();
  const guard=()=>{if(!current())throw Error('房间资源已切换');};
  async function read(ref,onChunk){
    checkPart(ref);guard();
    if(values.has(ref.hash))return values.get(ref.hash);
    if(previous?.values.has(ref.hash)&&(!available||available.has(ref.hash))){
      const value=previous.values.get(ref.hash);values.set(ref.hash,value);return value;
    }
    const k=key(room,ref.hash);
    let bytes=await store.get(k);
    if(!isBytes(bytes)||bytes.length!==ref.bytes||await hash(bytes)!==ref.hash){
      if(!fetch)throw Error('本地房间资源缺失，请重新连接房主');
      bytes=fromBase64(await fetch(ref,onChunk));
      if(bytes.length!==ref.bytes||await hash(bytes)!==ref.hash)throw Error('房间资源校验失败');
      guard();await store.put(k,bytes);available?.add(ref.hash);
    }
    const v=JSON.parse(decoder.decode(bytes));values.set(ref.hash,v);return v;
  }
  if(descriptor.root?.hash!==descriptor.hash)throw Error('资源清单校验值无效');
  const pending=[descriptor.root];
  while(pending.length){
    const page=pending.pop();
    if(pages.has(page.hash))throw Error('房间清单循环引用');
    pages.add(page.hash);
    const data=await read(page);
    if(Array.isArray(data.pages)){
      if(!data.pages.length||data.pages.length>128)throw Error('房间目录页无效');
      pending.push(...data.pages.slice().reverse());continue;
    }
    if(!Array.isArray(data.rows)||!data.rows.length)throw Error('房间清单无效');
    for(const [path,type,blocks] of data.rows){
      if(!Array.isArray(path)||path.length>96||path.some(k=>typeof k!=='string'||forbidden.has(k))||
        !['value','text','array','object'].includes(type)||!Array.isArray(blocks))throw Error('房间资源位置无效');
      for(const part of blocks){checkPart(part);refs.set(part.hash,part);}
      rows.push([path,type,blocks]);
    }
  }
  let total=0,existing=0;
  const missing=new Set();
  for(const ref of refs.values()){
    total+=ref.bytes;
    if(available?available.has(ref.hash):previous?.values.has(ref.hash)||await store.has?.(key(room,ref.hash)))existing+=ref.bytes;
    else missing.add(ref.hash);
  }
  if(total!==descriptor.bytes)throw Error('房间清单大小不符');
  let done=0;
  const notify=partial=>progress(done+partial,total-existing,existing,total);
  notify(0);
  const nodes=new Map(), signatures=new Map(), children=new Map();
  for(const [path,type,blocks] of rows.reverse()){
    guard();
    const id=JSON.stringify(path);
    if(nodes.has(id))throw Error('重复的资源路径');
    const pieces=[];
    for(const ref of blocks){
      pieces.push(await read(ref,n=>notify(n)));
      if(missing.delete(ref.hash)){done+=ref.bytes;notify(0);}
    }
    const sig=type+':'+blocks.map(p=>p.hash).join(',');
    signatures.set(id,sig);
    let value;
    if(type==='value'||type==='text'){
      if(previous?.signatures.get(id)===sig)value=previous.nodes.get(id);
      else if(type==='text'){
        if(!pieces.every(p=>typeof p==='string'))throw Error('房间文本资源无效');
        value=pieces.join('');
      }else{
        if(pieces.length!==1||pieces[0]!==null&&typeof pieces[0]==='object')throw Error('房间资源类型无效');
        value=pieces[0];
      }
    }else{
      const entries=children.get(id)??[];
      const prior=previous?.nodes.get(id);
      if(prior&&previous.signatures.get(id)===sig&&entries.every(([k,v])=>Object.hasOwn(prior,k)&&prior[k]===v)
        &&Object.keys(prior).length===entries.length+pieces.reduce((n,p)=>n+p.length,0)){
        value=prior;
      }else{
        value=type==='array'?[]:{};
        for(const piece of pieces)for(const [k,v] of piece)assign(value,k,v);
        for(const [k,v] of entries)assign(value,k,v);
        if(type==='array'&&Object.keys(value).length!==value.length)throw Error('房间资源数组位置无效');
      }
    }
    nodes.set(id,value);
    if(path.length){
      const parent=JSON.stringify(path.slice(0,-1));
      if(!children.has(parent))children.set(parent,[]);
      children.get(parent).push([path.at(-1),value]);
    }
    children.delete(id);
  }
  guard();
  if(children.size||!nodes.has('[]'))throw Error('房间清单缺少根记录');
  if(!restored.has(store))restored.set(store,new Map());
  restored.get(store).set(channel,{room,values,nodes,signatures});
  return nodes.get('[]');
}
function assign(parent,k,v){
  if(!parent||typeof parent!=='object'||typeof k!=='string'||forbidden.has(k)||Object.hasOwn(parent,k)||
    Array.isArray(parent)&&(!/^(0|[1-9]\d*)$/.test(k)||Number(k)>=4294967295))throw Error('房间资源字段无效');
  Object.defineProperty(parent,k,{value:v,enumerable:true,configurable:true,writable:true});
}
