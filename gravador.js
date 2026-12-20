import {parentOrigin, postToParent} from '/paje-ui/js/core/TriboOrigin.js';

const get = id => document.getElementById(id);
const fields = ['name', 'source', 'audio', 'camera', 'position'];
const pending = new Map();
let scenes = [], sequence = 0, running = false, busy = false, ready = false;
let unavailable = 'FFmpeg ou acesso à sessão Xorg indisponível.';

window.addEventListener('message', ({source, origin, data}) => {
  if (source !== parent || origin !== parentOrigin() || data?.type !== 'tribo:record-reply') return;
  pending.get(data.id)?.(data);
});

function ask(action, value) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('Abra o gravador pela barra superior do Tribo Desktop.'));
    }, 10000);
    pending.set(id, ({result, error}) => {
      clearTimeout(timer);
      pending.delete(id);
      if (error) reject(Error(error));
      else resolve(result);
    });
    postToParent({type: 'tribo:record', id, action, value});
  });
}

function options(id, initial, values) {
  const select = get(id);
  const previous = select.value;
  select.replaceChildren(new Option(initial, ''), ...values.map(({label, value}) => new Option(label, value)));
  if ([...select.options].some(option => option.value === previous)) select.value = previous;
}

function readForm() {
  const scene = Object.fromEntries(fields.map(key => [key, get(key).value]));
  scene.name = scene.name.trim();
  if (!scene.name || !scene.source) throw Error('Informe um nome e selecione a janela.');
  return scene;
}

function applyScenes(values) {
  scenes = values;
  options('scenes', 'Escolher cena', scenes.map(scene => ({label: scene.name, value: scene.name})));
  get('remove').disabled = !get('scenes').value;
}

function showState({state, path, detail, recovery}) {
  running = state === 'recording' || state === 'finishing';
  get('settings').disabled = busy || running || !ready;
  get('start').disabled = busy || running || !ready;
  get('stop').hidden = !running;
  get('stop').disabled = busy || state === 'finishing';
  const states = {
    idle: ready ? 'Escolha a janela que deseja gravar.' : unavailable,
    recording: 'Gravando…', finishing: 'Preparando o vídeo no Saci…',
    saved: 'Gravação salva.', error: detail
  };
  get('status').textContent = states[state] || '';
  get('output').textContent = path ? 'Workspace/' + path : recovery ? 'Arquivos temporários em Workspace/' + recovery : '';
}

async function act(task) {
  if (busy) return;
  busy = true;
  for (const id of ['settings', 'start', 'stop']) get(id).disabled = true;
  try {
    await task();
    const state = await ask('status');
    busy = false;
    showState(state);
  } catch (error) {
    busy = false;
    showState({state: running ? 'recording' : 'idle'});
    get('status').textContent = error.message;
  }
}

get('record').addEventListener('submit', event => {
  event.preventDefault();
  act(() => ask('start', readForm()));
});
get('stop').onclick = () => act(() => ask('stop'));
get('scenes').onchange = () => {
  const scene = scenes.find(item => item.name === get('scenes').value);
  get('remove').disabled = !scene;
  if (scene) for (const key of fields) get(key).value = scene[key];
};
get('save').onclick = () => act(async () => {
  const scene = readForm();
  await ask('save', scene);
  applyScenes((await ask('config')).scenes);
  get('scenes').value = scene.name;
  get('remove').disabled = false;
});
get('remove').onclick = () => act(async () => {
  const scene = scenes.find(item => item.name === get('scenes').value);
  if (!scene) return;
  await ask('remove', scene);
  applyScenes((await ask('config')).scenes);
});

async function refresh() {
  options('source', 'Escolher janela', await ask('sources'));
  if (running) showState(await ask('status'));
}

async function init() {
  const config = await ask('config');
  ready = config.ready;
  unavailable = config.reason || unavailable;
  for (const [kind, label] of [['audio', 'Sem áudio'], ['camera', 'Sem câmera']]) {
    options(kind, label, config[kind].map(value => ({label: '/dev/' + value, value})));
  }
  applyScenes(config.scenes);
  await refresh();
  showState(await ask('status'));
  setInterval(() => {
    if (!busy && !document.hidden) refresh().catch(error => { get('status').textContent = error.message; });
  }, 2500);
}

init().catch(error => { get('status').textContent = error.message; });
