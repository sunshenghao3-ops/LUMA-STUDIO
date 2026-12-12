/** Local PBR texture persistence through the File System Access API. */
const MANIFEST_NAME = '材质贴图.json';
const TEXTURE_DIRECTORY = '材质贴图';
const CHANNELS = new Set(['baseColor', 'normal', 'roughness', 'metalness', 'ao', 'emissive', 'alpha', 'bump']);
const MODEL_EXTENSION = /\.(glb|gltf|obj|fbx)$/i;
const RESOURCE_EXTENSION = /\.(glb|gltf|obj|fbx|bin|mtl|png|jpe?g|webp|bmp|gif|avif|tga|dds|ktx2?|hdr|exr)$/i;
const IMAGE_EXTENSION = /\.(png|jpe?g|webp|bmp|gif|avif|tga|dds|ktx2?|hdr|exr)$/i;
const saveQueues = new WeakMap();

function requireFileName(value) {
  if (typeof value !== 'string' || !value || value === '.' || value === '..' || /[/\\\u0000-\u001f:]/.test(value)) {
    throw new Error('材质配置包含无效的文件名');
  }
  return value;
}

function requireString(value, label) {
  if (typeof value !== 'string' || !value || value.length > 1024) {
    throw new Error(`材质配置中的${label}无效`);
  }
  return value;
}

function normalizeBinding(binding) {
  if (!binding || typeof binding !== 'object' || !CHANNELS.has(binding.channel)) {
    throw new Error('材质配置包含不支持的贴图类型');
  }
  const result = {
    materialKey: requireString(binding.materialKey, '材质标识'),
    channel: binding.channel,
    fileId: binding.fileId === null ? null : requireString(binding.fileId, '贴图标识'),
    fileName: binding.fileId === null ? '' : requireFileName(binding.fileName)
  };
  if (binding.strength !== undefined) {
    if (!Number.isFinite(binding.strength) || binding.strength < 0 || binding.strength > 100) {
      throw new Error('材质配置中的贴图强度无效');
    }
    result.strength = binding.strength;
  }
  if (binding.normalFormat !== undefined) {
    if (!['opengl', 'directx'].includes(binding.normalFormat)) throw new Error('法线格式无效');
    result.normalFormat = binding.normalFormat;
  }
  if (binding.invert !== undefined) result.invert = binding.invert === true;
  if (binding.flipY !== undefined) {
    if (typeof binding.flipY !== 'boolean') throw new Error('贴图翻转设置无效');
    result.flipY = binding.flipY;
  }
  if (binding.packing !== undefined && binding.packing !== null) {
    if (!['orm', 'arm', 'rma'].includes(binding.packing)) throw new Error('合并贴图格式无效');
    result.packing = binding.packing;
  }
  if (binding.component !== undefined && binding.component !== null) {
    if (!['r', 'g', 'b', 'a', 'rgb', 0, 1, 2, 3].includes(binding.component)) throw new Error('贴图颜色通道无效');
    result.component = binding.component;
  }
  return result;
}

function normalizeManifest(manifest) {
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.bindings)) {
    throw new Error('材质配置格式不支持');
  }
  const result = {
    version: 1,
    sourceFile: manifest.sourceFile ? requireFileName(manifest.sourceFile) : '',
    modelName: typeof manifest.modelName === 'string' ? manifest.modelName : '',
    bindings: manifest.bindings.map(normalizeBinding),
    cleared: []
  };
  const slots = new Set();
  for (const binding of result.bindings) {
    const key = JSON.stringify([binding.materialKey, binding.channel]);
    if (slots.has(key)) throw new Error('同一材质通道重复指定了贴图');
    slots.add(key);
  }
  if (manifest.cleared !== undefined && !Array.isArray(manifest.cleared)) {
    throw new Error('已移除贴图配置格式无效');
  }
  for (const item of manifest.cleared || []) {
    if (!item || !CHANNELS.has(item.channel)) throw new Error('已移除贴图类型无效');
    const materialKey = requireString(item.materialKey, '材质标识');
    const key = JSON.stringify([materialKey, item.channel]);
    if (slots.has(key)) throw new Error('材质通道不能同时应用和移除贴图');
    slots.add(key);
    result.cleared.push({ materialKey, channel: item.channel });
  }
  return result;
}

