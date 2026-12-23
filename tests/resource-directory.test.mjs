import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Controller} from '../src/controller.mjs';
import {createTavernMapAdapter} from '../src/tavern-room-map.mjs';
import {readFiles,serveFileWindow,writeFiles} from '../src/resource-files.mjs';
import {sharedRoomMap} from '../src/room-map.mjs';

function storage(records=new Map()){
  return {records,get:key=>records.get(key),has:key=>records.has(key),put:(key,value)=>records.set(key,value),
    roomAssetHashes:room=>new Set([...records.keys()].filter(k=>k.startsWith('room-asset:'+room+':')).map(k=>k.split(':').at(-1)))};
}
function fixture(roomId=crypto.randomUUID(),count=244){
  return {schema:1,roomId,avatar:'头像',card:{data:{name:'独立角色'}},links:{primary:null,chat:null,additional:[]},
    books:[{name:'一',data:{entries:{1:{content:'正文'},3:{content:'另一个'}}}}],
    preset:{name:'任意作者',data:{settings:{temperature:0.57},prompts_unused:[],
      prompts:Array.from({length:count},(_,i)=>({name:'同名',enabled:true,content:i+'正文'+(i%2?'长'.repeat(520):''),position:{depth:i%4}})),
      extensions:{regex_scripts:Array.from({length:32},(_,i)=>({name:'重名',disabled:false,match:'规则'+i,placement:[1,2],replace:'模板'.repeat(345)+i})),
        tavern_helper:{scripts:[{name:'组',scripts:[{name:'脚本',content:'/*图*/',data:{token:'private-value'}}]}]}}}}};
}

// Use the actual controller's request, chunk, transfer ID and cancellation
// paths. Each caller has independent cache state; no snapshot is shared.
function client(store=storage()){
  const c=new Controller({}, {mapStore:store});
  const requests=[],replies=[];
  c.closed=false;
  return {store,c,requests,replies,
    async get(host,room,wire,{request=x=>x,reply=x=>x,current=()=>true}={}){
      requests.length=replies.length=0;
      const sync=c.mapSync={descriptor:wire.descriptor,roomId:room};
      const conn={send(m){
        replies.push(m);
        const frame=reply(structuredClone(m));
        if(frame)c.guestReceive(frame);
      }};
      c.connection={open:true,send(msg){
        requests.push(msg);
        serveFileWindow(host,room,wire,conn,request({...msg})).catch(error=>sync.rejectAsset?.({...msg,message:error.message}));
      }};
      return readFiles(store,room,wire.descriptor,{current,fetch:(ref,progress,base)=>c.fetchRoomAsset(sync,ref,progress,base)});
    }};
}

test('单项编辑、同名无 ID 条目、数组移位、脚本组和世界书共用同一种目录差量',async()=>{
  const host=storage(),g=client(),map=fixture(),id=map.roomId;
  const save=wire=>writeFiles(host,id,sharedRoomMap(map),wire,{reuseSnapshot:true});
  let wire=await save();
  const original=await g.get(host,id,wire);
  assert.deepEqual(original,sharedRoomMap(map));
  assert.ok(g.requests.every(r=>!r.directoryBase));
  assert.ok(g.replies.every(r=>r.type==='asset-chunk'));
  const {prompts,extensions}=map.preset.data;
  async function change(edit,expectedContent=true){
    const previous=wire;
    edit();
    wire=await save(wire);
    const actual=await g.get(host,id,wire);
    assert.deepEqual(actual,sharedRoomMap(map));
    assert.equal(g.requests[0].directoryBase,previous.descriptor.hash);
    assert.equal(g.requests.filter(r=>r.directoryBase).length,1);
    assert.equal(g.replies[0].type,'asset-directory');
    assert.equal(g.replies.filter(m=>m.type==='asset-directory').length,1);
    assert.ok(JSON.stringify(g.replies[0]).length<1100);
    assert.ok(!JSON.stringify(g.replies[0]).includes('private-value'));
    assert.equal(g.replies.length>1,expectedContent);
    // A new page can load from durable blocks without a connection.
    assert.deepEqual(await readFiles(storage(g.store.records),id,wire.descriptor),actual);
  }
  await change(()=>prompts[0].content='更改一个条目');
  await change(()=>prompts[5].enabled=false);
  assert.equal(original.preset.data.prompts[5].enabled,true);
  await change(()=>extensions.regex_scripts[0].disabled=true,false);
  await change(()=>extensions.regex_scripts[15].disabled=true,false);
  await change(()=>extensions.regex_scripts.forEach(r=>r.disabled=true),false);
  extensions.regex_scripts.forEach(r=>r.disabled=false);
  wire=await save(wire);
  assert.deepEqual(await g.get(host,id,wire),sharedRoomMap(map));
  assert.equal(g.requests.length,0);
  await change(()=>prompts.splice(12,0,{name:'同名',content:'插入',enabled:false,position:{depth:8}}));
  await change(()=>prompts.push(prompts.shift()),false);
  assert.match(g.replies[0].data,/"move"/);
  await change(()=>prompts.splice(25,0,prompts.pop()),false);
  assert.match(g.replies[0].data,/"move"/);
  await change(()=>extensions.tavern_helper.scripts[0].scripts[0].name='新名称');
  await change(()=>map.books[0].data.entries[3].content='更新');
  await change(()=>delete map.books[0].data.entries[1],false);
  await change(()=>map.card.data.description='人物'.repeat(320));
  assert.equal(await save(wire),wire);
});

