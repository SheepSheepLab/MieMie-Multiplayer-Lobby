import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {availableGameIds,games} from '../src/games/table.mjs';
import {playClimbing} from '../src/games/climbing.mjs';
import {startBlackjack} from '../src/games/blackjack.mjs';
import {cardAt,deck52,rankOf,suitOf} from '../src/games/cards.mjs';
import {sevensLaneState} from '../src/games/sevens.mjs';
import {startSichuan} from '../src/games/sichuan.mjs';
import {startRiichi} from '../src/games/riichi.mjs';

const engine=process.env.MIEMIE_UI_BROWSER==='webkit'?webkit:chromium;
const shots='test-results/game-room';
await mkdir(shots,{recursive:true});
const {outputFiles}=await build({
  stdin:{contents:`
    import {createGameRoom} from './src/games/game-room';
    import ui from './src/ui.css';
    import room from './src/games/game-room.css';
    import surfaces from './src/games/game-surfaces.css';
    const style=document.createElement('style');
    style.textContent=ui+'\\n'+room+'\\n'+surfaces;
    document.head.append(style);
    const view=createGameRoom(window,{send:(...args)=>{window.lastAction=args;},confirm:async()=>false,
      backToStory(){window.storyReturns=(window.storyReturns||0)+1;}});
    window.showTable=(table,rpTurn=false)=>{
      view.update({table,isHost:true,connected:true,busy:false,rpTurn,error:'',currency:null,onlineCount:table?.seats.length??4});
      view.show(document.querySelector('button'),()=>{});
    };
  `,resolveDir:process.cwd()},
  bundle:true,write:false,loader:{'.css':'text','.png':'dataurl','.jpg':'dataurl','.wav':'dataurl','.ttf':'dataurl'},target:['safari16','chrome110'],
});

// Keep the same deal and viewport while only prompts, choices and overlays change.
async function tableGeometry(stage) {
  return stage.evaluate(async element=>{
    await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const landmarks='.compass,.hand-tile,.river .tile,.mm-xq-match,.mm-xq-board,.play-space,.field,.hand-area,.played,.sevens-board,.poker-field';
    return [element,...element.querySelectorAll(landmarks)].map(node=>{
      const {x,y,width,height}=node.getBoundingClientRect();
      return {label:node.classList[0],rect:[x,y,width,height]};
    });
  });
}

function checkGeometry(before,after,label,failures) {
  assert.deepEqual(after.map(item=>item.label),before.map(item=>item.label),label);
  const differences=before.map(({label,rect},i)=>({label,delta:Math.max(...rect.map((v,k)=>Math.abs(v-after[i].rect[k])))}));
  const largest=differences.sort((a,b)=>b.delta-a.delta)[0];
  if(largest.delta>1) failures.push(label+' moved '+largest.label+' by '+largest.delta.toFixed(2)+'px');
}

// The local player label is anchored to the table even when the last row of cards disappears.
async function verifyOwnSeat(page, stage, table, variants, label) {
  let first;
  for (const match of [table.match, ...variants]) {
    await page.evaluate(value=>window.showTable(value), {...table, match});
    const seat = await stage.evaluate(async node=>{
      await new Promise(requestAnimationFrame);
      const element=node.querySelector('.own-row[data-self] .seat, .tray-foot[data-self] .player');
      const rect=element.getBoundingClientRect(), board=node.getBoundingClientRect();
      return {left:rect.left-board.left, top:rect.top-board.top, bottom:board.bottom-rect.bottom,
        input:getComputedStyle(element).pointerEvents};
    });
    assert.ok(Math.abs(seat.left-10)<=1&&Math.abs(seat.bottom-8)<=1,label+' table-relative seat '+JSON.stringify(seat));
    assert.equal(seat.input,'none',label+' hands remain clickable');
    if(first) assert.ok(Math.abs(first.top-seat.top)<=1,label+' seat stays on the same row when the hand changes');
    first=seat;
  }
  await page.evaluate(value=>window.showTable(value),table);
}

