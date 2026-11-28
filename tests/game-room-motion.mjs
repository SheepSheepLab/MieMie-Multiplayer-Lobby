import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {games} from '../src/games/table.mjs';
import {startLandlord} from '../src/games/climbing.mjs';
import {startDrawFast} from '../src/games/fast.mjs';
import {startBlackjack} from '../src/games/blackjack.mjs';
import {startRiichi} from '../src/games/riichi.mjs';
import {cardAt,deck52} from '../src/games/cards.mjs';

const engine=process.env.MIEMIE_UI_BROWSER==='webkit'?webkit:chromium;
const video=process.env.MIEMIE_MOTION_VIDEO==='1';
const dir='test-results/game-room';
await mkdir(dir,{recursive:true});
const bundle=await build({stdin:{contents:`
  import {createGameRoom} from './src/games/game-room';
  import ui from './src/ui.css';
  import scene from './src/games/game-surfaces.css';
  import room from './src/games/game-room.css';
  const style=document.createElement('style');style.textContent=ui+room+scene;document.head.append(style);
  const view=createGameRoom(window,{send(){},confirm:async()=>false,backToStory(){}});
  const trigger=document.querySelector('button');
  window.show=(table,busy=false)=>{
    view.update({table,isHost:true,connected:true,busy,rpTurn:false,error:'',currency:null,onlineCount:table.seats.length});
    view.show(trigger,()=>{});
  };
  window.flights=()=>{
    const dialog=document.querySelector('.mm-game-dialog');
    return [dialog,dialog.querySelector('.mm-desk-stage')?.shadowRoot].filter(Boolean)
      .flatMap(root=>Array.from(root.querySelectorAll('[data-table-motion]')));
  };`,resolveDir:process.cwd()},bundle:true,write:false,target:['safari16','chrome110'],
  loader:{'.css':'text','.png':'dataurl','.jpg':'dataurl','.wav':'dataurl','.ttf':'dataurl'}});
