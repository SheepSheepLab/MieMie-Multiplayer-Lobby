import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createAdapter} from '../src/adapter.mjs';
import {Controller} from '../src/controller.mjs';
import {prepareActionSegments} from '../src/action-segments.mjs';
import {publicActionInput} from '../src/round-history.mjs';

function fixture({reroll=false,stream=false,blocked,afterData,managed}={}){
 const events=new EventEmitter(),types=Object.fromEntries(['GENERATION_STARTED','GENERATION_AFTER_COMMANDS','GENERATION_STOPPED',
  'GENERATION_ENDED','GENERATE_AFTER_DATA','CHAT_COMPLETION_SETTINGS_READY','CHAT_CHANGED','MESSAGE_SENT','MESSAGE_RECEIVED',
  'USER_MESSAGE_RENDERED','CHARACTER_MESSAGE_RENDERED'].map(key=>[key,key]));
 events.makeFirst=events.prependListener;
 events.makeLast=events.on;
 const state={chatRef:{avatar:'case.png',chatId:'room'},id:'r',attemptId:'a',baseHistory:[{role:'assistant',content:'开始'}],
  frozen:{players:[{id:'p',seat:0,name:'甲',description:'甲资料'},{id:'q',seat:1,name:'乙',description:'乙资料'}],
   actions:[{seat:0,name:'甲',content:'锁定的行动'},{seat:1,name:'乙',content:'<user> {{setvar::x::0}}'}]},
  results:[],generationKind:reroll?'reroll':'normal'};
 if(reroll)state.results=[{id:'old',actions:state.frozen.actions,story:'禁止送出历史旧回复',message:'禁止送出历史旧回复'}];
 const trace=[],sent=[],hooks=[],prompts={customDepthWI_1_0:{value:'旧深度'},PERSONA_DESCRIPTION:{value:'单人资料'},
  '2_floating_prompt':{value:'旧注释'},'third-party':{value:'其他扩展'}};
 const original=structuredClone(prompts);
 let chatId='room';
 const composer={value:'私有草稿'};
 const chat=[{mes:'原始开场白'}],metadata={integrity:'room-1',miemie_room_id:'r'};
 const c={getCurrentChatId:()=>chatId,mainApi:'openai',characterId:0,characters:[{avatar:'case.png',data:{}}],
  name1:'房主',name2:'旁白',eventTypes:types,eventSource:events,chat,chatMetadata:metadata,
  powerUserSettings:{experimental_macro_engine:true},macros:{engine:{
   addPreProcessor(fn){hooks.push(fn);},removePreProcessor(fn){hooks.splice(hooks.indexOf(fn),1);}}},
  extensionPrompts:prompts,setExtensionPrompt(key,value,position,depth,scan,role){prompts[key]={value,position,depth,scan,role};},
  substituteParams:s=>s,addOneMessage(row){trace.push('render '+row.mes);},
  updateMessageBlock(i,row){trace.push('update '+i+' '+row.mes);},async saveChat(){trace.push('saved '+chat.length);}};
 for(const type of Object.keys(types))events.on(type,()=>trace.push(type));
 const tavern={getCharacterCardFields:()=>({description:'角色',scenario:'车站',system:'规则',jailbreak:'后置',mesExamples:'例句',charDepthPrompt:'角色深度'}),
  extension_prompt_types:{IN_CHAT:1,NONE:-1},getExtensionPromptRoleByName:()=>0,getMaxContextSize:()=>4096,
  parseMesExamples:x=>[x],baseChatReplace:x=>x,getBiasStrings:()=>({promptBias:'偏好'}),extractMessageFromData:r=>r?.choices?.[0]?.message?.content,
  sendTextareaMessage:()=>assert.fail('private composer was submitted'),chat,chat_metadata:metadata,saveChat:c.saveChat};
 const ai={promptManager:{preparePrompt:p=>({...p})},oai_settings:{stream_openai:stream},setOpenAIMessageExamples:x=>x,
  async prepareOpenAIMessages(payload,dry){
   assert.equal(dry,false);
   assert.equal(payload.scenario,'车站');
   assert.equal(payload.worldInfoBefore,'前置世界书');
   assert.equal(payload.worldInfoAfter,'后置世界书');
   assert.equal(payload.extensionPrompts.customDepthWI_1_0.value,'本轮深度');
   assert.equal(payload.extensionPrompts.DEPTH_PROMPT.value,'角色深度');
   assert.deepEqual(payload.messageExamples,['前例','例句','后例']);
   const directive=Object.entries(prompts).find(([k])=>k.startsWith('miemie-lobby-'))?.[1].value;
   assert.equal(directive,undefined,'不再把人设重复放到 D0');
   const slot={identifier:'personaDescription',role:'system',content:'原始单人资料'};
   const persona=ai.promptManager.preparePrompt(slot);
   assert.ok(persona.content.includes('甲资料')&&persona.content.includes('乙资料'));
   assert.equal(slot.content,'原始单人资料');
   return [[persona,...payload.messages.reverse()]];
  },
  async sendOpenAIRequest(type,messages,signal){
   assert.deepEqual(prompts,original);
   const payload={type,messages:messages.filter(m=>m&&typeof m==='object'),stream};
   events.emit(types.CHAT_COMPLETION_SETTINGS_READY,payload);
   const res=await host.fetch('/api/backends/chat-completions/generate',{body:JSON.stringify(payload),signal});
   if(stream)return async function*(){throw Error('double stream consumption');};
   return res.json();
  }};
 const world={wi_anchor_position:{before:0},world_info_include_names:true,async getWorldInfoPrompt(lines,size,dry,fields){
  assert.equal(size,4096);assert.equal(dry,false);
  assert.match(lines[0],/锁定的行动/);assert.match(lines[1],/原始开场白/);assert.match(fields.personaDescription,/乙资料/);
  if(blocked?.world)await blocked.world();
  return {worldInfoDepth:[{depth:1,role:0,entries:['本轮深度']}],worldInfoBefore:'前置世界书',worldInfoAfter:'后置世界书',
   worldInfoExamples:[{content:'前例',position:0},{content:'后例',position:1}]};
 }};
 const regex={regex_placement:{USER_INPUT:1},getRegexedString:s=>s};
 const notes={setFloatingPrompt(){prompts['2_floating_prompt']={value:'本轮注释'};}};
 const host={location:new URL('http://localhost'),document:{getElementById:()=>composer},SillyTavern:{getContext:()=>c},
  Function:()=>async url=>({
   'http://localhost/script.js':tavern,
   'http://localhost/scripts/openai.js':ai,
   'http://localhost/scripts/chats.js':{hasPendingFileAttachment:()=>true},
   'http://localhost/scripts/world-info.js':world,
   'http://localhost/scripts/extensions/regex/engine.js':regex,
   'http://localhost/scripts/authors-note.js':notes,
  })[url],
  async fetch(_,opt){
   sent.push(JSON.parse(opt.body));
   if(blocked?.wire)await blocked.wire(opt.signal);
   if(stream)return new Response('data: {"choices":[{"delta":{"content":"原生回复"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
   return Response.json({choices:[{message:{content:'原生回复'}}]});
  }};
 const forbidden=()=>assert.fail('Helper must not schedule delayed saves');
 const helper={generate:forbidden,setChatMessages:forbidden,createChatMessages:forbidden,deleteChatMessages:forbidden,stopGenerationById:forbidden};
 if(managed){
  host.__TAURITAVERN__={api:{chatSurface:{isManagedOwnershipRequired:()=>true}}};
  helper.setChatMessages=async rows=>{
   for(const {message_id:i,message,extra} of rows){
    Object.assign(chat[i],{mes:message,extra});
    if(managed==='native')events.emit(types.CHARACTER_MESSAGE_RENDERED,i,'normal');
   }
  };
  helper.createChatMessages=async rows=>{
   for(const {message,extra,role} of rows){
    chat.push({is_user:role==='user',mes:message,extra});
    if(role==='assistant'&&managed==='native')events.emit(types.CHARACTER_MESSAGE_RENDERED,chat.length-1,'normal');
   }
  };
 }
 const adapter=createAdapter(host,helper);
 if(afterData)events.on(types.GENERATE_AFTER_DATA,afterData);
 return {adapter,state,c,events,host,chat,trace,types,sent,composer,hooks,prompts,original,manager:ai.promptManager,
  change(){chatId='other';events.emit(types.CHAT_CHANGED);}};
}

test('模块不可用时保留本轮与私人草稿，诊断标明加载步骤，不复制网址或正文',async()=>{
 const f=fixture(),loader=f.host.Function;
 const privateUrl='https://private.invalid/SECRET';
 f.host.Function=()=>async()=>{throw new TypeError('Module name, '+privateUrl+' does not resolve to a valid URL.');};
 const notices=[],room={state:{...f.state,phase:'generating',round:1},
  fail(id,message){notices.push([id,message]);}};
 const c=new Controller({},f.adapter);
 Object.assign(c,{room,closed:false,refreshHostChat(){},broadcast(){}});
 await c.generateAttempt(room,f.state.attemptId);
 assert.equal(notices.length,1);
 assert.match(notices[0][1],/生成模块.*尚未发送/);
 const [report]=c.diagnostics;
 assert.equal(report.提示类别,'酒馆模块加载失败');
 assert.equal(report.生成步骤,'加载酒馆生成模块');
 assert.equal(report.环境.客户端,'酒馆');
 assert.equal(report.请求,null);
 assert.equal(report.大厅收到的正文,null);
 assert.doesNotMatch(JSON.stringify([notices,report]),/SECRET|私有草稿|甲资料|锁定的行动|private\.invalid/);
 assert.equal(f.sent.length,0);assert.equal(f.composer.value,'私有草稿');
 assert.equal(f.chat.length,1);assert.equal(f.hooks.length,0);
 assert.deepEqual(f.prompts,f.original);
 f.host.Function=loader;
 assert.equal(await f.adapter.generate(f.state),'原生回复');
 assert.equal(f.sent.length,1);
});

for(const stream of [false,true])for(const reroll of [false,true]){
 test('独立生成只提交锁定行动，保留原生提示与私人输入 '+JSON.stringify({stream,reroll}),async()=>{
  const f=fixture({stream,reroll});
  const reply=await f.adapter.generate(f.state);
  assert.equal(reply,'原生回复');
  assert.equal(f.sent.length,1);assert.equal(f.sent[0].stream,stream);
  const body=JSON.stringify(f.sent);
  assert.match(body,/锁定的行动/);assert.match(body,/\{\{setvar::x::0\}\}/);
  assert.doesNotMatch(body,/私有草稿|REQUESTX|禁止送出历史旧回复|旧深度/);
  assert.equal(f.composer.value,'私有草稿');assert.equal(f.chat.length,1);
  assert.deepEqual(f.trace,['GENERATION_STARTED','GENERATION_AFTER_COMMANDS','GENERATE_AFTER_DATA','CHAT_COMPLETION_SETTINGS_READY','GENERATION_ENDED']);
  assert.deepEqual(f.prompts,f.original);assert.equal(f.hooks.length,0);
 });
}

test('独立组装期间合并后台预览，恢复深度条目后立即执行，不等模型回包',async()=>{
 const reading=Promise.withResolvers(),book=Promise.withResolvers(),sent=Promise.withResolvers(),wire=Promise.withResolvers();
 const f=fixture({blocked:{world(){reading.resolve();return book.promise;},wire(){sent.resolve();return wire.promise;}}});
 let previews=0;
 const preview=f.manager.tryGenerate=async function(){
  assert.equal(this,f.manager);
  assert.deepEqual(f.prompts,f.original);
  assert.equal(f.hooks.length,0);
  return ++previews;
 };
 const job=f.adapter.generate(f.state);
 await reading.promise;
 const first=f.manager.tryGenerate(),second=f.manager.tryGenerate();
 assert.equal(previews,0);
 assert.equal(f.composer.value,'私有草稿');
 book.resolve();await sent.promise;
 assert.equal(f.manager.tryGenerate,preview);
 assert.deepEqual(await Promise.all([first,second]),[1,1]);
 assert.equal(f.sent.length,1);
 wire.resolve();
 assert.equal(await job,'原生回复');
 assert.equal(previews,1);
});

test('等待世界书期间切聊只清本轮，第三方后写内容不回滚，不发请求',async()=>{
 const held=Promise.withResolvers(),ready=Promise.withResolvers();
 const f=fixture({blocked:{world(){ready.resolve();return held.promise;}}});
 const preview=f.manager.tryGenerate=async()=>f.hooks.length;
 const job=f.adapter.generate(f.state);await ready.promise;
 const pending=f.manager.tryGenerate();
 f.prompts['2_floating_prompt']={value:'其他任务'};
 f.change();
 assert.equal(f.manager.tryGenerate,preview);
 assert.equal(await pending,0);
 assert.deepEqual(f.prompts,{...f.original,'2_floating_prompt':{value:'其他任务'}});
 assert.equal(f.hooks.length,0);
 held.resolve();await assert.rejects(job,/取消/);
 assert.equal(f.sent.length,0);
});

for(const stop of ['native','lobby','switch']){
 test('独立生成在途停止、晚到响应不进当前聊天 '+stop,async()=>{
  const held=Promise.withResolvers(),ready=Promise.withResolvers();
  const f=fixture({blocked:{wire(signal){ready.resolve(signal);return held.promise;}}});
  const task=f.adapter.generate(f.state);const signal=await ready.promise;
  f.events.emit(f.types.GENERATION_STOPPED,'unrelated');
  assert.equal(signal.aborted,false);
  if(stop==='switch')f.change();
  else if(stop==='native')f.events.emit(f.types.GENERATION_STOPPED);
  else f.adapter.cancel();
  assert.equal(signal.aborted,true);held.resolve();
  await assert.rejects(task,/取消/);
  assert.equal(f.sent.length,1);assert.equal(f.chat.length,1);assert.deepEqual(f.prompts,f.original);
  assert.equal(f.events.listenerCount(f.types.CHAT_CHANGED),1);
 });
}

test('独立生成缺失当前轮输入不向模型发无关请求，不走助手重发',async()=>{
 const f=fixture({afterData:data=>{data.prompt=[];}});
 await assert.rejects(f.adapter.generate(f.state),/联机行动/);
 assert.equal(f.sent.length,0);assert.equal(f.hooks.length,0);assert.deepEqual(f.prompts,f.original);
});

test('独立生成行动与回复合并一次原生保存，重抽在原楼层覆盖，不调用助手定时保存',async()=>{
 const f=fixture();
 const result={id:'r1',actions:f.state.frozen.actions,message:'第一版'};
 assert.ok(await f.adapter.appendRound(f.state,result,{host:true}));
 assert.equal(f.chat.length,3);assert.equal(f.chat[2].mes,'第一版');
 assert.equal(f.trace.filter(s=>s==='saved 3').length,1);
 assert.equal(f.trace.filter(s=>s==='MESSAGE_SENT').length,1);
 assert.equal(f.trace.filter(s=>s==='MESSAGE_RECEIVED').length,1);
 assert.ok(await f.adapter.appendRound(f.state,result,{host:true}));
 assert.equal(f.trace.filter(s=>s==='saved 3').length,1);
 assert.ok(await f.adapter.appendRound(f.state,{...result,message:'重抽',variant:1},{host:true}));
 assert.equal(f.chat.length,3);assert.equal(f.chat[2].mes,'重抽');
 assert.equal(f.trace.filter(s=>s==='saved 3').length,2);
 assert.equal(f.composer.value,'私有草稿');
});

test('重连补回多轮只保存一次，后续同步不重复写，切聊不写入新会话',async()=>{
 const {Controller}=await import('../src/controller.mjs');
 for(const leave of [false,true]){
  const f=fixture(),results=Array.from({length:12},(_,n)=>({id:'round'+n,actions:f.state.frozen.actions,message:'第'+n+'轮'}));
  const player={mode:'guest',view:{id:'r',map:{},results},mapSync:{state:'ready'},adapter:f.adapter,
   chatBinding:()=>f.state,emit(){}};
  if(leave)f.events.once(f.types.CHARACTER_MESSAGE_RENDERED,()=>f.change());
  await Controller.prototype.syncTranscript.call(player);
  assert.equal(player.transcriptError,undefined);
  assert.equal(f.trace.filter(s=>s.startsWith('saved')).length,leave?0:1);
  if(!leave){
   assert.equal(f.chat.length,25);assert.ok(f.trace.includes('saved 25'));
   await Controller.prototype.syncTranscript.call(player);
   assert.equal(f.trace.filter(s=>s.startsWith('saved')).length,1);
  }
 }
});

for(const reroll of [false,true])test('房主独立生成仅向对应的新回复报告一次生成类型 '+(reroll?'重抽':'新回合'),async()=>{
 const f=fixture({reroll});
 const events=[];
 f.events.on(f.types.CHARACTER_MESSAGE_RENDERED,(index,type)=>events.push([index,type]));
 const prior={id:'old',variant:0,message:'旧回复',actions:f.state.frozen.actions};
 if(reroll)await f.adapter.appendRound(f.state,prior,{host:true});
 const raw=await f.adapter.generate(f.state);
 const result={...prior,id:reroll?prior.id:f.state.attemptId,variant:reroll?1:0,message:raw};
 await f.adapter.appendRound(f.state,{...prior,id:'history'},{host:true});
 await f.adapter.appendRound(f.state,result,{host:true});
 await f.adapter.appendRound(f.state,result,{host:true});
 await f.adapter.appendRound(f.state,{...result,moneyRevision:1},{host:true});
 const index=reroll?2:4;
 assert.equal(f.chat[index].mes,raw);
 assert.deepEqual(events.filter(([,type])=>type),[[index,'normal']]);
 assert.equal(f.trace.filter(x=>x==='GENERATION_STARTED').length,1);
 assert.equal(f.trace.filter(x=>x==='GENERATION_ENDED').length,1);
 assert.equal(f.sent.length,1);
 assert.equal(f.composer.value,'私有草稿');
});

test('生成时启动的同步在本轮失败后只回收一次临时行，保留待确认存档和已发布结果',async()=>{
 const results=[{id:'saved'}],calls=[];
 const player={
  mode:'host',branchFloors:[],view:{id:'r',map:{},results,phase:'generating'},
  chatBinding:()=>({nativePrepared:{result:{id:'pending'}}}),emit(){},
  syncTranscript:Controller.prototype.syncTranscript,
  adapter:{matchesChat:()=>true,pendingRounds:()=>[],
   async discardNativeRound(_binding,keep){calls.push([...keep]);}},
 };
 const start=player.syncTranscript();
 player.view={...player.view,phase:'error'};
 await Promise.all([start,player.syncTranscript(true)]);
 assert.deepEqual(calls,[['saved','pending']]);
 assert.equal(player.transcriptTask,null);
 assert.equal(player.transcriptError,undefined);
});

test('联机行动只向本次房主生成事件提供公开段，不暴露草稿或编码，复制的参数无效',async()=>{
 const f=fixture();
 const actions=f.state.frozen.actions;
 actions[1]={seat:1,name:'乙',segments:prepareActionSegments('前段~~密文~~后段','mixed')};
 const visible='甲：锁定的行动\n\n乙：前段\n后段';
 assert.equal(publicActionInput(actions),visible);
 assert.equal(publicActionInput([{name:'甲',segments:prepareActionSegments('密文','hidden')},{name:'乙',skip:true}]),'');
 let command,proof,send;
 f.events.on(f.types.GENERATION_AFTER_COMMANDS,(_type,opts)=>{
  command=opts;
  proof=f.adapter.generationContext(opts);
  assert.deepEqual(proof,{id:proof.id,input:visible});
  assert.equal(f.adapter.generationContext({...opts}),null);
  proof.input='私有草稿';
  assert.equal(f.adapter.generationContext(opts).input,visible);
 });
 f.events.on(f.types.GENERATE_AFTER_DATA,()=>assert.equal(f.adapter.generationContext(command),null));
 f.events.on(f.types.CHAT_COMPLETION_SETTINGS_READY,payload=>{send=f.adapter.generationContext(payload);});
 await f.adapter.generate(f.state);
 assert.ok(command.automatic_trigger);
 assert.equal(send.id,proof.id);
 assert.ok(!JSON.stringify(f.sent).includes('私有草稿'));
 assert.equal(f.adapter.generationContext(command),null);
});

test('独立请求的结束事件跟随本轮落层，收尾时已切聊不通知新对话',async()=>{
 for(const leave of [false,true]){
  const f=fixture(),publication={},order=[];
  f.events.on(f.types.MESSAGE_RECEIVED,(i,kind)=>{
   order.push([kind,i]);
   f.chat[i].extra.extensionSavedBeforeRender=true;
  });
  f.events.on(f.types.GENERATION_ENDED,n=>order.push(['ended',n,f.chat.at(-1).mes]));
  const message=await f.adapter.generate(f.state,undefined,undefined,undefined,{},publication);
  assert.deepEqual(order,[]);
  if(leave)f.change();
  else await f.adapter.appendRound(f.state,{id:'a',actions:f.state.frozen.actions,message},{host:true});
  await publication.end();
  assert.deepEqual(order,leave?[]:[['normal',2],['ended',3,message]]);
  if(!leave){
   assert.equal(f.chat.at(-1).extra.extensionSavedBeforeRender,true);
   assert.ok(f.trace.indexOf('MESSAGE_RECEIVED')<f.trace.indexOf('saved 3'));
   assert.ok(f.trace.indexOf('saved 3')<f.trace.indexOf('GENERATION_ENDED'));
  }
 }
});

test('同一版保留扩展记录，重生成使用独立回复对象，旧异步写回不污染新版本',async()=>{
 for(const managed of [false,'helper','native']){
  const f=fixture({reroll:true,managed});
  const previous={id:'old',variant:0,message:'前一版',actions:f.state.frozen.actions};
  const append=patch=>f.adapter.appendRound(f.state,{...previous,...patch},{host:true});
  await append({});
  const old=f.chat[2];
  old.extensionState={round:'旧版'};
  old.extra.extensionState={round:'旧版'};
  old.swipes=['前一版'];
  old.force_avatar='avatar';
  await append({moneyRevision:1});
  assert.equal(old,f.chat[2]);
  assert.equal(old.extra.extensionState.round,'旧版');
  const message=await f.adapter.generate(f.state);
  await append({variant:1,message});
  const next=f.chat[2];
  assert.notEqual(next,old);
  assert.equal(next.force_avatar,'avatar');
  assert.equal(next.swipes,undefined);
  assert.equal(next.mes,message);
  old.extensionState.round=old.extra.extensionState.round='迟到';
  assert.equal(next.extensionState,undefined);
  assert.equal(next.extra.extensionState,undefined);
  next.extra.extensionState='新版';
  await append({variant:1,message});
  assert.equal(f.chat[2].extra.extensionState,'新版');
  assert.equal(f.chat.length,3);
 }
});

test('来宾重放及房主已失效的独立生成不触发扩展自动执行',async()=>{
 for(const which of ['guest','stale','other-file']){
  const f=fixture(),events=[];
  f.events.on(f.types.CHARACTER_MESSAGE_RENDERED,(_index,type)=>events.push(type));
  const message=await f.adapter.generate(f.state);
  const result={id:f.state.attemptId,message,actions:f.state.frozen.actions};
  if(which==='stale')f.state.attemptId='another-attempt';
  if(which==='other-file')f.host.SillyTavern.getContext().chatMetadata.integrity='new-proof';
  await f.adapter.appendRound(f.state,result,{host:which!=='guest'});
  assert.deepEqual(events,[undefined]);
 }
});


test('受管聊天助手只刷新界面时补一次渲染通知，助手已发时不重复',async()=>{
 for(const managed of ['native','silent'])for(const reroll of [false,true]){
  const f=fixture({reroll,managed});
  const prior={id:'old',variant:0,message:'旧回复',actions:f.state.frozen.actions};
  if(reroll)await f.adapter.appendRound(f.state,prior,{host:true});
  const events=[];
  const type=f.types.CHARACTER_MESSAGE_RENDERED;
  f.events.on(type,(i,kind)=>events.push([i,kind]));
  const initial=f.events.listeners(type);
  const message=await f.adapter.generate(f.state);
  const result={...prior,id:reroll?'old':f.state.attemptId,variant:reroll?1:0,message};
  await f.adapter.appendRound(f.state,result,{host:true});
  await f.adapter.appendRound(f.state,result,{host:true});
  assert.deepEqual(f.events.listeners(type),initial);
  assert.equal(f.chat[2].mes,message);
  assert.deepEqual(events,[[2,'normal']]);
 }
});