async function auditMahjong(page, dialog, game, failures) {
  const seats=['斜月三星洞的行者','弈秋','石泉','长夜未央的白榆与鲸'].map((name,i)=>
    ({id:String(i),name,online:true,ready:true,offlineUntil:null}));
  const rule=games[game];
  const base=game==='riichi'?startRiichi({dealer:0}):startSichuan({dealer:0});
  const projected=rule.view(base,0);
  const hand=[0,2,5,9,10,11,12,13,18,20,22,24,game==='riichi'?31:25,26];
  const faceCount=game==='riichi'?34:27;
  const rivers=[18,22,16,20].map((length,seat)=>Array.from({length},(_,i)=>(i*3+seat)%faceCount));
  const match={...projected,stage:'discard',turn:0,rivers,hand,drawn:26,options:[{kind:'discard',tiles:hand}],counts:[14,13,13,13]};
  if(game==='riichi'){
    match.indicators=[0,9,18,31,33];
    match.reachMarks=[5,null,8,6];
  }
  const table={id:game,revision:1,game,phase:'playing',round:1,mySeat:0,seats,stake:null,
    participants:seats,spectators:[],withdrawn:[],arena:false,match,result:null};
  const stage=dialog.locator('.mahjong');
  const publish=snapshot=>page.evaluate(value=>window.showTable(value),snapshot);
  const footer=dialog.locator('.mm-gm-footer');
  const viewports=[['wide',1120,940],['laptop',1366,768],['medium',566,694],
    ['phone',390,844],['compact',320,568],['landscape',844,390],['landscape-small',667,375]];
  for(const [layout,width,height] of viewports){
    const label=game+'/'+layout;
    await page.setViewportSize({width,height});
    await publish({...table,phase:'seating',round:0,match:null});
    const fixedFooter=await footer.boundingBox();
    const ready=dialog.locator('[slot="table-ready"] [data-game-act="ready"]');
    await ready.waitFor();
    const [button,area]=await Promise.all([ready.boundingBox(),stage.boundingBox()]);
    assert.ok(button.y>area.y+area.height*.35&&button.y<area.y+area.height*.65,label+' ready centered inside the table');
    await publish({...table,turnDeadline:Date.now()+30000});
    const withoutDraw={...match, hand:hand.slice(0,-1), drawn:null, counts:[13,13,13,13]};
    await verifyOwnSeat(page,stage,table,[withoutDraw],label);
    await publish({...table,turnDeadline:Date.now()+30000});
    const stable=await tableGeometry(stage);
    const compass=stage.locator('.compass');
    const dial=await compass.evaluate(node=>{
      const box=el=>el.getBoundingClientRect();
      const content=[...node.querySelectorAll('.pointer,.compass-text > *')];
      const rect=box(node);
      const inside=({left,right,top,bottom})=>left>=rect.left&&right<=rect.right&&top>=rect.top&&bottom<=rect.bottom;
      return {material:getComputedStyle(node).backgroundImage, width:rect.width, height:rect.height,
        overflow:content.filter(el=>!inside(box(el))).map(el=>el.textContent),
        collisions:content.flatMap((el,i)=>content.slice(i+1).filter(other=>{
          const a=box(el),b=box(other);
          return Math.min(a.right,b.right)-Math.max(a.left,b.left)>.5&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>.5;
        }).map(other=>el.textContent+'/'+other.textContent))};
    });
    assert.match(dial.material,/radial-gradient/);
    assert.match(dial.material,/linear-gradient/);
    assert.ok(Math.abs(dial.width-dial.height)<1,label+' square compass');
    if(layout==='landscape'||layout==='landscape-small'){
      const tile=await stage.locator('.river[data-side=south] .tile').first().boundingBox();
      // The accepted landscape baselines in CSS pixels, measured in the same game room.
      const oldWidth=layout==='landscape'?12.5:15.25,oldDial=layout==='landscape'?41.25:50.325;
      const ratio=tile.width/oldWidth;
      assert.ok(Math.abs(ratio-dial.width/oldDial)<.004,label+' compass and discard faces enlarge together');
      assert.ok(layout==='landscape'?Math.abs(ratio-1.5)<.003:ratio>1.3,label+' larger readable landscape discards');
    }
    assert.deepEqual(dial.overflow,[],label+' compass contents remain inside '+JSON.stringify(dial));
    assert.deepEqual(dial.collisions,[],label+' wind markers stay clear of the center '+JSON.stringify(dial));
    assert.equal(await compass.locator('.compass-text strong').textContent(),String(match.tilesLeft));
    if(layout==='phone'){
      const sides=['south','east','north','west'], winds=['东','南','西','北'];
      for(let viewer=0;viewer<4;viewer++){
        const dealer=2;
        for(let turn=0;turn<4;turn++){
          const current={...match,stage:'discard',turn,dealer,tilesLeft:match.tilesLeft-turn};
          await publish({...table,mySeat:viewer,match:current});
          const lit=compass.locator('.pointer[data-lit]');
          assert.equal(await lit.count(),1,label+' exactly one active wind');
          assert.ok((await lit.getAttribute('class')).split(' ').includes(sides[(turn-viewer+4)%4]));
          assert.equal(await lit.textContent(),winds[(turn-dealer+4)%4]);
          assert.equal(await compass.locator('.compass-text strong').textContent(),String(current.tilesLeft));
        }
      }
      const pending={...match,stage:'claim',turn:-1,pending:{source:2,tile:1,kind:'discard',until:null},options:[]};
      await publish({...table,mySeat:1,match:pending});
      assert.equal(await compass.locator('.pointer.east[data-lit]').count(),1,label+' response window marks the discard source');
      if(game==='sichuan'){
        for(const [phase,caption] of [['exchange','换三张'],['lack','定缺']]){
          await publish({...table,match:{...match,stage:phase,turn:-1,pending:null,options:[]}});
          assert.equal(await compass.locator('.pointer[data-lit]').count(),0);
          assert.equal(await compass.locator('.compass-text > span').textContent(),caption);
        }
      }
      await publish({...table,match:{...match,turn:2}});
      for(const [preference,turn] of [['no-preference',0],['reduce',1]]){
        await page.emulateMedia({reducedMotion:preference});
        await page.waitForFunction(pref=>matchMedia('(prefers-reduced-motion: reduce)').matches===(pref==='reduce'),preference);
        const motion=await page.evaluate(async ({table,turn})=>{
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          const animate=Element.prototype.animate;
          const durations=[];
          Element.prototype.animate=function(...args){
            const animation=animate.apply(this,args);
            if(this.matches('.compass .pointer[data-lit]'))durations.push(animation.effect.getTiming().duration);
            return animation;
          };
          try { window.showTable({...table,match:{...table.match,turn}}); }
          finally { Element.prototype.animate=animate; }
          const stage=document.querySelector('.mm-desk-stage').shadowRoot;
          return {durations, lit:stage.querySelector('.pointer[data-lit]')?.className,
            reduced:matchMedia('(prefers-reduced-motion: reduce)').matches};
        },{table,turn});
        assert.equal(motion.reduced,preference==='reduce');
        assert.equal(motion.lit,'pointer '+sides[turn]);
        assert.deepEqual(motion.durations,preference==='reduce'?[]:[200],label+' turn illumination respects reduced motion '+JSON.stringify(motion));
      }
      await publish({...table,turnDeadline:Date.now()+30000});
    }
    const rulesButton=dialog.getByRole('button',{name:'规则',exact:true});
    await rulesButton.click();
    const rules=dialog.getByRole('dialog',{name:`本桌规则 · ${game==='riichi'?'日本麻将':'四川麻将'}`,exact:true});
    await rules.waitFor();
    checkGeometry(stable,await tableGeometry(stage),label+' rules overlay',failures);
    if(layout==='phone')await rules.getByRole('button',{name:'返回牌桌',exact:true}).click();
    else await page.keyboard.press('Escape');
    await rules.waitFor({state:'hidden'});
    assert.ok(await rulesButton.evaluate(button=>button.matches(':focus')),label+' closing the rules restores focus');
    const menu=dialog.getByRole('button',{name:'桌上菜单'});
    await menu.click();
    const panel=await dialog.getByRole('group',{name:'桌上操作'}).boundingBox();
    const content=await dialog.locator('.mm-gm-body').boundingBox();
    const exit=dialog.getByRole('button',{name:game==='riichi'?'退出东风场':'退出本局',exact:true});
    assert.ok(panel.x>=content.x&&panel.x+panel.width<=content.x+content.width,label+' right-hand menu stays on the table');
    await exit.click({trial:true});
    await page.keyboard.press('Escape');
    await dialog.getByRole('timer',{name:'剩余时间'}).waitFor();
    const layoutStats=await stage.evaluate(board=>{
      const box=node=>node.getBoundingClientRect();
      const body=board.getRootNode().host.parentElement;
      const surface=box(board);
      const inside=(outer,inner)=>inner.left>=outer.left-1&&inner.right<=outer.right+1&&inner.top>=outer.top-1&&inner.bottom<=outer.bottom+1;
      const hands=[...board.querySelectorAll('.hand-tile')].map(box);
      const seats=[...board.querySelectorAll('.player')];
      return {
        sides:seats.map(seat=>seat.classList[1]).sort(),
        allVisible:seats.every(seat=>inside(surface,box(seat)))&&hands.every(tile=>inside(surface,tile)),
        overflow:[...seats,...board.querySelectorAll('.hand-tile')].filter(node=>!inside(surface,box(node))).map(node=>[node.className,box(node).toJSON()]),
        surface:surface.toJSON(),depth:body.scrollHeight-body.clientHeight,
        handRows:new Set(hands.map(tile=>tile.top)).size,
        handBottom:surface.bottom-Math.max(...hands.map(tile=>tile.bottom)),
        handHit:[...board.querySelectorAll('.hand-tile')].every(tile=>{
          const r=box(tile);
          return board.getRootNode().elementFromPoint(r.x+r.width/2,r.bottom-2)?.closest('.hand-tile')===tile;
        }),
        tileRatio:hands[0].width/hands[0].height,
      };
    });
    assert.deepEqual(layoutStats.sides,['east','north','south','west'],label);
    assert.ok(layoutStats.allVisible&&layoutStats.depth<=1,label+' seating and hand fit in the viewport '+JSON.stringify(layoutStats));
    assert.equal(layoutStats.handRows,1,label);
    if(width>height){
      assert.ok(Math.abs(layoutStats.handBottom-layoutStats.surface.height*.06)<=1,label+' hand meets lower table baseline');
      assert.ok(layoutStats.handHit,label+' both side overlays pass input to the lowest part of each tile');
    }
    assert.ok(Math.abs(layoutStats.tileRatio-90/130)<.015,label+' original hand tile proportions');

    if(layout==='compact'||layout==='landscape-small'||layout==='landscape'){
      const drawn=stage.locator('.hand-tile[data-drawn]');
      const box=await drawn.boundingBox();
      await page.evaluate(()=>{window.lastAction=null;});
      await page.mouse.click(box.x+box.width/2,box.y+box.height-3);
      assert.equal(await drawn.getAttribute('aria-pressed'),'true');
      if(layout.startsWith('landscape')){
        const glyph=await drawn.locator('.glyph').boundingBox();
        const turn=await stage.locator('.turn-line').boundingBox();
        assert.ok(glyph.y-turn.y-turn.height>=4,label+' selected tile clears the turn message and timer');
      }
      if(layout==='compact'){
        await page.mouse.click(box.x+box.width/2,box.y+box.height-3);
      }else{
        const center=await stage.locator('.compass').boundingBox();
        await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
        await page.mouse.down();
        await page.mouse.move(box.x+box.width/2,box.y+box.height/2-26,{steps:5});
        await page.mouse.move(center.x+center.width/2,center.y+center.height/2,{steps:10});
        await page.mouse.up();
      }
      assert.deepEqual(await page.evaluate(()=>window.lastAction),['play',{kind:'discard',tile:26}],label);
    }

    const quiet={...match,stage:'claim',turn:-1,window:match.window+1,pending:null,options:[]};
    await publish({...table,match:quiet});
    const geometry=await tableGeometry(stage);
    const opts=[{kind:'pon'},{kind:'open'},{kind:game==='riichi'?'ron':'hu'},{kind:'pass'}];
    if(game==='riichi')opts.unshift(...[[2,3],[3,5],[5,6]].map(using=>({kind:'chi',tile:using[0],using})));
    const claim={...quiet,pending:{source:1,tile:4,kind:'discard',until:Date.now()+15000},options:opts};
    await publish({...table,match:claim});
    checkGeometry(geometry,await tableGeometry(stage),label+' claims do not move the table',failures);
    assert.equal(await stage.locator('.medallion').count(),opts.length,label);
    assert.ok(await stage.evaluate(board=>{
      const hand=board.querySelector('.hand-row').getBoundingClientRect();
      const rect=board.getBoundingClientRect();
      return [...board.querySelectorAll('.medallion')].every(button=>{
        const bounds=button.getBoundingClientRect();
        return bounds.bottom<=hand.top && bounds.left>=rect.left && bounds.right<=rect.right
          && button.contains(board.getRootNode().elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2));
      });
    }),label+' all call buttons are clickable above the hand');
    assert.equal(await stage.getByRole('button',{name:'打出',exact:true}).count(),0);
    if(['wide','phone','landscape'].includes(layout)){
      await dialog.screenshot({path:`${shots}/integrated-${game}-${layout}-${engine.name()}.png`});
    }

    const scale=await stage.locator('.court').evaluate(court=>court.style.getPropertyValue('--river-unit'));
    const dense=Array.from({length:4},()=>Array.from({length:36},(_,i)=>i%faceCount));
    const publicMatch={...claim,rivers:dense,options:[],hand:[],drawn:null};
    await publish({...table,mySeat:-1,match:publicMatch});
    assert.equal(await stage.locator('.hand-tile').count(),0,label+' spectator has no private hand');
    assert.equal(await stage.locator('.river .tile').count(),144,label);
    assert.equal(await stage.locator('.court').evaluate(court=>court.style.getPropertyValue('--river-unit')),scale,label+' discards use one fixed scale');
    const misplaced=await stage.locator('.river').evaluateAll(rivers=>rivers.flatMap(river=>{
      const area=river.getBoundingClientRect();
      const centers=new Set();
      return [...river.children].flatMap((tile,index)=>{
        if(!tile.style.left||!tile.style.top)return [[river.dataset.side,index,'unplaced',area.height]];
        const box=tile.getBoundingClientRect();
        if(box.left<area.left-1 || box.right>area.right+1 || box.top<area.top-1 || box.bottom>area.bottom+1)
          return [[river.dataset.side,index,'outside',box.top-area.top,box.bottom-area.bottom]];
        const position=tile.style.left+'/'+tile.style.top;
        if(centers.has(position))return [[river.dataset.side,index,'duplicate']];
        centers.add(position);
        return [];
      });
    }));
    assert.deepEqual(misplaced,[],label+' every discard has a distinct place in its river, size '+scale);
    if(layout.startsWith('landscape')){
      const occluded=await stage.evaluate(board=>{
        const badges=[...board.querySelectorAll('.court .player')].map(node=>node.getBoundingClientRect());
        return [...board.querySelectorAll('.river .tile')].filter(node=>{
          const r=node.getBoundingClientRect();
          return badges.some(b=>Math.min(r.right,b.right)-Math.max(r.left,b.left)>1
            &&Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top)>1);
        }).map(tile=>tile.parentElement.dataset.side);
      });
      assert.deepEqual(occluded,[],label+' all four full rivers remain clear of the player badges');
    }
    if(game==='riichi'&&layout==='wide'){
      const between={...table,match:{...match,stage:'between',options:[{kind:'continue'}],submitted:[false,false,false,false],
        handResult:{kind:'draw',tenpai:[false,false,false,false],delta:[0,0,0,0]}}};
      await publish(between);
      const confirm=stage.getByRole('button',{name:'继续东风场'});
      const original=await confirm.elementHandle();
      await publish({...between,revision:2,match:{...between.match,ply:between.match.ply+1,submitted:[false,true,false,false]}});
      assert.ok(await original.evaluate(button=>button.isConnected),label+' a teammate confirming leaves your button mounted');
      await confirm.click();
      assert.deepEqual(await page.evaluate(()=>window.lastAction),['play',{kind:'continue'}]);
    }
    await publish({...table,phase:'finished',canReplay:true,match:{...publicMatch,stage:'finished'},
      result:{winners:[0],losers:[1],reason:game==='riichi'?'riichi-east':'sichuan-claim',points:[6,-2,-2,-2]}});
    await stage.getByRole('button',{name:'离开牌桌'}).waitFor();
    await stage.getByRole('button',{name:'再来一局'}).waitFor();
    if(layout==='wide'){
      await stage.getByRole('button',{name:'再来一局'}).click();
      assert.deepEqual(await page.evaluate(()=>window.lastAction),['replay',{acceptStake:false}]);
    }
    assert.equal(await dialog.locator('[slot="table-ready"]').count(),0,label+' no duplicate ready controls');
    assert.deepEqual(await footer.boundingBox(),fixedFooter,label+' fixed game room footer');
  }
  await footer.getByRole('button').click();
}

