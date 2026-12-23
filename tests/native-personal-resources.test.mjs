import test from 'node:test';
import assert from 'node:assert/strict';
import {createTavernMapAdapter} from '../src/tavern-room-map.mjs';
import {personalImportPlan} from '../src/personal-import.mjs';
import {encodeRoomMap,decodeRoomMap} from '../src/room-map.mjs';
import {roomInventory,bundleForResource} from '../src/sync-resources.mjs';

const roomId=crypto.randomUUID();
const arrayBook={entries:[{uid:3,keys:['A'],content:'保留原值',extension:{value:77}}],extra:'untouched'};
const source={roomId,schema:1,card:{data:{name:'测试',extensions:{}}},avatar:'',
  books:[{name:'世界书',data:arrayBook}],links:{primary:'世界书',additional:[],chat:null}};
test('原生支持的数组式世界书通过分发、接收和组合导入，保留未识别字段',async()=>{
  const {data,descriptor}=await encodeRoomMap(source);
  const map=await decodeRoomMap(descriptor,data);
  const [group]=roomInventory(map);
  assert.deepEqual(personalImportPlan(roomId,bundleForResource(group,group.items[0]),map).books,source.books);
  assert.throws(()=>personalImportPlan(roomId,bundleForResource(group,group.items[0]),{...map,books:[]}),/缺少角色绑定/);
  assert.throws(()=>personalImportPlan('another',bundleForResource(group,group.items[0]),map),/同一版本/);
});
test('旧预设导入使用已展示的完整快照，不套用其他版本或借用当前全局脚本',()=>{
 const data={settings:{temperature:1},prompts:[],prompts_unused:[],extensions:{
   regex_scripts:[{id:'1',find_regex:'ab',source:{ai_output:true},replace_string:'cd',extra:42}],
   tavern_helper:{scripts:[{id:'original',content:'//original'}]},
 }};
 const previous=roomInventory({...source,preset:{name:'旧',data}});
 const group=roomInventory({...source,preset:{name:'新',data:{...data,settings:{temperature:2}}}},previous).find(g=>g.title==='预设');
 const item=group.items.find(i=>i.kind==='预设'&&i.retained);
 const snapshot=personalImportPlan(roomId,bundleForResource(group,item)).preset;
 assert.equal(snapshot.name,'旧');
 assert.equal(snapshot.data.settings.temperature,1);
 assert.equal(snapshot.data.extensions.regex_scripts[0].extra,42);
 assert.deepEqual(snapshot.data.extensions.regex_scripts[0].placement,[2]);
 assert.equal(snapshot.data.extensions.tavern_helper.scripts[0].id,'original');
 assert.equal(data.extensions.regex_scripts[0].find_regex,'ab');
});
function fixture(){
 const disk=new Map(),calls=[],names=[];
 const context={getWorldInfoNames:()=>[...names],getRequestHeaders:()=>({}),
   updateWorldInfoList(){calls.push('refresh');names.splice(0,names.length,...disk.keys());}};
 const host={FormData,async fetch(path,{body}){
  const {name,data}=JSON.parse(body);
  if(path==='/api/worldinfo/list'){calls.push('list');return Response.json([...disk.keys()].map(file_id=>({file_id})));}
  if(path==='/api/worldinfo/edit'){calls.push('edit:'+name);assert(!disk.has(name));disk.set(name,data);return Response.json({ok:true});}
  if(path==='/api/worldinfo/get'){calls.push('get:'+name);return Response.json(disk.get(name)??{entries:{}});}
  throw Error('Unexpected '+path);
 }};
 const adapter=createTavernMapAdapter(host,()=>context,{});
 return {disk,calls,names,adapter};
}
test('同一批多本新世界书只更新一次原生目录，新书一次写入且一次回读，无空模板写入或二次设置包',async()=>{
 const {disk,calls,adapter}=fixture();
 const input={roomId,books:[...source.books,{name:'空书',data:{entries:{}}}]};
 await Promise.all([adapter.importPersonalMap(input),adapter.importPersonalMap(input)]);
 assert.deepEqual(calls,['list','edit:世界书','edit:空书','refresh','get:世界书','get:空书']);
 assert.deepEqual(disk.get('世界书'),arrayBook);
 calls.length=0;
 await adapter.importPersonalMap(input);
 assert.deepEqual(calls,['get:世界书','get:空书']);
});
test('原生列表还没同步、同名个人书和带摘要的副本都已编辑时，新建独立副本且复点不重复',async()=>{
 const {disk,calls,adapter}=fixture();
 const input={roomId,books:source.books};
 disk.set('世界书',{entries:{},keep:true});
 await adapter.importPersonalMap(input);
 const first=[...disk.keys()][1];
 assert.ok(first&&first!=='世界书');
 disk.set(first,{entries:{},edited:true});
 calls.length=0;
 await adapter.importPersonalMap(input);
 await adapter.importPersonalMap(input);
 assert.equal(disk.size,3);
 assert.equal(disk.get('世界书').keep,true);
 assert.equal(disk.get(first).edited,true);
 assert.deepEqual([...disk.values()][2],arrayBook);
 assert.equal(calls.filter(x=>x.startsWith('edit:')).length,1);
});
test('世界书单独导入也必须验证实际保存，不能把宿主未落盘当作成功',async()=>{
 const {adapter,disk}=fixture();
 disk.set=()=>{};
 await assert.rejects(adapter.importPersonalMap({roomId,books:source.books}),/尚未确认世界书/);
});

test('详情打开后即使房主更新地图也只导入已展示的角色、头像、脚本和世界书',()=>{
 const card={...source.card,spec:'chara_card_v3',extra:15};
 const [group]=structuredClone(roomInventory({...source,avatar:'first',card}));
 const detail=bundleForResource(group,group.items[1]);
 const changed=structuredClone(source);
 changed.card.data.extensions.tavern_helper={scripts:[{id:'new'}]};
 changed.books[0].data.entries[0].content='不同';
 changed.avatar='new';
 const plan=personalImportPlan(roomId,detail);
 assert.equal(plan.avatar,'first');
 assert.equal(plan.card.extra,15);
 assert.equal(plan.card.data.extensions.tavern_helper,undefined);
 assert.equal(plan.books[0].data.entries[0].content,'保留原值');
 assert.throws(()=>personalImportPlan('other',detail),/同一版本/);
 delete group.cardSource;
 const old=bundleForResource(group,group.items[0]);
 assert.throws(()=>personalImportPlan(roomId,old,changed),/更新/);
 assert.throws(()=>personalImportPlan(roomId,old,{...source,books:changed.books}),/更新/);
 assert.deepEqual(personalImportPlan(roomId,old,{...source,opening:'无关变化'}).books,source.books);
});
