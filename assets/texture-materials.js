/** Independent PBR texture channels for the model's authoritative base materials. */
const CHANNEL_PROPERTIES = Object.freeze({
  baseColor: 'map',
  normal: 'normalMap',
  roughness: 'roughnessMap',
  metalness: 'metalnessMap',
  ao: 'aoMap',
  emissive: 'emissiveMap',
  alpha: 'alphaMap',
  bump: 'bumpMap'
});
const COLOR_CHANNELS = new Set(['baseColor', 'emissive']);
const PACKED_COMPONENTS = Object.freeze({
  orm: { ao: 'r', roughness: 'g', metalness: 'b' },
  arm: { ao: 'r', roughness: 'g', metalness: 'b' },
  rma: { roughness: 'r', metalness: 'g', ao: 'b' }
});
const COMPONENT_INDICES = Object.freeze({ r: 0, g: 1, b: 2, a: 3 });

function slotsFor(model) {
  const slots = [];
  let meshIndex = 0;
  model.traverse(mesh => {
    if (!mesh.isMesh) return;
    const source = mesh.userData.baseMaterial || mesh.material;
    const materials = Array.isArray(source) ? source : [source];
    materials.forEach((material, materialIndex) => {
      if (!material) return;
      const name = material.name || mesh.name || '材质';
      slots.push({
        key: 'mesh:' + meshIndex + ':material:' + materialIndex,
        label: name + ' · ' + (meshIndex + 1) + '-' + (materialIndex + 1),
        material,
        mesh,
        materialIndex,
        isArray: Array.isArray(source)
      });
    });
    meshIndex += 1;
  });
  return slots;
}

function getStrength(binding) {
  const defaultValue = binding.channel === 'bump' ? 0.05 : 1;
  const value = Number(binding.strength ?? defaultValue);
  if (!Number.isFinite(value)) throw new Error('贴图强度必须是有效数字');
  const maximum = ['roughness', 'metalness', 'alpha', 'baseColor'].includes(binding.channel) ? 1 : 10;
  return Math.min(maximum, Math.max(0, value));
}

function copyTextureCoordinates(texture, reference, format, binding) {
  texture.flipY = typeof binding.flipY === 'boolean'
    ? binding.flipY
    : reference?.flipY ?? !['glb', 'gltf'].includes(String(format).toLowerCase());
  if (!reference) {
    texture.channel = 0;
    return;
  }
  for (const property of ['wrapS', 'wrapT', 'magFilter', 'minFilter', 'anisotropy', 'rotation', 'channel', 'matrixAutoUpdate', 'generateMipmaps']) {
    if (reference[property] !== undefined) texture[property] = reference[property];
  }
  for (const property of ['offset', 'repeat', 'center', 'matrix']) {
    if (texture[property]?.copy && reference[property]) texture[property].copy(reference[property]);
  }
}

function materialSummary(slots) {
  return slots.map(slot => ({
    key: slot.key,
    label: slot.label,
    materialType: slot.material.type,
    channels: Object.keys(CHANNEL_PROPERTIES).filter(channel => !!slot.material[CHANNEL_PROPERTIES[channel]])
  }));
}

