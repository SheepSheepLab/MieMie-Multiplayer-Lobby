import test from 'node:test';import assert from 'node:assert/strict';
import {turnState,createActivityTracker} from '../src/activity.mjs';
import {Room} from '../src/room.mjs';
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
test('unrelated refreshes reuse unread history and a replacement snapshot still reconciles',()=>{
 const tracker=createActivityTracker(),v=view();
 let reads=0;
 v.chat=new Proxy([{id:'seen',playerId:'h'},{id:'unread',playerId:'g'}],{
  get(rows,key){if(key==='0')reads++;return rows[key];},
 });
 assert.equal(tracker.update(v,'h',{chatOpen:true}).chatUnread,0);
 const first=reads;
 for(let i=0;i<100;i++){
  assert.equal(tracker.update({...v,round:i},'h').chatUnread,0);
 }
 assert.equal(reads,first,'past messages stay untouched on unrelated updates');
 v.chat.push({id:'new',playerId:'g'});
 assert.equal(tracker.update(v,'h').chatUnread,1);
 v.chat=[{id:'replacement',playerId:'g'},v.chat.at(-1)];
 assert.equal(tracker.update(v,'h').chatUnread,2);
 assert.equal(tracker.update(v,'g').chatUnread,0);
});
test('messages with the same id from different players have independent unread states',()=>{
 const tracker=createActivityTracker(),v=view();
 const message={id:'first',playerId:'g'},next={id:'first',playerId:'another-guest'};
 const unread=(view,{chatOpen=false}={})=>tracker.update(view,'h',{chatOpen}).chatUnread;
 v.chat=[message];
 assert.equal(unread(v,{chatOpen:true}),0);
 v.chat=[message,next];
 assert.equal(unread(v),1);
 assert.equal(unread({...v,chat:[...v.chat]}),1);
 assert.equal(unread(v,{chatOpen:true}),0);
 assert.equal(unread({...v,chat:[],chatEpoch:1}),0);
 assert.equal(unread({...v,chat:[message,next],chatEpoch:1}),2);
 assert.equal(unread({...v,id:'other-room',chat:[next]}),1);
});

function localReadStore(){
 const data=new Map();
 return {data,reads:0,writes:0,
  getItem(k){this.reads++;return data.get(k)??null;},
  setItem(k,v){this.writes++;data.set(k,v);},removeItem(k){data.delete(k);}
 };
}

test('read two, close chat, leave and resume from My Rooms: only later incoming messages count',()=>{
 const storage=localReadStore(),tracker=createActivityTracker(storage),v=view();
 v.chat=[1,2].map(id=>({id:String(id),playerId:'g',content:'only in the room history'}));
 assert.equal(tracker.update(v,'h').chatUnread,2);
 assert.equal(tracker.update(v,'h',{chatOpen:true}).chatUnread,0);
 assert.equal(tracker.update(v,'h').chatUnread,0);
 tracker.update(null,'h');
 assert.equal(tracker.update(structuredClone(v),'h').chatUnread,0);
 const second={...structuredClone(v),id:'another-room'};
 assert.equal(tracker.update(second,'h').chatUnread,2);
 tracker.update(second,'h',{chatOpen:true});
 assert.equal(tracker.update(v,'h').chatUnread,0);
 v.chat.push({id:'3',playerId:'h'},{id:'4',playerId:'g'});
 const reload=createActivityTracker(storage);
 assert.equal(reload.update(v,'h').chatUnread,1);
 assert.equal(reload.update(v,'h',{chatOpen:true}).chatUnread,0);
 const {reads,writes}=storage;
 for(let i=0;i<50;i++)reload.update(structuredClone(v),'h',{chatOpen:true});
 assert.equal(storage.reads,reads);assert.equal(storage.writes,writes);
 assert.equal(storage.data.size,2);
 assert.ok(!JSON.stringify([...storage.data]).includes('only in the room history'));
 reload.forget(v.id);
 assert.equal(storage.data.size,1);
 assert.equal(createActivityTracker(storage).update(second,'h').chatUnread,0);
 assert.equal(createActivityTracker(storage).update(v,'h').chatUnread,3);
});

