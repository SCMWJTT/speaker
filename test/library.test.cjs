const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { scan, renamedFile } = require('../src/library.cjs');

test('indexes supported audio in subfolders and marks preferred voices by relative name', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'speaker-library-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'Cast'));
  await fs.writeFile(path.join(root, 'Cast', 'Alice.WAV'), '');
  await fs.writeFile(path.join(root, 'notes.txt'), '');
  const [voice] = await scan('voices', root, ['cast/alice.wav']);
  assert.equal(voice.name, 'Alice.WAV');
  assert.equal(voice.preferred, true);
  assert.equal((await scan('effects', root, ['cast/alice.wav']))[0].preferred, false);
});

test('renaming retains the media format and rejects invalid Windows names', () => {
  const file = path.join('voices', 'Narrator.wav');
  assert.equal(renamedFile(file, 'Edited.wav'), path.join('voices', 'Edited.wav'));
  assert.throws(() => renamedFile(file, '../outside'), /valid Windows file name/);
  assert.throws(() => renamedFile(file, 'CON.wav'), /valid Windows file name/);
});
