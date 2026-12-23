import {generationReply} from './context.mjs';
import {GenerationError} from './generation-errors.mjs';
import {tavernModules} from './tavern-modules.mjs';

// Use the parent's modules. Running Helper.generate here also schedules a
// future save of whichever chat happens to be current at that time.
export async function isolatedModules(host){
 if(!host.location||typeof host.Function!=='function')return null;
 let modules;
 try{
  modules=await tavernModules(host,'/script.js','/scripts/openai.js','/scripts/world-info.js',
   '/scripts/extensions/regex/engine.js','/scripts/authors-note.js','/scripts/chats.js');
 }catch{
  throw new GenerationError('酒馆模块加载失败','房主未能加载酒馆的生成模块。本轮尚未发送，行动已保留。');
 }
 const [tavern,openai,world,regex,notes,chats]=modules;
 if(!openai?.prepareOpenAIMessages||!openai.sendOpenAIRequest)return null;
 return {tavern,openai,world,regex,notes,chats};
}

// Tavern's background preview calls Generate(..., true), which clears the live
// world-info depth slots. Native sends defer it via is_send_press. Only defer
// this preview for isolated sends, without locking the composer or other UI.
export function deferPromptPreview(manager){
 const own=manager&&Object.getOwnPropertyDescriptor(manager,'tryGenerate');
 if(!own?.writable||typeof own.value!=='function')return;
 const run=own.value;
 let released=false,queued,resume;
 function preview(...args){
  if(released)return run.apply(this,args);
  return queued??=new Promise(resolve=>{resume=resolve;}).then(()=>run.apply(this,args));
 }
 manager.tryGenerate=preview;
 return ()=>{
  released=true;
  if(manager.tryGenerate===preview)manager.tryGenerate=run;
  resume?.();
 };
}

// The native prompt manager reads depth entries from the live object even
// when callers provide extensionPrompts. Restore only entries we still own.
function promptScope(c){
 const changes=new Map(),prompts=c.extensionPrompts;
 function project(key,set){
  const original=changes.has(key)?changes.get(key).original:prompts[key];
  set();
  changes.set(key,{original,owned:prompts[key]});
 }
 function release(){
  for(const [key,{original,owned}] of changes){
   if(prompts[key]!==owned)continue;
   if(original===undefined)delete prompts[key];
   else prompts[key]=original;
  }
  changes.clear();
 }
 return {project,release};
}

// Same order as the native prompt path: project the source floors, run
// prompt-only regex at their real depths, then format and budget messages.
export async function promptFloors({modules,c,input,history,protect}){
 const {regex,chats,openai}=modules;
 const rows=[...history,{is_user:true,name:c.name1,mes:input,extra:{}}];
 const requests=rows.map((row,index)=>({
  rawString:row.mes,
  placement:row.is_user?regex.regex_placement.USER_INPUT:regex.regex_placement.AI_OUTPUT,
  params:{isPrompt:true,depth:rows.length-index-1},
 }));
 const texts=regex.getRegexedStringBatchAsync?await regex.getRegexedStringBatchAsync(requests):
  requests.map(({rawString,placement,params})=>regex.getRegexedString(rawString,placement,params));
 const floors=await Promise.all(rows.map(async(row,index)=>{
  let mes=texts[index];
  const extra={...row.extra};
  if(chats?.appendFileContent&&extra.files?.length)mes=await chats.appendFileContent({...row,extra},mes);
  const titles=[extra,...(Array.isArray(extra.media)?extra.media:[])].filter(x=>x?.append_title&&x.title).map(x=>x.title);
  if(titles.length)mes+='\n\n'+titles.join('\n\n');
  return {...row,extra,mes:protect(mes),index};
 }));
 const messages=openai.setOpenAIMessages?openai.setOpenAIMessages(floors):
  floors.reverse().map(row=>({role:row.is_user?'user':'assistant',content:row.mes}));
 return {messages,user:texts.at(-1)};
}

