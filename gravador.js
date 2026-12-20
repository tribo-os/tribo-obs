import {parentOrigin, postToParent} from '/paje-ui/js/core/TriboOrigin.js';

const get = id => document.getElementById(id);
const pending = new Map();
const client = crypto.randomUUID();
const layerTypes = {desktop: 'Desktop', window: 'Janela do sistema', frame: 'Aplicativo do Tribo', crop: 'Recorte de janela',
  region: 'Área da tela', camera: 'Câmera'};
let scenes = [], draft = null, sources = [], devices = {audio: [], camera: []};
let selected = null, sequence = 0, busy = true, ready = false, dragging = false;
let status = {state: 'idle'}, notice = '', revision = 0, previewPending = false;
let canCaptureFrame = false, canChooseCrop = false;
const frameRequirement = 'O Terminal e a Loja são quadros do Firefox. O quiosque instalado precisa do módulo que captura esses quadros. Atualizar o Gravador na Loja ou pressionar F5 não instala esse módulo.';
let unavailable = 'FFmpeg ou acesso à sessão Xorg indisponível.';
let bridge = 'unknown', legacyCursor = 0, desktopNotice = '';
const desktopUpdate = 'Na Loja, abra Tribo Desktop, atualize para 1.0.23 e use Recarregar desktop.';
const oldAction = error => error?.code === 'unsupported-recorder-action' || /^ação inválida[.!]?$/i.test(error?.message || '');
const connected = new Map();
const images = new Map();
const previewErrors = new Map();

window.addEventListener('message', ({source, origin, data}) => {
  if (source !== parent || origin !== parentOrigin() || data?.type !== 'tribo:record-reply') return;
  pending.get(data.id)?.(data);
});

function ask(action, value) {
  return new Promise((resolve, reject) => {
    const id = client + ':' + ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('O desktop não respondeu.'));
    }, ['selectRegion', 'connectWindow', 'chooseCrop'].includes(action) ? 180000 : 15000);
    pending.set(id, ({result, error, code}) => {
      clearTimeout(timer);
      pending.delete(id);
      if (error) reject(Object.assign(Error(error), {code}));
      else resolve(result);
    });
    postToParent({type: 'tribo:record', id, action, value});
  });
}

async function negotiate(info) {
  if (info.bridgeVersion >= 3) return 'batch';
  for (const [mode, action, value] of [
    ['batch', 'previewLayers', []],
    ['layers', 'previewLayer', {kind: 'camera', source: ''}],
  ]) {
    try {
      await ask(action, value);
      return mode;
    } catch (error) {
      if (!oldAction(error)) throw error;
    }
  }
  return 'legacy';
}

function legacySource(layer) {
  return {kind: layer.kind === 'crop' ? 'window' : layer.kind, source: layer.source,
    region: layer.region, format: 'source'};
}

function legacyScene() {
  const layer = draft.layers[0];
  if (draft.layers.length !== 1 || !['desktop', 'region', 'crop'].includes(layer?.kind)) {
    throw Error('A versão ativa do desktop grava uma fonte de tela por vez. ' + desktopUpdate);
  }
  return {name: draft.name, audio: draft.audio, volume: draft.volume,
    ...legacySource(layer), format: draft.format};
}

async function getPreview(layers) {
  if (bridge === 'batch') return ask('previewLayers', layers);
  const candidates = bridge === 'legacy' ? layers.filter(layer => ['desktop', 'region', 'crop'].includes(layer.kind))
    : layers.filter(layer => layer.kind !== 'frame');
  const layer = candidates[legacyCursor++ % Math.max(1, candidates.length)];
  const frames = {}, errors = {};
  if (!layer) return {frames, errors};
  try {
    const frame = bridge === 'legacy' ? await ask('preview', legacySource(layer)) : await ask('previewLayer', layer);
    if (frame?.jpeg) frames[layer.id] = frame.jpeg;
    errors[layer.id] = '';
  } catch (error) {
    errors[layer.id] = oldAction(error) ? desktopUpdate : error.message;
  }
  return {frames, errors};
}

