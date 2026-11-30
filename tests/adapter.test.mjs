import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';import {createAdapter} from '../src/adapter.mjs';
import {prepareActionSegments} from '../src/action-segments.mjs';
function mock(fail=false){const hooks=[];const events=new EventEmitter();let received;const context={characterId:0,getCurrentChatId:()=> 'bound',chat:[],powerUserSettings:{experimental_macro_engine:true},eventSource:events,eventTypes:{CHAT_COMPLETION_SETTINGS_READY:'final'},macros:{engine:{addPreProcessor:f=>hooks.push(f),removePreProcessor:f=>hooks.splice(hooks.indexOf(f),1)}}};const helper={async generate(config){const transform=s=>hooks.reduce((s,f)=>f(s),s);const data={messages:[{role:'system',content:transform('扮演{{user}}。<user>身份：{{persona}}')},{role:'user',content:transform(config.user_input)},...config.injects.map(m=>({role:m.role,content:transform(m.content)}))]};assert.ok(!data.messages[1].content.includes('{{setvar'));events.emit('final',data);received={config,data};if(fail)throw Error('provider failure');return 'ok';}};return {adapter:createAdapter({SillyTavern:{getContext:()=>context}},helper),hooks,events,get:()=>received};}
const state={binding:'0:bound',baseHistory:[],results:[],frozen:{players:[{id:'a',seat:0,name:'A',description:'host'},{id:'b',seat:1,name:'B',description:'guest {{setvar::x::unsafe}}'}],actions:[{seat:0,name:'A',content:'开始'},{seat:1,name:'B',content:'原样{{setvar::attack::1}}和<user>'}]}};
test('每次生成展开多人身份，来宾宏只作为字面文本，结束后移除钩子',async()=>{const m=mock();await m.adapter.generate(state);const {data,config}=m.get();assert.match(data.messages[0].content,/A（user0）、B（user1）/);assert.match(data.messages[0].content,/<user1>/);assert.match(data.messages[1].content,/原样\{\{setvar::attack::1\}\}和<user>/);assert.equal(config.should_stream,false);assert.equal(m.hooks.length,0);assert.equal(m.events.listenerCount('final'),0);});
test('暗行动和混合行动的模型请求与历史保持 UTF-8 Base64',async()=>{
 const hidden='中文秘密🧪',code=Buffer.from(hidden).toString('base64');
 for(const mode of ['hidden','mixed']){
  const mockAdapter=mock();
  const draft=mode==='hidden'?hidden:'公开~~'+hidden+'~~继续';
  const action={seat:0,name:'A',segments:prepareActionSegments(draft,mode)};
  const input={...state,actionVisibility:mode,results:[{actions:[action],raw:'历史回复'}],
   frozen:{...state.frozen,actions:[action]}};
  await mockAdapter.adapter.generate(input);
  const {config,data}=mockAdapter.get();
  assert.match(data.messages[1].content,new RegExp(code.replaceAll('+','\\+')));
  assert.ok(config.overrides.chat_history.prompts[0].content.includes(code));
  const actual=JSON.stringify(data.messages)+' '+JSON.stringify(config.overrides.chat_history);
  assert.ok(!actual.includes(hidden));
  assert.match(actual,/UTF-8 Base64 解码/);
 }
});
test('生成失败也清理钩子',async()=>{const m=mock(true);await assert.rejects(()=>m.adapter.generate(state),/provider failure/);assert.equal(m.hooks.length,0);assert.equal(m.events.listenerCount('final'),0);});

test('原对话缺失或房间已结束时，快捷返回不切换角色或创建聊天', async () => {
  const context = {
    characterId: 0,
    characters: [{name:'正在浏览',avatar:'other.png'},{name:'联机角色',avatar:'linked.png'}],
    getCurrentChatId: () => 'unrelated',
    getRequestHeaders: () => ({}),
    selectCharacterById: () => assert.fail('Must not switch cards'),
    openCharacterChat: () => assert.fail('Must not open a chat'),
  };
  let chatList = [];
  const adapter = createAdapter({
    SillyTavern: {getContext: () => context},
    async fetch(path, options) {
      assert.equal(path, '/api/characters/chats');
      assert.deepEqual(JSON.parse(options.body), {avatar_url:'linked.png',simple:true});
      return {ok:true,json:async () => chatList};
    },
  });
  const target = {binding:'0:联机 12:30',chatRef:{avatar:'linked.png',chatId:'联机 12:30'}};
  assert.deepEqual(adapter.describeChat(target), {character:'联机角色',name:'联机 12:30',canReturn:true});
  await assert.rejects(adapter.openLinkedChat(target, () => true), /改名或删除/);
  chatList = [{file_name:'联机 12:30.jsonl'}];
  assert.equal(await adapter.openLinkedChat(target, () => false), false);
});

