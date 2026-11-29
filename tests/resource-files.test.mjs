import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFiles,writeFiles,serveFileWindow} from '../src/resource-files.mjs';
import {MAP_CHUNK_WINDOW,validateMapDescriptor} from '../src/room-map.mjs';

function storage(){
  const values=new Map();
  return {has:key=>values.has(key),get:key=>values.get(key),put:(key,value)=>values.set(key,value)};
}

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
