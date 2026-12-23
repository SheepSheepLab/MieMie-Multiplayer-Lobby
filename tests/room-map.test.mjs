import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {decodeRoomMap, encodeRoomMap, MAP_CHUNK_SIZE, retainLocalScriptData, roomMapAssets, validateMapDescriptor} from '../src/room-map.mjs';
import {Controller} from '../src/controller.mjs';
import {Room} from '../src/room.mjs';
import {connectShort} from '../src/short-transport.mjs';
import {createTavernMapAdapter} from '../src/tavern-room-map.mjs';

test('房间地图按同一酒馆导出端点只读获取角色卡，保留助手的手动导出语义', async () => {
  const ref={avatar:'room.png',chatId:'房间聊天'};
  const card={spec:'chara_card_v2',spec_version:'2.0',data:{name:'房间角色',description:'当前磁盘数据'}};
  const events=new EventEmitter();
  let activeChat=ref.chatId;
  const context={characters:[{avatar:ref.avatar,json_data:'original'}],characterId:0,getCurrentChatId:()=>activeChat,
    eventSource:events,eventTypes:{CHARACTER_EDITED:'edited',CHAT_CHANGED:'chat',SETTINGS_UPDATED:'settings'},
    getRequestHeaders:()=>({'x-csrf-token':'test-session'}),chat:[{mes:'现有开场白'}]};
  let writes=0, thumbnails=0;
  const exports=[];
  const host={
    location:new URL('https://tavern.example/'),
    FormData,
    async fetch(input,options){
      // Tavern Helper 4.12.2 watches this exact string for a manual export.
      if(input==='/api/characters/export')writes++;
      const url=new URL(input,this.location);
      assert.equal(url.origin,this.location.origin);
      if(url.pathname==='/api/characters/export'){
        assert.equal(options.method,'POST');
        assert.equal(options.headers['x-csrf-token'],'test-session');
        exports.push(JSON.parse(options.body));
        return Response.json(card);
      }
      assert.equal(url.pathname,'/thumbnail');
      thumbnails++;
      if(options.headers['If-None-Match']==='same-avatar')return new Response(null,{status:304});
      return new Response('测试头像',{headers:{etag:'same-avatar'}});
    },
    createImageBitmap:async()=>({width:5,height:5,close(){}}),
    document:{createElement:()=>({getContext:()=>({drawImage(){}}),toBlob:callback=>callback(new Blob(['测试图像']))})},
  };
  const helper={getCharWorldbookNames:()=>({primary:null,additional:[]}),getChatWorldbookName:()=>null};
  const adapter=createTavernMapAdapter(host,()=>context,helper);
  context.extensionSettings={regex:[]};
  const first=await adapter.captureRoomMap('room',ref);
  assert.deepEqual(first.card,card);
  assert.equal(adapter.roomRulesChanged(),false);
  context.extensionSettings.regex.push({id:'direct',replaceString:'in-place'});
  assert.equal(adapter.roomRulesChanged(),true);
  assert.equal((await adapter.captureRoomMap('room',ref)).globalRegexes[0].id,'direct');
  assert.equal(adapter.roomRulesChanged(),false);
  context.extensionSettings.regex=[{id:'different'}];
  assert.equal(adapter.roomRulesChanged(),true);
  activeChat='outside';
  assert.equal(adapter.roomRulesChanged(),false);
  activeChat=ref.chatId;
  card.data.description='另一客户端已保存的新资料';
  const idle=await adapter.captureRoomMap('room',ref);
  assert.equal(idle.card.data.description,first.card.data.description);
  assert.equal(exports.length,1);
  assert.equal(thumbnails,1);
  let refreshes=0;
  const subscription=adapter.onRoomCardChange(()=>{refreshes++;});
  events.emit('edited',{detail:{character:{avatar:'other.png'}}});
  events.emit('settings');
  assert.equal(refreshes,0);
  events.emit('edited',{detail:{character:context.characters[0]}});
  assert.equal(refreshes,1);
  const latest=await adapter.captureRoomMap('room',ref);
  assert.deepEqual(latest.card,card);
  assert.equal(latest.avatar,first.avatar);
  assert.equal(exports.length,2);
  assert.equal(thumbnails,2);
  context.chat[0].mes='同一房间更新开场白';
  assert.equal((await adapter.captureRoomMap('room',ref)).opening,'同一房间更新开场白');
  assert.equal(exports.length,2);
  assert.equal(thumbnails,2);
  context.characters[0].json_data='scoped script updated in memory';
  events.emit('settings');
  assert.equal(refreshes,2);
  await adapter.captureRoomMap('room',ref);
  assert.equal(exports.length,3);
  assert.equal(thumbnails,2);
  activeChat='个人聊天';
  events.emit('chat');
  await assert.rejects(adapter.captureRoomMap('room',ref),/切换对话/);
  assert.equal(exports.length,3);
  assert.equal(thumbnails,2);
  activeChat=ref.chatId;
  events.emit('chat');
  await adapter.captureRoomMap('room',ref);
  assert.equal(exports.length,3);
  assert.equal(thumbnails,2);
  await adapter.captureRoomMap('next-room',ref);
  assert.equal(exports.length,4);
  assert.equal(thumbnails,3);
  subscription.disconnect();
  const count=refreshes;
  events.emit('edited',{detail:{character:context.characters[0]}});
  assert.equal(refreshes,count);
  assert.deepEqual(exports[0],{format:'json',avatar_url:ref.avatar});
  assert.equal(writes,0);
  await host.fetch('/api/characters/export',{method:'POST',headers:context.getRequestHeaders(),body:JSON.stringify(exports[0])});
  assert.equal(writes,1);
});

