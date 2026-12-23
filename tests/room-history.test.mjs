import test from 'node:test';
import assert from 'node:assert/strict';
import {createTavernMapAdapter} from '../src/tavern-room-map.mjs';

function tavern(rows=[]){
 const avatar='fixture.png', files=new Map(), storage=new Map(), maps=new Map();
 let active='origin', saves=0;
 const c={
  characters:[{avatar,name:'角色'}], characterId:0,name1:'玩家',name2:'角色',
  chat:structuredClone(rows),chatMetadata:{}, getCurrentChatId:()=>active,getRequestHeaders:()=>({}),
  getCharacters:async()=>{},selectCharacterById:async i=>{c.characterId=i;},
  openCharacterChat:async name=>{
   active=name;
   const [header,...rows]=structuredClone(files.get(name));
   c.chatMetadata=header.chat_metadata;c.chat=rows;
   if(!c.chat.length)c.chat.push({name:'角色',mes:'本机承载角色默认开场'});
  },
  updateMessageBlock:(index,row)=>assert.equal(c.chat[index],row), saveChat:async()=>{saves++;},
 };
 const host={FormData,Blob,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
  fetch:async(path,options)=>{
   if(path==='/api/characters/import'){
    const avatar=options.body.get('preserved_name');
    const raw=JSON.parse(await options.body.get('avatar').text());
    const character={...raw,avatar,name:raw.data.name};
    c.characters.push(character);
    return Response.json({file_name:avatar,character});
   }
   const body=JSON.parse(options.body);
   if(path==='/api/characters/chats')return Response.json([...files.keys()].map(file_id=>({file_id})));
   if(path==='/api/chats/save')files.set(body.file_name,body.chat);
   else if(path==='/api/chats/get')return Response.json(files.get(body.file_name));
   else throw Error(path);
   return Response.json({});
  },
 };
 const adapter=createTavernMapAdapter(host,()=>c,{});
 Object.assign(adapter.mapStore,{get:k=>maps.get(k),put:(k,v)=>maps.set(k,v)});
 return {c,host,adapter,start:()=>adapter.createHostChat('room',{avatar,chatId:'origin'},()=>true),saves:()=>saves};
}
const greeting={name:'角色',mes:'当前开场',swipe_id:1,swipes:['其他开场','当前开场'],extra:{reasoning:'内部推理'}};
const player={is_user:true,name:'玩家',mes:'普通行动',extra:{reasoning:'秘密'}};
const reply={name:'角色',mes:'公开正文',swipes:['另外一版','公开正文'],swipe_info:[{extra:{reasoning:'内部'}}]};
const history=[{name:'玩家',is_user:true,mes:'普通行动'},{name:'角色',is_user:false,mes:'公开正文'}];
const makeMap=(extra={})=>({schema:1,roomId:'room',opening:'当前开场',card:{data:{name:'角色'}},
 links:{primary:null,additional:[]},books:[],...extra});

test('新房仅共享已选公开楼层正文，房主复制完整原生聊天',async()=>{
 const hidden=[
  {name:'玩家',is_user:true,is_system:true,mes:'原生已隐藏'},
  {mes:'旧房主状态',extra:{miemie_lobby_result:'r'}},
  {is_user:true,mes:'旧房私有行动',extra:{miemie_lobby_action:'r'}},
  {mes:'临时内容',extra:{miemie_lobby_native_attempt:{kind:'reply'}}},
 ];
 const source=[greeting,...hidden,player,reply];
 const t=tavern(source);
 await t.start();
 assert.deepEqual(t.c.chat,source);
 assert.deepEqual(t.c.chatMetadata.miemie_shared_history,history);
 const mid=tavern([player,reply]); await mid.start();
 assert.deepEqual(mid.c.chatMetadata.miemie_shared_history,history);
});
test('首楼玩家、无公开楼层与旧房既有／未共享范围均按各自历史安装',async()=>{
 for(const [map,expected] of [
  [makeMap({hasOpening:false,opening:'',sharedHistory:history}),['普通行动','公开正文']],
  [makeMap({hasOpening:false,opening:'',sharedHistory:[]}),[]],
  [makeMap(),['当前开场']],
  [makeMap({sharedHistory:[history[0]]}),['当前开场','普通行动']],
 ]){
  const t=tavern();
  await t.adapter.installRoomMap(map,'hash',()=>true);
  assert.deepEqual(t.c.chat.filter(row=>!row.is_system).map(row=>row.mes),expected);
  assert.equal(t.c.chat.some(row=>row.mes==='本机承载角色默认开场'),false);
 }
});
test('换开场仅更新本房已标记的开场，已同步后续楼层完整保留',async()=>{
 const t=tavern();
 const binding=await t.adapter.installRoomMap(makeMap({sharedHistory:history}),'hash',()=>true);
 t.c.chat.push({name:'玩家',is_user:true,mes:'入房以后的行动'});
 await t.adapter.installRoomMap(makeMap({opening:'开场二',sharedHistory:[]}), 'next',()=>true,binding);
 assert.deepEqual(t.c.chat.map(row=>row.mes),['开场二','普通行动','公开正文','入房以后的行动']);
 assert.equal(t.saves(),1);
 t.c.chat.shift();
 await t.adapter.syncGuestOpening({...binding,opening:'开场三'});
 assert.equal(t.c.chat[0].mes,'普通行动');
 assert.equal(t.saves(),1);
});

for(const mode of ['loaded','cleared','left','superseded']){
 test('guest opening captures only the target chat before a rapid switch: '+mode,async()=>{
  const t=tavern(), c=t.c;
  const binding=await t.adapter.installRoomMap(makeMap({sharedHistory:history}),'hash',()=>true);
  const writes=[];
  const native={isChatSaving:mode!=='loaded',chat:c.chat,chat_metadata:c.chatMetadata,
   async saveChat(){writes.push(c.chat.map(row=>row.mes));}};
  t.host.location=new URL('http://localhost:8001/index.html?view=private');
  t.host.Function=()=>async url=>{assert.equal(url,'http://localhost:8001/script.js');return native;};
  const pending=t.adapter.syncGuestOpening({...binding,opening:'房主换开场'});
  await new Promise(resolve=>setImmediate(resolve));
  if(mode==='cleared')c.chat.length=0;
  if(mode==='left')c.chatMetadata={integrity:'private'};
  if(mode==='superseded')c.chat[0].mes='房主再次换开场';
  native.isChatSaving=false;
  await pending;
  assert.equal(t.saves(),0);
  assert.deepEqual(writes,mode==='loaded'?[['房主换开场','普通行动','公开正文']]:[]);
 });
}
