import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import peerjs from 'peerjs';
import {Controller} from '../src/controller.mjs';
import {Room} from '../src/room.mjs';
import {fingerprint,nonce} from '../src/short-auth.mjs';
import {identity,inviteFor,parseInvite,secret} from '../src/transport.mjs';

const {util}=peerjs;

test('PeerJS accepts a new legacy host ID even when its random bytes previously made an illegal ID',async t=>{
 const invitationSecret=Buffer.alloc(24,0x7f);
 const idBytes=Buffer.from('_AAAAAAA'.repeat(4),'base64url');
 const challengeBytes=Buffer.alloc(24,0xef);
 const samples=[invitationSecret,idBytes,challengeBytes,challengeBytes];
 const rng=t.mock.method(crypto,'getRandomValues',target=>{
  const sample=samples.shift();
  assert.equal(target.byteLength,24);
  target.set(sample);
  return target;
 });
 assert.equal(util.validateId('mm-'+idBytes.toString('base64url')),false);
 const key=await identity();
 assert.equal(util.validateId(key.peerId),true);
 assert.equal(key.peerId,'mm-'+idBytes.toString('hex'));
 assert.equal(key.secret,invitationSecret.toString('base64url'));
 assert.deepEqual(parseInvite(await inviteFor(key)),{
  peerId:key.peerId,secret:key.secret,fingerprint:await fingerprint(key.publicKey),
 });
 assert.equal(secret(),challengeBytes.toString('base64url'));
 assert.equal(nonce(),challengeBytes.toString('base64url'));
 assert.equal(rng.mock.callCount(),4);
});

test('restoring a saved legacy invitation reopens its original PeerJS ID and credentials',async t=>{
 const key={...await identity(),peerId:'mm-Abcdefghij_Klmnopqr-stuvwxyz1234'};
 const invite=await inviteFor(key);
 const expected={peerId:key.peerId,secret:key.secret,fingerprint:await fingerprint(key.publicKey)};
 const room=Room.create({name:'Host'},'test-host','Original room');
 const saved={state:room.state,restoredGuests:[],key,invite,protocol:'legacy',roomCode:null,network:{host:'localhost'}};
 const store={
  readHost:async id=>{assert.equal(id,room.state.id);return structuredClone(saved);},
  writeHost:async (id,revision,snapshot)=>{
   assert.equal(id,room.state.id);
   assert.equal(revision,saved.state.revision);
   assert.deepEqual(snapshot.key,key);
   assert.equal(snapshot.invite,invite);
   return {current:id,rooms:[]};
  },
 };
 const peer=Object.assign(new EventEmitter(),{destroy(){}});
 const host=new Controller({getItem:()=>null},{mapStore:store,cancel(){}},()=>{}, {
  identity:()=>assert.fail('A saved room must reuse its credentials'),
  openPeer:async (id,network)=>{
   assert.equal(util.validateId(id),true);
   assert.equal(id,key.peerId);
   assert.deepEqual(network,saved.network);
   return peer;
  },
 });
 t.after(()=>host.close());
 await host.resumeRoom({id:room.state.id,role:'host'});
 assert.equal(host.peer,peer);
 assert.deepEqual(host.key,key);
 assert.deepEqual(parseInvite(host.invite),expected);
});
