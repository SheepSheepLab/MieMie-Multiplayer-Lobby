import test from 'node:test';
import assert from 'node:assert/strict';
import {personalImportPlan} from '../src/personal-import.mjs';
import {bundleForResource,roomInventory} from '../src/sync-resources.mjs';

const map={
  roomId:'room',avatar:'image',
  card:{spec:'chara_card_v3',spec_version:'3.0',data:{name:'card',character_book:{entries:[]},extensions:{
    regex_scripts:[{id:'card-rx',findRegex:'old'}],tavern_helper:{scripts:[{id:'card-script',name:'card script'}]},
  }}},
  books:[{name:'primary',data:{entries:{}}},{name:'extra',data:{entries:{}}},{name:'global',data:{entries:{}}}],
  links:{primary:'primary',additional:['extra'],global:['global']},
  preset:{name:'preset',data:{settings:{},prompts:[],extensions:{regex_scripts:[{
    id:'preset-rx',script_name:'rule',find_regex:'old',trim_strings:['x'],source:{ai_output:true,reasoning:true},destination:{display:true},
  }]}}},
};

test('clicking the card, either worldbook or a script opens the same complete card bundle',()=>{
  const [group]=roomInventory(map);
  const whole=bundleForResource(group,group.items[0]);
  for(const item of group.items)assert.deepEqual(bundleForResource(group,item),whole);
  const plan=personalImportPlan('room',whole,map);
  assert.deepEqual(plan.books.map(book=>book.name),['primary','extra']);
  assert.deepEqual(plan.links,{primary:'primary',additional:['extra']});
  assert.equal(plan.card.data.extensions.tavern_helper.scripts[0].id,'card-script');
  assert.equal(plan.card.data.extensions.regex_scripts[0].id,'card-rx');
  assert.equal(plan.card.data.character_book,undefined);
  assert.equal(plan.preset,undefined);
});

test('preset regex stays scoped to its preset and an independent worldbook stays independent',()=>{
  const [,conversation,preset]=roomInventory(map);
  const plan=personalImportPlan('room',bundleForResource(preset,preset.items[1]),map);
  const [rule]=plan.preset.data.extensions.regex_scripts;
  assert.deepEqual(rule.placement,[2,6]);
  assert.equal(rule.markdownOnly,true);
  assert.equal(rule.scriptName,'rule');
  assert.equal(plan.globalRegexes,undefined);
  assert.deepEqual(personalImportPlan('room',bundleForResource(conversation,conversation.items[0])),{
    roomId:'room',books:[{name:'global',data:{entries:{}}}],
  });
});

test('an archived superseded binding does not appear in a current bundle',()=>{
  const [group]=roomInventory({...map,links:{...map.links,additional:[]}},roomInventory(map));
  const old=group.items.find(item=>item.name==='extra');
  assert.equal(old.retained,true);
  assert.equal(bundleForResource(group,old).bound,false);
  assert.ok(bundleForResource(group,group.items[0]).items.every(item=>item.name!=='extra'));
});