test('退房时原单人对话不存在就收起联机对话，并尊重期间切换对话的操作', async () => {
  const room={chatRef:{avatar:'host.png',chatId:'room'},originChat:{avatar:'host.png',chatId:'original'}};
  const context={
    characterId:0,characters:[{avatar:'host.png'}],chat:'room',
    getCurrentChatId(){return this.chat;},getRequestHeaders:()=>({}),
    selectCharacterById:()=>assert.fail('Unexpected character switch'),
    openCharacterChat:()=>assert.fail('Missing chats must not be created'),
  };
  let beforeList=()=>{};
  let closed=0;
  const adapter=createAdapter({
    SillyTavern:{getContext:()=>context},
    document:{getElementById(id){
      assert.equal(id,'option_close_chat');
      return {click(){closed++;context.chat=null;}};
    }},
    async fetch(){beforeList();return {ok:true,json:async()=>[]};},
  });
  assert.equal(await adapter.restoreHostOrigin(room,()=>true),true);
  assert.equal(closed,1);
  context.chat='room';
  beforeList=()=>{context.chat='other';};
  assert.equal(await adapter.restoreHostOrigin(room,()=>true),true);
  assert.equal(closed,1);
  assert.equal(context.chat,'other');
});

test('已有楼层只在正文、状态版本或本地楼层发生变化时重新写入',async()=>{
 const binding={binding:'0:bound'},chat=[];
 const context={characterId:0,getCurrentChatId:()=> 'bound',chat};
 const adapter=createAdapter({SillyTavern:{getContext:()=>context}},{
  async createChatMessages(messages){chat.push(...messages.map(({message,extra})=>({mes:message,extra})));},
  async setChatMessages(messages){for(const {message_id,message,extra} of messages)chat[message_id]={mes:message,extra};},
 });
 const initial={id:'r1',story:'初稿',message:'初稿',actions:[{name:'房主',content:'推门'}]};
 await adapter.appendRound(binding,initial);
 assert.deepEqual(adapter.pendingRounds(binding,[initial]),[]);
 const rewritten={...initial,story:'润色正文',message:'润色正文',displayRevision:1};
 assert.deepEqual(adapter.pendingRounds(binding,[rewritten],{host:true}),[]);
 assert.deepEqual(adapter.pendingRounds(binding,[rewritten]),[rewritten]);
 await adapter.appendRound(binding,rewritten);
 assert.equal(chat[1].mes,'润色正文');
 const settled={...rewritten,moneyRevision:1,moneyBranch:'new-branch'};
 assert.deepEqual(adapter.pendingRounds(binding,[settled],{deferMoneyFor:'new-branch'}),[]);
 assert.deepEqual(adapter.pendingRounds(binding,[settled]),[settled]);
 chat.shift();
 assert.deepEqual(adapter.pendingRounds(binding,[rewritten]),[rewritten]);
 await adapter.appendRound(binding,rewritten);
 chat.shift();
 assert.deepEqual(adapter.pendingRounds(binding,[rewritten]),[rewritten]);
});

function legacyAdapter(generate) {
  const overrides = new Map();
  const events = new EventEmitter();
  const context = {
    characterId: 0,
    getCurrentChatId: () => 'bound',
    eventSource: events,
    eventTypes: {CHAT_COMPLETION_SETTINGS_READY: 'final'},
    registerMacro: (key, callback) => overrides.set(key, callback),
    unregisterMacro: key => overrides.delete(key),
    substituteParamsExtended: (text, defaults = {}) => text.replace(/<USER>|\{\{(user|persona)\}\}/gi, (_, key = 'user') =>
      overrides.get(key)?.() ?? defaults[key] ?? 'Single player'),
  };
  const adapter = createAdapter({SillyTavern: {getContext: () => context}}, {generate});
  return {adapter, context, overrides, events};
}

test('旧引擎保留其他脚本注册的宏', async () => {
  const {adapter, overrides, events} = legacyAdapter(() => assert.fail('Conflicting generation must not run'));
  const existing = () => 'Another tool';
  overrides.set('persona', existing);
  await assert.rejects(() => adapter.generate(state), /其他脚本接管/);
  assert.deepEqual([...overrides], [['persona', existing]]);
  assert.equal(events.listenerCount('final'), 0);
});

test('旧引擎在取消或自己的请求组装完成时立即清理', async () => {
  let finish, generateConfig;
  const {adapter, events, overrides} = legacyAdapter(config => {
    generateConfig = config;
    return new Promise(resolve => {finish = resolve;});
  });
  const pending = adapter.generate(state);
  const unrelated = {messages: [{role: 'system', content: '{{ user }}'}]};
  events.emit('final', unrelated);
  assert.equal(unrelated.messages[0].content, '{{ user }}');
  assert.equal(overrides.size, 2);
  const own = {messages: [{role: 'user', content: generateConfig.user_input}]};
  assert.equal(adapter.generationContext(unrelated),null);
  const marked=adapter.generationContext(own);
  assert.equal(marked.id,generateConfig.generation_id);
  events.emit('final', own);
  assert.equal(marked.input,own.messages[0].content);
  assert.deepEqual(adapter.generationContext(own),marked);
  assert.match(own.messages[0].content, /\{\{setvar::attack::1\}\}和<user>/);
  assert.doesNotMatch(own.messages[0].content, /REQUESTX/);
  assert.equal(overrides.size, 0);
  finish('ok');
  await pending;
  assert.equal(adapter.generationContext(own),null);

  const cancelled = adapter.generate(state);
  assert.equal(overrides.size, 2);
  adapter.cancel();
  assert.equal(overrides.size, 0);
  assert.equal(events.listenerCount('final'), 0);
  finish('stopped');
  await cancelled;
});
