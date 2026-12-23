import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {crc32,deflateSync} from 'node:zlib';
import {pack,unpack} from 'peerjs-js-binarypack';
import {createAdapter} from '../src/adapter.mjs';
import {Controller} from '../src/controller.mjs';
import {Room} from '../src/room.mjs';
import {attachmentHash,MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES,validAttachment} from '../src/shared-attachments.mjs';
import {packScriptData,unpackScriptData} from '../src/script-sync-packet.mjs';

function pngChunk(type,data){
 const name=Buffer.from(type);
 const chunk=Buffer.alloc(data.length+12);
 chunk.writeUInt32BE(data.length);
 name.copy(chunk,4);
 data.copy(chunk,8);
 chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
 return chunk;
}

function png(width,height,size){
 const signature=Buffer.from([137,80,78,71,13,10,26,10]);
 const header=Buffer.alloc(13);
 header.writeUInt32BE(width);
 header.writeUInt32BE(height,4);
 header[8]=8;
 header[9]=2;
 const metadata=pngChunk('IHDR',header);
 const pixels=pngChunk('IDAT',deflateSync(Buffer.alloc((width*3+1)*height)));
 const end=pngChunk('IEND',Buffer.alloc(0));
 const padding=pngChunk('mmNd',Buffer.alloc(size-signature.length-metadata.length-pixels.length-end.length-12));
 return new Blob([signature,metadata,pixels,padding,end],{type:'image/png'});
}

function wav(size){
 const header=Buffer.alloc(44);
 header.write('RIFF',0);
 header.writeUInt32LE(size-8,4);
 header.write('WAVEfmt ',8);
 header.writeUInt32LE(16,16);
 header.writeUInt16LE(1,20);
 header.writeUInt16LE(1,22);
 header.writeUInt32LE(48000,24);
 header.writeUInt32LE(96000,28);
 header.writeUInt16LE(2,32);
 header.writeUInt16LE(16,34);
 header.write('data',36);
 header.writeUInt32LE(size-44,40);
 return new Blob([header,Buffer.alloc(size-44)],{type:'audio/wav'});
}

const location=new URL('http://tavern.test/');
const storage={getItem:()=>null,setItem(){}};
const mediaPath=name=>`/user/images/Room Card/${name}`;
const upload=url=>({url,type:'image',source:'upload'});
const publishContent='共同剧情';

function attachmentStore({blobReads=false,saveError}={}){
 const values=new Map(), writes=[];
 return {values,writes,get:async key=>values.get(key),
  saveAttachment:async(roomId,hash,bytes)=>{
   writes.push(bytes.byteLength);
   if(saveError)throw saveError;
   values.set(`attachment:${roomId}:${hash}`,blobReads?new Blob([bytes],{type:'image/png'}):bytes);
  }};
}

function setup(files,media,store=attachmentStore({blobReads:true})){
 const room=Room.create({name:'房主'},'host','联机');
 const hostId=room.state.players[0].id;
 const guestId=room.join({name:'来宾'},'guest');
 room.ready(guestId,true);
 room.start('0:bound',[]);
 room.action(hostId,{id:'host',round:1,content:'房主行动'});
 room.action(guestId,{id:'guest',round:1,content:'来宾行动'});
 const result=room.commit(room.beginGeneration(),`${publishContent}<user0><status>房主隐私</status></user0><user1><status>来宾隐私</status></user1>`);
 const context={characterId:0,getCurrentChatId:()=> 'bound',chat:[{mes:`${publishContent}\n<status>房主隐私</status>`,
  extra:{miemie_lobby_result:result.id,media}}]};
 const reads=[];
 const adapter=createAdapter({SillyTavern:{getContext:()=>context},location,fetch:async(url,options)=>{
  assert.deepEqual(options,{redirect:'error'});
  const path=decodeURIComponent(new URL(url).pathname);
  reads.push(path);
  const file=files.get(path);
  assert.ok(file,`unexpected fetch ${path}`);
  return new Response(file,{headers:{'Content-Type':file.type,'Content-Length':file.size}});
 }});
 adapter.mapStore=store;
 const host=new Controller(storage,adapter);
 Object.assign(host,{room,myId:hostId,mode:'host',closed:false,connected:true,nativePending:new Map([[0,true]]),
  attachmentPeers:new WeakSet(),attachmentReceipts:new WeakMap()});
 const chunks=[];
 const hostConnection={open:true,send(message){
  if(message.type==='state')this.state=structuredClone(message);
  else if(message.type==='attachment-chunk')chunks.push(message);
 }};
 host.connections.set(hostConnection,guestId);
 host.attachmentPeers.add(hostConnection);
 return {adapter,host,room,result,context,reads,chunks,hostConnection,guestId};
}

function connectGuest(state,store,readyHash){
 const requests=[];
 let acknowledge;
 const ready=new Promise(resolve=>{acknowledge=resolve;});
 const guest=new Controller(storage,{mapStore:store});
 Object.assign(guest,{mode:'guest',closed:false,connection:{open:true,send(message){
  requests.push(message);
  if(message.type==='attachment-ready'&&message.hash===readyHash)acknowledge();
 }}});
 guest.guestReceive(structuredClone(state));
 return {guest,requests,ready};
}

