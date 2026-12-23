import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';

const reference=process.argv[2];
const engine=process.env.MIEMIE_UI_BROWSER==='webkit'?webkit:chromium;
const browser=await engine.launch();
const page=await browser.newPage({viewport:{width:960,height:780},reducedMotion:'reduce'});

async function loadViews(file){
 const source=await readFile(file,'utf8');
 const {outputFiles}=await build({
  stdin:{contents:source,loader:'ts',resolveDir:resolve('src'),sourcefile:'views.ts'},
  bundle:true,write:false,format:'iife',globalName:'RoundView',loader:{'.png':'dataurl','.jpg':'dataurl'},
 });
 await page.addScriptTag({content:outputFiles[0].text});
 return page.evaluateHandle(()=>window.RoundView);
}

async function measure(view,rounds,stableRefreshes,showHistory=false){
 return page.evaluate(({view,rounds,stableRefreshes,showHistory})=>{
  const players=['松风','石泉','弈秋','白榆'].map((name,seat)=>({name,seat,online:true,id:'p'+seat}));
  const actions=players.map(player=>({playerId:player.id,name:player.name,content:'沿着雨中的街道寻找线索，注意窗边与桥下的动静。'.repeat(4)}));
  const results=Array.from({length:rounds},(_,index)=>({
   id:'round-'+index,round:index+1,actions,story:'钟声从林中响起，众人走向湿润的石阶。灯火从庭院里映出，远处的门再次打开。'.repeat(18),
   status:'当前体力：65\n现有道具：地图与包裹\n当前金钱：1500铜'.repeat(4),
  }));
  const state={view:{id:'benchmark',players,results,round:rounds+1,actions:[],phase:'host-action',actionVisibility:'mixed',
    branchFloors:results.map((result,index)=>({id:result.id,floor:2+index*2})),gameProtocol:1},connected:true,mode:'host',myId:'p0'};
  const turn={canAct:true,label:'轮到你行动'};
  const render=view.createViews({action:'往前走'},{}), panel=document.querySelector('section');
  function paint(){
   (view.paintRound??view.paint)(panel,render.action(state,false,turn,false),'[data-action-history]');
   const history=panel.querySelector('[data-detail="history"][open] [data-action-history]');
   if(history)view.paintRound(history,render.actionHistory(state));
   // Flush the rendered panel layout as after a live update.
   panel.getBoundingClientRect();
  }
  panel.replaceChildren();
  paint();
  panel.querySelector('.mm-inline-round').open=true;
  // The old view is measured with its optional history both closed and open.
  // The current panel must never build a second copy in either workload.
  const legacy=panel.querySelector('[data-detail="history"]');
  if(legacy)legacy.open=showHistory;
  for(let i=0;i<12;i++)paint();
  const times=[];
  for(let sample=0;sample<9;sample++){
   const start=performance.now();
   for(let index=0;index<20;index++){
    state.view.actions=Math.floor(index/(stableRefreshes?5:1))%2?actions.slice(0,1):[];
    paint();
   }
   times.push((performance.now()-start)/20);
  }
  times.sort((a,b)=>a-b);
  const nodes=panel.querySelectorAll('*').length;
  const bundledHistory=panel.querySelectorAll('.mm-story').length;
  if(render.actionHistory){
   const history=panel.querySelector('[data-action-history]');
   history.innerHTML=render.actionHistory(state);
  }
  return {milliseconds:times[4],nodes,bundledHistory,historySlot:!!legacy,dataRows:state.view.results.length,visibleHistory:panel.querySelectorAll('.mm-story').length};
 },{view,rounds,stableRefreshes,showHistory});
}

try{
 await page.setContent('<section class="mm-lobby mm-inline-action"></section>');
 await page.addStyleTag({path:'src/ui.css'});
 const baseline=reference?await loadViews(reference):null;
 const current=await loadViews('src/views.ts');
 for(const [rounds,stableRefreshes,showHistory] of [[30,false],[100,false],[30,true],[100,true],[30,false,true],[100,false,true]]){
  const before=baseline?await measure(baseline,rounds,stableRefreshes,showHistory):null;
  const after=await measure(current,rounds,stableRefreshes,showHistory);
  assert.equal(after.historySlot,false);
  assert.equal(after.bundledHistory,0);
  assert.equal(after.visibleHistory,0);
  assert.equal(after.dataRows,rounds);
  if(before?.historySlot){
   assert.equal(before.bundledHistory,showHistory?rounds:0);
   assert.equal(before.visibleHistory,rounds);
  }
  console.log(JSON.stringify({engine:engine.name(),rounds,stableRefreshes,showHistory:!!showHistory,before,after,speedup:before?.milliseconds/after.milliseconds}));
 }
}finally{await browser.close();}
