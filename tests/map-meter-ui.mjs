// Run after npm install with Playwright Chromium and WebKit available.
// Renders the live seat markup/styles. No room data or network access required.
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {readFile} from 'node:fs/promises';
const js=await build({bundle:true,write:false,loader:{'.jpg':'dataurl'},stdin:{resolveDir:process.cwd(),contents:
 `import {seatMeters} from './src/seat-meter.ts';
  import {createViews,paint} from './src/views.ts';
  window.fixture={seatMeters,createViews,paint};`}});
const css=await readFile('src/ui.css','utf8');
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  for(const width of [320,390,440,441,1024]){
   const page=await browser.newPage({viewport:{width,height:940},reducedMotion:'no-preference'});
   await page.setContent('<style>body{margin:0}</style><section class="mm-lobby" style="width:100%;position:static;transform:none;display:block"><div class="mm-main-body"></div></section>');
   await page.addStyleTag({content:css});
   await page.addScriptTag({content:js.outputFiles[0].text});
   const metrics=await page.evaluate(async()=>{
    const {seatMeters,createViews,paint}=window.fixture;
    const content=document.querySelector('.mm-main-body');
    const ui=seatMeters(content),views=createViews({},{});
    const check=(value,msg)=>{if(!value)throw Error(msg);};
    const frame=()=>new Promise(requestAnimationFrame);
    const player=(id,name)=>({id,name,online:true,ready:false});
    const p=player('a','晚风'),q=player('b','灯塔');
    const view={id:'A',title:'同步',phase:'lobby',round:1,lockedSeats:[false,false,false,false],map:{hash:'A'},players:[player('h','主人'),p,null,null],capacity:4};
    let rows=[{id:'a',state:'checking'}];
    const c={mode:'host',connected:true,myId:'h',pending:[],view,meter:{readings:()=>rows},linkedHostChat:()=>null};
    const render=()=>{paint(content,'<div class="mm-scroll">'+views.lobby(c,false)+'</div>','.mm-seats');ui.update(c);};
    const select=s=>content.querySelector(s),one=s=>select('[data-seat="1"] '+s);
    const center=(a,b)=>{
     const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();
     return Math.max(Math.abs(x.left+x.width/2-y.left-y.width/2),Math.abs(x.top+x.height/2-y.top-y.height/2));
    };
    render();await frame();await frame();
    const svg=one('.hex-ring-svg'),avatar=one('.mm-avatar'),spin=one('.hex-spin-slow');
    const mobile=innerWidth<=440;
    check(select('.mm-room-meta').children.length===2&&!select('[data-meta-pill]'),'duplicate transfer count');
    check(svg.clientWidth===(mobile?58:72),'SVG size');
    check(center(svg,avatar)<1,'avatar off-center');
    check(one('g.hex-spin-fast > circle[transform="rotate(-90 36 36)"]'),'transform overwritten');
    await spin.getAnimations()[0].ready;
    const start=spin.getAnimations()[0].startTime;
    check(start!=null,'spin not running');
    const set=(state,received=0)=>{rows[0]={id:'a',state,total:100,cached:10,received};ui.update(c);};
    set('downloading');ui.click(c,avatar);
    const inspector=select('.mm-seat-inspector');
    const old=select('[data-seat="1"]');
    for(let i=1;i<=100;i++){
     set(i===72?'slow':'downloading',i);
     if(i===37){
      view.players[2]=q;rows.push({id:'b',state:'checking'});render();
      view.lockedSeats=[false,false,false,true];render();
     }
     check(one('.hex-ring-badge').textContent===i+'%','stale value');
     check(old.isConnected&&svg===one('.hex-ring-svg')&&inspector.isConnected,'seat or inspector rebuilt');
     if(i===25)check(Math.abs(Number(one('[data-hex-tip]').getAttribute('cx'))-66.5)<.01,'spark point');
    }
    check(inspector.textContent.includes('100 B / 100 B (100%)'),'inspector not updated');
    check(!ui.click(c,one('[data-act="kick:1"]')),'consumed host kick');
    const gap=one('strong').getBoundingClientRect().top-one('.hex-ring-badge').getBoundingClientRect().bottom;
    check(gap>=0,'badge covered the name');
    for(const state of ['verifying','confirm','installing','refreshing-assets','enable-assets','error','downloading']){
     set(state,100);check(svg===one('.hex-ring-svg')&&old.dataset.syncState===state,'stage reset');
    }
    await frame();
    check(spin.getAnimations()[0].startTime===start,'rotation restarted');
    rows[1].state='ready';set('ready',100);
    check(!select('.mm-seat-inspector')&&!one('.hex-ring-svg'),'leftover ornaments');
    const burst=one('.hex-ring-burst');
    const motion=burst.getAnimations()[0];motion.pause();motion.currentTime=290;
    const measure=getComputedStyle(burst);
    check(parseFloat(measure.marginLeft)===(mobile?-26:-32)&&measure.marginLeft===measure.marginTop,'burst offset');
    const diff=center(burst,avatar);
    check(diff<1,'burst off-center');
    check(!select('.is-host-tx.mm-seat')&&!select('.mm-seat.is-syncing'),'ready seats');
    check(!select('[data-meta-pill]')&&select('.mm-room-meta').children.length===2,'redundant total');
    ui.update(c);check(burst===one('.hex-ring-burst'),'second burst');
    motion.finish();await frame();await frame();
    check(!one('.hex-ring-burst'),'burst not removed');
    const surface=content.closest('.mm-lobby');
    set('downloading',100);set('ready',100);
    const partial=one('.hex-ring-burst').getAnimations()[0];
    partial.pause();partial.currentTime=410;
    surface.hidden=true;ui.dismissBursts();
    surface.hidden=false;ui.update(c,false);
    check(!one('.hex-ring-burst')&&!one('svg')&&!old.classList.contains('is-syncing'),'reopened with frozen finish frame');
    set('downloading',94);surface.hidden=true;
    rows[0].state='ready';ui.update(c,false);surface.hidden=false;ui.update(c,false);
    check(!one('.hex-ring-burst')&&!one('svg'),'replayed hidden completion');
    set('downloading',60);surface.hidden=true;rows[0].received=84;
    surface.hidden=false;ui.update(c,false);await frame();
    check(one('.hex-ring-badge').textContent==='84%','did not reconcile on reopen');
    set('ready',100);
    const interrupted=one('.hex-ring-burst');
    interrupted.getAnimations()[0].cancel();await frame();await frame();
    check(!one('.hex-ring-burst'),'canceled burst remained visible');
    set('checking');p.online=false;render();
    check(!one('.hex-ring-svg')&&!one('.hex-ring-burst'),'offline stale');
    view.players[1]=view.players[2]=null;render();
    check(!select('.is-host-tx.mm-seat')&&!select('.hex-ring-svg'),'empty seats');
    return {centerError:diff,nameGap:gap};
   });
   console.log('PASS',engine.name(),width,JSON.stringify(metrics));
   await page.close();
  }
 }finally{await browser.close();}
}
