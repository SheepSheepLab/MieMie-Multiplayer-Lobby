import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PeerServer} from 'peer';
import {chromium} from 'playwright';

const origin=process.env.MIEMIE_HOST_TAVERN;
assert.ok(origin&&new URL(origin).hostname==='127.0.0.1'&&new URL(origin).port!=='8000',
 'Set MIEMIE_HOST_TAVERN to a disposable local Tavern with Tavern Helper');
const metadata=JSON.parse(await readFile('dist/MieMie-Extension-update.json'));
const artifact=JSON.parse(await readFile(process.env.MIEMIE_OPENING_ARTIFACT??'dist/'+metadata.asset.name));
let signaling,browser;
try {
 await new Promise(resolve=>PeerServer({host:'127.0.0.1',port:0,path:'/'},server=>{signaling=server;resolve();}));
 const network={host:'127.0.0.1',port:signaling.address().port,path:'/',secure:false,config:{iceServers:[]}};
 browser=await chromium.launch();
 const page=await browser.newPage({reducedMotion:'reduce'});
 let modelRequests=0;
 await page.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin===origin&&url.pathname==='/api/backends/chat-completions/generate'){
   modelRequests++;
   return route.fulfill({status:500,json:{error:{message:'The opening keys must never generate a reply'}}});
  }
  return [origin,'http://127.0.0.1:'+network.port].includes(url.origin)||['blob:','data:'].includes(url.protocol)
   ?route.continue():route.abort();
 });
 const notice='dialog[open] .popup-button-ok';
 await page.addLocatorHandler(page.locator(notice).first(),()=>page.evaluate(selector=>document.querySelector(selector)?.click(),notice));
 await page.goto(origin);
 await page.waitForFunction(()=>!!window.TavernHelper&&!!window.SillyTavern?.getContext()?.powerUserSettings,{},{timeout:60000});
 await page.evaluate(async()=>{
  const tavern=await import('/script.js'),c=SillyTavern.getContext();
  const name='Opening shortcuts '+crypto.randomUUID();
  const card=new FormData();
  card.set('ch_name',name);
  card.set('first_mes','Opening One');
  card.append('alternate_greetings','Opening Two');
  const response=await fetch('/api/characters/create',{method:'POST',headers:{'X-CSRF-Token':c.getRequestHeaders()['X-CSRF-Token']},body:card});
  if(!response.ok)throw Error('Unable to create the fixture card');
  await tavern.getCharacters();
  await tavern.selectCharacterById(SillyTavern.getContext().characters.findIndex(card=>card.name===name));
  const profile=SillyTavern.getContext().powerUserSettings;
  profile.personas['fixture.png']='Opening test host';
  profile.persona_descriptions['fixture.png']={description:'Opening shortcuts fixture'};
  const swipes=document.getElementById('swipes-checkbox');
  swipes.checked=true;
  swipes.dispatchEvent(new Event('change',{bubbles:true}));
  tavern.setOnlineStatus('Valid');
 });
 const opening=page.locator('#chat > .mes[mesid="0"]');
 await opening.waitFor();
 async function assertOpening(text){
  await page.waitForFunction(text=>{
   const c=SillyTavern.getContext();
   return c.chat.length===1&&c.chat[0].mes===text&&document.body.dataset.swiping!=='true';
  },text,{timeout:4000});
 }
 async function press(key){
  await page.evaluate(()=>document.activeElement?.blur());
  await page.keyboard.press(key);
 }
 await assertOpening('Opening One');
 await press('ArrowRight');
 await assertOpening('Opening Two');
 console.log('PASS host native keyboard on the personal opening');
 await page.evaluate(async artifact=>{
  const entries=TavernHelper.getScriptTrees({type:'global'});
  await TavernHelper.replaceScriptTrees([...entries.filter(script=>script.id!==artifact.id&&!script.name.startsWith('咩咩联机大厅 ')),
   {...artifact,enabled:true}],{type:'global'});
 },artifact);
 await page.waitForFunction(()=>!!window.__miemieMultiplayerLobbyV1);
 await page.evaluate(()=>window.__miemieMultiplayerLobbyV1.open());
 const lobby=page.locator('.mm-main');
 await lobby.locator('.mm-persona-picker summary').click();
 await lobby.locator('[data-act="select-persona:fixture.png"]').click();
 await lobby.locator('[data-act="entry:create"]').click();
 await lobby.locator('[data-detail="network"] summary').click();
 await lobby.locator('[data-field="network"]').fill(JSON.stringify(network));
 await lobby.locator('[data-detail="network"] summary').click();
 await lobby.locator('[data-field="title"]').fill('Opening key fixture room');
 await lobby.locator('[data-act="host"]').click();
 await page.waitForFunction(()=>document.querySelector('#send_textarea').readOnly);
 await lobby.locator('[data-act="close"]').click();
 await lobby.waitFor({state:'hidden'});
 await assertOpening('Opening Two');
 await opening.locator('.swipe_left').click();
 await assertOpening('Opening One');
 console.log('PASS host native click on the linked opening');
 await press('ArrowRight');
 await assertOpening('Opening Two');
 await press('ArrowLeft');
 await assertOpening('Opening One');
 console.log('PASS host arrows select existing greetings using the linked native opening');
 await page.locator('.mm-inline-action [data-act="open:games"]').click();
 const game=page.locator('.mm-game-dialog[open]');
 await game.waitFor();
 await page.keyboard.press('ArrowRight');
 await game.locator('[data-game-act="hide"]').click();
 await game.waitFor({state:'hidden'});
 await assertOpening('Opening One');
 await press('ArrowRight');
 await assertOpening('Opening Two');
 await page.evaluate(()=>{SillyTavern.getContext().chat[0].extra.overswipe_behavior='regenerate';});
 await press('ArrowRight');
 await page.waitForFunction(()=>document.querySelector('#chat > .last_mes')?.getAttribute('mesid')==='0');
 await assertOpening('Opening Two');
 await page.evaluate(async()=>{
  const tavern=await import('/script.js');
  await TavernHelper.createChatMessages([{role:'assistant',message:'Later reply one'}]);
  const later=SillyTavern.getContext().chat.at(-1);
  later.swipes=['Later reply one','Later reply two'];
  later.swipe_id=0;
  await tavern.refreshSwipeButtons();
 });
 await page.waitForFunction(()=>document.querySelector('#chat > .last_mes')?.getAttribute('mesid')==='1');
 await press('ArrowRight');
 assert.equal(await page.evaluate(()=>SillyTavern.getContext().chat.at(-1).mes),'Later reply one');
 assert.equal(modelRequests,0);
 console.log('PASS game navigation, later floors and a right arrow beyond the last greeting are blocked');
}finally{
 await browser?.close();
 signaling?.close();
}
process.exit(0);
