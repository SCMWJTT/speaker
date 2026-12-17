const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, protocol, shell } = require('electron');
const fs = require('node:fs/promises');
const { existsSync, createReadStream, constants } = require('node:fs');
const { spawn, execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { promisify } = require('node:util');
const { timelineTurns, estimatedTurns, estimatePassage, renderPlan } = require('./passage.cjs');

const execute = promisify(execFile);
const library = require('./library.cjs');
const sharedModels = process.env.SPEAKER_MODELS || 'H:/DATA/comfyui-models';
const videoOutput = 'H:/DATA/AUDIO/comfy/Editorial TTS';
const defaultRoot = process.env.SPEAKER_COMFY_ROOT || 'G:/_Dev/Comfy';
const defaultSource = process.env.SPEAKER_COMFY_SOURCE || path.join(
  process.env.LOCALAPPDATA || '', 'Comfy-Desktop/ComfyUI-Installs/ComfyUI/ComfyUI'
);
const voices = new Map();
let assets = new Map();
const referenceSlots = new Set(['narrator', 'speaker1', 'speaker2', 'speaker3']);
const caches = new Map();
let window;
let settings;
let temporary;
let active;
let latest;
let ffmpegPath;

protocol.registerSchemesAsPrivileged([{
  scheme: 'speaker-audio', privileges: { standard: true, secure: true, stream: true }
}]);

function settingsFile() {
  return path.join(app.getPath('userData'), 'speaker-settings.json');
}

async function readSettings() {
  try {
    return JSON.parse(await fs.readFile(settingsFile(), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Could not restore Speaker settings:', error.message);
    return {};
  }
}

async function saveSettings() {
  const file = settingsFile();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporaryFile = file + '.' + randomUUID() + '.new';
  await fs.writeFile(temporaryFile, JSON.stringify(settings, null, 2));
  await fs.rename(temporaryFile, file);
}

function config() {
  const root = settings.root || defaultRoot;
  const suite = path.join(root, 'custom_nodes', 'tts_audio_suite');
  const model = settings.model || process.env.SPEAKER_CHATTERBOX_MODEL || [
    path.join(sharedModels, 'TTS/chatterbox/English'),
    path.join(root, 'models/TTS/chatterbox/English')
  ].find(candidate => existsSync(path.join(candidate, 'tokenizer.json')));
  const comfySource = [root, settings.comfySource, defaultSource].find(
    candidate => candidate && existsSync(path.join(candidate, 'folder_paths.py'))
  );
  const python = path.join(root, '.venv/Scripts/python.exe');
  const problems = [];
  if (!existsSync(python)) problems.push('Choose the Comfy folder that contains .venv.');
  if (!existsSync(path.join(suite, 'engines/chatterbox/tts.py'))) problems.push('TTS Audio Suite is missing from the Comfy custom_nodes folder.');
  if (!comfySource) problems.push('Choose the Comfy source folder that contains folder_paths.py.');
  if (!model || !existsSync(path.join(model, 'tokenizer.json'))) problems.push('Choose your installed Chatterbox English model folder.');
  if (!ffmpegPath) problems.push('Install FFmpeg on PATH or choose ffmpeg.exe in Engine settings.');
  return { root, suite, model, comfySource, python, ffmpeg: ffmpegPath, problems, folders: { voices: libraryFolder('voices'), effects: libraryFolder('effects') } };
}

async function findFfmpeg() {
  for (const exe of [settings.ffmpeg, process.env.SPEAKER_FFMPEG, 'ffmpeg'].filter(Boolean)) {
    try {
      await execute(exe, ['-version'], { windowsHide: true, timeout: 5000 });
      return exe;
    } catch {
      // Try the next configured executable.
    }
  }
  return null;
}

function libraryFolder(kind) {
  if (!library.kinds.has(kind)) throw new Error('Choose a voice or effects folder.');
  const local = 'H:/DATA/AUDIO/comfy';
  const base = existsSync(local) ? local : path.join(app.getPath('documents'), 'Speaker');
  return settings.folders?.[kind] || path.join(base, kind === 'voices' ? 'Reference Voices' : 'Effects');
}

async function libraryState() {
  const folderErrors = {};
  const results = await Promise.all([...library.kinds].map(async kind => {
    try {
      return await library.scan(kind, libraryFolder(kind), kind === 'voices' ? settings.preferred || [] : []);
    } catch (error) {
      folderErrors[kind] = error.code === 'EACCES' ? 'This folder cannot be read. Choose another folder in Settings.' : 'Unable to read this folder.';
      return [];
    }
  }));
  assets = new Map(results.flat().map(item => [item.id, item]));
  return { references: references(), voices: results[0], effects: results[1], folderErrors };
}

function asset(id, kind) {
  const item = assets.get(id);
  if (!item || (kind && item.kind !== kind)) throw new Error('This file is no longer in the library. Refresh and try again.');
  return item;
}

function references() {
  const files = settings.references || {};
  const fallback = [path.join(videoOutput, 'reference_voice.wav'), ...(settings.imports || [])].find(existsSync);
  const assigned = {};
  voices.clear();
  for (const slot of referenceSlots) {
    const file = files[slot] === undefined && slot === 'narrator' ? fallback : files[slot];
    if (!file || !library.audioExtensions.has(path.extname(file).toLowerCase()) || !existsSync(file)) continue;
    const id = createHash('sha256').update(path.resolve(file).toLowerCase()).digest('hex').slice(0, 20);
    const voice = { id, file, name: path.basename(file), url: 'speaker-audio://voice/' + id };
    voices.set(id, voice);
    assigned[slot] = voice;
  }
  return assigned;
}

async function setReference(slot, file) {
  if (!referenceSlots.has(slot)) throw new Error('Choose a speaker slot.');
  settings.references = { ...settings.references, [slot]: file };
  await saveSettings();
  return libraryState();
}

function captureWav(bytes, kind) {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 44 || bytes.byteLength > 24_000_044) {
    throw new Error('Record a clip under two minutes.');
  }
  const wav = Buffer.from(bytes);
  const channels = wav.readUInt16LE(22);
  const rate = wav.readUInt32LE(24);
  const frames = (wav.length - 44) / (channels * 2);
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
      wav.toString('ascii', 36, 40) !== 'data' || wav.readUInt32LE(4) !== wav.length - 8 ||
      wav.readUInt32LE(16) !== 16 || wav.readUInt16LE(20) !== 1 || ![1, 2].includes(channels) ||
      wav.readUInt16LE(34) !== 16 || wav.readUInt32LE(28) !== rate * channels * 2 ||
      wav.readUInt16LE(32) !== channels * 2 || wav.readUInt32LE(40) !== wav.length - 44 ||
      !Number.isInteger(frames) || rate < 8000 || rate > 48000) {
    throw new Error('The captured WAV is invalid.');
  }
  if (frames < rate * (kind === 'voices' ? 1 : 0.05) || frames > rate * 122) {
    throw new Error(kind === 'voices' ? 'Trim to at least one second of audio.' : 'Trim to at least 0.05 seconds of audio.');
  }
  return wav;
}

async function processCapture(payload) {
  if (!library.kinds.has(payload.kind)) throw new Error('Choose Voice reference or Sound effect.');
  const wav = captureWav(payload.bytes, payload.kind);
  const gain = number(payload.gain ?? 0, 'Level', -24, 24);
  if (!gain && !payload.denoise) return wav;
  if (!ffmpegPath) throw new Error('Choose FFmpeg in Settings to clean up a capture.');
  const dir = await fs.mkdtemp(path.join(temporary, 'cleanup-'));
  try {
    const input = path.join(dir, 'capture.wav');
    const output = path.join(dir, 'processed.wav');
    const filters = [];
    if (payload.denoise === true) filters.push('afftdn=nr=10:tn=1');
    if (gain) filters.push('volume=' + gain + 'dB');
    filters.push('alimiter=limit=0.891:level=false:latency=true');
    await fs.writeFile(input, wav);
    await execute(ffmpegPath, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', input,
      '-af', filters.join(','), '-c:a', 'pcm_s16le', output], { windowsHide: true, timeout: 45000 });
    return await fs.readFile(output);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function number(value, label, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(label + ' must be between ' + min + ' and ' + max + '.');
  }
  return value;
}

function parseOptions(payload) {
  const speed = number(payload.speed, 'Speed', 0.7, 1.5);
  const wpm = number(payload.wpm, 'Baseline words per minute', 70, 300);
  const target = payload.target === null ? null : number(payload.target, 'Video slot', 0.5, 1800);
  const mode = payload.mode === 'dialogue' ? 'dialogue' : 'narration';
  const turns = timelineTurns(payload.text, mode);
  const pieces = turns.flatMap(turn => turn.gap ? [{ type: 'pause', seconds: turn.gap }, ...turn.pieces] : turn.pieces);
  return { speed, wpm, target, pieces, turns, mode, fit: payload.fit === true && target !== null };
}

async function effectLength(file) {
  const exe = ffmpegPath && path.isAbsolute(ffmpegPath)
    ? path.join(path.dirname(ffmpegPath), 'ffprobe.exe') : 'ffprobe';
  try {
    const { stdout } = await execute(exe, ['-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', file], { windowsHide: true, timeout: 7000 });
    const duration = Number(stdout.trim());
    if (duration > 0 && Number.isFinite(duration)) return Math.min(duration, 300);
  } catch (error) {
    throw new Error('Could not read this effect’s duration. Check FFprobe and preview the source file.');
  }
  throw new Error('This effect has no readable duration.');
}

async function arrangementFor(payload, turns) {
  const moved = payload?.speech || {};
  const clips = payload?.effects || [];
  if (!Array.isArray(clips) || clips.length > 100) throw new Error('Use at most 100 effects in one take.');
  const speech = {};
  for (const turn of turns) {
    if (Object.hasOwn(moved, turn.id)) speech[turn.id] = number(moved[turn.id], 'Speech offset', -1800, 1800);
  }
  if (!clips.length) return { speech, effects: [] };
  const sounds = new Map((await library.scan('effects', libraryFolder('effects')))
    .map(item => [library.key(item.relative), item]));
  const ids = new Set();
  const effects = clips.map(clip => {
    if (typeof clip?.id !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(clip.id) ||
        ids.has(clip.id) || typeof clip.file !== 'string' || ![1, 2].includes(clip.track)) {
      throw new Error('An effects clip is invalid.');
    }
    ids.add(clip.id);
    const source = sounds.get(library.key(clip.file));
    if (!source) throw new Error('Missing effect: ' + clip.file + '. Check the Effects folder or remove the clip.');
    if (!['near', 'distant', 'dry'].includes(clip.ambience)) throw new Error('Choose a valid ambience.');
    return { id: clip.id, track: clip.track, file: source.file, label: source.name,
      start: number(clip.start, 'Effect start', 0, 1800),
      duration: number(clip.duration, 'Effect duration', 0.05, 300),
      trim: number(clip.trim, 'Effect trim', 0, 1800),
      gain: number(clip.gain, 'Effect level', -30, 18),
      loop: clip.loop === true, ambience: clip.ambience };
  });
  return { speech, effects };
}

async function speechCache(mode, fingerprint) {
  const previous = caches.get(mode);
  if (previous?.fingerprint === fingerprint) return previous.directory;
  const directory = await fs.mkdtemp(path.join(temporary, 'speech-'));
  caches.set(mode, { fingerprint, directory });
  if (previous) void fs.rm(previous.directory, { recursive: true, force: true }).catch(() => {});
  return directory;
}

function publishProgress(payload) {
  if (!window.isDestroyed()) window.webContents.send('render-progress', payload);
}

async function runWorker(job, owner) {
  const cache = path.join(app.getPath('userData'), 'numba');
  await fs.mkdir(cache, { recursive: true });
  if (owner.cancelled) throw new Error('Render cancelled.');
  return new Promise((resolve, reject) => {
    const child = spawn(job.python, ['-u', path.join(__dirname, 'render.py')], {
      cwd: __dirname, windowsHide: true,
      env: {
        ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1',
        PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', NUMBA_CACHE_DIR: cache,
        OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || '4'
      }
    });
    owner.child = child;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let buffer = '';
    let diagnostics = '';
    let result;
    let failure;
    child.stdout.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('@speaker ')) continue;
        try {
          const message = JSON.parse(line.slice(9));
          if (message.phase) publishProgress(message);
          if (message.result) result = message.result;
          if (message.error) failure = message.error;
        } catch (error) {
          failure = error.message;
        }
      }
    });
    child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-4000); });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', code => {
      if (owner.cancelled) reject(new Error('Render cancelled.'));
      else if (code === 0 && result) resolve(result);
      else reject(new Error(failure || diagnostics.trim() || 'Chatterbox stopped before producing a WAV.'));
    });
    child.stdin.end(JSON.stringify(job));
  });
}