test('native floor PNGs cross the original size boundary, reach the seated guest and reopen from its byte cache',{timeout:15000},async()=>{
 const small=png(64,64,11206);
 const large=png(2048,2816,17322335);
 const smallPath=mediaPath('small.png'),largePath=mediaPath('large.png');
 const f=setup(new Map([[smallPath,small],[largePath,large]]),[upload(smallPath),upload(largePath)]);
 const cache=attachmentStore();
 await f.host.syncNativeFloors();
 assert.deepEqual(f.reads,[smallPath,largePath]);
 const state=f.hostConnection.state;
 const floor=state.view.results[0];
 assert.equal(floor.message,`${publishContent}\n\n<status>来宾隐私</status>`);
 assert.doesNotMatch(JSON.stringify(state),/房主隐私/);
 assert.deepEqual(floor.attachments.map(({bytes})=>bytes),[11206,17322335]);
 const [smallEntry,largeEntry]=floor.attachments;
 assert.equal(smallEntry.nativeFloorImage,undefined);
 assert.equal(largeEntry.nativeFloorImage,true);
 assert.deepEqual(floor.attachments.map(({hash})=>hash),await Promise.all([attachmentHash(small),attachmentHash(large)]));
 const unseated={open:true,send(){assert.fail('unseated connection received data');}};
 const largeWindow={type:'attachment-window',hash:largeEntry.hash,start:0,transferId:crypto.randomUUID()};
 assert.throws(()=>f.host.receive(unseated,largeWindow),/请先加入房间/);
 f.host.mapWire={descriptor:{hash:'test-map'}};
 f.host.installedPlayers=new WeakSet();
 assert.throws(()=>f.host.receive(f.hostConnection,largeWindow),/请先同步房间/);
 f.host.mapWire=null;
 await assert.rejects(f.host.receive(f.hostConnection,{...largeWindow,hash:'0'.repeat(64),nativeFloorImage:true}),/附件请求/);
 const {guest,requests}=connectGuest(state,cache);
 const drain=async ({corrupt=false}={})=>{
  await tick();
  let windows=0;
  while(requests.length){
   const request=requests.shift();
   await f.host.receive(f.hostConnection,request);
   if(request.type!=='attachment-window')continue;
   assert.equal(request.start%4,0);
   windows++;
   assert.ok(f.chunks.length>0&&f.chunks.length<=4);
   for(const chunk of f.chunks.splice(0)){
    if(corrupt&&chunk.hash===largeEntry.hash&&chunk.index===0){
     const bytes=Buffer.from(chunk.data,'base64');
     bytes[0]^=1;
     chunk.data=bytes.toString('base64');
    }
    await guest.attachments.receive(chunk);
   }
   await tick();
  }
  return windows;
 };
 try{
  const windows=await drain({corrupt:true});
  assert.equal(windows,Math.ceil(small.size/32768)+Math.ceil(large.size/32768));
  assert.equal(guest.attachments.status(smallEntry.hash),'ready');
  assert.equal(guest.attachments.status(largeEntry.hash),'failed');
  assert.equal(cache.values.has(`attachment:${f.room.state.id}:${largeEntry.hash}`),false);
  guest.attachments.retry(largeEntry.hash);
  assert.equal(await drain(),Math.ceil(large.size/32768));
  assert.equal(guest.attachments.status(largeEntry.hash),'ready');
  assert.deepEqual(cache.writes,[small.size,large.size]);
  const stored=cache.values.get(`attachment:${f.room.state.id}:${largeEntry.hash}`);
  assert.deepEqual(stored,await large.arrayBuffer());
 }finally{
  guest.connection.open=false;
  guest.attachments.reset(true);
 }
 const reopened=connectGuest(f.hostConnection.state,cache,largeEntry.hash);
 try{
  await reopened.ready;
  assert.equal(reopened.guest.attachments.status(largeEntry.hash),'ready');
  assert.equal(reopened.requests.some(message=>message.type==='attachment-window'),false);
  assert.equal(await reopened.guest.attachments.open({...largeEntry,path:'user/files/wrong-scope.png'}),null);
  const url=await reopened.guest.attachments.open(largeEntry);
  assert.ok(url);
  assert.equal(await reopened.guest.attachments.open({...largeEntry,nativeFloorImage:false}),url);
  assert.equal(await attachmentHash(await (await fetch(url)).blob()),largeEntry.hash);
 }finally{
  reopened.guest.connection.open=false;
  reopened.guest.attachments.reset(true);
 }
 const key=`attachment:${f.room.state.id}:${largeEntry.hash}`;
 const damaged=cache.values.get(key).slice(0);
 new Uint8Array(damaged)[0]^=1;
 cache.values.set(key,damaged);
 const damagedCache=connectGuest(f.hostConnection.state,cache);
 try{
  assert.equal(await damagedCache.guest.attachments.open(largeEntry),null);
  assert.notEqual(damagedCache.guest.attachments.status(largeEntry.hash),'ready');
 }finally{
  damagedCache.guest.connection.open=false;
  damagedCache.guest.attachments.reset(true);
 }
});

test('可信原生纸夹图片可超过旧单文件 128 MiB，双方保存精确字节', {timeout:90000}, async()=>{
 const size=128*1024*1024+1;
 const file=png(48,32,size),path=mediaPath('native-over-128.png');
 const f=setup(new Map([[path,file]]),[upload(path)],attachmentStore());
 await f.host.syncNativeFloors();
 const floor=f.hostConnection.state?.view.results[0];
 assert.equal(floor?.attachments?.[0]?.bytes,size);
 const [entry]=floor.attachments;
 assert.equal(entry.nativeFloorImage,true);
 assert.equal(validAttachment(entry),true);
 assert.equal(validAttachment({...entry,nativeFloorImage:false}),true);
 const cache=attachmentStore(),{guest,requests}=connectGuest(f.hostConnection.state,cache);
 let windows=0;
 try{
  await tick();
  while(requests.length){
   const request=requests.shift();
   await f.host.receive(f.hostConnection,request);
   if(request.type!=='attachment-window')continue;
   windows++;
   assert.ok(f.chunks.length>0&&f.chunks.length<=4);
   for(const chunk of f.chunks.splice(0))await guest.attachments.receive(chunk);
   await tick();
  }
  assert.equal(windows,Math.ceil(size/(8192*4)));
  assert.equal(guest.attachments.status(entry.hash),'ready');
  assert.deepEqual(cache.writes,[size]);
  const key=`attachment:${f.room.state.id}:${entry.hash}`;
  const guestFile=cache.values.get(key);
  assert.equal(guestFile.byteLength,size);
  assert.equal(await attachmentHash(new Blob([guestFile])),await attachmentHash(file));
 }finally{
  guest.connection.open=false;
  guest.attachments.reset(true);
 }
});

