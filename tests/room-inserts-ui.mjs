// Local browser test. No accounts, credentials, live rooms or remote requests.
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';

const js=(await build({bundle:true,write:false,minify:true,target:['safari16','chrome110'],stdin:{
  resolveDir:process.cwd(),contents:"import {createRoomFloorDisplay} from './src/room-floor-display';window.createDisplay=createRoomFloorDisplay;",
}})).outputFiles[0].text;
for(const engine of [chromium,webkit])for(const framed of [false,true]){
  const browser=await engine.launch();
  try{
    const page=await browser.newPage({viewport:{width:framed?375:1200,height:742}});
    const errors=[],requests=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      if(route.request().url()==='http://127.0.0.1:41731/')return route.fulfill({contentType:'text/html',body:'<main id="chat"></main>'});
      if(route.request().url().startsWith('blob:'))return route.continue();
      requests.push(route.request().url());return route.abort();
    });
    await page.goto('http://127.0.0.1:41731/');
    await page.evaluate(()=>{
      const helper=document.createElement('iframe');
      helper.hidden=true;helper.name='helper';document.body.append(helper);
    });
    await page.frame({name:'helper'}).addScriptTag({content:js});
    await page.evaluate(framed=>{
      const doc=document,body=doc.getElementById('chat');
      body.innerHTML='<div class="mes" mesid="0"><div class="mes_text"></div></div>';
      const raw='甲🌸[mark]乙[view]丙[mark]丁[/view]戊';
      const msg={name:'player',mes:raw,extra:{miemie_lobby_result:'F',miemie_lobby_variant:0}};
      const context={chatMetadata:{miemie_room_id:'R'},characterId:0,characters:[{avatar:'qa.png'}],getCurrentChatId:()=>'demo',
        chat:[msg],updateMessageBlock(i,m){body.querySelector('.mes_text').textContent=m.mes;}};
      const room={roomId:'R',hash:'h',chatRef:{avatar:'qa.png',chatId:'demo'},rules:framed?[
        {placement:[2],findRegex:'/\\[view\\](.*?)\\[\\/view\\]/g',replaceString:'<details class="card"><summary>阅读</summary>$1</details>'},
      ]:[]};
      const display=frames.helper.createDisplay(doc,()=>context);
      const scope=()=>({roomId:'R',hostId:'H'});
      const floor={resultId:'F',variant:0,branch:null};
      const get=(id,parts,message=floor)=>({id,files:parts,message,sender:'H'});
      const literal='<img src="https://test.invalid/file" onerror="top.alert(1)">';
      const file=new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQYV2NgAAIAAAUAAarVyFEAAAAASUVORK5CYII='),c=>c.charCodeAt(0))],'test.png',{type:'image/png'});
      const stale=new File(['bad'],'x.svg',{type:'image/svg+xml'});
      const presenter=display.presentFloor(({text,packets})=>Array.from(text.matchAll(/\[mark\]/g),(m,i)=>({
        start:m.index,end:m.index+m[0].length,kind:'custom',label:'attachment',parts:packets.find(p=>p.id.split(':')[0]===i+'')?.files??[],
      })),scope);
      const writer=display.presentFloor(({packets})=>[{start:0,kind:'caption',parts:packets.flatMap(p=>p.files)}],scope);
      const off=display.presentFloor(()=>[{start:0,parts:['wrong room']}],()=>({roomId:'Z',hostId:'H'}));
      // Numeric offsets must not split a surrogate pair. A fake Blob and
      // invalid ranges are ignored without suppressing a valid extension.
      display.presentFloor(()=>[{start:2,parts:['bad']},{start:-1,parts:['bad']},{start:0,parts:[{type:'image/png'}]}],scope);
      display.presentFloor(()=>{throw Error('local failure')},scope);
      presenter.receive(get('0',[file]));
      presenter.receive(get('1:second',['other'],{...floor,variant:1}));
      writer.receive(get('b',['other branch'],{...floor,branch:'elsewhere'}));
      writer.receive(get('caption',['开头']));
      display.sync(room);
      Object.assign(window,{context,msg,room,raw,get,presenter,writer,display,literal,file,stale,off,floor});
    },framed);
    const outer=page.locator('.mes_text');
    const root=framed?outer.frameLocator('iframe').locator('main'):outer;
    const images=root.locator('img'),slots=root.locator('[data-mm-room-media="custom"]');
    const wait=async(locator,visible=true)=>locator.first().waitFor({state:visible?'attached':'detached',timeout:8000});
    await wait(images);
    assert.equal(await slots.count(),2);
    assert.equal(await root.textContent(),framed?'开头甲🌸乙阅读丙丁戊':'开头甲🌸乙[view]丙丁[/view]戊');
    const src=await images.first().getAttribute('src');
    assert.match(src,/^blob:/);
    await root.evaluate(n=>{n.dataset.steady='true';const d=n.querySelector('details');if(d)d.open=true;});
    await page.evaluate(()=>presenter.receive(get('1',[literal,file])));
    await wait(slots.nth(1).locator('img'));
    assert.equal(await images.count(),2);
    assert.equal(await slots.nth(1).textContent(),await page.evaluate(()=>literal));
    assert.equal(await root.getAttribute('data-steady'),'true');
    assert.equal(await images.first().getAttribute('src'),src);
    if(framed){
      assert.equal(await root.locator('details[open] img').count(),1);
      assert.equal(await outer.locator('iframe').getAttribute('sandbox'),'allow-scripts');
      assert.equal(await root.evaluate(n=>n.ownerDocument.defaultView.origin),'null');
    }
    await page.evaluate(()=>presenter.receive(get('1',[stale])));
    await wait(slots.nth(1).locator('img'),false);
    assert.equal(await slots.nth(1).textContent(),'attachment');
    await page.evaluate(()=>{presenter.forget('0');writer.forget('caption')});
    await wait(images,false);
    assert.ok(!(await root.textContent()).includes('开头'));
    if(!framed)assert.equal(await page.evaluate(async src=>{try{return (await fetch(src)).ok}catch{return false}},src),false);
    await page.evaluate(()=>{msg.extra.miemie_lobby_variant=1;display.sync(room)});
    await wait(root.getByText('other',{exact:true}));
    assert.equal(await root.locator('details[open]').count(),0);
    await page.evaluate(()=>{context.chatMetadata.miemie_lobby_branch='new';display.sync(room)});
    await wait(root.getByText('other',{exact:true}),false);
    if(!framed){
      // A depth / summary rule can intentionally hide every attachment.
      // A native redraw must not restore the hidden raw markers or content.
      await page.evaluate(()=>display.sync({...room,hash:'filtered',rules:[
        {placement:[2],findRegex:'/^.*$/s',replaceString:'可见摘要'},
      ]}));
      await wait(outer.getByText('可见摘要',{exact:true}));
      await page.evaluate(()=>context.updateMessageBlock(0,msg));
      await wait(outer.getByText('可见摘要',{exact:true}));
      assert.equal(await outer.locator('[data-mm-room-media]').count(),0);
      assert.equal(await page.evaluate(()=>msg.mes===raw),true);
    }
    await page.evaluate(()=>{presenter.release();writer.release();off.release();});
    await wait(root.locator('[data-mm-room-media]'),false);
    assert.equal(await page.evaluate(()=>msg.mes===raw),true);
    await page.evaluate(()=>display.close());
    assert.equal(await outer.textContent(),await page.evaluate(()=>raw));
    assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
    console.log(engine.name(),framed?'card':'plain','inline, redraw, release, branch, safety OK');
  }finally{await browser.close();}
}
