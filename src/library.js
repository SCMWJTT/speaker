(() => {
  const lists = [...document.querySelectorAll('.asset-list')];
  const dialog = document.getElementById('rename-audio');
  const name = document.getElementById('rename-name');
  const renameError = document.getElementById('rename-error');
  let items = new Map();
  let renaming;
  let pending = false;

  function button(action, label, title) {
    const node = document.createElement('button');
    node.className = 'quiet asset-action';
    node.type = 'button';
    node.dataset.assetAction = action;
    node.textContent = label;
    node.title = title;
    node.setAttribute('aria-label', title);
    return node;
  }

  function showList(id, files, empty) {
    const list = document.getElementById(id + '-list');
    document.getElementById(id + '-count').textContent = files.length;
    list.replaceChildren();
    if (!files.length) {
      const hint = document.createElement('p');
      hint.className = 'hint library-empty';
      hint.textContent = empty;
      list.append(hint);
    }
    for (const file of files) {
      const row = document.createElement('div');
      row.className = 'asset-row';
      row.dataset.asset = file.id;
      const label = document.createElement('span');
      label.className = 'asset-name';
      label.textContent = file.relative;
      label.title = file.relative;
      const preview = button('preview', '▶', 'Preview ' + file.name);
      const rename = button('rename', 'Rename', 'Rename ' + file.name);
      row.append(preview, label);
      if (file.kind === 'voices') {
        const favorite = button('preferred', file.preferred ? '★' : '☆',
          file.preferred ? 'Remove from Preferred' : 'Add to Preferred');
        favorite.setAttribute('aria-pressed', file.preferred);
        row.append(favorite);
      }
      if (file.kind === 'effects') {
        row.draggable = true;
        row.addEventListener('dragstart', event => {
          event.dataTransfer.effectAllowed = 'copy';
          event.dataTransfer.setData(window.speakerTimeline.mediaType, file.id);
        });
        row.append(button('add', '+', 'Add ' + file.name + ' to the timeline'));
      }
      row.append(rename);
      list.append(row);
    }
  }

  function update(state) {
    items = new Map([...state.voices, ...state.effects].map(item => [item.id, item]));
    showList('preferred', state.voices.filter(item => item.preferred), 'Star a voice to make it available in the speaker dropdowns.');
    showList('other', state.voices.filter(item => !item.preferred), state.folderErrors?.voices || 'No other audio files in this folder.');
    showList('effects', state.effects, state.folderErrors?.effects || 'Capture a sound effect or add an audio file to this folder.');
  }

  function paintPlayback() {
    for (const preview of document.querySelectorAll('[data-asset-action="preview"]')) {
      const item = items.get(preview.closest('[data-asset]').dataset.asset);
      const playing = !referencePlayer.paused && referencePlayer.src === item?.url;
      preview.textContent = playing ? 'Ⅱ' : '▶';
      preview.setAttribute('aria-label', (playing ? 'Pause ' : 'Preview ') + item.name);
    }
  }

  async function refresh() {
    if (pending) return;
    pending = true;
    try { publishLibrary(await api.readLibrary()); }
    catch (error) { status(errorText(error), true); }
    finally { pending = false; }
  }

  async function onAssetClick(event) {
    const control = event.target.closest('[data-asset-action]');
    if (!control || pending) return;
    const item = items.get(control.closest('[data-asset]').dataset.asset);
    if (!item) return;
    try {
      switch (control.dataset.assetAction) {
        case 'preview':
          await toggleReferenceAudio(item);
          break;
        case 'preferred':
          pending = true;
          publishLibrary(await api.preferReference(item.id, !item.preferred));
          document.querySelector('[data-asset="' + item.id + '"] [data-asset-action="preferred"]')?.focus();
          break;
        case 'add':
          await window.speakerTimeline.addEffect(item.id);
          break;
        case 'rename':
          renaming = item;
          name.value = item.name;
          renameError.textContent = '';
          dialog.showModal();
          name.focus();
          const dot = item.name.lastIndexOf('.');
          name.setSelectionRange(0, dot > 0 ? dot : item.name.length);
          break;
      }
    } catch (error) { status(errorText(error), true); }
    finally { pending = false; }
  }

  document.getElementById('rename-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!renaming || pending) return;
    pending = true;
    const submit = document.getElementById('rename-submit');
    submit.disabled = true;
    renameError.textContent = '';
    try {
      referencePlayer.pause();
      referencePlayer.removeAttribute('src');
      referencePlayer.load();
      publishLibrary(await api.renameAudio(renaming.id, name.value));
      dialog.close();
      status('Audio file renamed.');
    } catch (error) { renameError.textContent = errorText(error); }
    finally { submit.disabled = false; pending = false; }
  });

  for (const list of lists) list.addEventListener('click', onAssetClick);
  for (const control of document.querySelectorAll('[data-audio-folder]')) {
    control.addEventListener('click', async () => {
      try { await api.openAudioFolder(control.dataset.audioFolder); }
      catch (error) { status(errorText(error), true); }
    });
  }
  for (const refreshButton of document.querySelectorAll('[data-refresh-library]')) refreshButton.addEventListener('click', refresh);
  document.getElementById('rename-cancel').addEventListener('click', () => dialog.close());
  for (const event of ['play', 'pause', 'ended']) referencePlayer.addEventListener(event, paintPlayback);
  window.addEventListener('speaker-library', event => update(event.detail));
  window.addEventListener('speaker-view', event => {
    if (event.detail === 'references' || event.detail === 'effects') void refresh();
  });
})();