test('来宾浏览器配额拒绝原生图片时不确认送达',async()=>{
 const path=mediaPath('quota.png'),file=png(48,32,11206);
 const f=setup(new Map([[path,file]]),[upload(path)]);
 await f.host.syncNativeFloors();
 const [entry]=f.hostConnection.state.view.results[0].attachments;
 const quotaError=new DOMException('fixture origin storage quota','QuotaExceededError');
 const cache=attachmentStore({saveError:quotaError});
 const {guest,requests}=connectGuest(f.hostConnection.state,cache);
 try{
  await tick();
  await f.host.receive(f.hostConnection,requests.shift());
  assert.equal(f.chunks.length,2);
  for(const chunk of f.chunks.splice(0))await guest.attachments.receive(chunk);
  assert.deepEqual(cache.writes,[file.size]);
  assert.equal(cache.values.size,0);
  assert.equal(guest.attachments.status(entry.hash),'failed');
  assert.equal(requests.some(message=>message.type==='attachment-ready'),false);
 }finally{
  guest.connection.open=false;
  guest.attachments.reset(true);
 }
});

test('native image allowance keeps upload provenance, browser quota errors and other packet boundaries',async t=>{
 const warning=t.mock.method(console,'warn',()=>{});
 const oversized=png(64,64,MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES+1);
 const legacyPath=mediaPath('legacy.png'), largePath=mediaPath('large.png'), audioPath=mediaPath('large.wav');
 const nonImage='/user/files/other.png', wrongMime=mediaPath('wrong-type.png');
 const entries=[{url:legacyPath,type:'image'},upload(largePath),{url:audioPath,type:'audio',source:'generated'},upload(nonImage),upload(wrongMime),
  upload('http://other.test/user/images/card/large.png'),upload('/user/images/card%2F..%2Funsafe.png')];
 const files=new Map([[legacyPath,oversized],[largePath,oversized],[nonImage,oversized],
  [audioPath,oversized.slice(0,oversized.size,'audio/wav')],[wrongMime,oversized.slice(0,oversized.size,'audio/wav')]]);
 const saveError=new DOMException('浏览器存储空间不足','QuotaExceededError');
 const store=attachmentStore({saveError});
 const f=setup(files,entries,store);
 assert.throws(()=>f.host.extensions.register({id:'tavern-native',name:'扩展',version:'1',capabilities:['image']}),/注册资料/);
 const ext=f.host.extensions.register({id:'demo',name:'扩展',version:'1',capabilities:['image']});
 await assert.rejects(ext.forMessage(0).publishAttachment({path:largePath.slice(1),file:oversized,nativeFloorImage:true}),error=>error===saveError);
 await f.host.syncNativeFloors();
 assert.deepEqual(f.reads,[legacyPath,largePath,audioPath,nonImage,wrongMime]);
 assert.deepEqual(store.writes,Array(5).fill(oversized.size));
 assert.equal(store.values.size,0);
 assert.equal(f.result.attachments,undefined);
 assert.ok(warning.mock.calls.some(({arguments:args})=>args[1]===saveError.message));
 assert.ok(warning.mock.calls.some(({arguments:args})=>args[1].includes('类型不符')));
 const digest=await attachmentHash(oversized);
 assert.equal(validAttachment({path:largePath.slice(1),type:'image/png',bytes:oversized.size,hash:digest}),true);
 assert.equal(validAttachment({path:'user/files/other.png',type:'image/png',bytes:oversized.size,hash:digest,nativeFloorImage:true}),false);
 assert.equal(validAttachment({path:'user/images/../other.png',type:'image/png',bytes:oversized.size,hash:digest,nativeFloorImage:true}),false);
 assert.equal(validAttachment({path:'user/images/wrong.webp',type:'image/png',bytes:oversized.size,hash:digest,nativeFloorImage:true}),false);
 assert.equal(validAttachment({path:largePath.slice(1),type:'application/octet-stream',bytes:oversized.size,hash:digest,nativeFloorImage:true}),false);
 const packet=await packScriptData({files:[oversized]});
 assert.equal(await attachmentHash((await unpackScriptData(packet.blob)).files[0]),digest);
 await assert.rejects(unpackScriptData(oversized),/头无效/);
});