async function assemble(options,check,scope){
 const {modules,c,request,persona,position,instruction,names}=options;
 const {tavern,openai,world,notes}=modules;
 const card=c.characters[c.characterId]?.data;
 const {description,personality,scenario,mesExamples,system,jailbreak,charDepthPrompt,creatorNotes}=tavern.getCharacterCardFields();
 const {messages,user}=await promptFloors(options);
 check();
 const {IN_CHAT,NONE}=tavern.extension_prompt_types;
 const set=(key,...args)=>scope.project(key,()=>c.setExtensionPrompt(key,...args));
 const depth=card?.extensions?.depth_prompt;
 const note=charDepthPrompt??tavern.baseChatReplace(depth?.prompt?.trim()||'');
 set('DEPTH_PROMPT',note||'',IN_CHAT,depth?.depth??4,!!c.extensionSettings?.note?.allowWIScan,
  tavern.getExtensionPromptRoleByName(depth?.role??'system'));
 // Do not reuse a previous generation's persona or world-info entries.
 for(const key of Object.keys(c.extensionPrompts)){
  if(key==='PERSONA_DESCRIPTION'||/^customDepthWI[-_]|^customWIOutlet_/.test(key))
   scope.project(key,()=>{delete c.extensionPrompts[key];});
 }
 const noteKey=notes.NOTE_MODULE_NAME??'2_floating_prompt';
 scope.project(noteKey,()=>notes.setFloatingPrompt());
 if(instruction)set(request.id,instruction,IN_CHAT,0,true);
 const scan=messages.filter(m=>m.role!=='system').map(m=>world.world_info_include_names
  ?(m.role==='user'?names:c.name2)+': '+m.content:m.content);
 const wi=await world.getWorldInfoPrompt(scan,(tavern.getMaxPromptTokens??tavern.getMaxContextSize)(),false,{
  trigger:'normal',personaDescription:persona,characterDescription:description,characterPersonality:personality,
  characterDepthPrompt:note,scenario,creatorNotes:creatorNotes??card?.creator_notes??'',
 });
 check();
 for(const entry of wi.worldInfoDepth??[]){
  set('customDepthWI_'+entry.depth+'_'+entry.role,entry.entries.join('\n'),IN_CHAT,entry.depth,false,entry.role);
 }
 for(const [key,entries] of Object.entries(wi.outletEntries??{}))set('customWIOutlet_'+key,entries.join('\n'),NONE,0);
 // Match addPersonaDescriptionExtensionPrompt, including the author's
 // note switch and the configured depth and role. No depth-zero fallback.
 const power=c.powerUserSettings;
 if(position===4)set('PERSONA_DESCRIPTION',persona,IN_CHAT,power.persona_description_depth,true,power.persona_description_role);
 if((position===2||position===3)&&notes.shouldWIAddPrompt){
  const note=c.extensionPrompts[noteKey],keys=notes.metadata_keys;
  const text=position===2?persona+'\n'+note.value:note.value+'\n'+persona;
  set(noteKey,text,c.chatMetadata[keys.position],c.chatMetadata[keys.depth],!!c.extensionSettings?.note?.allowWIScan,c.chatMetadata[keys.role]);
 }
 const examples=tavern.parseMesExamples(mesExamples||'');
 for(const row of wi.worldInfoExamples??[]){
  if(!row.content)continue;
  const add=tavern.parseMesExamples(tavern.baseChatReplace(row.content));
  if(row.position===world.wi_anchor_position.before)examples.unshift(...add);
  else examples.push(...add);
 }
 const [prompt]=await openai.prepareOpenAIMessages({
  type:'normal',name2:c.name2,charDescription:description,charPersonality:personality,scenario,
  systemPromptOverride:system,jailbreakPromptOverride:jailbreak,extensionPrompts:c.extensionPrompts,
  worldInfoBefore:wi.worldInfoBefore,worldInfoAfter:wi.worldInfoAfter,bias:tavern.getBiasStrings(user,'normal').promptBias,
  quietPrompt:'',quietImage:null,cyclePrompt:'',messages,messageExamples:openai.setOpenAIMessageExamples(examples),
 },false);
 check();
 request.input=user;
 return {prompt};
}

