// Fixed import action, independent detail scrolling and room-only return.
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

const bundle=await build({bundle:true,write:false,stdin:{resolveDir:process.cwd(),contents:
 "import {createSyncResourceDetail} from './src/sync-resource-detail';window.detail=createSyncResourceDetail(s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;'));"}});
const css=(await Promise.all(['ui','sync-center','action-dock'].map(name=>readFile('src/'+name+'.css','utf8')))).join('\n');
for(const engine of [webkit,chromium]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({reducedMotion:'reduce',viewport:{width:390,height:844}});
  await page.route('**/*',r=>r.abort());
  await page.setContent('<!doctype html><style>body{margin:0;background:#05121c}#app{position:relative;margin:auto;width:min(95vw,640px);height:min(95vh,760px)}</style><div class="mm-lobby mm-main mm-sync-sheet" id="app"><div id="parent"><button id="trigger">资源详情</button></div></div>');
  await page.addStyleTag({content:css});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(()=>{
   const trigger=document.getElementById('trigger');
   const parent={container:document.getElementById('app'),sheet:document.getElementById('parent')};
   window.imports=0;
   window.openResource=(name,bound=true)=>{
    const root={name,kind:'角色卡',data:{description:'旅行者的故事',first_mes:'<opening>\n'+('海风轻轻拂过港口，旧灯塔在夜色中亮起。\n\n').repeat(40)+'终点'}};
    const items=[root,{name:'沿岸小镇',kind:'主世界书',data:{entries:[]}}];
    window.detail.show({root,items,bound},trigger,parent,async()=>{window.imports++});
   };
  });
  const detail=page.locator('.mm-sync-resource-detail');
  const bar=detail.getByRole('button',{name:'导入到我的酒馆',exact:true});
  const back=detail.getByRole('button',{name:'返回',exact:true});
  const body=detail.locator('.mm-sync-detail-body');
  for(const source of ['center','archive']){
   await page.locator('#app').evaluate((el,archive)=>el.classList.toggle('mm-sync-archive',archive),source==='archive');
   for(const [width,height] of [[1200,880],[390,844],[320,568],[844,390],[667,320]]){
    await page.setViewportSize({width,height});
    await page.evaluate(()=>openResource('港口 · 灯塔档案室'));
    const parent=await detail.locator('..').boundingBox(),frame=await detail.boundingBox();
    console.log(engine.name(),source,width,height,'parent',parent.width,parent.height,'detail',frame.width,frame.height);
    for(const [axis,size] of [['x','width'],['y','height']]){
     assert.ok(Math.abs(frame[size]-.95*parent[size])<1,source+' '+size+' must be 95%');
     assert.ok(Math.abs(frame[axis]+frame[size]/2-parent[axis]-parent[size]/2)<1,source+' centered '+axis);
    }
    const initial=await bar.boundingBox();
    const catalog=await detail.locator('.mm-sync-detail-catalog').boundingBox();
    assert.ok(initial.height>=44&&initial.y+initial.height<=catalog.y);
    assert.ok(Math.abs(initial.x-catalog.x)<1&&Math.abs(initial.width-catalog.width)<1);
    assert.equal(await detail.locator('footer button').count(),1);
    assert.equal(await body.evaluate(el=>el.scrollTop),0);
    if(process.env.MIEMIE_SYNC_PREVIEW)await detail.screenshot({path:process.env.MIEMIE_SYNC_PREVIEW+'/'+engine.name()+'-'+source+'-'+width+'.png'});
    assert.ok(await body.evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollTop>0;}));
    assert.deepEqual(await bar.boundingBox(),initial);
    const last=await detail.locator('.mm-sync-detail-file').last().boundingBox();
    assert.ok(last.y>=initial.y+initial.height&&last.y+last.height<=(await back.boundingBox()).y+1);
    const clicks=await page.evaluate(()=>imports);
    await bar.click();
    await detail.getByRole('status').filter({hasText:'已导入'}).waitFor();
    assert.equal(await page.evaluate(()=>imports),clicks+1);
    assert.equal(await bar.locator('.mm-command-badge').innerText(),'已导入');
    assert.equal(await detail.locator('.mm-sync-detail-status').isVisible(),false);
    if(width===320&&source==='center'){
     await bar.locator('.mm-command-badge').waitFor({state:'detached',timeout:3500});
     assert.equal(await detail.locator('.mm-command-status').count(),0);
    }
    assert.deepEqual(await detail.boundingBox(),frame);
    assert.deepEqual(await bar.boundingBox(),initial);
    await back.click();
    await detail.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>document.activeElement.id),'trigger');
    await page.evaluate(()=>openResource('沿海地区的灯塔档案室'.repeat(40)));
    const heading=detail.locator('h2');
    assert.equal(await heading.textContent(),'沿海地区的灯塔档案室'.repeat(40));
    assert.ok(await heading.evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollTop>0;}));
    const rect=await bar.boundingBox(),panel=await body.boundingBox();
    assert.ok(rect.y>=0&&rect.y+rect.height<=panel.y+1&&panel.y<(await back.boundingBox()).y);
    await back.click();
    await detail.waitFor({state:'hidden'});
    console.log('PASS',engine.name(),source,width,height,'95%, fixed, aligned, scroll, import, return');
   }
  }
  await page.evaluate(()=>openResource('旧档案',false));
  assert.equal(await bar.count(),0);
  await back.click();
 }finally{await browser.close();}
}