function element(tag, value) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  return node;
}

function options(select, entries, current = '') {
  select.replaceChildren(...entries.map(({value, label}) => new Option(label, value)));
  if (current && !entries.some(entry => entry.value === current)) {
    const unavailable = new Option('Fonte indisponível', current);
    unavailable.disabled = true;
    select.append(unavailable);
  }
  select.value = current;
}

function makeLayer(kind = 'desktop', settings = {}) {
  const full = kind === 'desktop' || kind === 'crop' || kind === 'region';
  return {id: crypto.randomUUID().replaceAll('-', ''), kind, source: '', region: null,
    left: full ? 0 : 695, top: full ? 0 : 625, w: full ? 1000 : 280, h: full ? 1000 : 345,
    preview: true, ...settings};
}

function migrate(scene) {
  const result = {...scene, format: scene.format === 'portrait' ? 'portrait' : 'landscape'};
  if (scene.layers) return structuredClone(result);
  const kind = scene.kind === 'window' ? 'crop' : scene.kind || 'desktop';
  const layers = [makeLayer(kind, {source: scene.source || '', region: scene.region ?? null})];
  if (scene.camera) layers.push(makeLayer('camera', {source: scene.camera, left: scene.position === 'left' ? 25 : 695}));
  return {...result, layers};
}

function resetPreview() {
  revision += 1;
  selected = null;
  images.clear();
  previewErrors.clear();
  connected.clear();
  if (bridge !== 'legacy') void ask('resetPreview').catch(() => {});
}

function choose(scene) {
  resetPreview();
  draft = scene ? migrate(scene) : null;
  get('format').value = draft?.format || 'landscape';
  options(get('audio'), [{value: '', label: 'Sem áudio'}, ...devices.audio], draft?.audio);
  get('volume').value = draft?.volume ?? 100;
  drawScenes();
  drawLayers();
  render();
}

function drawScenes() {
  get('scenes').replaceChildren(...scenes.map(scene => {
    const button = element('button', scene.name);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(scene.name === draft?.name));
    button.onclick = () => choose(scene);
    return button;
  }));
}

function isRunning() {
  return ['recording', 'finishing'].includes(status.state);
}

function selectLayer(layer) {
  selected = layer.id;
  if (bridge !== 'legacy') void ask('markRegion', layer.kind === 'region' ? layer.region : null).catch(() => {});
  for (const node of document.querySelectorAll('[data-layer]')) {
    node.classList.toggle('is-selected', node.dataset.layer === selected);
  }
  updateOrder();
}

function release(layer) {
  revision += 1;
  images.delete(layer.id);
  previewErrors.delete(layer.id);
  connected.delete(layer.id);
  if (bridge !== 'legacy') void ask('disconnectLayer', layer.id).catch(() => {});
}

