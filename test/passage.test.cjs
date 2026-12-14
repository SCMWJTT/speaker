const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePassage, parseDialogue, estimatePassage, renderPlan } = require('../src/passage.cjs');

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

test('parses labelled turns, marks both voices, and inserts a natural speaker-change gap', () => {
  const pieces = parseDialogue('Speaker 1: [tone=warm]Hello.[/tone]\n[Speaker 2] Hi there.\nSpeaker 1: [pause=0.5] Come in.');
  const plan = renderPlan(pieces);
  assert.deepEqual(plan.map(piece => piece.speaker || piece.seconds), [1, 0.28, 2, 0.5, 1]);
  assert.deepEqual(plan.filter(piece => piece.type === 'speech').map(piece => piece.text), ['Hello.', 'Hi there.', 'Come in.']);
  const timing = estimatePassage(pieces, { speed: 1, wpm: 150 });
  assert.equal(timing.words, 5);
  assert.equal(timing.pauses, 0.78);
});

test('requires speaker labels and includes continuation lines without speaking the labels', () => {
  assert.throws(() => parseDialogue('Hello.\nSpeaker 1: How are you?'), /first line/);
  const plan = renderPlan(parseDialogue('Speaker 2: Hello.\nHow are you?'));
  assert.equal(plan[0].speaker, 2);
  assert.equal(plan[0].text, 'Hello.\nHow are you?');
});
