import test from 'node:test';import assert from 'node:assert/strict';
import {turnState,createActivityTracker} from '../src/activity.mjs';
const view=()=>({id:'room',chatEpoch:0,phase:'host-action',round:1,players:[{id:'h',seat:0},{id:'g',seat:1}],actions:[],chat:[],results:[]});
test('action orb burns only for eligible player; submitted/offline/waiting states extinguish',()=>{const v=view();assert.equal(turnState(v,'h',true,true).attention,true);assert.equal(turnState(v,'g',true,false).attention,false);v.phase='actions';v.actions=[{playerId:'h'}];assert.equal(turnState(v,'g',true,false).canAct,true);assert.equal(turnState(v,'h',true,true).attention,false);v.actions.push({playerId:'g'});assert.equal(turnState(v,'g',true,false).attention,false);assert.equal(turnState(v,'g',false,false).attention,false);});
test('only an explicit retry attracts host attention after actions are locked',()=>{
 const v=view();
 for(const phase of ['ready','error','generating']){
  v.phase=phase;
  assert.equal(turnState(v,'h',true,true).attention,phase==='error');
  assert.equal(turnState(v,'g',true,false).attention,false);
 }
});
test('unread chat excludes own messages, survives repeated snapshots, clears on viewing/clear/end/new room',()=>{const t=createActivityTracker(),v=view();v.chat=[{id:'1',playerId:'g'},{id:'2',playerId:'h'}];assert.equal(t.update(v,'h').chatUnread,1);assert.equal(t.update(v,'h').chatUnread,1);assert.equal(t.update(v,'h',{chatOpen:true}).chatUnread,0);v.chat.push({id:'3',playerId:'g'});assert.equal(t.update(v,'h').chatUnread,1);v.chat=[];v.chatEpoch++;assert.equal(t.update(v,'h').chatUnread,0);v.chat=[{id:'1',playerId:'g'}];assert.equal(t.update(v,'h').chatUnread,1);t.update(null,'h');assert.equal(t.update(v,'h').chatUnread,1);});
test('new story badge clears on viewing, while next turn attention remains independent',()=>{const t=createActivityTracker(),v=view();v.results=[{round:1}];assert.equal(t.update(v,'h').storyUnread,true);assert.equal(t.update(v,'h',{actionOpen:true}).storyUnread,false);assert.equal(turnState(v,'h',true,true).attention,true);v.results.push({round:2});assert.equal(t.update(v,'h').storyUnread,true);});