test('完整地图分片可复原中文角色资料，校验拒绝篡改和无效大小', async () => {
  const map = {
    schema: 1, roomId: crypto.randomUUID(), avatar: 'AAAA',
    card: {data: {name: '联机角色', description: '完整设定'.repeat(8000), extensions: {
      tavern_helper: {scripts: [{name: '角色脚本',content:'window.example=true;'}]},
      regex_scripts: [{scriptName:'样例正则'}],
    }}},
    books: [{name:'房间世界书',data:{entries:{0:{content:'私下设定'}}}}],
    links: {primary:'房间世界书',additional:[],chat:null},
  };
  const {descriptor,data} = await encodeRoomMap(map);
  assert.ok(validateMapDescriptor(descriptor) > 1);
  const result = await decodeRoomMap(descriptor,data);
  assert.deepEqual(result,map);
  assert.deepEqual(roomMapAssets(result), {scripts:['角色脚本'],regexCount:1,enableScripts:true,enableRegexes:true,requiresConsent:true});
  await assert.rejects(decodeRoomMap(descriptor,(data[0]==='A'?'B':'A')+data.slice(1)),/地图校验失败/);
  assert.throws(()=>validateMapDescriptor({...descriptor,bytes:0}),/地图大小/);
});

test('单体地图可完整编码及读回超过原固定限制的数据',async()=>{
  const description='x'.repeat(16*1024*1024+1)+'中文尾标🌙';
  const map={schema:1,roomId:crypto.randomUUID(),avatar:'',card:{data:{name:'大地图',description}},books:[],links:{primary:null,chat:null,additional:[]}};
  const {descriptor,data}=await encodeRoomMap(map);
  assert(descriptor.bytes>16*1024*1024);
  assert.equal((await decodeRoomMap(descriptor,data)).card.data.description,description);
});

test('新房间的地图存档不包含随卡及预设脚本变量，恢复仍保留来宾本地变量',async()=>{
  const room=Room.create({name:'房主'},'host','房间');
  const script={id:'fixture',content:'window.fixture=true;',data:{secret:'FAKE_HOST_VALUE'},export_with:{data:true}};
  const extensions={tavern_helper:{scripts:[{type:'folder',scripts:[script]}],variables:{test:'FAKE_HOST_SCOPE'}},
    TavernHelper_characterScriptVariables:{value:'FAKE_HOST_LEGACY'}};
  const original={schema:1,roomId:room.state.id,avatar:'',card:{data:{name:'卡',extensions}},
    books:[],links:{primary:null,additional:[],chat:null},
    preset:{name:'测试预设',data:{settings:{},prompts:[],prompts_unused:[],extensions:{tavern_helper:{scripts:[script]}}}}};
  const wire=await encodeRoomMap(original);
  const clean=await decodeRoomMap(wire.descriptor,wire.data);
  assert.doesNotMatch(JSON.stringify(clean),/FAKE_HOST_/);
  assert.equal(clean.card.data.extensions.tavern_helper.scripts[0].scripts[0].content,script.content);
  assert.match(JSON.stringify(original),/FAKE_HOST_VALUE/);
  const guest={tavern_helper:{scripts:[{...script,data:{guest:'FAKE_GUEST_VALUE'}}],variables:{scope:'guest'}}};
  const retained=retainLocalScriptData(clean.card.data.extensions,guest);
  assert.match(JSON.stringify(retained),/FAKE_GUEST_VALUE/);
  assert.doesNotMatch(JSON.stringify(retained),/FAKE_HOST_/);

  room.state.mapDescriptor=wire.descriptor;
  let saved={state:room.state,key:{peerId:'mock'},protocol:'short'};
  const records=new Map([['host:'+room.state.id+':'+wire.descriptor.hash,wire]]);
  const mapStore={get:async key=>records.get(key),put:async (key,value)=>records.set(key,value),remove:async key=>records.delete(key),
   readHost:async()=>structuredClone(saved),readHostIndex:async()=>({current:room.state.id,rooms:[]}),
   writeHost:async(_id,expected,snapshot)=>{
    assert.equal(saved.state.revision,expected);
    saved=structuredClone(snapshot);
    return {current:room.state.id,rooms:[]};
   }};
  const preferences=new Map([['mm-lobby-host-v1','legacy fixture kept literally']]);
  const storage={getItem:key=>preferences.get(key),setItem:(key,value)=>preferences.set(key,value),removeItem:key=>preferences.delete(key)};
  const controller=new Controller(storage,{mapStore,cancel(){}},()=>{},{openPeer:async()=>{
   assert.ok(records.has('host:'+room.state.id+':'+wire.descriptor.hash));
   return Object.assign(new EventEmitter(),{destroy(){}});
  }});
  try{
   await controller.host(null,null,true);
   assert.equal(controller.mapWire.descriptor.hash,wire.descriptor.hash);
   assert.equal(saved.state.mapDescriptor.hash,wire.descriptor.hash);
   assert.equal(storage.getItem('mm-lobby-host-v1'),'legacy fixture kept literally');
  }finally{controller.close();}
});

