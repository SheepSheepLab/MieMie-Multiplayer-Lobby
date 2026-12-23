import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setImmediate as tick} from 'node:timers/promises';
import {personalImportPlan} from '../src/personal-import.mjs';
import {bundleForResource,roomInventory} from '../src/sync-resources.mjs';
import {createTavernMapAdapter} from '../src/tavern-room-map.mjs';

const map={
  roomId:'room',avatar:'image',
  card:{spec:'chara_card_v3',spec_version:'3.0',data:{name:'card',character_book:{entries:[]},extensions:{
    regex_scripts:[{id:'card-rx',findRegex:'old'}],tavern_helper:{scripts:[{id:'card-script',name:'card script'}]},
  }}},
  books:[{name:'primary',data:{entries:{}}},{name:'extra',data:{entries:{}}},{name:'global',data:{entries:{}}}],
  links:{primary:'primary',additional:['extra'],global:['global']},
  preset:{name:'preset',data:{settings:{},prompts:[],extensions:{regex_scripts:[{
    id:'preset-rx',script_name:'rule',find_regex:'old',trim_strings:['x'],source:{ai_output:true,reasoning:true},destination:{display:true},
  }]}}},
};

test('clicking the card, either worldbook or a script opens the same complete card bundle',()=>{
  const [group]=roomInventory(map);
  const whole=bundleForResource(group,group.items[0]);
  for(const item of group.items)assert.deepEqual(bundleForResource(group,item),whole);
  const plan=personalImportPlan('room',whole,map);
  assert.deepEqual(plan.books.map(book=>book.name),['primary','extra']);
  assert.deepEqual(plan.links,{primary:'primary',additional:['extra']});
  assert.equal(plan.card.data.extensions.tavern_helper.scripts[0].id,'card-script');
  assert.equal(plan.card.data.extensions.regex_scripts[0].id,'card-rx');
  assert.equal(plan.card.data.character_book,undefined);
  assert.equal(plan.preset,undefined);
});

test('preset regex stays scoped to its preset and an independent worldbook stays independent',()=>{
  const [,conversation,preset]=roomInventory(map);
  const plan=personalImportPlan('room',bundleForResource(preset,preset.items[1]),map);
  const [rule]=plan.preset.data.extensions.regex_scripts;
  assert.deepEqual(rule.placement,[2,6]);
  assert.equal(rule.markdownOnly,true);
  assert.equal(rule.scriptName,'rule');
  assert.equal(plan.globalRegexes,undefined);
  assert.deepEqual(personalImportPlan('room',bundleForResource(conversation,conversation.items[0])),{
    roomId:'room',books:[{name:'global',data:{entries:{}}}],
  });
});

test('an archived superseded binding does not appear in a current bundle',()=>{
  const [group]=roomInventory({...map,links:{...map.links,additional:[]}},roomInventory(map));
  const old=group.items.find(item=>item.name==='extra');
  assert.equal(old.retained,true);
  assert.equal(bundleForResource(group,old).bound,false);
  assert.ok(bundleForResource(group,group.items[0]).items.every(item=>item.name!=='extra'));
});

