import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFiles,writeFiles,serveFileWindow} from '../src/resource-files.mjs';
import {MAP_CHUNK_WINDOW,validateMapDescriptor,validateRoomMap} from '../src/room-map.mjs';
import {roomResources} from '../src/room-session.mjs';

function storage(){
  const values=new Map();
  return {has:key=>values.has(key),get:key=>values.get(key),put:(key,value)=>values.set(key,value)};
}

test('真实分片保留超过旧嵌套阈值的合法 JSON，拒绝循环数据',async()=>{
 const room=crypto.randomUUID(),store=storage();
 let data={tail:'完整值'};
 for(let level=0;level<108;level++)data={next:data};
 const wire=await writeFiles(store,room,data,undefined,{reuseSnapshot:true});
 assert.deepEqual(await readFiles(store,room,wire.descriptor),data);
 const cycle={};cycle.self=cycle;
 await assert.rejects(writeFiles(store,room,cycle,wire,{reuseSnapshot:true}),/循环引用/);
});

test('按资源同步并校验超过 64 本世界书，仍拒绝断开的绑定',async()=>{
 const roomId=crypto.randomUUID(),host=storage();
 const books=Array.from({length:65},(_,i)=>({name:`世界书 ${i}`,data:{entries:{0:{content:`条目 ${i}`}}}}));
 const links={primary:books[0].name,chat:books[1].name,additional:[],global:books.slice(2).map(book=>book.name)};
 const map={schema:1,roomId,avatar:'头像',card:{data:{name:'角色'}},books,links};
 const wire=await writeFiles(host,roomId,map);
 const received=await readFiles(host,roomId,wire.descriptor);
 assert.deepEqual(validateRoomMap(received),map);
 received.links.additional.push('未传输的世界书');
 assert.throws(()=>validateRoomMap(received),/缺少引用/);
});

test('房间地图保留宿主角色卡的长显示名，继续拒绝无效卡名',async()=>{
  const roomId=crypto.randomUUID(),host=storage();
  const name='C'.repeat(296)+'-尾保留X';
  const map={schema:1,roomId,avatar:'头像',card:{data:{name}},books:[],links:{primary:null,chat:null,additional:[]}};
  const wire=await writeFiles(host,roomId,map);
  const received=validateRoomMap(await readFiles(host,roomId,wire.descriptor));
  assert.equal(roomResources(received).character,name);
  assert.equal(received.card.data.name.length,301);
  for(const invalid of ['', '  ', 301]){
    assert.throws(()=>validateRoomMap({...map,card:{data:{name:invalid}}}),/角色卡或世界书格式无效/);
  }
});

test('房间地图保留原生世界书与预设长名称和绑定',async()=>{
  const roomId=crypto.randomUUID(),host=storage();
  const bookName='B'.repeat(197)+'TAIL',presetName='P'.repeat(197)+'TAIL';
  const map={schema:1,roomId,avatar:'',card:{data:{name:'角色'}},
    books:[{name:bookName,data:{entries:{}}}],links:{primary:bookName,chat:null,additional:[]},
    preset:{name:presetName,data:{settings:{temperature:0.42},prompts:[],prompts_unused:[]}}};
  const wire=await writeFiles(host,roomId,map);
  assert.deepEqual(validateRoomMap(await readFiles(host,roomId,wire.descriptor)),map);
  const unsafe='folder/book';
  assert.throws(()=>validateRoomMap({...map,books:[{name:unsafe,data:{entries:{}}}],
    links:{...map.links,primary:unsafe}}),/角色卡或世界书格式无效/);
  assert.throws(()=>validateRoomMap({...map,preset:{...map.preset,name:unsafe}}),/预设格式无效/);
});

