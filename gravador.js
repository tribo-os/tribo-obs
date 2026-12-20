import {parentOrigin, postToParent} from '/paje-ui/js/core/TriboOrigin.js';

const get = id => document.getElementById(id);
const fields = ['kind', 'source', 'audio', 'camera', 'position', 'format'];
const pending = new Map();
let scenes = [], current = null, draft = null, sources = [], sequence = 0;
let busy = true, ready = false, status = {state: 'idle'}, notice = '';
let unavailable = 'FFmpeg ou acesso à sessão Xorg indisponível.';
let previewVisible = true, previewRevision = 0, previewPending = false, previewError = '';

window.addEventListener('message', ({source, origin, data}) => {
  if (source !== parent || origin !== parentOrigin() || data?.type !== 'tribo:record-reply') return;
  pending.get(data.id)?.(data);
});

function ask(action, value) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('O desktop não respondeu.'));
    }, action === 'selectRegion' ? 180000 : 15000);
    pending.set(id, ({result, error}) => {
      clearTimeout(timer);
      pending.delete(id);
      if (error) reject(Error(error));
      else resolve(result);
    });
    postToParent({type: 'tribo:record', id, action, value});
  });
}

function selectOptions(id, values, value) {
  const select = get(id);
  select.replaceChildren(...values.map(option => new Option(option.label, option.value)));
  if (value && !values.some(option => option.value === value)) {
    const missing = new Option('Fonte salva indisponível', value);
    missing.disabled = true;
    select.append(missing);
  }
  select.value = value || '';
}

function applyDevices(config) {
  for (const [id, off, empty] of [
    ['audio', 'Sem áudio', 'Sem áudio · nenhuma entrada disponível'],
    ['camera', 'Sem câmera', 'Sem câmera · nenhum dispositivo disponível']
  ]) {
    const labels = id === 'audio' ? config.audioInputs : config.cameraInputs;
    const items = labels?.length ? labels : config[id].map((device, index) =>
      ({value: device, label: (id === 'audio' ? 'Entrada de áudio ' : 'Câmera do sistema ') + (index + 1)}));
    selectOptions(id, [{value: '', label: items.length ? off : empty}, ...items], draft?.[id]);
  }
}

function renderSources() {
  selectOptions('source', [{label: sources.length ? 'Escolher janela' : 'Abra uma janela no desktop', value: ''}, ...sources],
    draft?.source);
}

function defaults(scene) {
  return {source: '', audio: '', camera: '', position: 'right', format: 'source',
    volume: 100, region: null, kind: 'window', ...scene};
}

function choose(scene) {
  current = scene?.name ?? null;
  draft = scene ? defaults(scene) : null;
  const options = scenes.map(item => {
    const button = document.createElement('button');
    button.textContent = item.name;
    button.type = 'button';
    button.setAttribute('aria-pressed', String(item.name === current));
    button.onclick = () => choose(item);
    return button;
  });
  get('scenes').replaceChildren(...options);
  for (const key of fields.filter(key => !['source', 'audio', 'camera'].includes(key))) {
    get(key).value = draft?.[key] || (key === 'kind' ? 'desktop' : 'source');
  }
  for (const key of ['audio', 'camera']) {
    const select = get(key);
    select.querySelector('option:disabled')?.remove();
    const value = draft?.[key] || '';
    if (value && ![...select.options].some(option => option.value === value)) {
      const missing = new Option('Fonte salva indisponível', value);
      missing.disabled = true;
      select.append(missing);
    }
    select.value = value;
  }
  get('volume').value = draft?.volume ?? 100;
  renderSources();
  clearPreview();
  render();
}

function clearPreview() {
  previewRevision += 1;
  previewError = '';
  get('preview').hidden = true;
  get('preview').removeAttribute('src');
}

function validSource() {
  if (!draft) return false;
  if (draft.kind === 'window') return sources.some(source => source.value === draft.source);
  return draft.kind === 'desktop' || Boolean(draft.region);
}

function validDevices() {
  return ['audio', 'camera'].every(id => [...get(id).options].some(option =>
    !option.disabled && option.value === draft?.[id]));
}