test('重启后新成员正常加入，不同进度的老成员独立补齐，拒发旧目录和跨房内容',async()=>{
  const host=storage(),map=fixture(),id=map.roomId,one=client(),two=client();
  const initial=await writeFiles(host,id,sharedRoomMap(map));
  await one.get(host,id,initial);
  await two.get(host,id,initial);
  const store=storage(host.records),restored=structuredClone(initial);
  const controller=new Controller({},{mapStore:store});
  assert.deepEqual(await controller.readSavedMap(id,restored),sharedRoomMap(map));
  const fresh=client();
  assert.deepEqual(await fresh.get(store,id,restored),sharedRoomMap(map));
  const oldRoot=restored.descriptor.hash;
  map.preset.data.prompts[0].enabled=false;
  const second=await writeFiles(store,id,sharedRoomMap(map),restored,{reuseSnapshot:true});
  assert.deepEqual(await one.get(store,id,second),sharedRoomMap(map));
  assert.equal(one.replies[0].type,'asset-directory');
  map.preset.data.prompts[1].enabled=false;
  const third=await writeFiles(store,id,sharedRoomMap(map),second,{reuseSnapshot:true});
  for(const value of await Promise.all([one.get(store,id,third),two.get(store,id,third)]))assert.deepEqual(value,sharedRoomMap(map));
  assert.equal(one.replies[0].type,'asset-directory');
  assert.equal(two.requests[0].directoryBase,oldRoot);
  assert.equal(two.replies[0].type,'asset-chunk');
  assert.equal(two.requests.filter(r=>r.hash===third.descriptor.hash).length,1);
  const forbidden={send(){assert.fail('unavailable in current map');}};
  const msg={map:third.descriptor.hash,transferId:'valid',start:0,hash:oldRoot};
  await serveFileWindow(store,id,third,forbidden,msg);
  await serveFileWindow(store,'other',third,forbidden,{...msg,hash:msg.map});
  await serveFileWindow(store,id,third,forbidden,{...msg,hash:msg.map,map:oldRoot});
});

