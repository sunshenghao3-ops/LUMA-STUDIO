/** Balanced turntable lighting. All panels face the model, with soft light on every side. */
const target = [0, 1.1, 0];
const panel = (name, color, level, position, width = 4.2, height = 4.6) => ({ type: 'rect', name, color, level, position, target: [...target], width, height });
const ambient = (level = 22, color = '#e8edf5') => ({ type: 'ambient', name: '柔和环境补光', color, level, position: [0, 0, 0] });
const sun = (name, color, level, position) => ({ type: 'directional', name, color, level, position, target: [...target] });
export const balancedLightingPresets = [
  { name: '柔光摄影棚', description: '环绕柔光，均衡展示材质与细节', background: '#171923', lights: [
    panel('左前柔光主灯', '#fff1e2', 36, [-3.8, 3.4, 3.6]),
    panel('右前柔光补灯', '#e5edff', 27, [3.8, 2.8, 3.2]),
    panel('左后柔光补灯', '#edf2ff', 27, [-3.6, 3.0, -3.5]),
    panel('右后柔光补灯', '#fff2e8', 30, [3.5, 3.2, -3.6]), ambient(22)
  ]},
  { name: '伦勃朗布光', description: '暖色斜主光，柔和冷色补光保留暗部', background: '#141923', lights: [
    panel('暖色斜上主光', '#ffdbb7', 40, [3.5, 4.1, 3.6], 3.5, 4),
    panel('正面柔和补光', '#d8e6ff', 24, [-3.8, 2.5, 3.5]),
    panel('背面暖色补光', '#ffe6cc', 30, [-3.5, 3.5, -3.7]),
    panel('背面冷色轮廓', '#d3e1ff', 24, [3.8, 2.8, -3.4]), ambient(22)
  ]},
  { name: '产品主视觉', description: '宽幅高光与四周补光，突出结构轮廓', background: '#0e1118', lights: [
    panel('顶部条形主光', '#fff4df', 28, [0, 5.4, .6], 4.8, 2.4),
    panel('左前产品柔光', '#e2ebff', 28, [-3.8, 2.6, 3.4], 3.2, 4.6),
    panel('右前产品柔光', '#ffe9d3', 28, [3.8, 2.6, 3.4], 3.2, 4.6),
    panel('左后产品补光', '#edf2ff', 26, [-3.8, 2.7, -3.5], 3.2, 4.6),
    panel('右后产品补光', '#fff0e1', 26, [3.8, 2.7, -3.5], 3.2, 4.6), ambient(22)
  ]},
  { name: '电影氛围', description: '暖冷对比，暗面保留可读细节', background: '#10131d', lights: [
    panel('暖色剧情主光', '#ffd0a1', 36, [3.7, 3.8, 3.5]),
    panel('正面冷色补光', '#becfff', 25, [-3.7, 2.8, 3.3]),
    panel('背面冷色轮廓', '#a9c2ff', 30, [-3.6, 3.4, -3.7]),
    panel('背面暖色补光', '#ffe0bd', 25, [3.7, 2.7, -3.4]), ambient(24)
  ]},
  { name: '户外阳光', description: '温和日光搭配天空与地面反射补光', background: '#252b35', lights: [
    sun('柔和太阳光', '#fff0d5', 30, [5, 8, 4]),
    panel('前侧天空补光', '#dceaff', 22, [-3.8, 3.2, 3.4]),
    panel('后侧天空补光', '#d8e7ff', 27, [-3.8, 3.4, -3.5]),
    panel('后侧反射补光', '#fff0dc', 24, [3.8, 2.7, -3.4]), ambient(25)
  ]},
  { name: '霓虹夜景', description: '蓝紫与品红环绕，保留中性细节补光', background: '#080b16', lights: [
    panel('蓝紫主光', '#8498ff', 36, [-3.6, 3.2, 3.5]),
    panel('品红正面补光', '#f2a0d5', 27, [3.6, 2.6, 3.4]),
    panel('品红背面轮廓', '#ef8bce', 34, [3.6, 3.2, -3.6]),
    panel('蓝紫背面补光', '#9fbdff', 28, [-3.6, 2.7, -3.4]), ambient(26, '#e5e8f4')
  ]}
];