function configure(layer, slot) {
  const button = element('button');
  button.type = 'button';
  if (layer.kind === 'desktop') {
    slot.textContent = 'Área de trabalho';
  } else if (layer.kind === 'crop' || layer.kind === 'frame' || layer.kind === 'camera') {
    const select = element('select');
    const titles = {crop: 'Janela para recortar', frame: 'Aplicativo do Tribo', camera: 'Dispositivo de câmera'};
    select.setAttribute('aria-label', titles[layer.kind]);
    const items = layer.kind === 'crop' ? sources : layer.kind === 'frame'
      ? sources.filter(source => !source.native) : devices.camera;
    const empty = items.length ? 'Selecionar…' : layer.kind === 'camera'
      ? 'Nenhuma câmera disponível' : 'Abra uma janela no Tribo Desktop';
    options(select, [{value: '', label: empty}, ...items], layer.source);
    select.onfocus = () => selectLayer(layer);
    select.onchange = () => {
      release(layer);
      layer.source = select.value;
      selectLayer(layer);
      drawLayers();
      render();
    };
    slot.append(select);
    if (layer.kind === 'frame' && !canCaptureFrame) {
      const detail = element('small', frameRequirement);
      detail.className = 'source-detail';
      slot.append(detail);
    }
    if (layer.kind === 'crop' && canChooseCrop) {
      button.textContent = 'Selecionar no desktop…';
      button.onclick = () => action(async () => {
        const chosen = await ask('chooseCrop');
        if (!chosen) return;
        release(layer);
        layer.source = chosen.value;
        sources = await ask('sources');
        selectLayer(layer);
        drawLayers();
      });
      slot.append(button);
    }
    if (layer.kind === 'camera' && layer.source === 'browser' && !connected.has(layer.id)) {
      button.textContent = 'Ligar câmera';
      button.onclick = () => action(async () => {
        if (bridge === 'legacy') throw Error(desktopUpdate);
        const camera = await ask('connectCamera', layer.id);
        if (camera) connected.set(layer.id, camera.label);
        drawLayers();
      });
      slot.append(button);
    }
  } else if (layer.kind === 'region') {
    button.textContent = layer.region ? layer.region.width + ' × ' + layer.region.height : 'Selecionar área…';
    button.onclick = () => action(async () => {
      const area = await ask('selectRegion');
      if (!area) return;
      layer.region = area;
      revision += 1;
      images.delete(layer.id);
      selectLayer(layer);
      drawLayers();
    });
    slot.append(button);
  } else {
    button.textContent = connected.get(layer.id) || 'Conectar janela…';
    button.title = 'Escolher janela no Firefox';
    button.onclick = () => action(async () => {
      if (bridge === 'legacy') throw Error(desktopUpdate);
      const result = await ask('connectWindow', layer.id);
      if (!result) return;
      connected.set(layer.id, result.label);
      layer.source = result.label.slice(0, 160);
      drawLayers();
    });
    slot.append(button);
  }
}

function drawLayers() {
  const layers = draft?.layers || [];
  get('layers').replaceChildren(...layers.map(layer => {
    const row = element('div');
    row.className = 'source-columns source-row';
    row.dataset.layer = layer.id;
    row.classList.toggle('is-selected', layer.id === selected);
    const kind = element('select');
    kind.setAttribute('aria-label', 'Tipo de captura');
    options(kind, Object.entries(layerTypes).map(([value, label]) => ({value, label})), layer.kind);
    kind.onchange = () => {
      release(layer);
      Object.assign(layer, {kind: kind.value, source: '', region: null});
      selectLayer(layer);
      drawLayers();
      render();
    };
    const slot = element('div');
    slot.className = 'source-slot';
    configure(layer, slot);
    const eye = element('button');
    eye.type = 'button';
    eye.className = 'source-eye';
    eye.setAttribute('aria-pressed', String(layer.preview));
    eye.title = layer.preview ? 'Ocultar esta fonte na prévia' : 'Visualizar esta fonte na prévia';
    eye.setAttribute('aria-label', eye.title);
    eye.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 12s3-6 10-6 10 6 10 6-3 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>' +
      (layer.preview ? '' : '<path d="m3 3 18 18"/>') + '</svg>';
    eye.onclick = () => {
      layer.preview = !layer.preview;
      selectLayer(layer);
      drawLayers();
    };
    const remove = element('button', '×');
    remove.type = 'button';
    remove.title = 'Remover fonte';
    remove.setAttribute('aria-label', remove.title);
    remove.onclick = () => {
      release(layer);
      draft.layers = draft.layers.filter(item => item !== layer);
      if (selected === layer.id) {
        selected = null;
        if (bridge !== 'legacy') void ask('markRegion', null).catch(() => {});
      }
      drawLayers();
      render();
    };
    row.onfocusin = () => selectLayer(layer);
    row.append(kind, slot, eye, remove);
    return row;
  }));
  get('stage-empty').hidden = layers.some(layer => layer.preview);
  drawStage();
}

function place(node, layer) {
  for (const [style, key] of [['left', 'left'], ['top', 'top'], ['width', 'w'], ['height', 'h']]) {
    node.style[style] = layer[key] / 10 + '%';
  }
}

