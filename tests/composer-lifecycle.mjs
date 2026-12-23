import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium, webkit} from 'playwright';

const {outputFiles:[{text}]}=await build({entryPoints:['src/chat-composer-lock.ts'],bundle:true,write:false,format:'iife',globalName:'Lock'});
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage();
  await page.setContent('<main id="sheld"><div id="chat"><div class="mes" mesid="2"><button class="mes_create_branch"><i></i></button><div class="mes_text"><button class="mes_create_branch"></button></div></div><div class="mes last_mes" mesid="0"><button class="swipe_right"></button><button class="mes_edit"></button></div></div><form id="send_form"><button type="button" id="extensionsMenuButton"></button><button type="button" id="other-extension"></button><textarea id="send_textarea">草稿</textarea><button type="button" id="send_but"></button></form></main><input id="other"><button class="swipe_right" id="unrelated"></button>');
  await page.addScriptTag({content:text});
  const result=await page.evaluate(()=>{
   const input=document.querySelector('#send_textarea'),panel=document.createElement('section');
   let linked=true;
   const form=input.closest('form'),wand=form.querySelector('#extensionsMenuButton');
   let opens=0,branches=[];
   wand.addEventListener('click',()=>opens++);
   const lock=Lock.createChatComposerLock(document,panel,()=>linked,(button,floor)=>branches.push([button.className,floor]));
   const click=sel=>document.querySelector(sel).dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
   const key=(el,opts={})=>el.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'ArrowRight',cancelable:true,...opts}));
   const events=[];
   lock.sync(true,false);
   events.push(click('#extensionsMenuButton'),opens===1,click('#other-extension'),wand.parentElement===form,form.nextElementSibling===panel);
   events.push(!click('.mes_create_branch i'),!click('.mes_text .mes_create_branch'),branches.length===1,
    branches[0]?.[0]==='mes_create_branch',branches[0]?.[1]===2);
   events.push(input.readOnly,!click('#send_but'),!click('#chat .swipe_right'),!click('#chat .mes_edit'),click('#unrelated'),key(document.body));
   input.value='';
   events.push(!key(document.body),key(document.body,{ctrlKey:true}),key(document.querySelector('#other')));
   lock.sync(true,true,()=>({canAdvance:true}));
   events.push(click('#chat .swipe_right'),click('#chat .mes_edit'),key(document.body));
   lock.sync(true,true,()=>({canAdvance:false}));
   events.push(!click('#chat .swipe_right'),!key(document.body));
   input.value='原有草稿';
   linked=false;
   events.push(click('#send_but'),!input.readOnly,!panel.isConnected,input.value==='原有草稿',click('#chat .swipe_right'));
   linked=true;input.readOnly=true;lock.sync(true);lock.sync(false);
   events.push(input.readOnly);
   input.readOnly=false;lock.sync(true);lock.dispose();lock.sync(true);
   events.push(click('#send_but'),!input.readOnly,!panel.isConnected);
   events.push(click('.mes_create_branch i'),branches.length===1,click('#extensionsMenuButton'),opens===2,
    wand.parentElement===form,!form.classList.contains('mm-native-composer-replaced'),input.value==='原有草稿');
   return events;
  });
  assert.deepEqual(result,Array(result.length).fill(true));
  console.log(engine.name(),result.length,'composer checks passed');
 }finally{await browser.close();}
}
