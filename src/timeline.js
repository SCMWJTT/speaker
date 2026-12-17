(() => {
  const $ = id => document.getElementById(id);
  const grid = $('timeline-grid');
  const player = $('take-player');
  const mediaType = 'application/x-speaker-effect';
  const storageKey = 'speaker.timeline.v1';
  const initialHint = 'Drag speech clips to overlap turns. Drop effects from the library.';
  const empty = () => ({ speech: {}, effects: [] });
  let projects = { narration: empty(), dialogue: empty() };
  let mode = 'narration';
  let estimated = [];
  let measured = [];
  let effectsMeasured = new Map();
  let estimateKey = '';
  let measuredKey = '';
  let selected;
  let drag;
  let assets = new Map();

  try {
    const data = JSON.parse(localStorage.getItem(storageKey) || '{}');
    for (const key of ['narration', 'dialogue']) {
      if (data[key]?.speech && Array.isArray(data[key]?.effects)) projects[key] = data[key];
    }
  } catch {}

  const project = () => projects[mode];
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const snap = value => Math.round(clamp(value, 0, 1800) * 100) / 100;
  const scale = () => $('timeline-zoom').valueAsNumber * 0.65;
  const layout = () => {
    const source = measuredKey && measuredKey === estimateKey ? measured : estimated;
    return source.filter(row => row.label).map(row => ({ ...row,
      start: Math.max(0, row.base + (project().speech[row.id] || 0))
    }));
  };
  const displayedEffects = () => project().effects.map(clip => {
    const info = effectsMeasured.get(clip.id);
    const unchanged = info && info.edit === JSON.stringify(clip);
    return { ...clip, shown: unchanged ? info.duration : clip.duration };
  });
  function endSeconds() {
    return Math.max(0, ...layout().map(row => row.start + row.duration),
      ...displayedEffects().map(row => row.start + row.shown));
  }

  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(projects)); } catch {}
  }

  function changed() {
    save();
    draw();
    window.dispatchEvent(new Event('speaker-timeline-change'));
  }

  function note(message, error = false) {
    $('timeline-message').textContent = message;
    $('timeline-message').classList.toggle('error', error);
  }

  function playhead() {
    grid.style.setProperty('--playhead', (player.currentTime || 0) * scale() + 'px');
  }

  function draw() {
    if (drag) return;
    const speech = layout();
    const fx = displayedEffects();
    const projectEnd = endSeconds();
    const labels = mode === 'narration' ? [[0, 'Narrator']] : [[1, 'Speaker 1'], [2, 'Speaker 2'], [3, 'Speaker 3']];
    const width = Math.max($('timeline-scroll').clientWidth - 102, (projectEnd + 2) * scale(), 280);
    grid.style.setProperty('--timeline-width', width + 'px');
    const visible = width / scale();
    const step = visible > 120 ? Math.ceil(visible / 24) : visible > 28 ? 5 : 1;
    const head = document.createElement('div');
    head.className = 'lane-label ruler-label';
    head.textContent = measuredKey && measuredKey === estimateKey ? 'Measured' : 'Estimate';
    const ruler = document.createElement('div');
    ruler.className = 'lane-body time-ruler';
    ruler.title = 'Seek the rendered take';
    ruler.addEventListener('click', event => {
      if (Number.isFinite(player.duration)) player.currentTime =
        clamp((event.clientX - ruler.getBoundingClientRect().left) / scale(), 0, player.duration);
    });
    for (let second = 0; second <= visible; second += step) {
      const tick = document.createElement('span');
      tick.className = 'timeline-tick';
      tick.style.left = second * scale() + 'px';
      tick.textContent = second + 's';
      ruler.append(tick);
    }
    const children = [head, ruler];
    for (const [speaker, label] of labels) addLane(children, label, speech.filter(row => row.speaker === speaker), 'speech', speaker);
    addLane(children, 'Effects 1', fx.filter(row => row.track === 1), 'effect', 1);
    addLane(children, 'Effects 2', fx.filter(row => row.track === 2), 'effect', 2);
    grid.replaceChildren(...children);
    $('timeline-duration').textContent = projectEnd ? projectEnd.toFixed(2) + ' s' : '';
    playhead();
    inspect();
  }

  function addLane(children, title, rows, kind, track) {
    const label = document.createElement('div');
    label.className = 'lane-label';
    label.textContent = title;
    const lane = document.createElement('div');
    lane.className = 'lane-body lane-' + kind;
    lane.dataset.track = track;
    if (kind === 'effect') {
      lane.addEventListener('dragover', event => {
        if (!event.dataTransfer.types.includes(mediaType)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        lane.classList.add('drag-over');
      });
      lane.addEventListener('dragleave', () => lane.classList.remove('drag-over'));
      lane.addEventListener('drop', event => {
        event.preventDefault();
        lane.classList.remove('drag-over');
        const id = event.dataTransfer.getData(mediaType);
        if (id) void addEffect(id, (event.clientX - lane.getBoundingClientRect().left) / scale(), track);
      });
    }
    for (const row of rows) {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = 'timeline-clip clip-' + kind + ' track-' + track;
      node.dataset.clip = row.id;
      node.dataset.clipKind = kind;
      node.setAttribute('aria-pressed', selected?.id === row.id && selected.kind === kind);
      const length = kind === 'speech' ? row.duration : row.shown;
      node.style.left = row.start * scale() + 'px';
      node.style.width = Math.max(16, length * scale()) + 'px';
      node.textContent = kind === 'speech' ? row.label : (assets.get(row.file)?.name || row.file);
      node.title = node.textContent + ' · ' + row.start.toFixed(2) + ' s';
      node.addEventListener('pointerdown', event => startDrag(event, row, kind, node));
      node.addEventListener('click', event => {
        if (event.detail !== 0) return;
        selected = { id: row.id, kind };
        draw();
        $('clip-start').focus();
      });
      lane.append(node);
    }
    children.push(label, lane);
  }

  function startDrag(event, row, kind, node) {
    if (event.button !== 0) return;
    event.preventDefault();
    selected = { id: row.id, kind };
    drag = { row, kind, node, pointer: event.pointerId, x: event.clientX, start: row.start, scroll: $('timeline-scroll').scrollLeft };
    node.setPointerCapture(event.pointerId);
    node.setAttribute('aria-pressed', true);
    inspect();
    const move = offset => {
      const diff = (offset.clientX - drag.x + $('timeline-scroll').scrollLeft - drag.scroll) / scale();
      if (Math.abs(offset.clientX - drag.x) >= 3 || drag.moved) {
        drag.moved = true;
        drag.start = snap(row.start + diff);
        node.style.left = drag.start * scale() + 'px';
        $('clip-start').value = drag.start.toFixed(2);
      }
    };
    function finish(end) {
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', finish);
      node.removeEventListener('pointercancel', finish);
      const result = drag;
      drag = null;
      if (end.type === 'pointerup' && result.moved) place(result.row, kind, result.start);
      else draw();
      grid.querySelector('[data-clip="' + row.id + '"]')?.focus({ preventScroll: true });
    }
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', finish);
    node.addEventListener('pointercancel', finish);
  }

  function place(row, kind, start) {
    if (kind === 'speech') {
      const offset = Math.round((start - row.base) * 1000) / 1000;
      if (Math.abs(offset) < 0.001) delete project().speech[row.id];
      else project().speech[row.id] = offset;
    } else {
      const clip = project().effects.find(clip => clip.id === row.id);
      if (clip) clip.start = start;
    }
    changed();
  }

  function selectedRow() {
    if (!selected) return null;
    return selected.kind === 'speech' ? layout().find(row => row.id === selected.id)
      : project().effects.find(row => row.id === selected.id);
  }

  const fields = [
    ['clip-track', 'track'], ['clip-duration', 'duration'], ['clip-trim', 'trim'],
    ['clip-gain', 'gain'], ['clip-ambience', 'ambience'], ['clip-loop', 'loop']
  ];
  function inspect() {
    const row = selectedRow();
    $('timeline-inspector').hidden = !row;
    if (!row) return;
    const speech = selected.kind === 'speech';
    $('clip-label').textContent = speech ? row.label : (assets.get(row.file)?.name || row.file);
    $('clip-start').value = row.start.toFixed(2);
    $('clip-effect-controls').hidden = speech;
    $('clip-measured').textContent = speech ? row.duration.toFixed(2) + ' s' : '';
    $('clip-remove').textContent = speech ? 'Reset start' : 'Remove clip';
    $('clip-remove').disabled = speech && !Object.hasOwn(project().speech, row.id);
    if (!speech) {
      for (const [field, key] of fields) {
        const input = $(field);
        if (input.type === 'checkbox') input.checked = row[key];
        else input.value = row[key];
      }
    }
  }

  $('clip-start').addEventListener('change', () => {
    const row = selectedRow();
    const value = $('clip-start').valueAsNumber;
    if (row && Number.isFinite(value)) place(row, selected.kind, snap(value));
    else inspect();
  });

  for (const [field, key] of fields) {
    $(field).addEventListener('change', event => {
      const row = selectedRow();
      if (!row || selected.kind !== 'effect') return;
      const input = event.target;
      if (input.type === 'checkbox') row[key] = input.checked;
      else if (input.type === 'number') {
        if (Number.isFinite(input.valueAsNumber)) row[key] = clamp(input.valueAsNumber, Number(input.min), Number(input.max));
      } else row[key] = key === 'track' ? Number(input.value) : input.value;
      changed();
    });
  }

  $('clip-remove').addEventListener('click', () => {
    const row = selectedRow();
    if (!row) return;
    if (selected.kind === 'speech') delete project().speech[row.id];
    else project().effects = project().effects.filter(clip => clip.id !== row.id);
    changed();
  });

  async function addEffect(id, start, track = 1) {
    const projectMode = mode;
    const row = selectedRow();
    try {
      const info = await window.speaker.effectInfo(id);
      if (mode !== projectMode) return;
      if (project().effects.length >= 100) throw new Error('Use at most 100 effects in one take.');
      const clip = { id: crypto.randomUUID(), file: info.relative, track,
        start: snap(start ?? row?.start ?? player.currentTime ?? 0),
        duration: Math.max(0.05, info.duration), trim: 0, gain: -6, loop: false, ambience: 'dry' };
      project().effects.push(clip);
      selected = { id: clip.id, kind: 'effect' };
      note(initialHint);
      changed();
      $('clip-start').focus({ preventScroll: true });
    } catch (error) {
      note(error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true);
    }
  }

  function setMode(next) {
    mode = next;
    measuredKey = '';
    estimated = [];
    effectsMeasured.clear();
    selected = null;
    draw();
  }
  window.addEventListener('speaker-mode', event => setMode(event.detail));
  window.addEventListener('speaker-library', event => {
    assets = new Map(event.detail.effects.map(item => [item.relative, item]));
    const rename = event.detail.renamed;
    if (rename?.kind === 'effects') {
      for (const session of Object.values(projects)) {
        for (const clip of session.effects) if (clip.file === rename.from) clip.file = rename.to;
      }
      changed();
    } else draw();
  });
  $('timeline-zoom').addEventListener('input', draw);
  window.addEventListener('resize', draw);
  player.addEventListener('timeupdate', playhead);
  player.addEventListener('loadedmetadata', playhead);

  window.speakerTimeline = {
    addEffect,
    mediaType,
    project: () => structuredClone(project()),
    load(value) {
      const next = empty();
      for (const [id, offset] of Object.entries(value?.speech || {})) {
        if (/^[a-f0-9]{16}-\d+$/.test(id) && Number.isFinite(offset) && Math.abs(offset) <= 1800) next.speech[id] = offset;
      }
      for (const clip of Array.isArray(value?.effects) ? value.effects.slice(0, 100) : []) {
        if (clip && typeof clip.file === 'string' && /^[a-z0-9-]{1,80}$/i.test(clip.id) &&
            !next.effects.some(other => other.id === clip.id) && [1, 2].includes(clip.track) &&
            [['start', 0, 1800], ['duration', 0.05, 300], ['trim', 0, 1800], ['gain', -30, 18]]
              .every(([key, min, max]) => Number.isFinite(clip[key]) && clip[key] >= min && clip[key] <= max) &&
            ['dry', 'near', 'distant'].includes(clip.ambience)) next.effects.push(clip);
      }
      projects[mode] = next;
      setMode(mode);
      changed();
    },
    endSeconds,
    estimate(rows, key) { estimated = rows; estimateKey = key; draw(); },
    measured(result, key, snapshot) {
      measured = result.turns;
      measuredKey = key;
      effectsMeasured = new Map(result.effects.map(effect => {
        const clip = snapshot.effects.find(item => item.id === effect.id);
        return [effect.id, { duration: effect.duration, edit: JSON.stringify(clip) }];
      }));
      draw();
    }
  };
  draw();
})();
