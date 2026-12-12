import { buildMaterialGroups, resolveMaterialTarget } from './material-targets.js';
import { CHANNELS, classifyTexture } from './texture-classifier.js';
import { createTextureMaterialEngine } from './texture-materials.js';
import { saveTextureManifest, enumerateModelFolders } from './texture-storage.js';

const PACKED_TYPES = [{ id: 'orm', label: 'ORM 合并图' }, { id: 'arm', label: 'ARM 合并图' }, { id: 'rma', label: 'RMA 合并图' }];
const TYPE_OPTIONS = [{ id: '', label: '待指定类型' }, ...CHANNELS, ...PACKED_TYPES, { id: 'skip', label: '跳过这张' }];
const PACKED_COMPONENTS = { orm: { ao: 'r', roughness: 'g', metalness: 'b' }, arm: { ao: 'r', roughness: 'g', metalness: 'b' }, rma: { roughness: 'r', metalness: 'g', ao: 'b' } };
const IMAGE_ACCEPT = '.png,.jpg,.jpeg,.webp,.bmp,.gif,.avif';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function option(value, text) {
  const node = element('option', '', text);
  node.value = value;
  return node;
}
function select(label, choices, value, change) {
  const node = element('select');
  node.setAttribute('aria-label', label);
  choices.forEach(choice => node.append(option(choice.id, choice.label)));
  node.value = value;
  node.onchange = () => change(node.value);
  return node;
}
function button(text, action, className = '') {
  const node = element('button', className, text);
  node.type = 'button';
  node.onclick = action;
  return node;
}
function defaultStrength(channel) { return channel === 'bump' ? 0.05 : 1; }
function keyOf(binding) { return binding.materialKey + '/' + binding.channel; }

