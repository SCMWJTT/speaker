const $ = id => document.getElementById(id);
const api = window.speaker;
const draftKey = 'speaker.passage.v2';
const fields = ['title', 'text', 'target', 'speed', 'wpm', 'device', 'seed'];
const referencePlayer = $('reference-player');
const takePlayer = $('take-player');
let references = {};
let preferred = [];
let mode = 'narration';
let drafts = {};
let requiredSpeakers = [];
let engine;
let rendered;
let busy = false;
let canRender = false;
let withSpeech = false;
let editVersion = 0;
const timeline = window.speakerTimeline;
let estimateVersion = 0;
let estimateTimer;

const defaultFields = Object.fromEntries(fields.map(key => [key, $(key).value]));
const examples = {
  narration: {
    title: 'An opening line',
    text: '[tone=warm]Every place has a story.[/tone] [pause=0.5] But this one starts with [emphasis]a sound[/emphasis] no one could explain.'
  },
  dialogue: {
    title: 'The open door',
    text: 'Speaker 1: [tone=tense]I thought I heard someone outside.[/tone]\nSpeaker 2: [tone=gentle]It was me. I forgot my keys.[/tone]\nSpeaker 1: Come in. It’s freezing.'
  }
};

function restoreDraft() {
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey) || 'null');
    if (saved?.drafts) {
      drafts = saved.drafts;
      if (saved.mode === 'dialogue') mode = saved.mode;
    } else {
      const previous = JSON.parse(localStorage.getItem('speaker.passage.v1') || 'null');
      if (previous) drafts.narration = previous;
    }
  } catch {}
  loadDraft();
}

function loadDraft() {
  const saved = { ...defaultFields, ...examples[mode], ...drafts[mode] };
  for (const key of fields) $(key).value = saved[key];
  $('fit').checked = saved.fit === true;
  $('narration-tab').setAttribute('aria-pressed', mode === 'narration');
  $('dialogue-tab').setAttribute('aria-pressed', mode === 'dialogue');
  $('speaker-tools').hidden = mode !== 'dialogue';
  $('script-heading').textContent = mode === 'dialogue' ? 'Dialogue passage' : 'Passage';
  window.dispatchEvent(new CustomEvent('speaker-mode', { detail: mode }));
  updateReferences(references);
}

function persistDraft() {
  const values = Object.fromEntries(fields.map(key => [key, $(key).value]));
  drafts[mode] = { ...values, fit: $('fit').checked };
  try {
    localStorage.setItem(draftKey, JSON.stringify({ mode, drafts }));
  } catch {}
}

function setMode(next) {
  if (next === mode || busy) return;
  persistDraft();
  mode = next;
  loadDraft();
  changed();
}

function editorHint() {
  return mode === 'dialogue'
    ? 'Label each turn with a speaker. Select words to add a cue.'
    : 'Select words to apply a tone or emphasis.';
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
    mode,
    arrangement: timeline.project()
  };
}

function measurementKey(state) {
  return JSON.stringify([state.mode, state.text, state.speed, state.target, state.fit]);
}

