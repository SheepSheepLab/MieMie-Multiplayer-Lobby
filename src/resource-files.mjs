// The room record points to a tree of independently cached directory pages. Each directory
// entry describes one JSON container, scalar, or segmented string at its path.
import {fromBase64,toBase64,MAP_CHUNK_SIZE,MAP_CHUNK_WINDOW,validateMapDescriptor} from './room-map.mjs';
import {writeDirectory,directoryDelta,applyDirectoryDelta} from './resource-directory.mjs';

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
function checkRow(path,type,blocks){
  if(!Array.isArray(path)||path.some(k=>typeof k!=='string'||forbidden.has(k))||
    !['value','text','array','object'].includes(type)||!Array.isArray(blocks))throw Error('房间资源位置无效');
  for(const part of blocks)checkPart(part);
}

const unsupportedSnapshot=Symbol('non-JSON resource');
function isScalar(value){
  const type=typeof value;
  return value===null||type==='string'||type==='number'||type==='boolean';
}
function isPlainContainer(value){
  if(value===null||typeof value!=='object')return false;
  if(Array.isArray(value))return true;
  const prototype=Object.getPrototypeOf(value);
  return prototype===null||Object.getPrototypeOf(prototype)===null;
}

// Own only container structure. Long strings are immutable and can be shared.
// Exotic values still use the original encoder and its validation.
function snapshotOf(value,depth=0){
  if(isScalar(value))return value;
  if(depth>96||!isPlainContainer(value))return unsupportedSnapshot;
  const copy=Array.isArray(value)?new Array(value.length):Object.create(null);
  for(const name of Object.keys(value)){
    if(forbidden.has(name))continue;
    const property=Object.getOwnPropertyDescriptor(value,name);
    if(!property||!Object.hasOwn(property,'value'))return unsupportedSnapshot;
    if(property.value===undefined)continue;
    const child=snapshotOf(property.value,depth+1);
    if(child===unsupportedSnapshot)return unsupportedSnapshot;
    copy[name]=child;
  }
  return copy;
}

function matchesSnapshot(value,snapshot){
  if(isScalar(snapshot))return Object.is(value,snapshot);
  if(!isPlainContainer(value)||Array.isArray(value)!==Array.isArray(snapshot)||
    Array.isArray(value)&&value.length!==snapshot.length)return false;
  let count=0;
  for(const name of Object.keys(value)){
    if(forbidden.has(name))continue;
    const property=Object.getOwnPropertyDescriptor(value,name);
    if(!property||!Object.hasOwn(property,'value'))return false;
    if(property.value===undefined)continue;
    if(!Object.hasOwn(snapshot,name)||!matchesSnapshot(property.value,snapshot[name]))return false;
    count++;
  }
  return count===Object.keys(snapshot).length;
}

function blocksPresent(parts,available){
  for(const id of parts.keys())if(!available.has(id))return false;
  return true;
}