test('trusted native floor audio crosses 16 MiB, transfers verified bytes and reopens from cache',{timeout:15000},async t=>{
 t.mock.method(console,'warn',()=>{});
 const small=wav(96044),large=wav(MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES+2);
 const smallPath=mediaPath('small.wav'),largePath=mediaPath('large.wav');
 const media=[{url:smallPath,type:'audio',source:'upload'},{url:largePath,type:'audio',source:'upload'}];
 const f=setup(new Map([[smallPath,small],[largePath,large]]),media);
 const [smallHash,largeHash]=await Promise.all([attachmentHash(small),attachmentHash(large)]);
 await f.host.syncNativeFloors();
 const attachments=f.hostConnection.state.view.results[0].attachments;
 assert.deepEqual(attachments.map(({bytes,hash})=>[bytes,hash]),[[small.size,smallHash],[large.size,largeHash]]);
 const [smallEntry,largeEntry]=attachments;
 assert.equal(smallEntry.nativeFloorAudio,undefined);
 assert.equal(largeEntry.nativeFloorAudio,true);
 assert.equal(largeEntry.nativeFloorImage,undefined);
 assert.equal(validAttachment({...largeEntry,nativeFloorAudio:false}),true);
 assert.equal(validAttachment({...largeEntry,path:'user/files/large.wav'}),false);
 assert.equal(validAttachment({...largeEntry,path:'user/images/qa/wrong.ogg'}),false);

 const cache=attachmentStore();
 const {guest,requests}=connectGuest(f.hostConnection.state,cache);
 try{
  const transfer=async corrupt=>{
   await tick();
   while(requests.length){
    await f.host.receive(f.hostConnection,requests.shift());
    for(const chunk of f.chunks.splice(0)){
     if(corrupt&&chunk.hash===largeHash&&chunk.index===0){
      const bytes=Buffer.from(chunk.data,'base64');
      bytes[0]^=1;
      chunk.data=bytes.toString('base64');
     }
     await guest.attachments.receive(chunk);
    }
    await tick();
   }
  };
  await transfer(true);
  assert.equal(guest.attachments.status(smallHash),'ready');
  assert.equal(guest.attachments.status(largeHash),'failed');
  assert.equal(cache.values.has(`attachment:${f.room.state.id}:${largeHash}`),false);
  guest.attachments.retry(largeHash);
  await transfer(false);
  assert.equal(guest.attachments.status(largeHash),'ready');
  assert.deepEqual(cache.writes,[small.size,large.size]);
 }finally{
  guest.connection.open=false;
  guest.attachments.reset(true);
 }
 const reopened=connectGuest(f.hostConnection.state,cache,largeHash);
 try{
  await reopened.ready;
  assert.equal(reopened.requests.some(message=>message.type==='attachment-window'),false);
  const url=await reopened.guest.attachments.open(largeEntry);
  const restored=await(await fetch(url)).blob();
  assert.equal(restored.type,'audio/wav');
  assert.equal(await attachmentHash(restored),largeHash);
 }finally{
  reopened.guest.connection.open=false;
  reopened.guest.attachments.reset(true);
 }
 media[1].source='generated';
 await syncFloor(f,0);
 assert.deepEqual(f.hostConnection.state.view.results[0].attachments.map(({hash})=>hash),[smallHash]);
 const stale={type:'attachment-window',hash:largeHash,start:0,transferId:crypto.randomUUID()};
 await assert.rejects(f.host.receive(f.hostConnection,stale),/附件请求/);
});

test('large fallback audio and uploaded audio both report actual storage failure without publishing',async t=>{
 const warning=t.mock.method(console,'warn',()=>{});
 const large=wav(MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES+2);
 const badSource=mediaPath('generated.wav'),badPath='/user/files/qa/ordinary.wav',badMime=mediaPath('mismatch.wav');
 const trusted=mediaPath('verified.wav');
 const media=[{url:badSource,type:'audio',source:'generated'},{url:badPath,type:'audio',source:'upload'},
  {url:badMime,type:'audio',source:'upload'},{url:trusted,type:'audio',source:'upload'}];
 const files=new Map([[badSource,large],[badPath,large],[badMime,large.slice(0,large.size,'image/png')],[trusted,large]]);
 const quotaError=new DOMException('fixture IndexedDB quota','QuotaExceededError');
 const cache=attachmentStore({saveError:quotaError});
 const f=setup(files,media,cache);
 const extension=f.host.extensions.register({id:'voice',name:'声音',version:'1',capabilities:['audio']});
 await assert.rejects(extension.forMessage(0).publishAttachment({path:trusted.slice(1),file:large,nativeFloorAudio:true}),error=>error===quotaError);
 await f.host.syncNativeFloors();
 assert.deepEqual(cache.writes,Array(4).fill(large.size));
 assert.equal(f.result.attachments,undefined);
 assert.ok(warning.mock.calls.some(({arguments:args})=>args[1]===quotaError.message));
 assert.ok(warning.mock.calls.some(({arguments:args})=>args[1].includes('类型不符')));
 const hash=await attachmentHash(large);
 assert.equal(validAttachment({path:trusted.slice(1),type:'application/octet-stream',bytes:large.size,hash,nativeFloorAudio:true}),false);
});

test('already supported non-PNG native images use the same allowance and chunk sender',async t=>{
 const frame=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
 const comment=Buffer.alloc(MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES+256);
 for(let i=0;i<comment.length;i+=256)comment[i]=255;
 const gif=new Blob([frame.subarray(0,-1),Buffer.from([0x21,0xfe]),comment,Buffer.from([0,0x3b])],{type:'image/gif'});
 const path=mediaPath('large.gif');
 const f=setup(new Map([[path,gif]]),[upload(path)]);
 t.after(()=>f.host.attachments.reset(true));
 await f.host.syncNativeFloors();
 const [entry]=f.hostConnection.state.view.results[0].attachments;
 assert.equal(entry.type,'image/gif');
 assert.equal(entry.bytes,gif.size);
 assert.equal(entry.hash,await attachmentHash(gif));
 assert.equal(validAttachment(entry),true);
 await f.host.receive(f.hostConnection,{type:'attachment-window',hash:entry.hash,start:0,transferId:crypto.randomUUID()});
 assert.equal(f.chunks.length,4);
 const bytes=Buffer.concat(f.chunks.map(chunk=>Buffer.from(chunk.data,'base64')));
 assert.deepEqual(bytes,Buffer.from(await gif.slice(0,bytes.length).arrayBuffer()));
});

function addUploads(files,media,first,count){
 const paths=[];
 for(let n=first;n<first+count;n++){
  const path=mediaPath(`upload-${n}.png`);
  files.set(path,png(16,16,700+n));
  media.push(upload(path));
  paths.push(path.slice(1));
 }
 return paths;
}

function addResult(f){
 const {room,host,guestId,context}=f;
 const round=room.state.round;
 room.action(host.myId,{id:`host-${round}`,round,content:'房主行动'});
 room.action(guestId,{id:`guest-${round}`,round,content:'来宾行动'});
 const result=room.commit(room.beginGeneration(),`${publishContent}<user0><status>房主隐私</status></user0><user1><status>来宾隐私</status></user1>`);
 const media=[];
 context.chat.push({mes:`${publishContent}\n<status>房主隐私</status>`,extra:{miemie_lobby_result:result.id,media}});
 return media;
}

function countedFiles(host){
 return host.room.state.results.flatMap(result=>result.attachments??[]);
}

async function syncFloor(f,floor,refresh=false){
 f.host.nativePending.set(floor,refresh);
 await f.host.syncNativeFloors();
}

