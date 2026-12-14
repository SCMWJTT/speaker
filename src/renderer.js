const $ = id => document.getElementById(id);
const api = window.speaker;
const draftKey = 'speaker.passage.v1';
const fields = ['title', 'text', 'target', 'speed', 'wpm', 'device', 'seed'];
const referencePlayer = $('reference-player');
const takePlayer = $('take-player');
let library = [];
let voiceId;
let engine;
let rendered;
let busy = false;
let canRender = false;
let estimateVersion = 0;
let estimateTimer;

function restoreDraft() {
  const example = {
    title: 'An opening line',
    text: '[tone=warm]Every place has a story.[/tone] [pause=0.5] But this one starts with [emphasis]a sound[/emphasis] no one could explain.'
  };
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem(draftKey) || '{}') || {}; } catch {}
  for (const key of fields) {
    if (typeof (stored[key] ?? example[key]) === 'string') $(key).value = stored[key] ?? example[key];
  }
  voiceId = stored.voiceId;
  $('fit').checked = stored.fit === true;
}

function persistDraft() {
  const values = Object.fromEntries(fields.map(key => [key, $(key).value]));
  try {
    localStorage.setItem(draftKey, JSON.stringify({ ...values, voiceId, fit: $('fit').checked }));
  } catch {}
}

function payload() {
  return {
    title: $('title').value,
    text: $('text').value,
    speed: $('speed').valueAsNumber,
    wpm: $('wpm').valueAsNumber,
    target: $('target').value === '' ? null : $('target').valueAsNumber,
    fit: $('fit').checked,
    device: $('device').value,
    seed: $('seed').valueAsNumber,
    voice: voiceId
  };
}

function status(message, error = false) {
  $('status').textContent = message;
  $('status').title = message;
  $('status').classList.toggle('error', error);
}

function errorText(error) {
  return error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

function updateButtons() {
  $('render').disabled = busy || !canRender || !voiceId || engine?.problems.length !== 0;
  $('export').disabled = busy || !rendered;
  $('cancel').hidden = !busy;
}

function currentRelative(seconds) {
  return Math.max(0, Math.floor(seconds / 60)) + ':' + String(Math.max(0, Math.floor(seconds % 60))).padStart(2, '0');
}

function duration(seconds) {
  if (seconds < 60) return seconds.toFixed(2) + ' s';
  const minutes = Math.floor(seconds / 60);
  return minutes + ':' + (seconds - minutes * 60).toFixed(2).padStart(5, '0');
}

function slotOutcome(seconds, target) {
  const difference = target - seconds;
  if (Math.abs(difference) < 0.015) return 'Fits the slot';
  return duration(Math.abs(difference)) + (difference >= 0 ? ' remaining' : ' over the slot');
}

async function previewEstimate() {
  const version = ++estimateVersion;
  const state = payload();
  $('speed-label').textContent = state.speed.toFixed(2) + '×';
  $('fit').disabled = state.target === null;
  $('slot-meter').hidden = !(state.target > 0);

  try {
    const result = await api.estimate(state);
    if (version !== estimateVersion) return;
    $('word-count').textContent = result.words + (result.words === 1 ? ' word' : ' words');
    $('estimate').textContent = result.words ? duration(result.seconds) : '—';
    $('editor-help').textContent = 'Select words to apply a tone or emphasis.';
    $('editor-help').classList.remove('error');
    if (state.target > 0) {
      $('slot-progress').value = Math.min(1, result.seconds / state.target);
      $('slot-meter').classList.toggle('over', result.seconds > state.target + 0.015);
      $('slot-note').textContent = result.words ? slotOutcome(result.seconds, state.target) : 'Enter a passage to estimate.';
    }
    canRender = result.words > 0;
  } catch (error) {
    if (version !== estimateVersion) return;
    $('estimate').textContent = '—';
    $('word-count').textContent = '—';
    $('editor-help').textContent = errorText(error);
    $('editor-help').classList.add('error');
    $('slot-progress').value = 0;
    $('slot-note').textContent = '';
    canRender = false;
  }
  updateButtons();
}

function changed() {
  persistDraft();
  clearTimeout(estimateTimer);
  estimateVersion++;
  canRender = false;
  updateButtons();
  estimateTimer = setTimeout(previewEstimate, 105);
}

function markSelection(open, close) {
  const text = $('text');
  const { selectionStart: start, selectionEnd: end } = text;
  const value = text.value;
  if (start === end || !value.slice(start, end).trim()) {
    status('Select some words in the passage first.', true);
    text.focus();
    return;
  }
  const selected = value.slice(start, end);
  const unwrap = selected.startsWith(open) && selected.endsWith(close);
  const replacement = unwrap ? selected.slice(open.length, -close.length) : open + selected + close;
  text.setRangeText(replacement, start, end, 'select');
  changed();
  status(unwrap ? 'Cue removed.' : 'Cue applied.');
  text.focus();
}

function insertPause() {
  const text = $('text');
  const pause = $('pause-length').valueAsNumber;
  if (!(pause >= 0.05 && pause <= 15)) {
    status('Set a pause between 0.05 and 15 seconds.', true);
    return;
  }
  const index = text.selectionEnd;
  text.setRangeText(' [pause=' + pause + '] ', index, index, 'end');
  text.focus();
  changed();
}

function updateVoices(items, selected) {
  library = items;
  const next = library.some(item => item.id === selected) ? selected : library[0]?.id;
  if (next !== voiceId) {
    referencePlayer.pause();
    referencePlayer.removeAttribute('src');
    referencePlayer.load();
  }
  voiceId = next;
  const list = $('voice-list');
  list.replaceChildren();
  if (!library.length) {
    const message = document.createElement('p');
    message.className = 'empty-list';
    message.textContent = 'Add an audio sample to use as a reference.';
    list.append(message);
  }
  for (const item of library) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'voice-item';
    button.dataset.voice = item.id;
    button.setAttribute('aria-pressed', item.id === voiceId);
    button.title = item.name;
    const icon = document.createElement('span');
    icon.className = 'voice-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '∿';
    const title = document.createElement('span');
    title.textContent = item.name;
    button.append(icon, title);
    list.append(button);
  }
  $('preview-voice').disabled = !voiceId;
  persistDraft();
  updateButtons();
}