function mapTransfer(descriptor) {
  const requests = [];
  const guest = new Controller({}, {
    mapStore: {},
    installRoomMap: async map => ({name: map.card.data.name}),
    roomAssetsEnabled: () => true,
  });
  guest.closed = false;
  guest.view = {id: crypto.randomUUID(), map: descriptor};
  guest.connection = {open: true, send: message => requests.push(message)};
  return {guest, requests};
}

test('缓慢但持续收到地图分片可完成同步，兼容不会回传下载标识的旧房主', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {guest, requests} = mapTransfer(null);
  const {descriptor, data} = await encodeRoomMap({
    schema: 1, roomId: guest.view.id, avatar: '',
    card: {data: {name: '联机角色', description: '慢速下载'.repeat(10000)}},
    books: [], links: {primary: null, chat: null, additional: []},
  });
  guest.view.map = descriptor;
  guest.requestRoomMap();
  t.mock.timers.tick(50000);
  const total = validateMapDescriptor(descriptor);
  for (let index = 0; index < total; index++) {
    await guest.receiveMapChunk({index, data: data.slice(index * MAP_CHUNK_SIZE, (index + 1) * MAP_CHUNK_SIZE)});
    t.mock.timers.tick(5000);
  }
  assert.deepEqual(requests.map(request => request.start), [0, 8]);
  assert.equal(guest.mapSync.state, 'ready');
  assert.equal(guest.mapChat.name, '联机角色');
  t.mock.timers.tick(600000);
  assert.equal(guest.mapSync.state, 'ready');
});

test('等待首片与下载停滞分别提示，重试忽略上一轮分片', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {guest, requests} = mapTransfer({hash: '0'.repeat(64), bytes: 18000});
  const host = new Controller({}, {});
  host.mapWire = {data: 'A'.repeat(24000)};
  const late = [];
  const conn = {send: message => late.push(message)};
  host.connections.set(conn, 'guest');
  guest.requestRoomMap();
  host.receive(conn, requests[0]);
  t.mock.timers.tick(60000);
  assert.match(guest.mapSync.slow, /首个分片/);
  assert.equal(guest.mapSync.state,'downloading');
  assert.equal(late[0].transferId, requests[0].transferId);
  guest.requestRoomMap();
  await guest.receiveMapChunk(late[0]);
  assert.deepEqual(guest.mapSync.parts, []);
  await guest.receiveMapChunk({...late[0], transferId: requests[1].transferId});
  t.mock.timers.tick(30000);
  assert.match(guest.mapSync.slow, /50%.*等待/);
  assert.equal(guest.mapSync.parts.length,1);assert.equal(guest.mapSync.state,'downloading');
});

test('下载持续有进度时在原总时限后仍能接收并完整校验', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {guest}=mapTransfer(null);
  let installed;
  guest.adapter.installRoomMap=async map=>{installed=map;return {name:map.card.data.name};};
  const description='持续收取地图。'.repeat(22000);
  const {descriptor,data}=await encodeRoomMap({schema:1,roomId:guest.view.id,avatar:'',card:{data:{name:'持续地图',description}},books:[],links:{primary:null,chat:null,additional:[]}});
  guest.view.map=descriptor;
  const total=validateMapDescriptor(descriptor);
  assert(total>25);
  guest.requestRoomMap();
  t.mock.timers.tick(121000);assert.equal(guest.mapSync.state,'downloading');
  for (let index = 0; index < total; index++) {
    await guest.receiveMapChunk({index,data:data.slice(index*MAP_CHUNK_SIZE,(index+1)*MAP_CHUNK_SIZE)});
    t.mock.timers.tick(125000);
  }
  assert.equal(guest.mapSync.state,'ready');
  assert.equal(installed.card.data.description,description);
});