test('personal copies fit the Tavern filename limit and keep the original worldbook and preset',async()=>{
  const roomId=crypto.randomUUID();
  const bookName='B'.repeat(232)+'TAIL',presetName='P'.repeat(232)+'TAIL';
  const localBook={entries:{0:{content:'local book'}}},roomBook={entries:{0:{content:'room book'}}};
  const localPreset={settings:{temperature:0.1}},roomPreset={settings:{temperature:0.9}};
  const books=new Map([[bookName,localBook]]),presets=new Map([[presetName,localPreset]]);
  const created={books:[],presets:[]};
  const checkFilename=name=>assert.ok(Buffer.byteLength(name+'.json.4294967295')<=255,'Tavern atomic file name must fit');
  const context={getRequestHeaders:()=>({}),getCharacters:async()=>{},characters:[],extensionSettings:{},
    saveWorldInfo:async(name,data)=>books.set(name,structuredClone(data))};
  const host={FormData,Blob,fetch:async(path,{body})=>{
    if(path==='/api/worldinfo/get')return {ok:true,json:async()=>books.get(JSON.parse(body).name)};
    if(path==='/api/characters/import'){
      const card=JSON.parse(await body.get('avatar').text());
      const avatar=body.get('preserved_name');
      context.characters.push({avatar,data:card.data});
      return {ok:true,json:async()=>({file_name:avatar})};
    }
    if(path==='/api/characters/get'||path==='/api/characters/export'){
      const entry=context.characters.find(item=>item.avatar===JSON.parse(body).avatar_url);
      return {ok:!!entry,status:entry?200:404,json:async()=>({avatar:entry.avatar,data:entry.data})};
    }
    if(path==='/api/settings/get')return {ok:true,json:async()=>({settings:'{}',world_names:[...books.keys()]})};
    throw Error(path);
  }};
  const helper={getWorldbookNames:()=>[...books.keys()],getPresetNames:()=>[...presets.keys()],getPreset:name=>structuredClone(presets.get(name)),
    createWorldbook:async name=>{checkFilename(name);created.books.push(name);books.set(name,{entries:{}});return true;},
    createPreset:async(name,data)=>{checkFilename(name);created.presets.push(name);presets.set(name,structuredClone(data));return true;}};
  const adapter=createTavernMapAdapter(host,()=>context,helper);
  const resources={roomId,card:{data:{name:'Original Display'}},books:[{name:bookName,data:roomBook}],
    links:{primary:bookName,additional:[]},preset:{name:presetName,data:roomPreset}};
  await adapter.importPersonalMap(resources);
  await adapter.importPersonalMap(resources);
  assert.equal(created.books.length,1);
  assert.equal(created.presets.length,1);
  assert.deepEqual(books.get(bookName),localBook);
  assert.deepEqual(presets.get(presetName),localPreset);
  assert.deepEqual(books.get(created.books[0]),roomBook);
  assert.deepEqual(presets.get(created.presets[0]),roomPreset);
  assert.equal(context.characters[0].data.extensions.world,created.books[0]);
  assert.equal(context.characters[0].data.name,'Original Display');
  assert.equal(resources.links.primary,bookName);
  assert.equal(resources.preset.name,presetName);
});

function receiptHost({exportUpdatesCurrentCard=false}={}) {
  const events=new EventEmitter(), original={avatar:'personal.png',chat:'Personal chat'};
  const characters=[original], books=new Map();
  const context={characters,characterId:0,getCharacters:async()=>{},extensionSettings:{regex:[]},
    eventSource:events,eventTypes:{SETTINGS_UPDATED:'saved'},getRequestHeaders:()=>({'x-csrf-token':'fixture','Content-Type':'application/json'}),
    getCurrentChatId:()=>characters[context.characterId]?.chat,saveSettingsDebounced(){},
    async selectCharacterById(index){context.characterId=index;},
    async openCharacterChat(chat){characters[context.characterId].chat=chat;},
    async saveWorldInfo(name,data){books.set(name,structuredClone(data));},
  };
  let trees=[], links, disk={}, nextStatus, settingsReads=0, unavailableBook;
  const host={FormData,Blob,async fetch(path,{method,headers,body,signal}){
    if(path==='/api/settings/get'){
      assert.equal(method,'POST');
      assert.equal(headers['x-csrf-token'],'fixture');
      assert.deepEqual(JSON.parse(body),{});
      signal?.throwIfAborted();
      settingsReads++;
      const status=nextStatus;
      nextStatus=undefined;
      if(status)return {ok:false,status};
      return {ok:true,json:async()=>({settings:JSON.stringify(disk),world_names:[...books.keys()]})};
    }
    if(path==='/api/characters/import'){
      const {data}=JSON.parse(await body.get('avatar').text());
      const avatar=body.get('preserved_name');
      characters.push({avatar,data,chat:'Imported chat'});
      return {ok:true,json:async()=>({file_name:avatar})};
    }
    if(path==='/api/characters/get'||path==='/api/characters/export'){
      // Tavern Helper handles every export response against the currently open card.
      if(path==='/api/characters/export'&&exportUpdatesCurrentCard)
        characters[context.characterId].exportWrite=true;
      const entry=characters.find(item=>item.avatar===JSON.parse(body).avatar_url);
      return {ok:!!entry,status:entry?200:404,json:async()=>({avatar:entry.avatar,data:{...entry.data,hostDefault:true}})};
    }
    if(path==='/api/worldinfo/get'){
      const {name}=JSON.parse(body);
      return name===unavailableBook?{ok:false,status:503}:{ok:true,json:async()=>books.get(name)};
    }
    throw Error(path);
  }};
  const helper={getScriptTrees:()=>structuredClone(trees),replaceScriptTrees:value=>{trees=structuredClone(value);},
    getWorldbookNames:()=>[...books.keys()],async createWorldbook(name){books.set(name,{entries:{}});return true;},
    async rebindCharWorldbooks(which,values){
      assert.equal(which,'current');
      links={name:characters[context.characterId].avatar.replace(/\.png$/,''),extraBooks:values.additional};
    },
  };
  const adapter=createTavernMapAdapter(host,()=>context,helper);
  return {adapter,context,events,helper,host,original,get lore(){return links;},get settingsReads(){return settingsReads;},
    write(settings,notify=true){disk=structuredClone(settings);if(notify)events.emit('saved');},
    failNextRead(status){nextStatus=status;events.emit('saved');},
    setUnavailableBook(name){unavailableBook=name;},
  };
}

