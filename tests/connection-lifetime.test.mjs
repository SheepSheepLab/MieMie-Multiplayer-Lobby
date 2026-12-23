import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { peerIceOptions } from '../src/ice.mjs';
import { allocatePeer } from '../src/short-transport.mjs';
import { openPeer } from '../src/transport.mjs';
import { Controller } from '../src/controller.mjs';

test('9+ TURN servers, delayed credentials and WebKit UDP form retain TCP and authenticated URLs',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const urls=['turn:relay.test:3478?transport=udp','turn:relay.test:3478?transport=tcp','turns:relay.test:443?transport=tcp'];
 const server={username:'test',credential:'credential',urls};
 const config={iceServers:[server]};
 let release;
 const settings={config,turnCredentialUrl:'https://relay.test/credentials'};
 t.mock.method(globalThis,'fetch',(_url,{signal})=>new Promise(resolve=>{
  release=()=>{assert.equal(signal.aborted,false);resolve({ok:true,json:async()=>({iceServers:Array.from({length:12},(_,n)=>({...server,username:'u'+n}))})});};
 }));
 const wait=peerIceOptions(settings,new AbortController().signal);
 t.mock.timers.tick(181000);release();
 const result=(await wait).config.iceServers;
 assert.equal(result.length,13);
 assert.equal(config.iceServers[0].urls[0], 'turn:relay.test:3478?transport=udp');
 for (const item of result) assert.deepEqual(item.urls, ['turn:relay.test:3478',urls[1],urls[2]]);
});

test('late peer opening, real disconnect and cancel release handlers and never start a stale session',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let peer;
 class Peer extends EventEmitter {constructor(){super();peer=this;} destroy(){this.destroyed=true;}}
 const stop=new AbortController();
 const active=openPeer('test',{},stop.signal,Peer);
 t.mock.timers.tick(181000);peer.emit('open');
 assert.equal(await active,peer);assert.deepEqual(peer.eventNames(),[]);
 stop.abort();assert.ok(!peer.destroyed);
 const other=new AbortController();
 const pending=openPeer('next',{},other.signal,Peer);
 other.abort();await assert.rejects(pending,{name:'AbortError'});
 assert.equal(peer.destroyed,true);assert.deepEqual(peer.eventNames(),[]);
 const loss=openPeer('next',{},undefined,Peer);
 peer.emit('disconnected');await assert.rejects(loss,/断开/);assert.deepEqual(peer.eventNames(),[]);
});

test('new room allocation continues past 12 occupied codes with backoff, and stops immediately on cancellation',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let n=0;
 const create=async id=>{if(++n<=14)throw Object.assign(Error('occupied'),{type:'unavailable-id'});return {id};};
 const ready=allocatePeer({},create,()=>String(n+100000));
 for(let i=0;i<14;i++){await new Promise(setImmediate);assert.equal(n,i+1);t.mock.timers.tick(2500);}
 assert.equal((await ready).code,'100014');
 n=0;const stop=new AbortController();
 const pending=allocatePeer({},create,()=>String(n+100000),stop.signal);
 await new Promise(setImmediate);stop.abort();await assert.rejects(pending,{name:'AbortError'});
 t.mock.timers.tick(50000);assert.equal(n,1);
});

test('a guest can request an authenticated resume with unknown presence and only the intended room, no duplicate probe',async()=>{
 const saved={id:'room-one',profile:{name:'guest'},role:'guest',invite:'pinned-invite',seat:1,needsPassword:true};
 let args;
 const self={join(...input){args=input;}};
 await assert.rejects(Controller.prototype.resumeRoom.call(self,saved,''),/密码/);
 await Controller.prototype.resumeRoom.call(self,saved,'guest password');
 assert.deepEqual(args,[saved.invite,saved.profile,saved.seat,{roomId:saved.id,password:'guest password'}]);
 await assert.rejects(Controller.prototype.resumeRoom.call(self,{...saved,ended:true},'guest password'),/已.*结束/);
});