const browser=await engine.launch();
try{
  const size=video?{width:930,height:760}:{width:390,height:844};
  const ctx=await browser.newContext({viewport:size,reducedMotion:'no-preference',
    recordVideo:video?{dir,size}:undefined});
  const page=await ctx.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0;background:#0d1821"><button>游戏室</button></body>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(()=>{
    window.audioCues=[];
    const original=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args){
      const result=original.apply(this,args);
      if(this.context.state==='running'&&this.buffer?.getChannelData(0).some(value=>Math.abs(value)>.01))
        window.audioCues.push(Math.round(this.buffer.duration*1000));
      return result;
    };
  });
  const audio=page.locator('[data-game-act="sound"]');
  async function heard(ms) {
    await page.waitForFunction(ms=>window.audioCues.includes(ms),ms,{timeout:3000}).catch(async error=>{
      throw new Error(`${table?.game} expected ${ms}ms, played ${await page.evaluate(()=>window.audioCues)}`,{cause:error});
    });
  }
  const clearAudio=()=>page.evaluate(()=>window.audioCues.length=0);
  const names=['松风','弈秋','石泉','白榆'];
  let table,match,rule,viewer;
  let unlocked=false;
  async function publish(value,busy=false) {
    return page.evaluate(({value,busy})=>{window.show(value,busy);return window.flights().map(el=>el.dataset.tableMotion);},{value,busy});
  }
  const pause=()=>page.waitForTimeout(video?750:450);
  async function start(game,count,initial,seat=0){
    rule=games[game];viewer=seat;match=initial??rule.start(count,1);
    const seats=names.slice(0,count).map((name,index)=>({name,id:String(index),online:true,ready:true}));
    table={game,id:game,round:0,revision:0,mySeat:seat,phase:'seating',seats,participants:seats,
      spectators:[],withdrawn:[],arena:false,match:null,result:null};
    await publish(table);await pause();
    if(!unlocked) {
      await audio.click();
      await audio.click();
      unlocked=true;
      await pause();
    }
    await clearAudio();
    table={...table,phase:'playing',round:1,revision:1,match:rule.view(match,viewer)};
    let types=await publish(table);
    if(['landlord','fast','sevens','holdem','blackjack'].includes(game)){
      const shuffle=page.locator('.mm-desk-stage').locator('.table[data-shuffling] .shuffle-sequence');
      assert.equal(await shuffle.count(),1,game+' shuffle once before deal');
      assert.ok(!types.includes('deal'));
      await publish(table);
      if(viewer>=0){
        await page.waitForFunction(()=>window.flights().some(el=>el.dataset.tableMotion==='deal'));
        types.push('deal');
      }else await shuffle.waitFor({state:'hidden'});
      await heard(962);
      await heard(430);
    } else if(game==='sichuan'||game==='riichi'){
      await heard(962);
    } else {
      await heard(25);
    }
    if(!['xiangqi','jieqi'].includes(game)&&viewer>=0)assert.ok(types.some(t=>['deal','deal-tile'].includes(t)),game+' opening deal');
    await pause();
    await page.waitForFunction(()=>window.flights().length===0);
  }
  async function act(seat,action,motion,cue){
    await clearAudio();
    match=rule.play(match,seat,action);
    table={...table,match:rule.view(match,viewer),revision:table.revision+1};
    const types=await publish(table);
    if(motion){
      assert.ok(types.includes(motion),table.game+' '+JSON.stringify(action)+' expected '+motion+' got '+types);
      // A busy/ack snapshot replaces the markup but must neither duplicate nor cancel the flight.
      const duplicate=await publish(table,true);
      assert.deepEqual(duplicate,types);
      await publish(table);
    }
    await pause();
    if(cue)await heard(cue);
    assert.equal(await page.evaluate(()=>window.flights().length),0);
    assert.equal(await page.locator('.mm-game-dialog [style*="opacity: 0"]').count(),0);
  }
  await start('landlord',3,startLandlord(0,[...deck52(),52,53]));
  await act(0,{kind:'bid',points:3},'deal',300);
  await act(0,{kind:'cards',cards:[0]},'play',242);
  await act(1,{kind:'cards',cards:[1]},'collect');
  await act(2,{kind:'pass'},undefined,130);
  await act(0,{kind:'pass'},'collect');
  await start('fast',3);
  await act(match.turn,{kind:'cards',cards:[match.hands[match.turn].find(c=>c<52)]},'play',242);
  function fixedDeck(hands) {
    const deck=Array(54);
    const remaining=[...deck52(),52,53].filter(card=>!hands.flat().includes(card));
    hands.forEach((cards,seat)=>cards.forEach((card,index)=>{deck[3*index+seat]=card;}));
    return Array.from(deck,card=>card??remaining.shift());
  }
  async function checkEffect(seat,cards,kind,sprites,reduced=false){
    await clearAudio();
    match=rule.play(match,seat,{kind:'cards',cards});
    table={...table,match:rule.view(match,viewer),revision:table.revision+1};
    await publish(table);
    const layer=page.locator(`[data-effect="${kind}"]`);
    await layer.waitFor();
    assert.deepEqual(await layer.locator('[data-sprite]').evaluateAll(nodes=>nodes.map(node=>node.dataset.sprite)),sprites);
    assert.equal(await layer.locator('[data-sprite]').first().isVisible(),!reduced);
    await heard(kind==='bomb'?960:kind==='rocket'?1120:940);
    if(reduced)assert.equal(await page.locator('.mm-desk-stage .table').evaluate(table=>table.getAnimations().length),0);
    const node=await layer.elementHandle();
    await publish(table);
    assert.equal(await layer.evaluate((element,previous)=>element===previous,node),true);
    await layer.waitFor({state:'detached'});
  }
  const wings=[3,16,29,4,17,30,19,20];
  await start('landlord',3,startLandlord(0,fixedDeck([wings])));
  await act(0,{kind:'bid',points:3},'deal');
  await checkEffect(0,wings,'formation',['plane-formation']);

  const fastEffects=fixedDeck([[0,13,26,3,4],[52,53]]);
  await start('fast',3,startDrawFast(3,1,fastEffects));
  await checkEffect(0,[0,13,26],'bomb',['bomb-burst']);
  await page.emulateMedia({reducedMotion:'reduce'});
  await checkEffect(1,[52,53],'rocket',['rocket-launch','rocket-burst'],true);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await start('sevens',3);
  const first=rule.view(match,match.turn).eligible[0];
  await act(match.turn,{kind:'cards',cards:[first]},'play',242);
  await start('holdem',3);
  for(let i=0;i<3;i++){
    const opt=rule.view(match,match.turn).options;
    await act(match.turn,{kind:opt.check?'check':'call'},i===2?'turn-card':undefined,352);
  }
  await start('blackjack',3,startBlackjack(3,{dealer:2,deck:[...deck52(),52,53]}));
  await act(0,{kind:'hit'},'deal',242);
  await audio.click();
  await act(0,{kind:'stand'});
  assert.deepEqual(await page.evaluate(()=>window.audioCues),[],'mute suppresses a 21 点 action');
  await audio.click();
  await heard(430);
  const jack=[cardAt(0,0),cardAt(1,0),cardAt(0,11),cardAt(0,1),cardAt(1,1),cardAt(0,7)];
  await start('blackjack',3,startBlackjack(3,{dealer:2,deck:[...jack,...deck52().filter(card=>!jack.includes(card)),52,53]}));
  await act(0,{kind:'concede'},undefined,192);
  const instant=startBlackjack(3,{dealer:0,deck:[0,1,52,2,3,53,...deck52().slice(4)]});
  const seating={...table,id:'blackjack-instant',round:0,phase:'seating',match:null,result:null};
  await publish(seating);await pause();await clearAudio();
  await publish({...seating,round:1,phase:'finished',match:rule.view(instant,0),result:instant.outcome});
  await heard(430);
  await heard(450);
  await page.getByText('庄家起手双王 · 直接结算',{exact:true}).waitFor();
  for(const game of ['sichuan','riichi']){
    await start(game,4,game==='riichi'?startRiichi({dealer:0}):undefined);
    if(game==='sichuan')for(let i=0;i<4;i++)await act(i,{kind:'lack',suit:0});
    await act(match.turn,{kind:'discard',tile:rule.view(match,match.turn).options.find(o=>o.kind==='discard').tiles[0]},'discard',184);
  }
  for(const game of ['xiangqi','jieqi']){
    await start(game,2);
    await act(0,{from:54,to:45},game==='xiangqi'?'move':'reveal',game==='xiangqi'?25:90);
    const rules=page.getByRole('button',{name:'规则',exact:true});
    await rules.click();
    await page.getByRole('button',{name:'关闭',exact:true}).click();
    await page.getByRole('dialog',{name:'本桌规则'}).waitFor({state:'hidden'});
  }
  if(!video){
    // Render public snapshots as a spectator, with no private hand available at either end.
    await start('sevens',3,undefined,-1);
    const covered={...table,revision:table.revision+1,match:{...table.match,ply:table.match.ply+1,
      last:{seat:0,kind:'cover'},coveredCounts:[1,0,0]}};
    assert.ok((await publish(covered)).includes('cover'));
    const cover=page.locator('[data-table-motion=cover]');
    assert.equal(await cover.locator('[data-face],[data-card]').count(),0);
    assert.equal(await cover.locator('.mm-classic-card-art').getAttribute('style'),'--card-position:85.71428571428571% 100%');
    await pause();
    await start('riichi',4,startRiichi({dealer:0}),-1);
    const pending=structuredClone(table);
    pending.revision++;pending.match.ply++;
    pending.match.rivers[0]=[9];pending.match.pending={source:0,tile:9,kind:'discard',until:null};
    assert.ok((await publish(pending)).includes('discard'));
    await pause();
    const claimed=structuredClone(pending);
    claimed.revision++;claimed.match.ply++;claimed.match.rivers[0]=[];claimed.match.pending=null;
    claimed.match.melds[1].push({kind:'pon',tiles:[9,9,9]});
    assert.ok((await publish(claimed)).includes('claim'));
    const catchUp=structuredClone(claimed);
    catchUp.revision+=3;catchUp.match.ply+=3;catchUp.match.rivers[2]=[5,5];
    assert.deepEqual(await publish(catchUp),[]);
    await start('xiangqi',2);
  }
  await page.emulateMedia({reducedMotion:'reduce'});
  match=video?rule.play(match,1,{from:27,to:36}):rule.play(match,0,{from:54,to:45});
  table={...table,match:rule.view(match,viewer),revision:table.revision+1};
  assert.deepEqual(await publish(table),[]);
  assert.deepEqual(errors,[]);
  const clip=page.video();
  await ctx.close();
  if(clip){await clip.saveAs(dir+'/牌桌动效实录.webm');await clip.delete();}
  console.log('PASS '+engine.name()+': 9 tables, audible actions, card effects, mute and playback recovery, privacy, and reduced motion');
}finally{await browser.close();}