function startImport(t,adapter,resources,abort=new AbortController()){
  t.after(()=>abort.abort());
  const importResult={finished:false,abort};
  importResult.promise=adapter.importPersonalMap(resources,abort.signal).then(()=>{importResult.finished=true;});
  void importResult.promise.catch(()=>{});
  return importResult;
}

async function settleImportPreparation(){
  // Allow real Web Crypto hashing and several native-style store updates to settle.
  for(let i=0;i<12;i++)await tick();
}

test('global regex receipt waits for the disabled imported ID and full rule on disk', {timeout:3000},async t=>{
  const {adapter,context,write}=receiptHost();
  const original={id:'old',scriptName:'同名规则',findRegex:'personal',disabled:false};
  const rule={...original,id:'remote',findRegex:'room',replaceString:'长'.repeat(80_000)};
  context.extensionSettings.regex.push(original);
  write({extension_settings:{regex:[original]}});
  const result=startImport(t,adapter,{roomId:'room',globalRegexes:[rule]});
  await settleImportPreparation();
  const [unchanged,copy]=context.extensionSettings.regex;
  assert.deepEqual(unchanged,original);
  assert.equal(copy.disabled,true);
  assert.equal(result.finished,false,'in-memory copy must not produce a success receipt');
  write({extension_settings:{regex:[original,{...copy,findRegex:'wrong'}]}});
  await settleImportPreparation();
  assert.equal(result.finished,false);
  write({extension_settings:{regex:[original,copy]}});
  await result.promise;
});

test('global script receipt requires the imported folder, child IDs and disabled states on disk',{timeout:3000},async t=>{
  const {adapter,helper,write}=receiptHost();
  const original={id:'personal-script',name:'同名脚本',type:'script',content:'personal',enabled:true};
  const script={...original,id:'room-script',content:'room',button:{enabled:false,buttons:[]}};
  helper.replaceScriptTrees([original]);
  const scriptSettings=scripts=>({extension_settings:{tavern_helper:{script:{scripts}}}});
  write(scriptSettings([original]));
  const result=startImport(t,adapter,{roomId:'room',globalScripts:[script]});
  await settleImportPreparation();
  const [unchanged,folder]=helper.getScriptTrees();
  assert.deepEqual(unchanged,original);
  assert.equal(folder.enabled,false);
  assert.equal(folder.scripts[0].enabled,false);
  assert.equal(result.finished,false,'in-memory script tree must not produce a success receipt');
  write(scriptSettings([original,{...folder,scripts:[{...folder.scripts[0],id:'another-id'}]}]));
  await settleImportPreparation();
  assert.equal(result.finished,false);
  write(scriptSettings([original,folder]));
  await result.promise;
  folder.enabled=true;
  folder.scripts[0].content='personal edit to the imported copy';
  helper.replaceScriptTrees([original,folder]);
  write(scriptSettings([original,folder]));
  await adapter.importPersonalMap({roomId:'room',globalScripts:[script]});
  assert.deepEqual(helper.getScriptTrees(),[original,folder]);
});

