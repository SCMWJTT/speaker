const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePassage, estimatePassage, renderPlan } = require('../src/passage.cjs');

test('handles nested cues and attaches punctuation to the selected phrase', () => {
  const pieces = parsePassage('[tone=warm]Good [emphasis]morning[/emphasis]![/tone] [pause=0.5] Welcome back.');
  assert.deepEqual(pieces, [
    { type: 'speech', text: 'Good', tone: 'warm', emphasis: false },
    { type: 'speech', text: 'morning!', tone: 'warm', emphasis: true },
    { type: 'pause', seconds: 0.5 },
    { type: 'speech', text: 'Welcome back.', tone: 'neutral', emphasis: false }
  ]);
  const plan = renderPlan(pieces);
  assert.ok(plan[1].expression > plan[0].expression);
  assert.ok(plan[1].pace < plan[0].pace);
});

test('estimates pitch-preserving speed independently of fixed pauses', () => {
  const pieces = parsePassage('One two three four. [pause=2]');
  const estimate = estimatePassage(pieces, { speed: 1.25, wpm: 120 });
  assert.equal(estimate.words, 4);
  assert.equal(estimate.pauses, 2);
  assert.equal(estimate.seconds, 3.6);
});

test('rejects unclosed or invalid cues', () => {
  assert.throws(() => parsePassage('[emphasis]Open'), /Close/);
  assert.throws(() => parsePassage('[tone=angry]Words[/tone]'), /Unknown/);
  assert.throws(() => parsePassage('[pause=0]'), /pause/);
  assert.throws(() => parsePassage('[/emphasis]'), /closing/);
});

test('keeps all words in long text while dividing it into renderable pieces', () => {
  const text = 'The fog cleared just before dawn. '.repeat(45).trim();
  const plan = renderPlan(parsePassage(text));
  assert.ok(plan.length > 1);
  assert.ok(plan.every(piece => piece.text.length <= 225));
  assert.equal(plan.map(piece => piece.text).join(' '), text);
});