export function createTextureMaterialEngine({
  TextureLoader,
  CanvasTexture,
  MeshStandardMaterial,
  SRGBColorSpace,
  NoColorSpace,
  TangentSpaceNormalMap = 0,
  ensureUV
}) {
  const models = new WeakMap();

  function getMaterials(model) {
    if (!model) return [];
    return slotsFor(model).map(({ key, label, material, mesh }) => ({ key, label, material, meshes: [mesh] }));
  }

  function stateFor(model) {
    let state = models.get(model);
    if (state) return state;
    const slots = slotsFor(model).map(slot => ({ ...slot, material: slot.material.clone() }));
    state = { slots, sources: new Map(), processed: new Map(), textures: new Set(), materials: new Set(), disposed: false };
    models.set(model, state);
    return state;
  }

  function toPBR(material) {
    if (material.isMeshStandardMaterial || material.isMeshPhysicalMaterial) return material.clone();
    const converted = new MeshStandardMaterial();
    converted.name = material.name || '';
    const directProperties = [
      'map', 'normalMap', 'normalMapType', 'bumpMap', 'bumpScale', 'aoMap', 'aoMapIntensity',
      'emissiveMap', 'emissiveIntensity', 'alphaMap', 'displacementMap', 'displacementScale',
      'displacementBias', 'lightMap', 'lightMapIntensity', 'envMap', 'envMapIntensity',
      'opacity', 'transparent', 'alphaTest', 'side', 'shadowSide', 'vertexColors',
      'flatShading', 'depthTest', 'depthWrite', 'colorWrite', 'visible', 'toneMapped',
      'blending', 'blendSrc', 'blendDst', 'blendEquation', 'premultipliedAlpha',
      'polygonOffset', 'polygonOffsetFactor', 'polygonOffsetUnits', 'dithering',
      'wireframe', 'fog'
    ];
    for (const property of directProperties) {
      if (material[property] !== undefined) converted[property] = material[property];
    }
    if (material.color) converted.color.copy(material.color);
    if (material.emissive) converted.emissive.copy(material.emissive);
    if (material.normalScale) converted.normalScale.copy(material.normalScale);
    converted.roughness = Number.isFinite(material.roughness)
      ? material.roughness
      : Number.isFinite(material.shininess) ? Math.min(1, Math.max(0.08, 1 - material.shininess / 100)) : 0.78;
    converted.metalness = Number.isFinite(material.metalness) ? material.metalness : 0;
    converted.roughnessMap = material.roughnessMap || null;
    converted.metalnessMap = material.metalnessMap || null;
    converted.userData = { ...material.userData };
    return converted;
  }

  async function loadSource(state, fileId, file) {
    const previous = state.sources.get(fileId);
    if (previous?.file === file) return previous.promise;
    const url = URL.createObjectURL(file);
    const promise = new Promise((resolve, reject) => {
      new TextureLoader().load(url, resolve, undefined, () => reject(new Error('无法读取贴图 ' + (file.name || fileId))));
    }).finally(() => URL.revokeObjectURL(url));
    const entry = { file, promise, texture: null };
    state.sources.set(fileId, entry);
    try {
      entry.texture = await promise;
      if (state.disposed) {
        entry.texture.dispose();
        throw new Error('模型已移除');
      }
      if (previous?.texture) previous.texture.dispose();
      return entry.texture;
    } catch (error) {
      if (state.sources.get(fileId) === entry) state.sources.delete(fileId);
      throw error;
    }
  }

  function transformedTexture(source, binding) {
    const component = binding.component || PACKED_COMPONENTS[binding.packing]?.[binding.channel];
    if (!component && !binding.invert) return source.clone();
    if (component && !(component in COMPONENT_INDICES)) throw new Error('贴图颜色通道无效');
    const image = source.image;
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) throw new Error('贴图没有有效尺寸');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('当前浏览器无法读取贴图通道');
    context.drawImage(image, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
    for (let offset = 0; offset < pixels.data.length; offset += 4) {
      if (component) {
        const selected = pixels.data[offset + COMPONENT_INDICES[component]];
        const value = binding.invert ? 255 - selected : selected;
        pixels.data[offset] = value;
        pixels.data[offset + 1] = value;
        pixels.data[offset + 2] = value;
      } else if (binding.invert) {
        pixels.data[offset] = 255 - pixels.data[offset];
        pixels.data[offset + 1] = 255 - pixels.data[offset + 1];
        pixels.data[offset + 2] = 255 - pixels.data[offset + 2];
      }
      pixels.data[offset + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    return new CanvasTexture(canvas);
  }

  function applyChannel(material, baseline, binding, texture) {
    const property = CHANNEL_PROPERTIES[binding.channel];
    material[property] = texture;
    if (!texture) {
      material.needsUpdate = true;
      return;
    }
    const strength = getStrength(binding);
    if (binding.channel === 'baseColor') material.color.setRGB(strength, strength, strength);
    if (binding.channel === 'roughness') material.roughness = strength;
    if (binding.channel === 'metalness') material.metalness = strength;
    if (binding.channel === 'normal') {
      material.normalMapType = TangentSpaceNormalMap;
      const direction = binding.normalFormat === 'directx' ? -1 : 1;
      material.normalScale.set(strength, strength * direction);
    }
    if (binding.channel === 'ao') material.aoMapIntensity = strength;
    if (binding.channel === 'bump') material.bumpScale = strength;
    if (binding.channel === 'emissive') {
      material.emissive.setRGB(1, 1, 1);
      material.emissiveIntensity = strength;
    }
    if (binding.channel === 'alpha') {
      material.transparent = true;
      material.opacity = strength;
      material.alphaTest = baseline.alphaTest || 0;
      material.depthWrite = false;
    }
    material.needsUpdate = true;
  }

  function releaseResources(materials, textures) {
    for (const material of materials) material.dispose();
    for (const texture of textures) texture.dispose();
  }

  function deferredRelease(materials, textures) {
    const release = () => releaseResources(materials, textures);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(release);
    else setTimeout(release, 0);
  }

  async function apply(model, bindings, files, { format } = {}) {
    if (!model) throw new Error('请先选择模型');
    const state = stateFor(model);
    const materialKeys = new Set(state.slots.map(slot => slot.key));
    const normalized = bindings.map(binding => {
      if (!(binding.channel in CHANNEL_PROPERTIES)) throw new Error('未知贴图类型 ' + binding.channel);
      const materialKey = binding.materialKey || 'all';
      if (materialKey !== 'all' && !materialKeys.has(materialKey)) throw new Error('贴图对应的材质已不存在');
      getStrength(binding);
      return { ...binding, materialKey };
    });
    const needed = new Map();
    for (const binding of normalized) {
      if (binding.fileId == null) continue;
      const file = files.get(binding.fileId);
      if (!file) throw new Error('找不到贴图 ' + (binding.fileName || binding.fileId));
      needed.set(binding.fileId, file);
    }
    const loads = await Promise.allSettled(Array.from(needed, async ([fileId, file]) => [fileId, await loadSource(state, fileId, file)]));
    const failed = loads.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    if (state.disposed) throw new Error('模型已移除');
    const sources = new Map(loads.map(result => result.value));
    const nextMaterials = new Set();
    const nextTextures = new Set();
    const nextSlots = [];
    const usedProcessingKeys = new Set();
    try {
      for (const slot of state.slots) {
        const channels = new Map();
        for (const binding of normalized) {
          if (binding.materialKey === 'all' || binding.materialKey === slot.key) channels.set(binding.channel, binding);
        }
        const material = channels.size ? toPBR(slot.material) : slot.material.clone();
        nextMaterials.add(material);
        for (const binding of channels.values()) {
          let texture = null;
          if (binding.fileId != null) {
            const component = binding.component || PACKED_COMPONENTS[binding.packing]?.[binding.channel] || '';
            const processingKey = JSON.stringify([binding.fileId, component, !!binding.invert]);
            const source = sources.get(binding.fileId);
            let processed = state.processed.get(processingKey);
            if (!processed || processed.source !== source) {
              const prepared = transformedTexture(source, binding);
              processed?.texture.dispose();
              processed = { source, texture: prepared };
              state.processed.set(processingKey, processed);
            }
            usedProcessingKeys.add(processingKey);
            texture = processed.texture.clone();
            nextTextures.add(texture);
            const reference = slot.material[CHANNEL_PROPERTIES[binding.channel]] || slot.material.map;
            copyTextureCoordinates(texture, reference, format, binding);
            texture.colorSpace = COLOR_CHANNELS.has(binding.channel) ? SRGBColorSpace : NoColorSpace;
            texture.name = binding.fileName || needed.get(binding.fileId)?.name || binding.fileId;
            texture.userData = { ...texture.userData, lumaChannel: binding.channel, lumaFileId: binding.fileId };
            texture.needsUpdate = true;
          }
          applyChannel(material, slot.material, binding, texture);
        }
        nextSlots.push({ ...slot, material });
      }
      // UV generation is needed only for meshes receiving an uploaded map.
      for (const mesh of new Set(nextSlots.filter(slot => Object.values(CHANNEL_PROPERTIES).some(property => nextTextures.has(slot.material[property]))).map(slot => slot.mesh))) {
        ensureUV?.(mesh.geometry);
      }
      const replacements = new Map();
      for (const slot of nextSlots) {
        if (slot.isArray) {
          if (!replacements.has(slot.mesh)) {
            const original = slot.mesh.userData.baseMaterial || slot.mesh.material;
            replacements.set(slot.mesh, original.slice());
          }
          replacements.get(slot.mesh)[slot.materialIndex] = slot.material;
        } else {
          replacements.set(slot.mesh, slot.material);
        }
      }
      for (const [mesh, material] of replacements) mesh.userData.baseMaterial = material;
    } catch (error) {
      releaseResources(nextMaterials, nextTextures);
      throw error;
    }
    deferredRelease(state.materials, state.textures);
    state.materials = nextMaterials;
    state.textures = nextTextures;
    for (const [key, entry] of state.processed) {
      if (!usedProcessingKeys.has(key)) {
        entry.texture.dispose();
        state.processed.delete(key);
      }
    }
    for (const [fileId, entry] of state.sources) {
      if (!needed.has(fileId)) {
        entry.texture?.dispose();
        state.sources.delete(fileId);
      }
    }
    return materialSummary(nextSlots);
  }

  function dispose(model) {
    const state = models.get(model);
    if (!state) return;
    state.disposed = true;
    releaseResources(state.materials, state.textures);
    for (const slot of state.slots) slot.material.dispose();
    for (const entry of state.sources.values()) entry.texture?.dispose();
    for (const entry of state.processed.values()) entry.texture.dispose();
    state.sources.clear();
    state.processed.clear();
    models.delete(model);
  }

  return { getMaterials, apply, dispose };
}
