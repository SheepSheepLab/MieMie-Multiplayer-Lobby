import test from 'node:test';
import assert from 'node:assert/strict';
import {roomPrompts} from '../src/status-prompts.mjs';
import {splitReply} from '../src/context.mjs';
import {roomHistory} from '../src/round-history.mjs';
import {promptFloors} from '../src/isolated-round.mjs';

const players=[0,2].map(seat=>({id:'p'+seat,seat,name:'甲'+seat,description:'旅人'}));
const status='<status>示例</status>';
const options={seats:[0,2],position:0,persona:'全体人设',live:()=>true};
const managerPrototype={
 preparePrompt(p){return {...p,content:p.content.replace('{{slot}}',status)};},
};

test('人设和状态模板在原位替换，预览不消费正式组装的提示，结束后恢复原方法',()=>{
 const manager=Object.create(managerPrototype);
 const prompts=roomPrompts(options);
 const release=prompts.install(manager);
 const persona={identifier:'personaDescription',content:'单人',role:'assistant',injection_depth:3};
 const template={identifier:'third-party',content:'前\n{{slot}}\n后',role:'user',injection_depth:2};
 assert.deepEqual(manager.preparePrompt(persona),{...persona,content:'全体人设'});
 const preview=manager.preparePrompt(template);
 const actual=manager.preparePrompt(template);
 assert.deepEqual(actual,preview);
 assert.equal(actual.role,template.role);
 assert.equal(actual.injection_depth,2);
 assert.ok(actual.content.endsWith('前\n<user0>'+status+'</user0>\n<user2>'+status+'</user2>\n后'));
 assert.equal(prompts.required([{content:[{type:'text',text:actual.content}]}]),true);
 assert.equal(prompts.required([{content:'没有模板'}, {content:status}]),false);
 assert.doesNotMatch(manager.preparePrompt({...template,identifier:'next'}).content,/共享剧情只输出一次/);
 assert.equal(template.content,'前\n{{slot}}\n后');
 assert.equal(persona.content,'单人');
 release();
 assert.equal(Object.hasOwn(manager,'preparePrompt'),false);
 assert.deepEqual(manager.preparePrompt(persona),persona);
});

test('旧聊天、人设、示例与角色卡里的状态不激活模板，换聊天不注入人设',()=>{
 let current=true;
 const manager=Object.create(managerPrototype),prompts=roomPrompts({...options,live:()=>current});
 const release=prompts.install(manager);
 const entries=['chatHistory-2','dialogueExamples','charDescription','charPersonality','scenario']
  .map(identifier=>({identifier,content:status}));
 const prepared=entries.map(p=>manager.preparePrompt(p));
 assert.deepEqual(prepared,entries);
 current=false;
 assert.equal(manager.preparePrompt({identifier:'personaDescription',content:'乙'}).content,'乙');
 assert.equal(manager.preparePrompt({identifier:'other',content:status}).content,status);
 assert.equal(prompts.required(prepared),false);
 release();
});

test('没有模板允许共享纯正文，意外返回隐私标签仍严格分席，破损标签不外发',()=>{
 const plain={requireStatus:false};
 const body='  <user1_profile>正文</user1_profile>\n<status_format>无</status_format> \n';
 assert.deepEqual(splitReply(body,players,plain).players.map(p=>p.message),[body,body]);
 for(const damaged of ['<status>隐私','<user2>秘密','<user0>'+status+'</user0>','</status>','<user2><status>秘密</status></user0>'])
  assert.throws(()=>splitReply(body+damaged,players,plain));
 const reply=body+'<user0>'+status+'</user0><user2><status>仅乙可见</status></user2>';
 assert.doesNotMatch(splitReply(reply,players,plain).players[0].message,/仅乙可见/);
 assert.throws(()=>splitReply(body,players));
});

function historyFixture(){
 const results=[1,2].map(i=>{
  const raw='故事'+i+'<user0><status>甲'+i+'</status></user0><user2><status>乙'+i+'</status></user2><memory_log>摘要'+i+'</memory_log>';
  return {id:'r'+i,raw,...splitReply(raw,players)};
 });
 const chat=results.flatMap(r=>[
  {is_user:true,mes:'行动'+r.id,extra:{miemie_lobby_action:r.id}},
  {is_system:true,mes:'本地通知'},
  {is_user:false,mes:r.players[0].message,extra:{miemie_lobby_result:r.id}},
 ]);
 return {state:{results},chat};
}

for(const batch of [false,true])test('按楼层还原后再走宿主正则，旧轮仅摘要、近轮一次完整状态 '+(batch?'批量':'逐条'),async()=>{
 const {state,chat}=historyFixture(),before=structuredClone(chat),calls=[];
 function apply(rawString,placement,params){
  calls.push({rawString,placement,...params});
  return placement===2&&params.isPrompt&&params.depth>=2?rawString.match(/<memory_log>(.*?)<\/memory_log>/)[1]:rawString;
 }
 const regex={regex_placement:{AI_OUTPUT:2,USER_INPUT:1}};
 if(batch)regex.getRegexedStringBatchAsync=async rows=>rows.map(x=>apply(x.rawString,x.placement,x.params));
 else regex.getRegexedString=apply;
 const {messages}=await promptFloors({modules:{regex,openai:{setOpenAIMessages:rows=>rows.map(r=>r.mes)}},
  history:roomHistory(state,chat),input:'本轮',c:{name1:'甲'},protect:x=>x});
 assert.deepEqual(calls.map(r=>r.depth),[4,3,2,1,0]);
 assert.equal(calls[1].rawString,state.results[0].raw);
 assert.deepEqual(messages,['行动r1','摘要1','行动r2',state.results[1].raw,'本轮']);
 assert.deepEqual(chat,before);
});

test('重 Roll 排除当前整对楼层，保留房主编辑及原位的其他席状态，不回写聊天',()=>{
 const {state,chat}=historyFixture();
 state.generationKind='reroll';
 chat[2].mes='已润色<status>更新</status>结束';
 assert.deepEqual(roomHistory(state,chat).map(row=>row.mes),[
  '行动r1','已润色<user0><status>更新</status></user0>\n<user2><status>乙1</status></user2>结束',
 ]);
 chat[2].mes='玩家删除了状态';
 assert.equal(roomHistory(state,chat)[1].mes,chat[2].mes);
});
