import test from 'node:test';
import assert from 'node:assert/strict';
import {ttSummary,replySummary,requestSummary,environmentSummary} from '../src/generation-diagnostics.mjs';

test('失败报告只保留状态标签、公共模型系列和数值版本',()=>{
 const hidden='PRIVATE_123';
 const body='<user0><status>'+hidden+'</status></user0><user1><status>';
 const messages=[{role:'system',content:'<status_format>'+body+'</status_format>\nFORMAT\n'+body+'\nEND'}];
 const report=[requestSummary(messages,{heading:'FORMAT',end:'END'}),replySummary(body),
  environmentSummary({},'gemini-'+hidden,'咩咩预设 - ver 6.2.0 '+hidden)];
 assert.deepEqual(report[1].完整席位,['user0']);
 assert.equal(report[2].预设名中的版本,'6.2.0');
 assert.ok(!JSON.stringify(report).includes(hidden));
});
test('TT 同窗多个调用只采纳带本次编号的记录，屏蔽原文和自定义错误',async()=>{
 const marker='mm-log-target';
 let count=0;
 const api={index:async()=>[{id:1,timestampMs:10,durationMs:120001,ok:true},{id:2,timestampMs:11}],
  getRaw:async id=>({requestRaw:id===1?marker:'unrelated',responseRaw:JSON.stringify({
   choices:[{finish_reason:'content_filter',message:{content:'PRIVATE',refusal:'PRIVATE'}}]})}),
  getPreview:async id=>{assert.equal(id,1);count++;return {errorMessage:'PRIVATE'};}};
 const result=await ttSummary(api,marker,9,20);
 assert.equal(result.结束原因,'CONTENT_FILTER');assert.equal(result.含拒绝字段,true);
 assert.equal(count,0);assert.ok(!JSON.stringify(result).includes('PRIVATE'));
 assert.equal(await ttSummary(api,'other',9,20),'未找到本次调用的日志');
 api.index=async()=>[{id:1,timestampMs:10,durationMs:120001,ok:false}];
 api.getRaw=async()=>({requestRaw:marker,responseRaw:''});
 api.getPreview=async()=>({errorMessage:'Custom OpenAI endpoint failed with status 524: PRIVATE'});
 const timeout=await ttSummary(api,marker,9,20);
 assert.equal(timeout.返回码,524);assert.equal(timeout.原始响应有内容,false);
});