const handles = {
  n: 'topo', ne: 'canto superior direito', e: 'direita', se: 'canto inferior direito',
  s: 'base', sw: 'canto inferior esquerdo', w: 'esquerda', nw: 'canto superior esquerdo'
};

function resizeLayer(layer, start, edge, dx, dy) {
  const clamp = (value, low, high) => Math.max(low, Math.min(high, Math.round(value)));
  const right = start.left + start.w, bottom = start.top + start.h;
  if (edge.includes('w')) {
    layer.left = clamp(start.left + dx, 0, right - 20);
    layer.w = right - layer.left;
  }
  if (edge.includes('e')) layer.w = clamp(start.w + dx, 20, 1000 - start.left);
  if (edge.includes('n')) {
    layer.top = clamp(start.top + dy, 0, bottom - 20);
    layer.h = bottom - layer.top;
  }
  if (edge.includes('s')) layer.h = clamp(start.h + dy, 20, 1000 - start.top);
}

function startDrag(event, layer, node, edge = '') {
  if (event.button !== 0 || busy || isRunning()) return;
  event.preventDefault();
  selectLayer(layer);
  const stage = get('stage').getBoundingClientRect();
  const start = {x: event.clientX, y: event.clientY, ...layer};
  const handle = event.currentTarget;
  const pointer = event.pointerId;
  const clamp = (value, low, high) => Math.max(low, Math.min(high, Math.round(value)));
  dragging = true;
  handle.setPointerCapture(pointer);
  const move = e => {
    if (e.pointerId !== pointer) return;
    const dx = (e.clientX - start.x) * 1000 / stage.width;
    const dy = (e.clientY - start.y) * 1000 / stage.height;
    if (edge) {
      resizeLayer(layer, start, edge, dx, dy);
    } else {
      layer.left = clamp(start.left + dx, 0, 1000 - layer.w);
      layer.top = clamp(start.top + dy, 0, 1000 - layer.h);
    }
    place(node, layer);
  };
  const finish = e => {
    if (e.pointerId !== pointer) return;
    dragging = false;
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('lostpointercapture', finish);
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('lostpointercapture', finish);
}

function drawStage() {
  if (dragging) return;
  const stage = get('stage');
  stage.dataset.format = draft?.format || 'landscape';
  stage.replaceChildren(get('stage-empty'), ...(draft?.layers || []).filter(layer => layer.preview).map(layer => {
    const item = element('div');
    item.className = 'stage-layer';
    item.dataset.layer = layer.id;
    item.classList.toggle('is-selected', selected === layer.id);
    const image = images.get(layer.id);
    if (image) {
      const picture = element('img');
      picture.src = 'data:image/jpeg;base64,' + image;
      picture.alt = '';
      picture.draggable = false;
      item.append(picture);
    }
    const source = sources.find(item => item.value === layer.source);
    const title = element('span', connected.get(layer.id) || source?.label || layerTypes[layer.kind]);
    const error = previewErrors.get(layer.id) ||
      (layer.kind === 'frame' && !canCaptureFrame ? frameRequirement : '');
    if (!image && !error) {
      const waiting = element('span', validLayer(layer) ? 'Aguardando imagem…' : 'Selecione a fonte.');
      waiting.className = 'layer-waiting';
      item.append(waiting);
    }
    if (error) {
      item.title = error;
      const warning = element('span', error);
      warning.className = 'layer-warning';
      item.append(warning);
    }
    title.className = 'layer-tag';
    item.append(title);
    for (const [edge, label] of Object.entries(handles)) {
      const handle = element('button');
      handle.type = 'button';
      handle.className = 'layer-resize';
      handle.dataset.edge = edge;
      handle.setAttribute('aria-label', 'Redimensionar ' + layerTypes[layer.kind] + ' pelo ' + label);
      handle.onpointerdown = event => {
        event.stopPropagation();
        startDrag(event, layer, item, edge);
      };
      handle.onfocus = () => selectLayer(layer);
      handle.onkeydown = event => {
        if (busy || isRunning()) return;
        const step = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[event.key];
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        const amount = event.shiftKey ? 25 : 5;
        resizeLayer(layer, {...layer}, edge, step[0] * amount, step[1] * amount);
        place(item, layer);
      };
      item.append(handle);
    }
    item.onpointerdown = event => startDrag(event, layer, item);
    place(item, layer);
    return item;
  }));
}

function updateOrder() {
  const index = draft?.layers.findIndex(layer => layer.id === selected) ?? -1;
  get('layer-back').disabled = busy || isRunning() || index < 1;
  get('layer-front').disabled = busy || isRunning() || index < 0 || index >= draft.layers.length - 1;
}

function reorder(step) {
  const index = draft.layers.findIndex(layer => layer.id === selected);
  const next = index + step;
  if (index < 0 || next < 0 || next >= draft.layers.length) return;
  const [layer] = draft.layers.splice(index, 1);
  draft.layers.splice(next, 0, layer);
  drawLayers();
  updateOrder();
}

function validLayer(layer) {
  if (layer.kind === 'region') return Boolean(layer.region);
  if (layer.kind === 'crop') return sources.some(item => item.value === layer.source);
  if (layer.kind === 'window') return connected.has(layer.id);
  if (layer.kind === 'frame') return canCaptureFrame && sources.some(item => item.value === layer.source && !item.native);
  if (layer.kind === 'camera') return devices.camera.some(item => item.value === layer.source);
  return layer.kind === 'desktop';
}

function render() {
  const edit = !busy && !isRunning() && Boolean(draft);
  for (const id of ['settings', 'mixer', 'format', 'remove', 'save']) get(id).disabled = !edit;
  for (const node of get('scenes').querySelectorAll('button')) node.disabled = busy || isRunning();
  get('add').disabled = busy || isRunning();
  get('add-layer').disabled = (draft?.layers.length || 0) >= 8;
  get('devices').disabled = busy || isRunning();
  get('start').disabled = !edit || !ready || !draft?.layers.length || !draft.layers.every(validLayer);
  get('start').hidden = isRunning();
  get('stop').hidden = !isRunning();
  get('stop').disabled = busy || status.state === 'finishing';
  get('audio-volume').hidden = !draft?.audio;
  get('volume-text').textContent = (draft?.volume ?? 100) + '%';
  get('preview-label').textContent = draft?.name || '';
  get('status').dataset.state = status.state;
  const labels = {idle: ready ? 'Pronto para gravar.' : unavailable, recording: 'Gravando…',
    finishing: 'Salvando no Saci…', saved: 'Gravação salva.', error: status.detail};
  get('status').textContent = notice || (status.state === 'idle' && ready && desktopNotice) || labels[status.state] || '';
  get('output').textContent = status.path ? 'Workspace/' + status.path
    : status.recovery ? 'Arquivos temporários em Workspace/' + status.recovery : '';
  updateOrder();
}

async function action(task) {
  if (busy) return;
  busy = true;
  notice = '';
  render();
  try {
    await task();
  } catch (error) {
    notice = oldAction(error) ? desktopUpdate : error.message;
  } finally {
    busy = false;
    render();
  }
}

async function updateConfig() {
  const result = await ask('config');
  ready = result.ready;
  bridge = await negotiate(result);
  desktopNotice = bridge === 'legacy' ? 'Modo compatível. ' + desktopUpdate
    : bridge === 'layers' ? 'Prévia compatível, uma fonte por vez. ' + desktopUpdate
    : result.bridgeVersion >= 3 && !result.batchPreview ? 'Atualize o Saci pela Loja para ativar a prévia em grupo.' : '';
  canCaptureFrame = Boolean(result.frameCapture);
  canChooseCrop = Boolean(result.cropPicker);
  unavailable = result.reason || unavailable;
  devices = {audio: result.audioInputs || [], camera: result.cameraInputs || []};
  options(get('audio'), [{value: '', label: 'Sem áudio'}, ...devices.audio], draft?.audio);
  drawLayers();
  return result;
}

async function save() {
  const first = draft.layers[0];
  const compatibility = first && ['desktop', 'region', 'crop'].includes(first.kind)
    ? {...legacySource(first), format: draft.format} : {};
  await ask('save', {...draft, ...compatibility});
  const index = scenes.findIndex(scene => scene.name === draft.name);
  if (index < 0) scenes.push(structuredClone(draft));
  else scenes[index] = structuredClone(draft);
  drawScenes();
}

get('add').onclick = () => {
  get('name').value = '';
  get('name').setCustomValidity('');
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
    const scene = {name, kind: 'desktop', format: 'landscape', volume: 100, audio: '', layers: [makeLayer()]};
    await ask('save', scene);
    scenes.push(scene);
    choose(scene);
  });
};
get('name').oninput = () => get('name').setCustomValidity('');
get('add-layer').onclick = () => {
  const kind = get('new-layer-kind').value;
  if (!draft || draft.layers.length >= 8) return;
  const layer = makeLayer(kind, kind === 'camera' ? {source: devices.camera[0]?.value || ''} : {});
  draft.layers.push(layer);
  selectLayer(layer);
  drawLayers();
  render();
};
get('save').onclick = () => action(async () => { await save(); notice = 'Cena salva.'; });
get('remove').onclick = () => action(async () => {
  await ask('remove', draft);
  scenes = scenes.filter(scene => scene.name !== draft.name);
  choose(scenes[0]);
});
get('devices').onclick = () => action(updateConfig);
get('format').onchange = () => { draft.format = get('format').value; drawStage(); };
get('audio').onchange = () => { draft.audio = get('audio').value; render(); };
get('volume').oninput = () => { draft.volume = Number(get('volume').value); render(); };
get('layer-back').onclick = () => reorder(-1);
get('layer-front').onclick = () => reorder(1);
get('start').onclick = () => action(async () => {
  const scene = bridge === 'legacy' ? legacyScene() : draft;
  await save();
  status = await ask('start', scene);
});
get('stop').onclick = () => action(async () => { status = await ask('stop'); });