export async function sendIsolatedRound(options){
 const {host,c,modules,request,current,context}=options;
 const events=c.eventSource,types=c.eventTypes,scope=promptScope(c);
 const abort=new (host.AbortController??AbortController)(),signal=abort.signal;
 const command={automatic_trigger:!request.submitted||!!host.document?.getElementById('send_textarea')?.value,signal};
 const check=()=>{
  if(signal.aborted||!current())throw new DOMException('联机请求已取消','AbortError');
 };
 const stop=()=>{abort.abort();scope.release();};
 const cancel=id=>{
  if(typeof id==='string'&&id!==request.id)return;
  request.cancelAssembly();
  stop();
 };
 let superseded=false;
 const started=(_type,opts,dry)=>{
  if(!dry&&opts!==command){superseded=true;cancel();}
 };
 request.stop=()=>{
  if(signal.aborted)return;
  stop();
  const live=context();
  if(live?.chat===c.chat&&live?.chatMetadata===c.chatMetadata&&
    (live.getCurrentChatId?.()??live.chatId)===options.chatId){
   void events.emit(types.GENERATION_STOPPED,request.id);
  }
 };
 events.on(types.GENERATION_STOPPED,cancel);
 events.on(types.GENERATION_STARTED,started);
 try{
  check();
  await events.emit(types.GENERATION_STARTED,'normal',command,false);
  check();
  request.command=command;
  try{await events.emit(types.GENERATION_AFTER_COMMANDS,'normal',command,false);}
  finally{delete request.command;}
  check();
  if(request.submitted){
   if(c.chat.at(-1)!==request.submitted)throw Error('联机行动楼层已改变');
   options.input=request.submitted.mes;
  }
  const data=await assemble(options,check,scope);
  scope.release();
  request.prompt=data.prompt;
  await events.emit(types.GENERATE_AFTER_DATA,data,false);
  if(!Array.isArray(data.prompt)||!data.prompt.length)throw Error('联机行动组装后没有可发送的提示词。');
  check();
  request.prompt=data.prompt;
  // Native settings and request events remain on the normal preset path.
  // There is no sendTextareaMessage, temporary chat floor or shared save timer.
  let result;
  try{result=await modules.openai.sendOpenAIRequest('normal',data.prompt,signal);}
  catch(error){
   check();
   const body=await request.body;
   if(body)generationReply(body);
   throw error;
  }
  check();
  if(!request.sent)throw Error('酒馆未确认本轮联机请求');
  if(typeof result==='function'){
   // The lobby collector may already have consumed the stream, including
   // non-streaming replies returned by a streaming proxy.
   if(request.body)result=await request.body;
   else{
    let text='';
    for await(const frame of result()){check();text=frame.text;}
    result=text;
   }
  }
  check();
  const reply=modules.tavern.extractMessageFromData(result,'openai')||generationReply(result);
  // The caller that publishes a room turn owns its end notification. A
  // standalone request, or a failure before handoff, still ends here.
  if(options.publication){
   const integrity=c.chatMetadata?.integrity,metadata=c.chatMetadata;
   options.publication.end=()=>{
    const live=context();
    if(live?.chat!==c.chat||(live.getCurrentChatId?.()??live.chatId)!==options.chatId||
       (integrity?live.chatMetadata?.integrity!==integrity:live.chatMetadata!==metadata))return;
    return events.emit(types.GENERATION_ENDED,live.chat.length);
   };
  }
  return reply;
 }finally{
  scope.release();
  events.removeListener(types.GENERATION_STOPPED,cancel);
  events.removeListener(types.GENERATION_STARTED,started);
  delete request.stop;
  if(!options.publication?.end&&!superseded&&current())await events.emit(types.GENERATION_ENDED,context().chat.length);
 }
}