test('损坏、过期或危险的差量只补普通目录页，损坏的完整页仍拒绝，旧存档可读',async()=>{
  const host=storage(),map=fixture(),id=map.roomId;
  const a=await writeFiles(host,id,map),guest=client();
  const old=await guest.get(host,id,a);
  map.preset.data.prompts[0].enabled=false;
  const b=await writeFiles(host,id,map,a);
  for(const corrupt of [
    msg=>({...msg,base:'0'.repeat(64)}),
    msg=>({...msg,hash:'0'.repeat(64)}),
    msg=>({...msg,data:'['}),
    msg=>({...msg,data:'[[0,[]]]'}),
    msg=>({...msg,data:'[[["__proto__"],"object",[]]]'}),
    msg=>({...msg,data:'[[["preset","data","prompts"],0,1,4294967295]]'}),
    msg=>({...msg,data:'[[["preset","data","prompts"],"move",0,4294967295]]'}),
  ]){
    const g=client(storage(new Map(guest.store.records)));
    await readFiles(g.store,id,a.descriptor);
    const result=await g.get(host,id,b,{reply:m=>m.type==='asset-directory'?corrupt(m):m});
    assert.deepEqual(result,map);
    assert.deepEqual(g.requests.filter(m=>m.hash===b.descriptor.hash).map(m=>m.directoryBase),[a.descriptor.hash,undefined]);
    assert.deepEqual(await readFiles(storage(g.store.records),id,a.descriptor),old);
  }
  const snapshot=new Map(guest.store.records);
  await assert.rejects(guest.get(host,id,b,{reply:m=>({...m,data:'YmFk'})}),/校验失败/);
  assert.deepEqual(guest.store.records,snapshot);
  assert.deepEqual(await readFiles(guest.store,id,a.descriptor),old);
  assert.deepEqual(await guest.get(host,id,b),map);
});

test('切房丢弃迟到差量，不写入半份清单，缺失正文按块修补',async()=>{
  const host=storage(),g=client(),map=fixture(),id=map.roomId;
  const a=await writeFiles(host,id,map);
  await g.get(host,id,a);
  const oldStore=new Map(g.store.records);
  map.books[0].data.entries[1].content='不漏掉这一次';
  const b=await writeFiles(host,id,map,a);
  let current=true,delayed;
  await assert.rejects(g.get(host,id,b,{current:()=>current,reply(m){
    delayed=m;current=false;return m;
  }}),/已切换/);
  assert.equal(delayed.type,'asset-directory');
  assert.deepEqual(g.store.records,oldStore);
  const lost=[...oldStore.keys()].find(k=>new TextDecoder().decode(oldStore.get(k)).includes('模板'));
  assert.ok(lost);
  g.store.records.delete(lost);
  const next=await g.get(host,id,b,{reply(m){g.c.guestReceive(delayed);return m;}});
  assert.deepEqual(next,map);
  assert.equal(g.requests.filter(r=>lost.endsWith(r.hash)).length,1);
  assert.deepEqual(await readFiles(storage(g.store.records),id,b.descriptor),map);
  const other=crypto.randomUUID();
  map.roomId=other;
  const otherWire=await writeFiles(host,other,map,b);
  assert.deepEqual(await g.get(host,other,otherWire),map);
  assert.equal(g.requests.some(m=>m.directoryBase),false);
});

test('超过 2 MiB 的目录改一条只重建一个叶页，普通分页结果一致，重开可离线读取',async t=>{
  const host=storage(),guest=client(),id=crypto.randomUUID();
  const data={entries:Array.from({length:18000},(_,i)=>({text:'内容'+(i%3),enabled:true}))};
  const a=await writeFiles(host,id,data);
  assert.ok([...host.records.values()].reduce((n,x)=>n+x.length,0)-a.descriptor.bytes>2*1024*1024);
  await guest.get(host,id,a);
  data.entries[12345].enabled=false;
  const b=await writeFiles(host,id,data,a);
  const digest=crypto.subtle.digest;
  let large=0;
  const spy=t.mock.method(crypto.subtle,'digest',function(algorithm,bytes){
    if(bytes.length>32768)large++;
    return digest.call(this,algorithm,bytes);
  });
  const result=await guest.get(host,id,b);
  spy.mock.restore();
  assert.deepEqual(result,data);
  assert.equal(guest.replies[0].type,'asset-directory');
  assert.equal(large,1);
  assert.deepEqual(await readFiles(storage(guest.store.records),id,b.descriptor),data);
  assert.deepEqual((await writeFiles(storage(),id,data)).descriptor,b.descriptor);
});

