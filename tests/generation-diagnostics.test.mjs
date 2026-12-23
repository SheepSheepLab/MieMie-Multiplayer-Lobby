import test from 'node:test';
import assert from 'node:assert/strict';
import {ttSummary,replySummary,requestSummary,environmentSummary} from '../src/generation-diagnostics.mjs';

test('读取版本失败时不干扰生成，不从宿主网址和非字符串别名推断模型',()=>{
 const host={location:{href:'https://private.example/PRIVATE'},document:{querySelector(){throw Error('PRIVATE');}}};
 const env=environmentSummary(host,{toString(){throw Error('PRIVATE');}});
 assert.equal(env.客户端,'酒馆');
 assert.equal(env.酒馆界面版本,null);
 assert.equal(env.模型系列,'其他或未知');
 assert.doesNotMatch(JSON.stringify(env),/PRIVATE/);
});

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
test('TT 不向模型附加诊断提示，失败时只认同一组消息且不保留正文',async()=>{
 const messages=[{role:'system',content:'场景\n甲'},{role:'user',content:[{type:'text',text:'测试"同名"行动'}]}];
 const api={index:async()=>[1,2].map(id=>({id,timestampMs:10,durationMs:id,ok:true})),
  getRaw:async id=>({requestRaw:JSON.stringify({messages:id===1?messages:messages.slice(1)},null,2),responseRaw:'{}'})};
 const result=await ttSummary(api,()=>messages,9,20);
 assert.equal(result.耗时毫秒,1);
 assert.doesNotMatch(JSON.stringify(result),/场景|同名/);
 assert.equal(await ttSummary(api,()=>[],9,20),'未找到本次调用的日志');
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

test('同窗超过十二个日志时按 TT 实际保留量查本次标记，不读取时间范围外正文',async()=>{
 const entries=Array.from({length:65},(_,id)=>({timestampMs:id,ok:true,id}));
 const result=await ttSummary({
  getKeep:async()=>entries.length,
  index:async({limit}={})=>entries.slice(-(limit??50)),
  getRaw:async id=>{assert(id<=4&&id>=2);return {requestRaw:id===2?'mm-log-target':'另一条',responseRaw:'{"error":{"code":429}}'};},
 },'mm-log-target',2,4);
 assert.equal(result.返回码,429);
});
test('诊断保留末尾结构与正确识别的席位，不抄录提示或模型正文',()=>{
 const status='<user0><status>PRIVATE</status></user0>'.repeat(65);
 const reply=replySummary(status+'<user1><status>PRIVATE</status></user1>');
 assert(reply.完整席位.includes('user1'));
 assert.equal(reply.标签.at(-1),'</user1>');
 const request=requestSummary([{role:'system',content:'FORMAT' + ('<status_format>'+status+'</status_format>').repeat(13)+'<user1>END'}],{heading:'FORMAT',end:'END'});
 assert.equal(request.模板标签.length,13);
 assert.equal(request.格式顺序标签.at(-1),'<user1>');
 assert(!JSON.stringify({request,reply}).includes('PRIVATE'));
});