function closeGuest(guest){
 guest.connection.open=false;
 guest.attachments.reset(true);
}

for(const source of ['generated','api'])test(`native non-upload floor image (${source}) over 16 MiB transfers and honors source and ownership`, {timeout:24000},async t=>{
 const limit=MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES;
 const filename=source==='generated'?'QA generated stable-diffusion.png':'inline_image_1796938000000_0.png';
 const path=mediaPath(filename);
 const envPrefix=source==='generated'?'MM_QA_NATIVE_GENERATED_IMAGE':'MM_QA_NATIVE_API_INLINE_IMAGE';
 const suppliedUrl=process.env[envPrefix+'_URL'];
 let image;
 if(suppliedUrl){
  const url=new URL(suppliedUrl);
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(decodeURIComponent(url.pathname),path);
  const response=await fetch(url,{redirect:'error'});
  assert.equal(response.status,200);
  image=await response.blob();
 }else image=png(48,32,limit+1);
 assert.equal(image.size,limit+1);
 assert.equal(image.type,'image/png');
 const sha=await attachmentHash(image);
 if(process.env[envPrefix+'_SHA'])assert.equal(sha,process.env[envPrefix+'_SHA']);

 const wrongPath='/user/files/qa/generated.png', unknown=mediaPath('unknown.png'), wrongType=mediaPath('wrong-type.png');
 const incorrectResponse=mediaPath('unexpected-response-type.png');
 const foreign='https://other.invalid/user/images/foreign.png';
 const altApi=mediaPath('api-provided-url.png');
 const media=[{url:path,type:'image',source},
  {url:wrongPath,type:'image',source:'generated'}, {url:unknown,type:'image',source:'other'},
  {url:foreign,type:'image',source:'generated'}, {url:wrongType,type:'audio',source:'generated'},
  {url:altApi,type:'image',source:'api'},
  {url:incorrectResponse,type:'image',source:'generated'}];
 const files=new Map([path,wrongPath,unknown,wrongType,altApi].map(key=>[key,image]));
 files.set(incorrectResponse,image.slice(0,image.size,'audio/wav'));
 const warning=t.mock.method(console,'warn',()=>{});
 const f=setup(files,media);
 await syncFloor(f,0,true);
 assert.deepEqual(f.reads,[path,wrongPath,unknown,altApi,incorrectResponse]);
 const [entry,...fallback]=f.hostConnection.state.view.results[0].attachments;
 assert.deepEqual(fallback.map(file=>file.path),[wrongPath,unknown,altApi].map(path=>path.slice(1)));
 assert.ok(fallback.every(file=>file.hash===sha && file.bytes===image.size && !file.nativeFloorImage));
 assert.deepEqual({path:entry.path,bytes:entry.bytes,hash:entry.hash,nativeFloorImage:entry.nativeFloorImage},
  {path:path.slice(1),bytes:limit+1,hash:sha,nativeFloorImage:true});
 assert.equal(f.result.attachments[0].owner,'tavern-native');
 assert.equal(entry.nativeGeneratedImage,undefined,'adapter metadata does not enter the wire format');
 assert.ok(warning.mock.calls.some(({arguments:args})=>args[1]==='联机附件类型不符'));
 const unseated={open:true,send(){assert.fail('unseated connection received a generated attachment');}};
 const first={type:'attachment-window',hash:sha,transferId:crypto.randomUUID(),start:0};
 assert.throws(()=>f.host.receive(unseated,first),/先加入房间/);
 f.host.mapWire={descriptor:{hash:'test-map'}};
 f.host.installedPlayers=new WeakSet();
 assert.throws(()=>f.host.receive(f.hostConnection,first),/先同步房间/);
 f.host.mapWire=null;

 const cache=attachmentStore(),{guest,requests}=connectGuest(f.hostConnection.state,cache);
 let windows=0;
 try{
  await tick();
  while(requests.length){
   const request=unpack(pack(requests.shift()));
   await f.host.receive(f.hostConnection,request);
   if(request.type==='attachment-window')windows++;
   for(const chunk of f.chunks.splice(0))await guest.attachments.receive(unpack(pack(chunk)));
   await tick();
  }
  assert.equal(windows,Math.ceil(image.size/32768));
  assert.equal(guest.attachments.status(sha),'ready');
  assert.deepEqual(cache.writes,[limit+1]);
  assert.equal(await attachmentHash(new Blob([cache.values.get(`attachment:${f.room.state.id}:${sha}`)])),sha);
 }finally{closeGuest(guest);}

 const reopened=connectGuest(f.hostConnection.state,cache,sha);
 try{
  await reopened.ready;
  assert.equal(reopened.requests.some(message=>message.type==='attachment-window'),false);
  const url=await reopened.guest.attachments.open(entry);
  assert.equal(await attachmentHash(await (await fetch(url)).blob()),sha);
 }finally{closeGuest(reopened.guest);}

 media[0].source='other';
 await syncFloor(f,0,true);
 assert.ok(countedFiles(f.host).some(file=>file.path===entry.path && file.hash===sha && !file.nativeFloorImage));
 media.splice(0);
 await syncFloor(f,0,true);
 assert.deepEqual(countedFiles(f.host),[]);
 await assert.rejects(f.host.receive(f.hostConnection,first),/附件请求/);
 assert.throws(()=>f.host.extensions.register({id:'tavern-native',name:'未授权来源',version:'1',capabilities:['image']}),/注册资料/);
 const own=await extension(f).forMessage(0).publishAttachment({path:'images/third-party-large.png',file:image,nativeGeneratedImage:true});
 assert.equal(own.nativeFloorImage,undefined);
 assert.equal(f.result.attachments[0].owner,'count-fixture');
 t.diagnostic(JSON.stringify({source,imageBytes:image.size,sha256:sha,windows,guestReadFromCache:true,nativeHttpFixture:!!suppliedUrl}));
});

