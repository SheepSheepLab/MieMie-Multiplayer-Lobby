import {chromium,webkit} from 'playwright';import {PeerServer} from 'peer';import {createServer} from 'node:http';import {readFile,mkdir,writeFile} from 'node:fs/promises';import {build} from 'esbuild';import assert from 'node:assert/strict';
await mkdir('test-results/session-ui/raw',{recursive:true});await build({entryPoints:['tests/browser-entry.mjs'],bundle:true,outfile:'test-results/harness.js'});
let signaling;PeerServer({host:'127.0.0.1',port:18793,path:'/'},s=>signaling=s);
const server=createServer(async(req,res)=>{
 // The test host supplies Tavern Helper and no native prompt builder.
 // Imported Tavern modules must be valid JavaScript, not the page shell.
 if(req.url==='/script.js'||req.url.startsWith('/scripts/')){
  res.writeHead(200,{'Content-Type':'text/javascript'});
  res.end('export {};');
  return;
 }
 res.setHeader('Content-Type',req.url.endsWith('.js')?'application/javascript':'text/html');res.end(req.url==='/lobby.js'?await readFile('dist/lobby.js'):req.url==='/harness.js'?await readFile('test-results/harness.js'):'<!doctype html><meta charset="utf-8"><title>咩咩联机 · 独立测试</title><body style="margin:0;min-height:100vh;background:radial-gradient(ellipse at 35% 10%,#233c48,#0a151f 75%);font:14px system-ui;color:#637e8b"><div style="position:absolute;left:28px;top:25px;letter-spacing:3px">MIEMIE / PLAYTEST</div><div style="position:absolute;left:28px;bottom:35px;font-size:11px">独立测试场景 · 模拟 AI 回复</div><script src="/harness.js"></script></body>');});await new Promise(r=>server.listen(18792,'127.0.0.1',r));
const engine=process.env.MIEMIE_UI_BROWSER==='webkit'?webkit:chromium;
const browser=await engine.launch();const errors=[],events=[];const start=Date.now();const stamp=text=>events.push({at:(Date.now()-start)/1000,text});const pause=ms=>new Promise(r=>setTimeout(r,ms));
const config={host:'127.0.0.1',port:18793,path:'/',secure:false,config:{iceServers:[]}};
// Keep every participant (including the mobile control) on this test server.
async function localContext(options){
 const ctx=await browser.newContext(options);
 await ctx.route(/^https?:/,route=>{
   const url=new URL(route.request().url());
   if(url.hostname==='127.0.0.1'&&[18792,config.port].includes(Number(url.port)))return route.continue();
   errors.push('Unexpected HTTP target in isolated session');
   return route.abort();
 });
 await ctx.addInitScript(({host,port})=>{
   window.WebSocket=new Proxy(window.WebSocket,{construct(target,args,newTarget){
     const u=new URL(args[0],location.href);
     if(u.hostname!==host||Number(u.port)!==port)throw new DOMException('Blocked nonfixture socket','SecurityError');
     return Reflect.construct(target,args,newTarget);
   }});
 },{host:config.host,port:config.port});
 return ctx;
}
let turn;
if(process.env.MIEMIE_TEST_TURN_MODULE){
 const {default:Turn}=await import(process.env.MIEMIE_TEST_TURN_MODULE);
 const username='fixture',credential=crypto.randomUUID();
 turn=new Turn({listeningPort:18794,listeningIps:['127.0.0.1'],relayIps:['127.0.0.1'],authMech:'long-term',credentials:{[username]:credential},debugLevel:'NONE'});
 turn.start();
 config.config={iceTransportPolicy:'relay',iceServers:[{urls:'turn:127.0.0.1:18794?transport=udp',username,credential}]};
}
const testMoney=process.env.MIEMIE_TEST_RP_MONEY==='1';
async function setup(name,description){const ctx=await localContext({viewport:{width:650,height:930},recordVideo:{dir:'test-results/session-ui/raw',size:{width:650,height:930}}});const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());await p.goto('http://127.0.0.1:18792');await p.evaluate(({name,description})=>{const listeners=new Map(),hooks=[];const c={name1:name,characterId:0,mainApi:'openai',getCurrentChatId:()=> 'video-fixture',chat:[],powerUserSettings:{experimental_macro_engine:true,persona_description:description,personas:{'fixture.png':name},persona_descriptions:{'fixture.png':{description}}},eventTypes:{CHAT_COMPLETION_SETTINGS_READY:'final'},eventSource:{on:(k,f)=>listeners.set(k,f),removeListener:k=>listeners.delete(k)},macros:{engine:{addPreProcessor:f=>hooks.push(f),removePreProcessor:f=>hooks.splice(hooks.indexOf(f),1)}}};window.SillyTavern={getContext:()=>c};window.TavernHelper={stopGenerationById:()=>true,async generate(){await new Promise(r=>setTimeout(r,1200));return '雨声敲打旧车站的玻璃。星野在时刻表背面找到一行被涂掉的车次；凛察觉到入口残留的魔力。白夜为旅客包扎，鸦发现通往地下的门锁刚刚被动过。\n\n末班车抵达前，你们还有一次调查的机会。\n'+['星野','凛','白夜','鸦'].map((n,i)=>`<user${i}><status>姓名：${n}\n位置：旧车站\n物品：${['银色怀表、车次线索','结界符','急救箱','密码纸条'][i]}\n状态：${['专注','警觉','正在救治','观察'][i]}</status></user${i}>`).join('\n');}};},{name,description});await p.evaluate(()=>{
  const frame=document.createElement('div');
  frame.style.cssText='position:fixed;bottom:18px;left:12px;right:12px';
  frame.innerHTML='<div id="send_form"><textarea id="send_textarea"></textarea></div>';
  document.body.append(frame);
  const ST=SillyTavern.getContext();
  const cards=new Map([['fixture.png',{spec:'chara_card_v2',spec_version:'2.0',data:{name:'旧车站',extensions:{}}}]]);
  const chats=new Map();
  let activeChat='video-fixture';
  async function loadCards(){ST.characters=[...cards].map(([avatar,{data}])=>({avatar,name:data.name,data}));}
  Object.assign(ST,{
    getRequestHeaders:()=>({'Content-Type':'application/json'}),
    getCurrentChatId:()=>activeChat,
    getCharacters:loadCards,
    selectCharacterById:async id=>{ST.characterId=id;},
    openCharacterChat:async id=>{
      activeChat=id;
      const [header,...messages]=chats.get(ST.characters[ST.characterId]?.avatar+':'+id)??[];
      ST.chat.splice(0,ST.chat.length,...structuredClone(messages));
      ST.chatMetadata=structuredClone(header?.chat_metadata??{});
    },
    updateMessageBlock(){},
  });
  void loadCards();
  Object.assign(TavernHelper,{
    getCharWorldbookNames:()=>({primary:null,additional:[]}),
    getChatWorldbookName:()=>null,
    getWorldbookNames:()=>[],
    createWorldbook:async()=>true,
    rebindCharWorldbooks:async()=>{},
    rebindChatWorldbook:async()=>{},
    createChatMessages:async messages=>{
      ST.chat.push(...messages.map(({role,message,extra})=>({is_user:role==='user',mes:message,extra})));
    },
    setChatMessages:async messages=>{for(const {message_id,message,extra} of messages)Object.assign(ST.chat[message_id],{mes:message,extra});},
  });
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=4;
  canvas.getContext('2d').fillRect(0,0,4,4);
  const originalFetch=window.fetch.bind(window);
  const avatar=originalFetch(canvas.toDataURL()).then(res=>res.blob());
  window.fetch=async (url,params)=>{
    if(String(url).startsWith('/thumbnail?'))return new Response(await avatar);
    if(new URL(url,location.href).pathname==='/api/characters/export')return Response.json(cards.get(JSON.parse(params.body).avatar_url));
    if(url==='/api/characters/chats'){
      const prefix=JSON.parse(params.body).avatar_url+':';
      return Response.json([...chats.keys()].filter(key=>key.startsWith(prefix)).map(key=>({file_id:key.slice(prefix.length)})));
    }
    if(url==='/api/chats/save'){
      const {avatar_url,file_name,chat}=JSON.parse(params.body);
      chats.set(avatar_url+':'+file_name,chat);
      return Response.json({result:'ok'});
    }
    if(url==='/api/chats/get'){
      const {avatar_url,file_name}=JSON.parse(params.body);
      return Response.json(chats.get(avatar_url+':'+file_name)??[]);
    }
    if(url==='/api/characters/import'){
      const fileName=params.body.get('preserved_name');
      cards.set(fileName,JSON.parse(await params.body.get('avatar').text()));
      return Response.json({file_name:fileName,character:{...cards.get(fileName),avatar:fileName}});
    }
    if(url==='/api/characters/edit-avatar')return Response.json({ok:true});
    return originalFetch(url,params);
  };
 });await p.addScriptTag({url:'/lobby.js'});await p.locator('[data-lobby-main]').click();await p.locator('.mm-main[data-surface-state="open"]').waitFor();await p.locator('[data-detail="network"] summary').click();await p.locator('[data-field="network"]').fill(JSON.stringify(config));await p.locator('[data-detail="network"] summary').click();await p.locator('[data-scroll="lobby"]').evaluate(e=>e.scrollTop=0);return p;}