function registerHandlers() {
  ipcMain.handle('initial', async () => ({ library: await libraryState(), engine: config() }));
  ipcMain.handle('read-library', libraryState);
  ipcMain.handle('select-reference', (_event, slot, id) => {
    const item = id ? asset(id, 'voices') : null;
    if (item && !(settings.preferred || []).some(relative => library.key(relative) === library.key(item.relative))) {
      throw new Error('Mark this file as preferred in Voice References first.');
    }
    return setReference(slot, item?.file ?? null);
  });
  ipcMain.handle('prefer-reference', async (_event, id, preferred) => {
    const item = asset(id, 'voices');
    const list = (settings.preferred || []).filter(relative => library.key(relative) !== library.key(item.relative));
    settings.preferred = preferred === true ? [...list, item.relative] : list;
    await saveSettings();
    return libraryState();
  });
  ipcMain.handle('open-audio-folder', async (_event, kind) => {
    const folder = libraryFolder(kind);
    await fs.mkdir(folder, { recursive: true });
    const error = await shell.openPath(folder);
    if (error) throw new Error(error);
  });
  ipcMain.handle('pick-audio-folder', async (_event, kind) => {
    const old = libraryFolder(kind);
    const pick = await dialog.showOpenDialog(window, {
      title: kind === 'voices' ? 'Choose reference voices folder' : 'Choose sound effects folder',
      defaultPath: old, properties: ['openDirectory']
    });
    if (pick.canceled) return null;
    const folder = pick.filePaths[0];
    settings.folders = { ...settings.folders, [kind]: folder };
    if (kind === 'voices') {
      const refs = { ...settings.references };
      for (const [slot, file] of Object.entries(refs)) {
        if (!file) continue;
        const relative = path.relative(old, file);
        if (!path.isAbsolute(relative) && relative && !relative.split(path.sep).includes('..')) {
          refs[slot] = path.join(folder, relative);
        }
      }
      settings.references = refs;
    }
    await saveSettings();
    return { library: await libraryState(), engine: config() };
  });
  ipcMain.handle('rename-audio', async (_event, id, name) => {
    const item = asset(id);
    const dest = library.renamedFile(item.file, name);
    if (dest === item.file) return libraryState();
    try {
      if (dest.toLowerCase() === item.file.toLowerCase()) {
        await fs.rename(item.file, dest);
      } else {
        await fs.copyFile(item.file, dest, constants.COPYFILE_EXCL);
        try {
          await fs.unlink(item.file);
        } catch (error) {
          await fs.unlink(dest).catch(() => {});
          throw error;
        }
      }
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('A file with that name already exists.');
      throw error;
    }
    if (item.kind === 'voices') {
      settings.preferred = (settings.preferred || []).map(relative =>
        library.key(relative) === library.key(item.relative) ? path.relative(libraryFolder('voices'), dest) : relative
      );
      settings.references = Object.fromEntries(Object.entries(settings.references || {}).map(([slot, file]) =>
        [slot, file && path.resolve(file).toLowerCase() === path.resolve(item.file).toLowerCase() ? dest : file]
      ));
      await saveSettings();
    }
    return { ...await libraryState(), renamed: { kind: item.kind, from: item.relative,
      to: path.relative(libraryFolder(item.kind), dest) } };
  });
  ipcMain.handle('preview-capture', async (_event, payload) => new Uint8Array(await processCapture(payload)));
  ipcMain.handle('save-capture', async (_event, payload) => {
    const folder = libraryFolder(payload.kind);
    if (payload.slot && (payload.kind !== 'voices' || !referenceSlots.has(payload.slot))) throw new Error('Choose a speaker slot.');
    const stem = library.checkedName(payload.name).replace(/\.wav$/i, '');
    const file = path.join(folder, library.checkedName(stem) + '.wav');
    const wav = await processCapture(payload);
    await fs.mkdir(folder, { recursive: true });
    try {
      await fs.writeFile(file, wav, { flag: 'wx' });
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('A file with that name already exists. Choose a different name.');
      throw error;
    }
    if (payload.kind === 'voices' && (payload.preferred === true || payload.slot)) {
      settings.preferred = [...new Set([...(settings.preferred || []), path.basename(file)])];
      if (payload.slot) settings.references = { ...settings.references, [payload.slot]: file };
      await saveSettings();
    }
    return { file, library: await libraryState() };
  });
  ipcMain.handle('pick-engine-path', async (_event, key) => {
    const choices = {
      root: 'Select your Comfy user folder',
      model: 'Select the Chatterbox English model folder',
      comfySource: 'Select the ComfyUI source folder',
      ffmpeg: 'Select ffmpeg.exe'
    };
    if (!Object.hasOwn(choices, key)) throw new Error('Unknown engine setting.');
    if (active) throw new Error('Wait until the current take finishes.');
    const pick = await dialog.showOpenDialog(window, {
      title: choices[key], properties: [key === 'ffmpeg' ? 'openFile' : 'openDirectory'],
      ...(key === 'ffmpeg' ? { filters: [{ name: 'FFmpeg', extensions: ['exe'] }] } : {})
    });
    if (!pick.canceled) {
      settings[key] = pick.filePaths[0];
      await saveSettings();
      if (key === 'ffmpeg') ffmpegPath = await findFfmpeg();
    }
    return config();
  });
  ipcMain.handle('open-project', async () => {
    const pick = await dialog.showOpenDialog(window, {
      title: 'Open timeline project', properties: ['openFile'], filters: [{ name: 'Speaker project', extensions: ['json'] }]
    });
    if (pick.canceled) return null;
    const file = pick.filePaths[0];
    if ((await fs.stat(file)).size > 400_000) throw new Error('This project file is too large.');
    const project = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    if (project?.type !== 'speaker-project' || project.version !== 1) throw new Error('Choose a Speaker timeline project.');
    parseOptions(project.settings);
    return project.settings;
  });
  ipcMain.handle('save-project', async (_event, payload) => {
    parseOptions(payload);
    const pick = await dialog.showSaveDialog(window, {
      title: 'Save timeline project', defaultPath: safeName(payload.title) + '.speaker.json',
      filters: [{ name: 'Speaker project', extensions: ['json'] }]
    });
    if (pick.canceled) return null;
    await fs.writeFile(pick.filePath, JSON.stringify({ type: 'speaker-project', version: 1, settings: payload }, null, 2), 'utf8');
    return pick.filePath;
  });
  ipcMain.handle('open-passage', async () => {
    const pick = await dialog.showOpenDialog(window, {
      title: 'Open passage', properties: ['openFile'], filters: [{ name: 'Text passage', extensions: ['txt'] }]
    });
    if (pick.canceled) return null;
    const file = pick.filePaths[0];
    if ((await fs.stat(file)).size > 256_000) throw new Error('Choose a smaller text passage.');
    const text = (await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '');
    if (text.length > 24_000) throw new Error('Keep each passage under 24,000 characters.');
    return { title: path.basename(file, '.txt'), text };
  });
  ipcMain.handle('save-passage', async (_event, payload) => {
    parseOptions(payload);
    const pick = await dialog.showSaveDialog(window, {
      title: 'Save marked passage', defaultPath: safeName(payload.title) + '.txt',
      filters: [{ name: 'Text passage', extensions: ['txt'] }]
    });
    if (pick.canceled) return null;
    await fs.writeFile(pick.filePath, payload.text, 'utf8');
    return pick.filePath;
  });
  ipcMain.handle('estimate', (_event, payload) => {
    const options = parseOptions(payload);
    const speakers = [...new Set(options.pieces.filter(piece => piece.speaker).map(piece => piece.speaker))];
    return { ...estimatePassage(options.pieces, options), speakers, turns: estimatedTurns(options.turns, options) };
  });
  ipcMain.handle('effect-info', async (_event, id) => {
    const item = asset(id, 'effects');
    return { relative: item.relative, name: item.name, duration: await effectLength(item.file) };
  });
  ipcMain.handle('render', async (_event, payload) => {
    if (active) throw new Error('A take is already rendering.');
    const engine = config();
    if (engine.problems.length) throw new Error(engine.problems.join(' '));
    const options = parseOptions(payload);
    const turns = options.turns.map(({ pieces, ...turn }) => ({ ...turn, plan: renderPlan(pieces) }));
    const plan = turns.flatMap(turn => turn.plan);
    const spoken = plan.filter(piece => piece.type === 'speech');
    if (!spoken.length && !payload.arrangement?.effects?.length) throw new Error('Enter something to narrate or add an effect.');
    const choices = references();
    const voiceFiles = {};
    for (const speaker of new Set(spoken.map(piece => piece.speaker || 0))) {
      const slot = speaker ? 'speaker' + speaker : 'narrator';
      if (!choices[slot]) throw new Error(speaker ? 'Load a reference WAV for Speaker ' + speaker + '.' : 'Load a narrator reference.');
      voiceFiles[speaker] = choices[slot].file;
    }
    if (plan.length > 150) throw new Error('Split this script into shorter video blocks.');
    if (!['auto', 'cuda', 'cpu'].includes(payload.device)) throw new Error('Select a render device.');
    const seed = number(payload.seed, 'Seed', 0, 4294967295);
    if (!Number.isInteger(seed)) throw new Error('Seed must be a whole number.');

    const id = randomUUID();
    const owner = {};
    active = owner;
    let directory;
    try {
      const arrangement = await arrangementFor(payload.arrangement, turns);
      const refs = await Promise.all(Object.entries(voiceFiles).map(async ([speaker, file]) => {
        const info = await fs.stat(file);
        return [speaker, file, info.size, info.mtimeMs];
      }));
      const fingerprint = createHash('sha256').update(JSON.stringify([turns, refs, seed, payload.device, engine.model])).digest('hex');
      const cache = await speechCache(options.mode, fingerprint);
      directory = await fs.mkdtemp(path.join(temporary, 'take-'));
      const output = path.join(directory, 'narration.wav');
      const { speed, fit, target } = options;
      const info = await runWorker({ ...engine, speed, fit, target, turns, arrangement, cache,
        voices: voiceFiles, output, seed, device: payload.device }, owner);
      const old = latest;
      latest = { id, output, title: safeName(payload.title), directory };
      if (old) void fs.rm(old.directory, { recursive: true, force: true }).catch(() => {});
      return { ...info, id, url: 'speaker-audio://take/' + id };
    } catch (error) {
      if (directory) await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
      throw error;
    } finally {
      active = null;
    }
  });
  ipcMain.handle('cancel-render', () => {
    if (active) {
      active.cancelled = true;
      active.child?.kill();
    }
  });
  ipcMain.handle('export-wav', async (_event, id) => {
    const take = latest;
    if (!take || id !== take.id || active) throw new Error('Render a take before exporting.');
    const folder = settings.output || (existsSync(videoOutput) ? videoOutput : app.getPath('documents'));
    const pick = await dialog.showSaveDialog(window, {
      title: 'Export narration', defaultPath: path.join(folder, take.title + '.wav'),
      filters: [{ name: 'WAV audio', extensions: ['wav'] }]
    });
    if (pick.canceled) return null;
    const partial = path.join(path.dirname(pick.filePath), '.' + randomUUID() + '.wav');
    try {
      await fs.copyFile(take.output, partial);
      await fs.rename(partial, pick.filePath);
    } finally {
      await fs.rm(partial, { force: true }).catch(() => {});
    }
    settings.output = path.dirname(pick.filePath);
    settings.lastExport = pick.filePath;
    await saveSettings();
    return pick.filePath;
  });
  ipcMain.handle('show-export', () => {
    if (settings.lastExport && existsSync(settings.lastExport)) shell.showItemInFolder(settings.lastExport);
  });
}