function extension(f){
 return f.host.extensions.register({id:'count-fixture',name:'联机附件测试',version:'1',capabilities:['image','audio']});
}

test('V1 publishes ordinary small and 16 MiB+1 images, rejects corrupted bytes and cold reopens the original hashes',async()=>{
 const f=setup(new Map(),[]);
 const scope=extension(f).forMessage(0);
 const files=[png(48,32,11206),png(48,32,16*1024*1024+1)];
 const paths=['sdk/ordinary.png','sdk/large.png'];
 const hashes=await Promise.all(files.map(attachmentHash));
 for(const [index,file] of files.entries()){
  const published=await scope.publishAttachment({path:paths[index],file});
  assert.equal(published.hash,hashes[index]);
  assert.equal(published.bytes,file.size);
 }
 const state=f.hostConnection.state;
 const entries=state.view.results[0].attachments;
 assert.deepEqual(entries.map(entry=>entry.path),paths);
 assert.deepEqual(entries.map(entry=>entry.hash),hashes);
 assert.ok(entries.every(entry=>!entry.nativeFloorImage&&!entry.nativeFloorAudio));
 const cache=attachmentStore();
 const {guest,requests}=connectGuest(state,cache);
 const connection=guest.connection;
 guest.mapChat=f.room.state;
 guest.adapter.floorMessage=()=>({resultId:f.result.id,variant:0});
 const guestSource=guest.extensions.register({id:'qa-v1-guest',name:'来宾',version:'1',capabilities:['image']});
 const guestScope=guestSource.forMessage(0);
 assert.equal(guestScope?.role,'guest');
 assert.equal(guestScope.publishAttachment,undefined);
 async function drain(corrupt){
  await tick();
  while(requests.length){
   const request=requests.shift();
   if(request.type==='attachment-window')await f.host.receive(f.hostConnection,request);
   for(const chunk of f.chunks.splice(0)){
    if(corrupt&&chunk.hash===hashes[1]&&chunk.index===0){
     const bytes=Buffer.from(chunk.data,'base64');
     bytes[0]^=1;
     chunk.data=bytes.toString('base64');
    }
    await guest.attachments.receive(chunk);
   }
   await tick();
  }
 }
 try{
  await drain(true);
  assert.equal(guest.attachments.status(hashes[0]),'ready');
  assert.equal(guest.attachments.status(hashes[1]),'failed');
  assert.deepEqual(cache.writes,[files[0].size]);
  guest.attachments.retry(hashes[1]);
  await drain(false);
  assert.equal(guest.attachments.status(hashes[1]),'ready');
  assert.deepEqual(cache.writes,files.map(file=>file.size));
 }finally{
  guestSource.release();
  connection.open=false;
  guest.attachments.reset(true);
  f.host.attachments.reset(true);
 }
 const reopened=connectGuest(state,cache,hashes[1]);
 try{
  await reopened.ready;
  assert.equal(reopened.requests.some(message=>message.type==='attachment-window'),false);
  for(const entry of entries){
   const url=await reopened.guest.attachments.open(entry);
   const cached=await(await fetch(url)).blob();
   assert.equal(cached.type,'image/png');
   assert.equal(await attachmentHash(cached),entry.hash);
  }
 }finally{closeGuest(reopened.guest);}
});

test('V1 large upload reports storage failure before publishing any attachment description',async()=>{
 const quotaError=new DOMException('浏览器存储空间不足','QuotaExceededError');
 const store=attachmentStore({saveError:quotaError});
 const f=setup(new Map(),[],store);
 const file=wav(16*1024*1024+2);
 const scope=extension(f).forMessage(0);
 await assert.rejects(scope.publishAttachment({path:'sdk/large.wav',file}),error=>error===quotaError);
 assert.deepEqual(store.writes,[file.size]);
 assert.equal(store.values.size,0);
 assert.equal(f.result.attachments,undefined);
});

test('第 25 张纸夹图片实时追加到同一楼层，重入清单完整',async t=>{
 const warning=t.mock.method(console,'warn',()=>{});
 const files=new Map(),media=[];
 const f=setup(files,media);
 const paths=addUploads(files,media,1,24);
 await syncFloor(f,0);
 assert.equal(countedFiles(f.host).length,24);
 const {guest}=connectGuest(f.hostConnection.state,attachmentStore());
 try{
  paths.push(...addUploads(files,media,25,1));
  await syncFloor(f,0);
  guest.guestReceive(f.hostConnection.state);
  assert.equal(countedFiles(f.host).length,25,warning.mock.calls.map(call=>call.arguments[1]).join('；'));
  assert.deepEqual(guest.view.results[0].attachments.map(entry=>entry.path),paths);
 }finally{closeGuest(guest);}
 const newPeer={open:true,send(state){this.state=structuredClone(state);}};
 f.host.sendState(newPeer,f.guestId);
 const reentered=connectGuest(newPeer.state,attachmentStore());
 try{
  assert.deepEqual(reentered.guest.view.results[0].attachments.map(entry=>entry.path),paths);
  assert.equal(reentered.guest.view.results[0].attachments[24].hash,await attachmentHash(files.get('/'+paths[24])));
 }finally{closeGuest(reentered.guest);}
});

test('整房第 257 张纸夹图片写入第十一楼，当前楼层共 17 张',async t=>{
 const warning=t.mock.method(console,'warn',()=>{});
 const files=new Map(),media=[];
 const f=setup(files,media);
 const paths=[addUploads(files,media,1,24)];
 await syncFloor(f,0);
 let lastFloor;
 for(let floor=1;floor<=10;floor++){
  lastFloor=addResult(f);
  paths.push(addUploads(files,lastFloor,floor*24+1,floor===10?16:24));
  await syncFloor(f,floor);
 }
 assert.equal(countedFiles(f.host).length,256);
 paths[10].push(...addUploads(files,lastFloor,257,1));
 await syncFloor(f,10);
 assert.equal(countedFiles(f.host).length,257,warning.mock.calls.map(call=>call.arguments[1]).join('；'));
 assert.equal(f.room.state.results[10].attachments.length,17);
 const newPeer={open:true,send(state){this.state=structuredClone(state);}};
 f.host.sendState(newPeer,f.guestId);
 const {guest}=connectGuest(newPeer.state,attachmentStore());
 try{
  assert.deepEqual(guest.view.results.map(result=>result.attachments.map(entry=>entry.path)),paths);
  assert.equal(guest.view.results[10].attachments[16].hash,await attachmentHash(files.get('/'+paths[10][16])));
 }finally{closeGuest(guest);}

});