export function createTextureManager(context) {
  const engine = createTextureMaterialEngine(context.three);
  const states = new WeakMap();
  let activeAsset = null;
  let activeState = null;
  let busy = false;
  let returnFocus = null;
  let restoreQueue = Promise.resolve();
  const dialog = element('dialog', 'texture-manager');
  dialog.setAttribute('aria-labelledby', 'textureManagerTitle');
  dialog.innerHTML = '<header class="texture-manager-head"><div><h2 id="textureManagerTitle">材质贴图</h2><p class="texture-model-name"></p></div><button type="button" class="texture-manager-close" aria-label="关闭材质贴图">×</button></header><div class="texture-manager-body"><div class="texture-manager-toolbar"><div class="texture-target-controls"><label>应用材质 <select class="texture-material-target" aria-label="应用材质"></select></label><button type="button" class="texture-target-detail" aria-pressed="false">按部件选择</button></div><button type="button" class="texture-add-files">添加贴图</button><input id="textureInput" type="file" multiple accept="' + IMAGE_ACCEPT + '" hidden></div><p class="texture-help">一次选择多张，按通道共同生效。识别后可手动调整类型。Ctrl+Z 撤销调整，Ctrl+Shift+Z 重做。</p><section class="texture-pending" aria-label="待应用贴图"></section><div class="texture-apply-row"><button type="button" class="texture-apply">应用已选贴图</button></div><section class="texture-channels" aria-label="材质通道"></section><p class="texture-uv-note" hidden></p></div><footer class="texture-manager-footer"><span class="texture-status" role="status"></span><button type="button" class="texture-save">保存到模型文件夹</button></footer>';
  document.body.append(dialog);
  const target = dialog.querySelector('.texture-material-target');
  const detailButton = dialog.querySelector('.texture-target-detail');
  const input = dialog.querySelector('#textureInput');
  const pendingList = dialog.querySelector('.texture-pending');
  const channelList = dialog.querySelector('.texture-channels');
  const applyButton = dialog.querySelector('.texture-apply');
  const saveButton = dialog.querySelector('.texture-save');
  const status = dialog.querySelector('.texture-status');

  function stateFor(asset) {
    if (!states.has(asset)) states.set(asset, { bindings: [], files: new Map(), previews: new Map(), pending: [], target: 'all', targetDetail: false, status: '', error: false, dirty: false });
    return states.get(asset);
  }
  function partLabel(item) {
    const indices = /^mesh:(\d+):material:(\d+)$/.exec(item.key);
    const name = item.material.name?.trim() || '默认材质';
    const friendlyName = /^(?:\d+[\s_.-]*)?default$/i.test(name) ? '默认材质' : name;
    return indices ? '部件 ' + (Number(indices[1]) + 1) + ' · ' + friendlyName + (Number(indices[2]) ? ' ' + (Number(indices[2]) + 1) : '') : item.label;
  }
  function materialChoices(asset, selected = 'all') {
    const materials = engine.getMaterials(context.getModel(asset));
    const state = stateFor(asset);
    const choices = state.targetDetail
      ? materials.map(item => ({ id: item.key, label: partLabel(item) }))
      : buildMaterialGroups(materials, state.bindings).map(group => ({ id: group.id, label: group.label }));
    // Keep an explicit selection after a group splits/merges; never broaden its scope.
    if (selected !== 'all' && !choices.some(choice => choice.id === selected)) {
      const members = resolveMaterialTarget(materials, selected);
      const label = members.length === 1 ? partLabel(members[0]) : '已选部件 · ' + members.length + ' 个';
      choices.unshift({ id: selected, label: members.length ? label : '所选材质已不可用' });
    }
    return choices;
  }
  function selectedMaterials(asset, selected) {
    return resolveMaterialTarget(engine.getMaterials(context.getModel(asset)), selected);
  }
  function setStatus(message, error = false) {
    if (activeState) { activeState.status = message; activeState.error = error; }
    status.textContent = message;
    status.classList.toggle('error', error);
  }
  function previewUrl(state, id) {
    if (!state.previews.has(id) && state.files.has(id)) state.previews.set(id, URL.createObjectURL(state.files.get(id)));
    return state.previews.get(id) || '';
  }
  function releaseUnusedFiles(state) {
    const used = new Set([...state.bindings, ...state.pending].map(entry => entry.fileId).filter(Boolean));
    for (const id of state.files.keys()) {
      if (used.has(id)) continue;
      if (state.previews.has(id)) URL.revokeObjectURL(state.previews.get(id));
      state.previews.delete(id); state.files.delete(id);
    }
  }
  function setBusy(value) {
    busy = value;
    dialog.classList.toggle('is-busy', value);
    dialog.setAttribute('aria-busy', String(value));
    dialog.querySelectorAll('button,select,input').forEach(node => { node.disabled = value; });
  }
  async function run(action) {
    if (busy) return;
    setBusy(true);
    if (activeState) activeState.error = false;
    try { await action(); return true; } catch (error) { console.error(error); setStatus(error.message || '贴图处理失败，请重试', true); return false; }
    finally { setBusy(false); render(); }
  }
  function normalAndInvertControls(parent, entry, rerender) {
    if (entry.channel === 'normal') {
      parent.append(select('法线方向', [{ id: 'opengl', label: 'OpenGL 法线' }, { id: 'directx', label: 'DirectX 法线' }], entry.normalFormat || 'opengl', value => { entry.normalFormat = value; rerender(); }));
    }
    if (['roughness', 'metalness', 'ao', 'alpha', 'bump'].includes(entry.channel)) {
      parent.append(select('贴图数值方向', [{ id: 'false', label: '原始明暗' }, { id: 'true', label: '反转明暗' }], String(!!entry.invert), value => { entry.invert = value === 'true'; rerender(); }));
    }
  }
  function renderPending() {
    pendingList.replaceChildren();
    for (const item of activeState.pending) {
      const card = element('article', 'texture-pending-item');
      const image = element('img'); image.src = previewUrl(activeState, item.fileId); image.alt = item.fileName;
      const info = element('div', 'texture-pending-info');
      info.append(element('strong', '', item.fileName), element('small', '', item.reason));
      const controls = element('div', 'texture-pending-controls');
      controls.append(select('贴图类型 ' + item.fileName, TYPE_OPTIONS, item.channel, value => { item.channel = value; renderPending(); renderChannels(); }));
      controls.append(select('目标材质 ' + item.fileName, [{ id: 'all', label: '全部材质' }, ...materialChoices(activeAsset, item.materialKey)], item.materialKey, value => { item.materialKey = value; renderChannels(); }));
      normalAndInvertControls(controls, item, () => {});
      card.append(image, info, button('×', () => { activeState.pending = activeState.pending.filter(entry => entry !== item); releaseUnusedFiles(activeState); render(); }, 'texture-pending-remove'), controls);
      card.querySelector('.texture-pending-remove').setAttribute('aria-label', '移除待应用贴图 ' + item.fileName);
      pendingList.append(card);
    }
    applyButton.hidden = activeState.pending.length === 0;
  }
  function bindingsForChannel(channel) {
    return selectedMaterials(activeAsset, activeState.target).map(material => ({ material, binding: activeState.bindings.find(entry => entry.materialKey === material.key && entry.channel === channel.id) }));
  }
  function renderChannels() {
    channelList.replaceChildren();
    channelList.append(element('h3', '', '当前材质通道'));
    for (const channel of CHANNELS) {
      const entries = bindingsForChannel(channel);
      const signatures = entries.map(({ material, binding }) => binding ? JSON.stringify(binding, ['fileId', 'strength', 'normalFormat', 'invert', 'component', 'packing', 'flipY']) : material.material[channel.property]?.uuid || 'empty');
      const mixed = new Set(signatures).size > 1;
      const first = entries[0];
      const binding = first?.binding;
      const nativeTexture = first?.material.material[channel.property];
      const hasMap = entries.some(entry => entry.binding ? !!entry.binding.fileId : !!entry.material.material[channel.property]);
      // Only applied channels belong in this list; new channels use Add Textures.
      if (!hasMap) continue;
      const row = element('article', 'texture-channel-row'); row.dataset.channel = channel.id;
      const thumbnail = element('div', 'texture-channel-thumb');
      if (binding?.fileId && !mixed) { const image = element('img'); image.src = previewUrl(activeState, binding.fileId); image.alt = channel.label; thumbnail.append(image); }
      else thumbnail.textContent = hasMap ? '●' : '+';
      const info = element('div', 'texture-channel-info');
      info.append(element('strong', '', channel.label), element('small', '', mixed ? '多个材质使用不同贴图' : binding?.fileId ? binding.fileName : nativeTexture ? (nativeTexture.name || '模型自带贴图') : '未指定'));
      const actions = element('div', 'texture-channel-actions');
      actions.append(button(hasMap ? '替换' : '添加', () => chooseFiles(channel.id)));
      if (hasMap) actions.append(button('移除', () => run(() => removeChannel(channel.id)), 'texture-remove-channel'));
      row.append(thumbnail, info, actions);
      if (binding?.fileId && !mixed) {
        const controls = element('div', 'texture-channel-controls');
        const label = element('div', 'texture-strength-control');
        label.append(element('span', '', channel.id === 'roughness' ? '粗糙度系数' : channel.id === 'metalness' ? '金属度系数' : '强度'));
        const range = element('input'); range.type = 'range'; range.min = '0'; range.max = ['baseColor', 'roughness', 'metalness', 'alpha'].includes(channel.id) ? '1' : channel.id === 'bump' ? '0.5' : '3'; range.step = '0.01'; range.value = String(binding.strength ?? defaultStrength(channel.id)); range.setAttribute('aria-label', channel.label + '强度');
        const savedValue = range.value;
        const number = element('input', 'texture-strength-value');
        number.type = 'number'; number.inputMode = 'decimal'; number.min = range.min; number.max = range.max; number.step = range.step; number.value = savedValue;
        number.setAttribute('aria-label', channel.label + '强度数值');
        number.title = '输入 ' + range.min + '–' + range.max + '，按 Enter 或点击其他位置应用';
        let committing = false;
        number.onfocus = () => number.select();
        number.oninput = () => { if (Number.isFinite(number.valueAsNumber)) range.value = number.value; };
        number.onblur = () => {
          if (committing) return;
          const value = number.valueAsNumber;
          if (!Number.isFinite(value)) { number.value = savedValue; range.value = savedValue; return; }
          const strength = Math.round(Math.min(Number(range.max), Math.max(Number(range.min), value)) * 100) / 100;
          number.value = range.value = String(strength);
          if (strength === Number(savedValue)) return;
          committing = true;
          run(() => updateChannel(channel.id, { strength }));
        };
        number.onkeydown = event => {
          if (event.key === 'Enter') { event.preventDefault(); number.blur(); }
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); number.value = range.value = savedValue; number.blur(); }
          if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
            // Cancel a draft first; subsequent shortcuts use the committed model history.
            if (number.value !== savedValue) { event.preventDefault(); event.stopPropagation(); number.value = range.value = savedValue; number.select(); }
          }
        };
        range.oninput = () => { number.value = range.value; };
        range.onchange = () => { committing = true; run(() => updateChannel(channel.id, { strength: Number(range.value) })); };
        label.append(range, number); controls.append(label);
        const draft = { ...binding };
        normalAndInvertControls(controls, draft, () => run(() => updateChannel(channel.id, { normalFormat: draft.normalFormat, invert: !!draft.invert })));
        controls.append(select(channel.label + '上下方向', [{ id: 'auto', label: '自动上下方向' }, { id: 'true', label: '翻转 Y' }, { id: 'false', label: '不翻转 Y' }], binding.flipY === undefined ? 'auto' : String(binding.flipY), value => run(() => updateChannel(channel.id, { flipY: value === 'auto' ? undefined : value === 'true' }))));
        row.append(controls);
      }
      channelList.append(row);
    }
    channelList.hidden = !channelList.querySelector('.texture-channel-row');
  }
  function render() {
    if (!activeAsset || !activeState) return;
    dialog.querySelector('.texture-model-name').textContent = activeAsset.name;
    target.replaceChildren(option('all', '全部材质'), ...materialChoices(activeAsset, activeState.target).map(item => option(item.id, item.label)));
    target.value = activeState.target;
    detailButton.textContent = activeState.targetDetail ? '合并相同材质' : '按部件选择';
    detailButton.setAttribute('aria-pressed', String(activeState.targetDetail));
    detailButton.hidden = engine.getMaterials(context.getModel(activeAsset)).length < 2;
    renderPending(); renderChannels();
    status.classList.toggle('error', !!activeState.error);
    status.textContent = activeState.status || '选择图片后核对通道，再点击应用。';
    const meshes = [];
    context.getModel(activeAsset).traverse(mesh => { if (mesh.isMesh && !mesh.geometry.getAttribute('uv')) meshes.push(mesh); });
    const note = dialog.querySelector('.texture-uv-note'); note.hidden = meshes.length === 0;
    note.textContent = '部分网格缺少 UV，将使用临时投影。贴图准确对齐需要模型原有的 UV。';
  }
  let forcedChannel = null;
  function chooseFiles(channel = null) { forcedChannel = channel; input.click(); }
  async function addFiles(files) {
    const selectedChannel = forcedChannel; forcedChannel = null;
    for (const file of files) {
      if (!/\.(png|jpe?g|webp|bmp|gif|avif)$/i.test(file.name)) throw new Error('暂不支持图片格式 ' + file.name);
      const recognition = await classifyTexture(file);
      const fileId = crypto.randomUUID(); activeState.files.set(fileId, file);
      activeState.pending.push({ fileId, fileName: file.name, channel: selectedChannel || recognition.packing || recognition.channel || '', materialKey: activeState.target, normalFormat: recognition.normalFormat || 'opengl', invert: !!recognition.invert, reason: selectedChannel ? '已指定为' + CHANNELS.find(item => item.id === selectedChannel).label : recognition.reason });
    }
    setStatus('已添加 ' + files.length + ' 张图片，请核对类型和目标材质。');
  }
  function expandPending() {
    const additions = [];
    const slots = new Set();
    for (const item of activeState.pending) {
      if (item.channel === 'skip') continue;
      if (!item.channel) throw new Error('请先指定 ' + item.fileName + ' 的贴图类型，或选择跳过。');
      const components = PACKED_COMPONENTS[item.channel];
      const channels = components ? Object.keys(components) : [item.channel];
      for (const material of selectedMaterials(activeAsset, item.materialKey)) {
        for (const channel of channels) {
          const binding = { materialKey: material.key, channel, fileId: item.fileId, fileName: item.fileName, strength: defaultStrength(channel), normalFormat: item.normalFormat, invert: item.invert };
          if (components) { binding.packing = item.channel; binding.component = components[channel]; }
          const slot = keyOf(binding);
          if (slots.has(slot)) throw new Error('同一材质的' + CHANNELS.find(entry => entry.id === channel).label + '有多张待应用贴图，请选择保留的一张。');
          slots.add(slot); additions.push(binding);
        }
      }
    }
    return additions;
  }
  function snapshot(state) {
    const bindings = state.bindings.map(entry => ({ ...entry }));
    const ids = new Set(bindings.map(entry => entry.fileId).filter(Boolean));
    return { bindings, files: new Map([...state.files].filter(([id]) => ids.has(id))) };
  }
  async function restoreEdit(asset, saved, label) {
    if (busy || context.isRecording() || !states.has(asset)) return false;
    setBusy(true);
    const state = states.get(asset);
    try {
      const files = new Map([...state.files, ...saved.files]);
      const bindings = saved.bindings.map(entry => ({ ...entry }));
      await engine.apply(context.getModel(asset), bindings, files, { format: asset.format });
      state.bindings = bindings; state.files = files; state.dirty = true; state.error = false;
      releaseUnusedFiles(state);
      context.refresh(asset);
      try {
        await save(asset, state);
        state.status = label + '。' + state.status;
      } catch (error) {
        state.status = label + '，但本地保存失败，请点击保存重试。' + error.message; state.error = true;
      }
      if (!dialog.open || activeAsset !== asset) context.notify(label, asset.name);
      return true;
    } catch (error) {
      state.status = '无法' + label.replace(/^已/, '') + '：' + error.message; state.error = true;
      if (!dialog.open || activeAsset !== asset) context.notify('贴图恢复失败', state.status);
      return false;
    } finally { setBusy(false); render(); }
  }
  async function commit(bindings, { clearPending = false } = {}) {
    const asset = activeAsset, state = activeState;
    const before = snapshot(state);
    const changed = JSON.stringify(state.bindings) !== JSON.stringify(bindings);
    await engine.apply(context.getModel(asset), bindings, state.files, { format: asset.format });
    state.bindings = bindings; state.dirty = true;
    if (changed) {
      const after = snapshot(state);
      context.pushHistory({ kind: 'texture', assetId: asset.id,
        undo: () => restoreEdit(asset, before, '已撤销贴图调整'),
        redo: () => restoreEdit(asset, after, '已重做贴图调整') });
    }
    if (clearPending) { state.pending = []; dialog.querySelector('.texture-manager-body').scrollTop = 0; }
    releaseUnusedFiles(state);
    context.refresh(asset);
    setStatus('贴图已应用，正在保存。');
    await save(asset, state);
  }
  async function applyPending() {
    const additions = expandPending();
    if (!additions.length) { activeState.pending = []; releaseUnusedFiles(activeState); setStatus('已跳过待应用图片。'); return; }
    const keys = new Set(additions.map(keyOf));
    const next = activeState.bindings.filter(binding => !keys.has(keyOf(binding))).concat(additions);
    await commit(next, { clearPending: true });
  }
  async function removeChannel(channel) {
    const materials = selectedMaterials(activeAsset, activeState.target);
    const keys = new Set(materials.map(material => material.key + '/' + channel));
    await commit(activeState.bindings.filter(binding => !keys.has(keyOf(binding))).concat(materials.map(material => ({ materialKey: material.key, channel, fileId: null, fileName: '' }))));
  }
  async function updateChannel(channel, changes) {
    const materials = new Set(selectedMaterials(activeAsset, activeState.target).map(material => material.key));
    await commit(activeState.bindings.map(binding => binding.channel === channel && materials.has(binding.materialKey) ? { ...binding, ...changes } : binding));
  }
  async function save(asset, state) {
    const root = context.getRoot();
    if ((!root && !asset.storageFolderHandle) || !asset.storageFolderName) {
      state.status = asset.imported ? '已应用到当前模型。选择本地文件夹后可保存。' : '已应用到示例模型，当前会话有效。导入的模型可保存到本地文件夹。';
      return;
    }
    try {
      const folder = asset.storageFolderHandle || await root.getDirectoryHandle(asset.storageFolderName);
      await saveTextureManifest(folder, { version: 1, sourceFile: asset.sourceFileName || '', modelName: asset.name, bindings: state.bindings }, state.files);
      asset.storageFolderHandle = folder; state.dirty = false; state.status = '已保存到 ' + asset.storageFolderName + '，重新打开模型时自动恢复。';
    } catch (error) { throw new Error('材质已应用，本地保存失败，请点击保存重试。' + error.message, { cause: error }); }
  }
  async function open() {
    const asset = context.getAsset();
    if (!asset) { context.notify('请先选择模型', '选择模型后再管理材质贴图'); return; }
    if (context.isRecording()) { context.notify('请等待录制结束', '录制完成后可调整材质贴图'); return; }
    activeAsset = asset; activeState = stateFor(asset);
    context.getModel(asset); render(); returnFocus = document.activeElement;
    dialog.showModal(); dialog.querySelector('.texture-manager-body').scrollTop = 0; dialog.querySelector('.texture-add-files').focus();
  }
  function close() { if (!busy) dialog.close(); }
  dialog.querySelector('.texture-manager-close').onclick = close;
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('close', () => returnFocus?.focus());
  dialog.addEventListener('keydown', event => {
    event.stopPropagation();
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault();
    if (busy || event.repeat) return;
    if (key === 'y' || event.shiftKey) context.redo(); else context.undo();
  });
  detailButton.onclick = () => { activeState.targetDetail = !activeState.targetDetail; render(); };
  target.onchange = () => { activeState.target = target.value; renderChannels(); };
  dialog.querySelector('.texture-add-files').onclick = () => chooseFiles();
  input.onchange = () => { const files = [...input.files]; input.value = ''; if (files.length) run(() => addFiles(files)); };
  applyButton.onclick = () => run(applyPending);
  saveButton.onclick = () => run(() => save(activeAsset, activeState));
  dialog.addEventListener('dragover', event => { event.preventDefault(); });
  dialog.addEventListener('drop', event => { event.preventDefault(); event.stopPropagation(); if (!busy && event.dataTransfer.files.length) run(() => addFiles([...event.dataTransfer.files])); });

  async function restoreFolder(root) {
    const failures = [];
    const models = await enumerateModelFolders(root, { onError: error => failures.push(error) });
    let count = 0;
    for (const saved of models) {
      if (await context.hasSavedAsset(saved)) continue;
      let asset;
      try {
        asset = await context.loadSavedAsset(saved);
        const state = stateFor(asset);
        if (saved.textureData) {
          try {
            const bindings = [...saved.textureData.manifest.bindings, ...(saved.textureData.manifest.cleared || []).map(entry => ({ ...entry, fileId: null, fileName: '' }))];
            await engine.apply(context.getModel(asset), bindings, saved.textureData.files, { format: asset.format });
            state.files = saved.textureData.files; state.bindings = bindings;
            state.status = '已恢复模型文件夹中的材质贴图。';
          } catch (error) {
            failures.push(error); state.status = '模型已恢复，贴图加载失败，请重新指定：' + error.message; state.error = true;
          }
        }
        if (saved.textureError || saved.metadataError) {
          failures.push(saved.textureError || saved.metadataError);
          state.status = '模型已恢复，请检查本地配置：' + (saved.textureError || saved.metadataError); state.error = true;
        }
        count++;
      } catch (error) { failures.push(error); if (asset) context.removeFailedAsset(asset); }
    }
    context.assetsChanged();
    if (count) context.notify('已恢复 ' + count + ' 个模型', failures.length ? failures.length + ' 项资源需检查，请重新指定贴图' : '已载入本地模型及材质贴图');
    else if (failures.length) context.notify('部分本地资源未恢复', '请检查模型文件夹及贴图配置');
    return count;
  }
  function restore(root) {
    restoreQueue = restoreQueue.catch(() => {}).then(() => restoreFolder(root));
    return restoreQueue;
  }
  function dispose(asset) {
    context.clearHistory(asset);
    const state = states.get(asset);
    state?.previews.forEach(url => URL.revokeObjectURL(url));
    if (asset.instance) engine.dispose(asset.instance);
    states.delete(asset);
    if (activeAsset === asset) { if (dialog.open) dialog.close(); activeAsset = null; activeState = null; }
  }
  return { open, restore, dispose, isBusy: () => busy };
}