function speechKey(state) {
  return JSON.stringify([state.mode, state.text, state.device, state.seed,
    Object.entries(references).map(([key, item]) => [key, item.file])]);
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
  const ready = !withSpeech || (mode === 'dialogue'
    ? requiredSpeakers.every(speaker => references['speaker' + speaker])
    : references.narrator);
  $('render').disabled = busy || !canRender || !ready || engine?.problems.length !== 0;
  $('render').title = ready ? '' : 'Load a reference file for each speaker in this passage.';
  document.querySelectorAll('[data-capture-kind]').forEach(button => { button.disabled = busy; });
  $('narration-tab').disabled = busy;
  $('dialogue-tab').disabled = busy;
  $('export').disabled = busy || !rendered || rendered.revision !== editVersion;
  $('render').firstChild.textContent = rendered && rendered.speechKey === speechKey(payload()) ? 'Update mix ' : 'Render passage ';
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
    timeline.estimate(result.turns, measurementKey(state));
    const total = timeline.endSeconds();
    $('estimate').textContent = total ? duration(total) : '—';
    $('status-estimate').textContent = $('estimate').textContent;
    $('editor-help').textContent = editorHint();
    $('editor-help').classList.remove('error');
    if (state.target > 0) {
      $('slot-progress').value = Math.min(1, total / state.target);
      $('slot-meter').classList.toggle('over', total > state.target + 0.015);
      $('slot-note').textContent = total ? slotOutcome(total, state.target) : 'Add speech or an effect to estimate.';
    }
    requiredSpeakers = result.speakers;
    withSpeech = result.words > 0;
    canRender = withSpeech || state.arrangement.effects.length > 0;
  } catch (error) {
    if (version !== estimateVersion) return;
    timeline.estimate([], '');
    $('estimate').textContent = '—';
    $('status-estimate').textContent = '—';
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
  editVersion++;
  if (rendered) $('take-details').textContent = 'Timeline changed. Update the mix before exporting.';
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

function updateReferencePlayback() {
  for (const button of $('reference-slots').querySelectorAll('[data-preview]')) {
    const playing = !referencePlayer.paused && references[button.dataset.preview]?.url === referencePlayer.src;
    button.textContent = playing ? 'Pause' : 'Preview';
  }
}

function updateReferences(items) {
  references = items;
  const list = $('reference-slots');
  referencePlayer.pause();
  list.replaceChildren();
  const slots = mode === 'dialogue'
    ? [['speaker1', 'Speaker 1'], ['speaker2', 'Speaker 2'], ['speaker3', 'Speaker 3']]
    : [['narrator', 'Narrator']];
  for (const [slot, label] of slots) {
    const item = references[slot];
    const card = document.createElement('section');
    card.className = 'reference-card';
    const title = document.createElement('h3');
    title.textContent = label;
    const selector = document.createElement('select');
    selector.dataset.selectVoice = slot;
    selector.setAttribute('aria-label', label + ' voice');
    selector.append(new Option(preferred.length ? 'Choose a preferred voice' : 'No preferred voices yet', ''));
    let selected = '';
    for (const voice of preferred) {
      selector.append(new Option(voice.relative, voice.id));
      if (item?.file.toLowerCase() === voice.file.toLowerCase()) selected = voice.id;
    }
    if (item && !selected) {
      selected = 'current';
      selector.append(new Option(item.name + ' (current)', selected));
    }
    selector.value = selected;
    const actions = document.createElement('div');
    actions.className = 'reference-actions';
    if (item) {
      const preview = document.createElement('button');
      preview.className = 'quiet';
      preview.dataset.preview = slot;
      preview.textContent = 'Preview';
      actions.append(preview);
    }
    card.append(title, selector, actions);
    list.append(card);
  }
  updateButtons();
}

function markSpeaker(speaker) {
  const text = $('text');
  const position = text.selectionStart;
  const start = position > 0 ? text.value.lastIndexOf('\n', position - 1) + 1 : 0;
  const previous = /^\s*(?:speaker\s*[123]\s*:|\[speaker\s*[123]\]\s*:?) */i.exec(text.value.slice(start).split('\n')[0]);
  const label = 'Speaker ' + speaker + ': ';
  text.setRangeText(label, start, start + (previous?.[0].length || 0), 'preserve');
  const cursor = Math.max(start + label.length, position + label.length - (previous?.[0].length || 0));
  text.setSelectionRange(cursor, cursor);
  text.focus();
  changed();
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
  const folderRows = $('audio-paths');
  folderRows.replaceChildren();
  for (const [kind, label] of [['voices', 'Reference voices'], ['effects', 'Sound effects']]) {
    const row = document.createElement('div');
    row.className = 'engine-path';
    const heading = document.createElement('span');
    heading.textContent = label;
    const location = document.createElement('small');
    location.textContent = engine.folders[kind];
    const choose = document.createElement('button');
    choose.className = 'button';
    choose.textContent = 'Choose…';
    choose.dataset.chooseFolder = kind;
    choose.addEventListener('click', async () => {
      try {
        const result = await api.pickAudioFolder(kind);
        if (result) {
          publishLibrary(result.library);
          updateEngine(result.engine);
        }
      } catch (error) { status(errorText(error), true); }
    });
    row.append(heading, location, choose);
    folderRows.append(row);
  }
  window.dispatchEvent(new CustomEvent('speaker-folders', { detail: engine.folders }));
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
  const revision = editVersion;
  const renderedSpeech = speechKey(request);
  status('Preparing audio…');
  try {
    const result = await api.render(request);
    rendered = { ...result, target: request.target, revision, speechKey: renderedSpeech };
    timeline.measured(result, measurementKey(request), request.arrangement);
    takePlayer.src = result.url;
    $('play').disabled = false;
    $('seek').disabled = false;
    $('take-length').textContent = duration(result.seconds);
    $('show-export').hidden = true;
    const timing = request.target === null ? '' : ' · ' + slotOutcome(result.seconds, request.target);
    const fit = result.fitSpeed > 1 ? ' · ' + result.fitSpeed.toFixed(2) + '× fitting applied' : '';
    const summary = (result.reused ? 'Remixed cached speech' : 'Rendered on ' + result.device.toUpperCase()) + timing + fit;
    $('take-details').textContent = revision === editVersion ? summary : 'Timeline changed. Update the mix before exporting.';
    status(revision === editVersion ? 'Take ready to preview or export.' : 'A previous version of the timeline was rendered.');
    void previewEstimate();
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
async function toggleReferenceAudio(item) {
  if (!item) return;
  if (!referencePlayer.paused && referencePlayer.src === item.url) {
    referencePlayer.pause();
    return;
  }
  takePlayer.pause();
  if (referencePlayer.src !== item.url) referencePlayer.src = item.url;
  await referencePlayer.play();
}

function publishLibrary(state) {
  window.dispatchEvent(new CustomEvent('speaker-library', { detail: state }));
}

$('reference-slots').addEventListener('change', async event => {
  const selector = event.target.closest('[data-select-voice]');
  if (!selector || selector.value === 'current') return;
  try {
    publishLibrary(await api.selectReference(selector.dataset.selectVoice, selector.value));
    $('reference-slots').querySelector('[data-select-voice="' + selector.dataset.selectVoice + '"]')?.focus();
  } catch (error) {
    updateReferences(references);
    status(errorText(error), true);
  }
});
$('reference-slots').addEventListener('click', async event => {
  const button = event.target.closest('[data-preview]');
  if (!button) return;
  try {
    await toggleReferenceAudio(references[button.dataset.preview]);
  } catch (error) {
    status(errorText(error), true);
  }
});
for (const event of ['play', 'pause', 'ended']) referencePlayer.addEventListener(event, updateReferencePlayback);
window.addEventListener('speaker-library', event => {
  const before = speechKey(payload());
  preferred = event.detail.voices.filter(item => item.preferred);
  updateReferences(event.detail.references);
  if (rendered && before !== speechKey(payload())) changed();
});
window.addEventListener('speaker-timeline-change', changed);
action('narration-tab', () => setMode('narration'));
action('dialogue-tab', () => setMode('dialogue'));
action('speaker1-mark', () => markSpeaker(1));
action('speaker2-mark', () => markSpeaker(2));
action('speaker3-mark', () => markSpeaker(3));
action('open-project', async () => {
  if (busy) return;
  const data = await api.openProject();
  if (!data) return;
  setMode(data.mode === 'dialogue' ? 'dialogue' : 'narration');
  for (const key of fields) if (Object.hasOwn(data, key)) $(key).value = data[key] ?? '';
  $('fit').checked = data.fit === true;
  timeline.load(data.arrangement);
  changed();
  status('Timeline project opened.');
});
action('save-project', async () => {
  const file = await api.saveProject(payload());
  if (file) status('Saved ' + file);
});
action('open-passage', async () => {
  const result = await api.openPassage();
  if (result) {
    if (/^\s*(?:speaker\s*[123]\s*:|\[speaker\s*[123]\])/im.test(result.text)) setMode('dialogue');
    $('text').value = result.text;
    $('title').value = result.title;
    timeline.load(null);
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
  if (!rendered || rendered.revision !== editVersion) return;
  const path = await api.exportWav(rendered.id);
  if (path) {
    status('Exported ' + path);
    $('show-export').hidden = false;
  }
});
action('show-export', () => api.showExport());
document.addEventListener('keydown', event => {
  if (event.ctrlKey && event.key === 'Enter' && !document.querySelector('dialog[open]')) {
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
  publishLibrary(result.library);
  updateEngine(result.engine);
  return previewEstimate();
}).catch(error => status(errorText(error), true));