for(const origin of ['原生纸夹音频','第三方附件']){
 for(const lengths of [[25],[...Array(10).fill(24),17]]){
  const total=lengths.reduce((sum,count)=>sum+count,0);
  test(`${origin}第 ${total} 件抵达来宾并可按原字节读回`,async t=>{
   const warning=t.mock.method(console,'warn',()=>{});
   const files=new Map();
   let media=[];
   const f=setup(files,media);
   const publicSource=origin==='第三方附件'?extension(f):null;
   const cache=attachmentStore();
   const orderedPaths=[];
   let n=0;
   let lastFile;
   for(const [floor,count] of lengths.entries()){
    if(floor)media=addResult(f);
    const scope=publicSource?.forMessage(floor);
    if(publicSource)assert.equal(scope?.role,'host');
    const paths=[];
    for(let index=0;index<count;index++){
     n++;
     const path=scope?`images/attachment-${n}.png`:mediaPath(`audio-${n}.wav`).slice(1);
     lastFile=scope?png(16,16,700+n):wav(100+2*n);
     paths.push(path);
     if(scope)await scope.publishAttachment({path,file:lastFile});
     else{
      files.set('/'+path,lastFile);
      media.push({url:'/'+path,type:'audio',source:'upload'});
     }
    }
    if(!scope)await syncFloor(f,floor);
    orderedPaths.push(paths);
   }
   assert.equal(countedFiles(f.host).length,total,warning.mock.calls.at(-1)?.arguments[1]);
   assert.deepEqual(f.room.state.results.map(row=>row.attachments?.map(({path})=>path)),orderedPaths);
   const state=f.hostConnection.state;
   const last=state.view.results.at(-1).attachments.at(-1);
   assert.equal(last.hash,await attachmentHash(lastFile));
   const {guest,requests}=connectGuest(state,cache);
   try{
    assert.deepEqual(guest.view.results.map(row=>row.attachments.map(({path})=>path)),orderedPaths);
    await tick();
    while(requests.length){
     await f.host.receive(f.hostConnection,requests.shift());
     for(const chunk of f.chunks.splice(0))await guest.attachments.receive(chunk);
     await tick();
    }
    assert.equal(guest.attachments.status(last.hash),'ready');
    const url=await guest.attachments.open(last);
    const saved=await(await fetch(url)).blob();
    assert.equal(saved.type,last.type);
    assert.equal(await attachmentHash(saved),last.hash);
   }finally{closeGuest(guest);}
  });
 }
}

test('第三方不能冒用原生来源、非法路径或覆盖原生路径',async()=>{
 const files=new Map(),media=[];
 const f=setup(files,media);
 const [path]=addUploads(files,media,1,1);
 await syncFloor(f,0);
 assert.throws(()=>f.host.extensions.register({id:'tavern-native',name:'伪造来源',version:'1',capabilities:['image']}),/注册资料/);
 const scope=extension(f).forMessage(0);
 const image=png(16,16,731);
 await assert.rejects(scope.publishAttachment({path:'images/../forged.png',file:image}),/有效的相对路径/);
 const spoof=await scope.publishAttachment({path:mediaPath('forged.png').slice(1),
  file:png(16,16,MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES+1),nativeFloorImage:true});
 assert.equal(spoof.nativeFloorImage,undefined);
 assert.equal(f.result.attachments[1].owner,'count-fixture');
 assert.equal(f.hostConnection.state.view.results[0].attachments[1].nativeFloorImage,undefined);
 await assert.rejects(scope.publishAttachment({path,file:image}),/路径已被/);
 const published=await scope.publishAttachment({path:'images/third-party.png',file:image});
 await scope.publishAttachment({path:published.path,file:png(16,16,732)});
 assert.equal(countedFiles(f.host).length,3);
 assert.equal(f.result.attachments[2].path,published.path);
 assert.notEqual(f.result.attachments[2].hash,published.hash);
});

test('旧小图仅在核对真实楼层来源后补记上传标记，保持原顺序及字节',async()=>{
 const files=new Map(),media=[];
 const f=setup(files,media);
 const [uploaded]=addUploads(files,media,1,1);
 const generated=mediaPath('old-generated.png');
 files.set(generated,png(16,16,726));
 media.push({url:generated,type:'image',source:'generated'});
 await syncFloor(f,0);
 const oldEntries=countedFiles(f.host);
 // Rooms created before provenance was stored on small images have neither flag.
 for(const entry of oldEntries)delete entry.nativeFloorImage;
 f.reads.length=0;
 const contents=f.result.attachments.map(({path,hash})=>({path,hash}));
 await syncFloor(f,0);
 assert.deepEqual(f.reads,['/'+uploaded]);
 assert.deepEqual(f.result.attachments.map(({path,hash})=>({path,hash})),contents);
 assert.deepEqual(f.result.attachments.map(row=>row.nativeFloorImage),[true,undefined]);
});

