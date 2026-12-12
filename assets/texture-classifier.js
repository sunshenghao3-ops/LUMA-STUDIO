/** Supported independent material channels. Packed maps are expanded before assignment. */
export const CHANNELS = Object.freeze([
  { id: 'baseColor', label: '基础颜色', property: 'map' },
  { id: 'normal', label: '法线', property: 'normalMap' },
  { id: 'roughness', label: '粗糙度', property: 'roughnessMap' },
  { id: 'metalness', label: '金属度', property: 'metalnessMap' },
  { id: 'ao', label: '环境遮蔽 AO', property: 'aoMap' },
  { id: 'emissive', label: '自发光', property: 'emissiveMap' },
  { id: 'alpha', label: '透明度', property: 'alphaMap' },
  { id: 'bump', label: '高度 / 凹凸', property: 'bumpMap' }
].map(channel => Object.freeze(channel)));

function unknown(reason = '文件名未标明贴图类型，请手动指定') {
  return { channel: null, confidence: 0, reason };
}

function filenameWords(name) {
  const basename = String(name || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  return basename
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, ' ')
    .trim();
}

/** Filename recognition never treats generic specular/reflection maps as metalness. */
export function classifyTextureName(name) {
  const words = filenameWords(name);
  if (!words) return unknown();
  const tokens = new Set(words.split(/\s+/));
  const has = (...candidates) => candidates.some(candidate => tokens.has(candidate));
  const contains = expression => expression.test(words);
  const compact = words.replace(/\s+/g, '');

  let packing;
  if (has('orm') || contains(/occlusion\s*roughness\s*(?:metallic|metalness)/)) packing = 'orm';
  if (has('arm') || contains(/ambient\s*roughness\s*(?:metallic|metalness)/)) packing = 'arm';
  if (has('rma') || contains(/roughness\s*(?:metallic|metalness)\s*(?:ao|ambient|occlusion)/)) packing = 'rma';
  if (packing) {
    return {
      channel: null,
      confidence: 0.99,
      reason: `文件名标明 ${packing.toUpperCase()} 合并贴图`,
      packing
    };
  }

  const matches = [];
  const add = (channel, matched, extras = {}) => {
    if (matched) matches.push({ channel, confidence: 0.98, ...extras });
  };
  const normal = has('normal', 'normals', 'normalmap', 'norm', 'nrm', 'nor', 'normaldx', 'normalgl') ||
    contains(/normal\s+(?:map|dx|gl|directx|opengl)/) || contains(/法线|法向/);
  const normalFormat = has('normaldx', 'directx', 'dx') || contains(/direct\s*x/) ? 'directx' : 'opengl';
  const gloss = has('gloss', 'glossiness', 'smoothness', 'smooth', 'glossmap') || contains(/光滑度|光泽度|光泽贴图/);
  add('normal', normal, { normalFormat });
  add('baseColor', has('basecolor', 'basecolour', 'albedo', 'diffuse', 'diff', 'color', 'colour', 'col', 'basecolormap') ||
    contains(/基础色|基础颜色|基本色|底色|颜色贴图|色彩贴图|漫反射|色彩|颜色/));
  add('roughness', has('roughness', 'rough', 'roughnessmap') || contains(/粗糙度|粗糙/) || gloss, { invert: gloss });
  add('metalness', has('metallic', 'metalness', 'metal', 'metallicmap', 'metalnessmap') || contains(/金属度|金属性|金属贴图/));
  add('ao', has('ao', 'occlusion', 'ambientocclusion', 'aomap') || contains(/ambient\s+occlusion|环境遮蔽|环境遮挡|环境光遮蔽|环境闭塞/));
  add('emissive', has('emissive', 'emission', 'emit', 'emissivemap', 'emissionmap') || contains(/自发光|发光贴图|发光/));
  add('alpha', has('alpha', 'opacity', 'transparent', 'transparency', 'cutout', 'alphamap', 'opacitymap') || contains(/透明度|不透明度|透明贴图|镂空/));
  add('bump', has('height', 'bump', 'displacement', 'displace', 'heightmap', 'bumpmap', 'displacementmap') || contains(/高度贴图|高度图|凹凸|置换/));

  if (matches.length > 1) return unknown('文件名包含多种材质属性，请指定通道或合并贴图格式');
  if (matches.length === 1) {
    const result = matches[0];
    const label = CHANNELS.find(channel => channel.id === result.channel).label;
    return { ...result, reason: gloss ? '文件名标明光滑度，将反转为粗糙度' : `根据文件名识别为${label}` };
  }

  // Short suffixes are accepted only after a meaningful asset name and an explicit separator.
  const suffix = words.match(/^.*[a-z\u3400-\u9fff].*\s+(bc|n|r|m|d|h)(?:\s+\d+k)?$/);
  const suffixChannels = { bc: 'baseColor', d: 'baseColor', n: 'normal', r: 'roughness', m: 'metalness', h: 'bump' };
  if (suffix) {
    const channel = suffixChannels[suffix[1]];
    return {
      channel,
      confidence: 0.85,
      reason: `根据文件名后缀 ${suffix[1].toUpperCase()} 识别，请核对`,
      ...(channel === 'normal' ? { normalFormat } : {})
    };
  }
  if (has('specular', 'spec', 'reflection', 'reflectivity') || /高光|反射/.test(compact)) {
    return unknown('高光 / 反射贴图需要确认材质工作流，请手动指定');
  }
  return unknown();
}

async function loadSample(file) {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file, { resizeWidth: 64, resizeHeight: 64, resizeQuality: 'medium' });
    return { image: bitmap, release: () => bitmap.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('图片无法解码'));
      element.src = url;
    });
    return { image, release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/** Local thumbnail analysis only suggests tangent-space normals; gray maps stay unassigned. */
export async function classifyTexture(file) {
  const named = classifyTextureName(file?.name);
  if (named.channel || named.packing || named.reason !== '文件名未标明贴图类型，请手动指定') return named;
  if (typeof document === 'undefined') return named;

  let sample;
  try {
    sample = await loadSample(file);
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return named;
    context.drawImage(sample.image, 0, 0, 64, 64);
    const pixels = context.getImageData(0, 0, 64, 64).data;
    let count = 0, redSum = 0, greenSum = 0, blueSum = 0, blueHemisphere = 0, normalLength = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (pixels[offset + 3] < 128) continue;
      const red = pixels[offset], green = pixels[offset + 1], blue = pixels[offset + 2];
      count++;
      redSum += red;
      greenSum += green;
      blueSum += blue;
      if (blue >= 160 && blue > red + 15 && blue > green + 15) blueHemisphere++;
      const length = Math.hypot(red / 127.5 - 1, green / 127.5 - 1, blue / 127.5 - 1);
      if (length >= 0.75 && length <= 1.15) normalLength++;
    }
    if (count < 128) return named;
    const redMean = redSum / count, greenMean = greenSum / count, blueMean = blueSum / count;
    if (redMean >= 100 && redMean <= 155 && greenMean >= 100 && greenMean <= 155 &&
        blueMean >= 195 && blueHemisphere / count >= 0.85 && normalLength / count >= 0.85) {
      return {
        channel: 'normal',
        confidence: 0.72,
        normalFormat: 'opengl',
        reason: '颜色分布接近切线空间法线，请确认类型和法线方向'
      };
    }
    return unknown('图片特征不足以确定材质属性，请手动指定');
  } catch {
    return unknown('图片暂时无法分析，请手动指定类型');
  } finally {
    sample?.release();
  }
}