test('card receipt requires the complete extra-book list on the imported card after chat restoration',{timeout:3000},async t=>{
  const fixture=receiptHost(),{adapter,context,original,write}=fixture;
  const card={data:{name:'Imported card'}};
  const books=['primary','one','two'].map((name,i)=>({name,data:{entries:{[i]:{content:name}}}}));
  // Web Crypto runs off-thread. Receipt observation starts only once the
  // import and chat restoration have finished, regardless of machine load.
  const observing=new Promise(resolve=>{
    fixture.events.on('newListener',function onListener(name){
      if(name!=='saved')return;
      fixture.events.off('newListener',onListener);
      resolve();
    });
  });
  const result=startImport(t,adapter,{roomId:'room',card,books,links:{primary:'primary',additional:['one','two']}});
  await Promise.race([observing,result.promise]);
  const imported=context.characters[1];
  assert.equal(imported.data.extensions.world,'primary');
  assert.equal(context.characters[context.characterId],original);
  assert.equal(context.getCurrentChatId(),'Personal chat');
  assert.equal(result.finished,false,'card and worldbook files do not confirm the attached list');
  const settings=charLore=>({world_info_settings:{world_info:{charLore}}});
  write(settings([{name:'personal',extraBooks:['one','two']},{name:fixture.lore.name,extraBooks:['one']}]));
  await settleImportPreparation();
  assert.equal(result.finished,false);
  write(settings([{name:'personal',extraBooks:['one','two']},fixture.lore]));
  await result.promise;
});

test('concurrent receipts share the same target and leaving releases only their own waiter',{timeout:3000},async t=>{
  const fixture=receiptHost(),{adapter,context,events,write}=fixture;
  const originalListener=()=>{};
  events.on('saved',originalListener);
  const resources={roomId:'room',globalRegexes:[{id:'remote',scriptName:'Room',findRegex:'input'}]};
  const first=startImport(t,adapter,resources),second=startImport(t,adapter,resources);
  await settleImportPreparation();
  const [copy]=context.extensionSettings.regex;
  assert.equal(context.extensionSettings.regex.length,1);
  assert.equal(first.finished,false);
  assert.equal(second.finished,false);
  assert.equal(fixture.settingsReads,0,'wait for the deferred native settings save');
  events.emit('saved');await settleImportPreparation();
  assert.equal(fixture.settingsReads,1);
  assert.equal(events.listenerCount('saved'),2);
  first.abort.abort();
  await assert.rejects(first.promise,{name:'AbortError'});
  assert.equal(events.listenerCount('saved'),2);
  second.abort.abort();
  await assert.rejects(second.promise,{name:'AbortError'});
  assert.deepEqual(events.listeners('saved'),[originalListener]);
  const reopened=startImport(t,adapter,resources);
  await settleImportPreparation();
  assert.equal(reopened.finished,false);
  write({extension_settings:{regex:[copy]}});
  await reopened.promise;
  assert.deepEqual(context.extensionSettings.regex,[copy]);
  assert.deepEqual(events.listeners('saved'),[originalListener]);
});

test('a temporary read outage retries even when the host has no settings event',{timeout:3000},async t=>{
  const fixture=receiptHost(),{adapter,context,write,failNextRead}=fixture;
  t.mock.timers.enable({apis:['setTimeout']});
  failNextRead(503);
  const result=startImport(t,adapter,{roomId:'room',globalRegexes:[{id:'remote',findRegex:'one'}]});
  await settleImportPreparation();
  assert.equal(fixture.settingsReads,0);
  t.mock.timers.tick(4000);await settleImportPreparation();
  assert.equal(fixture.settingsReads,1);
  assert.equal(result.finished,false);
  write({extension_settings:{regex:context.extensionSettings.regex}},false);
  t.mock.timers.tick(500);
  await result.promise;
  assert.equal(fixture.settingsReads,2);
});

