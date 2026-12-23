import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const {outputFiles} = await build({
  entryPoints: ['src/views.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  loader: {'.jpg': 'dataurl'},
});
const {createViews} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));

test('the lobby entry uses one room library snapshot per paint and refreshes it on the next paint', () => {
  const views = createViews({name: '测试玩家'}, {});
  let entries = [];
  let reads = 0;
  const controller = {
    library: {list() { reads++; return entries; }},
    guestResume: {get: () => ({needsPassword: false})},
    getHostResume: () => ({title: '归档房间', round: 2}),
  };
  const empty = views.entry(controller, false, 'join', false);
  assert.match(empty, /0 个房间/);
  assert.match(empty, /继续作为来宾/);
  assert.match(empty, /归档房间/);
  assert.equal(reads, 1);

  entries = [{id: 'room-1'}, {id: 'room-2'}];
  const populated = views.entry(controller, false, 'join', false);
  assert.match(populated, /2 个房间/);
  assert.doesNotMatch(populated, /继续作为来宾|归档房间/);
  assert.equal(reads, 2);
});

test('an independent refresh cannot enable an offline room or lock a slow unresolved room', () => {
  const view=createViews({name:'测试玩家'}, {});
  const row={id:'A',role:'guest',title:'夜间列车'};
  const presence=new Map();
  const render=()=>view.roomSettings({library:{list:()=>[row]},presence},{kind:'library'},false,'');
  const resume=/data-act="resume-room:A"[^>]*disabled/;
  presence.set(row.id,{state:'offline',at:Date.now(),pending:true});
  const refreshing=render();
  assert.match(refreshing,/主机离线/);
  assert.match(refreshing,resume);
  assert.doesNotMatch(refreshing,/data-act="browse-room:A"[^>]*disabled/);
  for(const status of [{state:'unknown',pending:true,at:0},{state:'offline',at:Date.now()-30000,pending:true}]){
    presence.set(row.id,status);
    assert.match(render(),/检测中/);
    assert.doesNotMatch(render(),resume);
  }
  presence.set(row.id,{state:'online',at:Date.now(),pending:true});
  assert.match(render(),/主机在线/);
  assert.doesNotMatch(render(),resume);
});
