import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('a large lobby package keeps its complete script, manifest and release digests',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'lobby-build-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  for(const name of ['package.json','package-lock.json','THIRD_PARTY_NOTICES.txt','BRAND.md','ASSETS-LICENSE.md','LICENSE'])
    await copyFile(new URL('../'+name,import.meta.url),join(cwd,name));
  const manifest=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url)));
  manifest.description='附加说明'.repeat(6000)+'末尾';
  await writeFile(join(cwd,'manifest.json'),JSON.stringify(manifest));
  await mkdir(join(cwd,'licenses'));
  await mkdir(join(cwd,'src'));
  await writeFile(join(cwd,'src/main.ts'),'console.log("'+ 'x'.repeat(16*1024*1024)+'last");');
  await promisify(execFile)(process.execPath,[fileURLToPath(new URL('../build.mjs',import.meta.url))],{cwd});
  const metaBytes=await readFile(join(cwd,'dist/MieMie-Extension-update.json'));
  const meta=JSON.parse(metaBytes);
  const asset=await readFile(join(cwd,'dist',meta.asset.name)),text=JSON.parse(asset).content;
  assert.ok(asset.length>16*1024*1024&&metaBytes.length>64*1024);
  assert.deepEqual(meta.manifest,manifest);
  assert.ok(text.includes('xxxxlast'));
  assert.equal(asset.length,meta.asset.size);
  const digest=data=>createHash('sha256').update(data).digest('hex');
  assert.equal(digest(asset),meta.asset.sha256);
  assert.equal(digest(text),meta.contentSha256);
});
