const { app, BrowserWindow, dialog, ipcMain, protocol, shell } = require('electron');
const fs = require('node:fs/promises');
const { existsSync, createReadStream } = require('node:fs');
const { spawn, execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { promisify } = require('node:util');
const { parsePassage, estimatePassage, renderPlan } = require('./passage.cjs');

const execute = promisify(execFile);
const audioExtensions = new Set(['.wav', '.flac', '.mp3', '.m4a', '.ogg', '.opus', '.aiff', '.aif']);
const sharedModels = process.env.SPEAKER_MODELS || 'H:/DATA/comfyui-models';
const videoOutput = 'H:/DATA/AUDIO/comfy/Editorial TTS';
const defaultRoot = process.env.SPEAKER_COMFY_ROOT || 'G:/_Dev/Comfy';
const defaultSource = process.env.SPEAKER_COMFY_SOURCE || path.join(
  process.env.LOCALAPPDATA || '', 'Comfy-Desktop/ComfyUI-Installs/ComfyUI/ComfyUI'
);
const voices = new Map();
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
  const temporaryFile = file + '.new';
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
  return { root, suite, model, comfySource, python, ffmpeg: ffmpegPath, problems };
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

function addVoice(file) {
  if (!audioExtensions.has(path.extname(file).toLowerCase()) || !existsSync(file)) return;
  const id = createHash('sha256').update(path.resolve(file).toLowerCase()).digest('hex').slice(0, 20);
  const name = path.basename(file, path.extname(file)).replaceAll('_', ' ');
  voices.set(id, { id, file, name, url: 'speaker-audio://voice/' + id });
}

async function readVoices() {
  voices.clear();
  addVoice(path.join(videoOutput, 'reference_voice.wav'));
  for (const file of settings.imports || []) addVoice(file);
  try {
    const entries = await fs.readdir(path.join(sharedModels, 'voices'), { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile()) addVoice(path.join(entry.parentPath, entry.name));
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(error.message);
  }
  return [...voices.values()].map(({ file, ...voice }) => voice);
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
  const pieces = parsePassage(payload.text);
  return { speed, wpm, target, pieces, fit: payload.fit === true && target !== null };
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
  ipcMain.handle('initial', async () => ({ voices: await readVoices(), engine: config() }));
  ipcMain.handle('pick-voices', async () => {
    const selection = await dialog.showOpenDialog(window, {
      title: 'Add reference voices', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio', extensions: [...audioExtensions].map(value => value.slice(1)) }]
    });
    if (selection.canceled) return null;
    settings.imports = [...new Set([...(settings.imports || []), ...selection.filePaths])];
    await saveSettings();
    const library = await readVoices();
    const first = path.resolve(selection.filePaths[0]).toLowerCase();
    return { voices: library, selected: [...voices.values()].find(voice => voice.file.toLowerCase() === first)?.id };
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
    parsePassage(payload.text);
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
    return estimatePassage(options.pieces, options);
  });
  ipcMain.handle('render', async (_event, payload) => {
    if (active) throw new Error('A take is already rendering.');
    const engine = config();
    if (engine.problems.length) throw new Error(engine.problems.join(' '));
    const voice = voices.get(payload.voice);
    if (!voice || !existsSync(voice.file)) throw new Error('Choose an available reference voice.');
    const options = parseOptions(payload);
    const plan = renderPlan(options.pieces);
    if (!plan.some(piece => piece.type === 'speech')) throw new Error('Enter something to narrate.');
    if (plan.length > 150) throw new Error('Split this script into shorter video blocks.');
    if (!['auto', 'cuda', 'cpu'].includes(payload.device)) throw new Error('Select a render device.');
    const seed = number(payload.seed, 'Seed', 0, 4294967295);
    if (!Number.isInteger(seed)) throw new Error('Seed must be a whole number.');

    const id = randomUUID();
    const owner = {};
    active = owner;
    let directory;
    try {
      directory = await fs.mkdtemp(path.join(temporary, 'take-'));
      const output = path.join(directory, 'narration.wav');
      const info = await runWorker({ ...engine, ...options, plan, voice: voice.file, output, seed, device: payload.device }, owner);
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
    const file = url.hostname === 'voice' ? voices.get(id)?.file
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
    title: 'Speaker', backgroundColor: '#0d1016', titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0d1016', symbolColor: '#c3ccd8', height: 40 },
    autoHideMenuBar: true, webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true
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


