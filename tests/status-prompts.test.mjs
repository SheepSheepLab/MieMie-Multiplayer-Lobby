import test from 'node:test';
import assert from 'node:assert/strict';
import {expandStatusPrompts,findFormatSection} from '../src/status-prompts.mjs';

const heading='## 输出铁律·格式流水线';
const end='每个标签必须闭合。';
const author={name:'📜说明',content:'<!--\n作者：SheepSheep\n-->'};
const format={name:'⚙️格式',enabled:true,content:heading+'\n→ {{getvar::status_format_f}}\n'+end};
const section=findFormatSection({prompts:[format],prompts_unused:[author]});
const body='<status>位置与金钱\n按剧情填写，每轮更新。</status>';
const template='<status_format>保留全部字段\n'+body+'\n</status_format>';
const summary=heading+'\n→ <status>...</status>\n→ <affinity>...</affinity>\n'+end;

test('两到四人及非连续席位都得到完整模板和咩咩格式简写，处理可重复执行',()=>{
  for(const seats of [[0,3],[0,1,3],[0,1,2,3]]){
    const input=template+'\n'+summary;
    const result=expandStatusPrompts(input,seats,section);
    for(const seat of seats){
      assert.ok(result.includes(template.replace(body,'<user'+seat+'>'+body+'</user'+seat+'>')));
      assert.ok(result.includes('→ <user'+seat+'><status>...</status></user'+seat+'>'));
    }
    assert.equal(result.split('按剧情填写').length-1,seats.length);
    assert.equal(result.split('<affinity>').length,2);
    assert.equal(expandStatusPrompts(result,seats,section),result);
  }
});
test('署名、启用条目及变量共同限定格式适配，变量为空时跳过',()=>{
  for(const preset of [{prompts:[format,{...author,content:'感谢 SheepSheep'}]},
    {prompts:[author,{...format,enabled:false}]},{prompts:[author,{...format,content:heading}]}]){
    assert.equal(findFormatSection(preset),null);
    assert.equal(expandStatusPrompts(summary,[0,1],null),summary);
  }
  const empty=summary.replace('<status>...</status>','');
  assert.equal(expandStatusPrompts(empty,[0,1],section),empty);
  assert.equal(expandStatusPrompts(template,[0,1],null).split(body).length,3);
});

test('格式条目仅展开对应变量的位置，相同的相邻示例保持原文',()=>{
  const source=heading+'\n→ <status>...</status>\n→ {{getvar::status_format_f}}';
  const target=findFormatSection({prompts:[author,{...format,content:source}]});
  const input=source.replace('{{getvar::status_format_f}}','<status><hp>...</hp></status>');
  assert.equal(expandStatusPrompts(input,[0,2],target),heading+'\n→ <status>...</status>\n'+
    '→ <user0><status><hp>...</hp></status></user0>\n→ <user2><status><hp>...</hp></status></user2>');
});
