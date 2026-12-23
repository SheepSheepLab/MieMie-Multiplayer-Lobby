import test from 'node:test';
import assert from 'node:assert/strict';
import {guestCards} from '../src/guest-card.mjs';
import {readListedChat} from '../src/tavern-room-map.mjs';

function fixture(tt=false){
 const personal={avatar:'personal.png',name:'同名卡',data:{description:'个人内容'}};
 const cards=new Map([[personal.avatar,structuredClone(personal)]]),records=new Map();
 const context={characterId:0,characters:[personal],getCharacters:async()=>{context.characters=structuredClone([...cards.values()]);}};
 const map={roomId:crypto.randomUUID(),card:{data:{name:personal.name,description:'房间内容',
  extensions:{world:'房间世界书',tavern_helper:{scripts:[{content:'不可执行'}]},regex_scripts:['不可注册']}}},avatar:'eA=='};
 const calls=[],chats=[];
 const store={get:k=>records.get(k),put:(k,v)=>records.set(k,structuredClone(v))};
 let lost=false;
 async function request(path,body){
  calls.push(path);
  switch(path){
   case '/api/characters/import':{
    const file=JSON.parse(await body.get('avatar').text());
    if(tt)assert.equal(body.has('preserved_name'),false,'TT would replace a nonexistent character before falling back');
    const avatar=tt?file.data.name+'.png':body.get('preserved_name');
    assert.ok(!cards.has(avatar),'no overwrite');
    cards.set(avatar,{...file,avatar,name:file.data.name});
    if(lost){lost=false;throw Error('响应丢失');}
    return Response.json({file_name:avatar.slice(0,-4)});
   }
   case '/api/characters/merge-attributes':{
    const card=cards.get(body.avatar);
    assert.ok(tt&&card.data.extensions.miemie_guest_room.owner);
    assert.equal(card.name+'.png',body.avatar);
    assert.equal(body.name,map.card.data.name);assert.deepEqual(body.data,{name:body.name});
    card.name=card.data.name=body.name;
    return Response.json({ok:true});
   }
   case '/api/characters/get':
    if(!cards.has(body.avatar_url))throw Object.assign(Error('not found'),{status:404});
    return Response.json(cards.get(body.avatar_url));
   case '/api/characters/edit-avatar':
    assert.notEqual(body.get('avatar_url'),personal.avatar);
    return Response.json({});
   case '/api/characters/chats':return Response.json(chats);
   case '/api/characters/delete':
    assert.equal(body.delete_chats,false);
    assert.notEqual(body.avatar_url,personal.avatar);
    cards.delete(body.avatar_url);return Response.json({});
   default:throw Error(path);
  }
 }
 return {map,cards,context,personal,calls,records,chats,drop:()=>lost=true,adapter:guestCards({FormData,Blob,...(tt?{__TAURITAVERN_HOST__:{}}:{})},()=>context,request,store)};
}

test('TT 按新建语义导入，不触发替换错误。丢回执、同名卡和重复进房保持独立归属',async()=>{
 for(const lost of [true,false]){
  const f=fixture(true);
  if(lost){f.drop();await assert.rejects(f.adapter.ensure(f.map,()=>true),/响应丢失/);}
  const ref=await f.adapter.ensure(f.map,()=>true);
  assert.equal(ref.avatar,'MieMie-Room-'+ref.owner+'.png');
  assert.equal(f.cards.get(ref.avatar).data.name,f.personal.name);
  assert.equal(f.cards.get(ref.avatar).data.extensions.miemie_guest_room.owner,ref.owner);
  assert.deepEqual(f.cards.get(f.personal.avatar),f.personal);
  const before=f.calls.length;
  assert.deepEqual(await f.adapter.ensure(f.map,()=>true),ref);
  assert.equal(f.calls.length,before);
  assert.equal(f.calls.filter(p=>p.endsWith('/import')).length,1);
  assert.equal(f.calls.filter(p=>p.endsWith('/merge-attributes')).length,1);
 }
});

test('同名个人卡和同名不同房间相互独立。快速连点只导入一次，正式资源不进入个人卡',async()=>{
 const f=fixture();
 const [a,b]=await Promise.all([1,2].map(()=>f.adapter.ensure(f.map,()=>true)));
 assert.deepEqual(a,b);assert.equal(f.cards.size,2);
 const saved=f.cards.get(a.avatar);
 assert.deepEqual(saved.data.extensions,{miemie_guest_room:{id:f.map.roomId,owner:a.owner}});
 assert.equal(saved.data.description,'');assert.equal(saved.data.first_mes,'');
 assert.equal(saved.data.name,'同名卡');assert.notEqual(a.avatar,f.personal.avatar);
 const before=f.calls.length;
 assert.deepEqual(await f.adapter.ensure(f.map,()=>true),a);
 assert.equal(f.calls.length,before,'无需重复读写、换头像或刷新角色库');
 const second={...f.map,roomId:crypto.randomUUID()};
 const c=await f.adapter.ensure(second,()=>true);assert.notEqual(c.avatar,a.avatar);
 await f.adapter.remove(f.map.roomId);assert.ok(!f.cards.has(a.avatar)&&f.cards.has(c.avatar));
 assert.deepEqual(f.cards.get(f.personal.avatar),f.personal);
});

test('导入已写入但回执丢失时，重新同步复用原卡。主动退出时不新建',async()=>{
 const f=fixture();f.drop();
 await assert.rejects(f.adapter.ensure(f.map,()=>false),/退出/);
 assert.equal(f.calls.length,0);
 await assert.rejects(f.adapter.ensure(f.map,()=>true),/响应丢失/);
 assert.equal(f.cards.size,2);assert.equal(f.context.characters.length,1);
 const ref=await f.adapter.ensure(f.map,()=>true);
 assert.equal(f.calls.filter(p=>p.endsWith('import')).length,1);
 assert.equal(f.calls.filter(p=>p.endsWith('edit-avatar')).length,1);
 assert.equal(f.context.characters[1].avatar,ref.avatar);
});
test('删除房间只处理已核实归属的空卡，仍在使用、有其他聊天、身份改变或本机同名的都保留',async()=>{
 for(const variant of ['active','chat','owner','file']){
  const f=fixture(),ref=await f.adapter.ensure(f.map,()=>true);
  if(variant==='active')f.context.characterId=1;
  if(variant==='chat')f.chats.push({file_name:'个人聊天.jsonl'});
  if(variant==='owner')f.cards.get(ref.avatar).data.extensions.miemie_guest_room.owner='another';
  if(variant==='file')f.records.get('carrier:'+f.map.roomId).avatar=f.personal.avatar;
  await f.adapter.remove(f.map.roomId);
  assert.equal(f.cards.size,2);assert.ok(!f.calls.includes('/api/characters/delete'));
 }
});
test('原生酒馆新卡可由原生读取初始化聊天目录，失败或旧卡不盲写',async()=>{
 const ref={avatar_url:'new.png',file_name:'联机 · 房间'};
 let ready=false;
 const read=async(path,args)=>{
  if(path==='/api/characters/chats')return ready?[]:{error:true};
  assert.equal(path,'/api/chats/get');assert.equal(args.file_name,undefined);ready=true;return {};
 };
 await assert.rejects(readListedChat(read,ref),/读取/);
 assert.equal(ready,false);
 assert.deepEqual(await readListedChat(read,ref,true),[]);
 await assert.rejects(readListedChat(async()=>({error:true}),ref,true),/读取/);
});
