import {readListedChat} from '../src/tavern-room-map.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {generationReply,splitReply} from '../src/context.mjs';
import {encodeRoomMap,decodeRoomMap} from '../src/room-map.mjs';
import {roomResources} from '../src/room-session.mjs';
const users=[0,1].map(seat=>({seat,id:String(seat),name:'同一个名字',description:''}));
test('明确区分超时、空响应和缺失席位，正文内出现 524 不影响分发',()=>{
 for(const e of [{status:524},'error code: 524','{"error":{"code":524}}','Internal error: Custom OpenAI endpoint failed with status 524'])
  assert.throws(()=>generationReply(e),/超时（524）/);
 assert.throws(()=>generationReply('  '),/没有返回正文/);
 const partial='火车 524 到站了。<user0><status>就绪</status></user0>';
 assert.equal(generationReply(partial),partial);
 assert.throws(()=>splitReply(partial,users),/缺少完整的 user1 状态栏/);
});
test('过滤三种来源的禁用规则，验证房间世界书绑定，保留房主实际选中开场',async()=>{
 const no={scriptName:'禁止下发',disabled:true},off={script_name:'另一个关闭的规则',enabled:false},yes={scriptName:'开启的规则'};
 const map={schema:1,roomId:crypto.randomUUID(),avatar:'',opening:'房主选中第三条',globalRegexes:[off,yes],card:{data:{name:'卡',first_mes:'默认开场',
  extensions:{regex_scripts:[no,yes],tavern_helper:{scripts:[{enabled:true,name:'房主插件',content:'window.parent'},{enabled:true,name:'房间显示',content:'// @miemie-room-display 1\nregisterRoomDisplay(x=>x)'}]}}}},
  books:[{name:'书',data:{entries:{}}}],links:{primary:'书',additional:[],chat:null},
  preset:{name:'预设',data:{settings:{},prompts:[],prompts_unused:[],extensions:{regex_scripts:[off,yes]}}}};
 const wire=await encodeRoomMap(map),received=await decodeRoomMap(wire.descriptor,wire.data);
 assert.doesNotMatch(JSON.stringify(received),/禁止下发|另一个关闭/);
 const b=roomResources(received);assert.equal(b.opening,map.opening);assert.equal(b.rules.length,3);assert.deepEqual(b.hostScripts,['房主插件']);assert.equal(b.displayScripts[0].name,'房间显示');
 assert.throws(()=>roomResources({...received,books:[]}),/缺少绑定的世界书/);
});

test('按内容同步资源：停用保留原条目，再启用相同地图时零下载',async()=>{
 const {indexRoomAssets,assembleRoomAssets,sendAssetWindow}=await import('../src/room-assets.mjs');
 const {roomInventory}=await import('../src/sync-resources.mjs');
 const store=new Map(),requested=[];
 const rule={id:'global-rule',scriptName:'颜色',findRegex:'red',replaceString:'blue'};
 const book={name:'共同的书',data:{entries:{'1':{content:'一个条目'}}}};
 const map={schema:1,roomId:crypto.randomUUID(),avatar:'',card:{data:{name:'卡'}},books:[book],
  links:{primary:book.name,additional:[],chat:null,global:[book.name]},globalRegexes:[rule]};
 let inventory=[];
 async function apply(map){
  const wire=await encodeRoomMap(map);
  await indexRoomAssets(wire);requested.length=0;
  const progress=[];
  const restored=await assembleRoomAssets({get:key=>store.get(key),put:(key,value)=>store.set(key,value)},
    {descriptor:wire.descriptor,roomId:map.roomId},async part=>{
     requested.push(part.hash);
     const chunks=[];
     sendAssetWindow(wire,{send:m=>chunks.push(m.data)},{map:wire.descriptor.hash,hash:part.hash,start:0,transferId:'fixture'});
     return chunks.join('');
    },()=>true,(bytes,total)=>progress.push([bytes,total]));
  assert.equal(progress[0][0],0);
  assert.ok(progress.at(-1)[0]>0);
  assert.equal(progress.at(-1)[0],progress.at(-1)[1]);
  assert.deepEqual(restored,map);
  inventory=roomInventory(restored,inventory);
  return inventory.find(group=>group.title==='全局正则').items;
 }
 assert.equal((await apply(map))[0].active,true);
 assert.ok(requested.length>1);
 assert.equal((await apply({...map,globalRegexes:[]}))[0].active,false);
 assert.equal(requested.length,1);
 assert.equal((await apply(map))[0].active,true);
 assert.equal(requested.length,0);
});

test('保存第二间房后仍可恢复第一间，删除一间不影响另一间',async()=>{
 const {roomLibrary}=await import('../src/room-library.mjs');
 const values=new Map();
 const store={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
 const records=new Map();
 let current;
 const backend={
  readHost:async id=>records.get(id),
  readHostIndex:async()=>({current,rooms:[...records.values()].map(saved=>({...saved.state,role:'host'}))}),
  async writeHost(id,expected,saved){
   assert.equal(records.get(id)?.state.revision??null,expected);
   if(saved){records.set(id,saved);current=id;}
   else records.delete(id);
   return this.readHostIndex();
  }
 };
 const lib=roomLibrary(store,backend);
 const A={state:{id:'A',title:'同名',phase:'actions'}},B={state:{id:'B',title:'同名',phase:'lobby'}};
 A.state.revision=0;B.state.revision=0;
 await lib.saveHost(A,null);await lib.saveHost(B,null);
 const restored=roomLibrary(store,backend);
 await restored.load();
 assert.deepEqual(await restored.host(),B);
 assert.deepEqual(await restored.host('A'),A);assert.equal(restored.list().length,2);
 await restored.remove('B',B);assert.deepEqual(await restored.host('A'),A);assert.equal(await restored.host('B'),null);
});

test('旧酒馆与 TT 只读取目录内的聊天，保留读取失败的同名文件',async()=>{
  const ref={avatar_url:'fixture.png',file_name:'房间一'};
  const read=files=>async(path)=>{
    if(path==='/api/characters/chats')return files;
    throw Error('read failed');
  };
  assert.deepEqual(await readListedChat(read([]),ref),[]);
  assert.deepEqual(await readListedChat(read({}),ref),[]);
  await assert.rejects(readListedChat(read([{file_name:'房间一.jsonl'}]),ref),/read failed/);
  await assert.rejects(readListedChat(async path=>path.endsWith('get')?{}:[{file_id:'房间一'}],ref),/归属/);
});
