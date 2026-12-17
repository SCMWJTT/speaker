(() => {
  const $ = id => document.getElementById(id);
  const dialog = $('capture-dialog');
  const canvas = $('capture-waveform');
  const maximum = 120;
  let recording;
  let trimEdge;
  let buffer;
  let peaks;
  let context;
  let preview;
  let previewRequest = 0;
  let folders = {};
  let mode = 'narration';
  const autoTrim = $('capture-auto-trim');
  const trimPreference = 'speaker.capture.trimSeconds';
  try {
    const seconds = Number(localStorage.getItem(trimPreference));
    if (Number.isFinite(seconds) && seconds >= 0 && seconds <= maximum) autoTrim.value = seconds;
  } catch {}

  function message(text, error = false) {
    $('capture-status').textContent = text;
    $('capture-status').classList.toggle('error', error);
  }

  function errorText(error) {
    return error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  function setControls(recording, waiting = false) {
    $('capture-start').disabled = recording || waiting;
    $('capture-stop').disabled = !recording || waiting;
    $('capture-kind').disabled = recording || waiting;
    autoTrim.disabled = recording || waiting;
  }

  function stopPreview() {
    previewRequest++;
    if (preview) {
      preview.stop();
      preview = null;
    }
    $('capture-preview').textContent = '▶ Original';
    $('capture-processed').textContent = '▶ With cleanup';
  }

  function minimumLength() {
    return $('capture-kind').value === 'voices' ? 1 : 0.05;
  }

  function applyDefaultTrim() {
    if (!buffer) return;
    const end = $('capture-to').valueAsNumber;
    const limit = Math.max(0, Math.floor((end - minimumLength() + 1e-9) * 100) / 100);
    const requested = autoTrim.valueAsNumber || 0;
    $('capture-from').value = Math.min(limit, requested).toFixed(2);
    if (end < minimumLength()) message('The recording is too short to save for this capture type.', true);
    else if (requested > limit) message('The start was limited to leave enough audio to save.');
    draw();
  }

  function range() {
    if (!buffer) return null;
    const start = $('capture-from').valueAsNumber;
    const end = $('capture-to').valueAsNumber;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 ||
        end > buffer.duration + 0.011 || end <= start) return null;
    return [Math.round(start * buffer.sampleRate), Math.min(buffer.length, Math.round(end * buffer.sampleRate))];
  }

  function draw() {
    if (!buffer || !peaks) return;
    const width = canvas.clientWidth;
    if (!width) return;
    const height = 72;
    const scale = window.devicePixelRatio || 1;
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    const selected = range();
    const first = selected ? width * selected[0] / buffer.length : 0;
    const last = selected ? width * selected[1] / buffer.length : 0;
    ctx.fillStyle = '#141b26';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#253957';
    ctx.fillRect(first, 0, last - first, height);
    ctx.fillStyle = '#4b5d77';
    ctx.fillRect(0, height / 2, width, 1);
    for (let x = 0; x < width; x += 2) {
      const peak = peaks[Math.floor(x * peaks.length / width)];
      const bar = Math.max(1, Math.min(height - 8, peak * 1.6 * height));
      ctx.fillStyle = x >= first && x <= last ? '#9bbdff' : '#596982';
      ctx.fillRect(x, (height - bar) / 2, 1, bar);
    }
    if (selected) {
      ctx.fillStyle = '#bdd6ff';
      for (const edge of [first, last]) {
        const x = Math.min(width - 3, Math.max(0, edge - 1));
        ctx.fillRect(x, 0, 3, height);
        ctx.fillRect(x, height / 2 - 6, 5, 12);
      }
    }
    $('capture-preview').disabled = !selected;
    $('capture-processed').disabled = !selected || selected[1] - selected[0] < buffer.sampleRate * minimumLength();
    $('capture-save').disabled = $('capture-processed').disabled;
  }

  function showRecording(decoded) {
    buffer = decoded;
    const bins = 2000;
    peaks = new Float32Array(bins);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const data = buffer.getChannelData(channel);
      for (let i = 0; i < data.length; i++) {
        const bin = Math.floor(i * bins / data.length);
        peaks[bin] = Math.max(peaks[bin], Math.abs(data[i]));
      }
    }
    const end = (Math.floor(buffer.duration * 100) / 100).toFixed(2);
    $('capture-from').value = '0.00';
    $('capture-to').value = end;
    $('capture-from').max = end;
    $('capture-to').max = end;
    $('capture-clock').textContent = buffer.duration.toFixed(1) + ' s';
    $('capture-name').value = ($('capture-kind').value === 'voices' ? 'Reference ' : 'Effect ') + new Date().toLocaleString('sv-SE').replaceAll(':', '-');
    $('capture-preferred').checked = false;
    $('capture-gain').value = '0';
    $('capture-denoise').checked = false;
    $('capture-assign').value = mode === 'dialogue' ? '' : 'narrator';
    $('capture-edit').hidden = false;
    $('capture-start').lastChild.textContent = ' Record again';
    const quiet = peaks.every(peak => peak < 0.0025);
    message(quiet ? 'The capture looks silent. Check that the source is playing through the default output device.' : 'Preview the selection before saving.', quiet);
    applyDefaultTrim();
  }

  function release(session) {
    clearTimeout(session.timeout);
    session.worklet?.disconnect();
    session.source?.disconnect();
    session.stream?.getTracks().forEach(track => track.stop());
    void session.audio.close().catch(() => {});
    if (recording === session) recording = null;
  }

  function fail(session, error) {
    if (recording !== session) return;
    release(session);
    setControls(false);
    message(error, true);
  }

  function stop() {
    const session = recording;
    if (!session?.worklet || session.stopping) return;
    session.stopping = true;
    setControls(false, true);
    message('Preparing the recording…');
    clearTimeout(session.timeout);
    session.timeout = setTimeout(() => fail(session, 'The audio stream stopped responding.'), 5000);
    session.worklet.port.postMessage('stop');
  }

  function receive(session, { data }) {
    if (recording !== session || !dialog.open) return;
    if (data.type === 'start') {
      clearTimeout(session.timeout);
      $('capture-edit').hidden = true;
      $('capture-clock').textContent = '0.0 s';
      setControls(true);
      message('Recording system audio…');
    } else if (data.type === 'samples') {
      session.blocks.push(data.samples);
      session.frames += data.samples[0].length;
      $('capture-clock').textContent = (session.frames / session.audio.sampleRate).toFixed(1) + ' s';
    } else if (data.type === 'end') {
      const rate = session.audio.sampleRate;
      release(session);
      try {
        if (!data.frames || data.frames !== session.frames) throw new Error('No complete recording was captured.');
        const decoded = new AudioBuffer({
          sampleRate: rate, length: data.frames, numberOfChannels: session.blocks[0].length
        });
        let offset = 0;
        for (const block of session.blocks) {
          for (const [index, samples] of block.entries()) decoded.copyToChannel(samples, index, offset);
          offset += block[0].length;
        }
        context ||= new AudioContext({ sampleRate: 48000 });
        showRecording(decoded);
      } catch (error) {
        message(errorText(error), true);
      } finally {
        setControls(false);
      }
    }
  }

  async function start() {
    setControls(false, true);
    stopPreview();
    message('Connecting to system audio…');
    const session = { audio: new AudioContext({ sampleRate: 48000 }), blocks: [], frames: 0 };
    recording = session;
    try {
      // Start both requests from the click. Keep the display track alive until capture ends.
      const audioReady = session.audio.resume().then(() => session.audio.audioWorklet.addModule('capture-worklet.js'));
      const streamReady = navigator.mediaDevices.getDisplayMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        video: { width: { ideal: 320 }, height: { ideal: 180 }, frameRate: { ideal: 1 } }
      }).then(stream => {
        if (recording !== session || !dialog.open) stream.getTracks().forEach(track => track.stop());
        else session.stream = stream;
        return stream;
      });
      await Promise.all([audioReady, streamReady]);
      if (recording !== session || !dialog.open) return;
      const tracks = session.stream.getAudioTracks();
      if (!tracks.length) throw new Error('Windows did not provide system audio.');
      session.source = session.audio.createMediaStreamSource(new MediaStream(tracks));
      session.worklet = new AudioWorkletNode(session.audio, 'speaker-pcm-capture', {
        channelCount: 2, channelCountMode: 'clamped-max', channelInterpretation: 'discrete',
        processorOptions: { seconds: maximum }
      });
      session.worklet.port.onmessage = event => receive(session, event);
      session.worklet.addEventListener('processorerror', () => fail(session, 'The recorder stopped processing audio.'));
      for (const track of session.stream.getTracks()) track.addEventListener('ended', () => {
        if (recording === session) stop();
      }, { once: true });
      session.timeout = setTimeout(() => fail(session, 'No audio stream arrived. Check your Windows output device.'), 5000);
      // The processor has a silent output so recording cannot feed back into the loopback.
      session.source.connect(session.worklet).connect(session.audio.destination);
    } catch (error) {
      fail(session, 'Could not start system-audio capture. ' + errorText(error));
    }
  }

  function captureOptions(selection) {
    const kind = $('capture-kind').value;
    return {
      kind, bytes: encodeWav(...selection, kind),
      gain: $('capture-gain').valueAsNumber, denoise: $('capture-denoise').checked
    };
  }

  async function playSelection(processed) {
    if (preview) return stopPreview();
    const selection = range();
    if (!selection) return;
    const request = ++previewRequest;
    const clicked = $(processed ? 'capture-processed' : 'capture-preview');
    await context.resume();
    let audio = buffer;
    let start = selection[0] / buffer.sampleRate;
    let length = (selection[1] - selection[0]) / buffer.sampleRate;
    if (processed) {
      clicked.disabled = true;
      message('Preparing cleanup preview…');
      try {
        const data = await window.speaker.previewCapture(captureOptions(selection));
        audio = await context.decodeAudioData(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        start = 0;
        length = audio.duration;
        if (request === previewRequest && dialog.open) message('Previewing the processed selection.');
      } finally { draw(); }
    }
    if (request !== previewRequest || !dialog.open) return;
    const source = context.createBufferSource();
    source.buffer = audio;
    source.connect(context.destination);
    source.onended = () => {
      if (preview === source) stopPreviewLabels();
      source.disconnect();
    };
    preview = source;
    source.start(0, start, length);
    clicked.textContent = 'Ⅱ Stop preview';
  }

  function stopPreviewLabels() {
    preview = null;
    $('capture-preview').textContent = '▶ Original';
    $('capture-processed').textContent = '▶ With cleanup';
  }

  function encodeWav(start, end, kind) {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    const stereo = kind === 'effects' && channels.length >= 2;
    const count = stereo ? 2 : 1;
    const size = (end - start) * count * 2;
    const data = new ArrayBuffer(44 + size);
    const view = new DataView(data);
    for (const [offset, label] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']]) {
      Array.from(label).forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
    }
    view.setUint32(4, 36 + size, true);
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, count, true);
    view.setUint32(24, buffer.sampleRate, true);
    view.setUint32(28, buffer.sampleRate * count * 2, true);
    view.setUint16(32, count * 2, true);
    view.setUint16(34, 16, true);
    view.setUint32(40, size, true);
    let peak = 0;
    let index = 44;
    function append(value) {
      const sample = Math.max(-1, Math.min(1, value));
      peak = Math.max(peak, Math.abs(sample));
      view.setInt16(index, sample * (sample < 0 ? 32768 : 32767), true);
      index += 2;
    }
    for (let i = start; i < end; i++) {
      if (stereo) {
        append(channels[0][i]);
        append(channels[1][i]);
      } else {
        let sum = 0;
        for (const channel of channels) sum += channel[i];
        append(sum / channels.length);
      }
    }
    if (peak < 0.0025) throw new Error('This selection is silent. Choose a section with audible sound.');
    return data;
  }

  async function save() {
    const selection = range();
    if (!selection) return;
    stopPreview();
    setControls(false, true);
    $('capture-save').disabled = true;
    try {
      const options = captureOptions(selection);
      const result = await window.speaker.saveCapture({
        ...options, name: $('capture-name').value.trim(),
        preferred: options.kind === 'voices' && $('capture-preferred').checked,
        slot: options.kind === 'voices' ? $('capture-assign').value : ''
      });
      publishLibrary(result.library);
      message('Saved ' + result.file);
    } catch (error) {
      message(errorText(error), true);
    } finally {
      setControls(false);
      draw();
    }
  }

  function updateKind() {
    stopPreview();
    const kind = $('capture-kind').value;
    $('capture-assignment').hidden = kind !== 'voices';
    $('capture-preference').hidden = kind !== 'voices';
    $('capture-destination').textContent = folders[kind] || '';
    draw();
  }

  for (const button of document.querySelectorAll('[data-capture-kind]')) {
    button.addEventListener('click', () => {
      document.querySelectorAll('audio').forEach(player => player.pause());
      $('capture-kind').value = button.dataset.captureKind;
      dialog.showModal();
      updateKind();
    });
  }
  $('capture-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (recording) release(recording);
    stopPreview();
    setControls(false);
    if ($('capture-edit').hidden) {
      $('capture-clock').textContent = '0.0 s';
      message('');
    }
  });
  $('capture-start').addEventListener('click', start);
  $('capture-stop').addEventListener('click', stop);
  $('capture-preview').addEventListener('click', () => playSelection(false).catch(error => message(errorText(error), true)));
  $('capture-processed').addEventListener('click', () => playSelection(true).catch(error => message(errorText(error), true)));
  $('capture-kind').addEventListener('change', updateKind);
  window.addEventListener('speaker-folders', event => { folders = event.detail; updateKind(); });
  $('capture-save').addEventListener('click', save);
  for (const id of ['capture-from', 'capture-to', 'capture-gain', 'capture-denoise']) $(id).addEventListener('input', () => {
    stopPreview();
    draw();
  });
  autoTrim.addEventListener('change', () => {
    const seconds = Math.max(0, Math.min(maximum, autoTrim.valueAsNumber || 0));
    autoTrim.value = seconds;
    try { localStorage.setItem(trimPreference, String(seconds)); } catch {}
    if (!$('capture-edit').hidden) {
      stopPreview();
      applyDefaultTrim();
    }
  });

  $('capture-reset-trim').addEventListener('click', () => {
    if (!buffer) return;
    stopPreview();
    $('capture-from').value = '0.00';
    $('capture-to').value = $('capture-to').max;
    draw();
  });

  function moveTrim(event) {
    if (!trimEdge || !buffer) return;
    const bounds = canvas.getBoundingClientRect();
    const point = ((event.clientX - bounds.left) / bounds.width) * buffer.duration;
    const from = $('capture-from');
    const to = $('capture-to');
    const minimum = minimumLength();
    if (trimEdge === 'start') {
      const upper = Math.max(0, Math.floor((to.valueAsNumber - minimum + 1e-9) * 100) / 100);
      from.value = Math.max(0, Math.min(upper, point)).toFixed(2);
    } else {
      const lower = Math.ceil((from.valueAsNumber + minimum - 1e-9) * 100) / 100;
      to.value = Math.min(Number(to.max), Math.max(lower, point)).toFixed(2);
    }
    draw();
  }

  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !buffer || !range()) return;
    const bounds = canvas.getBoundingClientRect();
    const point = ((event.clientX - bounds.left) / bounds.width) * buffer.duration;
    trimEdge = Math.abs(point - $('capture-from').valueAsNumber) <= Math.abs(point - $('capture-to').valueAsNumber)
      ? 'start' : 'end';
    canvas.setPointerCapture(event.pointerId);
    stopPreview();
    moveTrim(event);
  });
  canvas.addEventListener('pointermove', moveTrim);
  canvas.addEventListener('lostpointercapture', () => { trimEdge = null; });

  window.addEventListener('resize', draw);
  window.addEventListener('speaker-mode', event => { mode = event.detail; });
})();
