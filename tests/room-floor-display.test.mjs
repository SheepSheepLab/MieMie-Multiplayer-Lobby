import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {build} from 'esbuild';

const {outputFiles} = await build({
  entryPoints:[fileURLToPath(new URL('../src/room-floor-display.ts', import.meta.url))],
  bundle:true, write:false, target:['safari16','chrome110'], format:'esm',
});
const {createRoomFloorDisplay} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

test('room floor display can initialize without randomUUID and allocates a matching nonce per sandbox', () => {
  const frames = [];
  let randomCalls = 0;
  const doc = {
    defaultView: {crypto: {getRandomValues(bytes) {
      assert.equal(bytes.length, 16);
      bytes.fill(++randomCalls);
      return bytes;
    }}},
    createElement(tag) {
      assert.equal(tag, 'iframe');
      const attributes = new Map();
      const messages = [];
      return {
        style: {}, attributes, messages,
        setAttribute(name, value) {attributes.set(name, value);},
        contentWindow: {postMessage(nonce, origin, ports) {
          messages.push({nonce, origin});
          ports.forEach(port => port.close());
        }},
        remove() {},
      };
    },
    body: {append(frame) {frames.push(frame);}},
    querySelector: () => null,
  };
  const display = createRoomFloorDisplay(doc, () => null);
  const binding = {roomId: 'synthetic-room', chatRef: {avatar: 'synthetic.png', chatId: 'synthetic-chat'}};
  try {
    display.sync(null);
    assert.equal(randomCalls, 0);

    display.sync(binding);
    const [first] = frames;
    const firstNonce = '01'.repeat(16);
    assert.equal(first.attributes.get('sandbox'), 'allow-scripts');
    assert.ok(first.srcdoc.includes(`script-src 'nonce-${firstNonce}'`));
    assert.ok(first.srcdoc.includes(`<script nonce="${firstNonce}">`));
    first.onload();
    assert.deepEqual(first.messages, [{nonce: firstNonce, origin: '*'}]);
    display.sync(binding);
    assert.equal(randomCalls, 1);

    display.close();
    display.sync(binding);
    const secondNonce = '02'.repeat(16);
    assert.equal(randomCalls, 2);
    assert.ok(frames[1].srcdoc.includes(`script-src 'nonce-${secondNonce}'`));
    frames[1].onload();
    assert.deepEqual(frames[1].messages, [{nonce: secondNonce, origin: '*'}]);
  } finally {
    display.close();
  }
});