function updateEngine(config) {
  engine = config;
  const details = $('engine-details');
  details.textContent = engine.problems.length ? engine.problems.join(' ') : 'Chatterbox English is ready for local rendering.';
  details.classList.toggle('error', engine.problems.length > 0);
  $('engine-paths').replaceChildren();
  for (const [key, label, value] of [
    ['root', 'Comfy user folder', engine.root],
    ['comfySource', 'ComfyUI source', engine.comfySource],
    ['model', 'Chatterbox English model', engine.model],
    ['ffmpeg', 'FFmpeg', engine.ffmpeg]
  ]) {
    const row = document.createElement('div');
    row.className = 'engine-path';
    const heading = document.createElement('span');
    heading.textContent = label;
    const location = document.createElement('small');
    location.textContent = value || 'Choose a location';
    const button = document.createElement('button');
    button.className = 'button';
    button.textContent = 'Choose…';
    button.addEventListener('click', async () => updateEngine(await api.pickEnginePath(key)));
    row.append(heading, location, button);
    $('engine-paths').append(row);
  }
  status(engine.problems[0] || 'Local Chatterbox ready', engine.problems.length > 0);
  updateButtons();
}

async function render() {
  if ($('render').disabled) return;
  busy = true;
  updateButtons();
  takePlayer.pause();
  referencePlayer.pause();
  $('render-progress').hidden = false;
  $('render-progress').removeAttribute('value');
  const request = payload();
  status('Preparing the reference voice…');
  try {
    const result = await api.render(request);
    rendered = { ...result, target: request.target };
    takePlayer.src = result.url;
    $('play').disabled = false;
    $('seek').disabled = false;
    $('take-length').textContent = duration(result.seconds);
    $('show-export').hidden = true;
    const timing = request.target === null ? '' : ' · ' + slotOutcome(result.seconds, request.target);
    const fit = result.fitSpeed > 1 ? ' · ' + result.fitSpeed.toFixed(2) + '× fitting applied' : '';
    $('take-details').textContent = 'Rendered on ' + result.device.toUpperCase() + timing + fit;
    status('Take ready to preview or export.');
  } catch (error) {
    status(errorText(error), !errorText(error).includes('cancelled'));
  } finally {
    busy = false;
    $('render-progress').hidden = true;
    updateButtons();
  }
}

