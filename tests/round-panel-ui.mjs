import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';

const {outputFiles}=await build({
 entryPoints:['src/views.ts'],bundle:true,write:false,format:'iife',globalName:'RoundView',
 loader:{'.png':'dataurl','.jpg':'dataurl'},
});
const css=(await Promise.all(['src/ui.css','src/games/game-room.css'].map(path=>readFile(path,'utf8')))).join('\n');
const widths=[320,360,390,430,480,640,960];
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({reducedMotion:'reduce'});
  await page.setContent(`<style>body{margin:0}#extensionsMenuButton{display:flex}</style>
   <form id="send_form" class="mm-native-composer-replaced"><div id="nonQRFormItems">
    <div id="leftSendForm"><button type="button" id="extensionsMenuButton"></button></div>
   </div></form><section class="mm-lobby mm-inline-action" data-game-entry></section>`);
  await page.addStyleTag({content:css});
  await page.addScriptTag({content:outputFiles[0].text});
  for(const width of widths){
   await page.setViewportSize({width,height:800});
   const checks=await page.evaluate(()=>{
    const panel=document.querySelector('section'),find=key=>panel.querySelector(key);
    const players=['小溪','云朵','夜航星','新月'].map((name,seat)=>({name,seat,online:true,id:'p'+seat}));
    const c={connected:true,mode:'host',myId:'p0',view:{round:2,phase:'host-action',gameProtocol:1,
     results:[{id:'reply',round:1,story:'不可重复展示'}],branchFloors:[{id:'reply',floor:2}],players,actions:[]}};
    const draft={action:''},render=RoundView.createViews(draft,{});
    const rect=node=>node.getBoundingClientRect(),cx=b=>b.left+b.width/2,cy=b=>b.top+b.height/2;
    const near=(x,y)=>Math.abs(x-y)<=1;
    const checks={};
    for(const mode of ['public','mixed','hidden']){
     c.view.actionVisibility=mode;
     const turn={canAct:mode!=='hidden',label:mode==='hidden'?'等待房主先行动':'轮到你行动'};
     RoundView.paintRound(panel,render.action(c,false,turn,false,'',''));
     const round=find('details'),field=find('[data-field="action"]'),send=find('[data-act="action"]');
     round.open=false;
     const wand=rect(document.querySelector('#extensionsMenuButton')),bolt=rect(find('.mm-inline-mark'));
     // Closed details can report a box for a non-rendered descendant.
     checks[mode+' folded']=near(rect(panel).height,42)&&near(rect(panel).height,rect(find('summary')).height+2)
       &&!field.checkVisibility()&&!find('.mm-action-feed').checkVisibility()&&!send.checkVisibility()&&find('.mm-expand-label').checkVisibility();
     checks[mode+' icons']=wand.right<=bolt.left&&near(cy(wand),cy(bolt))&&!!find('.mm-inline-bolt');
     checks[mode+' header']=rect(find('.mm-inline-details')).right<=rect(find('.mm-game-entry')).left+1;
     round.open=true;
     const t=rect(field),b=rect(send),entry=rect(find('.mm-action-entry')),icon=rect(send.querySelector('svg'));
     const textY=t.top+parseFloat(getComputedStyle(field).paddingTop)+parseFloat(getComputedStyle(field).lineHeight)/2;
     checks[mode+' hint']=!find('.mm-composer label')&&field.placeholder===(turn.canAct?'你准备采取什么行动？':turn.label);
     checks[mode+' hierarchy']=!!find('.mm-action-section-title h3 + .mm-reroll')&&!panel.textContent.includes('不可重复展示')&&!find('[data-detail=history]');
     checks[mode+' send']=send.disabled&&b.width>=44&&b.height>=44&&near(t.right,b.left)&&near(b.right,entry.right-1)&&near(cx(b),cx(icon))&&near(textY,cy(icon));
     checks[mode+' width']=panel.scrollWidth<=panel.clientWidth+1;
     const emptyColor=getComputedStyle(send).color;
     for(const [value,valid] of [['　 \n\t',false],['等待',true],['~~',mode!=='mixed'],['~~ \n~~',mode!=='mixed'],
       ['~~~~',mode!=='mixed'],['公开~~秘密~~',true],['~~隐身~~',true],['！',true],['',false]]){
      field.value=value;
      RoundView.updateActionDraft(panel,value);
      const enabled=valid&&turn.canAct;
      checks[mode+' input '+value]=send.disabled===!enabled&&field.value===value
       &&(getComputedStyle(send).color!==emptyColor)===enabled;
     }
     field.value='行内文字 '.repeat(400);
     RoundView.updateActionDraft(panel,field.value);
     checks[mode+' multi centered']=near(cy(rect(send)),cy(rect(send.querySelector('svg'))));
     checks[mode+' long']=field.scrollHeight>field.clientHeight&&near(rect(field).right,rect(send).left)&&field.scrollWidth<=field.clientWidth+1;
     field.value='';
    }
    c.view.actionVisibility='mixed';
    for(const [text,valid] of [['~~~~',false],['~~隐身~~',true],['~~隐身',false],[' \n ',false],['0',true]]){
     draft.action=text;
     RoundView.paintRound(panel,render.action(c,false,{label:'轮到你行动',canAct:true},false,'',''));
     checks['mixed restore '+text]=find('[data-act=action]').disabled===!valid;
    }
    const field=find('[data-field=action]');
    field.value=draft.action='保留等待期间的草稿';
    field.focus();field.setSelectionRange(1,4);
    for(const [label,canAct,pending,expected] of [
     ['连接中 · 等待恢复',false,false,'连接中 · 等待恢复'],
     ['轮到你行动',true,false,'你准备采取什么行动？'],
     ['轮到你行动',true,true,'提交中'],
     ['行动已锁定 · 等待队友',false,false,'行动已锁定 · 等待队友'],
    ]){
     c.actionPending=pending;
     RoundView.paintRound(panel,render.action(c,false,{label,canAct},false,'',''));
     checks[expected]=find('[data-act=action]').disabled===(!canAct||pending)&&field===find('[data-field=action]')&&field.placeholder===expected&&field.value===draft.action
      &&document.activeElement===field&&field.selectionStart===1&&field.selectionEnd===4;
    }
    RoundView.paintRound(panel,render.action(c,true,{label:'轮到你行动',canAct:true},false,'',''));
    RoundView.updateActionDraft(panel,'有效草稿');
    checks['pending stays disabled']=find('[data-act=action]').disabled;
    return checks;
   });
   for(const [name,value] of Object.entries(checks))assert.ok(value,engine.name()+' '+width+' '+name);
  }
  console.log(engine.name(),widths.length,'viewport widths passed for public, mixed and hidden actions');
 }finally{await browser.close()}
}
