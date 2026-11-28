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
    const view=createGameRoom(window,{send:(...args)=>{window.lastAction=args;},confirm:async()=>false,backToStory(){}});
    window.showTable=table=>{
      view.update({table,isHost:true,connected:true,busy:false,rpTurn:false,error:'',currency:null,onlineCount:table?.seats.length??4});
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
    const stable=await tableGeometry(stage);
    await dialog.getByRole('button',{name:'规则',exact:true}).click();
    await dialog.getByRole('dialog',{name:'本桌规则'}).waitFor();
    checkGeometry(stable,await tableGeometry(stage),label+' rules overlay',failures);
    await page.keyboard.press('Escape');
    assert.equal(await dialog.getByRole('dialog',{name:'本桌规则'}).count(),0);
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
        depth:body.scrollHeight-body.clientHeight,
        handRows:new Set(hands.map(tile=>tile.top)).size,
        tileRatio:hands[0].width/hands[0].height,
      };
    });
    assert.deepEqual(layoutStats.sides,['east','north','south','west'],label);
    assert.ok(layoutStats.allVisible&&layoutStats.depth<=1,label+' seating and hand fit in the viewport');
    assert.equal(layoutStats.handRows,1,label);
    assert.ok(Math.abs(layoutStats.tileRatio-90/130)<.015,label+' original hand tile proportions');

    if(layout==='compact'||layout==='landscape-small'){
      const drawn=stage.locator('.hand-tile[data-drawn]');
      const box=await drawn.boundingBox();
      await page.evaluate(()=>{window.lastAction=null;});
      await page.mouse.click(box.x+box.width/2,box.y+box.height-3);
      assert.equal(await drawn.getAttribute('aria-pressed'),'true');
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

const browser=await engine.launch();
const errors=[];
const failures=[];
try {
  const page=await browser.newPage({viewport:{width:1120,height:940},reducedMotion:'reduce'});
  page.on('pageerror',error=>errors.push(error.message));
  await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#08131b"><button type="button">游戏室</button></body>');
  await page.addScriptTag({content:outputFiles[0].text});
  const dialog=page.locator('.mm-game-dialog');
  const scenarios=[
    ['xiangqi',2],['jieqi',2],['sevens',3],['sevens',4],['landlord',3],['fast',4],['holdem',4],['blackjack',4],
    ['sichuan',4],['riichi',4],
  ].filter(([game])=>process.env.MIEMIE_VISUAL_MAHJONG_ONLY!=='1'||game==='sichuan'||game==='riichi');
  await page.evaluate(()=>window.showTable(null));
  assert.deepEqual(await dialog.locator('[data-game-card]').evaluateAll(cards=>cards.map(card=>card.dataset.gameCard)),availableGameIds);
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
      const original=await tableGeometry(stage);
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
      }
      await dialog.getByRole('button',{name:'规则',exact:true}).click();
      const rules=dialog.getByRole('dialog',{name:'本桌规则',exact:true});
      await rules.waitFor();
      checkGeometry(original,await tableGeometry(stage),game+'/'+name+' rules',failures);
      await page.keyboard.press('Escape');
      assert.equal(await rules.isVisible(),false);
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
            gaps:Math.abs((box(chess).top-box(seats[0]).bottom)-(box(seats[1]).top-box(chess).bottom)),
            rails:Math.max(...seats.map(seat=>Math.abs(box(seat).left-box(chess).left)+Math.abs(box(seat).right-box(chess).right))),
          }:null,
          visibleCardFocus:[...stage.querySelectorAll('.field .played .card,.field .card-strip .card,.sevens-board,.chip-hands .card')].every(el=>
            inside(viewport,box(el)) && [...seats,...stage.querySelectorAll('.actions button')].every(other=>!overlap(box(other),box(el)))),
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
              ratios:[...slots,...hand,...played].map(node=>{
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
          assert.ok(cards.ratios.every(ratio=>Math.abs(ratio-102/152)<.025),label+' equal unscaled artwork proportions');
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
          const hint=box(node.querySelector('[data-action=hint]')),play=box(node.querySelector('[data-action=play]'));
          const own=node.querySelector('.own-row .seat');
          const ownRect=box(own);
          const hand=box(node.querySelector('.hand-area'));
          const handCards=[...node.querySelectorAll('.hand .card')].map(box);
          const leftmost=Math.min(...handCards.map(card=>card.left)),rightmost=Math.max(...handCards.map(card=>card.right));
          const players=[...rail.querySelectorAll('.seat')];
          const heading=[...node.querySelector('.game-heading').children].flatMap(control=>control.matches('slot')?control.assignedElements():[control]);
          const score=box(node.querySelector('.multiplier'));
          return {
            compactLandscape:node.hasAttribute('data-compact-landscape'),
            compactStatus:status.left<ownRect.left&&status.right<=ownRect.left+1&&Math.abs(center(status,'y')-center(ownRect,'y'))<=3,
            ownCenter:center(ownRect,'x')-midX,
            ownGap:ownRect.top-Math.max(...handCards.map(card=>card.bottom)),
            ownStats:[own.querySelector('.seat-count').textContent,own.querySelector('.seat-covered').textContent],
            statSizes:[own,...players].map(seat=>getComputedStyle(seat.querySelector('.seat-meta')).fontSize),
            headerFits:Math.max(...heading.map(control=>box(control).right))+3<=box(rail).left&&box(rail).right+3<=score.left,
            centered:[center(box(rail),'x')-midX,center(board,'x')-midX,center(status,'x')-midX],
            gaps:[board.top-top,status.top-board.bottom],
            aligned:players.every(seat=>box(seat).top===box(players[0]).top && box(seat).bottom===top),
            hands:players.map(seat=>seat.querySelector('.seat-count').textContent),
            covered:players.map(seat=>seat.querySelector('.seat-covered').textContent),
            active:players.filter(seat=>seat.hasAttribute('data-turn')).map(seat=>Number(seat.dataset.seat)),
            border:players.map(seat=>getComputedStyle(seat).borderTopColor),
            aside:hint.right<=leftmost+1&&play.left>=rightmost-1&&Math.abs(center(hint,'y')-center(hand,'y'))<1,
            centeredButtons:Math.abs(hint.top-play.top)<1&&Math.abs(midX-(hint.left+play.right)/2)<13,
          };
        });
        const first=await measure();
        assert.equal(first.hands.length,count-1,label+' all opposing seats on one rail');
        if(first.compactLandscape)assert.ok(first.compactStatus&&first.ownGap>=0,label+' compact status and hand counts share a row below the cards');
        else assert.ok(Math.abs(first.ownCenter)<=1.5&&first.ownGap>=0&&first.ownGap<=12,label+' own counts centered below hand');
        assert.deepEqual(first.ownStats,[`手牌 ${table.match.hand.length}`,'扣牌 0'],label+' own counts shown together');
        assert.ok(first.statSizes.every(size=>size===first.statSizes[0]),label+' own and opponent counts use the same size');
        assert.ok(first.hands.every(text=>/^手牌 \d+$/.test(text)),label+' remaining card counts');
        assert.deepEqual(first.covered,Array.from({length:count-1},(_,index)=>index===0?'扣牌 1':'扣牌 0'),label+' covered count including zero');
        const centered=first.compactLandscape?first.centered.slice(0,2):first.centered;
        assert.ok(centered.every(delta=>Math.abs(delta)<=1.5),label+' centered rail and board '+JSON.stringify(centered));
        assert.ok(first.aligned&&first.gaps.every(gap=>gap>=0),label+' separated rail, board and turn status '+JSON.stringify(first.gaps));
        if(!first.compactLandscape)assert.ok(Math.abs(first.gaps[0]-first.gaps[1])<=1.5,label+' balanced vertical play area');
        assert.ok(name.startsWith('landscape')?first.aside:first.centeredButtons,label+' buttons straddle the hand in landscape');
        if(name.startsWith('landscape'))assert.ok(first.headerFits,label+' opponent rail clears the menu and score');
        const updated={...table,revision:5,match:{...table.match,turn:1}};
        await page.evaluate(table=>window.showTable(table),updated);
        const next=await measure();
        assert.deepEqual(first.active,[],label+' no opponent highlighted during your turn');
        assert.deepEqual(next.active,[1],label+' one highlighted opponent on their turn');
        assert.notEqual(next.border[0],first.border[0],label+' selected seat is visibly highlighted');
        assert.deepEqual(next.border.slice(1),first.border.slice(1),label+' other seats keep their neutral borders');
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