test('read position follows a restored guest and a restored host, never a cleared conversation or another player',()=>{
 const storage=localReadStore(),tracking=createActivityTracker(storage);
 const v=view();
 v.chat=[{playerId:'third',id:'repeat'}];
 tracking.update(v,'h',{chatOpen:true});
 assert.equal(tracking.update(v,'g').chatUnread,1);
 assert.equal(tracking.update(v,'h').chatUnread,0);
 v.chatEpoch++;v.chat=[];
 assert.equal(tracking.update(v,'h').chatUnread,0);
 assert.equal(storage.data.size,0);
 v.chat.push({playerId:'third',id:'repeat'});
 assert.equal(tracking.update(v,'h').chatUnread,1);
 tracking.update(v,'h',{chatOpen:true});
 const newer={...v,chatEpoch:2};
 assert.equal(createActivityTracker(storage).update(newer,'h').chatUnread,1);
});

test('a guest leaving before play can return with a new lobby seat ID without old chat lighting up',()=>{
 const room=Room.create({name:'房主'},'host','同一房间'),host=room.state.players[0].id;
 const guest=room.join({name:'来宾'},'guest'),tracker=createActivityTracker(localReadStore());
 room.chat(host,{id:'1',content:'一'});room.chat(host,{id:'2',content:'二'});
 const v=room.view(guest);
 assert.equal(tracker.update(v,guest).chatUnread,2);
 tracker.update(v,guest,{chatOpen:true});
 room.leave(guest);tracker.update(null,guest);
 room.chat(host,{id:'3',content:'三'});
 const back=room.join({name:'来宾'},'guest');
 assert.notEqual(back,guest);
 assert.equal(tracker.update(room.view(back),back).chatUnread,1);
 room.ready(back,true);room.start('0:fixture',[]);
 room.leave(back);tracker.update(null,back);
 assert.equal(room.join({name:'来宾'},'guest'),back);
 assert.equal(tracker.update(room.view(back),back).chatUnread,1);
});

test('a played room keeps the last read point after a restart and honors the takeover chat boundary',()=>{
 const storage=localReadStore(),room=Room.create({name:'房主'},'host','重进房间');
 const host=room.state.players[0].id,guest=room.join({name:'队友'},'guest');
 room.ready(guest,true);room.start('0:fixture',[]);
 room.chat(host,{id:'1',content:'一'});room.chat(host,{id:'2',content:'二'});
 const tracker=createActivityTracker(storage);
 assert.equal(tracker.update(room.view(guest),guest).chatUnread,2);
 tracker.update(room.view(guest),guest,{chatOpen:true});
 room.leave(guest);tracker.update(null,guest);
 const restored=Room.restore(structuredClone(room.state));
 assert.equal(restored.join({name:'队友'},'guest'),guest);
 const reopened=createActivityTracker(storage);
 assert.equal(reopened.update(restored.view(guest),guest).chatUnread,0);
 restored.disconnect(guest);restored.takeover(1,'new');
 restored.chat(host,{id:'3',content:'三'});
 const after=restored.view(guest);
 assert.equal(after.chat.length,1);
 assert.equal(reopened.update(after,guest).chatUnread,1);
 reopened.update(after,guest,{chatOpen:true});
 assert.equal(createActivityTracker(storage).update(after,guest).chatUnread,0);
});

test('temporary storage failures do not block opening chat or lose a read within the same page',()=>{
 const storage={getItem(){throw Error('denied');},setItem(){throw Error('quota');},removeItem(){throw Error('denied');}};
 const tracker=createActivityTracker(storage),v=view();
 v.chat=[{id:'1',playerId:'g'}];
 tracker.update(v,'h',{chatOpen:true});tracker.update(null,'h');
 assert.equal(tracker.update(v,'h').chatUnread,0);
 tracker.forget(v.id);
 assert.equal(tracker.update(v,'h').chatUnread,1);
});
test('new story badge clears on viewing, while next turn attention remains independent',()=>{const t=createActivityTracker(),v=view();v.results=[{round:1}];assert.equal(t.update(v,'h').storyUnread,true);assert.equal(t.update(v,'h',{actionOpen:true}).storyUnread,false);assert.equal(turnState(v,'h',true,true).attention,true);v.results.push({round:2});assert.equal(t.update(v,'h').storyUnread,true);});
