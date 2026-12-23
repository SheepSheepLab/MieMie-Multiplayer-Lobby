import test from 'node:test';
import assert from 'node:assert/strict';
import {createLobbyExtensionApi} from '../src/extension-api.mjs';
import {attachmentPath, createSharedAttachments} from '../src/shared-attachments.mjs';

test('一次注册只给出声明的能力，来宾可识别联机楼层，旧句柄随分支失效',async()=>{
 const result={id:'first',variant:0};
 const room={state:{id:'room',results:[result]}};
 const writes=[];
 let role='host';
 const controller={
  room,closed:false,view:{id:'room',results:[result]},broadcast(){},
  captureFloor:()=>({room,roomId:room.state.id,branch:room.state.branch?.id??null,variant:0,resultId:result.id,role}),
  isCurrentFloor:target=>target.role===role&&target.branch===(room.state.branch?.id??null),
  publishAttachment:(_target,owner,path,file,kind)=>writes.push({owner,path,file,kind}),
 };
 const api=createLobbyExtensionApi(controller);
 const base={id:'fixture',name:'示例',version:'1.0.0'};
 const source=api.register({...base,capabilities:['status']});
 assert.throws(()=>api.register(base),/已注册/);
 const initial=source.forMessage();
 assert.equal(initial,source.forMessage());
 assert.equal(initial.publishAttachment,undefined);
 initial.reportStatus('working','更新正文');
 assert.equal(api.list()[0].status.label,'更新正文');
 const image=api.register({...base,id:'asset',capabilities:['image']});
 const file=new Blob(['bytes'],{type:'image/png'});
 await image.forMessage().publishAttachment({path:'scene/cut.png',file});
 assert.equal(writes[0].owner,'asset');
 assert.equal(writes[0].kind,'image');
 room.state.branch={id:'new'};
 api.notify();
 assert.equal(initial.signal.aborted,true);
 assert.throws(()=>initial.reportStatus('complete'),/过期/);
 assert.equal(api.list().find(item=>item.id==='fixture').status,null);
 role='guest';
 const guest=image.forMessage();
 assert.equal(guest.role,'guest');
 assert.equal(guest.publishAttachment,undefined);
 image.release();
 assert.equal(guest.signal.aborted,true);
 api.dispose();
});

test('附件只接受对应 MIME 的相对路径，并在完整校验后保存',async()=>{
 for(const path of ['../x.png','/x.png','x\\y.png','aux.mp3','%2e%2e/x.png','file.png?key=abc']){
  assert.throws(()=>attachmentPath(path),/相对路径/);
 }
 assert.equal(attachmentPath('audio/场景/旁白.mp3'),'audio/场景/旁白.mp3');
 const longPath=['audio',...Array.from({length:13},(_,i)=>`场景第${i}个目录`),'旁白'.repeat(100)+'.mp3'].join('/');
 assert(longPath.length>240);
 assert.equal(attachmentPath(longPath),longPath);
 const blobs=new Map(), requests=[];
 const store={get:async key=>blobs.get(key),put:async(key,blob)=>blobs.set(key,blob)};
 const conn={open:true,send:message=>requests.push(message)};
 const room={id:'room',results:[{attachments:[]}]};
 const guest=createSharedAttachments({store,view:()=>room,connection:()=>conn,changed(){}});
 const file=new Blob(['1234'],{type:'audio/wav'});
 await assert.rejects(guest.prepare('scene/audio.mp3',file,'audio'),/后缀/);
 const {entry,blob}=await guest.prepare('scene/audio.wav',file,'audio');
 room.results[0].attachments.push(entry);
 await guest.pump();
 const started=requests.at(-1);
 await guest.receive({type:'attachment-chunk',hash:entry.hash,index:0,transferId:started.transferId,data:btoa('4321')});
 assert.equal(guest.status(entry.hash),'failed');
 assert.equal(blobs.size,0);
 guest.reset();
 await guest.pump();
 const next=requests.at(-1);
 await guest.receive({type:'attachment-chunk',hash:entry.hash,index:0,transferId:next.transferId,data:btoa('1234')});
 assert.equal(guest.status(entry.hash),'ready');
 assert.equal(requests.at(-1).type,'attachment-ready');
  const saved=[...blobs.values()][0];
 assert.ok(saved instanceof ArrayBuffer);
 assert.equal(new TextDecoder().decode(saved),await blob.text());
 guest.reset();
 await guest.pump();
 assert.equal(requests.at(-1).type,'attachment-ready');
 guest.reset(true);
 blobs.set('attachment:room:'+entry.hash,blob);
 await guest.pump();
 assert.equal(guest.status(entry.hash),'ready');
 guest.reset(true);
});