export async function writeFiles(store,room,value,previous,{reuseSnapshot=false,localOnly=false}={}){
  const last=compiled.get(previous),old=last?.room===room?last:null;
  const available=await store.roomAssetHashes?.(room);
  const previousSnapshot=old?.store===store?old.snapshot:undefined;
  const matching=reuseSnapshot&&previousSnapshot!==undefined&&matchesSnapshot(value,previousSnapshot);
  if(matching&&available&&blocksPresent(old.parts,available))return previous;
  const candidate=reuseSnapshot?(matching?previousSnapshot:snapshotOf(value)):unsupportedSnapshot;
  const snapshot=candidate===unsupportedSnapshot?undefined:candidate;
  const texts=new Map(),parts=new Map(),strings=new Map(),rows=[];
  const ancestors=new WeakSet();
  let sameRows=old?.store===store&&!!available;
  function addRow(path,kind,refs){
    if(sameRows){
      const prior=old.rows[rows.length];
      sameRows=prior?.[1]===kind&&prior[0].length===path.length&&prior[2].length===refs.length
        &&path.every((name,index)=>name===prior[0][index])&&refs.every((ref,index)=>ref===prior[2][index]);
    }
    rows.push([path,kind,refs]);
  }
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
    if(typeof value==='string'&&value.length>chunkChars){
      const known=strings.get(value)??old?.strings.get(value);
      if(known&&(!available||known.every(ref=>available.has(ref.hash)))){
        strings.set(value,known);
        for(const ref of known)parts.set(ref.hash,ref);
        addRow(path,'text',known);return;
      }
      const refs=[];
      for(let offset=0;offset<value.length;offset+=chunkChars)
        refs.push(await block(JSON.stringify(value.slice(offset,offset+chunkChars))));
      strings.set(value,refs);addRow(path,'text',refs);return;
    }
    const container=value!==null&&typeof value==='object';
    const kind=container?(Array.isArray(value)?'array':'object'):'value';
    const inline=[],children=[];
    if(container){
      if(ancestors.has(value))throw Error('房间资源包含循环引用');
      ancestors.add(value);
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
    addRow(path,kind,refs);
    for(const name of children){
      // Deep single-child containers may not have yielded when writing inline values.
      if(!refs.length)await Promise.resolve();
      await walk(value[name],[...path,name]);
    }
    if(container)ancestors.delete(value);
  }
  await walk(snapshot===undefined?value:snapshot,[]);
  // An identical directory can keep its existing pages only while every block is still present.
  if(sameRows&&rows.length===old.rows.length&&blocksPresent(old.parts,available)){
    if(snapshot!==undefined)old.snapshot=snapshot;
    return previous;
  }
  const bytes=[...parts.values()].reduce((n,p)=>n+p.bytes,0);
  let changedBytes=0;
  const root=await writeDirectory(rows,async text=>{
    const ref=await block(text);
    if(old&&!old.parts.has(ref.hash))changedBytes+=ref.bytes;
    return ref;
  });
  const wire={descriptor:{format:3,hash:root.hash,bytes,root}};
  // Retain only the immediate predecessor's rows. Neither the previous wire
  // nor its resources are kept alive, and no delta is written to storage.
  const base=!localOnly&&old?.store===store&&changedBytes&&previous.descriptor.hash!==root.hash
    ?{hash:previous.descriptor.hash,rows:old.rows,changedBytes}:null;
  compiled.set(wire,{room,store,rows,texts,parts,strings,snapshot,base});
  return wire;
}

export async function serveFileWindow(store,room,wire,conn,msg){
  const source=compiled.get(wire),ref=source?.parts.get(msg.hash);
  if(!source||source.room!==room||source.store!==store||msg.map!==wire.descriptor.hash||!ref||!Number.isSafeInteger(msg.start)||msg.start<0||
    msg.start%MAP_CHUNK_WINDOW||typeof msg.transferId!=='string'||msg.transferId.length>40)return;
  const {base}=source;
  if(!msg.start&&msg.hash===msg.map&&base&&msg.directoryBase===base.hash){
    if(base.rows){
      // One optional response in place of the root window. A large edit or
      // an unavailable base uses the existing chunk transfer on this request.
      const budget=Math.min(MAP_CHUNK_SIZE,base.changedBytes-base.hash.length);
      try{base.data=directoryDelta(base.rows,source.rows,budget);}
      catch{base.data=null;}
      base.rows=null;
    }
    if(base.data){
      conn.send({type:'asset-directory',hash:msg.hash,base:base.hash,transferId:msg.transferId,data:base.data});
      return;
    }
  }
  const stride=MAP_CHUNK_SIZE*3/4;
  if(msg.start*stride>=ref.bytes)return;
  const bytes=await store.get(key(room,msg.hash));
  if(!isBytes(bytes)||bytes.length!==ref.bytes)throw Error('本地房间资源缺失，请重新打开房间');
  for(let i=msg.start;i<msg.start+MAP_CHUNK_WINDOW&&i*stride<bytes.length;i++)
    conn.send({type:'asset-chunk',hash:msg.hash,transferId:msg.transferId,index:i,data:toBase64(bytes.subarray(i*stride,(i+1)*stride))});
}

// Regenerate the ordinary format-3 pages off to the side. Nothing is cached
// until the root matches the descriptor from the authenticated room state.
async function restoreDirectory(previous,message,root,guard){
  if(message?.base!==previous.hash||message.hash!==root.hash||typeof message.data!=='string'||
    message.data.length>MAP_CHUNK_SIZE)return null;
  const rows=applyDirectoryDelta(previous.rows,message.data,checkRow);
  const pages=new Map();
  const rebuilt=await writeDirectory(rows,async text=>{
    guard();
    const bytes=encoder.encode(text),id=await hash(bytes);
    pages.set(id,bytes);
    return {hash:id,bytes:bytes.length};
  },previous);
  return rebuilt.hash===root.hash&&rebuilt.bytes===root.bytes&&pages.has(root.hash)?pages:null;
}

