import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {createRoomMapStore} from '../src/room-map.mjs';
import {createSharedAttachments} from '../src/shared-attachments.mjs';

const roomId='room-attachment-cache';
const oldFileBytes=17322374;
const indexKey=id=>`attachment-index:${id}`;
const blobKey=(id,hash)=>`attachment:${id}:${hash}`;
const oldIndex=()=>Object.fromEntries(Array.from({length:7},(_,i)=>[(i+1).toString(16).padStart(64,'0'),oldFileBytes]));

function cacheFixture({quotaError}={}){
 const values=new Map([[indexKey(roomId),oldIndex()]]);
 const db={transaction(){
  const writes=new Map(),deletions=new Set();
  let pending=0;
  const tx={aborted:false,abort(){
   if(this.aborted)return;
   this.aborted=true;
   queueMicrotask(()=>this.onabort());
  },objectStore(){return {
   get(key){
    const request={};
    pending++;
    queueMicrotask(()=>{
     request.result=structuredClone(values.get(key));
     request.onsuccess?.();
     if(--pending||tx.aborted)return;
     for(const name of deletions)values.delete(name);
     for(const [name,value] of writes)values.set(name,value);
     tx.oncomplete();
    });
    return request;
   },
   put(value,key){
    if(quotaError&&key.startsWith('attachment:')){
     tx.error=quotaError;
     tx.abort();
    }else writes.set(key,value);
   },
   delete(key){
    if(typeof key==='string')deletions.add(key);
    else for(const name of values.keys())if(name>=key.lower&&name<=key.upper)deletions.add(name);
   },
  };}};
  return tx;
 }};
 const indexedDB={open(){const open={result:db};queueMicrotask(()=>open.onsuccess());return open;}};
 return {store:createRoomMapStore(indexedDB),values};
}

for(const native of [true,false])test(`${native?'原生图片':'第三方附件'}可跨过原累计线，房主发布和来宾接收仍校验存储`,async()=>{
 const host=cacheFixture(),guest=cacheFixture(),windows=[],parts=[];
 const view={id:roomId,results:[{attachments:[]}]};
 let cachedBlob,readCount=0;
 const sender=createSharedAttachments({store:{...host.store,get:async()=>{readCount++;return cachedBlob;}},view:()=>view,connection:()=>null,changed(){}});
 const conn={open:true,send:message=>windows.push(message)};
 const receiver=createSharedAttachments({store:guest.store,view:()=>view,connection:()=>conn,changed(){}});
 const path=native?'user/images/role/new.png':'images/new.png';
 const size=oldFileBytes;
 const {entry,blob}=await sender.prepare(path,new Blob([new ArrayBuffer(size)],{type:'image/png'}),'image',native);
 try{
  await sender.save(roomId,entry,blob);
  cachedBlob=new Blob([await host.store.get(blobKey(roomId,entry.hash))],{type:entry.type});
  view.results[0].attachments.push(entry);
  await receiver.pump();
  const remote={send:message=>parts.push(message)};
  while(windows.length){
   const request=windows.shift();
   if(request.type!=='attachment-window')continue;
   await sender.sendWindow(remote,roomId,request,()=>true);
   for(const chunk of parts.splice(0))await receiver.receive(chunk);
  }
  assert.equal(readCount,1,'each transfer should read the full source only once');
  await tick();
  assert.equal(receiver.status(entry.hash),'ready');
  for(const side of [host,guest]){
   const index=side.values.get(indexKey(roomId));
   assert.equal(Object.keys(index).length,8);
   assert.equal(Object.values(index).reduce((sum,bytes)=>sum+bytes,0),7*oldFileBytes+size);
   assert.equal(side.values.get(blobKey(roomId,entry.hash)).byteLength,size);
  }
 }finally{conn.open=false;receiver.reset(true);}
});

test('重复 SHA 复用缓存，删除房间保留另一房间的同文件，实际浏览器配额失败不提交',async t=>{
 const prior=globalThis.IDBKeyRange;
 globalThis.IDBKeyRange={bound:(lower,upper)=>({lower,upper})};
 t.after(()=>{if(prior===undefined)delete globalThis.IDBKeyRange;else globalThis.IDBKeyRange=prior;});
 const cache=cacheFixture(),otherRoom='other-room';
 const makeAttachments=store=>createSharedAttachments({store,view:()=>null,connection:()=>null,changed(){}});
 const first=makeAttachments(cache.store);
 const {entry,blob}=await first.prepare('examples/kept.png',new Blob(['attachment'],{type:'image/png'}),'image');
 await first.save(roomId,entry,blob);
 await makeAttachments(cache.store).save(roomId,{...entry,path:'examples/alias.png'},blob);
 await first.save(otherRoom,entry,blob);
 assert.equal(Object.keys(cache.values.get(indexKey(roomId))).length,8);
 await cache.store.forgetGuestRoom(roomId);
 assert.equal(cache.values.has(indexKey(roomId)),false);
 assert.equal(cache.values.has(blobKey(roomId,entry.hash)),false);
 assert.equal(cache.values.get(indexKey(otherRoom))[entry.hash],blob.size);
 assert.equal(cache.values.get(blobKey(otherRoom,entry.hash)).byteLength,blob.size);

 const quotaError=new DOMException('fixture origin storage quota','QuotaExceededError');
 const quota=cacheFixture({quotaError});
 await assert.rejects(makeAttachments(quota.store).save(roomId,entry,blob),error=>error===quotaError);
 assert.deepEqual(quota.values.get(indexKey(roomId)),oldIndex());
 assert.equal(quota.values.has(blobKey(roomId,entry.hash)),false);
});

test('pending script bytes and room save either both commit or neither, then clean only unused hashes',async()=>{
 const {store,values}=cacheFixture(),hash='a'.repeat(64),key=blobKey('script-v2:'+roomId,hash);
 const attachment={hash,bytes:new Uint8Array([3,4,5]).buffer};
 const record=(revision,state)=>({state:{id:roomId,revision,...state}});
 const stage={nativePrepared:{shares:[{hash}]}};
 await store.writeHost(roomId,null,record(1,stage),undefined,undefined,attachment);
 assert.deepEqual(values.get(key),attachment.bytes);
 await assert.rejects(store.writeHost(roomId,null,record(2,{})),/其他窗口/);
 assert.deepEqual(values.get(key),attachment.bytes);
 await store.writeHost(roomId,1,record(2,{}));
 assert.ok(!values.has(key));
 for(const [idx,field] of ['messages','directed'].entries()){
  const prev=2+idx*2;
  await store.writeHost(roomId,prev,record(prev+1,stage),undefined,undefined,attachment);
  await store.writeHost(roomId,prev+1,record(prev+2,{scriptSync:{[field]:[{hash}]}}));
  assert.deepEqual(values.get(key),attachment.bytes);
 }
 await store.writeHost(roomId,6,record(7,stage),undefined,undefined,attachment);
 await store.writeHost(roomId,7,null);
 assert.ok(!values.has(key));
 const failed=cacheFixture({quotaError:new DOMException('存储空间不足','QuotaExceededError')});
 await assert.rejects(failed.store.writeHost(roomId,null,record(1,stage),undefined,undefined,attachment),/存储空间不足/);
 assert.equal(failed.values.has(key),false);
 assert.equal(failed.values.has('host-state:'+roomId),false);
});
