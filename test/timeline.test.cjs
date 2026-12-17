const test = require('node:test');
const assert = require('node:assert/strict');
const { timelineTurns, estimatedTurns, parseDialogue } = require('../src/passage.cjs');

test('keeps three labelled speakers on separate turns and initial timings in order', () => {
  const turns = timelineTurns('Speaker 1: One.\nSpeaker 3: Three.\nSpeaker 2: Two.', 'dialogue');
  assert.deepEqual(turns.map(turn => turn.speaker), [1, 3, 2]);
  assert.deepEqual(turns.map(turn => turn.gap), [0, 0.28, 0.28]);
  assert.deepEqual(estimatedTurns(turns, { speed: 1, wpm: 120 }).map(turn => Math.round(turn.base * 100)), [0, 78, 156]);
  assert.throws(() => parseDialogue('Speaker 4: Four.'), /Speaker 3/);
  assert.throws(() => timelineTurns('Speaker 1: Hello.\nEffects: boom.wav', 'dialogue'), /Effects lanes/);
});

test('uses stable narration clip identifiers across insertions and preserves cues spanning paragraphs', () => {
  const before = timelineTurns('First.\n\nSecond.', 'narration');
  const after = timelineTurns('New.\n\nFirst.\n\nSecond.', 'narration');
  assert.deepEqual(before.map(turn => turn.id), after.slice(1).map(turn => turn.id));
  assert.equal(timelineTurns('[tone=warm]First.\n\nSecond.[/tone]', 'narration').length, 1);
});