test('大房间按资源断点续传，修改正则和世界书绑定时复用其余条目', async()=>{
  const room=crypto.randomUUID(),host=storage(),guest=storage();
  const inputMiB=process.env.MIEMIE_TEST_OVER_128==='1'?97:13;
  const content=randomBytes(inputMiB*1024*1024).toString('base64');
  const book={name:'世界书',data:{entries:{'0':{content},'1':{content:'另一条'}}}};
  const map={avatar:'头像',books:[book],links:{global:[book.name]},globalRegexes:[{id:'rule',replaceString:'蓝色'}]};
  let wire=await writeFiles(host,room,map);
  assert.ok(wire.descriptor.bytes>(inputMiB===97?128:16)*1024*1024);
  const requests=[];
  let interrupt=true;
  async function fetch(part){
    if(interrupt&&requests.length===12){interrupt=false;throw Error('离线');}
    requests.push(part);
    const chunks=[];
    for(let start=0;start<validateMapDescriptor(part);start+=MAP_CHUNK_WINDOW){
      await serveFileWindow(host,room,wire,{send:m=>chunks.push(m.data)},{
        map:wire.descriptor.hash,hash:part.hash,start,transferId:'test',
      });
    }
    return chunks.join('');
  }
  await assert.rejects(readFiles(guest,room,wire.descriptor,{fetch}),/离线/);
  const received=new Set(requests.map(p=>p.hash));
  requests.length=0;
  const before=await readFiles(guest,room,wire.descriptor,{fetch});
  assert.deepEqual(before,map);
  assert.ok(requests.every(p=>!received.has(p.hash)));
  requests.length=0;
  assert.equal((await readFiles(guest,room,wire.descriptor,{fetch})).books,before.books);
  assert.equal(requests.length,0);
  map.globalRegexes[0].replaceString='红色';
  wire=await writeFiles(host,room,map,wire);
  let totals;
  const edited=await readFiles(guest,room,wire.descriptor,{fetch,progress:(...values)=>totals=values});
  assert.equal(edited.globalRegexes[0].replaceString,'红色');
  assert.equal(edited.books,before.books);
  assert.ok(requests.reduce((sum,p)=>sum+p.bytes,0)<65536);
  assert.ok(totals[1]<1024);
  assert.ok(totals[2]>16*1024*1024);
  assert.equal(totals[0],totals[1]);
  map.links.global=[];
  wire=await writeFiles(host,room,map,wire);requests.length=0;
  const rebound=await readFiles(guest,room,wire.descriptor,{fetch});
  assert.equal(rebound.books,before.books);
  assert.equal(rebound.globalRegexes,edited.globalRegexes);
  assert.deepEqual(rebound.links.global,[]);
  assert.ok(requests.every(p=>p.bytes<65536));
});

test('新资源损坏时保留上一版，重新连接后可以继续应用新版',async()=>{
  const room=crypto.randomUUID(),host=storage(),guest=storage();
  let wire=await writeFiles(host,room,{opening:'第一版',rules:[{name:'旧规则'}]});
  const fetch=async ref=>{
    const chunks=[];
    await serveFileWindow(host,room,wire,{send:m=>chunks.push(m.data)},{
      map:wire.descriptor.hash,hash:ref.hash,start:0,transferId:'test',
    });
    return chunks.join('');
  };
  const old=wire.descriptor;
  await readFiles(guest,room,old,{fetch});
  wire=await writeFiles(host,room,{opening:'第二版',rules:[{name:'新规则'}]},wire);
  await assert.rejects(readFiles(guest,room,wire.descriptor,{fetch:async()=>'YmFk'}),/校验失败/);
  assert.equal((await readFiles(guest,room,old)).opening,'第一版');
  assert.equal((await readFiles(guest,room,wire.descriptor,{fetch})).rules[0].name,'新规则');
});

