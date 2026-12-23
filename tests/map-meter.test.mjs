import test from 'node:test';
import assert from 'node:assert/strict';
import {createMapMeter,meterReading} from '../src/map-meter.mjs';
import {readFiles,writeFiles} from '../src/resource-files.mjs';
import {toBase64} from '../src/room-map.mjs';

const map={format:3,hash:'abc',bytes:900};
function channel(){
 const log=[];
 return {open:true,log,send:row=>log.push(structuredClone(row))};
}
function guest(conn){
 return {connection:conn,seatedConnection:conn,view:{id:'r',map,mapMeters:[]},myId:'alice',
  mapSync:{state:'downloading',roomId:'r',descriptor:map,cachedBytes:200,resourceBytes:700,receivedBytes:30},notify(){}};
}

test('按已入座连接定位进度，来宾不能替其他人报告、提前就绪或转发私有数据',()=>{
 const a=channel(),b=channel(),old=channel(),messages=[];
 const c={room:{state:{id:'r'}},mapWire:{descriptor:map},view:{map},mode:'host',
  installedPlayers:new WeakSet(),connections:new Map([[a,'alice'],[b,'bob'],[old,'older']]),
  notify:(_,which)=>messages.push(which)};
 const meter=createMapMeter(c);
 for(const conn of [a,b])meter.peers.add(conn);
 const reading={state:'downloading',received:300,total:700,cached:200};
 const report={type:'map-progress',id:'bob',roomId:'r',hash:map.hash,reading:{...reading,id:'bob',private:'hidden'}};
 for(const invalid of [{roomId:'stale'},{hash:'old'},...[
   {state:'ready'},{state:'unknown'},{received:701},{received:-1},{cached:190},{received:0.6},{total:null},
 ].map(x=>({reading:{...reading,...x}}))])meter.onReport(a,{...report,...invalid});
 meter.onReport(old,report);meter.onReport(channel(),report);
 assert.equal(messages.length,0);
 meter.onReport(a,report);meter.onReport(a,report);
 assert.deepEqual(messages,['map-progress']);
 assert.deepEqual(meter.readings(),[{id:'alice',...reading},{id:'bob',state:'checking'},{id:'older',state:'pending'}]);
 assert.equal(a.log.length+old.log.length,0);
 assert.deepEqual(b.log,[{type:'map-meters',hash:map.hash,roomId:'r',entries:meter.readings()}]);
 assert.equal(c.installedPlayers.has(a),false);
 c.installedPlayers.add(a);
 meter.onReport(a,{...report,reading:{state:'error'}});
 assert.deepEqual(meter.readings()[0],{id:'alice',state:'ready'});
 c.installedPlayers=new WeakSet();
 c.mapWire.descriptor={...map,hash:'new'};
 assert.equal(meter.readings()[0].state,'checking');
 c.connections.delete(a);
 assert.equal(meter.readings().length,2);
});
test('多片下载合并通报，慢速、校验、确认、出错和完成立即送达，离房取消待发',async()=>{
 const conn=channel(),c=guest(conn),meter=createMapMeter(c);
 meter.publish();
 for(let i=31;i<=330;i++){c.mapSync.receivedBytes=i;meter.publish();}
 assert.ok(conn.log.length<5);
 await new Promise(r=>setTimeout(r,100));
 assert.equal(conn.log.at(-1).reading.received,330);
 c.mapSync.slow='still waiting';meter.publish();assert.equal(conn.log.at(-1).reading.state,'slow');
 c.mapSync.slow='';c.mapSync.receivedBytes=700;meter.publish();
 assert.equal(conn.log.at(-1).reading.received,700);
 for(const state of ['verifying','confirm','installing','enable-assets','refreshing-assets','asset-error']){
  c.mapSync.state=state;meter.publish();assert.equal(conn.log.at(-1).reading.state,state==='asset-error'?'error':state);
 }
 c.mapSync.state='downloading';c.mapSync.receivedBytes=0;meter.publish();
 c.mapSync.receivedBytes=1;meter.publish();meter.reset();c.leaving=true;
 await new Promise(r=>setTimeout(r,100));assert.equal(conn.log.at(-1).reading.received,0);
 assert.equal(meterReading({state:'downloading',resourceBytes:0,receivedBytes:0}).total,0);
});
test('旧连接、其他房间、未协商的房主无进度回报，过时快照不改变本机状态',()=>{
 const conn=channel(),c=guest(conn),meter=createMapMeter(c);
 c.seatedConnection=null;meter.publish();c.seatedConnection=conn;
 c.view.mapMeters=undefined;meter.publish();c.view.mapMeters=[];
 c.view.id='other';meter.publish();c.view.id='r';
 assert.equal(conn.log.length,0);
 const m={roomId:'r',hash:'abc',entries:[{state:'error',id:'alice'},{state:'confirm',id:'bob'}]};
 meter.onSnapshot({...m,hash:'other'});meter.onSnapshot({...m,roomId:'other'});
 assert.deepEqual(c.view.mapMeters,[]);
 meter.onSnapshot(m);
 const rows=meter.readings();assert.equal(rows.find(r=>r.id==='alice').state,'downloading');
 assert.equal(rows.find(r=>r.id==='bob').state,'confirm');
});
test('损坏的缓存重新下载，进度只计一次且与资源总量相符',async()=>{
 const values=new Map(),store={get:k=>values.get(k),put:(k,v)=>values.set(k,v)};
 const data={overview:'湖面有风',text:'真实资源'.repeat(35000)};
 const {descriptor}=await writeFiles(store,'r',data);
 const guest={get:k=>values.get(k),put:()=>{},has:()=>true};
 const [key,body]=[...values].find(([,v])=>v.length>3000);
 guest.get=k=>k===key?new Uint8Array(body.length):values.get(k);
 const downloaded=[],samples=[];
 const result=await readFiles(guest,'r',descriptor,{fetch:async(part,progress)=>{
  downloaded.push(part.hash);progress(part.bytes);return toBase64(body);
 },progress:(...row)=>samples.push(row)});
 assert.deepEqual(result,data);assert.equal(downloaded.length,1);
 for(const [received,total,cached,all] of samples){
  assert.ok(received>=0&&received<=total);assert.equal(total+cached,all);
 }
 assert.deepEqual(samples.at(-1),[body.length,body.length,descriptor.bytes-body.length,descriptor.bytes]);
});