async function auditStoryReturn(page,dialog){
  const seats=['松风','青禾'].map((name,index)=>({id:String(index),name,online:true,ready:true,offlineUntil:null}));
  const table={id:'rp-hud',round:1,revision:1,phase:'playing',game:'xiangqi',mySeat:0,seats,participants:seats,
    spectators:[],withdrawn:[],arena:false,result:null,match:games.xiangqi.view(games.xiangqi.start(2,1),0)};
  const change=rp=>page.evaluate(([t,r])=>window.showTable(t,r),[table,rp]);
  const control=dialog.locator('[data-game-hud] .mm-gm-footer button');
  for(const [width,height] of [[1120,940],[900,560],[780,375],[390,844],[320,568]]){
    await page.setViewportSize({width,height});
    await change(false);
    assert.ok(await dialog.locator('.mm-hud-title strong').isVisible());
    assert.equal(await dialog.locator('.mm-hud-title .mm-hud-kind').isVisible(),width>900);
    await change(true);
    const text=await control.locator('.mm-gm-footer-copy').innerText({timeout:1500});
    assert.equal(text.replace(/\s+/g,''),width>height?'轮到你行动·返回剧情':'返回剧情');
    const box=await control.boundingBox(),icon=await control.locator('.mm-gm-turn-icon').boundingBox();
    assert.ok(icon.width===32&&icon.height===32&&box.width>icon.width+44);
    assert.equal(await control.getAttribute('aria-label'),'轮到你行动，返回剧情');
    assert.equal(await control.locator('.mm-gm-turn-flash').evaluate(el=>el.getAnimations({subtree:true}).length),0);
    await dialog.screenshot({path:`${shots}/room-rp-hud-${width}-${engine.name()}.png`});
  }
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.waitForFunction(()=>!matchMedia('(prefers-reduced-motion: reduce)').matches);
  for(const [width,height] of [[1120,940],[780,375],[390,844]]){
    await page.setViewportSize({width,height});
    await change(false);
    const motion=await page.evaluate(t=>{
      window.showTable(t,true);
      const hud=document.querySelector('.mm-hud-left'),el=hud.querySelector('.mm-gm-turn-flash'),bolt=hud.querySelector('.mm-gm-turn-icon');
      const nodes=Array.from(el.children),layers=nodes.map(x=>x.getAnimations()[0]);
      window.showTable({...t,revision:t.revision+1},true);
      const animations=el.getAnimations({subtree:true});
      animations.forEach(a=>a.pause());
      const center=node=>{const r=node.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2];};
      const [x,y]=center(bolt);
      const samples=[0,60,120,275,515,860,1119].map(time=>{
        animations.forEach(a=>a.currentTime=time);
        const offsets=nodes.map(node=>{const [cx,cy]=center(node);return Math.hypot(cx-x,cy-y);});
        const core=nodes[1];
        return {offsets,coreWidth:core.getBoundingClientRect().width,opacity:Number(getComputedStyle(core).opacity)};
      });
      return {width:el.offsetWidth,hud:bolt.closest('button').offsetWidth,bolt:bolt.offsetWidth,samples,
        same:layers.every((a,i)=>a===nodes[i].getAnimations()[0]),durations:layers.map(a=>a.effect.getTiming().duration),clip:getComputedStyle(el.parentElement).overflow};
    },table);
    assert.deepEqual(motion.durations,[1120,1120,1120]);
    assert.ok(motion.width>=motion.hud&&motion.same&&motion.clip==='visible',JSON.stringify(motion));
    assert.ok(motion.samples.every(s=>s.offsets.every(offset=>offset<1)),JSON.stringify(motion));
    const [start,,peak]=motion.samples;
    assert.ok(start.coreWidth<=motion.bolt&&peak.coreWidth>motion.bolt*2&&peak.opacity>.9&&motion.samples.at(-1).coreWidth<=motion.bolt,JSON.stringify(motion));
  }
  await control.locator('.mm-gm-footer-copy').click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.storyReturns),1);
  await page.emulateMedia({reducedMotion:'reduce'});
  console.log('PASS RP HUD: 5 viewports, 1120ms flash centered on the bolt throughout, stable updates, reduced motion and story return');
}

