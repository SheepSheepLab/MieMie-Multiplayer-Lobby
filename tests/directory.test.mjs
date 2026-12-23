import test from 'node:test';import assert from 'node:assert/strict';import {createDirectory} from '../server/directory.mjs';
const invite='MM1.mm-12345678901234567890.'+'s'.repeat(32)+'.'+'f'.repeat(43),ownerToken='t'.repeat(32);
async function fixture(options={}){const server=createDirectory(options);await new Promise(r=>server.listen(0,'127.0.0.1',r));return {server,async call(path,body,token,method='POST'){const r=await fetch(`http://127.0.0.1:${server.address().port}${path}`,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()};},close:()=>new Promise(r=>server.close(r))};}
test('六位房间号、正确密码查询、错误密码不泄露连接信息、房主独占管理、结束失效',async()=>{const f=await fixture();try{const room=await f.call('/rooms',{invite,ownerToken,password:'咩咩123'});assert.equal(room.status,201);assert.match(room.data.code,/^\d{6}$/);const path='/rooms/'+room.data.code;for(const password of ['','wrong']){const r=await f.call(path+'/resolve',{password});assert.equal(r.status,404);assert.ok(!JSON.stringify(r).includes(invite));}assert.equal((await f.call(path+'/resolve',{password:'咩咩123'})).data.invite,invite);assert.equal((await f.call(path+'/heartbeat',{},'wrong')).status,404);assert.equal((await f.call(path,null,'wrong','DELETE')).status,404);assert.equal((await f.call(path+'/heartbeat',{},ownerToken)).status,200);assert.equal((await f.call(path,null,ownerToken,'DELETE')).status,200);assert.equal((await f.call(path+'/resolve',{password:'咩咩123'})).status,404);}finally{await f.close();}});
test('无密码房间、租期到期、碰撞重试，不复用活跃号码',async()=>{let now=1000,index=0;const f=await fixture({now:()=>now,leaseMs:500,allocate:()=>['123456','123456','234567'][index++]||'345678'});try{const a=await f.call('/rooms',{invite,ownerToken});const b=await f.call('/rooms',{invite,ownerToken});assert.equal(a.data.code,'123456');assert.equal(b.data.code,'234567');assert.equal((await f.call('/rooms/123456/resolve',{})).status,200);now=1600;assert.equal((await f.call('/rooms/123456/resolve',{})).status,404);}finally{await f.close();}});
test('连续错误尝试限流，非法字段拒绝，合法 65 字符密码可以建房',async()=>{const f=await fixture();try{for(let i=0;i<20;i++)assert.equal((await f.call('/rooms/123456/resolve',{password:'bad'})).status,404);assert.equal((await f.call('/rooms/123456/resolve',{password:'bad'})).status,429);assert.equal((await f.call('/rooms',{invite:'invalid',ownerToken})).status,400);assert.equal((await f.call('/rooms',{invite,ownerToken,password:['x']})).status,400);
 const created=await f.call('/rooms',{invite,ownerToken,password:'x'.repeat(65)});
 assert.equal(created.status,201);}finally{await f.close();}});

test('密码区分末尾且不依赖请求分块位置，保留房主权限保护',async()=>{
 const f=await fixture();
 try {
  const password='🌕密碼'.repeat(5500)+'甲';
  const largeInvite=invite.replace('mm-12345678901234567890','mm-'+('a'.repeat(256)));
  const room=await f.call('/rooms',{invite:largeInvite,ownerToken,password});
  assert.equal(room.status,201);
  const path='/rooms/'+room.data.code;
  assert.equal((await f.call(path+'/resolve',{password:password.slice(0,-1)+'乙'})).status,404);
  assert.equal((await f.call(path+'/resolve',{password})).data.invite,largeInvite);
  assert.equal((await f.call(path+'/heartbeat',{},'x'.repeat(32))).status,404);
  assert.equal((await f.call(path+'/heartbeat',{},ownerToken)).status,200);
 } finally {await f.close();}
});
test('持续随机碰撞时仍能分配不同号码，且不会替换旧房间',async()=>{
 const f=await fixture({allocate:()=> '123456'});
 try{
  const a=await f.call('/rooms',{invite,ownerToken,password:'first'});
  const b=await f.call('/rooms',{invite,ownerToken,password:'second'});
  assert.equal(b.status,201);
  assert.notEqual(a.data.code,b.data.code);
  assert.equal((await f.call('/rooms/123456/resolve',{password:'first'})).status,200);
 }finally{await f.close()}
});