function updateTransport() {
  const paused = takePlayer.paused;
  $('play').textContent = paused ? '▶' : 'Ⅱ';
  $('play').setAttribute('aria-label', paused ? 'Play take' : 'Pause take');
  if (Number.isFinite(takePlayer.duration)) $('seek').max = takePlayer.duration;
  $('seek').value = takePlayer.currentTime;
  $('play-time').textContent = currentRelative(takePlayer.currentTime || 0);
}

function action(id, handler) {
  $(id).addEventListener('click', () => Promise.resolve().then(handler).catch(error => status(errorText(error), true)));
}

restoreDraft();
for (const name of [...fields, 'fit']) $(name).addEventListener('input', changed);
$('voice-list').addEventListener('click', event => {
  const button = event.target.closest('.voice-item');
  if (!button) return;
  updateVoices(library, button.dataset.voice);
  $('voice-list').querySelector('[aria-pressed="true"]')?.focus();
});
action('add-voice', async () => {
  const response = await api.pickVoices();
  if (response) updateVoices(response.voices, response.selected);
});
action('preview-voice', async () => {
  const voice = library.find(item => item.id === voiceId);
  if (!voice) return;
  if (!referencePlayer.paused) {
    referencePlayer.pause();
  } else {
    takePlayer.pause();
    if (referencePlayer.src !== voice.url) referencePlayer.src = voice.url;
    await referencePlayer.play();
  }
});
for (const event of ['play', 'pause', 'ended']) {
  referencePlayer.addEventListener(event, () => {
    $('preview-voice').textContent = referencePlayer.paused ? '▶ Preview reference' : 'Ⅱ Pause reference';
  });
}
action('open-passage', async () => {
  const result = await api.openPassage();
  if (result) {
    $('text').value = result.text;
    $('title').value = result.title;
    changed();
    status('Passage opened.');
  }
});
action('save-passage', async () => {
  const file = await api.savePassage(payload());
  if (file) status('Saved ' + file);
});
action('emphasis', () => markSelection('[emphasis]', '[/emphasis]'));
$('tone').addEventListener('change', () => {
  const tone = $('tone').value;
  if (tone) markSelection('[tone=' + tone + ']', '[/tone]');
  $('tone').value = '';
});
action('pause', insertPause);
action('engine-button', () => $('engine-dialog').showModal());
action('render', render);
action('cancel', () => api.cancelRender());
action('play', async () => {
  if (takePlayer.paused) {
    referencePlayer.pause();
    await takePlayer.play();
  } else takePlayer.pause();
});
for (const event of ['timeupdate', 'loadedmetadata', 'pause', 'play', 'ended']) {
  takePlayer.addEventListener(event, updateTransport);
}
$('seek').addEventListener('input', () => { takePlayer.currentTime = $('seek').valueAsNumber; });
action('export', async () => {
  if (!rendered) return;
  const path = await api.exportWav(rendered.id);
  if (path) {
    status('Exported ' + path);
    $('show-export').hidden = false;
  }
});
action('show-export', () => api.showExport());
document.addEventListener('keydown', event => {
  if (event.ctrlKey && event.key === 'Enter' && !$('engine-dialog').open) {
    event.preventDefault();
    void render();
  }
});
api.onProgress(progress => {
  status(progress.phase);
  if (progress.total) {
    $('render-progress').max = progress.total;
    $('render-progress').value = progress.step - 1;
  } else {
    $('render-progress').removeAttribute('value');
  }
});
api.initial().then(result => {
  updateVoices(result.voices, voiceId);
  updateEngine(result.engine);
  return previewEstimate();
}).catch(error => status(errorText(error), true));

