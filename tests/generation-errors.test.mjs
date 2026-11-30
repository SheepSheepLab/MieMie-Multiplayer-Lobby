import test from 'node:test';
import assert from 'node:assert/strict';
import {generationReply,splitReply} from '../src/context.mjs';
import {GenerationError,providerFields,providerFailure,classifyFailure} from '../src/generation-errors.mjs';
import {Controller} from '../src/controller.mjs';

const players=[0,1].map(seat=>({id:String(seat),seat,name:'角色',description:''}));
const missing=new GenerationError('未识别到状态栏','大厅没有识别到状态栏。');
const completion=(finish_reason,content='片段')=>({choices:[{finish_reason,message:{content}}]});

test('按同次请求的明确接口字段解释错误，支持适配器对象、JSON 及 TT 日志',()=>{
  const cases=[
    [completion('content_filter'),'内容过滤'],[completion('length'),'达到长度上限'],
    [{candidates:[{finishReason:'MAX_TOKENS'}]},'达到长度上限'],
    [{candidates:[{finishReason:'SAFETY'}]},'内容过滤'],
    [{promptFeedback:{blockReason:'BLOCKLIST'}},'内容过滤'],
    [{promptFeedback:{blockReason:'OTHER'}},'请求被拦截'],
    [{choices:[{message:{refusal:'private'}}]},'接口拒绝生成'],
    [completion('tool_calls'),'工具调用'],
    [{error:{code:'content_filter'}},'内容过滤'],[{error:{message:'unknown'}},'接口错误'],
    ...[400,401,403,404,408,413,429,500,502,503,504,524].map(code=>[{error:{code}},String(code)]),
  ];
  for(const [body,category] of cases){
    assert.equal(classifyFailure(missing,providerFields(body),'状态栏校验').category,category);
    for(const value of [body,JSON.stringify(body)])assert.throws(()=>generationReply(value),e=>e.category===category);
  }
});
test('未知原因、空响应、仅含关键词的剧情、单人或重复标签区分处理',()=>{
  const valid='HTTP 524 和 CONTENT_FILTER 是本回合的暗号。'+players.map(p=>'<user'+p.seat+'><status>安全</status></user'+p.seat+'>').join('');
  assert.equal(generationReply(valid),valid);
  assert.equal(generationReply(completion('stop',valid)),valid);
  assert.equal(splitReply(valid,players).players.length,2);
  assert.throws(()=>generationReply(' '),e=>e.category==='没有正文');
  assert.throws(()=>splitReply('普通正文 CONTENT_FILTER 524',players),e=>e.category==='未识别到状态栏');
  assert.throws(()=>splitReply('<user0><status>A</status></user0>',players),/缺少完整的 user1/);
  assert.throws(()=>splitReply('<user0><status>A</status></user0>'.repeat(2),players),/重复/);
  assert.equal(classifyFailure(missing,{结束原因:'STOP',拦截原因:'BLOCK_REASON_UNSPECIFIED'},'状态栏校验'),missing);
  assert.equal(classifyFailure(Error('disk full'),{返回码:524},'回合处理与写入').category,'回合处理与写入');
  assert.equal(providerFailure(providerFields({},Error('卡号 524 无法读取'))),null);
  assert.equal(providerFailure(providerFields({},Error('Got response status 524'))).category,'524');
});
test('控制器等到对应日志后只发布一次正确错误，取消或换房后的日志不会覆盖新状态',async()=>{
  for(const stale of [false,true]){
    const attempt='attempt';
    let finish,enter;
    const waiting=new Promise(resolve=>{enter=resolve;});
    const adapter={generate:async(state,diag)=>{diag.marker=attempt;return '正文';},
      readDiagnosticLog:()=>{enter();return new Promise(resolve=>{finish=resolve;});}};
    const c=new Controller({},adapter);
    const messages=[];
    const room={state:{phase:'generating',attemptId:attempt,round:1,frozen:{players}},
      fail:(id,message)=>messages.push(message)};
    Object.assign(c,{room,closed:false,refreshHostChat(){},broadcast(){}});
    const task=c.generateAttempt(room,attempt);
    await waiting;
    assert.deepEqual(messages,[]);
    if(stale)c.room=null;
    finish({结束原因:'CONTENT_FILTER'});
    await task;
    assert.equal(messages.length,stale?0:1);
    if(!stale){
      assert.match(messages[0],/CONTENT_FILTER/);
      assert.equal(c.diagnostics[0].提示类别,'内容过滤');
    }
  }
});

test('笼统失败记录不能覆盖更具体的超时或网络错误；接口与大厅标签不一致单独报告',()=>{
  const log={记录成功:false};
  assert.equal(classifyFailure(Error('Failed to fetch'),log,'房主生成').category,'网络请求失败');
  assert.equal(classifyFailure(new GenerationError('524','超时'),log,'房主生成').category,'524');
  assert.equal(classifyFailure(missing,log,'状态栏校验').category,'请求失败');
  assert.equal(classifyFailure(missing,{接口正文:{完整席位:['user0']}},'状态栏校验',{完整席位:[]}).category,'接口与大厅收到的席位不同');
  const director=classifyFailure(Error('故事导演：缺少有效的本轮请求标记，请重新发送。'),log,'房主生成');
  assert.equal(director.category,'故事导演未识别联机请求');
  assert.match(director.message,/行动已保留.*关闭故事导演后重试/);
  assert.throws(()=>generationReply({candidates:[{content:{parts:'unexpected'}}]}),e=>e.category==='没有正文');
});