try{
 const h=await setup('星野','调查员，寻找失踪的妹妹。'),g=await setup('凛','魔术师，调查车站异常。');stamp('01 / 大厅只负责集结：创建房间或加入队伍');await h.locator('.mm-main').screenshot({path:'test-results/session-ui/entry.png'});await pause(1000);
 await h.locator('[data-act="entry:create"]').click();await h.locator('[data-field="title"]').fill('雨夜车站 · 四人调查');await h.locator('[data-field="password"]').fill('miemie2026');await h.locator('[data-act="host"]').click();await h.locator('[data-act="open:visibility"]').click();await h.locator('[data-act="mode:hidden"]').click();await h.getByRole('button',{name:'确认',exact:true}).click();await h.locator('.mm-roomhead').waitFor();await h.locator('[data-act="lock:3"]').click();await h.locator('[data-seat="3"].locked').waitFor();assert.equal(await h.locator('.mm-seat.locked').count(),1);await h.locator('[data-act="lock:3"]').click();await h.locator('[data-seat="3"].locked').waitFor({state:'detached'});const code=await h.locator('.mm-invite').inputValue();assert.match(code,/^\d{6}$/);
 assert.equal(await h.locator('.mm-main [data-field="action"]').count(),0);assert.equal(await h.locator('.mm-main [data-field="chat"]').count(),0);assert.equal(await h.locator('[data-lobby-tool]').count(),1);
 await g.locator('[data-field="invite"]').fill(code);await g.locator('[data-field="password"]').fill('miemie2026');await g.locator('[data-act="join"]').click();
 await g.locator('.mm-roomhead').waitFor().catch(async error=>{
  console.error('Guest view:',await g.locator('.mm-main').innerText(),'browser errors:',errors);
  throw error;
 });
 assert.equal(await g.locator('[data-room-character]').count(),0);
 assert.equal(await g.locator('[data-act="map-confirm"]').count(),0);
 await g.getByRole('button',{name:'房间资源',exact:true}).waitFor();await g.locator('[data-act="ready"]').click();
 // Exercise the production map transfer, verification and ready queue on
 // seats 3/4 too. Only the bot's local Tavern storage is simulated.
 const bots=[];
 for(const [i,name]of ['白夜','鸦'].entries()){
  const p=await(await localContext()).newPage();
  await p.goto('http://127.0.0.1:18792');
  await p.evaluate(async({code,seat,name,config})=>{
   newController();c.config=config;
   const files=new Map(),floors=new Map();
   let installed;
   c.adapter.mapStore={get:async k=>files.get(k),put:async(k,v)=>files.set(k,v),remove:async k=>files.delete(k)};
   c.adapter.verifyRoomMap=async(id,hash)=>installed?.id===id&&installed.hash===hash?installed:null;
   c.adapter.installRoomMap=async(map,hash,current)=>{
    if(!current()||map.roomId!==c.view.id||hash!==c.view.map.hash)throw Error('Bot received a stale room map');
    installed={id:map.roomId,hash,binding:'test-chat'};
    return installed;
   };
   c.adapter.roomAssetsEnabled=binding=>binding===installed;
   c.adapter.matchesChat=binding=>binding?.binding==='test-chat';
   c.adapter.appendRound=async(binding,row)=>{floors.set(row.id,row);return true;};
   c.notify=()=>{if(c.mapSync?.state==='confirm')void c.installRoomMap();};
   await c.join(code,{name,description:'演示队友'},seat,{password:'miemie2026'});
  },{code,seat:i+2,name,config});
  await p.waitForFunction(()=>c.view?.map);
  await p.evaluate(()=>c.send('ready',{ready:true}));
  await p.waitForFunction(()=>c.mapSync?.sent&&c.mapSync.state==='ready'&&c.mapChat?.hash===c.view.map.hash);
  await p.waitForFunction(()=>c.view?.players.some(player=>player?.id===c.myId&&player.ready));
  bots.push(p);
 }
 await h.locator('[data-act="start"]:enabled').waitFor();await h.locator('[data-scroll="lobby"]').evaluate(e=>e.scrollTop=0);await h.locator('.mm-main').screenshot({path:'test-results/session-ui/room.png'});stamp('02 / 四人席位、密码、锁位与准备均留在大厅');await pause(1800);
 const inline=page=>page.locator('.mm-inline-action');
 const detail=page=>inline(page).locator('.mm-inline-round');
 const summary=page=>detail(page).locator(':scope > summary');
 const gameEntry=page=>inline(page).locator('[data-act="open:games"]');
 const chess=page=>page.getByRole('dialog',{name:'游戏室',exact:true});
 const chessAction=(page,action)=>chess(page).locator(`[data-game-act="${action}"]`);
 const gameFooter=page=>chess(page).locator('.mm-gm-footer button');
 await g.locator('.mm-main footer [data-act="close"]').click();
 await summary(g).waitFor();
 const sealedHeight=(await inline(g).boundingBox()).height;
 assert.equal(await summary(g).getAttribute('aria-disabled'),'true');
 assert.equal(await summary(g).locator('.mm-inline-round-name').evaluate(name=>getComputedStyle(name).visibility),'hidden');
 const chatLauncher=g.locator('button[data-lobby-tool="chat"]');
 const roundChatLauncher=()=>chatLauncher.evaluate(button=>getComputedStyle(button).borderRadius);
 assert.equal(await roundChatLauncher(),'50%');
 await gameEntry(g).click();
 await chess(g).waitFor();
 await chess(g).locator('button[data-lobby-tool="chat"]').waitFor();
 assert.equal(await roundChatLauncher(),'50%');
 await chessAction(g,'hide').click();
 await chess(g).waitFor({state:'hidden'});
 assert.equal(await roundChatLauncher(),'50%');
 const pickRound=async page=>summary(page).evaluate(bar=>{bar.click();return bar.parentElement.open;});
 assert.equal(await pickRound(g),false,'clicking the sealed bar does not expand it');
 await summary(g).press('Enter');
 assert.equal(await detail(g).getAttribute('open'),null,'keyboard cannot expand the sealed bar');
 await h.locator('[data-act="start"]').click();
 for(const p of [h,g]){
  const modal=p.locator('.mm-opening:modal');
  await modal.waitFor();
  const action=p.locator('.mm-inline-action');
  assert.equal(await action.getAttribute('data-dormant'),'');
  assert.equal(await action.getAttribute('data-opening-cover'),'');
  assert.equal(await action.locator('.mm-inline-round > summary').evaluate(bar=>getComputedStyle(bar).visibility),'hidden');
  assert.equal(await gameEntry(p).evaluate(button=>getComputedStyle(button).visibility),'visible');
  await p.keyboard.press('Escape');
  assert.ok(await modal.isVisible());
  await modal.evaluate(dialog=>{
   const changes=window.openingStages=[];
   const approach=window.openingApproach=[];
   new MutationObserver(records=>{
    changes.push(...records.map(record=>record.attributeName));
    if(!records.some(record=>record.attributeName==='data-in-flight'))return;
    const orb=window.openingOrb=dialog.querySelector('.mm-opening-orb');
    const round=document.querySelector('.mm-inline-action').getBoundingClientRect();
    requestAnimationFrame(function follow(){
     if(!dialog.contains(orb))return;
     const position=orb.getBoundingClientRect();
     const distance=Math.hypot(position.x+position.width/2-round.x-round.width/2,position.y+position.height/2-round.y-round.height/2);
     approach.push(distance);
     requestAnimationFrame(follow);
    });
   }).observe(dialog,{attributes:true});
  });
  await action.evaluate(panel=>{
   const visual=window.openingVisual={
    chargedBeforeDissolve:false,islandsWithEmblem:false,emblemConsumed:false,aboveButton:false,belowButton:false,borderColors:new Set(),
     continuousHandoff:false,
   };
   const watch=new MutationObserver(()=>{
    if(!panel.hasAttribute('data-opening-impact'))return;
    watch.disconnect();
    requestAnimationFrame(sample);
   });
   watch.observe(panel,{attributes:true,attributeFilter:['data-opening-impact']});
   function sample(){
    const canvas=panel.querySelector('canvas.mm-opening-material');
    if(!canvas||!panel.hasAttribute('data-opening-impact'))return;
    const bounds=canvas.getBoundingClientRect();
    const entry=panel.querySelector('.mm-game-entry').getBoundingClientRect();
    const x=Math.floor(canvas.width/2),y=Math.floor(canvas.height/2);
    const context=canvas.getContext('2d');
    const left=Math.ceil((entry.left-bounds.left)*canvas.width/bounds.width);
    const right=Math.floor((entry.right-bounds.left)*canvas.width/bounds.width);
    const row=context.getImageData(0,y,left-3,1).data;
    const center=x*4;
    let islands=0,clear=false;
    for(let index=3;index<row.length;index+=4){
     const next=row[index]<85;
     if(next&&!clear)islands++;
     clear=next;
    }
    const emblemLit=row[center]>170&&row[center]>row[center+2]+32&&row[center+3]>200;
    const orb=panel.querySelector('.mm-opening-orb');
    if(orb===window.openingOrb){
     const landed=orb.getBoundingClientRect();
     const drift=Math.hypot(landed.x+landed.width/2-bounds.x-bounds.width/2,landed.y+landed.height/2-bounds.y-bounds.height/2);
     const opacity=Number(getComputedStyle(orb).opacity);
     visual.continuousHandoff||=drift<.75&&opacity>.15&&opacity<.95&&emblemLit;
    }
    visual.chargedBeforeDissolve||=emblemLit&&islands===0;
    visual.islandsWithEmblem||=emblemLit&&islands>=3;
    visual.emblemConsumed||=visual.islandsWithEmblem&&row[center+3]<60;
    visual.borderColors.add(getComputedStyle(panel).borderTopColor);
    const glowing=offset=>{
     const y=Math.floor((offset-bounds.top)*canvas.height/bounds.height);
     const pixels=context.getImageData(left,y,right-left,1).data;
     return pixels.some((value,index)=>index%4===0&&value>160&&pixels[index+3]>80);
    };
    visual.aboveButton||=glowing(entry.top-4);
    visual.belowButton||=glowing(entry.bottom+4);
    requestAnimationFrame(sample);
   }
  });
  await modal.getByRole('button',{name:'踏入故事'}).click();
  await modal.waitFor({state:'detached'});
  assert.deepEqual(await p.evaluate(()=>openingStages.filter(name=>['data-converging','data-in-flight'].includes(name))),['data-converging','data-in-flight']);
  assert.equal(await action.getAttribute('data-dormant'),null);
  assert.equal(await action.getAttribute('data-opening-impact'),'');
  assert.equal((await action.boundingBox()).height,sealedHeight);
  assert.equal(await summary(p).getAttribute('aria-disabled'),'true');
  assert.equal(await pickRound(p),false,'the round stays locked while the gold reveal plays');
  assert.equal(await action.locator('.mm-composer').isVisible(),false);
  const approach=await p.evaluate(()=>window.openingApproach);
  assert.ok(approach.at(-1)<12&&approach.some(distance=>distance>12&&distance<45),
   'the orb reaches the emblem through visible intermediate positions: '+JSON.stringify(approach.slice(-12)));
  const material=action.locator('canvas.mm-opening-material');
  await material.waitFor();
  assert.deepEqual(await material.boundingBox(),await action.boundingBox(),'the seal meets the same outer border');
  assert.ok(await gameEntry(p).evaluate(button=>{
   const canvas=button.parentElement.querySelector('canvas.mm-opening-material');
   const bounds=canvas.getBoundingClientRect(),entry=button.getBoundingClientRect();
   const x=entry.left+entry.width/2,y=entry.top+entry.height/2;
   const alpha=canvas.getContext('2d').getImageData((x-bounds.left)*canvas.width/bounds.width,(y-bounds.top)*canvas.height/bounds.height,1,1).data[3];
   return alpha===0&&button.contains(document.elementFromPoint(x,y));
  }),'the game button stays visible and receives pointer input through the reveal');
  if(p===g){
   await gameEntry(p).click();
   assert.equal(await action.getAttribute('data-opening-impact'),'','the game opens while gold is still spreading');
   await chess(p).waitFor();
   await chessAction(p,'hide').click();
  }
  await material.waitFor({state:'detached'});
  const visual=await p.evaluate(()=>({...window.openingVisual,borderColors:window.openingVisual.borderColors.size}));
  assert.ok(visual.continuousHandoff,'the landed orb and the glowing emblem share the same center during the crossfade');
  assert.ok(visual.chargedBeforeDissolve,'the emblem lights up before the surface changes');
  assert.ok(visual.islandsWithEmblem,'separate patches dissolve while the gold emblem is still visible');
  assert.ok(visual.emblemConsumed,'the emblem dissolves after the surrounding surface');
  assert.ok(visual.borderColors>=5,'the outer border color brightens gradually');
  assert.ok(visual.aboveButton&&visual.belowButton,'gold stays around the game button');
  assert.equal(await summary(p).getAttribute('aria-disabled'),null);
  assert.equal(await summary(p).locator('.mm-inline-round-name').evaluate(name=>getComputedStyle(name).visibility),'visible');
  assert.equal(await detail(p).getAttribute('open'),null);
  assert.equal((await action.boundingBox()).height,sealedHeight,'opening does not expand the action panel');
  assert.equal(await action.locator('.mm-composer').isVisible(),false);
 }
 await h.locator('.mm-main').waitFor({state:'hidden'});
 await h.locator('.mm-inline-action[data-turn]').waitFor();
 assert.equal(await h.locator('.mm-inline-action[data-action-charged] .mm-inline-bolt').evaluate(e=>getComputedStyle(e).fillOpacity),'1');
 assert.equal(await inline(g).getAttribute('data-turn'),null);
 assert.equal(await inline(g).getAttribute('data-action-charged'),null);
 stamp('03 / 房主的酒馆输入区亮起，轮到房主行动');
 await h.screenshot({path:'test-results/session-ui/turn-alert.png'});
 await summary(h).click();
 await h.locator('[data-field="action"]').fill('我检查时刻表，寻找妹妹失踪前搭乘的列车。');
 await h.locator('[data-act="action"]').click();
 await h.waitForFunction(()=>document.querySelector('[data-field="action"]')?.value==='');
 assert.equal(await h.locator('[data-field="action"]').inputValue(),'');
 await g.locator('.mm-inline-action[data-turn]').waitFor();
 await g.locator('.mm-inline-action[data-action-charged]').waitFor();
 stamp('04 / 房主提交后，队友的输入区亮起');
 await summary(g).press('Enter');
 const guestDraft=g.locator('[data-field="action"]');
 await guestDraft.fill('留在原位的草稿');
 await summary(g).click();
 assert.ok(await guestDraft.isHidden());
 assert.equal(await summary(g).getByText('展开面板',{exact:true}).isVisible(),true);
 assert.equal((await inline(g).boundingBox()).height,sealedHeight);
 await summary(g).press('Enter');
 assert.equal(await guestDraft.inputValue(),'留在原位的草稿');
 assert.ok(await summary(g).getByText('收起面板',{exact:true}).isVisible());
 await g.locator('[data-field="action"]').fill('我感知入口的魔力，寻找结界的薄弱位置。');
 await inline(g).screenshot({path:'test-results/session-ui/action.png'});
 // A live chat arrives while the guest edits an action; the exact input node and caret survive.
 await g.locator('[data-field="action"]').evaluate(e=>{window.actionInput=e;window.actionRound=e.closest('.mm-inline-action').querySelector('.mm-inline-round');e.focus();e.setSelectionRange(4,4);});await bots[0].evaluate(()=>c.send('chat',{content:'我已准备好急救箱，大家注意安全。'}));await g.locator('[data-lobby-tool="chat"] .mm-orb-badge').filter({hasText:'1'}).waitFor();assert.equal(await g.evaluate(()=>window.actionInput===document.querySelector('[data-field="action"]')&&window.actionRound===document.querySelector('.mm-inline-round')),true);assert.equal(await g.locator('[data-field="action"]').evaluate(e=>e.selectionStart),4);assert.ok((await g.locator('[data-field="action"]').inputValue()).includes('薄弱位置'));
 // The board advances over the same connection while the AI request is still pending.
 await h.evaluate(()=>{
  const generate=TavernHelper.generate.bind(TavernHelper);
  TavernHelper.generate=(...args)=>new Promise(resolve=>{window.releaseFixtureReply=()=>resolve(generate(...args));});
 });
 if(testMoney) await h.evaluate(()=>{
  const original=TavernHelper.generate.bind(TavernHelper);
  TavernHelper.generate=async(...args)=>(await original(...args)).replace(/<\/status><\/user([0-3])>/g,
    (closing,seat)=>'\n💰持有金钱: '+['2金币','1600铜币','430铜币','742铜币'][Number(seat)]+closing);
 });
 await g.locator('[data-act="action"]').click();
 for(const p of bots)await p.evaluate(()=>c.send('action',{content:'我调查附近的线索。'}));
 await h.waitForFunction(()=>typeof window.releaseFixtureReply==='function');
 assert.equal(await inline(h).locator('[data-act="generate"]').count(),0);
 assert.equal(await inline(h).getAttribute('data-action-charged'),null);
 assert.equal(await inline(g).getAttribute('data-action-charged'),null);
 assert.doesNotMatch(await inline(g).innerText(),/妹妹失踪前搭乘/);
 stamp('05 / 收齐行动，由房主自动生成');
 for(const page of [h,g])await inline(page).locator('[data-act="open:games"]').click();
 await chessAction(h,'open').click();
 await chessAction(h,'ready').click();
 await chessAction(g,'ready').click();
 await chessAction(h,'start').click();
 await chess(h).locator('[data-cell="54"]').click();
 await chess(h).locator('[data-cell="45"]').click();
 await chess(g).locator('[data-cell="45"]').getByText('兵').waitFor();
 assert.match(await inline(h).locator('.mm-generating').innerText(),/正在生成/);
 const roomHeights=()=>chess(h).evaluate(panel=>['.mm-gm-body','.mm-gm-footer'].map(selector=>panel.querySelector(selector).offsetHeight));
 const waitingHeights=await roomHeights();
 assert.equal(await gameFooter(h).count(),1);
 assert.equal(await gameFooter(h).innerText(),'收起游戏室');
 await gameFooter(h).evaluate(button=>{window.waitingGameFooter=button;});
 await h.evaluate(()=>{window.releaseFixtureReply();});
 await chessAction(h,'story').waitFor();
 assert.deepEqual(await roomHeights(),waitingHeights);
 assert.equal(await gameFooter(h).evaluate(button=>button===window.waitingGameFooter),true);
 assert.equal(await gameFooter(h).getByText('返回剧情',{exact:true}).isVisible(),true);
 assert.equal(await gameFooter(h).getByText('轮到你行动',{exact:true}).isVisible(),true);
 assert.equal(await gameFooter(h).locator('.mm-inline-bolt').isVisible(),true);
 await chessAction(h,'story').click();
 await chess(h).waitFor({state:'hidden'});
 await chessAction(g,'hide').click();
 for(const page of [h,g]){
  if(await detail(page).getAttribute('open')===null)await summary(page).click();
 }
 for(const [page,mine,other] of [[h,'星野','结界符'],[g,'结界符','星野']]){
  const entry=inline(page);
  assert.equal(await entry.locator('[data-detail=history], [data-action-history], .mm-story').count(),0);
  await page.waitForFunction(()=>SillyTavern.getContext().chat.some(m=>m.extra?.miemie_lobby_result));
  const status=await page.evaluate(()=>SillyTavern.getContext().chat.find(m=>m.extra?.miemie_lobby_result).mes.match(/<status>[\s\S]*?<\/status>/)?.[0]);
  assert.ok(status?.includes(mine),status);
  assert.ok(!status.includes(other),status);
  await entry.locator('.mm-action-section-title h3 + [data-act^="reroll:"]').waitFor();
 }
 stamp('06 / 同一篇剧情、各自的状态栏；下一轮行动就在窗口底部');await h.locator('.mm-inline-action').screenshot({path:'test-results/session-ui/story.png'});await pause(2400);
 if(testMoney) {
  const show=page=>inline(page).locator('[data-act="open:games"]').press('Enter');
  for(const page of [h,g]) await show(page);
  await chessAction(g,'table-menu').click();
  await chessAction(g,'resign').click();
  await g.locator('[data-confirm-accept]').click();
  await chessAction(h,'leave-result').click();
  await chessAction(h,'stake').click();
  for(const denomination of [100,500,1000]) {
    await chessAction(h,'stake:'+denomination).click();
    assert.match(await chess(h).locator('[data-stake-limit]').textContent(),new RegExp(denomination===1000?'1,000':String(denomination)));
  }
  await chessAction(h,'stake:custom').click();
  await chess(h).locator('#mm-stake-amount').fill('777');
  assert.match(await chess(h).locator('[data-stake-limit]').textContent(),/777/);
  await chessAction(h,'stake:500').click();
  await chess(h).getByText('币种与换算',{exact:true}).click();
  await chess(h).locator('#mm-stake-base').fill('铜币');
  const alias=process.env.MIEMIE_TEST_RP_ALIAS==='1';
  await chess(h).locator('#mm-stake-rates').fill('1 金币 = 10 银币\n1 银币 = 100 铜币'+(alias?'\n1 个人积分 = 1 铜币':''));
  await chess(h).screenshot({path:'test-results/session-ui/rp-wager-setup.png'});
  await chessAction(h,'open').click();
  for(const page of [h,g]) await chessAction(page,'table-menu').click();
  if(alias){
    for(const page of [h,g]){
      const exchange=chess(page).locator('.mm-gm-wager').getByText(/1 个人积分 = 1 铜币/);
      await exchange.waitFor({state:'visible'});
    }
    console.log('房主和来宾均能看到 1 个人积分 = 1 铜币');
  }
  await chess(h).getByText('2金币',{exact:true}).waitFor();
  await chess(g).getByText('1金币 6银币',{exact:true}).waitFor();
  assert.equal(await chess(h).getByText('1金币 6银币',{exact:true}).count(),0);
  for(const page of [h,g]) {
    await chessAction(page,'table-menu').click();
    await chessAction(page,'ready').filter({hasText:'确认押注并准备'}).click();
    await chessAction(page,'ready').filter({hasText:'取消准备'}).waitFor();
  }
  await chessAction(h,'start').click();
  for(const page of [h,g]) {
    await chessAction(page,'table-menu').click();
    await chess(page).getByText('锁定 5银币',{exact:true}).waitFor();
    await gameFooter(page).click();
    await chess(page).waitFor({state:'hidden'});
  }
  for(const [page,content] of [[h,'我捡到散钱。'],[g,'我继续调查。']]) {
    await inline(page).locator('[data-field="action"]').fill(content);
    await inline(page).locator('[data-act="action"]').click();
  }
  await h.evaluate(()=>{
    window.releaseFixtureReply=null;
    TavernHelper.generate=()=>new Promise(resolve=>{
      window.releaseFixtureReply=()=>resolve('新的试验剧情。'+['2金币 20铜币 (+20铜币 拾到散钱)','1600铜币','430铜币','742铜币']
        .map((money,seat)=>`<user${seat}><status>生命: 20\n💰持有金钱: ${money}\n背包: 保留</status></user${seat}>`).join(''));
    });
  });
  for(const page of bots) await page.evaluate(()=>c.send('action',{content:'继续检查现场。'}));
  await h.waitForFunction(()=>typeof window.releaseFixtureReply==='function').catch(async error=>{
   throw Error(await inline(h).innerText(),{cause:error});
  });
  for(const page of [h,g]) await show(page);
  await chessAction(g,'table-menu').click();
  await chessAction(g,'resign').click();
  await g.locator('[data-confirm-accept]').click();
  await chess(h).getByText('本局 +5银币',{exact:true}).waitFor();
  await chess(g).getByText('本局 −5银币',{exact:true}).waitFor();
  const expectMoney=(page,value)=>page.waitForFunction(value=>SillyTavern.getContext().chat.some(row=>row.mes?.includes(value)),value);
  await expectMoney(h,'2金币 5银币 (+5银币 中国象棋牌桌结算)');
  await expectMoney(g,'1金币 1银币 (-5银币 中国象棋牌桌结算)');
  await g.setViewportSize({width:390,height:844});
  await chess(g).screenshot({path:'test-results/session-ui/rp-wager-paid.png'});
  await h.evaluate(()=>window.releaseFixtureReply());
  await expectMoney(h,'2金币 5银币 20铜币 (+20铜币 拾到散钱)');
  await expectMoney(g,'1金币 1银币 (-5银币 中国象棋牌桌结算)');
  assert.equal(await h.evaluate(()=>SillyTavern.getContext().chat.filter(row=>row.extra?.miemie_lobby_result).length),2);
  assert.equal(await g.evaluate(()=>SillyTavern.getContext().chat.filter(row=>row.extra?.miemie_lobby_result).length),2);
  for(const page of bots) {
    assert.equal(await page.evaluate(()=>JSON.stringify(c.view.results).includes('中国象棋牌桌结算')),false);
  }
  for(const page of [h,g]) {
    await gameFooter(page).click();
    await chess(page).waitFor({state:'hidden'});
  }
  console.log('PASS four-player RP stakes: tiers, exchange rates, private wallet, retained floor and late model reconciliation');
 }
 await g.setViewportSize({width:650,height:930});
 stamp('07 / 聊天球独立显示未读，不用再打开大厅');await pause(1600);await g.locator('[data-lobby-tool="chat"]').click();await g.locator('.mm-chat-window[data-surface-state="open"]').waitFor();assert.equal(await g.locator('[data-lobby-tool="chat"] .mm-orb-badge').isHidden(),true);await g.locator('[data-chat-expand]').click();await g.locator('[data-field="chat"]').fill('收到线索了，我们下一轮一起调查地下通道。');await g.locator('[data-act="chat"]').click();await g.waitForFunction(()=>document.querySelector('[data-field="chat"]')?.value==='');assert.equal(await g.locator('[data-field="chat"]').inputValue(),'');await h.locator('[data-lobby-tool="chat"] .mm-orb-badge').filter({hasText:'2'}).waitFor();await h.locator('[data-lobby-tool="chat"]').click();await h.locator('.mm-chat-window[data-surface-state="open"]').waitFor();await h.locator('.mm-chat-window').screenshot({path:'test-results/session-ui/chat.png'});stamp('08 / 聊天不算 RP 行动；关闭窗口保留会话与草稿');await pause(2000);
 const chat=g.locator('.mm-chat-window'),orb=g.locator('[data-lobby-tool=chat]'),chatInput=chat.locator('[data-field="chat"]');
 const send=chat.getByRole('button',{name:'发送',exact:true});
 const online=chat.locator('header .mm-tool-live');
 const same=(first,second)=>assert.ok(Math.abs(first-second)<1.5,`${first} differs from ${second}`);
 const assertComposer=async(height=34)=>{
  if(await chat.locator('[data-chat-expand]').isVisible())await chat.locator('[data-chat-expand]').click();
  await chatInput.waitFor();
  await send.waitFor();
  // Both controls translate together during expansion. Compare their edges in the same frame.
  const [field,button]=await chat.evaluate(node=>['[data-field="chat"]','.mm-chat-send'].map(selector=>{
   const {x,y,width,height}=node.querySelector(selector).getBoundingClientRect();
   return {x,y,width,height};
  }));
  same(field.y+field.height,button.y+button.height);
  assert.ok(button.x>=field.x+field.width);
  assert.equal(await send.locator('svg').count(),1);
  assert.equal(await send.innerText(),'');
  assert.deepEqual(await chatInput.evaluate(node=>[node.offsetHeight,getComputedStyle(node).resize]),[height,'none']);
 };
 assert.equal(await online.innerText(),'4 人在线');
 assert.equal(await chat.locator('.mm-channel-meta').count(),0);
 for(const page of [h,g]){
  const team=page.locator('.mm-chat-window');
  assert.deepEqual(await team.locator('.c4-idle-pill button').allTextContents(),['返回','发消息…']);
  if(await team.locator('[data-chat-expand]').isVisible())await team.locator('[data-chat-expand]').click();
  assert.equal(await team.locator('[data-act="chat"]').isDisabled(),true);
 }
 const oversized='长'.repeat(3001);
 await chatInput.fill(oversized);
 await send.click();
 await h.locator('.mm-chat-window').getByText(oversized,{exact:true}).waitFor();
 assert.equal(await chatInput.inputValue(),'');
 const submitAction=inline(h).locator('[data-act="action"]');
 const draftAction=inline(h).locator('[data-field="action"]');
 assert.equal(await draftAction.inputValue(),'');
 for(const value of ['',' \n\t　','走','']){
  await draftAction.fill(value);
  assert.equal(await submitAction.isEnabled(),!!value.trim());
 }
 await submitAction.evaluate(button=>button.click());
 assert.equal(await inline(h).getByText('行动为空或无效',{exact:true}).count(),0);
 // Fault injection: even an incorrectly enabled control must leave validation
 // and its feedback with the action panel, not the team conversation.
 await submitAction.evaluate(button=>{button.disabled=false;button.click();});
 await inline(h).getByText('行动为空或无效',{exact:true}).waitFor();
 assert.equal(await submitAction.isDisabled(),true);
 const hostChat=h.locator('.mm-chat-window');
 assert.equal(await hostChat.getByText('行动为空或无效',{exact:true}).count(),0);
 // The rejection below is returned by the room host over the real data channel.
 await h.evaluate(()=>{
  const write=IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put=function(value,...args){
   if(this.name==='maps'&&JSON.stringify(value?.state?.chat??[]).includes('测试消息拒绝写盘'))throw Error('测试聊天室保存失败');
   return write.call(this,value,...args);
  };
  window.restoreFixtureStorage=()=>{IDBObjectStore.prototype.put=write;};
 });
 await chatInput.fill('测试消息拒绝写盘');
 await send.click();
 await chat.getByText('测试聊天室保存失败',{exact:true}).waitFor();
 assert.equal(await chatInput.inputValue(),'测试消息拒绝写盘');
 assert.equal(await inline(g).getByText('测试聊天室保存失败',{exact:true}).count(),0);
 assert.equal(await hostChat.getByText('测试消息拒绝写盘',{exact:true}).count(),0);
 await h.evaluate(()=>window.restoreFixtureStorage());
 await chatInput.fill('聊天重试成功。');
 await send.click();
 await chat.getByText('聊天重试成功。',{exact:true}).waitFor();
 await hostChat.getByText('聊天重试成功。',{exact:true}).waitFor();
 assert.equal(await chat.locator('.mm-notice').isHidden(),true);
 assert.equal(await inline(h).getByText('行动为空或无效',{exact:true}).count(),1);
 // Only hold delivery of the first real IndexedDB commit. A new draft can
 // be sent before its predecessor is acknowledged, but duplicate taps cannot.
 await h.evaluate(()=>{
  const put=IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put=function(value,...args){
   if(this.name==='maps'&&value?.state?.chat?.some(m=>m.content==='慢回执第一条')){
    IDBObjectStore.prototype.put=put;
    const tx=this.transaction,complete=tx.oncomplete;
    tx.oncomplete=event=>{window.releaseChatReceipt=()=>complete.call(tx,event);};
   }
   return put.call(this,value,...args);
  };
 });
 await chatInput.fill('慢回执第一条');
 await send.click();
 await h.waitForFunction(()=>typeof window.releaseChatReceipt==='function');
 await send.click();
 await chatInput.fill('慢回执第二条');
 await send.click();
 await send.click();
 await chatInput.fill('新编辑的未发草稿');
 await h.evaluate(()=>window.releaseChatReceipt());
 for(const page of [chat,hostChat])await page.getByText('慢回执第二条',{exact:true}).waitFor();
 await bots[0].waitForFunction(()=>c.view.chat.some(m=>m.content==='慢回执第二条'));
 assert.deepEqual(await bots[0].evaluate(()=>c.view.chat.map(m=>m.content).filter(text=>text.startsWith('慢回执'))),
  ['慢回执第一条','慢回执第二条']);
 assert.equal(await chatInput.inputValue(),'新编辑的未发草稿');
 console.log('PASS L51 separate drafts, duplicate taps and delayed receipt');
 await assertComposer();
 await chatInput.fill('下一轮的聊天草稿');await chat.locator('[data-chat-collapse]').click();await chat.locator('[data-tool-back]').click();await chat.waitFor({state:'hidden'});
 await g.evaluate(()=>{
  window.chatFlights=[];
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(frames,options){
   if(this.matches('.mm-chat-window')&&frames[0]?.clipPath){
    const ball=document.querySelector('[data-lobby-tool=chat]').getBoundingClientRect();
    window.chatFlights.push({frames,ball:ball.toJSON()});
   }
   return animate.call(this,frames,options);
  };
 });
 const moveOrb=async(x,y)=>{
  const {x:left,y:top,width,height}=await orb.boundingBox();
  await g.mouse.move(left+width/2,top+height/2);
  await g.mouse.down();
  await g.mouse.move(x,y,{steps:8});
  await g.mouse.up();
 };
 const assertFlight=async(to,closing=false)=>{
  const {frames,ball}=await g.evaluate(()=>window.chatFlights.at(-1));
  const frame=closing?frames.at(-1):frames[0];
  const insets=frame.clipPath.match(/-?\d+(?:\.\d+)?(?=px)/g).map(Number);
  const [top,right,bottom,left,radius]=insets;
  same(to.x+left,Math.max(to.x,ball.left));same(to.y+top,Math.max(to.y,ball.top));
  same(to.x+to.width-right,Math.min(to.x+to.width,ball.right));
  same(to.y+to.height-bottom,Math.min(to.y+to.height,ball.bottom));
  same(radius,ball.width/2);
  assert.equal(frame.transform,undefined);
 };
 const openChat=async()=>{
  const from=await orb.boundingBox();
  await orb.click();
  await g.locator('.mm-chat-window[data-surface-state="open"]').waitFor();
  const to=await chat.boundingBox();
  await assertFlight(to);
  const size=g.viewportSize();
  assert.ok(to.x>=0&&to.y>=0&&to.x+to.width<=size.width&&to.y+to.height<=size.height);
  return {from,to};
 };
 await moveOrb(325,465);
 const firstOpen=await openChat();
 same(firstOpen.from.x+firstOpen.from.width/2,325);
 same(firstOpen.from.y+firstOpen.from.height/2,465);
 same(firstOpen.to.x+firstOpen.to.width/2,firstOpen.from.x+firstOpen.from.width/2);
 same(firstOpen.to.y+firstOpen.to.height/2,firstOpen.from.y+firstOpen.from.height/2);
 assert.equal(await chatInput.inputValue(),'下一轮的聊天草稿');
 assert.equal(await orb.evaluate(node=>getComputedStyle(node).opacity),'0');
 const before=await chat.boundingBox(),bar=await chat.locator('[data-chat-drag]').boundingBox();
 await g.mouse.move(bar.x+bar.width/2,bar.y+bar.height/2);
 await g.mouse.down();
 await g.mouse.move(bar.x+bar.width/2-105,bar.y+bar.height/2-74,{steps:8});
 const outline=g.locator('.mm-chat-drag-outline');
 await outline.waitFor();
 assert.ok(Math.abs((await outline.boundingBox()).x-before.x)<2);
 await g.screenshot({path:'test-results/session-ui/chat-window-drag.png'});
 await g.mouse.up();
 await outline.waitFor({state:'hidden'});
 const parked=await chat.boundingBox();
 assert.ok(before.x-parked.x>60&&before.y-parked.y>45);
 assert.equal(await g.locator('[data-field="chat"]').inputValue(),'下一轮的聊天草稿');
 await chat.locator('[data-tool-back]').click();
 await chat.waitFor({state:'hidden'});
 assert.equal(await outline.count(),0);
 assert.equal(await orb.evaluate(node=>getComputedStyle(node).opacity),'1');
 const collapsed=await orb.boundingBox();
 same(collapsed.x+collapsed.width/2,parked.x+parked.width/2);
 same(collapsed.y+collapsed.height/2,parked.y+parked.height/2);
 await assertFlight(parked,true);
 const {to:reopened}=await openChat();
 assert.ok(Math.abs(parked.x-reopened.x)<2&&Math.abs(parked.y-reopened.y)<2);
 await g.evaluate(()=>{
  window.messageMotion=[];
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(...args){
   if(this.matches('.mm-chat-message'))window.messageMotion.push(this.querySelector('p').textContent);
   return animate.apply(this,args);
  };
  const control=document.createElement('button');
  control.id='under-chat';control.textContent='底层';
  Object.assign(control.style,{position:'fixed',left:'2px',top:'2px',zIndex:'5'});
  control.addEventListener('click',()=>{control.dataset.pressed='';});
  document.body.append(control);
 });
 for(const content of ['地图有了。','我们可以去地下通道。']){
  await bots[0].evaluate(content=>c.send('chat',{content}),content);
  await chat.getByText(content,{exact:true}).waitFor();
 }
 assert.deepEqual(await g.evaluate(()=>window.messageMotion),['地图有了。','我们可以去地下通道。']);
 assert.equal(await chat.locator('.mm-chat-message').filter({hasText:'我们可以去地下通道。'}).locator('small').textContent(),'白夜user2');
 await g.setViewportSize({width:390,height:720});
 await g.waitForFunction(()=>{
  const {left,top,right,bottom}=document.querySelector('.mm-chat-window').getBoundingClientRect();
  return left>=0&&top>=0&&right<=391&&bottom<=721;
 });
 await g.locator('#under-chat').click();
 assert.equal(await g.locator('#under-chat').getAttribute('data-pressed'),'');
 const received=await chat.locator('.mm-chat-message:not(.self) .mm-chat-avatar').last().boundingBox();
 const sent=await chat.locator('.mm-chat-message.self .mm-chat-avatar').last().boundingBox();
 const mobileChat=await chat.boundingBox();
 same(received.x-mobileChat.x,mobileChat.x+mobileChat.width-sent.x-sent.width);
 assert.ok(received.x-mobileChat.x<30);
 await assertComposer();
 await chatInput.fill('第一行\n第二行');
 const grown=(await chatInput.boundingBox()).height;
 assert.ok(grown>34&&grown<84);
 await chatInput.fill('第一行\n第二行\n第三行\n第四行\n第五行');
 assert.equal(await chatInput.evaluate(node=>node.scrollHeight>node.clientHeight),true);
 await assertComposer(84);
 await chat.screenshot({path:'test-results/session-ui/chat-window-expanded-input.png'});
 await chatInput.fill('下一轮的聊天草稿');
 await assertComposer();
 await chat.screenshot({path:'test-results/session-ui/chat-window-mobile.png'});
 for(const [x,y] of [[0,0],[389,719]]){
  if(await chat.locator('[data-chat-collapse]').isVisible())await chat.locator('[data-chat-collapse]').click();
  await chat.locator('[data-tool-back]').click();await chat.waitFor({state:'hidden'});
  await moveOrb(x,y);
  await openChat();
  assert.equal(await chatInput.inputValue(),'下一轮的聊天草稿');
 }
 await bots[1].evaluate(()=>c.leave());
 await online.filter({hasText:'3 人在线'}).waitFor();
 const hv=h.video(),gv=g.video();await h.context().close();await g.context().close();await writeFile('test-results/session-ui/timeline.json',JSON.stringify({host:await hv.path(),guest:await gv.path(),events},null,2));
 // Narrow screen, reduced motion and complete cleanup use an additional isolated client.
 const mobile=await setup('移动测试','测试角色');await mobile.setViewportSize({width:390,height:844});await mobile.emulateMedia({reducedMotion:'reduce'});await mobile.locator('[data-field="invite"]').fill(code);await mobile.locator('[data-field="password"]').fill('miemie2026');await mobile.locator('.mm-main').screenshot({path:'test-results/session-ui/mobile-entry.png'});
 await mobile.locator('[data-act="entry:create"]').click();await mobile.locator('[data-act="host"]').click();await mobile.locator('.mm-roomhead').waitFor();await mobile.locator('.mm-main footer [data-act="close"]').click();await mobile.locator('.mm-inline-action').waitFor();await mobile.screenshot({path:'test-results/session-ui/mobile-tools.png'});const rect=await mobile.locator('.mm-inline-action').boundingBox();assert.ok(rect.x>=0&&rect.x+rect.width<=390&&rect.y>=0&&rect.y+rect.height<=844);assert.equal(await mobile.locator('#send_form').isHidden(),true);
 await mobile.evaluate(()=>window.__miemieMultiplayerLobbyV1.dispose());assert.equal(await mobile.locator('[data-lobby-tool]').count(),0);assert.equal(await mobile.locator('.mm-main').count(),0);assert.equal(await mobile.locator('[data-miemie-window-shield]').count(),0);assert.deepEqual(errors,[]);console.log('PASS four-player UI: linked action composer, chat unread and drafts, privacy/status, typing/caret, narrow viewport and cleanup');
}finally{await browser.close();server.close();signaling?.close();turn?.stop();}process.exit(0);
