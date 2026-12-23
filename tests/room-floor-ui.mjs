// Run locally with WebKit and Chromium. Synthetic room content only.
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {webkit,chromium} from 'playwright';

const js=await build({bundle:true,write:false,target:['safari16','chrome110'],stdin:{resolveDir:process.cwd(),contents:
 "import {createRoomFloorDisplay} from './src/room-floor-display';window.makeRoomDisplay=createRoomFloorDisplay;"}});
for(const engine of [webkit,chromium])for(const helperFrame of [false,true]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:766}});
  page.setDefaultTimeout(6000);
  const requests=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
   if(route.request().url()==='http://127.0.0.1:41731/')return route.fulfill({contentType:'text/html',body:'<main id="chat"></main>'});
   requests.push(route.request().resourceType());return route.abort();
  });
  await page.goto('http://127.0.0.1:41731/');
  // Tavern Helper runs the lobby in a child frame, while rendered cards
  // belong to the outer chat document. Exercise that actual sender too.
  if(helperFrame){
   await page.evaluate(()=>{
    const helper=document.createElement('iframe');
    helper.hidden=true;helper.name='helper';document.body.append(helper);
   });
   await page.frame({name:'helper'}).addScriptTag({content:js.outputFiles[0].text});
   await page.evaluate(()=>{window.makeRoomDisplay=frames.helper.makeRoomDisplay;});
  }else await page.addScriptTag({content:js.outputFiles[0].text});
  await page.evaluate(()=>{
   const html='<style>body{background:rgb(25, 27, 37)}.cover{border:1px solid blue;padding:10px}.probe{background:url("https://test.invalid/bg")}</style>'+
    '<div class="cover probe" onclick="window.__eventRan=true"><img alt="art" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQYV2NgAAIAAAUAAarVyFEAAAAASUVORK5CYII="><img src="https://test.invalid/img">'+
    '<dl><dt>标题</dt><dd>$1</dd></dl><details><summary>展开</summary><p>'+'正文'.repeat(200)+'</p></details>'+
    '<script>window.__bodyRan=true</script><iframe src="https://test.invalid/frame"></iframe></div>';
   window.ctx={chatMetadata:{miemie_room_id:'A'},characterId:0,characters:[{avatar:'qa.png'}],getCurrentChatId:()=>'room',
    chat:[{name:'QA',mes:'<opening>第一幕</opening>',extra:{miemie_room_opening:'A'}},{name:'U',is_user:true,mes:'keep'},{name:'QA',mes:'price XX1XX'}],
    updateMessageBlock(i,m){document.querySelector('[mesid="'+i+'"] .mes_text').textContent=m.mes;}};
   const chat=document.getElementById('chat');
   chat.innerHTML=ctx.chat.map((_,i)=>'<div class="mes" mesid="'+i+'"><div class="mes_text">原文</div></div>').join('');
   window.config={roomId:'A',hash:'a1',chatRef:{avatar:'qa.png',chatId:'room'},opening:ctx.chat[0].mes,rules:[
    {source:{ai_output:true},destination:{display:true,prompt:false},enabled:true,find_regex:'/<opening>(.*?)<\\/opening>/g',replace_string:html},
    {disabled:true,placement:[1,2],findRegex:'keep',replaceString:'bad'},
    {promptOnly:true,placement:[1,2],findRegex:'keep',replaceString:'bad'},
    {placement:[1],markdownOnly:true,findRegex:'keep',replaceString:'{{match}}-U'},
    {placement:[2],minDepth:1,findRegex:'price',replaceString:'bad'},
    {placement:[2],promptOnly:true,markdownOnly:true,findRegex:'/price (?<n>XX1XX)/g',trimStrings:['XX'],replaceString:'$<n>-$1-$0'},
   ],displayScripts:[{content:'// @miemie-room-display 1\nregisterRoomDisplay(t=>t.replace("keep-U","keep-OK"));'}]};
   window.display=makeRoomDisplay(document,()=>ctx);
   display.sync(config);
  });
  const card=page.locator('.mes_text iframe'),frame=card.contentFrame();
  const line=i=>page.locator('[mesid="'+i+'"] .mes_text');
  await frame.getByText('第一幕',{exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('.mes_text iframe')?.offsetHeight>60);
  assert.equal(await card.getAttribute('sandbox'),'allow-scripts');
  assert.equal(await line(1).innerText(),'keep-OK');
  assert.equal(await line(2).innerText(),'1-1-price 1');
  assert.equal(await frame.locator('.cover').evaluate(el=>getComputedStyle(el).paddingTop),'10px');
  assert.equal(await frame.locator('main script,main iframe,main [onclick],main [src^="https:"]').count(),0);
  assert.equal(await frame.locator('main').evaluate(el=>el.ownerDocument.defaultView.__bodyRan),undefined);
  assert.notEqual(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),'rgb(25, 27, 37)');
  const height=(await card.boundingBox()).height;
  await frame.getByText('展开',{exact:true}).click();
  await page.waitForFunction(h=>document.querySelector('.mes_text iframe').offsetHeight>h+120,height);
  await frame.getByText('展开',{exact:true}).click();
  await page.waitForFunction(h=>document.querySelector('.mes_text iframe').offsetHeight===h,height);
  // While an iframe catches up with its contents, a temporary vertical bar
  // used to steal one line of width and trigger an endless resize cycle.
  const fit=await frame.locator('main').evaluate(main=>{
   const doc=main.ownerDocument,win=doc.defaultView;
   const probe=doc.createElement('div');
   probe.style.height='900px';
   main.append(probe);
   const width=main.clientWidth;
   probe.remove();
   return [width,win.innerWidth];
  });
  assert.equal(fit[0],fit[1],'inner scrollbar must never take space during reflow');
  await frame.locator('main').evaluate(main=>{
   const wide=main.ownerDocument.createElement('pre');
   wide.style.width='900px';wide.textContent='wide row';main.append(wide);
  });
  await page.waitForFunction(h=>document.querySelector('.mes_text iframe').offsetHeight>h,height);
  const wideHeight=await frame.locator('main').evaluate(main=>{
   main.scrollLeft=100;
   return [main.scrollLeft,Math.ceil(main.getBoundingClientRect().height)];
  });
  assert.ok(wideHeight[0]>0,'wide content remains reachable');
  assert.equal((await card.boundingBox()).height,wideHeight[1]);
  await frame.locator('main').evaluate(main=>main.lastElementChild.remove());
  await page.waitForFunction(h=>document.querySelector('.mes_text iframe').offsetHeight===h,height);
  await page.evaluate(()=>{
   const el=document.querySelector('.mes_text iframe');el.dataset.stable='1';
   for(let i=0;i<20;i++)display.sync(config);
   ctx.chat[2].mes='changed';display.sync(config);
  });
  await line(2).getByText('changed').waitFor();
  assert.equal(await card.getAttribute('data-stable'),'1');
  await page.evaluate(()=>{
   config.opening='<opening>第二幕</opening>';display.sync(config);
   config.opening='<opening>第三幕</opening>';display.sync(config);
  });
  await frame.getByText('第三幕',{exact:true}).waitFor();
  await page.evaluate(()=>{
   document.querySelector('.mes_text').textContent='native re-render';
  });
  await frame.getByText('第三幕',{exact:true}).waitFor();
  await page.evaluate(()=>{config.rules=[];config.hash='a2';display.sync(config);});
  await card.waitFor({state:'detached'});
  assert.equal(await line(0).innerText(),'第三幕');
  // Arbitrary wrapper names, two same-class fenced templates and two
  // occurrences of a data-driven component on one assistant floor.
  await page.evaluate(()=>{
   const fence=s=>'\x60\x60\x60html\n'+s+'\n\x60\x60\x60';
   const payload=btoa(JSON.stringify({
    css:'.ps-rows{color:rgb(7,17,27)}',
    markup:'<details id="miemie-status-adaptive"><summary onclick="window.clicked=1">Panel</summary><div class="ps-rows"></div><div class="ps-groups"></div><script>window.ran=true</script></details>',
    script:'window.ran=true;fetch("https://test.invalid/program");',
   }));
   const simple=(tag,color)=>({placement:[2],markdownOnly:true,findRegex:'/<'+tag+'>(.*?)</'+tag+'>/g',
    replaceString:fence('<style>.same{color:'+color+'}</style><div class="same">{{char}} · {{user}} · $1</div><script>window.ran=true</script>')});
   config.hash='safe-layouts';config.character='Garden';ctx.name1='A+B';
   config.rules=[simple('自定内容','teal'),simple('second','purple'),
    {placement:[2],markdownOnly:true,findRegex:'/<custom>(.*?)<\\/custom>/g',replaceString:fence('<script id="mafxPayload">'+payload+'</script>')},
    {placement:[2],markdownOnly:true,findRegex:'/<broken>(.*?)<\\/broken>/g',replaceString:fence('<script id="mafxPayload">not.base64!!</script>')},
    {placement:[2],markdownOnly:true,substituteRegex:2,findRegex:'/\\[{{user}}\\]/g',replaceString:'<strong>player</strong>'}];
   ctx.chat[2].mes='<自定内容>one</自定内容><second>two</second><custom>姓名：One</custom><custom>姓名：Two</custom><broken>Readable</broken>[A+B]';
   display.sync(config);
  });
  const custom=line(2).locator('iframe').contentFrame();
  await custom.getByText('Garden · A+B · one',{exact:true}).waitFor();
  assert.deepEqual(await custom.locator('.same').evaluateAll(els=>els.map(x=>getComputedStyle(x).color)),['rgb(0, 128, 128)','rgb(128, 0, 128)']);
  assert.equal(await custom.getByText('player',{exact:true}).count(),1);
  assert.equal(await custom.getByText('Readable',{exact:true}).count(),1);
  const headings=custom.getByText('Panel',{exact:true});
  assert.equal(await headings.count(),2);
  await headings.nth(0).click();await headings.nth(1).click();
  const states=custom.locator('.ps-rows');
  assert.deepEqual(await states.evaluateAll(items=>items.map(x=>x.textContent)),['姓名One','姓名Two']);
  assert.equal(await states.first().evaluate(x=>getComputedStyle(x).color),'rgb(7, 17, 27)');
  assert.equal(await custom.locator('main').evaluate(e=>!!(e.ownerDocument.defaultView.clicked||e.ownerDocument.defaultView.ran)),false);
  assert.equal(await custom.locator('main [onclick], main script').count(),0);
  assert.ok(!await custom.locator('main').evaluate(x=>x.innerText.includes('\x60\x60\x60')));
  await page.evaluate(()=>{ctx.chat[1].mes='unrelated';display.sync(config);});
  await line(1).getByText('unrelated').waitFor();
  assert.equal(await custom.locator('details[open]').count(),2);
  await page.evaluate(()=>{
   config.hash='a3';display.sync(config);ctx.chatMetadata={miemie_room_id:'other'};
   document.querySelector('.mes_text').textContent='personal';display.sync(null);
  });
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await line(0).innerText(),'personal');
  assert.equal(await page.locator('iframe:not([name="helper"])').count(),0);
  assert.equal(await page.evaluate(()=>ctx.chat[0].mes),'<opening>第一幕</opening>');
  assert.deepEqual(requests,[]);assert.deepEqual(errors,[]);
  console.log('PASS',engine.name(),helperFrame?'helper':'direct','styled card, scoped rules, grouping, display script, dynamic height, native repaint, stale opening, leave, no resource requests');
 }finally{await browser.close();}
}
