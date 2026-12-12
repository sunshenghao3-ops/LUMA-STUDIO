/** Unlit, non-destructive inspection of the model's original texture channels. */
const CHANNELS = Object.freeze({
  baseColor: { property: 'map', component: 'rgb' },
  normalMap: { property: 'normalMap', component: 'rgb' },
  roughness: { property: 'roughnessMap', component: 'g' },
  metalness: { property: 'metalnessMap', component: 'b' }
});
const scalar = (value, fallback) => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;

export function isChannelMode(mode) { return Object.hasOwn(CHANNELS, mode); }

/** The caller owns returned materials and must dispose them on view replacement.
 * Texture references are borrowed; no source material, image or texture is changed.
 * A map is shown at its stored strength, without material multipliers. When absent,
 * the corresponding material constant is shown (flat purple for missing normals).
 */
export function createChannelPreviewFactory({ MeshBasicMaterial, SRGBColorSpace = 'srgb' }) {
  function create(source, mode) {
    if (Array.isArray(source)) return source.map(material => create(material, mode));
    const channel = CHANNELS[mode];
    if (!channel) throw new Error('未知单通道预览：' + mode);
    const original = source || {};
    const data = mode !== 'baseColor';
    const texture = original[channel.property] || null;
    const material = new MeshBasicMaterial({ toneMapped: false, fog: false });
    material.name = (original.name || '材质') + ' · ' + mode;
    material.map = texture;
    material.color.setRGB(1, 1, 1);
    if (!texture) {
      if (mode === 'baseColor' && original.color) material.color.copy(original.color);
      if (mode === 'normalMap') material.color.setRGB(.5, .5, 1);
      if (mode === 'roughness') {
        const value = scalar(original.roughness, 1); material.color.setRGB(value, value, value);
      }
      if (mode === 'metalness') {
        const value = scalar(original.metalness, 0); material.color.setRGB(value, value, value);
      }
    }
    // Alpha controls preserve cutout geometry, without leaking other shading channels.
    for (const property of ['side', 'shadowSide', 'visible', 'alphaTest', 'alphaHash', 'alphaToCoverage', 'transparent', 'opacity', 'depthTest', 'depthWrite', 'colorWrite', 'clippingPlanes', 'clipIntersection', 'polygonOffset', 'polygonOffsetFactor', 'polygonOffsetUnits']) {
      if (original[property] !== undefined) material[property] = original[property];
    }
    material.alphaMap = original.alphaMap || null;
    material.vertexColors = !data && !texture && !!original.vertexColors;
    material.userData = { lumaChannelPreview: true, channel: mode, hasTexture: !!texture };
    const needsBaseAlpha = data && original.map && (original.alphaTest > 0 || original.transparent || original.alphaHash);
    const alphaTexture = needsBaseAlpha ? original.map : null;
    const alphaChannel = alphaTexture?.channel || 0;
    if (alphaTexture && alphaChannel > 0) material.defines = { ['USE_UV' + alphaChannel]: '' };
    const srgbData = data && texture?.colorSpace === SRGBColorSpace;
    material.customProgramCacheKey = () => ['luma-channel-v1', mode, !!texture, srgbData, !!alphaTexture, alphaChannel].join(':');
    material.onBeforeCompile = shader => {
      if (alphaTexture) {
        const transform = alphaTexture.matrix.clone();
        if (alphaTexture.matrixAutoUpdate) transform.setUvTransform(alphaTexture.offset.x, alphaTexture.offset.y, alphaTexture.repeat.x, alphaTexture.repeat.y, alphaTexture.rotation, alphaTexture.center.x, alphaTexture.center.y);
        shader.uniforms.lumaChannelAlphaTexture = { value: alphaTexture };
        shader.uniforms.lumaChannelAlphaTransform = { value: transform };
        shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nuniform mat3 lumaChannelAlphaTransform;\nvarying vec2 vLumaChannelAlphaUv;');
        shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvLumaChannelAlphaUv = (lumaChannelAlphaTransform * vec3(' + (alphaChannel ? 'uv' + alphaChannel : 'uv') + ', 1.0)).xy;');
        shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D lumaChannelAlphaTexture;\nvarying vec2 vLumaChannelAlphaUv;');
      }
      if (data) {
        let read = 'diffuseColor.a = opacity;';
        if (texture) {
          // NoColorSpace maps sample raw bytes. Handle an incorrectly sRGB-tagged
          // data map without changing it: undo the GPU's sRGB decode for inspection.
          read += '\nvec3 lumaChannelSample = texture2D(map, vMapUv).rgb;';
          if (srgbData) read += '\nlumaChannelSample = sRGBTransferOETF(vec4(lumaChannelSample,1.0)).rgb;';
          read += channel.component === 'rgb' ? '\ndiffuseColor.rgb = lumaChannelSample;' : '\ndiffuseColor.rgb = vec3(lumaChannelSample.' + channel.component + ');';
        }
        if (alphaTexture) read += '\ndiffuseColor.a *= texture2D(lumaChannelAlphaTexture, vLumaChannelAlphaUv).a;';
        shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', read);
        // Data values are display values: a stored 0.5 must show as 128, not 188.
        shader.fragmentShader = shader.fragmentShader.replace('#include <colorspace_fragment>', '/* Raw channel display: intentionally no output transfer. */');
      }
    };
    return material;
  }
  return { create, isChannelMode };
}