export async function readFiles(store,room,descriptor,{fetch,current=()=>true,progress=()=>{},channel='map',serve}={}){
  const cache=restored.get(store)?.get(channel), previous=cache?.room===room?cache:null;
  const available=await store.roomAssetHashes?.(room);
  const values=new Map(), rows=[], pages=new Map(), refs=new Map(), leaves=new Map();
  const guard=()=>{if(!current())throw Error('房间资源已切换');};
  let staged;
  async function download(ref,onChunk){
    const base=ref===descriptor.root&&previous?.hash!==descriptor.hash?previous?.hash:undefined;
    let result=await fetch(ref,onChunk,base);
    guard();
    if(base&&result?.type==='asset-directory'){
      try{staged=await restoreDirectory(previous,result,ref,guard);}
      catch{staged=null;}
      guard();
      if(staged)return staged.get(ref.hash);
      // Invalid hint: request the original page once, without advertising
      // a base. Transport errors, cancellation and failed full hashes surface.
      result=await fetch(ref,onChunk);
    }
    const bytes=fromBase64(result);
    if(bytes.length!==ref.bytes||await hash(bytes)!==ref.hash)throw Error('房间资源校验失败');
    return bytes;
  }
  async function read(ref,onChunk){
    checkPart(ref);guard();
    if(values.has(ref.hash))return values.get(ref.hash);
    if(previous?.values.has(ref.hash)&&(!available||available.has(ref.hash))){
      const value=previous.values.get(ref.hash);values.set(ref.hash,value);return value;
    }
    const k=key(room,ref.hash);
    const rebuilt=staged?.get(ref.hash);
    let bytes=rebuilt??await store.get(k);
    if(rebuilt||!isBytes(bytes)||bytes.length!==ref.bytes||await hash(bytes)!==ref.hash){
      if(!fetch)throw Error('本地房间资源缺失，请重新连接房主');
      // A cached key can be stale or corrupt. Count the replacement only once.
      if(onChunk&&!missing.has(ref.hash)){missing.add(ref.hash);existing-=ref.bytes;notify(0);}
      bytes=rebuilt??await download(ref,onChunk);
      guard();await store.put(k,bytes);available?.add(ref.hash);
    }
    const v=JSON.parse(decoder.decode(bytes));values.set(ref.hash,v);return v;
  }
  if(descriptor.root?.hash!==descriptor.hash)throw Error('资源清单校验值无效');
  const pending=[descriptor.root];
  while(pending.length){
    const page=pending.pop();
    if(pages.has(page.hash))throw Error('房间清单循环引用');
    pages.set(page.hash,page);
    const data=await read(page);
    if(Array.isArray(data.pages)){
      if(!data.pages.length||data.pages.length>128)throw Error('房间目录页无效');
      pending.push(...data.pages.slice().reverse());continue;
    }
    if(!Array.isArray(data.rows)||!data.rows.length)throw Error('房间清单无效');
    if(channel==='map')leaves.set(data.rows[0],{ref:page,count:data.rows.length,end:rows.length+data.rows.length});
    for(const row of data.rows){
      const [path,type,blocks]=row;
      checkRow(path,type,blocks);
      for(const part of blocks)refs.set(part.hash,part);
      rows.push(row);
    }
  }
  staged=null;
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
  for(let i=rows.length-1;i>=0;i--){
    const [path,type,blocks]=rows[i];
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
  restored.get(store).set(channel,{room,hash:descriptor.hash,rows,leaves,values,nodes,signatures});
  // The WeakMap is intentionally not persisted. Repopulate the host's
  // allow-list from this verified traversal when reopening a saved room.
  if(serve?.descriptor===descriptor&&!compiled.has(serve)){
    for(const [id,page] of pages)refs.set(id,page);
    compiled.set(serve,{room,store,rows,parts:refs,texts:new Map(),strings:new Map()});
  }
  return nodes.get('[]');
}
function assign(parent,k,v){
  if(!parent||typeof parent!=='object'||typeof k!=='string'||forbidden.has(k)||Object.hasOwn(parent,k)||
    Array.isArray(parent)&&(!/^(0|[1-9]\d*)$/.test(k)||Number(k)>=4294967295))throw Error('房间资源字段无效');
  Object.defineProperty(parent,k,{value:v,enumerable:true,configurable:true,writable:true});
}
