import {PRODUCT_IDENTITY as PRODUCT,isProductVersion} from './product.mjs';
import {build} from 'esbuild';
import buildAbout from './about/build.cjs';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,copyFile, readdir} from 'node:fs/promises';
const pkg=JSON.parse(await readFile('package.json','utf8'));
const lock=JSON.parse(await readFile('package-lock.json','utf8'));
const manifest=JSON.parse(await readFile('manifest.json','utf8'));
const version=pkg.version;
const {id:productId,repository}=manifest;
const {scriptId}=PRODUCT;
const tag='v'+version;
// See server/README.txt. Ordinary source builds stay independent. Official
// candidates must be reproducible even when the shell exports no TURN URL.
const officialTurn='https://turn.sheepsheeplab.com/v1/ice';
const official=process.argv.includes('--official');
const turnCredentialUrl=process.env.MIEMIE_TURN_CREDENTIAL_URL||(official?officialTurn:'');
if(official&&turnCredentialUrl!==officialTurn)throw Error('Official builds require the official TURN credential endpoint');
if(!turnCredentialUrl)console.warn('Direct-only build (no TURN). For official testing use npm run build -- --official');
if(turnCredentialUrl){
  const url=new URL(turnCredentialUrl);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error('The built-in TURN service must use a public HTTPS URL without credentials');
}
const hash=value=>createHash('sha256').update(value).digest('hex');
if(!isProductVersion(version))throw Error('Product version must be MAJOR.MINOR.PATCH with one digit each for MINOR and PATCH');
if(pkg.name!==PRODUCT.packageName||pkg.author!==PRODUCT.author||pkg.repository!==PRODUCT.repository||pkg.license!=='GPL-3.0-or-later')throw Error('Product identity mismatch');
if(lock.name!==pkg.name||lock.version!==version||lock.packages[''].name!==pkg.name||lock.packages[''].version!==version)throw Error('Lockfile identity mismatch');
if(manifest.version!==version||manifest.name!==PRODUCT.name||manifest.author!==PRODUCT.author||
   manifest.repository!==PRODUCT.repository||manifest.homepage!==PRODUCT.repository||manifest.license!==pkg.license||
   manifest.contributes.launcher.title!==PRODUCT.launcherName||manifest.entry!=='lobby.js')
  throw Error('Release manifest identity mismatch');
await mkdir('dist',{recursive:true});
await build({entryPoints:['src/main.ts'],bundle:true,format:'iife',target:['safari16','chrome110'],outfile:'dist/lobby.js',loader:{'.css':'text','.png':'dataurl','.jpg':'dataurl','.wav':'dataurl','.ttf':'dataurl'},define:{__MIEMIE_ABOUT__:JSON.stringify(buildAbout()),__MIEMIE_TURN_CREDENTIAL_URL__:JSON.stringify(turnCredentialUrl)},legalComments:'eof',minify:false});
await mkdir('dist/licenses',{recursive:true});
let notices=await readFile('THIRD_PARTY_NOTICES.txt','utf8');
for(const file of ['BRAND.md','ASSETS-LICENSE.md']){await copyFile(file,'dist/'+file);notices+='\n\n'+file+'\n'+await readFile(file,'utf8');}
for(const file of await readdir('licenses')){await copyFile('licenses/'+file,'dist/licenses/'+file);notices+='\n\n'+file+'\n'+await readFile('licenses/'+file,'utf8');}
notices+='\n\nGPL-3.0-or-later\n'+await readFile('LICENSE','utf8');
const identity={schemaVersion:1,productId,version,scriptId,repository};
const marker='// MieMie-Extension-Build: '+JSON.stringify(identity)+'\n';
const content=marker+'/*!\n'+notices.replaceAll('*/','* /')+'\n*/\n'+await readFile('dist/lobby.js','utf8');
if(turnCredentialUrl&&!content.includes(JSON.stringify(turnCredentialUrl)))throw Error('TURN credential endpoint absent from bundle');
await writeFile('dist/lobby.js',content);
const artifact={type:'script',enabled:true,name:`${PRODUCT.name} ${version}`,id:scriptId,content,info:'SheepSheep · 2–4 人联机 RP。支持 SillyTavern 1.14–1.19 与酒馆助手 4.11.3。房主使用聊天补全接口。',button:{enabled:false,buttons:[]},data:{},export_with:{data:true,button:true}};
const name=`${PRODUCT.artifactPrefix}-Extension-${version}.json`;
const bytes=Buffer.from(JSON.stringify(artifact,null,2)+'\n');
const update={
  schemaVersion:1,format:'tavern-helper-script',productId,version,tag,scriptId,manifest,
  asset:{name,size:bytes.length,sha256:hash(bytes)},contentSha256:hash(content),
};
await writeFile('dist/'+name,bytes);
await writeFile('dist/MieMie-Extension-update.json',JSON.stringify(update,null,2)+'\n');
await copyFile('manifest.json','dist/manifest.json');
await copyFile('LICENSE','dist/LICENSE');
await copyFile('THIRD_PARTY_NOTICES.txt','dist/THIRD_PARTY_NOTICES.txt');
console.log('Built importable Tavern Helper script',turnCredentialUrl===officialTurn?'(official TURN)':turnCredentialUrl?'(custom TURN)':'(direct only)');