async function refresh() {
  if (busy || document.hidden || get('new-scene').open) return;
  try {
    if (isRunning()) {
      const next = await ask('status');
      if (!busy && !['recording', 'finishing'].includes(next.state)) {
        connected.clear();
        drawLayers();
      }
      if (!busy) status = next;
    } else {
      const next = await ask('sources');
      if (!busy && JSON.stringify(sources) !== JSON.stringify(next)) {
        sources = next;
        drawLayers();
      }
    }
    if (!busy) render();
  } catch (error) {
    if (!busy) get('status').textContent = error.message;
  }
}

async function refreshPreview() {
  if (!draft || busy || document.hidden || !ready || isRunning() || previewPending || dragging) return;
  const layers = draft.layers.filter(layer => layer.preview && validLayer(layer) &&
    (layer.kind !== 'camera' || connected.has(layer.id)));
  if (!layers.length) return;
  const stamp = revision;
  previewPending = true;
  try {
    const {frames, errors} = await getPreview(layers);
    if (stamp !== revision || busy) return;
    for (const layer of layers) {
      if (frames[layer.id]) images.set(layer.id, frames[layer.id]);
      if (errors[layer.id]) previewErrors.set(layer.id, errors[layer.id]);
      else if (frames[layer.id] || Object.hasOwn(errors, layer.id)) previewErrors.delete(layer.id);
    }
    drawStage();
  } catch (error) {
    if (stamp === revision && !busy) {
      for (const layer of layers) previewErrors.set(layer.id, error.message);
      drawStage();
    }
  } finally {
    previewPending = false;
  }
}

try {
  const config = await updateConfig();
  scenes = config.scenes;
  sources = await ask('sources');
  status = await ask('status');
  busy = false;
  choose(scenes[0]);
  setInterval(refresh, 1300);
  setInterval(refreshPreview, 950);
} catch (error) {
  get('status').textContent = error.message;
}
