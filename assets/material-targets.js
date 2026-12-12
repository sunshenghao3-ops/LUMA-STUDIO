/** Presentation-only material groups. Stored bindings still address original slots. */
const CHANNEL_PROPERTIES = { baseColor: 'map', normal: 'normalMap', roughness: 'roughnessMap', metalness: 'metalnessMap', ao: 'aoMap', emissive: 'emissiveMap', alpha: 'alphaMap', bump: 'bumpMap' };
const PROPERTY_CHANNELS = Object.fromEntries(Object.entries(CHANNEL_PROPERTIES).map(([channel, property]) => [property, channel]));
const objectIds = new WeakMap();
let nextObjectId = 1;
function identity(value) {
  if (value == null || typeof value !== 'object' && typeof value !== 'function') return value;
  if (!objectIds.has(value)) objectIds.set(value, nextObjectId++);
  return objectIds.get(value);
}
function valueSignature(value) {
  if (value == null || typeof value !== 'object' && typeof value !== 'function') return value;
  if (value.isColor) return ['color', value.r, value.g, value.b];
  if (value.isEuler) return ['euler', value.x, value.y, value.z, value.order];
  if (value.isVector2 || value.isVector3 || value.isVector4 || value.isQuaternion) return ['vector', value.x, value.y, value.z, value.w];
  if (value.isMatrix3 || value.isMatrix4) return ['matrix', ...value.elements];
  if (value.isPlane) return ['plane', valueSignature(value.normal), value.constant];
  if (Array.isArray(value) || ArrayBuffer.isView(value)) return Array.from(value, valueSignature);
  return ['ref', identity(value)];
}
function plainSignature(value) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return valueSignature(value);
  return Object.keys(value).sort().map(key => [key, plainSignature(value[key])]);
}
function bindingSignature(binding) {
  if (!binding) return null;
  return [binding.fileId ?? null, binding.strength ?? (binding.channel === 'bump' ? .05 : 1), binding.normalFormat || 'opengl', !!binding.invert, binding.component || '', binding.packing || '', binding.flipY ?? 'auto'];
}
function textureSignature(texture, binding) {
  if (!texture) return null;
  // Uploaded maps may be separate Texture clones. Bindings carry their processing
  // settings; without bindings, require shared image identity as well as file ID.
  const image = texture.source?.data ?? texture.image;
  const imageId = image ? valueSignature(image) : ['source', texture.source?.uuid || texture.uuid || identity(texture)];
  const source = binding?.fileId ? ['file', binding.fileId] : texture.userData?.lumaFileId ? ['file-image', texture.userData.lumaFileId, imageId] : ['native', imageId];
  const fields = ['mapping', 'channel', 'wrapS', 'wrapT', 'magFilter', 'minFilter', 'anisotropy', 'format', 'type', 'internalFormat', 'colorSpace', 'flipY', 'premultiplyAlpha', 'unpackAlignment', 'generateMipmaps', 'compareFunction', 'matrixAutoUpdate', 'rotation', 'offset', 'repeat', 'center'];
  const sampling = fields.map(key => [key, valueSignature(texture[key])]);
  if (texture.matrixAutoUpdate === false) sampling.push(['matrix', valueSignature(texture.matrix)]);
  return [source, sampling, bindingSignature(binding)];
}
function materialSignature(entry, bindings) {
  const material = entry.material || {};
  const applied = new Map();
  for (const binding of bindings) if (binding.materialKey === 'all' || binding.materialKey === entry.key) applied.set(binding.channel, binding);
  const excluded = new Set(['id', 'uuid', 'name', 'version', 'userData', '_listeners']);
  const values = [];
  for (const key of Object.keys(material).sort()) {
    if (excluded.has(key)) continue;
    const value = material[key];
    if (value?.isTexture || key in PROPERTY_CHANNELS || /Map$/.test(key) || key === 'map') values.push([key, textureSignature(value, applied.get(PROPERTY_CHANNELS[key]))]);
    else if (key === 'defines' || key === 'extensions') values.push([key, plainSignature(value)]);
    else values.push([key, valueSignature(value)]);
  }
  // A material's custom compilation can live on its prototype. Different custom
  // shaders must never become one editable group merely because maps match.
  values.push(['onBeforeCompile', identity(material.onBeforeCompile)], ['programKey', identity(material.customProgramCacheKey)]);
  return JSON.stringify([material.name || '', values, [...applied.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([channel, binding]) => [channel, bindingSignature(binding)])]);
}
function friendlyName(material) {
  const name = String(material?.name || '').trim();
  return !name || /^(?:[\d_ .-]*)(?:default|material)(?:[_ .-]*\d*)?$/i.test(name) ? '默认材质' : name;
}
function partCount(entries) {
  const keys = new Set();
  for (const entry of entries) {
    const meshKey = /^mesh:(\d+):/.exec(entry.key)?.[1];
    if (meshKey !== undefined) keys.add('mesh:' + meshKey);
    else if (entry.meshes?.length) entry.meshes.forEach(mesh => keys.add('ref:' + identity(mesh)));
    else keys.add('slot:' + entry.key);
  }
  return keys.size;
}
export function buildMaterialGroups(materials, bindings = []) {
  const grouped = new Map();
  for (const entry of materials) {
    const signature = materialSignature(entry, bindings);
    if (!grouped.has(signature)) grouped.set(signature, []);
    grouped.get(signature).push(entry);
  }
  const groups = [...grouped.values()].map(entries => {
    const keys = [...new Set(entries.map(entry => entry.key))].sort();
    return { id: 'group:' + encodeURIComponent(JSON.stringify(keys)), name: friendlyName(entries[0].material), count: partCount(entries), keys };
  });
  const totals = new Map(), seen = new Map();
  for (const group of groups) totals.set(group.name, (totals.get(group.name) || 0) + 1);
  return groups.map(group => {
    const sequence = (seen.get(group.name) || 0) + 1; seen.set(group.name, sequence);
    const label = group.name + (totals.get(group.name) > 1 ? ' ' + sequence : '') + '（' + group.count + ' 个部件）';
    return { id: group.id, label, keys: group.keys };
  });
}
export function resolveMaterialTarget(materials, target) {
  if (target === 'all') return materials.slice();
  if (typeof target !== 'string') return [];
  if (!target.startsWith('group:')) return materials.filter(entry => entry.key === target);
  try {
    const keys = JSON.parse(decodeURIComponent(target.slice(6)));
    if (!Array.isArray(keys) || !keys.length || !keys.every(key => typeof key === 'string')) return [];
    const selected = new Set(keys);
    return materials.filter(entry => selected.has(entry.key));
  } catch { return []; }
}
