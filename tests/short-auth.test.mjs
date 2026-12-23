import test from 'node:test';import assert from 'node:assert/strict';import {roomCode,passwordKey,proof,verifyProof,nonce,parseShort} from '../src/short-auth.mjs';
test('六位号码与完整邀请格式',()=>{for(let i=0;i<100;i++)assert.match(roomCode(),/^\d{6}$/);assert.equal(parseShort('123456').code,'123456');assert.equal(parseShort('MM3.123456.'+'a'.repeat(43)).fingerprint,'a'.repeat(43));assert.throws(()=>parseShort('12345'));});
test('密码证明绑定本次挑战和方向，错误密码及重放均拒绝',async()=>{const salt=nonce(),key=await passwordKey('correct',salt),bad=await passwordKey('wrong',salt),value=await proof(key,'guest:first');assert.equal(await verifyProof(key,'guest:first',value),true);assert.equal(await verifyProof(bad,'guest:first',value),false);assert.equal(await verifyProof(key,'guest:second',value),false);assert.equal(await verifyProof(key,'host:first',value),false);});
test('短号撞号自动换号，其他网络错误不伪装成撞号',async()=>{const {allocatePeer}=await import('../src/short-transport.mjs');let count=0;const ids=[];const result=await allocatePeer({},async id=>{ids.push(id);if(count++===0){const e=Error('taken');e.type='unavailable-id';throw e;}return {id};},()=>count?'234567':'123456');assert.equal(result.code,'234567');assert.equal(ids.length,2);await assert.rejects(()=>allocatePeer({},async()=>{throw Error('network down');}),/network down/);});

test('短号真实 PBKDF2 派生使用完整多字节密码，末尾不同的挑战证明不可互用',async()=>{
 const password='长密码🍵'.repeat(2048),salt=nonce(),message=nonce();
 const first=await passwordKey(password+'甲',salt);
 const second=await passwordKey(password+'乙',salt);
 const valid=await proof(first,message);
 assert.notEqual(first,second);
 assert.equal(await verifyProof(first,message,valid),true);
 assert.equal(await verifyProof(second,message,valid),false);
});
