// Run with node tests/sync-code-reader-ui.mjs. Optional local script exports
// are treated strictly as text and are never evaluated or sent to a server.
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

const bundle=await build({bundle:true,write:false,stdin:{resolveDir:process.cwd(),contents:
 "import {readResource} from './src/sync-resource-reader';window.readResource=readResource;"}});
const css=await readFile('src/ui.css','utf8')+'\n'+await readFile('src/sync-center.css','utf8');
const inputs=await Promise.all(process.argv.slice(2).map(async path=>JSON.parse(await readFile(path)).content));
if(!inputs.length)inputs.push('/* 原始脚本 */\n'+'A'.repeat(5*1024*1024)+'\n</pre><img src=x onerror=alert(1)>');
for(const engine of [webkit,chromium]){
 const browser=await engine.launch();
 try{
  for(const width of [390,1000]){
   const page=await browser.newPage({viewport:{width,height:840}});
   await page.route('**/*',r=>r.abort());
   await page.setContent('<section class="mm-lobby"><div class="mm-reader"></div></section>');
   await page.addStyleTag({content:css});await page.addScriptTag({content:bundle.outputFiles[0].text});
   for(const source of [...inputs,'x'.repeat(8191)+'🌙'+'a'.repeat(8189)+'\r\n尾']){
    const result=await page.evaluate(async value=>{
     const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
     const div=document.querySelector('.mm-reader');
     let copied;
     Object.defineProperty(navigator,'clipboard',{configurable:true,value:{async writeText(text){copied=text;}}});
     const item={kind:'脚本',name:'QA',data:{content:value}};
     const start=performance.now();
     window.readResource(div,item,()=>{throw Error('must not escape entire source');},false);
     const pre=div.querySelector('[data-reader-source]');
     const firstPaint=pre.offsetHeight && performance.now()-start;
     assert(!div.querySelector('img,script'),'injected code');
     assert(div.querySelector('.mm-reader-raw pre').textContent==='','raw JSON eager');
     const check=async (pre,full)=>{
      const bar=pre.previousElementSibling;
      const [back,next,copy]=bar.querySelectorAll('button');
      const jump=bar.querySelector('input');
      assert(back.disabled&&pre.textContent.length<=8192,'initial code page');
      assert(bar.scrollWidth<=bar.clientWidth+1&&pre.scrollWidth<=pre.clientWidth+1,'overflow');
      let cursor=0,pages=0;
      do{
       const part=pre.textContent;
       assert(part.length&&!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(part)&&full.startsWith(part,cursor),'lossy page');
       cursor+=part.length;pages++;
       assert(pages<=Math.ceil(full.length/8192),'loop');
       if(next.disabled)break;
       next.click();
      }while(true);
      assert(cursor===full.length,'truncated');
      back.click();assert(!next.disabled,'previous');
      jump.value='1';jump.dispatchEvent(new Event('change'));
      assert(back.disabled&&pre.scrollTop===0,'jump');
      copy.click();await Promise.resolve();
      assert(copied===full,'full copy');
      assert(copy.querySelector('.mm-command-badge')?.textContent==='已复制','copy receipt');
      assert(bar.scrollWidth<=bar.clientWidth+1,'receipt cannot widen reader');
      next.click();
      assert(!bar.querySelector('.mm-command-badge,.mm-command-status'),'page change clears receipt');
      back.click();
      return pages;
     };
     const pages=await check(pre,value);
     const details=div.querySelector('details');details.open=true;details.dispatchEvent(new Event('toggle'));
     await check(details.querySelector('pre'),JSON.stringify(item.data,null,2));
     assert(item.data.content===value,'import changed');
     div.replaceChildren();
     return {chars:value.length,firstPaint,pages};
    },source);
    assert.ok(result.firstPaint<2000,'slow first paint');
    console.log('PASS',engine.name(),width,JSON.stringify(result));
   }
   await page.close();
  }
 }finally{await browser.close();}
}