test('a denied settings read releases confirmation and retry reuses the native copy',{timeout:3000},async t=>{
  const {adapter,context,events,write,failNextRead}=receiptHost();
  const resources={roomId:'room',globalRegexes:[{id:'remote',findRegex:'one'}]};
  failNextRead(403);
  const result=startImport(t,adapter,resources);
  await settleImportPreparation();
  events.emit('saved');
  await assert.rejects(result.promise,/HTTP 403/);
  assert.equal(events.listenerCount('saved'),0);
  const [copy]=context.extensionSettings.regex;
  write({extension_settings:{regex:[copy]}});
  await adapter.importPersonalMap(resources);
  assert.deepEqual(context.extensionSettings.regex,[copy]);
});

test('card receipt also waits for book content when the native settings already contain the binding',{timeout:3000},async t=>{
  const fixture=receiptHost(),{adapter,write,setUnavailableBook}=fixture;
  const books=['main','extra'].map(name=>({name,data:{entries:{0:{content:name}}}}));
  setUnavailableBook('main');
  const result=startImport(t,adapter,{roomId:'room',card:{data:{name:'card'}},books,
    links:{primary:'main',additional:['extra']}});
  await settleImportPreparation();
  const settings={world_info_settings:{world_info:{charLore:[fixture.lore]}}};
  write(settings);
  await settleImportPreparation();
  assert.equal(result.finished,false);
  setUnavailableBook(null);
  write(settings);
  await result.promise;
});

test('card receipt follows the stored avatar when the player switches chats during binding',{timeout:3000},async t=>{
  const fixture=receiptHost(),{adapter,context,helper,write}=fixture;
  const other={avatar:'other.png',chat:'User-selected chat'};
  context.characters.push(other);
  const bind=helper.rebindCharWorldbooks;
  helper.rebindCharWorldbooks=async(...args)=>{
    await bind(...args);
    context.characterId=1;
  };
  const result=startImport(t,adapter,{roomId:'room',card:{data:{name:'card'}},
    books:[{name:'extra',data:{entries:{}}}],links:{additional:['extra']}});
  await settleImportPreparation();
  assert.equal(context.characters[context.characterId],other);
  assert.equal(result.finished,false);
  write({world_info_settings:{world_info:{charLore:[fixture.lore]}}});
  await result.promise;
  assert.equal(context.characters[context.characterId],other);
  assert.equal(context.getCurrentChatId(),'User-selected chat');
});

test('confirming the imported card does not trigger Tavern Helper to save the active personal card',{timeout:3000},async t=>{
  const {adapter,original}=receiptHost({exportUpdatesCurrentCard:true});
  const card={data:{name:'Imported card'}};
  const books=[{name:'main',data:{entries:{}}}];
  await startImport(t,adapter,{roomId:'room',card,books,links:{primary:'main'}}).promise;
  assert.equal(original.exportWrite,undefined);
});