const browser=await engine.launch();
const errors=[];
const failures=[];
try {
  const page=await browser.newPage({viewport:{width:1120,height:940},reducedMotion:'reduce'});
  page.on('pageerror',error=>errors.push(error.message));
  await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#08131b"><button type="button">游戏室</button></body>');
  await page.addScriptTag({content:outputFiles[0].text});
  const dialog=page.locator('.mm-game-dialog');
  const playerHandByViewport=new Map();
  const scenarios=[
    ['xiangqi',2],['jieqi',2],['sevens',3],['sevens',4],['landlord',3],['fast',4],['holdem',4],['blackjack',4],
    ['sichuan',4],['riichi',4],
  ].filter(([game])=>process.env.MIEMIE_VISUAL_MAHJONG_ONLY!=='1'||game==='sichuan'||game==='riichi');
  await page.evaluate(()=>window.showTable(null));
  assert.deepEqual(await dialog.locator('[data-game-card]').evaluateAll(cards=>cards.map(card=>card.dataset.gameCard)),availableGameIds);
  for(const width of [1120,390,320]){
    await page.setViewportSize({width,height:width===320?568:844});
    const grid=dialog.locator('.gm-grid');
    const cards=grid.locator('[data-game-card]');
    const rows=await cards.evaluateAll(items=>items.map(item=>Math.round(item.getBoundingClientRect().top)));
    assert.deepEqual([...new Set(rows)].map(top=>rows.filter(y=>y===top).length),[3,3,3]);
    const footer=dialog.locator('.mm-gm-footer'), top=await footer.boundingBox();
    const [hideBox,openBox]=await Promise.all(['hide','open'].map(action=>footer.locator('[data-game-act="'+action+'"]').boundingBox()));
    assert.ok(hideBox.x+hideBox.width<=openBox.x&&Math.abs(hideBox.y-openBox.y)<1,'dock actions share a row at '+width);
    await dialog.locator('.mm-gm-body').evaluate(body=>body.scrollTop=body.scrollHeight);
    assert.deepEqual(await footer.boundingBox(),top);
    await dialog.locator('.mm-gm-body').evaluate(body=>body.scrollTop=0);
    await dialog.screenshot({path:`${shots}/room-catalog-${width}-${engine.name()}.png`});
  }
  await page.evaluate(()=>window.showTable(null,true));
  assert.ok(await dialog.getByText('轮到你行动',{exact:true}).isVisible());
  const storyBox=await dialog.locator('.mm-gm-footer [data-game-act="story"]').boundingBox();
  const openBox=await dialog.locator('.mm-gm-footer [data-game-act="open"]').boundingBox();
  assert.ok(storyBox.x>=0&&storyBox.x+storyBox.width<=openBox.x&&openBox.x+openBox.width<=320&&Math.abs(storyBox.y-openBox.y)<1);
  await page.evaluate(()=>window.showTable(null));
  await dialog.getByText('AI 填补空位',{exact:true}).click();
  assert.equal(await dialog.locator('[data-game-act="ai-fill"]').getAttribute('aria-checked'),'true');
  assert.equal(await dialog.locator('[data-game-act="stake"]').count(),0);
  await dialog.getByRole('switch',{name:'AI 填补空位'}).click();
  await dialog.getByText('RP 虚拟金钱',{exact:true}).click();
  await dialog.locator('[data-game-act="stake:custom"]').click();
  const amount=dialog.locator('[data-stake-field="amount"]'), open=dialog.locator('[data-game-act="open"]');
  await amount.fill('0');assert.ok(await open.isDisabled());
  assert.equal(await dialog.locator('[data-stake-limit]').textContent(),'请输入正整数本金');
  await amount.fill('9007199254740993');assert.ok(await open.isDisabled());
  assert.match(await dialog.locator('[data-stake-limit]').textContent(),/精确/);
  const principal='9007199254740991';
  await amount.fill(principal);
  assert.ok(await open.isEnabled());
  assert.match((await dialog.locator('[data-stake-limit]').textContent()).replaceAll(',',''),new RegExp(principal));
  await amount.fill('88');assert.ok(await open.isEnabled());
  await dialog.getByText('币种与换算',{exact:true}).click();
  await dialog.locator('[data-stake-field="base"]').fill('铜币');
  const rates=dialog.locator('[data-stake-field="rates"]');
  await rates.fill('1 金币 =');assert.ok(await open.isDisabled());
  await rates.fill('1 金币 = 100 铜币');assert.ok(await open.isEnabled());
  await amount.fill(principal);
  await open.click();
  assert.deepEqual(await page.evaluate(()=>window.lastAction),['open',{game:'xiangqi',aiFill:false,exchange:false,
    stake:{amount:Number(principal),base:'铜币',rates:'1 金币 = 100 铜币'}}]);
  await auditStoryReturn(page,dialog);
  if(process.env.MIEMIE_VISUAL_CATALOG_ONLY==='1'){
    scenarios.length=0;
    console.log('PASS catalog: 3x3 grid and horizontal dock at 1120/390/320, labeled switches and real stake validation');
  }
  for(const [game,count] of scenarios){
    if(game==='sichuan'||game==='riichi'){
      await auditMahjong(page,dialog,game,failures);
      continue;
    }
    const rule=games[game];
    let match=rule.start(count,1);
    if(game==='landlord')match=playClimbing(match,0,{kind:'bid',points:3});
    if(game==='landlord'||game==='fast'){
      const single=match.hands[match.turn].find(card=>card<52);
      match=rule.play(match,match.turn,{kind:'cards',cards:[single]});
    }
    if(game==='sevens'){
      // A and K are already on separate lanes, with court cards visible on the table.
      match.lanes=[{low:-1,high:8},{low:3,high:11},{low:5,high:7},{low:4,high:5}];
      const remaining=deck52().filter(card=>sevensLaneState(match.lanes[suitOf(card)],rankOf(card))!=='played');
      match.covered[1].push(remaining.pop());
      match.hands=match.hands.map((_,seat)=>remaining.filter((_,index)=>index%count===seat));
      match.ply=52-remaining.length;
      match.turn=0;
      match.last={seat:1,kind:'cards',cards:[cardAt(1,10)]};
    }
    if(game==='blackjack')match=startBlackjack(count,{dealer:1,deck:[...deck52(),52,53]});
    const projected=rule.view(match,0);
    const hasChess=game==='xiangqi'||game==='jieqi';
    if(game==='holdem') {
      projected.stage='river';projected.board=[3,13,22,41,42];projected.pot=188;projected.turn=0;
      projected.options={call:12,check:false,canRaise:true,min:24,max:100,canAllIn:true};
    }
    const names=['斜月三星洞的行者','弈秋','石泉','长夜未央的白榆与鲸'];
    const seats=names.slice(0,count).map((name,i)=>({id:String(i),name,online:true,ready:true,offlineUntil:null}));
    const table={id:game,revision:1,game,phase:'playing',round:1,mySeat:0,seats,stake:null,
      participants:seats.map(({id,name})=>({id,name})),spectators:[],withdrawn:[],arena:false,match:projected,result:null};
    const boardGame=hasChess;
    const seating={...table,phase:'seating',revision:0,match:null,participants:[],round:0};
    const finished={...table,phase:'finished',revision:2,canReplay:true,
      match:rule.view(match,-1),result:{winners:[0],losers:[1],reason:'resigned',rotation:[]}};
    const stage=dialog.locator(boardGame?'.mm-xq-table':'.mm-desk-stage .table');
    let controls;
    const viewports=[['wide',1120,940],['laptop',1366,768],['medium',566,694],['phone',390,844],['compact',320,660],['landscape',844,390],['short-portrait',375,560]];
    if(game==='sevens')viewports.push(['landscape-small',667,375]);
    for(const [name,width,height] of viewports){
      // Change the size while the same live table is open.
      await page.setViewportSize({width,height});
      const footer=dialog.locator('.mm-gm-footer');
      await page.evaluate(table=>window.showTable(table),seating);
      const placement=await dialog.locator('[data-game-act="ready"]').evaluate(control=>{
        const desk=control.closest('.mm-gm-body');
        const c=control.getBoundingClientRect(), d=desk.getBoundingClientRect();
        return (c.y+c.height/2-d.y)/d.height;
      });
      assert.ok(placement>.32&&placement<.68,game+' ready at table center');
      const fixedFooter=await footer.boundingBox();
      await page.evaluate(({table,hasChess})=>window.showTable({
        ...table,
        ...(hasChess?{chessClock:{freeUntil:Date.now()+30000,bank:[180000,157000]}}:{}),
      }),{table,hasChess});
      if(!boardGame){
        const variants=game==='blackjack'
          ? [ {...projected,hands:projected.hands.map(hand=>({...hand,cards:[...hand.cards,4]}))} ]
          : [1,0].map(length=>({...projected,hand:projected.hand.slice(0,length)}));
        await verifyOwnSeat(page,stage,table,variants,game+'/'+name);
      }
      const original=await tableGeometry(stage);
      const hudLayout=await dialog.locator('[data-game-hud]').evaluate(hud=>{
        const q=selector=>hud.querySelector(selector), rect=selector=>q(selector).getBoundingClientRect();
        const midY=b=>(b.top+b.bottom)/2, title=rect('.mm-hud-title'),name=rect('.mm-hud-title strong'),round=rect('.mm-hud-round');
        const tools=rect('.mm-hud-tools'),bottom=rect('.mm-hud-bottom'),stat=rect('.mm-hud-center > .mm-hud-stat');
        const css=selector=>getComputedStyle(q(selector)),y=Math.abs(midY(name)-midY(round));
        return {font:[css('.mm-hud-title strong').fontSize,css('.mm-hud-round').fontSize],padding:css('.mm-hud-title').paddingInlineStart,
          titleHeight:css('.mm-hud-title').height,titleGap:css('.mm-hud-title').gap,toolsPadding:css('.mm-hud-tools').padding,
          y,gap:tools.left-title.right,round:q('.mm-hud-round').textContent,desktopType:css('.mm-hud-kind').display!=='none',
          bottomRow:Math.abs(midY(bottom)-midY(stat)),afterTitle:bottom.top-title.bottom,
          centerError:Math.abs((bottom.left+stat.right-hud.getBoundingClientRect().left-hud.getBoundingClientRect().right)/2)};
      });
      assert.deepEqual(hudLayout.font,['12px','10.5px'],game+'/'+name+' title font sizes');
      assert.equal(hudLayout.padding,'11px');assert.equal(hudLayout.titleHeight,'32px');assert.equal(hudLayout.titleGap,'6px');
      assert.equal(hudLayout.toolsPadding,'2px 4px');assert.equal(hudLayout.round,'第1局');
      assert.ok(hudLayout.y<=1&&hudLayout.gap>=2,game+'/'+name+' same-line title and separate tools '+JSON.stringify(hudLayout));
      if(width<=600&&height>width){
        assert.equal(hudLayout.desktopType,false);
        if(game==='landlord'){
          assert.ok(hudLayout.bottomRow<=1&&Math.abs(hudLayout.afterTitle-7)<=1&&hudLayout.centerError<=1,
            game+'/'+name+' centered bottom cards and multiplier '+JSON.stringify(hudLayout));
          const thirdRowGap=await stage.evaluate(table=>{
            const h=table.getRootNode().host.closest('.mm-game-dialog').querySelector('.mm-hud-center');
            const first=Math.min(...[...table.querySelectorAll('.opponents .seat')].map(seat=>seat.getBoundingClientRect().top));
            const play=table.querySelector('.play-space'),rail=play.getBoundingClientRect();
            const tracks=getComputedStyle(play).gridTemplateColumns.split(/\s+/).map(parseFloat);
            const halfCenters=[rail.left+tracks[0]/2,rail.right-tracks.at(-1)/2];
            const centers=[...table.querySelectorAll('.opponents .seat')].map(el=>{const b=el.getBoundingClientRect();return b.x+b.width/2}).sort((a,b)=>a-b);
            return {above:first-h.getBoundingClientRect().bottom,offsets:centers.map((c,i)=>c-halfCenters[i])};
          });
          assert.ok(Math.abs(thirdRowGap.above-4)<=1 && thirdRowGap.offsets.every(x=>Math.abs(x)<=1),
            game+'/'+name+' opponent row clearance and half centers '+JSON.stringify(thirdRowGap));
        }
      }
      if(game==='blackjack'){
        assert.equal(await stage.locator('.poker-field .card-strip .back').count(),1);
        assert.equal(await stage.locator('.hand-area .chip-hand .card').count(),2);
        const active=match.turn;
        const dealt=rule.play(structuredClone(match),active,{kind:'hit'});
        await page.evaluate(value=>window.showTable(value),{...table,mySeat:match.dealer,match:rule.view(dealt,match.dealer)});
        assert.equal(await stage.locator('.poker-field .card-strip').count(),0);
        const hand=stage.getByRole('group',{name:'你的庄家手牌'});
        assert.equal(await hand.locator('.card').count(),2);
        assert.equal(await hand.locator('.back').count(),0);
        assert.equal(await stage.locator(`.seat[data-seat="${active}"] .dealer-peek .back`).count(),2);
        assert.equal(await stage.locator(`.seat[data-seat="${active}"] .dealer-peek .card`).count(),1);
        assert.equal(await stage.getByRole('button',{name:'要牌',exact:true}).count(),0);
        await page.evaluate(value=>window.showTable(value),table);
        if(name==='compact'){
          const paired=startBlackjack(4,{dealer:1,deck:[0,7,8,17,13,9,5,24,1,14,26,27,39,2,40,15,22,10,29,31,36]});
          const mySeat=paired.turn;
          const split=rule.play(structuredClone(paired),mySeat,{kind:'split'});
          const fiveCards=structuredClone(split);
          for(let draw=0;draw<6;draw++)rule.play(fiveCards,mySeat,{kind:'hit'});
          for(const [splitWidth,splitHeight,face] of [[600,300,44],[320,568,42]]){
            await page.setViewportSize({width:splitWidth,height:splitHeight});
            const show=position=>page.evaluate(value=>window.showTable(value),{...table,mySeat,match:rule.view(position,mySeat)});
            await show(paired);
            await stage.getByRole('button',{name:'分牌',exact:true}).click();
            assert.deepEqual(await page.evaluate(()=>window.lastAction),['play',{kind:'split'}]);
            await show(split);
            await stage.getByRole('button',{name:'停牌',exact:true}).click();
            assert.deepEqual(await page.evaluate(()=>window.lastAction),['play',{kind:'stand'}]);
            await show(fiveCards);
            const hands=await stage.locator('.chip-hands[data-split] .chip-hand').evaluateAll(groups=>groups.map(group=>
              [...group.querySelectorAll('.card')].map(card=>{
                const {left,top,width,height}=card.getBoundingClientRect();
                const rank=card.getRootNode().elementFromPoint(left+6,top+7);
                return {width,height,rankVisible:card.contains(rank)};
              })));
            assert.deepEqual(hands.map(cards=>cards.length),[5,5]);
            assert.ok(hands.flat().every(card=>card.width===face&&Math.abs(card.height-face*1.4)<.25&&card.rankVisible),
              'split hands keep all ten full-size cards and visible corner ranks at '+splitWidth);
          }
          await page.setViewportSize({width,height});
          await page.evaluate(value=>window.showTable(value),table);
        }
      }
      if(name==='landscape'&&(game==='landlord'||game==='fast')){
        const six=[0,1,2,4,5,6];
        const ownAndOpponents=[];
        for(const seat of [0,1,count-1]){
          const lead={...projected.lead,seat,cards:six};
          await page.evaluate(value=>window.showTable(value),{...table,match:{...projected,lead}});
          ownAndOpponents.push(await stage.locator('.played .card').evaluateAll(cards=>cards.map(card=>{
            const {width,height,top}=card.getBoundingClientRect();
            return {width,height,top};
          })));
        }
        const [own,...opponents]=ownAndOpponents;
        assert.equal(own.length,6);
        for(const opponent of opponents){
          assert.equal(opponent.length,6);
          assert.equal(new Set(opponent.map(card=>card.top)).size,1,game+' six cards fit on one line in landscape');
          assert.ok(opponent.every(card=>Math.abs(card.width-own[0].width*1.5)<.5
            &&Math.abs(card.height-own[0].height*1.5)<.5),game+' opposing played faces are 150% in both dimensions');
        }
        await page.evaluate(value=>window.showTable(value),table);
      }
      const rulesButton=dialog.getByRole('button',{name:'规则',exact:true});
      if(hasChess&&width>height){
        const occupied=await dialog.locator('[data-board-clock]').evaluate(clock=>{
          const r=clock.getBoundingClientRect(),d=clock.closest('dialog');
          const intersects=(a,b)=>Math.min(a.right,b.right)>Math.max(a.left,b.left)+1&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top)+1;
          const names=[...d.querySelectorAll('.mm-table-seat-name')].map(el=>el.getBoundingClientRect());
          const status=[...d.querySelectorAll('.mm-board-state small,.mm-board-state [role=status]')].map(el=>el.getBoundingClientRect());
          return [...names,...status].some(a=>intersects(a,r))||names.some(n=>status.some(s=>intersects(n,s)));
        });
        assert.equal(occupied,false,game+'/'+name+' clock clears turn text and player names');
      }
      if(hasChess&&width<=390){
        await dialog.getByRole('timer').filter({hasText:/步时 \d+ 秒/}).waitFor();
        const centerHitsRule=await rulesButton.evaluate(button=>{
          const rect=button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
        });
        assert.ok(centerHitsRule,game+'/'+name+' live clock leaves center of rules button clickable');
        const title=await dialog.locator('[data-game-hud] .mm-hud-title').boundingBox();
        const turn=await dialog.locator('.mm-board-state').boundingBox();
        assert.ok(title.y+title.height<=turn.y,game+'/'+name+' table title clears the round and clock');
      }
      await rulesButton.click();
      const rules=dialog.getByRole('dialog',{name:/^本桌规则 · /});
      await rules.waitFor();
      checkGeometry(original,await tableGeometry(stage),game+'/'+name+' rules',failures);
      if(name==='phone')await rules.getByRole('button',{name:'返回牌桌',exact:true}).click();
      else await page.keyboard.press('Escape');
      await rules.waitFor({state:'hidden'});
      assert.ok(await rulesButton.evaluate(button=>button.matches(':focus')),game+'/'+name+' closing the rules restores focus');
      if(boardGame)assert.equal(await dialog.locator('.mm-board-stage + *').count(),0);
      const menu=dialog.getByRole('button',{name:'桌上菜单'});
      if(await menu.count()){
        await menu.click();
        const menuBox=await dialog.getByRole('group',{name:'桌上操作'}).boundingBox();
        const bodyBox=await dialog.locator('.mm-gm-body').boundingBox();
        assert.ok(menuBox.x>=bodyBox.x-1&&menuBox.x+menuBox.width<=bodyBox.x+bodyBox.width+1,game+' menu within table');
        if(['sevens','landlord','fast','blackjack'].includes(game))assert.ok(menuBox.width<95,game+' short menu');
        await page.keyboard.press('Escape');
      }
      if(hasChess)await dialog.getByRole('timer').filter({hasText:/步时 \d+ 秒/}).waitFor();
      if(hasChess)assert.deepEqual(await dialog.locator('[data-chess-bank]').allTextContents(),['2:37','3:00']);
      await page.evaluate(()=>document.fonts.ready);
      const layout=await stage.evaluate(stage=>{
        const scroll=(stage.getRootNode().host??stage).closest('.mm-gm-body');
        scroll.scrollTop=0;
        const viewport=scroll.getBoundingClientRect();
        const table=stage.getBoundingClientRect();
        const seats=[...stage.querySelectorAll('[data-table-seat],.seat[data-seat]')];
        const box=element=>element.getBoundingClientRect();
        const inside=(outer,inner,slack=1)=>inner.left>=outer.left-slack&&inner.right<=outer.right+slack
          &&inner.top>=outer.top-slack&&inner.bottom<=outer.bottom+slack;
        const overlap=(a,b)=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1;
        const hand=[...stage.querySelectorAll('.hand .card')];
        const playerCards=[...stage.querySelectorAll('.hand .card,.chip-hands .card')];
        const pair=[...stage.querySelectorAll('.hand-row > .card:nth-child(-n+2),.chip-hand .card-strip > .card:nth-child(-n+2)')].slice(0,2);
        const personalSeat=stage.querySelector('.own-row .seat.self');
        const pieces=[...stage.querySelectorAll('.mm-xq-piece')];
        const chess=stage.querySelector('.mm-xq-board');
        const glyph=chess?.querySelector('.mm-xq-piece:not(.covered) b');
        const glyphFits=!glyph||[...chess.querySelectorAll('.mm-xq-piece b')].every(ink=>
          box(ink).width<=box(ink.parentElement).width*.79&&box(ink).height<=box(ink.parentElement).height*.76);
        const poker=stage.querySelector('.poker-actions');
        const faceArt=[...stage.querySelectorAll('.card')];
        const hasFaceArt=faceArt.length>0&&faceArt.every(face=>{
          const art=face.querySelector('.mm-classic-card-art');
          return art&&box(art).width>0&&getComputedStyle(art).backgroundImage.startsWith('url("data:image/png;base64,');
        });
        const badgeIssues=seats.flatMap(seat=>{
          const parts=[...seat.querySelectorAll(':scope > .avatar,:scope > .seat-info,:scope > .turn-dot,:scope > .mm-xq-seat-emblem,:scope > .mm-table-seat-name,:scope > .mm-xq-seat-state')]
            .filter(part=>box(part).height>0);
          const name=seat.querySelector('strong');
          if (!name||box(name).width<10||parts.some((part,i)=>!inside(box(seat),box(part))
            ||parts.slice(i+1).some(other=>overlap(box(part),box(other))))) {
            return [name?.textContent];
          }
          return [];
        });
        return {
          badgeIssues,
          quietNames:seats.every(seat=>{
            const style=getComputedStyle(seat.querySelector('strong'));
            return parseFloat(style.fontSize)<=11 && Number(style.fontWeight)<=550;
          }),
          chessBalance:chess?{
            center:Math.abs((box(chess).left+box(chess).right-table.left-table.right)/2),
            ...(matchMedia('(max-width:600px) and (orientation:portrait)').matches
              ? {verticalCenter:Math.abs((box(seats[0]).top+box(seats[1]).bottom-viewport.top-viewport.bottom)/2)} : {}),
            gaps:Math.abs((box(chess).top-box(seats[0]).bottom)-(box(seats[1]).top-box(chess).bottom)),
            rails:Math.max(...seats.map(seat=>Math.abs(box(seat).left-box(chess).left)+Math.abs(box(seat).right-box(chess).right))),
          }:null,
          visibleCardFocus:[...stage.querySelectorAll('.field .played .card,.field .card-strip .card,.sevens-board,.chip-hands .card')].every(el=>
            inside(viewport,box(el)) && [...seats,...stage.querySelectorAll('.actions button')].every(other=>{
              if(!overlap(box(other),box(el)))return true;
              return el.closest('.chip-hands') && other.matches('.own-row .seat.self')
                && getComputedStyle(other).pointerEvents==='none' && box(el).bottom-box(other).top<=box(other).height/2+1;
            })),
          playerHand:playerCards.length?{
            width:box(playerCards[0]).width,height:box(playerCards[0]).height,
            step:pair.length===2?box(pair[1]).left-box(pair[0]).left:null,
            edge:personalSeat?box(playerCards.at(-1)).bottom-(box(personalSeat).top+box(personalSeat).height/2):null,
          }:null,
          publicCards:[...stage.querySelectorAll('.poker-field .card-strip > *')].map(card=>box(card).width),
          rowCounts:[...stage.querySelectorAll('.hand-row')].map(row=>row.childElementCount),

          boardAllVisible:!chess||inside(viewport,box(chess))&&box(seats[0]).bottom<=box(chess).top&&box(seats[1]).top>=box(chess).bottom,
          chessFont:glyph?getComputedStyle(glyph).fontFamily:null,glyphFits,
          pokerInline:!poker||(!poker.querySelector('input')&&inside(viewport,box(poker))
            &&[...poker.children].every(control=>inside(box(poker),box(control))&&Math.abs((box(control).top+box(control).bottom)/2-(box(poker).top+box(poker).bottom)/2)<2)),
          seats:seats.map(seat=>({name:seat.querySelector('strong')?.textContent,visible:inside(viewport,box(seat)),side:seat.dataset.tableSide??seat.dataset.seat,
            y:[Math.round(box(seat).top),Math.round(box(seat).bottom)]})),
          bodyY:[Math.round(viewport.top),Math.round(viewport.bottom)],
          clashes:seats.some((seat,i)=>seats.slice(i+1).some(other=>overlap(box(seat),box(other)))),
          documentScroll:scroll.scrollHeight-scroll.clientHeight,
          controls:[...stage.querySelectorAll('[data-game-act]')].map(control=>control.dataset.gameAct),
          spill:stage.scrollWidth-stage.clientWidth,
          rows:new Set(hand.map(tile=>Math.round(box(tile).top))).size,
          handCount:hand.length,
          handVisible:hand.every(tile=>inside(viewport,box(tile))),
          hasFaceArt,
          hasShadows:pieces.length===0||pieces.every(piece=>getComputedStyle(piece).boxShadow!=='none'),
          riverWords:[...stage.querySelectorAll('.mm-xq-lines span')].map(word=>box(word).x),
        };
      });
      const label=game+(game==='sevens'?' '+count+'p':'')+' / '+name;
      try{
        assert.equal(layout.seats.length,count,label);
        assert.equal(new Set(layout.seats.map(seat=>seat.side)).size,count,label);
        assert.ok(layout.seats.every(seat=>seat.visible&&seat.name),
          label+' visible seats '+JSON.stringify({body:layout.bodyY,seats:layout.seats}));
        assert.equal(layout.clashes,false,label+' seats overlap');
        assert.ok(layout.quietNames,label+' seat names stay secondary at all widths');
        assert.ok(layout.visibleCardFocus,label+' open cards are visible and clear of seats');
        assert.deepEqual(layout.badgeIssues,[],label+' avatar, name and state fit without overlap');
        assert.ok(layout.spill<=2,label+' horizontal overflow '+layout.spill);
        assert.ok(layout.hasShadows,label+' every chess piece casts a shadow');
        assert.ok(layout.documentScroll<=2,label+' no scrolling game body');
        if(layout.playerHand){
          const {width:cardWidth,height:cardHeight,step,edge}=layout.playerHand;
          assert.ok(Math.abs(cardHeight-cardWidth*1.4)<.25,label+' shared 5:7 hand card proportions');
          const reference=playerHandByViewport.get(name);
          if(reference){
            assert.ok(Math.abs(reference.width-cardWidth)<=1&&Math.abs(reference.height-cardHeight)<=1,
              label+' matches the same hand card dimensions '+JSON.stringify({reference,hand:layout.playerHand}));
            if(reference.step!==null&&step!==null)assert.ok(Math.abs(reference.step-step)<=1,label+' same exposed card spacing');
          }else playerHandByViewport.set(name,layout.playerHand);
          if(name==='landscape'&&['holdem','blackjack'].includes(game)){
            assert.ok(Math.abs(edge)<=1,label+' hand baseline matches the fixed player badge center');
            assert.ok(layout.publicCards.every(publicWidth=>publicWidth>=cardWidth-1),label+' dealer or public cards use the enlarged face');
          }
        }
        if(game==='xiangqi'||game==='jieqi'){
          assert.ok(layout.riverWords[1]-layout.riverWords[0]>40,label+' separate river labels');
          assert.ok(layout.boardAllVisible,label+' both seats and complete board in view');
          assert.ok(Object.values(layout.chessBalance).every(value=>value<=1),label+' centered board, aligned rails and equal gaps '+JSON.stringify(layout.chessBalance));
          assert.match(layout.chessFont,/MieMieBoardInk/,label+' ink typeface');
          assert.ok(layout.glyphFits,label+' ink fits inside every piece');
        }
        if(game==='sevens'){
          const cards=await stage.evaluate(element=>{
            const lanes=[...element.querySelectorAll('.sevens-lane')];
            const slots=lanes.flatMap(lane=>[...lane.querySelectorAll('[data-rank]')]);
            const hand=[...element.querySelectorAll('.hand .card')];
            const played=slots.flatMap(slot=>[...slot.querySelectorAll('.card')]);
            return {
              orders:lanes.map(lane=>[...lane.querySelectorAll('[data-rank]')].map(slot=>slot.dataset.rank).join(' ')),
              ratios:[...slots,...played].map(node=>{
                const {width,height}=node.getBoundingClientRect();
                return width/height;
              }),
              suitsOnTable:played.map(card=>card.getAttribute('aria-label')),
              atlases:[...new Set([...hand,...played].map(card=>
                getComputedStyle(card.querySelector('.mm-classic-card-art')).backgroundImage))],
              indices:slots.flatMap(slot=>[...slot.querySelectorAll('.lane-rank')]).filter(node=>getComputedStyle(node).display!=='none').map(node=>{
                const card=node.previousElementSibling.getBoundingClientRect(),index=node.getBoundingClientRect();
                return {coverage:index.width*index.height/(card.width*card.height),height:index.height};
              }),
            };
          });
          assert.deepEqual(cards.orders,Array(4).fill('A 2 3 4 5 6 7 8 9 10 J Q K'),label+' ace first and king last on every lane');
          assert.ok(cards.ratios.every(ratio=>Math.abs(ratio-102/152)<.025),label+' unchanged lane and played art proportions');
          assert.ok(cards.suitsOnTable.includes('黑桃A')&&cards.suitsOnTable.includes('红桃K'),label+' ace and king appear in the correct slots');
          assert.equal(cards.atlases.length,1,label+' hand and table use the same atlas');
          assert.match(cards.atlases[0],/^url\("data:image/);
          if(name==='phone'||name==='compact')assert.ok(cards.indices.length>0,label+' readable corner indices');
          const obscured=cards.indices.filter(index=>index.height<7||index.coverage>=.24);
          assert.deepEqual(obscured,[],label+' indices do not hide the card art');
        }
        if(game==='holdem')assert.ok(layout.pokerInline,label+' all poker actions in one row');
        if(!boardGame&&game!=='blackjack')assert.ok(layout.hasFaceArt,label+' classic playing cards');
        if(name==='compact'&&game==='landlord')assert.ok(layout.rows>=2&&layout.rows<=3&&layout.handVisible,label+' long hand');
        if(layout.rowCounts.length>1)assert.ok(Math.max(...layout.rowCounts)-Math.min(...layout.rowCounts)<=1,label+' balanced hand rows');
        if(controls)assert.deepEqual(layout.controls,controls,label+' retains the same actions');
        else controls=layout.controls;
      }catch(error){failures.push(error.message);}
      assert.equal(await dialog.isVisible(),true, label+' dialog stays open');
      await dialog.screenshot({timeout:5000,path:`${shots}/desk-audit-${game}${game==='sevens'&&count>2?'-'+count:''}-${name}-${engine.name()}.png`});
      if(game==='sevens'){
        const measure=()=>stage.evaluate(node=>{
          const box=el=>el.getBoundingClientRect();
          const center=(rect,axis)=>axis==='x'?(rect.left+rect.right)/2:(rect.top+rect.bottom)/2;
          const midX=center(box(node),'x');
          const rail=node.querySelector('.opponents'),board=box(node.querySelector('.sevens-board'));
          const status=box(node.querySelector('.turn-status')),top=box(rail).bottom;
          const hintButton=node.querySelector('[data-action=hint]'),playButton=node.querySelector('[data-action=play]');
          const hint=box(hintButton),play=box(playButton);
          const hits=(button,rect)=>button.disabled||button.contains(node.getRootNode().elementFromPoint(center(rect,'x'),center(rect,'y')));
          const own=node.querySelector('.own-row .seat');
          const ownRect=box(own);
          const hand=box(node.querySelector('.hand-area'));
          const handCards=[...node.querySelectorAll('.hand .card')].map(box);
          const leftmost=Math.min(...handCards.map(card=>card.left)),rightmost=Math.max(...handCards.map(card=>card.right));
          const players=[...rail.querySelectorAll('.seat')];
          const hud=node.getRootNode().host.closest('dialog').querySelector('[data-game-hud]');
          const title=box(hud.querySelector('.mm-hud-left')), tools=box(hud.querySelector('.mm-hud-right'));
          const railBox=box(rail);
          const clear=(a,b)=>a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top;
          return {
            compactLandscape:node.hasAttribute('data-compact-landscape'),
            ownEdge:ownRect.left-box(node).left,
            ownPointer:getComputedStyle(own).pointerEvents,
            ownGap:box(node).bottom-ownRect.bottom,
            ownStats:[own.querySelector('.seat-count').textContent,own.querySelector('.seat-covered').textContent],
            statSizes:[own,...players].map(seat=>getComputedStyle(seat.querySelector('.seat-meta')).fontSize),
            headerFits:clear(railBox,title)&&clear(railBox,tools),
            centered:[center(box(rail),'x')-midX,center(board,'x')-midX,center(status,'x')-midX],
            gaps:[board.top-top,status.top-board.bottom],
            aligned:players.every(seat=>box(seat).top===box(players[0]).top && box(seat).bottom===top),
            hands:players.map(seat=>seat.querySelector('.seat-count').textContent),
            covered:players.map(seat=>seat.querySelector('.seat-covered').textContent),
            active:players.filter(seat=>seat.hasAttribute('data-turn')).map(seat=>Number(seat.dataset.seat)),
            glow:players.map(seat=>getComputedStyle(seat.querySelector('.avatar')).boxShadow),
            surface:players.map(seat=>getComputedStyle(seat).borderTopColor),
            aside:hint.right<=leftmost+1&&play.left>=rightmost-1&&Math.abs(center(hint,'y')-center(hand,'y'))<1,
            actionTargets:hits(hintButton,hint)&&hits(playButton,play),
            centeredButtons:Math.abs(hint.top-play.top)<1&&Math.abs(midX-(hint.left+play.right)/2)<13,
          };
        });
        const first=await measure();
        assert.equal(first.hands.length,count-1,label+' all opposing seats on one rail');
        assert.ok(Math.abs(first.ownEdge-10)<=1&&Math.abs(first.ownGap-8)<=1,
          label+' own counts stay in the lower-left corner of the table '+JSON.stringify([first.ownEdge,first.ownGap]));
        assert.equal(first.ownPointer,'none',label+' seat overlay lets card input through');
        assert.deepEqual(first.ownStats,[`手牌 ${table.match.hand.length}`,'扣牌 0'],label+' own counts shown together');
        assert.ok(first.statSizes.every(size=>size===first.statSizes[0]),label+' own and opponent counts use the same size');
        assert.ok(first.hands.every(text=>/^手牌 \d+$/.test(text)),label+' remaining card counts');
        assert.deepEqual(first.covered,Array.from({length:count-1},(_,index)=>index===0?'扣牌 1':'扣牌 0'),label+' covered count including zero');
        const centered=first.compactLandscape?first.centered.slice(0,2):first.centered;
        assert.ok(centered.every(delta=>Math.abs(delta)<=1.5),label+' centered rail and board '+JSON.stringify(centered));
        assert.ok(first.aligned&&first.gaps.every(gap=>gap>=0),label+' separated rail, board and turn status '+JSON.stringify(first.gaps));
        if(!first.compactLandscape)assert.ok(Math.abs(first.gaps[0]-first.gaps[1])<=1.5,label+' balanced vertical play area');
        assert.ok(name.startsWith('landscape')?first.aside:first.centeredButtons,label+' buttons straddle the hand in landscape');
        assert.ok(first.actionTargets,label+' transparent hand area leaves enabled buttons clickable');
        if(name.startsWith('landscape'))assert.ok(first.headerFits,label+' opponent rail clears the menu and score');
        const updated={...table,revision:5,match:{...table.match,turn:1}};
        await page.evaluate(table=>window.showTable(table),updated);
        const next=await measure();
        assert.deepEqual(first.active,[],label+' no opponent highlighted during your turn');
        assert.deepEqual(next.active,[1],label+' one highlighted opponent on their turn');
        assert.notEqual(next.glow[0],first.glow[0],label+' active avatar is visibly highlighted');
        assert.deepEqual(next.surface,first.surface,label+' active turn keeps seat surface intact');
        assert.deepEqual(next.glow.slice(1),first.glow.slice(1),label+' other seats keep their neutral borders');
        if(count===4&&['phone','landscape'].includes(name)){
          await dialog.screenshot({path:`${shots}/sevens-four-${name}-${engine.name()}.png`});
        }
        await page.evaluate(table=>window.showTable(table),table);
      }
      const show=async snapshot=>{await page.evaluate(table=>window.showTable(table),snapshot);return tableGeometry(stage);};
      {
        const quiet=await show({...table,match:{...projected,last:null}});
        const last={kind:hasChess?'move':game==='holdem'?'call':game==='blackjack'?'stand':'pass',seat:1};
        const notified={...table,turnDeadline:Date.now()+30000,match:hasChess?projected:{...projected,last},
          ...(hasChess?{chessClock:{freeUntil:Date.now()+30000,bank:[180000,157000]},spectators:[{id:'s',name:'观战者'}]}:{})};
        if(game==='landlord'||game==='fast'){
          checkGeometry(quiet,await show({...notified,match:{...projected,last:null}}),label+' 计时',failures);
          await show(notified);
          const fits=await stage.locator('.field').evaluate(field=>{
            const deck=field.querySelector('.trick').getBoundingClientRect();
            const notice=field.querySelector('.announcement').getBoundingClientRect();
            const bounds=field.getBoundingClientRect();
            return deck.bottom<=notice.top+1||deck.right<=notice.left+1||notice.right<=deck.left+1
              || bounds.bottom-notice.bottom>=0&&deck.top>=notice.bottom-1;
          });
          assert.ok(fits,label+' 过牌提示避开已出牌');
        }else checkGeometry(quiet,await show(notified),label+' 行动提示与计时',failures);
        if(hasChess){
          await show({...notified,match:{...projected,captures:['rr','rr','rp','rp','rp','rp','rp','rn','rc','ra','rb','rk','br','bp','bp','bn','bc','ba','bb','bk']}});
          const groups=await stage.locator('.mm-xq-captures').evaluateAll(strips=>strips.map(strip=>{
            const bounds=strip.closest('.mm-xq-seat').getBoundingClientRect();
            const name=strip.previousElementSibling.getBoundingClientRect();
            const clock=strip.nextElementSibling.getBoundingClientRect();
            const tiles=[...strip.querySelectorAll('[data-captured-piece]')];
            return {length:tiles.length,fit:tiles.every(tile=>{
              const r=tile.getBoundingClientRect();
              return r.left>=name.right&&r.right<=clock.left&&r.top>=bounds.top&&r.bottom<=bounds.bottom;
            })};
          }));
          assert.deepEqual(groups,[{length:7,fit:true},{length:7,fit:true}],label+' both capture strips fit between identity and clock');
          const badge=stage.locator('[data-captured-piece="rp"] .mm-xq-taken-count');
          assert.equal(await badge.textContent(),'5');
          assert.equal(await stage.locator('[data-captured-piece="br"] .mm-xq-taken-count').count(),0);
          assert.ok(await badge.evaluate(badge=>{
            const count=badge.getBoundingClientRect();
            return [...badge.closest('.mm-xq-captures').querySelectorAll('b')].every(ink=>{
              const glyph=ink.getBoundingClientRect();
              const overlap=Math.max(0,Math.min(count.right,glyph.right)-Math.max(count.left,glyph.left))
                *Math.max(0,Math.min(count.bottom,glyph.bottom)-Math.max(count.top,glyph.top));
              return overlap<glyph.width*glyph.height*.08;
            });
          }),label+' capture count stays off the glyph');
          if(name==='wide'||name==='phone')await dialog.screenshot({path:`${shots}/captures-${game}-${name}-${engine.name()}.png`});
          await show(table);
        }
        if(['landlord','fast','sevens'].includes(game)){
          const gap=()=>stage.locator('.hand-row').first().locator('[data-card]').evaluateAll(cards=>
            cards[1].offsetLeft-cards[0].offsetLeft);
          const fullGap=await gap();
          await show({...table,match:{...projected,hand:projected.hand.slice(0,3)}});
          assert.ok(Math.abs(await gap()-fullGap)<=1,label+' card step stays fixed as the hand shrinks');
          await show(table);
        }
        if(game==='fast'){
          const withJoker={...table,turnDeadline:Date.now()+30000,match:{...projected,turn:0,hand:[0,1,2,3,52,53]}};
          const unselected=await show(withJoker);
          await stage.locator('button[data-card="52"]').click();
          await stage.locator('button[data-card="53"]').click();
          assert.equal(await stage.locator('[data-wild]').count(),0,label+' joker ranks are chosen by the rules engine');
          checkGeometry(unselected,await tableGeometry(stage),label+' 选大小王',failures);
          await stage.locator('[data-action="play"]').click();
          assert.deepEqual(await page.evaluate(()=>window.lastAction),['play',{kind:'cards',cards:[52,53]}]);
        }
      }
      await page.evaluate(table=>window.showTable(table),finished);
      await dialog.getByRole('button',{name:'离开牌桌'}).waitFor({timeout:2500});
      assert.equal(await dialog.getByRole('button',{name:'再来一局'}).count(),1);
      assert.deepEqual(await footer.boundingBox(),fixedFooter);
      if(name==='compact'&&boardGame){
        await dialog.screenshot({path:`${shots}/desk-audit-${game}-result-${engine.name()}.png`});
      }
      assert.equal(await dialog.locator('.mm-gm-footer button').count(),1);
    }
    await dialog.locator('[data-game-act="hide"]').click();
    await dialog.waitFor({state:'hidden'});
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(failures,[]);
  console.log(`PASS ${engine.name()}: ${scenarios.length} live-layout scenarios, 7 viewports per table, visible seats and hands, fixed geometry, reachable controls`);
}finally{await browser.close();}