test('同次可信原生大图跨窗只读一次，另一连接或新 ID 独立读取',async t=>{
 const path=mediaPath('reuse.png'),file=png(48,32,MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES+1);
 const store=attachmentStore(),get=store.get;
 const reads=[];
 store.get=async key=>{reads.push(key);return get(key);};
 const f=setup(new Map([[path,file]]),[upload(path)],store);
 t.after(()=>f.host.attachments.reset(true));
 await f.host.syncNativeFloors();
 const [entry]=f.hostConnection.state.view.results[0].attachments;
 const window={type:'attachment-window',hash:entry.hash,start:0,transferId:crypto.randomUUID()};
 const cacheKey=`attachment:${f.room.state.id}:${entry.hash}`;
 await f.host.receive(f.hostConnection,window);
 await f.host.receive(f.hostConnection,{...window,start:4});
 assert.deepEqual(reads,[cacheKey]);
 assert.deepEqual(f.chunks.map(chunk=>chunk.index),[0,1,2,3,4,5,6,7]);
 assert.equal(f.chunks.every(chunk=>chunk.transferId===window.transferId),true);
 const otherChunks=[];
 const other={open:true,send:message=>otherChunks.push(message)};
 f.host.connections.set(other,f.guestId);
 f.host.attachmentPeers.add(other);
 await f.host.receive(other,window);
 assert.equal(otherChunks.length,4);
 assert.deepEqual(reads,[cacheKey,cacheKey]);
 await f.host.receive(f.hostConnection,{...window,transferId:crypto.randomUUID()});
 assert.deepEqual(reads,[cacheKey,cacheKey,cacheKey]);
});


test('原生大图变体过期不沿用旧传输，新的有效传输重新读盘',async t=>{
 const path=mediaPath('variant.png'),file=png(48,32,MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES+1);
 const store=attachmentStore(),get=store.get;
 let reads=0;
 store.get=async key=>{reads++;return get(key);};
 const f=setup(new Map([[path,file]]),[upload(path)],store);
 t.after(()=>f.host.attachments.reset(true));
 await f.host.syncNativeFloors();
 const [entry]=f.hostConnection.state.view.results[0].attachments;
 const request={type:'attachment-window',hash:entry.hash,start:0,transferId:crypto.randomUUID()};
 await f.host.receive(f.hostConnection,request);
 assert.equal(reads,1);
 f.chunks.length=0;
 const attachments=f.result.attachments;
 f.result.variant=1;
 f.result.attachments=[];
 f.host.broadcast();
 await assert.rejects(f.host.receive(f.hostConnection,{...request,start:4}),/附件请求已过期/);
 assert.equal(f.chunks.length,0);
 assert.equal(reads,1);
 f.result.attachments=attachments;
 f.host.broadcast();
 await f.host.receive(f.hostConnection,{...request,transferId:crypto.randomUUID()});
 assert.equal(reads,2);
 assert.equal(f.chunks.length,4);
});

test('原生大图传输在连接释放后的迟到读取不发分片',async t=>{
 const path=mediaPath('released.png'),file=png(48,32,MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES+1);
 const store=attachmentStore(),get=store.get;
 let finish;
 store.get=async key=>new Promise(resolve=>{finish=async()=>resolve(await get(key));});
 const f=setup(new Map([[path,file]]),[upload(path)],store);
 t.after(()=>f.host.attachments.reset(true));
 await f.host.syncNativeFloors();
 const [entry]=f.hostConnection.state.view.results[0].attachments;
 const request={type:'attachment-window',hash:entry.hash,start:0,transferId:crypto.randomUUID()};
 const pending=f.host.receive(f.hostConnection,request);
 f.host.attachments.releaseSender(f.hostConnection);
 await finish();
 await pending;
 assert.equal(f.chunks.length,0);
});

test('同哈希的两个楼层换序时继续既有传输，授权楼离开后只读当前有效副本',async t=>{
 const pathA=mediaPath('same-a.png'),pathB=mediaPath('same-b.png'),file=png(48,32,MAX_NATIVE_FALLBACK_ATTACHMENT_BYTES+1);
 const store=attachmentStore(),get=store.get;
 let reads=0;
 store.get=async key=>{reads++;return get(key);};
 const f=setup(new Map([[pathA,file],[pathB,file]]),[upload(pathA)],store);
 t.after(()=>f.host.attachments.reset(true));
 await f.host.syncNativeFloors();
 const floorA=f.result;
 addResult(f);
 f.context.chat[1].extra.media=[upload(pathB)];
 await syncFloor(f,1);
 const floorB=f.room.state.results[1];
 const [entryA]=floorA.attachments,[entryB]=floorB.attachments;
 assert.equal(entryA.hash,entryB.hash);
 const window={type:'attachment-window',hash:entryA.hash,start:0,transferId:crypto.randomUUID()};
 await f.host.receive(f.hostConnection,window);
 assert.equal(reads,1);
 f.room.state.results.reverse();
 f.host.broadcast();
 assert.equal(f.hostConnection.state.view.results[0].id,floorB.id);
 await f.host.receive(f.hostConnection,{...window,start:4});
 assert.equal(reads,1);
 assert.deepEqual(f.chunks.map(chunk=>chunk.index),[0,1,2,3,4,5,6,7]);
 floorA.attachments=[];
 f.host.broadcast();
 await f.host.receive(f.hostConnection,{...window,start:8});
 assert.equal(reads,2);
 assert.deepEqual(f.chunks.slice(-4).map(chunk=>chunk.index),[8,9,10,11]);
 f.room.state.branch={id:crypto.randomUUID(),resultId:floorB.id};
 f.host.branchAcks=new WeakMap();
 f.host.broadcast();
 await assert.rejects(f.host.receive(f.hostConnection,{...window,start:12}),/附件请求已过期/);
 assert.equal(reads,2);
 assert.equal(f.chunks.length,12);
 await f.host.receive(f.hostConnection,{type:'branch-ready',branchId:f.room.state.branch.id});
 const branchWindow={...window,transferId:crypto.randomUUID()};
 await f.host.receive(f.hostConnection,branchWindow);
 assert.equal(reads,3);
 floorB.attachments=[];
 f.host.broadcast();
 await assert.rejects(f.host.receive(f.hostConnection,{...branchWindow,start:4}),/附件请求已过期/);
 assert.equal(reads,3);
 assert.equal(f.chunks.length,16);
});