function render() {
  const running = ['recording', 'finishing'].includes(status.state);
  const editing = Boolean(draft) && !busy && !running;
  get('settings').disabled = !editing;
  get('mixer').disabled = !editing;
  get('format').disabled = !editing;
  get('add').disabled = busy || running;
  get('remove').disabled = !editing;
  get('save').disabled = !editing;
  get('devices').disabled = busy || running;
  for (const button of get('scenes').querySelectorAll('button')) button.disabled = busy || running;
  get('toggle-preview').textContent = previewVisible ? 'Ocultar prévia' : 'Visualizar fonte';
  get('toggle-preview').setAttribute('aria-pressed', String(previewVisible));
  get('start').disabled = !editing || !ready || !validSource() || !validDevices();
  get('start').hidden = running;
  get('stop').hidden = !running;
  get('stop').disabled = busy || status.state === 'finishing';
  get('window-source').hidden = draft?.kind !== 'window';
  get('region-source').hidden = draft?.kind !== 'region';
  get('region-size').textContent = draft?.region ? draft.region.width + ' × ' + draft.region.height : '';
  get('camera-position').hidden = !draft?.camera;
  get('camera-frame').hidden = !draft?.camera || get('preview').hidden;
  get('camera-frame').dataset.position = draft?.position || 'right';
  get('audio-volume').hidden = !draft?.audio;
  get('volume-text').textContent = (draft?.volume ?? 100) + '%';
  get('preview-empty').hidden = !get('preview').hidden;
  get('preview-empty').textContent = !previewVisible ? 'Prévia oculta.'
    : !draft ? 'Crie uma cena para selecionar suas fontes.'
    : running ? 'Gravando a fonte selecionada.'
    : !validSource() ? 'Selecione a fonte da cena.'
    : previewError || (!ready ? unavailable : 'Carregando a prévia…');
  get('preview-label').textContent = draft?.name || '';
  get('status').dataset.state = status.state;
  const states = {
    idle: !ready ? unavailable : 'Pronto para gravar.',
    recording: 'Gravando…',
    finishing: 'Salvando no Saci…',
    saved: 'Gravação salva.',
    error: status.detail
  };
  get('status').textContent = notice || states[status.state] || '';
  get('output').textContent = status.path ? 'Workspace/' + status.path
    : status.recovery ? 'Arquivos temporários em Workspace/' + status.recovery : '';
}

async function action(task) {
  if (busy) return;
  busy = true;
  notice = '';
  render();
  try {
    await task();
  } catch (failure) {
    notice = failure.message;
  } finally {
    busy = false;
    render();
  }
}

async function updateConfig() {
  const config = await ask('config');
  ready = config.ready;
  unavailable = config.reason || unavailable;
  applyDevices(config);
  return config;
}

get('add').onclick = () => {
  get('name').value = '';
  get('new-scene').showModal();
  get('name').focus();
};
get('cancel-scene').onclick = () => get('new-scene').close();
get('create').onsubmit = event => {
  event.preventDefault();
  const input = get('name'), name = input.value.trim();
  input.setCustomValidity(!name ? 'Informe o nome da cena.' : scenes.some(scene => scene.name === name) ? 'Já existe uma cena com esse nome.' : '');
  if (!input.reportValidity()) return;
  get('new-scene').close();
  action(async () => {
    const scene = defaults({name, kind: 'desktop'});
    await ask('save', scene);
    scenes = [...scenes, scene];
    choose(scene);
  });
};
get('name').oninput = () => get('name').setCustomValidity('');
get('save').onclick = () => action(async () => {
  await ask('save', draft);
  scenes = scenes.map(scene => scene.name === current ? {...draft} : scene);
  status = {state: 'idle'};
  notice = 'Cena salva.';
});
get('remove').onclick = () => action(async () => {
  await ask('remove', draft);
  scenes = scenes.filter(scene => scene.name !== current);
  choose(scenes[0]);
});
get('devices').onclick = () => action(async () => { await updateConfig(); });
for (const key of fields) {
  get(key).onchange = () => {
    if (!draft) return;
    draft[key] = get(key).value;
    if (['kind', 'source', 'format'].includes(key)) clearPreview();
    render();
  };
}
get('volume').oninput = () => {
  if (!draft) return;
  draft.volume = Number(get('volume').value);
  get('volume-text').textContent = draft.volume + '%';
};
get('region').onclick = () => action(async () => {
  const selection = await ask('selectRegion');
  if (selection) {
    draft.region = selection;
    clearPreview();
  }
});
get('toggle-preview').onclick = () => {
  previewVisible = !previewVisible;
  clearPreview();
  render();
  void refreshPreview();
};

async function refreshPreview() {
  if (previewPending || busy || document.hidden || !previewVisible || !ready || !validSource()
      || ['recording', 'finishing'].includes(status.state) || get('new-scene').open) return;
  const revision = previewRevision;
  previewPending = true;
  try {
    const {jpeg} = await ask('preview', draft);
    if (revision !== previewRevision || busy) return;
    get('preview').src = 'data:image/jpeg;base64,' + jpeg;
    get('preview').hidden = false;
    previewError = '';
  } catch (error) {
    if (revision !== previewRevision || busy) return;
    get('preview').hidden = true;
    previewError = error.message;
  } finally {
    previewPending = false;
    if (revision === previewRevision && !busy) render();
  }
}
get('start').onclick = () => action(async () => {
  clearPreview();
  status = await ask('start', draft);
});
get('stop').onclick = () => action(async () => { status = await ask('stop'); });

async function refresh() {
  if (busy || document.hidden || get('new-scene').open) return;
  try {
    if (['recording', 'finishing'].includes(status.state)) {
      const next = await ask('status');
      if (!busy) status = next;
    } else {
      const next = await ask('sources');
      if (!busy && JSON.stringify(sources) !== JSON.stringify(next)) {
        sources = next;
        renderSources();
      }
    }
    if (!busy) render();
  } catch (failure) {
    if (!busy) get('status').textContent = failure.message;
  }
}

try {
  const config = await updateConfig();
  scenes = config.scenes;
  sources = await ask('sources');
  status = await ask('status');
  busy = false;
  choose(scenes[0]);
  void refreshPreview();
  setInterval(refresh, 1300);
  setInterval(refreshPreview, 850);
} catch (failure) {
  get('status').textContent = failure.message;
}