function safeName(value) {
  const cleaned = typeof value === 'string' ? value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 90).replace(/[. ]+$/, '') : '';
  return !cleaned || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cleaned) ? 'Narration' : cleaned;
}

app.whenReady().then(async () => {
  settings = await readSettings();
  ffmpegPath = await findFfmpeg();
  temporary = await fs.mkdtemp(path.join(tmpdir(), 'speaker-'));
  protocol.handle('speaker-audio', async request => {
    const url = new URL(request.url);
    const id = url.pathname.slice(1);
    const file = url.hostname === 'asset' ? assets.get(id)?.file
      : url.hostname === 'voice' ? voices.get(id)?.file
      : url.hostname === 'take' && id === latest?.id ? latest.output : null;
    if (!file) return new Response('Audio not found', { status: 404 });

    const info = await fs.stat(file).catch(() => null);
    if (!info?.isFile() || !info.size) return new Response('Audio not found', { status: 404 });

    const mimeTypes = {
      '.wav': 'audio/wav', '.flac': 'audio/flac', '.mp3': 'audio/mpeg',
      '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg',
      '.aif': 'audio/aiff', '.aiff': 'audio/aiff'
    };
    const headers = {
      'Content-Type': mimeTypes[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store'
    };
    const range = request.headers.get('range');
    let start = 0;
    let end = info.size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match?.[1]) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(Number(match[2]), end);
      } else if (match?.[2]) {
        start = Math.max(info.size - Number(match[2]), 0);
      } else {
        start = info.size;
      }
      if (start >= info.size || end < start) {
        return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + info.size } });
      }
      headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + info.size;
    }
    headers['Content-Length'] = String(end - start + 1);
    const stream = request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file, { start, end }));
    return new Response(stream, { status: range ? 206 : 200, headers });
  });
  registerHandlers();
  window = new BrowserWindow({
    width: 1270, height: 830, minWidth: 920, minHeight: 670,
    title: 'Speaker', backgroundColor: '#1b1e26', titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#222630', symbolColor: '#c5cbd6', height: 35 },
    autoHideMenuBar: true, webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true
    }
  });
  window.webContents.session.setDisplayMediaRequestHandler(async (request, grant) => {
    if (process.platform !== 'win32' || !request.userGesture || !request.audioRequested ||
        request.frame !== window.webContents.mainFrame) return grant(null);
    try {
      const [screen] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      grant(screen ? { video: screen, audio: 'loopback' } : null);
    } catch {
      grant(null);
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  await window.loadFile(path.join(__dirname, 'index.html'));
}).catch(error => {
  dialog.showErrorBox('Speaker could not start', error.message);
  app.quit();
});

app.on('window-all-closed', () => {
  const child = active?.child;
  if (active) active.cancelled = true;
  if (child && child.exitCode === null && child.signalCode === null) {
    child.once('close', close);
    child.kill();
  } else {
    close();
  }
  function close() {
    if (temporary) void fs.rm(temporary, { recursive: true, force: true }).catch(() => {}).finally(() => app.quit());
    else app.quit();
  }
});
