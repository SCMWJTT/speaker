(() => {
  const $ = id => document.getElementById(id);
  const dialog = $('capture-dialog');
  const canvas = $('capture-waveform');
  const maximum = 120;
  let cycle = 0;
  let recorder;
  let stream;
  let timer;
  let captureStarted = 0;
  let buffer;
  let peaks;
  let context;
  let preview;
  let previewRequest = 0;
  let folders = {};
  let mode = 'narration';
  let stopping = false;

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
    $('capture-preview').disabled = !selected;
    const minimum = $('capture-kind').value === 'voices' ? 1 : 0.05;
    $('capture-processed').disabled = !selected || selected[1] - selected[0] < buffer.sampleRate * minimum;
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
    draw();
  }

  function endTracks() {
    clearInterval(timer);
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
  }

  function stop() {
    if (!recorder || stopping) return;
    stopping = true;
    setControls(false, true);
    message('Preparing the recording…');
    if (recorder.state !== 'inactive') recorder.stop();
    else endTracks();
  }

  async function start() {
    const current = ++cycle;
    setControls(false, true);
    stopPreview();
    // Keep the screen track alive for Electron's capture session. The recorder gets audio tracks only.
    try {
      const capture = await navigator.mediaDevices.getDisplayMedia({
        audio: true, video: { width: { ideal: 320 }, height: { ideal: 180 }, frameRate: { ideal: 1 } }
      });
      if (current !== cycle || !dialog.open) {
        capture.getTracks().forEach(track => track.stop());
        return;
      }
      stream = capture;
      const tracks = capture.getAudioTracks();
      if (!tracks.length) throw new Error('Windows did not provide system audio.');
      const chunks = [];
      recorder = new MediaRecorder(new MediaStream(tracks), { mimeType: 'audio/webm;codecs=opus' });
      recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
      recorder.addEventListener('error', event => {
        if (current !== cycle) return;
        endTracks();
        recorder = null;
        setControls(false);
        message(event.error?.message || 'Recording failed.', true);
      });
      recorder.addEventListener('stop', async () => {
        if (current !== cycle || !dialog.open) return;
        recorder = null;
        endTracks();
        try {
          if (!chunks.length) throw new Error('No audio was captured.');
          context ||= new AudioContext({ sampleRate: 48000 });
          const data = await new Blob(chunks, { type: 'audio/webm;codecs=opus' }).arrayBuffer();
          const decoded = await context.decodeAudioData(data);
          if (current === cycle && dialog.open) showRecording(decoded);
        } catch (error) {
          if (current === cycle) message(errorText(error), true);
        } finally {
          if (current === cycle) setControls(false);
        }
      });
      for (const track of capture.getTracks()) track.addEventListener('ended', stop, { once: true });
      stopping = false;
      recorder.start(250);
      captureStarted = performance.now();
      $('capture-edit').hidden = true;
      $('capture-clock').textContent = '0.0 s';
      setControls(true);
      message('Recording system audio…');
      timer = setInterval(() => {
        const elapsed = (performance.now() - captureStarted) / 1000;
        $('capture-clock').textContent = elapsed.toFixed(1) + ' s';
        if (elapsed >= maximum) stop();
      }, 100);
    } catch (error) {
      endTracks();
      if (current === cycle && dialog.open) {
        setControls(false);
        message('Could not start system-audio capture. ' + errorText(error), true);
      }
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
    cycle++;
    if (recorder?.state === 'recording') recorder.stop();
    recorder = null;
    endTracks();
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
  window.addEventListener('resize', draw);
  window.addEventListener('speaker-mode', event => { mode = event.detail; });
})();