test('同构列表拖动无需重传相邻规则，混合修改不误判为纯移动',async()=>{
  const host=storage(),g=client(),id=crypto.randomUUID();
  const data={rules:Array.from({length:200},(_,i)=>({name:'同名',content:String(i),scope:[1,2]}))};
  let wire=await writeFiles(host,id,data);
  await g.get(host,id,wire);
  data.rules.splice(170,0,...data.rules.splice(30,1));
  wire=await writeFiles(host,id,data,wire);
  assert.deepEqual(await g.get(host,id,wire),data);
  assert.equal(g.replies.length,1);
  assert.deepEqual(JSON.parse(g.replies[0].data),[[['rules'],'move',30,170]]);
  data.rules.splice(165,0,...data.rules.splice(170,1));
  data.rules[169].scope=[2];
  wire=await writeFiles(host,id,data,wire);
  assert.deepEqual(await g.get(host,id,wire),data);
  assert.equal(g.replies[0].type,'asset-directory');
  assert.doesNotMatch(g.replies[0].data,/"move"/);
});

test('无差量声明和整批替换直接使用普通分页，传输中切换只取消旧请求',async()=>{
  const host=storage(),a=client(),b=client(),map=fixture(),id=map.roomId;
  let wire=await writeFiles(host,id,map);
  await Promise.all([a.get(host,id,wire),b.get(host,id,wire)]);
  map.preset.data.prompts[10].enabled=false;
  wire=await writeFiles(host,id,map,wire);
  const missingBase={request:m=>{delete m.directoryBase;return m;}};
  assert.deepEqual(await a.get(host,id,wire,missingBase),map);
  assert.ok(a.replies.every(m=>m.type==='asset-chunk'));
  await assert.rejects(b.get(host,id,wire,{reply:m=>{
    assert.equal(m.type,'asset-directory');
    b.c.resetMapSync();
    return m;
  }}),/已切换/);
  assert.equal(b.c.mapSync,null);
  assert.deepEqual(await b.get(host,id,wire),map);
  assert.equal(b.replies[0].type,'asset-directory');
  for(const p of map.preset.data.prompts)p.name='一次保存的大批变更';
  wire=await writeFiles(host,id,map,wire);
  assert.deepEqual(await a.get(host,id,wire),map);
  assert.equal(a.requests.filter(m=>m.hash===wire.descriptor.hash).length,1);
  assert.ok(a.replies.every(m=>m.type==='asset-chunk'));
});

test('切换正则期间短暂清空聊天不发布假开场，删除、载入空档和换房按真实结果处理',async()=>{
  const ref={avatar:'a.png',chatId:'here'},events=new EventEmitter();
  const c={characterId:0,characters:[{avatar:ref.avatar}],getCurrentChatId:()=>ref.chatId,
    eventSource:events,eventTypes:{MESSAGE_DELETED:'del',CHAT_CHANGED:'chat',SETTINGS_UPDATED:'settings'},
    chat:[{mes:'原有开场'}],getRequestHeaders:()=>({})};
  const saved={card:{data:{name:'原角色'}},avatar:'图',opening:'原有开场'};
  const host={location:new URL('https://example.test/'),FormData,
    fetch:async url=>url.startsWith('/thumbnail')?new Response('图'):Response.json(saved.card),
    createImageBitmap:async()=>({width:1,height:1,close(){}}),
    document:{createElement:()=>({getContext:()=>({drawImage(){}}),toBlob:cb=>cb(new Blob(['图']))})}};
  const adapter=createTavernMapAdapter(host,()=>c,{getCharWorldbookNames:()=>({additional:[]}),getChatWorldbookName:()=>null});
  const sub=adapter.onRoomCardChange(()=>{},()=>{});
  adapter.resetRoomCard('r',ref,saved);
  const capture=()=>adapter.captureRoomMap('r',ref);
  const original=await capture();
  c.chat.length=0;events.emit('settings');
  assert.deepEqual(await capture(),original);
  c.chat.push({mes:'新开场'});events.emit('chat');
  assert.equal((await capture()).opening,'新开场');
  c.chat.length=0;events.emit('del',0);
  assert.equal((await capture()).hasOpening,false);
  c.chat.push({mes:'下一条'});
  assert.equal((await capture()).opening,'下一条');
  c.chat.length=0;events.emit('chat');
  assert.equal((await capture()).hasOpening,false);
  adapter.resetRoomCard('s',ref,{...saved,opening:'另一个房间'});
  assert.equal((await adapter.captureRoomMap('s',ref)).opening,'另一个房间');
  sub.disconnect();
  assert.equal(events.eventNames().length,0);
});