test('按原生文件名绑定新卡，不切聊、不抢回当前角色、不回写玩家已改副本', {timeout:5000}, async t=>{
  const fixture=receiptHost();
  const {host,context,adapter,write,helper}=fixture;
  const info={charLore:[{name:'personal',extraBooks:['personal-only'],unknown:7}]};
  host.document={};
  host.location=new URL('tauri://localhost/index.html?view=private');
  host.Function=(arg,code)=>{
    assert.deepEqual([arg,code],['url','return import(url)']);
    return async url=>{
      assert.equal(url,'tauri://localhost/scripts/world-info.js');
      return {world_info:info};
    };
  };
  let saves=0;
  context.selectCharacterById=async()=>assert.fail('应当保持玩家当前聊天');
  context.saveSettingsDebounced=()=>{saves++};
  delete helper.rebindCharWorldbooks;
  const source={roomId:'room',card:{data:{name:'房间卡'}},books:[{name:'extra',data:{entries:{}}}],links:{additional:['extra']}};
  const result=startImport(t,adapter,source);
  await settleImportPreparation();
  assert.equal(fixture.settingsReads,0);
  assert.equal(saves,1);
  assert.equal(info.charLore.length,2);
  assert.deepEqual(info.charLore[0],{name:'personal',extraBooks:['personal-only'],unknown:7});
  assert.equal(info.charLore[1].name+'.png',context.characters[1].avatar);
  assert.deepEqual(info.charLore[1].extraBooks,['extra']);
  write({world_info_settings:{world_info:info}});
  await result.promise;
  assert.equal(fixture.settingsReads,1);
  await adapter.importPersonalMap(source);
  assert.equal(context.characters.length,2);
  assert.equal(saves,1);
  info.charLore[1].extraBooks=['player edit'];
  const again=startImport(t,adapter,source);
  await settleImportPreparation();
  assert.equal(context.characters.length,3);
  assert.equal(saves,2);
  assert.equal(info.charLore[2].name+'.png',context.characters[2].avatar);
  assert.deepEqual(info.charLore[1].extraBooks,['player edit']);
  write({world_info_settings:{world_info:info}});
  await again.promise;
  assert.equal(context.characterId,0);
});

test('an edited personal preset copy stays untouched, with a separate copy of the selected version',async()=>{
  const presets=new Map(),reads=[];
  const helper={getPresetNames:()=>[...presets.keys()],getPreset(name){reads.push(name);return structuredClone(presets.get(name));},
    createPreset:async(name,data)=>{assert(!presets.has(name));presets.set(name,structuredClone(data));return true;}};
  const adapter=createTavernMapAdapter({},()=>({}),helper);
  const map={roomId:'room',preset:{name:'角色预设',data:{settings:{temperature:0.75},prompts:[],extensions:{regex_scripts:[]}}}};
  await adapter.importPersonalMap(map);
  assert.equal(presets.size,1);assert.deepEqual(reads,[]);
  const [first]=presets.keys();presets.get(first).settings.temperature=1;
  presets.set('unrelated',{personal:true});
  await adapter.importPersonalMap(map);
  await adapter.importPersonalMap(map);
  assert.equal(presets.size,3);assert.equal(presets.get(first).settings.temperature,1);
  assert.deepEqual([...presets.values()].at(-1),map.preset.data);
  assert.ok(!reads.includes('unrelated'));
});
test('same folder name is not evidence of a successful script import; an edited local copy is preserved',async t=>{
  const fixture=receiptHost(),{adapter,helper,write}=fixture;
  const {resourceHash}=await import('../src/room-map.mjs');
  const globalScripts=[{id:'remote',type:'script',name:'Script',content:'void 0',enabled:true}];
  const name='房间脚本 · '+(await resourceHash(globalScripts)).slice(0,12);
  const manual={type:'folder',id:'mine',name,enabled:true,scripts:[]};
  helper.replaceScriptTrees([manual]);
  const save=()=>write({extension_settings:{tavern_helper:{script:{scripts:helper.getScriptTrees()}}}});
  save();
  const item={roomId:'room',globalScripts};
  const pending=startImport(t,adapter,item);
  await settleImportPreparation();
  const tree=helper.getScriptTrees();
  assert.equal(tree.length,2);assert.deepEqual(tree[0],manual);assert.notEqual(tree[1].name,name);
  assert.equal(tree[1].enabled,false);assert.equal(tree[1].scripts[0].enabled,false);
  assert.equal(fixture.settingsReads,0);
  save();await pending.promise;
  assert.equal(fixture.settingsReads,1);
  tree[1].scripts[0].content='custom edit';tree[1].name='个人副本';helper.replaceScriptTrees(tree);
  save();await adapter.importPersonalMap(item);
  assert.deepEqual(helper.getScriptTrees(),tree);
});