test('第三方注册、版本、名称及当前楼层状态可越过原固定限制',()=>{
 const result={id:'first',variant:0};
 const room={state:{id:'room',results:[result]}};
 const controller={room,broadcast(){},captureFloor:()=>({room,roomId:'room',branch:null,variant:0,resultId:'first',role:'host'}),isCurrentFloor:()=>true};
 const api=createLobbyExtensionApi(controller);
 const name='第三方脚本'.repeat(30),version='1.0.0+'+'release'.repeat(8),label='处理中'.repeat(60)+'末尾';
 for(let i=0;i<49;i++)api.register({id:`additional-${i}`,name,version});
 const source=api.register({id:'status-tool',name,version,capabilities:['status']});
 assert.equal(api.list().length,50);
 source.forMessage(0).reportStatus('working',label);
 const last=api.list().at(-1);
 assert.equal(last.name,name);assert.equal(last.version,version);assert.equal(last.status.label,label);
 assert.throws(()=>api.register({id:'status-tool',name,version}),/已注册/);
 assert.throws(()=>source.forMessage(0).reportStatus('unknown',label),/状态无效/);
 api.dispose();
});


test('a replacement attachment starts immediately while the previous cache lookup is pending',async()=>{
  const room={id:'room',results:[{attachments:[]}]};
  let release;
  const lookup=new Promise(resolve=>{release=resolve;});
  const queries=[];
  const messages=[];
  const store={get:key=>{queries.push(key);return queries.length===1?lookup:Promise.resolve(null);}};
  const conn={open:true,send:message=>messages.push(message)};
  const receiver=createSharedAttachments({store,view:()=>room,connection:()=>conn,changed(){}});
  const first=await receiver.prepare('scene/a.wav',new Blob(['one'],{type:'audio/wav'}),'audio');
  const replacement=await receiver.prepare('scene/a.wav',new Blob(['two'],{type:'audio/wav'}),'audio');
  room.results[0].attachments=[first.entry];
  const pending=receiver.pump();
  room.results[0].attachments=[replacement.entry];
  await receiver.pump();
  release(null);
  try{
    await pending;
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(queries.length,2);
    assert.deepEqual(messages.map(message=>message.hash),[replacement.entry.hash]);
  }finally{conn.open=false;receiver.reset(true);}
});

test('a newer attachment request is served when the old request is still reading storage',async()=>{
  const room={id:'room',results:[{attachments:[]}]};
  let release;
  const waiting=new Promise(resolve=>{release=resolve;});
  const messages=[];
  const contents=new Map();
  let queries=0;
  const store={get:async key=>++queries===1?waiting:contents.get(key)};
  const conn={open:true,send:message=>messages.push(message)};
  const sender=createSharedAttachments({store,view:()=>room,connection:()=>null,changed(){}});
  const first=await sender.prepare('scene/a.wav',new Blob(['old'],{type:'audio/wav'}),'audio');
  const replacement=await sender.prepare('scene/a.wav',new Blob(['new'],{type:'audio/wav'}),'audio');
  room.results[0].attachments=[first.entry];
  const request=entry=>({hash:entry.hash,transferId:crypto.randomUUID(),start:0});
  const pending=sender.sendWindow(conn,'room',request(first.entry),()=>true);
  room.results[0].attachments=[replacement.entry];
  contents.set('attachment:room:'+replacement.entry.hash,replacement.blob);
  const latest=request(replacement.entry);
  await sender.sendWindow(conn,'room',latest,()=>true);
  release(first.blob);
  await pending;
  assert.deepEqual(messages,[{type:'attachment-chunk',hash:latest.hash,transferId:latest.transferId,index:0,data:btoa('new')}]);
});