test('信令明确找不到房主，连接在数据通道未打开时清理定时器和监听', async () => {
  const peer = new EventEmitter();
  const conn = new EventEmitter();
  let closes = 0;
  peer.connect = () => conn;
  conn.close = () => { closes++; };
  const pending = connectShort(peer,'123456',{},{});
  peer.emit('error',{type:'peer-unavailable'});
  await assert.rejects(pending,/信令服务未找到房主/);
  assert.equal(closes,1);
  assert.equal(peer.listenerCount('error'),0);
  assert.equal(peer.listenerCount('close'),0);
});

test('信令找到房主但 ICE 协商失败时明确提示 TURN', async () => {
  const peer = new EventEmitter();
  const conn = new EventEmitter();
  peer.connect = () => conn;
  conn.close = () => {};
  const pending = connectShort(peer,'123456',{},{});
  conn.emit('error',{type:'negotiation-failed'});
  await assert.rejects(pending,/WebRTC.*TURN/);
});

test('迟到的房间资源分片仍交付完整内容，主动离开会取消旧请求',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {guest,requests}=mapTransfer(null);
 const sync=guest.mapSync={descriptor:{hash:'b'.repeat(64)},state:'downloading'};
 const part={hash:'a'.repeat(64),bytes:3};
 const first=guest.fetchRoomAsset(sync,part);
 t.mock.timers.tick(181000);assert.match(sync.slow,/仍在接收/);
 sync.acceptChunk({transferId:requests[0].transferId,hash:part.hash,index:0,data:'YWJj'});
 assert.equal(await first,'YWJj');assert.equal(sync.slow,undefined);
 const second=guest.fetchRoomAsset(sync,part);guest.resetMapSync();await assert.rejects(second,/切换联机房间/);
});
test('桌局慢确认不重复提交，真实回执解除对应操作',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {guest,requests}=mapTransfer(null);
 guest.view.gameProtocol=1;guest.connected=true;guest.mode='guest';guest.seatedConnection=guest.connection;
 guest.submitGame('ready');t.mock.timers.tick(125000);
 assert.equal(guest.gameRequest.id,requests[0].requestId);
 assert.throws(()=>guest.submitGame('ready'),/同步/);assert.equal(requests.length,1);
 guest.guestReceive({type:'ack',requestId:requests[0].requestId});
 assert.equal(guest.gameRequest,null);assert.equal(guest.gameError,'');
});

test('新房校验后自动打开专属对话，普通脚本不写入个人授权，房间外的启用仍需同意',async()=>{
 for(const isolated of [true,false]){
  const descriptor={hash:'test-map'}, {guest,requests}=mapTransfer(descriptor);
  const roomId=guest.view.id, phases=[], reads=[],writes=[];
  const map={schema:1,roomId,avatar:'',opening:'欢迎',
    card:{data:{name:'自动打开',description:'房间内',extensions:{tavern_helper:{scripts:[{name:'房主插件',enabled:true,content:'not executed'}]}}}},
    books:[],links:{primary:null,chat:null,additional:[]}};
  guest.notify=()=>phases.push(guest.mapSync.state);
  guest.seatedConnection=guest.connection;
  guest.adapter.mapStore={get:async k=>{reads.push(k);},put:async k=>{writes.push(k);}};
  if(isolated)guest.adapter.forgetRoom=()=>{};
  let installs=0;
  guest.adapter.installRoomMap=async (m,hash,current)=>{
   assert.ok(current());assert.equal(m,map);assert.equal(hash,descriptor.hash);installs++;
   return {isolated,roomId,chatRef:{avatar:'room.png',chatId:'room'}};
  };
  const sync=guest.mapSync={state:'verifying',descriptor,roomId};
  await guest.acceptRoomMap(sync,map);
  if(!isolated){
   assert.equal(sync.state,'confirm');assert.equal(installs,0);
   assert.deepEqual(reads,['allow:test-map']);assert.deepEqual(writes,[]);continue;
  }
  assert.equal(sync.state,'ready');assert.equal(installs,1);
  assert.ok(phases.includes('installing')&&!phases.includes('confirm'));
  assert.deepEqual(requests.filter(row=>row.type==='map-ready'),[{type:'map-ready',hash:'test-map'}]);
  assert.ok(![...reads,...writes].some(key=>/^(allow|installed|isolated):/.test(key)));
  await guest.installRoomMap();
  assert.equal(installs,1);
 }
});
