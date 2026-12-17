const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/capture-worklet.js'), 'utf8');

function processor(seconds) {
  const events = [];
  let Processor;
  vm.runInNewContext(source, {
    AudioWorkletProcessor: class {
      constructor() {
        this.port = { postMessage: message => events.push(message) };
      }
    },
    sampleRate: 48000,
    registerProcessor: (_name, implementation) => { Processor = implementation; }
  });
  return { capture: new Processor({ processorOptions: { seconds } }), events };
}

test('PCM capture flushes a partial block and keeps stereo channels separate', () => {
  const { capture, events } = processor(120);
  const left = new Float32Array(128).fill(0.25);
  const right = new Float32Array(128).fill(-0.5);
  for (let block = 0; block < 33; block++) capture.process([[left, right]]);
  capture.port.onmessage({ data: 'stop' });
  assert.equal(capture.process([[left, right]]), false);
  const chunks = events.filter(event => event.type === 'samples');
  assert.deepEqual(chunks.map(chunk => chunk.samples[0].length), [4096, 128]);
  assert.equal(chunks[1].samples[0][127], 0.25);
  assert.equal(chunks[1].samples[1][127], -0.5);
  assert.equal(events.at(-1).frames, 4224);
});

test('PCM capture stops at its sample limit, including a partial last quantum', () => {
  const { capture, events } = processor(0.003);
  const mono = new Float32Array(128).fill(0.4);
  assert.equal(capture.process([[mono]]), true);
  assert.equal(capture.process([[mono]]), false);
  assert.equal(events[1].samples.length, 1);
  assert.equal(events[1].samples[0].length, 144);
  assert.equal(events[2].frames, 144);
});