async function writeFile(directory, name, contents) {
  const handle = await directory.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(contents);
    await writable.close();
  } catch (error) {
    try { await writable.abort(); } catch { /* Preserve the original write failure. */ }
    throw error;
  }
}

async function readOptionalJson(directory, name) {
  let handle;
  try {
    handle = await directory.getFileHandle(name);
  } catch (error) {
    if (error?.name === 'NotFoundError') return null;
    throw error;
  }
  const file = await handle.getFile();
  try {
    return JSON.parse(await file.text());
  } catch {
    throw new Error(`无法读取 ${name}，JSON 格式有误`);
  }
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function saveNow(folderHandle, manifest, files) {
  const normalized = normalizeManifest(manifest);
  const descriptors = [];
  const blobs = new Map();
  for (const binding of normalized.bindings) {
    if (binding.fileId === null || blobs.has(binding.fileId)) continue;
    const blob = files.get(binding.fileId);
    if (!(blob instanceof Blob)) throw new Error(`缺少贴图文件 ${binding.fileName}`);
    blobs.set(binding.fileId, { blob, fileName: binding.fileName });
  }
  let directory;
  if (blobs.size) directory = await folderHandle.getDirectoryHandle(TEXTURE_DIRECTORY, { create: true });
  for (const [id, { blob, fileName }] of blobs) {
    const contentHash = await digest(await blob.arrayBuffer());
    const idHash = await digest(new TextEncoder().encode(id));
    const extension = IMAGE_EXTENSION.exec(fileName)?.[0].toLowerCase() || '.bin';
    const storedName = `${idHash.slice(0, 16)}-${contentHash.slice(0, 24)}${extension}`;
    // Content-addressed filenames keep the old manifest usable if a later write fails.
    await writeFile(directory, storedName, blob);
    descriptors.push({ id, name: fileName, path: `${TEXTURE_DIRECTORY}/${storedName}`, type: blob.type || '', size: blob.size });
  }
  const saved = { ...normalized, files: descriptors };
  await writeFile(folderHandle, MANIFEST_NAME, new Blob([JSON.stringify(saved, null, 2)], { type: 'application/json' }));
  return saved;
}

/** Save files first and commit the JSON last. Repeated calls on one handle are serialized. */
export function saveTextureManifest(folderHandle, manifest, files) {
  if (!folderHandle || folderHandle.kind !== 'directory') return Promise.reject(new Error('请选择可写入的模型文件夹'));
  if (!(files instanceof Map)) return Promise.reject(new Error('贴图文件列表无效'));
  // Snapshot before queuing so later UI edits cannot alter an in-flight save.
  let snapshot;
  try { snapshot = normalizeManifest(manifest); } catch (error) { return Promise.reject(error); }
  const fileSnapshot = new Map(files);
  const previous = saveQueues.get(folderHandle) || Promise.resolve();
  const pending = previous.catch(() => {}).then(() => saveNow(folderHandle, snapshot, fileSnapshot));
  saveQueues.set(folderHandle, pending);
  return pending;
}

/** Return null for a model without saved bindings. Corrupt or missing resources are reported. */
export async function loadTextureManifest(folderHandle) {
  const saved = await readOptionalJson(folderHandle, MANIFEST_NAME);
  if (saved === null) return null;
  const manifest = normalizeManifest(saved);
  if (!Array.isArray(saved.files)) throw new Error('材质配置缺少贴图文件列表');
  const files = new Map();
  const descriptors = new Map();
  for (const descriptor of saved.files) {
    if (!descriptor || typeof descriptor.path !== 'string') throw new Error('材质配置中的贴图路径无效');
    const parts = descriptor.path.split('/');
    if (parts.length !== 2 || parts[0] !== TEXTURE_DIRECTORY) throw new Error('材质配置中的贴图路径无效');
    requireFileName(parts[1]);
    const id = requireString(descriptor.id, '贴图标识');
    requireFileName(descriptor.name);
    if (descriptors.has(id)) throw new Error('材质配置含重复的贴图文件标识');
    descriptors.set(id, descriptor);
  }
  let directory;
  for (const binding of manifest.bindings) {
    if (binding.fileId === null || files.has(binding.fileId)) continue;
    const descriptor = descriptors.get(binding.fileId);
    if (!descriptor) throw new Error(`找不到贴图记录 ${binding.fileName}`);
    try {
      directory ||= await folderHandle.getDirectoryHandle(TEXTURE_DIRECTORY);
      const handle = await directory.getFileHandle(descriptor.path.split('/')[1]);
      const storedFile = await handle.getFile();
      const file = new File([storedFile], descriptor.name, { type: descriptor.type || storedFile.type, lastModified: storedFile.lastModified });
      files.set(binding.fileId, file);
    } catch (error) {
      throw new Error(`无法加载贴图 ${binding.fileName}，请检查文件是否存在及读取权限`, { cause: error });
    }
  }
  return { manifest, files };
}

async function readModelFolder(folderHandle, folderName) {
  const fileHandles = new Map();
  for await (const [name, handle] of folderHandle.entries()) {
    if (handle.kind === 'file') fileHandles.set(name, handle);
  }
  const modelNames = [...fileHandles.keys()].filter(name => MODEL_EXTENSION.test(name));
  if (!modelNames.length) return null;
  let metadata = null;
  let metadataError = '';
  try { metadata = await readOptionalJson(folderHandle, '模型信息.json'); } catch (error) { metadataError = error.message; }
  let sourceName;
  if (metadata?.sourceFile) {
    requireFileName(metadata.sourceFile);
    if (!fileHandles.has(metadata.sourceFile) || !MODEL_EXTENSION.test(metadata.sourceFile)) {
      throw new Error(`模型文件夹 ${folderName} 中缺少记录的模型文件`);
    }
    sourceName = metadata.sourceFile;
  } else {
    if (modelNames.length > 1) throw new Error(`模型文件夹 ${folderName} 包含多个模型，请补全模型信息.json 的 sourceFile`);
    sourceName = modelNames[0];
  }
  const sourceFile = await fileHandles.get(sourceName).getFile();
  const files = [];
  for (const [name, handle] of fileHandles) {
    if (name !== sourceName && RESOURCE_EXTENSION.test(name)) files.push(await handle.getFile());
  }
  let textureData = null;
  let textureError = '';
  try { textureData = await loadTextureManifest(folderHandle); } catch (error) { textureError = error.message; }
  return {
    folderHandle,
    folderName,
    modelName: typeof metadata?.modelName === 'string' && metadata.modelName ? metadata.modelName : sourceName.replace(MODEL_EXTENSION, ''),
    sourceFile,
    files,
    textureData,
    metadataError,
    textureError
  };
}

/** Discover existing saved model folders. Optional onError receives per-folder failures. */
export async function enumerateModelFolders(rootHandle, { onError } = {}) {
  const entries = [];
  const directories = [];
  for await (const [name, handle] of rootHandle.entries()) {
    if (handle.kind === 'directory') directories.push([name, handle]);
  }
  directories.sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
  for (const [name, handle] of directories) {
    try {
      const entry = await readModelFolder(handle, name);
      if (entry) entries.push(entry);
    } catch (error) {
      if (onError) onError({ folderName: name, error });
      else throw error;
    }
  }
  return entries;
}


function openTexturePreferences() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('luma-texture-preferences', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('settings');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function rememberTextureRoot(handle) {
  const db = await openTexturePreferences();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('settings', 'readwrite');
      transaction.objectStore('settings').put(handle, 'modelRoot');
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
export async function getRememberedTextureRoot() {
  const db = await openTexturePreferences();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('settings').objectStore('settings').get('modelRoot');
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