test('同房间完整资源未变时复用目录，原位修改、丢失分块和切房仍重新处理',async()=>{
  const room=crypto.randomUUID(),other=crypto.randomUUID(),values=new Map();
  let listings=0,writes=0;
  const host={
    get:key=>values.get(key),
    put(key,value){writes++;values.set(key,value);},
    roomAssetHashes(id){
      listings++;
      const prefix='room-asset:'+id+':';
      return new Set([...values.keys()].filter(key=>key.startsWith(prefix)).map(key=>key.slice(prefix.length)));
    },
  };
  const content=randomBytes(18*1024*1024).toString('base64');
  const map={card:{data:{name:'角色',description:content}},globalScripts:[{id:'script',content}],links:{global:['书','册']}};
  const first=await writeFiles(host,room,map);
  const initialWrites=writes;
  for(let i=0;i<3;i++){
    const fresh={links:{global:[...map.links.global]},globalScripts:map.globalScripts.map(script=>({...script})),card:{data:{...map.card.data}}};
    assert.equal(await writeFiles(host,room,fresh,first),first);
  }
  assert.equal(writes,initialWrites);
  assert.equal(listings,4);
  map.links.global.reverse();
  const changed=await writeFiles(host,room,map,first);
  assert.notEqual(changed.descriptor.hash,first.descriptor.hash);
  assert.deepEqual(await readFiles(host,room,changed.descriptor),map);

  const missing=[...values.keys()].find(key=>key!=='room-asset:'+room+':'+changed.descriptor.hash);
  values.delete(missing);
  const repaired=await writeFiles(host,room,map,changed);
  assert.equal(repaired.descriptor.hash,changed.descriptor.hash);
  assert.equal(values.has(missing),true);
  const otherWire=await writeFiles(host,other,map,repaired);
  assert.notEqual(otherWire,repaired);
  assert.deepEqual(await readFiles(host,other,otherWire.descriptor),map);
});

test('地图快照与原分块描述符一致，原位修改和缺少内容或目录仍由宿主补齐',async()=>{
  const room=crypto.randomUUID(),other=crypto.randomUUID(),prefix='room-asset:'+room+':';
  function indexedStorage(){
    const records=new Map();
    return {records,get:key=>records.get(key),has:key=>records.has(key),put:(key,bytes)=>records.set(key,bytes),
      roomAssetHashes:id=>new Set([...records.keys()].filter(key=>key.startsWith('room-asset:'+id+':')).map(key=>key.split(':').at(-1)))};
  }
  const baseline=indexedStorage(),host=indexedStorage(),guest=indexedStorage();
  const content='中文与\uD83D\uDE80'.repeat(11000)+'尾部';
  const map={opening:'开场',card:{data:{name:'角色'}},books:[{name:'带顺序的书',entries:[{content},{content:'第二条'}]}],
    links:{global:['带顺序的书']},globalScripts:[{id:'active',content:'脚本正文',enabled:true}],globalRegexes:[{replaceString:'前'}]};
  const write=(value,previous,store=host,id=room)=>writeFiles(store,id,value,previous,{reuseSnapshot:true});
  const first=await write(map),original=await writeFiles(baseline,room,map);
  assert.deepEqual(first.descriptor,original.descriptor);
  assert.deepEqual(host.records,baseline.records);
  const {opening,...rest}=structuredClone(map);
  assert.equal(await write({...rest,opening},first),first);

  map.books[0].entries.reverse();
  map.globalRegexes[0].replaceString='后';
  map.links.global.splice(0,1,'已有对话世界书');
  const edited=await write(map,first);
  assert.notEqual(edited.descriptor.hash,first.descriptor.hash);
  assert.deepEqual(edited.descriptor,(await writeFiles(baseline,room,map,original)).descriptor);
  assert.deepEqual(await readFiles(host,room,edited.descriptor),map);

  const directory=prefix+edited.descriptor.hash;
  const decoder=new TextDecoder();
  const contentBlock=[...host.records.keys()].find(key=>decoder.decode(host.records.get(key)).includes('中文与\uD83D\uDE80'));
  assert.ok(contentBlock);
  let repaired=edited;
  for(const key of [directory,contentBlock]){
    host.records.delete(key);
    repaired=await write(map,repaired);
    assert.deepEqual(repaired.descriptor,edited.descriptor);
    assert.ok(host.records.has(key));
  }
  async function fetch(ref){
    const chunks=[];
    for(let start=0;start<validateMapDescriptor(ref);start+=MAP_CHUNK_WINDOW){
      await serveFileWindow(host,room,repaired,{send:m=>chunks.push(m.data)},{map:repaired.descriptor.hash,hash:ref.hash,start,transferId:'test'});
    }
    return chunks.join('');
  }
  assert.deepEqual(await readFiles(guest,room,edited.descriptor,{fetch}),map);
  const rebased=await write(map,repaired,guest,other);
  assert.notEqual(rebased,repaired);
  assert.deepEqual(await readFiles(guest,other,rebased.descriptor),map);
});
