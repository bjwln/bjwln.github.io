/* ============================================================
   几猫港区 · Jimao Port —— 浏览器 FPS
   灵感致敬小红书 @7Hui「几猫」概念演示(复刻练习)
   Three.js r152 · 枪械模型: Quaternius「Low Poly Animated Guns」(CC0) · 贴图与音效由代码实时生成 · 本地运行无联网
   ============================================================ */
import * as THREE from '/js/lib/three.module.min.js';
import { GLTFLoader } from '/js/lib/addons/loaders/GLTFLoader.js';

/* ---------- 小工具 ---------- */
const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const fmtTime = s => { s = Math.max(0, Math.ceil(s)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };

const stage = $('jm-stage');
const IS_TOUCH = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

/* ---------- 全局状态 ---------- */
const MISSION_TIME = 342; // 05:42
const phase = { cur: 'loading' };
const game = {
  elapsed: 0, remaining: MISSION_TIME,
  hp: 100, lastHurt: -99,
  mag: 30, reserve: 150,
  kills: 0, shots: 0, hits: 0,
  relaysDone: 0, extract: false, firstContact: false, lowSaid: false,
  introFired: [false, false, false, false], warn60: false, tipReload: false,
};
const DIFFS = {
  easy: { dmg: .55, rof: 1.35, vision: .8, regen: 10 },
  normal: { dmg: 1, rof: 1, vision: 1, regen: 6 },
  hard: { dmg: 1.5, rof: .72, vision: 1.18, regen: 3.5 },
};
let diff = DIFFS.normal;
const settings = Object.assign(
  { sens: 1, vol: 0.8, quality: IS_TOUCH ? 'low' : 'high', difficulty: 'normal' },
  JSON.parse(localStorage.getItem('jm-settings') || '{}')
);
const saveSettings = () => localStorage.setItem('jm-settings', JSON.stringify(settings));

/* ============================================================
   音频:全部由 WebAudio 程序化合成
   ============================================================ */
const AudioFX = (() => {
  let ctx = null, master = null, noiseBuf = null;
  let ambNodes = null, ambIndoor = false;
  function init() {
    if (ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = settings.vol * 0.9;
    master.connect(ctx.destination);
    const len = ctx.sampleRate * 1.5;
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }
  function resume() { if (ctx && ctx.state === 'suspended') ctx.resume(); }
  /* 采样:从音频文件解码出来的缓冲(长铳的换弹/拉栓声用的是实录音频) */
  const buffers = {};
  function loadSample(name, url) {
    if (!ctx || buffers[name]) return Promise.resolve(!!buffers[name]);
    return fetch(url).then(r => { if (!r.ok) throw new Error('http ' + r.status); return r.arrayBuffer(); })
      .then(ab => ctx.decodeAudioData(ab))
      .then(buf => { buffers[name] = buf; return true; })
      .catch(e => { console.warn('[jimao] 音频采样加载失败:' + name, e); return false; });
  }
  function sample(name, { gain = 1, rate = 1, when = 0 } = {}) {
    const b = buffers[name];
    if (!ctx || !b) return false;
    const src = ctx.createBufferSource(); src.buffer = b; src.playbackRate.value = rate;
    const g = ctx.createGain(); g.gain.value = gain;
    src.connect(g); g.connect(master);
    src.start(ctx.currentTime + when);
    return true;
  }
  function noise({ f = 1000, type = 'bandpass', q = 1, peak = .5, dec = .1, when = 0, dur = .3 }) {
    if (!ctx) return;
    const t0 = ctx.currentTime + when;
    const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + .005);
    g.gain.exponentialRampToValueAtTime(.001, t0 + dec);
    src.connect(fl); fl.connect(g); g.connect(master);
    src.start(t0); src.stop(t0 + Math.max(dur, dec) + .05);
  }
  function tone({ f = 440, f2, dur = .12, type = 'sine', peak = .25, when = 0 }) {
    if (!ctx) return;
    const t0 = ctx.currentTime + when;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f, t0);
    if (f2) o.frequency.exponentialRampToValueAtTime(Math.max(1, f2), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + .008);
    g.gain.exponentialRampToValueAtTime(.001, t0 + dur);
    o.connect(g); g.connect(master);
    o.start(t0); o.stop(t0 + dur + .05);
  }
  return {
    init, resume, loadSample, sample,
    hasSample: n => !!buffers[n],
    setVol(v) { if (master) master.gain.value = v * 0.9; },
    shot() {
      noise({ f: 760, q: .8, peak: .8, dec: .11 });
      noise({ f: 3400, type: 'highpass', peak: .3, dec: .05 });
      tone({ f: 120, f2: 44, dur: .1, type: 'triangle', peak: .5 });
      noise({ f: 430, type: 'lowpass', peak: .24, dec: .36, when: .02 }); // 湿区回响尾
    },
    shotPistol() {
      noise({ f: 1100, q: .8, peak: .62, dec: .05 });
      noise({ f: 3600, type: 'highpass', peak: .26, dec: .03 });
      tone({ f: 150, f2: 55, dur: .08, type: 'triangle', peak: .4 });
    },
    shotSniper() {   // 大威力单发:更低、更响、尾巴更长
      noise({ f: 520, q: .7, peak: 1, dec: .16 });
      noise({ f: 2600, type: 'highpass', peak: .34, dec: .06 });
      tone({ f: 92, f2: 32, dur: .16, type: 'triangle', peak: .65 });
      noise({ f: 300, type: 'lowpass', peak: .3, dec: .7, when: .03 });
      noise({ f: 150, type: 'lowpass', peak: .22, dec: 1.1, when: .12 });
    },
    bolt(close) {    // 拉栓:抬起解锁 / 推回闭锁
      if (close) {
        noise({ f: 2400, q: 5, peak: .18, dec: .05 });
        tone({ f: 620, f2: 260, dur: .045, type: 'square', peak: .1 });
        noise({ f: 800, type: 'lowpass', peak: .12, dec: .07, when: .03 });
      } else {
        noise({ f: 3600, q: 6, peak: .14, dec: .04 });
        tone({ f: 900, f2: 520, dur: .035, type: 'square', peak: .08 });
      }
    },
    horn() {
      tone({ f: 116, f2: 96, dur: 1.6, type: 'sawtooth', peak: .2 });
      tone({ f: 174, f2: 142, dur: 1.6, type: 'sawtooth', peak: .1, when: .06 });
    },
    enemyShot(d) {
      const k = clamp(1 - d / 55, .12, 1);
      noise({ f: clamp(2400 - d * 30, 500, 2400), type: 'lowpass', peak: .5 * k, dec: .12 });
      tone({ f: 100, f2: 40, dur: .1, type: 'triangle', peak: .3 * k });
    },
    dog() { // 锈犬吠:两声短促电犬叫
      tone({ f: 190, f2: 95, dur: .12, type: 'sawtooth', peak: .2 });
      noise({ f: 520, type: 'lowpass', peak: .16, dec: .09, when: .02 });
      tone({ f: 165, f2: 72, dur: .1, type: 'sawtooth', peak: .16, when: .15 });
    },
    gull() { // 夜鸥鸣:高频下俯啁啾
      tone({ f: 1500, f2: 720, dur: .22, type: 'sawtooth', peak: .09 });
      tone({ f: 1850, f2: 950, dur: .18, type: 'sawtooth', peak: .06, when: .06 });
    },
    bite() { // 咬合:闷击
      noise({ f: 240, type: 'lowpass', peak: .5, dec: .1 });
      tone({ f: 70, f2: 40, dur: .12, type: 'triangle', peak: .35 });
    },
    tele() { // Saltline telegraph:开火前 0.5s 的预警提示音
      tone({ f: 1180, dur: .07, type: 'square', peak: .09 });
      tone({ f: 1180, dur: .07, type: 'square', peak: .09, when: .12 });
    },
    boom() { // 夜鸥坠机爆炸
      noise({ f: 90, type: 'lowpass', peak: .8, dec: .5 });
      noise({ f: 1200, type: 'bandpass', q: .7, peak: .45, dec: .22, when: .01 });
      tone({ f: 80, f2: 30, dur: .5, type: 'triangle', peak: .45 });
    },
    bang() { // 远处集装箱被撞的金属闷响(Saltline ambient container_bang)
      noise({ f: 300, type: 'bandpass', q: 2.4, peak: .2, dec: .3 });
      tone({ f: 170, f2: 70, dur: .4, type: 'triangle', peak: .16 });
      noise({ f: 900, type: 'bandpass', q: 3, peak: .09, dec: .5, when: .04 });
    },
    thunderAt(delay = 0) { // Saltline thunder:滚雷,声音比光晚到
      noise({ f: 110, type: 'lowpass', peak: .45, dec: 1.6, when: delay, dur: 2.2 });
      noise({ f: 60, type: 'lowpass', peak: .4, dec: 2.4, when: delay + .12, dur: 2.8 });
      tone({ f: 46, f2: 28, dur: 1.8, type: 'triangle', peak: .28, when: delay + .05 });
    },
    dry() { tone({ f: 1500, dur: .03, type: 'square', peak: .1 }); noise({ f: 2000, type: 'highpass', peak: .08, dec: .03 }); },
    reload() {
      noise({ f: 900, peak: .2, dec: .05, when: .15 });
      noise({ f: 650, peak: .22, dec: .07, when: .95 }); tone({ f: 260, f2: 130, dur: .08, type: 'square', peak: .1, when: .95 });
      noise({ f: 1200, peak: .25, dec: .07, when: 1.75 });
    },
    tick(kill) {
      tone({ f: 2200, f2: 1800, dur: .05, type: 'square', peak: .16 });
      if (kill) tone({ f: 660, f2: 260, dur: .14, type: 'sine', peak: .22, when: .03 });
    },
    hurt() { noise({ f: 300, type: 'lowpass', peak: .45, dec: .13 }); tone({ f: 90, f2: 55, dur: .16, type: 'triangle', peak: .3 }); },
    step() { noise({ f: rand(360, 460), type: 'lowpass', peak: .1, dec: .07 }); },
    zap() { noise({ f: 2600, q: 3, peak: .3, dec: .22 }); tone({ f: 1700, f2: 240, dur: .22, type: 'sawtooth', peak: .12 }); },
    objective() { tone({ f: 660, dur: .12, peak: .2 }); tone({ f: 880, dur: .16, peak: .2, when: .12 }); },
    ui() { tone({ f: 1050, dur: .04, type: 'square', peak: .08 }); },
    warn() { tone({ f: 880, dur: .1, type: 'square', peak: .14 }); tone({ f: 880, dur: .1, type: 'square', peak: .14, when: .18 }); },
    pick() { tone({ f: 700, dur: .06, type: 'square', peak: .1 }); tone({ f: 1050, dur: .09, type: 'square', peak: .12, when: .07 }); },
    radio() { tone({ f: 1350, dur: .05, type: 'square', peak: .05 }); tone({ f: 1350, dur: .05, type: 'square', peak: .05, when: .08 }); },
    win() { [523, 659, 784, 1046].forEach((f, i) => tone({ f, dur: .18, peak: .18, when: i * .14 })); },
    lose() { tone({ f: 220, f2: 90, dur: .7, type: 'sawtooth', peak: .2 }); },
    ambStart() {
      if (!ctx || ambNodes) return;
      const mk = (freq, type, g0) => {
        const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
        const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = freq;
        const g = ctx.createGain(); g.gain.value = 0;
        g.gain.linearRampToValueAtTime(g0, ctx.currentTime + 1.6);
        src.connect(fl); fl.connect(g); g.connect(master); src.start();
        return { src, g };
      };
      ambNodes = [mk(260, 'lowpass', .05), mk(1500, 'highpass', .075)];
    },
    setIndoor(on) {
      if (!ambNodes || ambIndoor === on) return;
      ambIndoor = on;
      try { // 屋檐下:雨的沙沙声压低,低频轰鸣略抬
        ambNodes[1].g.gain.linearRampToValueAtTime(on ? .026 : .075, ctx.currentTime + .7);
        ambNodes[0].g.gain.linearRampToValueAtTime(on ? .072 : .05, ctx.currentTime + .7);
      } catch (e) { }
    },
    ambStop() {
      if (!ambNodes) return;
      ambNodes.forEach(n => { try { n.g.gain.linearRampToValueAtTime(0, ctx.currentTime + .4); n.src.stop(ctx.currentTime + .5); } catch (e) { } });
      ambNodes = null; ambIndoor = false;
    },
  };
})();

/* ============================================================
   渲染器 / 场景
   ============================================================ */
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', alpha: false });
} catch (e) {
  $('jm-webgl-err').hidden = false;
  $('jm-loading').hidden = true;
  throw e;
}
renderer.domElement.classList.add('jm-canvas');
stage.insertBefore(renderer.domElement, stage.firstChild);
renderer.outputColorSpace = THREE.SRGBColorSpace;
// Saltline 管线:场景渲成线性 HDR,ACES/AgX 调色挪进合成 pass(见 GRADE_PASS)
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

/* —— Saltline 后期链:HDR → Bloom → 调色合成(EffectComposer 组件在 boot 动态加载,失败回退直渲) —— */
let composer = null, bloomPass = null, gradePass = null, godRayPass = null;

/* 调色合成(逐行对照 artifact 最终合成 pass):径向色差 → 曝光 → ACES×AgX punchy →
   分色调(teal 阴影/暖高光) → S 曲线 → 抬黑 → 饱和度 → 暗角 → 受击红边 → sRGB → 颗粒+去带抖动 */
const GRADE_PASS = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uExposure: { value: 1.1 },
    uAgxMix: { value: .25 },
    uVignette: { value: .3 },
    uGrain: { value: .02 },
    uCA: { value: .0013 },
    uAspect: { value: 1.78 },
    uDamage: { value: 0 },
    uLowHealth: { value: 0 },
    uAds: { value: 0 },
    uFlash: { value: 0 },
    uSunUv: { value: new THREE.Vector2(.5, .5) },
    uSunVis: { value: 0 },
    uSunCol: { value: new THREE.Vector3(.64, .46, .27) },
    uFlare: { value: .16 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
precision highp float;
varying vec2 vUv;
uniform sampler2D tDiffuse;
uniform float uTime, uExposure, uAgxMix, uVignette, uGrain, uCA, uAspect;
uniform float uDamage, uLowHealth, uAds, uFlash;
uniform vec2 uSunUv;
uniform float uSunVis, uFlare;
uniform vec3 uSunCol;
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// ---- AgX(Filament/Blender fit,punchy) ----
const mat3 SL_REC2020_TO_SRGB = mat3(vec3(1.6605, -0.1246, -0.0182), vec3(-0.5876, 1.1329, -0.1006), vec3(-0.0728, -0.0083, 1.1187));
const mat3 SL_SRGB_TO_REC2020 = mat3(vec3(0.6274, 0.0691, 0.0164), vec3(0.3293, 0.9195, 0.0880), vec3(0.0433, 0.0113, 0.8956));
vec3 slAgxContrast(vec3 x){ vec3 x2 = x * x; vec3 x4 = x2 * x2; return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; }
vec3 slAgx(vec3 color){
  const mat3 inset = mat3(vec3(0.856627153315983, 0.137318972929847, 0.11189821299995), vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903), vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859));
  const mat3 outset = mat3(vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826), vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294), vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405));
  const float minEv = -12.47393, maxEv = 4.026069;
  color = inset * (SL_SRGB_TO_REC2020 * color);
  color = clamp((log2(max(color, 1e-10)) - minEv) / (maxEv - minEv), 0.0, 1.0);
  color = slAgxContrast(color);
  float l = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = pow(max(color, vec3(0.0)), vec3(1.18));
  color = l + (color - l) * 1.22;
  color = outset * color;
  color = pow(max(color, vec3(0.0)), vec3(2.2));
  return clamp(SL_REC2020_TO_SRGB * color, 0.0, 1.0);
}
// ---- ACES(Hill fit) ----
vec3 slRRTODT(vec3 v){ vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
vec3 slAces(vec3 c){
  const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  return clamp(outM * slRRTODT(inM * (c * 1.3)), 0.0, 1.0);
}
vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
// ---- 太阳光斑(逐行对照 artifact flare():眩光 + 衍射刺 + 轴向 ghost + 反侧光环) ----
vec3 flare(vec2 uv, vec2 sun, float vis){
  vec2 asp = vec2(uAspect, 1.0);
  vec2 p = (uv - 0.5) * asp, s = (sun - 0.5) * asp;
  vec2 dv = p - s; float r = length(dv);
  vec3 c = vec3(0.0);
  float ang = atan(dv.y, dv.x);
  float spikes = pow(abs(cos(ang * 3.0 + 0.4)), 24.0) + 0.6 * pow(abs(cos(ang * 4.0 - 1.1)), 40.0);
  c += uSunCol * (0.020 / (r * r * 9.0 + 0.010) + 0.10 * exp(-r * 3.2));
  c += uSunCol * spikes * 0.30 * exp(-r * 5.5);
  vec3 g = vec3(0.0);
  float k0 = length(p + s * 0.38);  g += vec3(0.30, 0.75, 0.55) * smoothstep(0.085, 0.06, k0) * 0.050;
  float k1 = length(p + s * 0.82);  g += vec3(0.85, 0.45, 0.25) * smoothstep(0.045, 0.030, k1) * 0.075;
  float k2 = length(p + s * 1.35);  g += vec3(0.35, 0.50, 0.95) * smoothstep(0.17, 0.12, k2) * (0.4 + 0.6 * smoothstep(0.05, 0.16, k2)) * 0.040;
  float k3 = length(p - s * 0.45);  g += vec3(0.80, 0.70, 0.35) * smoothstep(0.030, 0.018, k3) * 0.060;
  float hr = length(p + s * 0.15);
  g += vec3(0.45, 0.55, 0.85) * exp(-pow((hr - 0.52) * 16.0, 2.0)) * 0.035 * smoothstep(0.1, 0.5, length(s));
  c += g * uSunCol * 2.4;
  return c * vis;
}
void main(){
  vec2 c = vUv - 0.5;
  float r2 = dot(c * vec2(uAspect, 1.0), c * vec2(uAspect, 1.0)) / (0.25 * (uAspect * uAspect + 1.0));
  // 径向色差(受击时略增)
  vec2 off = c * r2 * (uCA + uDamage * 0.006);
  vec3 col = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
  // 太阳光斑(遮挡测试在 JS 侧做)
  if (uSunVis > 0.002) col += flare(vUv, uSunUv, uSunVis) * uFlare;
  // 曝光(眼适应在 JS 侧测光)
  col *= uExposure;
  col += vec3(1.0, 0.97, 0.9) * uFlash * 2.5;
  // filmic:ACES 出燃烧的橙,AgX 让高光滚落到白;原作 25% AgX
  col = mix(slAces(col), slAgx(col), uAgxMix);
  // ---- grade(display-linear) ----
  float l = luma(col);
  vec3 sh = vec3(0.80, 1.01, 1.13), hi = vec3(1.07, 1.0, 0.90);
  col *= mix(sh, hi, smoothstep(0.03, 0.55, l));
  col = mix(col, col * col * (3.0 - 2.0 * col), 0.22);
  col = col * 0.988 + vec3(0.006, 0.0085, 0.011);
  float sat = (1.0 - 0.65 * uLowHealth) * (1.0 - 0.5 * uDamage);
  l = luma(col);
  col = mix(vec3(l), col, sat);
  float vig = uVignette + uLowHealth * 0.55 + uAds * 0.22;
  float vr = smoothstep(0.15 - uAds * 0.08, 1.05, r2);
  col *= 1.0 - vig * vr * vr * (3.0 - 2.0 * vr);
  float edge = smoothstep(0.18, 1.0, r2);
  col = mix(col, vec3(0.55, 0.02, 0.01) * (0.35 + l), clamp(uDamage * edge * 0.85 + uLowHealth * edge * edge * 0.25 * (0.75 + 0.25 * sin(uTime * 5.0)), 0.0, 1.0));
  col = toSRGB(clamp(col, 0.0, 1.0));
  // 动态胶片颗粒(亮度加权)+ 去带抖动(Saltline iA pass 折叠)
  vec2 seed = gl_FragCoord.xy + fract(uTime * vec2(7.31, 3.17)) * vec2(311.7, 173.3);
  float g = hash12(seed) + hash12(seed + 57.3) - 1.0;
  l = dot(col, vec3(0.299, 0.587, 0.114));
  col += g * uGrain * mix(1.0, 0.30, smoothstep(0.25, 0.9, l)) * (0.35 + 0.65 * smoothstep(0.0, 0.08, l));
  col += (hash12(gl_FragCoord.xy * 1.37 + 11.0) + hash12(gl_FragCoord.xy * 0.71 + 3.0) - 1.0) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`,
};

/* —— 体积光 god-ray:从太阳屏幕位置径向采样,亮部(云缝/太阳盘)拖出光柱 ——
   48 步径向累积,亮度阈值滤出天空亮部,遮挡与可见度由 JS 逐帧计算 */
const GODRAY_PASS = {
  uniforms: {
    tDiffuse: { value: null },
    uSunUv: { value: new THREE.Vector2(.5, .5) },
    uVisible: { value: 0 },
    uIntensity: { value: .35 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
precision highp float;
varying vec2 vUv;
uniform sampler2D tDiffuse;
uniform vec2 uSunUv;
uniform float uVisible, uIntensity;
void main(){
  vec4 base = texture2D(tDiffuse, vUv);
  // IGN 哈希抖动起始步:消除径向采样的步进 aliasing(Saltline volumetric 同款手法)
  vec3 p3 = fract(vec3(gl_FragCoord.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  float jit = fract((p3.x + p3.y) * p3.z);
  vec2 delta = (uSunUv - vUv) * (1.0 / 64.0);
  vec2 uv = vUv + delta * jit;
  float decay = 1.0;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 64; i++) {
    uv += delta;
    if (uv.x < -0.02 || uv.x > 1.02 || uv.y < -0.02 || uv.y > 1.02) continue;
    vec3 s = texture2D(tDiffuse, uv).rgb;
    float lum = dot(s, vec3(0.2126, 0.7152, 0.0722));
    acc += s * smoothstep(2.0, 8.0, lum) * decay;
    decay *= 0.945;
  }
  gl_FragColor = vec4(base.rgb + acc / 64.0 * uIntensity * uVisible, base.a);
}`,
};

const scene = new THREE.Scene();
const FOG_COLOR = 0xacb4bc; // Saltline 式冷灰蓝浓雾(原版 .42,.47,.52:远景融进亮天,前景靠压暗保住)
scene.fog = new THREE.FogExp2(FOG_COLOR, 0.0105);
const camera = new THREE.PerspectiveCamera(75, 1, 0.05, 800);
camera.rotation.order = 'YXZ';
scene.add(camera);

const sunDir = new THREE.Vector3(0.22, 0.14, -0.96).normalize();

/* ============================================================
   天空穹 —— SALTLINE_SKY 完整移植
   fbm 程序化云层 / 太阳在云里撕开的燃烧缺口 / Mie 光环 /
   云下暖光自阴影 / 薄碎云 scud / 云层内片状闪电 / 海平线以下雾
   (shader 逐行对照 artifact:Ug 噪声 + Ng 地平线 + H6 主体)
   ============================================================ */
const SKY_VERT = `
varying vec3 vDir;
void main(){ vDir = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = p.xyww; }`;
const SKY_FRAG = `
precision highp float;
varying vec3 vDir;
uniform float uTime, uEnv, uFlash;
uniform vec3 uFlashDir;
uniform sampler2D tNoise;
uniform vec3 uSunDir, uHor, uHorAway, uSunCol;
float n2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return texture2D(tNoise, (i + f + 0.5) / 256.0).r; }
float fbm5(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++){ s += a * n2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3; a *= 0.5; } return s / 0.96875; }
float fbm3(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 3; i++){ s += a * n2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3; a *= 0.5; } return s / 0.875; }
float skyToSun(vec3 d){ return clamp(dot(normalize(d.xz + vec2(1e-5)), normalize(uSunDir.xz)) * 0.5 + 0.5, 0.0, 1.0); }
vec3 horizonColor(vec3 d){
  float ts = skyToSun(d);
  vec3 c = mix(uHorAway, uHorAway * 1.25 + vec3(0.05, 0.03, 0.02), smoothstep(0.2, 0.75, ts));
  c = mix(c, uHor * vec3(1.9, 1.55, 1.2), pow(ts, 6.0));
  c = mix(c, vec3(1.0, 0.80, 0.56) * 2.8, pow(ts, 34.0));
  return c;
}
void main(){
  vec3 d = normalize(vDir);
  float h = max(d.y, 0.0);
  float mu = dot(d, uSunDir);
  float s = max(mu, 0.0);
  float ts = skyToSun(d);

  // ---- 云层后面的晴空 ----
  vec3 hc = horizonColor(d);
  vec3 midC = mix(vec3(0.19, 0.26, 0.35), vec3(0.80, 0.64, 0.48), pow(ts, 3.0));
  vec3 clearC = mix(hc, midC, smoothstep(0.0, 0.17, h));
  clearC = mix(clearC, vec3(0.095, 0.135, 0.195), smoothstep(0.10, 0.5, h));
  // 环绕太阳的 Mie 光晕(四级;系数较原作收敛,弥补无后期 ACES 压制)
  clearC += uSunCol * vec3(1.0, 0.86, 0.68) * (pow(s, 8.0) * 0.14 + pow(s, 64.0) * 0.55 + pow(s, 600.0) * 1.5 + pow(s, 6000.0) * 8.0);

  // ---- 云层:东西向条带 + 扭曲 fbm + 脊状云底 ----
  vec2 cuv = d.xz / (h + 0.10) * vec2(0.42, 0.66);
  vec2 wind = vec2(-0.012, 0.004) * uTime;
  vec2 q = cuv + wind;
  float warp = fbm3(q * 0.45 + 7.1);
  vec2 qq = q + (warp - 0.5) * 1.3;
  float dens = fbm5(qq);
  float ridg = 1.0 - abs(2.0 * fbm3(qq * 3.1 + 5.0) - 1.0);
  dens = dens * 0.9 + (ridg - 0.6) * 0.07 * smoothstep(0.03, 0.25, h);
  float big = n2(q * 0.19 + 3.7);
  float body = dens * 0.74 + big * 0.36;
  float cov = smoothstep(0.31, 0.50, body);
  // 云盖在朝阳的地平线方向收边:烧穿的缺口,其余方向几乎压到海面
  float edge = mix(0.030, 0.285, pow(ts, 1.7));
  float rag = (n2(q * 0.9 + 11.0) - 0.5) * 0.16 + (dens - 0.5) * 0.10;
  float deck = smoothstep(edge - 0.035, edge + 0.11, h + rag * (0.35 + ts));
  cov *= deck;
  // 太阳永远从缺口处的破洞里烧出来,绝不躲在实心云后
  float hole = smoothstep(0.972, 0.9985, mu + (dens - 0.5) * 0.012);
  cov *= 1.0 - 0.93 * hole;
  // 缺口里漂移的薄碎云(微微遮日,被点着)
  float scud = smoothstep(0.55, 0.85, fbm3(q * vec2(0.55, 1.9) + 31.0)) * (1.0 - deck) * smoothstep(0.02, 0.10, h) * 0.55 * (1.0 - 0.8 * hole);

  // 云的光照:朝太阳方向的密度梯度 = 云底起伏的自阴影
  vec2 sd = normalize(uSunDir.xz);
  float densS = fbm5(qq + sd * 0.22);
  float relief = clamp((dens - densS) * 4.5 + 0.5, 0.0, 1.0);
  float thick = smoothstep(0.40, 0.72, body);
  vec3 cool = mix(vec3(0.175, 0.215, 0.275), vec3(0.036, 0.047, 0.068), thick);
  cool *= 0.55 + 0.9 * relief * relief;
  cool += vec3(0.07, 0.10, 0.15) * pow(1.0 - thick, 3.0);
  // 缺口方向掠过云底的暖光:越近太阳、越近云盖边缘越强
  float nearSun = pow(ts, 5.0) * exp(-max(h - edge, 0.0) * 4.5) * 0.9 + pow(s, 7.0) * 0.9;
  vec3 warm = (uHor * vec3(1.18, 0.92, 0.70)) * nearSun * (0.05 + 1.7 * relief * relief * relief) * 1.0;
  // 缺口边缘云变薄处的燃烧边
  float rim = cov * (1.0 - cov) * 4.0;
  warm += uSunCol * rim * pow(ts, 4.0) * (0.5 + 1.6 * pow(s, 6.0)) * (1.0 - 0.85 * hole);
  vec3 cloudC = cool + warm;
  // 云层内的片状闪电
  float fl = uFlash * pow(max(dot(d, uFlashDir), 0.0), 5.0);
  cloudC += vec3(0.55, 0.68, 1.0) * fl * (0.4 + 2.2 * dens * dens);
  // 大气透视:远云融进地平线色
  cloudC = mix(cloudC, hc * 0.55 + cloudC * 0.45, exp(-h * 11.0));

  vec3 col = mix(clearC, cloudC, cov * 0.985);
  vec3 scudC = mix(vec3(0.10, 0.11, 0.14), uHor * 1.5, pow(ts, 3.0)) + uSunCol * pow(s, 24.0) * 2.0;
  col = mix(col, scudC, scud);

  // 太阳圆盘(环境烘制时排除:那里由平行光当太阳)
  float veil = (1.0 - cov * 0.92) * (1.0 - scud * 0.7);
  float disk = smoothstep(0.999905, 0.999955, mu);
  col += vec3(1.0, 0.80, 0.52) * disk * 110.0 * veil * (1.0 - uEnv);

  // 地平线以下:海雾 / 地面反光(大多被几何挡住)
  if (d.y < 0.0) {
    float t = clamp(-d.y * 5.0, 0.0, 1.0);
    vec3 low = mix(uHorAway * 0.42, vec3(0.060, 0.064, 0.070), uEnv);
    low += uHor * 0.55 * pow(ts, 6.0) * exp(d.y * 7.0);
    col = mix(hc + uSunCol * pow(s, 48.0) * 1.5, low, smoothstep(0.0, 1.0, t));
  }
  col = mix(col, min(col, vec3(6.0)) * 0.32, uEnv);
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}`;

function makeSkyNoiseTex() {
  // Saltline Oy():xorshift 白噪声 256²
  const data = new Uint8Array(256 * 256 * 4);
  let st = 2654435769;
  const rnd = () => (st ^= st << 13, st >>>= 0, st ^= st >>> 17, st ^= st << 5, st >>>= 0, st / 4294967296);
  for (let i = 0; i < 256 * 256; i++) {
    data[i * 4] = rnd() * 256; data[i * 4 + 1] = rnd() * 256; data[i * 4 + 2] = rnd() * 256; data[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(data, 256, 256);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

let skyMat = null;
{
  skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      uTime: { value: 0 },
      uEnv: { value: 0 },
      uFlash: { value: 0 },
      uFlashDir: { value: new THREE.Vector3(1, .5, 0).normalize() },
      tNoise: { value: makeSkyNoiseTex() },
      uSunDir: { value: sunDir.clone() },
      // Saltline en 调色板方向:地平线暖白很亮,背阳侧灰蓝,天顶青灰;比原值略收,配 1.1 基准曝光
      uHor: { value: new THREE.Vector3(0.64, 0.47, 0.30) },
      uHorAway: { value: new THREE.Vector3(0.20, 0.25, 0.31) },
      uSunCol: { value: new THREE.Vector3(0.72, 0.56, 0.38) },
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
  });
  const sky = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), skyMat);
  sky.frustumCulled = false;   // 顶点着色器只取方向(p.xyww),网格位置无关
  sky.renderOrder = -1000;
  scene.add(sky);
}

/* Saltline Vy:把天空烘成 PMREM 环境贴图(uEnv=1 抑制太阳盘),全场 PBR 染上暮色 */
/* 体积光/光斑共用:太阳遮挡射线与屏幕投影(须在 camera 之后创建) */
const volRay = new THREE.Raycaster();
volRay.camera = camera;
const _sunNdc = new THREE.Vector3();
/* 眼适应:64×36 测光 RT,每 30 帧 log 平均,tau 1.5s 平滑(Saltline adapt 的简化版) */
const gl = renderer.getContext();
/* 眼睛适应(盐线 slExposure 同形):曝光 = 1.1 × clamp((KEY / 场景亮度)^0.85, MIN, MAX)。
   KEY 取典型室外画面的测光值,让室外维持调色时校准的 1.1;进屋/暗巷最多提到 1.7,直视天空最低 0.7 */
const ADAPT_KEY = .095, ADAPT_MIN = .7, ADAPT_MAX = 1.7;
let adaptRT = null, adaptBuf = null, adaptFrame = 0, adaptExp = 1.1, adaptTarget = 1.1, adaptInit = false, adaptLast = null;
function meterStats(buf) { // 64×36 RGBA 浮点测光缓冲的分布诊断(行序自下而上)
  const lum = new Float32Array(64 * 36);
  for (let i = 0; i < lum.length; i++) lum[i] = .2126 * buf[i * 4] + .7152 * buf[i * 4 + 1] + .0722 * buf[i * 4 + 2];
  const sorted = Array.from(lum).sort((a, b) => a - b);
  const geo = (x0, y0, w, h) => { let s = 0; for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) s += Math.log(Math.max(lum[y * 64 + x], 1e-4)); return Math.exp(s / (w * h)); };
  const grid = [];
  for (let by = 3; by >= 0; by--) { const row = []; for (let bx = 0; bx < 4; bx++) row.push(+geo(bx * 16, by * 9, 16, 9).toFixed(3)); grid.push(row); } // 按屏幕顺序:第一行是画面顶部
  return { min: +sorted[0].toFixed(4), p50: +sorted[sorted.length >> 1].toFixed(3), p90: +sorted[Math.floor(sorted.length * .9)].toFixed(2), max: +sorted[sorted.length - 1].toFixed(1), grid };
}

function bakeSkyEnvironment() {
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    const envMat = skyMat.clone();
    envMat.uniforms.uEnv.value = 1;
    envScene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), envMat));
    scene.environment = pmrem.fromScene(envScene, 0.05).texture;
    pmrem.dispose();
  } catch (e) {
    console.warn('[jimao] 天空环境贴图烘制失败,继续无环境光模式', e);
  }
}

/* 灯光:靠天光(PMREM 环境)填暗面,太阳只管轮廓与高光——原版只有一个平行光 + 环境 */
const HEMI_BASE = 0.75, SUN_BASE = 2.6;
const hemi = new THREE.HemisphereLight(0x5c7298, 0x2c251c, HEMI_BASE);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffc79a, SUN_BASE);
sun.position.copy(sunDir).multiplyScalar(160);
sun.castShadow = true;
sun.shadow.camera.left = -130; sun.shadow.camera.right = 130;
sun.shadow.camera.top = 130; sun.shadow.camera.bottom = -130;
sun.shadow.camera.near = 10; sun.shadow.camera.far = 400;
sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.04;
sun.shadow.mapSize.setScalar(2048);
sun.shadow.camera.updateProjectionMatrix();
scene.add(sun); scene.add(sun.target);

/* Saltline thunder:30-60s 随机片状闪电,0.9s 双正弦衰减包络,雷声延迟到达 */
const thunder = { next: rand(12, 30), t: 99, power: 0, dir: new THREE.Vector3(1, .5, 0).normalize() };
function updateSky(dt) {
  if (!skyMat) return;
  skyMat.uniforms.uTime.value = nowSec;
  thunder.next -= dt;
  if (thunder.next <= 0) {
    thunder.next = 30 + Math.random() * 30;
    thunder.t = 0;
    thunder.power = .3 + Math.random() * .7;
    const F = Math.PI * (.55 + Math.random() * .9);
    thunder.dir.set(Math.cos(F), .35 + Math.random() * .3, Math.sin(F) * (Math.random() < .5 ? -1 : 1)).normalize();
    AudioFX.thunderAt(.4 + Math.random() * 1.2); // 声音比光晚到
  }
  thunder.t += dt;
  const v = thunder.t < .9
    ? thunder.power * Math.exp(-thunder.t * 5) * (.55 + .45 * Math.sin(thunder.t * 47) * Math.sin(thunder.t * 13 + 1)) * .35
    : 0;
  const f = Math.max(0, v);
  skyMat.uniforms.uFlash.value = f;
  skyMat.uniforms.uFlashDir.value.copy(thunder.dir);
  // 盐线原作里雷电只让云闪:不全屏加白、不抬太阳(它的调色 uFlash 是演示用的受击闪白,正式对局恒为 0)。
  // 这里仅给半球光一点冷色抬升,让闪电映得到地面和墙面。
  // (基础强度 1.5:太阳 2.4 时贴地平线视角看大平面会出现 Vis 掠射爆炸,路面烧金)
  hemi.intensity = HEMI_BASE + f * 1.4;
  sun.intensity = SUN_BASE;
}

/* 程序化光斑纹理(枪口焰/敌人标记等仍用) */
function makeGlowTex() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.35, 'rgba(255,255,255,.45)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
const glowTex = makeGlowTex();

/* ============================================================
   程序化贴图
   ============================================================ */
function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  return t;
}
/* ============================================================
   Saltline 表面系统移植(SL_FX)
   按米投影的盒式 UV + ORM 贴图(R=AO G=粗糙度 B=金属度)
   + 雨湿(朝上面最强、竖面流痕、背面无)/ 雨珠 / 宏观色差与污渍。
   tint 模式 1:反照率贴图是 premultiplied 叠加层(rgb=自身色×覆盖度,alpha=底色权重),
   最终色 = 叠加层 + 实例颜色 × alpha —— 喷涂字与锈斑写进贴图,底色由实例颜色给。
   ============================================================ */
/* 平铺白噪声(RGBA),给着色器内的 fbm 采样用 */
let slNoise = null;
function getSlNoise() {
  if (slNoise) return slNoise;
  const N = 128, d = new Uint8Array(N * N * 4);
  let st = 20261130 | 0;
  for (let i = 0; i < N * N; i++) {
    for (let c = 0; c < 3; c++) { st ^= st << 13; st ^= st >>> 17; st ^= st << 5; d[i * 4 + c] = st & 255; }
    d[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(d, N, N);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  slNoise = t; return t;
}
/* CPU 值噪声(只在烘焙贴图时用) */
const slPerm = new Uint8Array(512);
{
  let st = 1337;
  for (let i = 0; i < 256; i++) slPerm[i] = i;
  for (let i = 255; i > 0; i--) { st = (st * 16807) % 2147483647; const j = st % (i + 1); const t = slPerm[i]; slPerm[i] = slPerm[j]; slPerm[j] = t; }
  for (let i = 0; i < 256; i++) slPerm[i + 256] = slPerm[i];
}
function vn2(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const h = (a, b) => slPerm[(slPerm[a & 255] + (b & 255)) & 511] / 255;
  const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), dd = h(xi + 1, yi + 1);
  return (a + (b - a) * u) * (1 - v) + (c + (dd - c) * u) * v;
}
function fbm2(x, y, oct) {
  let s = 0, a = .5, n = 0;
  for (let i = 0; i < oct; i++) { s += a * vn2(x, y); n += a; x = x * 2.03 + 17.1; y = y * 2.01 + 9.7; a *= .5; }
  return s / n;
}

const SL_WET_PAINT = [.05, .74, .65, .7];   // 原版 hull_paint(.05,.62,.65,.7):粗糙度倍率收到 .74——我的天光更亮,箱顶别成镜子
const SL_MACRO_STD = [.22, .12, .35, .35];  // 原版 o1:色差 / 粗糙度起伏 / 尺度 / 污渍量

const SL_VERT_BODY = /* glsl */`
{
  vec3 slScale = vec3(1.0);
  #ifdef USE_INSTANCING
    slScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  #endif
  vec4 slWP = vec4(transformed, 1.0);
  vec3 slN = objectNormal;
  #ifdef USE_INSTANCING
    slWP = instanceMatrix * slWP;
    slN = mat3(instanceMatrix) * slN;
  #endif
  vSlPos = (modelMatrix * slWP).xyz;
  vSlWN = normalize(mat3(modelMatrix) * slN);
  vec3 slAn = abs(objectNormal);
  vec3 sp = transformed * slScale;
  if (slAn.x > 0.5) vSlUv = vec2(objectNormal.x > 0.0 ? sp.z : -sp.z, sp.y);
  else if (slAn.y > 0.5) vSlUv = sp.xz;
  else vSlUv = vec2(objectNormal.z > 0.0 ? sp.x : -sp.x, sp.y);
  vSlUv = (vSlUv + uSlUvOff) / uSlTile;
}`;
const SL_FRAG_HEAD = /* glsl */`
uniform float uSlWet;
uniform float uSlAo;
uniform vec4 uSlRoof;
uniform vec4 uSlWetP;
uniform vec4 uSlMacro;
varying vec3 vSlPos;
varying vec2 vSlUv;
varying vec3 vSlWN;
vec4 slORM;
vec4 slSampled = vec4(1.0);
vec2 slUv;
float slWetK;
float slUp;
float slMac;
float slMac2;
float slBead;
float slH(vec3 p) { p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float slN3(vec3 x) {
  vec3 p = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(slH(p), slH(p + vec3(1.0, 0.0, 0.0)), f.x), mix(slH(p + vec3(0.0, 1.0, 0.0)), slH(p + vec3(1.0, 1.0, 0.0)), f.x), f.y),
             mix(mix(slH(p + vec3(0.0, 0.0, 1.0)), slH(p + vec3(1.0, 0.0, 1.0)), f.x), mix(slH(p + vec3(0.0, 1.0, 1.0)), slH(p + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}
float slLow;
/* SL_FX:雨湿量(朝上面最强 / 竖面流痕 / 背面与屋顶下无)、近地返潮带、雨珠、宏观色差与污渍 */
void slFxCalc() {
  vec3 slWN = normalize(vSlWN);
  slUp = smoothstep(0.15, 0.85, slWN.y);
  float slExpo = smoothstep(-0.4, -0.05, slWN.y);
  float slSc = vSlPos.x + vSlPos.z;
  float slStreak = slN3(vec3(slSc * 9.0, vSlPos.y * 0.55, slSc * 0.7 + 3.0)) * slN3(vec3(slSc * 29.0, vSlPos.y * 1.1, 7.0));
  slStreak = smoothstep(0.12, 0.42, slStreak) * smoothstep(0.3, 0.7, slN3(vec3(slSc * 1.1, vSlPos.y * 0.25, 1.7)));
  slMac = slN3(vSlPos * uSlMacro.z);
  slMac2 = slN3(vSlPos * uSlMacro.z * 3.7 + 11.3);
  float slIn = smoothstep(-1.0, 0.6, vSlPos.x - uSlRoof.x) * smoothstep(-1.0, 0.6, uSlRoof.z - vSlPos.x)
             * smoothstep(-1.0, 0.6, vSlPos.z - uSlRoof.y) * smoothstep(-1.0, 0.6, uSlRoof.w - vSlPos.z);
  float slW = uSlWet * slExpo * (1.0 - slIn);
  slWetK = slW * mix(uSlWetP.z * (0.55 + 0.9 * slStreak), 0.75 + 0.5 * slMac, slUp);
  slLow = smoothstep(0.5, 0.0, vSlPos.y) * (1.0 - slUp) * slExpo * (1.0 - slIn);
  slWetK += slW * slLow * 0.6;
  float slBf = clamp(1.0 - length(fwidth(vSlPos)) * 120.0, 0.0, 1.0);
  float slB = slN3(vSlPos * 170.0) * 0.6 + slN3(vSlPos * 410.0 + 5.0) * 0.4;
  slBead = smoothstep(0.6, 0.68, slB) * uSlWetP.w * slW * slBf * (0.4 + 0.6 * slUp + 0.5 * slStreak);
}
void slFxTint(inout vec3 alb, float ormR) {
  alb *= 1.0 + uSlMacro.x * (slMac * 0.65 + slMac2 * 0.35 - 0.5) * 2.0;
  float slGr = smoothstep(0.5, 0.85, slMac * 0.6 + slMac2 * 0.4 + (1.0 - ormR) * 0.3) * uSlMacro.w;
  alb *= 1.0 - slGr * 0.35;
  alb *= 1.0 - slLow * min(uSlMacro.w, 0.5) * 0.45;
}
void slRoughFx(inout float roughnessFactor) {
  roughnessFactor += uSlMacro.y * ((slMac2 - 0.5) * 1.4 + (slMac - 0.5) * 0.8);
  roughnessFactor = mix(roughnessFactor, roughnessFactor * uSlWetP.y, slWetK);
  roughnessFactor = mix(roughnessFactor, 0.05, slBead);
  roughnessFactor = clamp(roughnessFactor, 0.045, 1.0);
}`;
const SL_ROUGH = /* glsl */`
float roughnessFactor = roughness * slORM.g;
#ifdef SL_FX
  roughnessFactor += uSlMacro.y * ((slMac2 - 0.5) * 1.4 + (slMac - 0.5) * 0.8);
  roughnessFactor = mix(roughnessFactor, roughnessFactor * uSlWetP.y, slWetK);
  roughnessFactor = mix(roughnessFactor, 0.05, slBead);
#endif
roughnessFactor = clamp(roughnessFactor, 0.045, 1.0);`;
/* 贴图采样 + 表面效果。屋顶范围内不淋雨 */
const SL_MAP = /* glsl */`
slUv = vSlUv;
#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D(map, slUv);
#else
  vec4 sampledDiffuseColor = vec4(1.0);
#endif
#ifdef USE_ROUGHNESSMAP
  slORM = texture2D(roughnessMap, slUv);
#endif
slWetK = 0.0; slUp = 0.0; slMac = 0.5; slMac2 = 0.5; slBead = 0.0;
#ifdef SL_FX
  slFxCalc();
  slFxTint(sampledDiffuseColor.rgb, slORM.r);
#endif
slSampled = sampledDiffuseColor;`;
/* 合成放在 <color_fragment>(实例颜色相乘)之后:否则白色喷涂层会被实例底色再乘一遍 */
const SL_COMPOSE = /* glsl */`
#if SL_TINT == 1
  diffuseColor.rgb = slSampled.rgb + diffuseColor.rgb * slSampled.a;
#else
  diffuseColor.rgb *= slSampled.rgb;
#endif
#ifdef SL_FX
  diffuseColor.rgb *= 1.0 - uSlWetP.x * slWetK;
#endif`;
const SL_METAL = /* glsl */`
float metalnessFactor = metalness * slORM.b;`;
const SL_NORMAL = /* glsl */`
#ifdef USE_NORMALMAP_TANGENTSPACE
  vec3 slMapN = texture2D(normalMap, slUv).xyz * 2.0 - 1.0;
  #ifdef SL_FX
    slMapN.xy *= normalScale * (1.0 - 0.45 * slWetK * slUp);
  #else
    slMapN.xy *= normalScale;
  #endif
  normal = normalize(tbn * slMapN);
#endif`;
const SL_AO = /* glsl */`
float ambientOcclusion = (slORM.r - 1.0) * uSlAo + 1.0;
reflectedLight.indirectDiffuse *= ambientOcclusion;
#if defined( USE_ENVMAP ) && defined( STANDARD )
  float slDotNV = saturate(dot(geometry.normal, geometry.viewDir));
  reflectedLight.indirectSpecular *= computeSpecularOcclusion(slDotNV, ambientOcclusion, material.roughness);
#endif`;

let slShared = null;
function slUniforms() {
  if (!slShared) slShared = { uSlWet: { value: 1 }, uSlRoof: { value: new THREE.Vector4(ROOF.x0, ROOF.z0, ROOF.x1, ROOF.z1) } };
  return slShared;
}
/* opts: { color, map, orm, normalMap, bump, tile, rough, metal, tint, wet:[暗化,粗糙度倍率,竖面,雨珠], macro:[色差,粗糙度起伏,尺度,污渍] } */
function slSurface(o) {
  const m = new THREE.MeshStandardMaterial({
    color: o.color === undefined ? 0xffffff : o.color,
    map: o.map || null, normalMap: o.normalMap || null,
    roughnessMap: o.orm || null, metalnessMap: o.orm || null,
    roughness: o.rough === undefined ? 1 : o.rough, metalness: o.metal === undefined ? 1 : o.metal,
    normalScale: new THREE.Vector2(o.bump === undefined ? 1 : o.bump, o.bump === undefined ? 1 : o.bump),
    envMapIntensity: o.env === undefined ? 1 : o.env,
  });
  m.defines = { SL_TINT: o.tint || 0 };
  if (o.wet) m.defines.SL_FX = '';
  const d = {
    tile: new THREE.Vector2().fromArray(Array.isArray(o.tile) ? o.tile : [o.tile || 2, o.tile || 2]),
    wetP: new THREE.Vector4().fromArray(o.wet || [0, 1, 0, 0]),
    macro: new THREE.Vector4().fromArray(o.macro || [0, 0, 3, 0]),
  };
  m.userData.sl = d;
  m.onBeforeCompile = shader => {
    const u = slUniforms();
    shader.uniforms.uSlTile = { value: d.tile };
    shader.uniforms.uSlUvOff = { value: new THREE.Vector2().fromArray(o.uvOff || [0, 0]) };
    shader.uniforms.uSlWet = u.uSlWet;
    shader.uniforms.uSlRoof = u.uSlRoof;
    shader.uniforms.uSlAo = { value: m.aoMapIntensity };
    shader.uniforms.uSlWetP = { value: d.wetP };
    shader.uniforms.uSlMacro = { value: d.macro };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uSlTile;   // 每轴多少米一个贴图平铺\nuniform vec2 uSlUvOff;\nvarying vec3 vSlPos;\nvarying vec2 vSlUv;\nvarying vec3 vSlWN;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + SL_VERT_BODY);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + SL_FRAG_HEAD)
      .replace('#include <map_fragment>', SL_MAP)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + SL_COMPOSE)
      .replace('#include <roughnessmap_fragment>', SL_ROUGH)
      .replace('#include <metalnessmap_fragment>', SL_METAL)
      .replace('#include <normal_fragment_maps>', SL_NORMAL)
      .replace('#include <aomap_fragment>', SL_AO);
  };
  m.customProgramCacheKey = () => 'sl' + (o.tint || 0) + (o.wet ? 'f' : '');
  return m;
}
const SL_VERT_POS = /* glsl */`
{
  vec4 slWP = vec4(transformed, 1.0);
  vec3 slN = objectNormal;
  #ifdef USE_INSTANCING
    slWP = instanceMatrix * slWP;
    slN = mat3(instanceMatrix) * slN;
  #endif
  vSlPos = (modelMatrix * slWP).xyz;
  vSlWN = normalize(mat3(modelMatrix) * slN);
}`;
/* 给自带贴图 / UV 的材质(如 CC0 枪模)只叠加 SL_FX:原贴图采样不动,追加雨湿 / 雨珠 / 粗糙度变化 */
function slAddFx(m, wet, macro) {
  m.defines = Object.assign({}, m.defines, { SL_FX: '' });
  const d = { wetP: new THREE.Vector4().fromArray(wet), macro: new THREE.Vector4().fromArray(macro || [0, 0, 3, 0]) };
  m.onBeforeCompile = shader => {
    const u = slUniforms();
    shader.uniforms.uSlWet = u.uSlWet;
    shader.uniforms.uSlRoof = u.uSlRoof;
    shader.uniforms.uSlWetP = { value: d.wetP };
    shader.uniforms.uSlMacro = { value: d.macro };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSlPos;\nvarying vec3 vSlWN;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + SL_VERT_POS);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + SL_FRAG_HEAD)
      .replace('#include <map_fragment>', '#include <map_fragment>\nslFxCalc();\nslFxTint(diffuseColor.rgb, 1.0);\ndiffuseColor.rgb *= 1.0 - uSlWetP.x * slWetK;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nslRoughFx(roughnessFactor);');
  };
  m.customProgramCacheKey = () => 'slfx';
  m.needsUpdate = true;
  return m;
}

/* 集装箱贴图组:一张贴图 = 一个 20 尺箱的侧面(6.06m × 2.6m),按米投影,12m 箱出现两次。
   低频噪声场(色差 / 锈 / 流痕 / 凹陷)按 2×2 块计算以控制启动耗时;瓦楞轮廓逐像素解析求值 */
const CONTAINER_TILE = 6.06;
function makeContainerSet() {
  const W = 1536, H = 656, ppm = W / CONTAINER_TILE;   // ≈253 px/m,每个瓦楞周期 43px(原版肋条约 17cm 一道)
  const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
  const ca = mk(), co = mk(), cn = mk(), cs = mk();
  const ga = ca.getContext('2d'), go = co.getContext('2d'), gn = cn.getContext('2d'), gs = cs.getContext('2d');
  /* 原版实拍:肋宽约 24cm、槽深明显、平面段长斜面短(深 V 槽);上下各有约 8.5cm 厚边框,两侧 13cm 角柱 */
  const P = .24, D = .034;
  const RAIL = .085, POST = .13;
  const phase = mx => { let ph = ((mx - POST) / P) % 1; if (ph < 0) ph += 1; return ph; };
  const prof = ph => (ph < .18 ? 1 : ph < .32 ? 1 - (ph - .18) / .14 : ph < .68 ? 0 : ph < .82 ? (ph - .68) / .14 : 1);
  const frame = (mx, my) => ss(POST - .03, POST + .01, mx) * (1 - ss(5.93 - .01, 5.93 + .03, mx)) * ss(RAIL - .02, RAIL + .01, my) * (1 - ss(2.515 - .01, 2.515 + .02, my));
  // 半分辨率噪声场
  const hw = W >> 1, hh = H >> 1;
  const nDent = new Float32Array(hw * hh), nMac = new Float32Array(hw * hh), nMac2 = new Float32Array(hw * hh), nRust = new Float32Array(hw * hh), nStreak = new Float32Array(hw * hh);
  for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) {
    const mx = (2 * x + 1) / ppm, my = (H - 1 - (2 * y + 1)) / ppm, f = frame(mx, my), v = 1 - prof(phase(mx));
    const i = y * hw + x;
    nDent[i] = f * (fbm2(mx * 1.3 + 2.1, my * 1.3 + 4.4, 3) - .5) * .014;
    nMac[i] = fbm2(mx * .55 + 3.1, my * .55 + 7.7, 3);
    nMac2[i] = fbm2(mx * 3.9 + 11.3, my * 3.9 + 1.9, 2);
    nRust[i] = ss(.68, .84, fbm2(mx * .85 + 21.7, my * .85 + 5.3, 4) + (1 - f) * .06 + v * .04 + (1 - ss(.1, .8, my)) * .06) * (.32 + .68 * nMac2[i]);
    nStreak[i] = ss(.42, .72, vn2(mx * 44, my * .8) * vn2(mx * 97 + 3, 4.2) * 2.6) * f;
  }
  const ia = ga.createImageData(W, H), io = go.createImageData(W, H), inm = gn.createImageData(W, H);
  const A = ia.data, O = io.data, N = inm.data;
  // 高度场(米):瓦楞 + 凹陷。行 0..H-1,高度为负代表凹入
  const hgt = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const mx = x / ppm, f = frame(mx, (H - 1 - y) / ppm);
    hgt[y * W + x] = f * ((prof(phase(mx)) - .5) * D + nDent[(y >> 1) * hw + (x >> 1)]);
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, i4 = i * 4, hi = (y >> 1) * hw + (x >> 1);
    const mx = x / ppm, my = (H - 1 - y) / ppm, f = frame(mx, my), ph = phase(mx), h = prof(ph);
    // 面片:外平 0..0.25 / 下坡 0.25..0.5 / 内平 0.5..0.75 / 上坡 0.75..1
    const slope = ph < .25 || ph >= .75 ? 0 : 1;
    const inner = ph >= .5 && ph < .75 ? 1 : 0;
    // 法线:高度场中心差分
    const hx = (hgt[y * W + Math.min(W - 1, x + 1)] - hgt[y * W + Math.max(0, x - 1)]) * ppm * .5;
    const hy = (hgt[Math.max(0, y - 1) * W + x] - hgt[Math.min(H - 1, y + 1) * W + x]) * ppm * .5;
    let nx = -hx, ny = -hy, nz = 1; const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
    N[i4] = (nx * .5 + .5) * 255; N[i4 + 1] = (ny * .5 + .5) * 255; N[i4 + 2] = (nz * .5 + .5) * 255; N[i4 + 3] = 255;
    // 边框(上下横梁)与角柱:整箱的深色骨架,原版实拍里比箱面暗一大截
    const railK = (my < RAIL || my > 2.6 - RAIL) ? 1 : 0;
    const postK = (mx < POST || mx > CONTAINER_TILE - POST) ? 1 : 0;
    const embK = railK > 0 || postK > 0 ? 1 : 0;
    // 面片明暗(烘进 alpha = 底色权重)与腔体 AO:让肋条在纯天光下也读得出棱
    let a = 1 - f * (slope * .12 + inner * .24);
    a *= 1 - embK * .42;
    const ao = 1 - f * (slope * .14 + inner * .3) - ss(2.05, 2.44, my) * .2 * f - embK * .18;
    let rough = .6 + inner * .06 * f - embK * .12, metal = .06 + embK * .04;
    const mac = nMac[hi], mac2 = nMac2[hi];
    a *= .9 + mac * .2; rough += (mac2 - .5) * .12;
    // 锈斑:边框 / 内槽 / 底缘更多
    const rust = nRust[hi];
    let r = 0, g = 0, b = 0;
    if (rust > .004) {
      const rc = .22 + mac2 * .16;   // 块状暗褐锈(原版是一片片深褐,不是均匀橘色)
      r = rc * rust; g = rc * .46 * rust; b = rc * .26 * rust;
      a *= 1 - rust; rough = rough * (1 - rust) + .9 * rust; metal *= 1 - rust;
    }
    // 冷灰污渍 + 竖向流痕
    const gr = ss(.58, .84, mac * .6 + mac2 * .4 + inner * .2) * f;
    r += .05 * gr; g += .052 * gr; b += .054 * gr; a *= 1 - gr * .55; rough += gr * .15;
    const stk = nStreak[hi];
    r += .055 * stk; g += .044 * stk; b += .038 * stk; a *= 1 - stk * .62;
    A[i4] = clamp(r, 0, 1) * 255; A[i4 + 1] = clamp(g, 0, 1) * 255; A[i4 + 2] = clamp(b, 0, 1) * 255; A[i4 + 3] = clamp(a, 0, 1) * 255;
    O[i4] = clamp(ao, 0, 1) * 255; O[i4 + 1] = clamp(rough, 0, .999) * 255; O[i4 + 2] = clamp(metal, 0, 1) * 255; O[i4 + 3] = 255;
  }
  // 喷涂字层(白漆,带磨损)。px/py:米 → 像素,原点在贴图左下
  const px = m => m * ppm, py = m => H - m * ppm;
  gs.fillStyle = '#fff'; gs.textBaseline = 'alphabetic';
  // 猫头标记
  const cx = px(.78), cy = py(1.3), R = 46;
  gs.beginPath();
  gs.moveTo(cx - R, cy + 6); gs.lineTo(cx - R * .78, cy - R * .95); gs.lineTo(cx - R * .25, cy - R * .6);
  gs.lineTo(cx + R * .25, cy - R * .6); gs.lineTo(cx + R * .78, cy - R * .95); gs.lineTo(cx + R, cy + 6);
  gs.arc(cx, cy + 6, R, 0, Math.PI); gs.closePath(); gs.fill();
  gs.font = '900 118px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';
  gs.fillText('几猫航运', px(1.42), py(1.12));
  // 副标题:字号小、字距宽(原版 INTERMODAL 那种排法)
  gs.font = '700 27px "Bahnschrift", "Arial Narrow", Impact, sans-serif';
  { const txt = 'JIMAO LINES · INTERMODAL'; let cx2 = px(1.46);
    for (const ch of txt) { gs.fillText(ch, cx2, py(.74)); cx2 += gs.measureText(ch).width + 6; } }
  gs.textAlign = 'right';
  gs.font = '700 54px "Bahnschrift", "Arial Narrow", Consolas, monospace';
  gs.fillText('JMAU 402117 6', px(5.5), py(2.02));
  gs.font = '600 25px Consolas, monospace';
  gs.fillText('22G1', px(5.5), py(1.66));
  gs.fillText('MAX GROSS 30,480 KG', px(5.5), py(.4));
  // 划痕露底
  gs.lineCap = 'round';
  for (let i = 0; i < 30; i++) {
    gs.strokeStyle = `rgba(255,255,255,${rand(.25, .7)})`; gs.lineWidth = rand(1, 3);
    const x = rand(0, W), y = rand(0, H); gs.beginPath(); gs.moveTo(x, y); gs.lineTo(x + rand(-90, 110), y + rand(-5, 5)); gs.stroke();
  }
  const S = gs.getImageData(0, 0, W, H).data;
  for (let i = 0; i < W * H; i++) {
    const t = S[i * 4 + 3] / 255; if (t < .01) continue;
    const mx = (i % W) / ppm, my = (H - 1 - ((i / W) | 0)) / ppm;
    const k = t * ss(.34, .62, fbm2(mx * 16 + 5.5, my * 16 + 9.1, 3) + .08) * .94;
    A[i * 4] = A[i * 4] * (1 - k) + 228 * k; A[i * 4 + 1] = A[i * 4 + 1] * (1 - k) + 228 * k; A[i * 4 + 2] = A[i * 4 + 2] * (1 - k) + 222 * k;
    A[i * 4 + 3] *= 1 - k;
    O[i * 4 + 1] = O[i * 4 + 1] * (1 - k) + .44 * 255 * k; O[i * 4 + 2] *= 1 - k;
  }
  ga.putImageData(ia, 0, 0); go.putImageData(io, 0, 0); gn.putImageData(inm, 0, 0);
  const ta = new THREE.CanvasTexture(ca), to = new THREE.CanvasTexture(co), tn = new THREE.CanvasTexture(cn);
  for (const t of [ta, to, tn]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy()); }
  ta.colorSpace = THREE.SRGBColorSpace;
  return { map: ta, orm: to, normalMap: tn };
}

function texRib() {
  return canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#9ba1a6'; g.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 14) {
      g.fillStyle = 'rgba(0,0,0,.22)'; g.fillRect(x, 0, 4, h);
      g.fillStyle = 'rgba(255,255,255,.14)'; g.fillRect(x + 6, 0, 3, h);
    }
    g.fillStyle = 'rgba(0,0,0,.2)'; g.fillRect(0, 0, w, 12); g.fillRect(0, h - 12, w, 12);
    for (let i = 0; i < 26; i++) { g.fillStyle = `rgba(40,38,34,${rand(.05, .16)})`; g.beginPath(); g.ellipse(rand(0, w), rand(0, h), rand(10, 40), rand(8, 22), 0, 0, 7); g.fill(); }
  }, [6, 2]);
}
function texFence() {
  return canvasTex(128, 128, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.strokeStyle = 'rgba(150,158,166,.9)'; g.lineWidth = 2;
    for (let i = -h; i < w; i += 13) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i + h, h); g.stroke(); g.beginPath(); g.moveTo(i + h, 0); g.lineTo(i, h); g.stroke(); }
  }, [30, 2]);
}
function texStar() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  g.translate(32, 32);
  const gr = g.createRadialGradient(0, 0, 0, 0, 0, 30);
  gr.addColorStop(0, 'rgba(255,240,200,1)'); gr.addColorStop(.5, 'rgba(255,180,90,.5)'); gr.addColorStop(1, 'rgba(255,140,40,0)');
  g.fillStyle = gr; g.fillRect(-32, -32, 64, 64);
  g.fillStyle = 'rgba(255,230,180,.95)';
  for (let i = 0; i < 4; i++) { g.rotate(Math.PI / 2); g.beginPath(); g.moveTo(0, -3); g.lineTo(26, 0); g.lineTo(0, 3); g.fill(); }
  return new THREE.CanvasTexture(c);
}
function texLabel(text, color) {
  return canvasTex(256, 80, (g, w, h) => {
    g.fillStyle = 'rgba(8,12,18,.75)';
    g.beginPath(); g.roundRect ? g.roundRect(2, 2, w - 4, h - 4, 12) : g.rect(2, 2, w - 4, h - 4); g.fill();
    g.strokeStyle = color; g.lineWidth = 2; g.stroke();
    g.fillStyle = '#e8ecf0'; g.font = '600 30px "PingFang SC","Microsoft YaHei",sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, w / 2, h / 2 + 2);
  });
}
function texWindows() {
  return canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#141821'; g.fillRect(0, 0, w, h);
    for (let y = 10; y < h - 10; y += 18) for (let x = 10; x < w - 10; x += 20) {
      g.fillStyle = Math.random() < .72 ? 'rgba(255,214,150,.92)' : 'rgba(60,66,78,.9)';
      g.fillRect(x, y, 11, 8);
    }
  });
}
/* —— Saltline 场景融合:程序化贴图补件 —— */
/* 百叶通风墙 */
function texLouver() {
  return canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#565d64'; g.fillRect(0, 0, w, h);
    for (let y = 6; y < h - 6; y += 12) {
      g.fillStyle = 'rgba(20,24,28,.85)'; g.fillRect(8, y, w - 16, 5);
      g.fillStyle = 'rgba(255,255,255,.14)'; g.fillRect(8, y + 5, w - 16, 2);
    }
    g.strokeStyle = 'rgba(30,34,38,.8)'; g.lineWidth = 4; g.strokeRect(2, 2, w - 4, h - 4);
  });
}
/* 仓库环氧地坪:浅灰地坪 + 黄色通道线 + 大字 stencil + 油渍拉毛 */
function texEpoxy() {
  return canvasTex(512, 256, (g, w, h) => {
    g.fillStyle = '#484d55'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) {
      g.fillStyle = Math.random() < .5 ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.06)';
      g.fillRect(rand(0, w), rand(0, h), rand(2, 8), rand(1, 2));
    }
    g.fillStyle = 'rgba(196,158,62,.8)';
    g.fillRect(0, 40, w, 5); g.fillRect(0, h - 46, w, 5);
    g.fillStyle = 'rgba(196,158,62,.55)';
    for (let x = 0; x < w; x += 46) g.fillRect(x, h / 2 - 2, 26, 4);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = 'rgba(220,226,232,.42)';
    g.font = '900 52px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    g.fillText('几猫港务 · 四号库', w / 2, h / 2 - 24);
    g.font = '700 21px Consolas, monospace';
    g.fillText('B4 WORKSHOP — KEEP LANE CLEAR', w / 2, h / 2 + 22);
    for (let i = 0; i < 7; i++) {
      g.fillStyle = `rgba(12,12,14,${rand(.12, .3)})`;
      g.beginPath(); g.ellipse(rand(20, w - 40), rand(20, h - 40), rand(14, 44), rand(8, 20), rand(0, 3), 0, 7); g.fill();
    }
  });
}
/* 枪械铭牌:阳极深板 + 雕刻白字 + 角螺钉 + 导轨刻度(Saltline canvas atlas 同款做法) */
function texGunPlate(name, en, spec, prop) {
  return canvasTex(512, 128, (g, w, h) => {
    const grd = g.createLinearGradient(0, 0, 0, h);
    grd.addColorStop(0, '#232a33'); grd.addColorStop(.5, '#1a2029'); grd.addColorStop(1, '#131820');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = 2; g.strokeRect(3, 3, w - 6, h - 6);
    [[12, 12], [w - 12, 12], [12, h - 12], [w - 12, h - 12]].forEach(([x, y]) => {
      g.fillStyle = 'rgba(200,208,216,.3)';
      g.beginPath(); g.arc(x, y, 4.5, 0, 7); g.fill();
      g.fillStyle = 'rgba(0,0,0,.5)';
      g.fillRect(x - 3, y - .8, 6, 1.6);
    });
    g.fillStyle = 'rgba(255,255,255,.16)';
    for (let x = 20; x < w - 20; x += 10) g.fillRect(x, h - 9, 5, 3);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillStyle = 'rgba(232,236,240,.92)';
    g.font = '900 42px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    g.fillText(name, 20, 46);
    g.fillStyle = 'rgba(200,208,216,.66)';
    g.font = '600 17px Consolas, monospace';
    g.fillText(en, 20, 72);
    g.fillStyle = 'rgba(255,184,119,.8)';
    g.font = '500 15px Consolas, monospace';
    g.fillText(spec, 20, 94);
    g.fillStyle = 'rgba(200,208,216,.4)';
    g.font = '500 12px "Noto Sans SC", sans-serif';
    g.fillText(prop, 20, 114);
  });
}
/* 涂漆 stencil(透明底):地面大字 / 舷名 / 起重机铭牌 */
function texStencil(main, sub, color) {
  return canvasTex(512, 128, (g, w, h) => {
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = color;
    g.font = '900 58px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    g.fillText(main, w / 2, 44);
    g.font = '700 24px Consolas, monospace';
    g.fillText(sub, w / 2, 98);
  });
}
/* ============================================================
   世界
   ============================================================ */
const worldGroup = new THREE.Group(); scene.add(worldGroup);
const occluders = [];   // 敌人视线遮挡体
const colliders = [];   // {x0,x1,z0,z1} 圆柱碰撞盒(XZ 平面)
const palette = ['#8a4526', '#22405a', '#2f5f55', '#4f6478', '#6a5c32', '#8c8674'];   // 锈橙 / 藏青青 / 青绿 / 灰蓝 / 橄榄褐 / 米灰(对照原版实拍)   // 铁锈红 / 藏青 / 橄榄 / 赭黄 / 深灰 / 墨青
let groundMesh = null, seaMesh = null;

/* ---------- 平面反射:一面镜像相机 + 低分辨率 RT,供海面着色器与地面(GROUND_OUT)采样 ---------- */
let reflRT = null, mirrorCam = null, reflEnabled = false, reflFrame = 0;
let reflMatSea = null, seaFallbackMat = null;
const BIAS_M = new THREE.Matrix4().set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1);
const _reflM = new THREE.Matrix4(), _dirR = new THREE.Vector3(), _tgtR = new THREE.Vector3();

const REFL_VERT = `
  uniform mat4 uReflMat;
  varying vec4 vRefl;
  varying vec3 vWorld;
  varying vec2 vUvC;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    vRefl = uReflMat * wp;
    vUvC = uv;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;
const REFL_FRAG = `
  uniform sampler2D tRefl;
  uniform vec3 uTint;
  uniform float uTime;
  uniform float uRain;
  uniform vec3 uCam;
  uniform float uRipple;
  uniform float uEdge;
  uniform float uReflK;
  uniform float uWaves;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  varying vec4 vRefl;
  varying vec3 vWorld;
  varying vec2 vUvC;
  void main() {
    vec2 uv = vRefl.xy / max(vRefl.w, 0.0001);
    float w1 = sin(uTime * 2.3 + vWorld.x * 3.1 + vWorld.z * 1.7);
    float w2 = cos(uTime * 3.4 + vWorld.z * 4.3 - vWorld.x * 1.3);
    uv += vec2(w1, w2) * (0.0022 + uRain * 0.0032) * uRipple;
    vec3 refl = texture2D(tRefl, uv).rgb;
    float dCam = distance(uCam.xz, vWorld.xz);
    float nearF = smoothstep(70.0, 6.0, dCam);
    vec3 col = mix(uTint, refl, uReflK * nearF);
    // 波浪明暗调制:把倒影切成流动的水纹
    float wave = 0.55 + 0.45 * sin(vWorld.z * 2.2 + uTime * 1.6) * sin(vWorld.z * 3.7 - uTime * 1.1 + vWorld.x * .6);
    col *= mix(1.0, wave, uWaves);
    float sparkle = pow(max(w1 * w2, 0.0), 30.0) * uRain;
    col += vec3(1.0, 0.88, 0.72) * sparkle * 0.55;
    float fogDepth = distance(uCam, vWorld);
    float fogF = 1.0 - exp(-uFogDensity * uFogDensity * fogDepth * fogDepth);
    col = mix(col, uFogColor, fogF);
    float a = 1.0;
    if (uEdge > 0.5) {
      float r = length(vUvC - 0.5) * 2.0;
      a = 1.0 - smoothstep(0.72, 1.0, r);
    }
    gl_FragColor = vec4(col, a);
  }`;

function makeReflMat(tint, ripple, edgeFade, reflK, waves) {
  return new THREE.ShaderMaterial({
    uniforms: {
      tRefl: { value: null },
      uReflMat: { value: new THREE.Matrix4() },
      uTint: { value: new THREE.Color(tint) },
      uTime: { value: 0 },
      uRain: { value: 1 },
      uCam: { value: new THREE.Vector3() },
      uRipple: { value: ripple },
      uEdge: { value: edgeFade ? 1 : 0 },
      uReflK: { value: reflK },
      uWaves: { value: waves },
      uFogColor: { value: new THREE.Color(FOG_COLOR) },
      uFogDensity: { value: 0.0105 },
    },
    vertexShader: REFL_VERT,
    fragmentShader: REFL_FRAG,
    transparent: true, depthWrite: false,
  });
}

function buildReflector() {
  // 倒影 RT:线性 HDR + mipmap(地面按粗糙度取不同模糊级);WebGL1 退回 8 位 sRGB
  const hw = renderer.capabilities.isWebGL2;
  reflRT = hw
    ? new THREE.WebGLRenderTarget(512, 512, { type: THREE.HalfFloatType, depthBuffer: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter })
    : new THREE.WebGLRenderTarget(256, 256, { depthBuffer: true });
  if (!hw) reflRT.texture.colorSpace = THREE.SRGBColorSpace;
  mirrorCam = new THREE.PerspectiveCamera(75, 1, 0.1, 700);
  reflMatSea = makeReflMat(0x0a1420, 2.6, false, .5, 1.0);
  reflMatSea.uniforms.uFogDensity.value = 0.0105; // 海面与雾同浓,远处沉入大气
  reflMatSea.uniforms.tRefl.value = reflRT.texture;
  seaFallbackMat = new THREE.MeshStandardMaterial({ color: 0x0a0d13, roughness: .08, metalness: .85 });
}

function updateReflector() {
  if (!reflEnabled || !reflRT) return;
  reflFrame++;
  const cad = settings.quality === 'high' ? 2 : 3; // 倒影 15-30fps 足够,省一半渲染
  if (reflFrame % cad) return;
  // 隐藏反射面自身与雨,避免自反射与穿帮
  const hidden = [];
  if (groundMesh && groundMesh.visible) { groundMesh.visible = false; hidden.push(groundMesh); }
  if (seaMesh && seaMesh.visible) { seaMesh.visible = false; hidden.push(seaMesh); }
  const rainWas = rainLayers.map(l => l.lines.visible);
  rainLayers.forEach(l => { l.lines.visible = false; });
  // 镜像相机:位置/注视点关于地面(y=0)镜像
  camera.getWorldDirection(_dirR);
  _tgtR.copy(camera.position).add(_dirR);
  mirrorCam.position.set(camera.position.x, -camera.position.y, camera.position.z);
  _tgtR.y = -_tgtR.y;
  mirrorCam.up.set(0, 1, 0);
  mirrorCam.lookAt(_tgtR);
  mirrorCam.fov = camera.fov;
  mirrorCam.aspect = camera.aspect;
  mirrorCam.near = camera.near; mirrorCam.far = camera.far;
  mirrorCam.updateProjectionMatrix();
  mirrorCam.updateMatrixWorld();
  // 世界空间投影矩阵:clip = bias * P * V
  _reflM.copy(BIAS_M).multiply(mirrorCam.projectionMatrix).multiply(mirrorCam.matrixWorldInverse);
  const t = nowSec;
  for (const m of [reflMatSea]) {
    m.uniforms.uReflMat.value.copy(_reflM);
    m.uniforms.uTime.value = t;
    m.uniforms.uCam.value.copy(camera.position);
  }
  if (groundUniforms) { groundUniforms.uSlTime.value = t; groundUniforms.uReflOn.value = 1; }
  const prevRT = renderer.getRenderTarget();
  renderer.setRenderTarget(reflRT);
  renderer.render(scene, mirrorCam);
  renderer.setRenderTarget(prevRT);
  hidden.forEach(m => { m.visible = true; });
  rainLayers.forEach((l, i) => { l.lines.visible = rainWas[i]; });
}

function addCollider(x, z, hx, hz) { colliders.push({ x0: x - hx, x1: x + hx, z0: z - hz, z1: z + hz }); }
function solidBox(w, h, d, mat, x, y, z, opts = {}) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = opts.cast !== false; m.receiveShadow = true;
  worldGroup.add(m);
  if (opts.occ) occluders.push(m);
  return m;
}

let matContainer, matContainerTinted = [], matConcrete, matWood, matDark, matSteel, matYellow;

/* Saltline 场景融合:旋转件统一驱动(起重机雷达 / 仓库排风扇 / 货轮雷达) */
const spinners = [];
/* 环境音调度计时(雾角 / 鸥鸣 / 箱体撞响) */
const ambient = { fog: rand(26, 60), gull: rand(8, 22), bang: rand(24, 55) };
/* 远景海鸥群(致敬 Saltline gull flock——几猫港区的上空本来就属于夜鸥) */
let flock = null;
function buildFlock() {
  flock = new THREE.Group();
  const matBird = new THREE.MeshBasicMaterial({ color: 0x11161d });
  for (let i = 0; i < 7; i++) {
    const b = new THREE.Group();
    const mkWing = side => {
      const pivot = new THREE.Group();
      const wing = new THREE.Mesh(new THREE.BoxGeometry(.85, .02, .24), matBird);
      wing.position.x = side * .42;
      pivot.add(wing);
      b.add(pivot);
      return pivot;
    };
    const wl = mkWing(-1), wr = mkWing(1);
    b.userData = { wl, wr, phase: rand(0, 6.3), ang: rand(0, 6.3), r: rand(24, 42), h: rand(20, 30), sp: rand(.14, .28) };
    flock.add(b);
  }
  flock.position.set(46, 0, -110); // 海面上空盘旋
  scene.add(flock);
}

/* ---------- 地面:湿沥青(Saltline apron_wet 移植) ----------
   世界 XZ 程序化骨料 / 色差 / 水洼场(干 → 潮 → 浸透 → 水膜 → 水洼),粗糙度逐级变滑,
   法线随湿度变平 + 雨点涟漪,标线在着色器里画(水洼能盖住它),最后混入平面倒影。 */
let groundUniforms = null;
const GROUND_HEAD = /* glsl */`
uniform sampler2D tSlNoise;
uniform sampler2D tRefl;
uniform mat4 uReflMat;
uniform float uSlTime;
uniform float uSlRain;
uniform float uReflOn;
varying vec3 vGWorld;
float gPuddle;
float gSoak;
float gFilm;
vec2 gNxz;
float gFbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * texture2D(tSlNoise, p).r; p = p * 2.03 + vec2(0.17, 0.31); a *= 0.5; }
  return s / 0.9375;
}
float gBand(float v, float a, float b) { return step(a, v) * step(v, b); }
float gFbm2(vec2 p) { return texture2D(tSlNoise, p).r * 0.67 + texture2D(tSlNoise, p * 2.07 + 0.23).r * 0.33; }`;
const GROUND_ALB = /* glsl */`
vec2 gXZ = vGWorld.xz;
float gGrain = gFbm(gXZ * 2.7);
float gPatch = gFbm(gXZ * 0.33 + 0.21);
float gMacro = gFbm(gXZ * 0.045 + 0.37);
float gPn = gFbm2(gXZ * 0.016 + 0.13);   // 水洼成片而不是碎点
// 一直在下雨:整片浸透,低洼处积成大块水洼(边缘渐变),浸透区里另有薄水膜
gPuddle = smoothstep(0.70, 0.84, gPn);
gSoak = 1.0 - gPuddle;
gFilm = smoothstep(0.52, 0.58, gPn) * (1.0 - smoothstep(0.58, 0.61, gPn));
float gDamp = 1.0;
vec3 gAlb = mix(vec3(0.165, 0.168, 0.175), vec3(0.215, 0.215, 0.222), gGrain);
gAlb *= (0.84 + 0.32 * gPatch) * (0.86 + 0.28 * gMacro);
gAlb = mix(gAlb, gAlb * 0.80 + vec3(0.004, 0.005, 0.0055), gSoak);
// 主路标线(与旧面片同位):黄虚线 / 两侧黄实线 / 白色斑马条,带磨损
{
  float u = gXZ.x + 75.5;
  float wear = 0.12 + 0.88 * smoothstep(0.25, 0.62, gFbm(gXZ * 1.7 + 0.53));
  float dash = step(0.0, u) * step(mod(u, 8.0), 3.0) * step(u, 151.0) * gBand(gXZ.y, 51.85, 52.15);
  float edge = step(-81.0, gXZ.x) * step(gXZ.x, 69.0) * clamp(gBand(gXZ.y, 48.27, 48.53) + gBand(gXZ.y, 55.47, 55.73), 0.0, 1.0);
  float bu = gXZ.x + 60.8;
  float bars = step(0.0, bu) * step(bu, 7.6) * step(mod(bu, 1.7), 0.8) * gBand(gXZ.y, 48.8, 55.2);
  vec3 yellow = vec3(0.5, 0.4, 0.1);
  gAlb = mix(gAlb, yellow, max(dash, edge) * wear);
  gAlb = mix(gAlb, vec3(0.68, 0.7, 0.7), bars * wear);
}
// 裂缝与油渍暗带
gAlb *= 1.0 - 0.55 * smoothstep(0.035, 0.0, abs(gFbm(gXZ * 0.9 + 0.7) - 0.5));
gAlb *= 1.0 - 0.2 * smoothstep(0.55, 0.75, gFbm(gXZ * 0.12 + 0.9));
gAlb = mix(gAlb, vec3(0.028, 0.03, 0.032), gPuddle);
diffuseColor.rgb *= gAlb;`;
const GROUND_ROUGH = /* glsl */`
float roughnessFactor = 0.62 + (gGrain - 0.5) * 0.12;
roughnessFactor = mix(roughnessFactor, 0.42 + (gGrain - 0.5) * 0.10, gSoak * 0.9);
roughnessFactor = mix(roughnessFactor, 0.2, gFilm);
roughnessFactor = mix(clamp(roughnessFactor, 0.14, 1.0), 0.05, gPuddle);`;
const GROUND_NORMAL = /* glsl */`
{
  vec2 gN2 = (texture2D(tSlNoise, gXZ * 2.7).gb - 0.5) * mix(0.8, 0.04, max(gFilm, gSoak * 0.85));
  gN2 *= 1.0 - gPuddle;
  // 雨点涟漪:每格一个落点,相位随时间推进(近处才算)
  float gW = gPuddle + gFilm * 0.25;
  float gNear = 1.0 - smoothstep(9.0, 30.0, distance(cameraPosition, vGWorld));
  if (gW * gNear * uSlRain > 0.01) {
    vec2 cell = floor(gXZ * 1.6);
    vec2 f = fract(gXZ * 1.6) - 0.5;
    vec2 rnd = texture2D(tSlNoise, (cell + 0.5) / 128.0).rg;
    vec4 rnd2 = texture2D(tSlNoise, (cell + 0.37) / 128.0);
    float ph = fract(uSlTime * (0.7 + rnd.x * 0.6) + rnd.y);
    vec2 q = f - (rnd2.rg - 0.5) * 0.6;
    float r = length(q);
    float ring = sin((r - ph * 0.5) * 46.0) * smoothstep(0.5, 0.0, r) * (1.0 - ph) * smoothstep(0.0, 0.06, r);
    gN2 += (q / max(r, 1e-3)) * ring * 0.5 * gW * gNear * uSlRain;
  }
  gNxz = gN2;
  normal = normalize((viewMatrix * vec4(gN2.x, 1.0, gN2.y, 0.0)).xyz);
}`;
const GROUND_OUT = /* glsl */`
{
  vec3 gV = normalize(cameraPosition - vGWorld);
  vec4 gRc = uReflMat * vec4(vGWorld.x, 0.0, vGWorld.z, 1.0);
  vec2 gRuv = gRc.xy / max(gRc.w, 1e-4);
  float gVy = clamp(gV.y, 0.0, 1.0);
  // 倒影被表面起伏拉花:越近越强,竖向拉伸
  float gDk = (gPuddle + gSoak * 0.2) / (1.0 + distance(cameraPosition, vGWorld) * 0.06);
  vec2 gFwd = normalize(-gV.xz + vec2(1e-5, 0.0));
  vec2 gSide = vec2(-gFwd.y, gFwd.x);
  vec2 gTilt = vec2(dot(gNxz, gSide) * max(gV.y, 0.03), dot(gNxz, gFwd)) * gDk;
  gRuv += clamp(gTilt, -0.12, 0.12) * 0.5;
  // 模糊级:干地最糊,浸透 / 水膜渐清,水洼最清;掠射角更清
  float gLodD = mix(3.4, 2.2, pow(1.0 - gVy, 5.0));
  float gLod = mix(mix(gLodD, min(gLodD, 2.4), gSoak), 0.25, gPuddle);
  vec2 gSt = vec2(0.0, 0.004 + (1.0 - gPuddle) * 0.02);
  vec2 gLo = vec2(0.002), gHi = vec2(0.998);
  vec3 gPr = texture2D(tRefl, clamp(gRuv, gLo, gHi), gLod).rgb * 0.5
           + texture2D(tRefl, clamp(gRuv + gSt, gLo, gHi), gLod + 0.6).rgb * 0.25
           + texture2D(tRefl, clamp(gRuv - gSt * 0.6, gLo, gHi), gLod + 0.6).rgb * 0.25;
  gPr = min(gPr, vec3(48.0));
  float gGraz = pow(1.0 - gVy, 5.0);
  float gPw = gPuddle * 0.42 + gSoak * 0.08 * (0.25 + 0.75 * gGraz) + gFilm * 0.05 + 0.02;
  outgoingLight = mix(outgoingLight, gPr, clamp(gPw, 0.0, 0.95) * uReflOn);
  gl_FragColor = vec4(outgoingLight, diffuseColor.a);
}`;
function makeGroundMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, envMapIntensity: .35 });
  m.onBeforeCompile = shader => {
    shader.uniforms.tSlNoise = { value: getSlNoise() };
    shader.uniforms.tRefl = { value: reflRT.texture };
    shader.uniforms.uReflMat = { value: _reflM };   // 共享引用:updateReflector 原地更新
    shader.uniforms.uSlTime = { value: 0 };
    shader.uniforms.uSlRain = { value: 1 };
    shader.uniforms.uReflOn = { value: 0 };
    groundUniforms = shader.uniforms;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGWorld;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvGWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + GROUND_HEAD)
      .replace('#include <map_fragment>', GROUND_ALB)
      .replace('#include <roughnessmap_fragment>', GROUND_ROUGH)
      .replace('#include <normal_fragment_maps>', GROUND_NORMAL)
      .replace('#include <output_fragment>', GROUND_OUT);
  };
  m.customProgramCacheKey = () => 'jm-ground';
  return m;
}

function buildGround() {
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(240, 174), makeGroundMaterial());
  ground.rotation.x = -Math.PI / 2; ground.position.set(0, 0, -7);
  ground.receiveShadow = true;
  worldGroup.add(ground);
  occluders.push(ground);
  groundMesh = ground;

  /* 水面(平面反射 shader,倒映龙门吊/货轮/灯火) */
  const water = new THREE.Mesh(new THREE.PlaneGeometry(320, 160), reflMatSea);
  water.rotation.x = -Math.PI / 2; water.position.set(0, -0.22, -164);
  worldGroup.add(water);
  seaMesh = water;

  /* 码头边缘 */
  solidBox(240, 1.3, 2.2, matConcrete, 0, 0.42, -83.4);

  /* 主路标线:已并入地面着色器(GROUND_ALB),水洼倒影能盖住它 */

  /* —— Saltline 场景融合:码头岸线细节 —— */
  // 舷侧轮胎护舷(挂在码头壁上)
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: .95 });
  for (let x = -66; x <= 66; x += 12) {
    const tire = new THREE.Mesh(new THREE.TorusGeometry(.52, .2, 8, 18), tireMat);
    tire.position.set(x + rand(-1.5, 1.5), .52, -84.35);
    tire.castShadow = true;
    worldGroup.add(tire);
  }
  // 系船柱
  for (let x = -60; x <= 60; x += 20) {
    const bollard = new THREE.Mesh(new THREE.CylinderGeometry(.14, .26, .55, 10), matSteel);
    bollard.position.set(x, 1.32, -82.6);
    bollard.castShadow = true;
    worldGroup.add(bollard);
    addCollider(x, -82.6, .3, .3);
  }
  // 登船梯(四号泊位,撤离点旁下到海面)
  {
    const railGeo = new THREE.BoxGeometry(.07, 4.6, .07);
    [-.22, .22].forEach(dx => {
      const rail = new THREE.Mesh(railGeo, matSteel);
      rail.position.set(10 + dx, -1.2, -84.4);
      worldGroup.add(rail);
    });
    for (let k = 0; k < 9; k++) {
      const rung = new THREE.Mesh(new THREE.BoxGeometry(.5, .06, .07), matSteel);
      rung.position.set(10, 1.0 - k * .5, -84.4);
      worldGroup.add(rung);
    }
  }
  // 地面大字 stencil:保持净空(Saltline "KEEP CLEAR" 的几猫版)
  const stencil1 = new THREE.Mesh(new THREE.PlaneGeometry(12, 3),
    new THREE.MeshBasicMaterial({ map: texStencil('保持净空', 'KEEP CLEAR — BERTH 4', 'rgba(212,170,60,.8)'), transparent: true }));
  stencil1.rotation.x = -Math.PI / 2; // canvas 上缘 → 北:从堆场走来的玩家正好可读
  stencil1.position.set(10, .03, -74);
  worldGroup.add(stencil1);
}

/* 堆场集装箱 */
let containerIM;
function buildContainers() {
  // 横排:[x, z, len, levels, colorIdx];纵列(rot90°):[x, z, 0, len, levels, colorIdx]
  const defs = [
    // 堆场横排
    [-56, -24, 12, 2, 0], [-42, -24, 6, 1, 1], [-34, -24, 6, 2, 3], [-16, -24, 12, 1, 2],
    [-58, -12, 6, 3, 1], [-48, -12, 12, 2, 4], [-32, -12, 6, 1, 0], [-22, -12, 6, 2, 5],
    [-54, 0, 6, 1, 3], [-44, 0, 6, 2, 0], [-28, 0, 6, 3, 2], [-14, 0, 12, 1, 1],
    [-56, 10, 12, 2, 5], [-40, 10, 6, 1, 2], [-30, 10, 6, 3, 4], [-16, 10, 6, 2, 0],
    [-50, 20, 6, 1, 1], [-38, 20, 12, 2, 3], [-20, 20, 6, 1, 5],
    // 堆场纵列
    [-8, -18, 0, 6, 2, 4], [-8, 2, 0, 12, 2, 0], [-64, -14, 0, 6, 1, 2], [-66, 12, 0, 6, 2, 5],
    // 码头沿线
    [-34, -64, 12, 1, 1], [-20, -64, 6, 2, 4], [8, -58, 0, 6, 1, 3],
    [24, -62, 6, 1, 0], [36, -64, 12, 2, 2], [52, -62, 6, 1, 5],
    // 仓库周边 / 散置
    [30, -30, 0, 6, 1, 3], [58, 2, 0, 6, 1, 1], [-46, 40, 6, 1, 2], [-13, 34, 6, 1, 4],
    // 二期加料:补足层次
    [-4, 44, 6, 1, 5], [-70, 36, 6, 1, 1], [12, 30, 6, 1, 2], [20, 36, 12, 1, 3],
    [-2, -36, 12, 2, 4], [14, -40, 6, 1, 1], [44, -30, 6, 2, 0], [56, -24, 12, 1, 4],
    [-24, -46, 6, 1, 2], [60, -46, 6, 1, 3], [16, -44, 0, 6, 1, 5], [68, -10, 0, 6, 1, 2],
  ];
  let count = 0;
  defs.forEach(d => { count += d.length === 5 ? d[3] : d[4]; });
  containerIM = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), matContainer, count);
  containerIM.castShadow = containerIM.receiveShadow = true;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
  const e = new THREE.Euler(), col = new THREE.Color();
  let i = 0;
  defs.forEach(d => {
    let x, z, len, lv, ci, rotY;
    if (d.length === 5) { x = d[0]; z = d[1]; len = d[2]; lv = d[3]; ci = d[4]; rotY = 0; }
    else { x = d[0]; z = d[1]; len = d[3]; lv = d[4]; ci = d[5]; rotY = Math.PI / 2; }
    const hx = rotY === 0 ? len / 2 : 1.32;
    const hz = rotY === 0 ? 1.32 : len / 2;
    addCollider(x, z, hx, hz);
    e.set(0, rotY, 0);
    for (let k = 0; k < lv; k++) {
      p.set(x, 1.31 + 2.62 * k, z);
      q.setFromEuler(e);
      s.set(len, 2.6, 2.6);
      m4.compose(p, q, s);
      containerIM.setMatrixAt(i, m4);
      col.set(palette[ci]).multiplyScalar(rand(.86, 1.08));
      containerIM.setColorAt(i, col);
      i++;
    }
  });
  containerIM.count = i;
  containerIM.instanceMatrix.needsUpdate = true;
  if (containerIM.instanceColor) containerIM.instanceColor.needsUpdate = true;
  worldGroup.add(containerIM);
  occluders.push(containerIM);
}

/* 仓库 */
function buildWarehouse() {
  const wallMat = new THREE.MeshStandardMaterial({ map: texRib(), roughness: .8, metalness: .1, color: 0x5d646c, envMapIntensity: .45 });
  const wh = new THREE.Group();
  // 北墙 / 南墙(z=-24 / -8),x 28..64
  const n = new THREE.Mesh(new THREE.BoxGeometry(36, 12, .6), wallMat); n.position.set(46, 6, -24.3);
  const s = new THREE.Mesh(new THREE.BoxGeometry(36, 12, .6), wallMat); s.position.set(46, 6, -7.7);
  const e = new THREE.Mesh(new THREE.BoxGeometry(.6, 12, 16), wallMat); e.position.set(64.3, 6, -16);
  const w1 = new THREE.Mesh(new THREE.BoxGeometry(.6, 12, 6), wallMat); w1.position.set(27.7, 6, -21);
  const w2 = new THREE.Mesh(new THREE.BoxGeometry(.6, 12, 4), wallMat); w2.position.set(27.7, 6, -10);
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(.6, 7.5, 6), wallMat); lintel.position.set(27.7, 8.25, -15);
  // 波纹钢屋顶(Saltline corrugated roof;中段留天窗带)
  const roofMat = new THREE.MeshStandardMaterial({ map: texRib(), color: 0x4a5058, roughness: .75, metalness: .25 });
  const roof = new THREE.Mesh(new THREE.BoxGeometry(18.5, .5, 17), roofMat); roof.position.set(37.25, 12.2, -16);
  const roof2 = new THREE.Mesh(new THREE.BoxGeometry(6.5, .5, 17), roofMat); roof2.position.set(60.75, 12.2, -16);
  // 内部吊灯
  [[40, -16], [54, -16]].forEach(([x, z]) => {
    const pl = new THREE.PointLight(0xffd2a0, 2.2, 26, 2); pl.position.set(x, 8.6, z); scene.add(pl);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffd9a8, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .8 }));
    glow.scale.set(1.6, 1.6, 1); glow.position.set(x, 8.4, z); scene.add(glow);
    // 灯罩(Saltline pendant light)
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(.06, .5, .4, 12, 1, true),
      new THREE.MeshStandardMaterial({ color: 0x22262c, roughness: .7, metalness: .3, side: THREE.DoubleSide }));
    shade.position.set(x, 9.0, z); wh.add(shade);
    const bulb = new THREE.Mesh(new THREE.CircleGeometry(.34, 12),
      new THREE.MeshBasicMaterial({ color: 0xffe2b8 }));
    bulb.rotation.x = Math.PI / 2; bulb.position.set(x, 8.82, z); wh.add(bulb);
  });
  // 天窗带:屋顶东侧缺口整条透天(真实天空/雨/太阳光都从这里进来),加钢框条 + 一层薄玻璃
  const skyGlass = new THREE.Mesh(new THREE.PlaneGeometry(11, 17),
    new THREE.MeshBasicMaterial({ color: 0xa9bccd, transparent: true, opacity: .1, side: THREE.DoubleSide, depthWrite: false, fog: false }));
  skyGlass.rotation.x = Math.PI / 2; skyGlass.position.set(52, 12.1, -16); skyGlass.renderOrder = 1; wh.add(skyGlass);
  const mullionMat = new THREE.MeshStandardMaterial({ color: 0x2c3138, roughness: .6, metalness: .4 });
  for (let mz = -23; mz <= -9; mz += 3.5) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(11, .34, .16), mullionMat);
    bar.position.set(52, 12.0, mz); bar.castShadow = true; wh.add(bar);
  }
  // 通风百叶(东墙内衬两块)
  const louverMat = new THREE.MeshStandardMaterial({ map: texLouver(), roughness: .8, metalness: .2 });
  [[-19.6, 6.4], [-12.4, 3.2]].forEach(([dz, dh]) => {
    const lv = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 2.4), louverMat);
    lv.rotation.y = -Math.PI / 2; lv.position.set(63.9, dh, dz);
    wh.add(lv);
  });
  // 屋顶旋转排风扇(Saltline roof fan 1.7 rad/s)
  const fanHub = new THREE.Mesh(new THREE.CylinderGeometry(.28, .28, .3, 10), matSteel);
  fanHub.position.set(56.5, 12.75, -16); wh.add(fanHub);
  const fan = new THREE.Group(); fan.position.set(56.5, 12.6, -16);
  for (let i = 0; i < 4; i++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(1.7, .04, .34), matSteel);
    blade.position.x = 1.0;
    const pivot = new THREE.Group();
    pivot.rotation.y = i * Math.PI / 2 + .4;
    pivot.add(blade);
    fan.add(pivot);
  }
  wh.add(fan);
  spinners.push({ obj: fan, speed: 1.7 });
  [n, s, e, w1, w2, lintel, roof, roof2].forEach(m => { m.castShadow = m.receiveShadow = true; wh.add(m); occluders.push(m); });
  // 内部环氧地坪:通道划线 + 大字 stencil + 油渍
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(35.6, 15.4), new THREE.MeshStandardMaterial({ map: texEpoxy(), roughness: .55, metalness: .05 }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(46, .02, -16); floor.receiveShadow = true;
  wh.add(floor);
  // 卷帘门装饰(南墙)
  const door = new THREE.Mesh(new THREE.BoxGeometry(8, 5.5, .2), new THREE.MeshStandardMaterial({ color: 0x55606a, roughness: .6, metalness: .4 }));
  door.position.set(40, 2.85, -7.55); wh.add(door);
  const sign = new THREE.Sprite(new THREE.SpriteMaterial({ map: texLabel('几猫港务 · 4号库', '#ffb877'), transparent: true, fog: false }));
  sign.scale.set(7, 2.2, 1); sign.position.set(40, 7.2, -7.4); wh.add(sign);
  worldGroup.add(wh);
  addCollider(46, -24.3, 18.3, .9); addCollider(46, -7.7, 18.3, .9);
  addCollider(64.3, -16, .9, 8.3);
  addCollider(27.7, -21, .9, 3.3); addCollider(27.7, -10, .9, 2.3);
  // 内部料箱
  [[36, -21, 2], [56, -10, 1], [35, -11, 1], [58, -20, 2]].forEach(([x, z, lv]) => {
    for (let k = 0; k < lv; k++) solidBox(1.5, 1.5, 1.5, matWood, x + rand(-.1, .1), .78 + 1.52 * k, z, { occ: k === 0 });
    addCollider(x, z, .85, .85);
  });
}

/* 龙门吊 */
function buildCrane(cx, cz) {
  const g = new THREE.Group();
  const legMat = new THREE.MeshStandardMaterial({ color: 0x323844, roughness: .7, metalness: .35 });
  const legGeo = new THREE.BoxGeometry(1.2, 19, 1.2);
  [[-4, 11], [4, 11], [-4, -11], [4, -11]].forEach(([dx, dz]) => {
    const leg = new THREE.Mesh(legGeo, legMat);
    leg.position.set(cx + dx, 9.5, cz + dz); leg.castShadow = true;
    g.add(leg); occluders.push(leg);
    addCollider(cx + dx, cz + dz, .8, .8);
  });
  const beam = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.8, 30), legMat);
  beam.position.set(cx, 19.6, cz); beam.castShadow = true; g.add(beam);
  const house = new THREE.Mesh(new THREE.BoxGeometry(3, 2.2, 4.4), legMat);
  house.position.set(cx, 21.1, cz + 9); g.add(house);
  const boom = new THREE.Mesh(new THREE.BoxGeometry(2, 1.4, 12), legMat);
  boom.position.set(cx, 20.2, cz - 19.5); boom.rotation.x = -.1; g.add(boom);
  const trolley = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.2, 1.8), matSteel);
  trolley.position.set(cx, 18.4, cz - 1); g.add(trolley);
  const cable = new THREE.Mesh(new THREE.CylinderGeometry(.05, .05, 13, 6), matDark);
  cable.position.set(cx, 11.9, cz - 1); g.add(cable);
  const spreader = new THREE.Mesh(new THREE.BoxGeometry(2.6, .3, .4), matYellow);
  spreader.position.set(cx, 5.2, cz - 1); g.add(spreader);
  const hangC = new THREE.Mesh(new THREE.BoxGeometry(12, 2.6, 2.6), matContainerTinted[0]);
  hangC.position.set(cx, 3.7, cz - 1); hangC.castShadow = true; g.add(hangC);
  const warn = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff4040, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .8, fog: false }));
  warn.scale.set(2.4, 2.4, 1); warn.position.set(cx, 22.8, cz + 9); g.add(warn);
  // —— Saltline 融合:塔顶旋转雷达 + 塔身铭牌(SALTLINE 04 → 几猫港机) ——
  const radar = new THREE.Mesh(new THREE.BoxGeometry(1.9, .14, .34), matSteel);
  radar.position.set(cx, 22.7, cz + 9); g.add(radar);
  spinners.push({ obj: radar, speed: 1.9 });
  const tag = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 1.1),
    new THREE.MeshBasicMaterial({ map: texStencil('几猫港机', 'JIMAO PORT CRANE · JC-04', 'rgba(214,206,170,.85)'), transparent: true }));
  tag.position.set(cx - 1.56, 21.1, cz + 9); tag.rotation.y = -Math.PI / 2;
  g.add(tag);
  worldGroup.add(g);
}

/* 货轮 */
let navLight, shipGrp;
function buildShip() {
  shipGrp = new THREE.Group();
  const hullMat = new THREE.MeshStandardMaterial({ color: 0x20242b, roughness: .6, metalness: .3 });
  const hull = new THREE.Mesh(new THREE.BoxGeometry(58, 7, 15), hullMat);
  hull.position.set(2, 4, -97); hull.castShadow = true;
  shipGrp.add(hull); occluders.push(hull); addCollider(2, -97, 29, 7.5);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(58.6, .9, 15.6), new THREE.MeshStandardMaterial({ color: 0x5e2f23, roughness: .8 }));
  stripe.position.set(2, 1.1, -97); shipGrp.add(stripe);
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x30353d, roughness: .9 });
  const deck = new THREE.Mesh(new THREE.BoxGeometry(57, .4, 14.4), deckMat);
  deck.position.set(2, 7.6, -97); shipGrp.add(deck);
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(7, 9, 12), new THREE.MeshStandardMaterial({ map: texWindows(), emissive: 0xffd9a0, emissiveMap: texWindows(), emissiveIntensity: 1.5, roughness: .7, color: 0x2a2f38 }));
  bridge.position.set(20, 12.1, -100); bridge.castShadow = true;
  shipGrp.add(bridge); occluders.push(bridge);
  // 甲板集装箱
  [[-14, 8.8, -99, 0], [-14, 11.4, -99, 1], [2, 8.8, -99, 2], [2, 8.8, -95, 4], [18, 8.8, -97, 3], [-4, 8.8, -97, 5]].forEach(([x, y, z, ci]) => {
    const c = new THREE.Mesh(new THREE.BoxGeometry(6, 2.6, 2.6), matContainerTinted[ci % matContainerTinted.length]);
    c.position.set(x, y, z); c.castShadow = true; shipGrp.add(c);
  });
  // —— Saltline 融合:舷名(KITTIWAKE → 夜鸥号)+ 桅杆 + 旋转雷达 ——
  const name = new THREE.Mesh(new THREE.PlaneGeometry(17, 4.25),
    new THREE.MeshBasicMaterial({ map: texStencil('夜鸥号', 'JIMAO LINE · NIGHT GULL', 'rgba(222,228,234,.85)'), transparent: true }));
  name.position.set(2, 4.9, -89.4); shipGrp.add(name);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(.09, .14, 3.6, 6), matSteel);
  mast.position.set(20, 19.3, -100); shipGrp.add(mast);
  const shipRadar = new THREE.Mesh(new THREE.BoxGeometry(2.3, .16, .36), matSteel);
  shipRadar.position.set(20, 21.2, -100); shipGrp.add(shipRadar);
  spinners.push({ obj: shipRadar, speed: -1.9 });
  worldGroup.add(shipGrp);
  navLight = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff4040, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  navLight.scale.set(3, 3, 1); navLight.position.set(20, 21.1, -100);
  scene.add(navLight);
  // 登船舷梯
  const ramp = new THREE.Mesh(new THREE.BoxGeometry(2.2, .14, 7.4), matSteel);
  ramp.position.set(10, .35, -86.6); ramp.rotation.x = .16;
  worldGroup.add(ramp);
}


/* 仓库内部货架与货物(照原版实拍):蓝立柱 + 橙横梁的仓储货架、架上木箱纸箱、
   蓝色塑料桶、红色油桶、白色 IBC 吨桶、入口黄黑警示柱、黄色配电箱、三脚架设备 */
function buildWarehouseProps() {
  const matRackPost = new THREE.MeshStandardMaterial({ color: 0x2b4a78, roughness: .58, metalness: .45 });
  const matRackBeam = new THREE.MeshStandardMaterial({ color: 0xb9622a, roughness: .55, metalness: .4 });
  const matShelf = new THREE.MeshStandardMaterial({ color: 0x3b4046, roughness: .85, metalness: .15 });
  const matCarton = new THREE.MeshStandardMaterial({ color: 0x9a7a52, roughness: .95, metalness: 0 });
  const matCartonDark = new THREE.MeshStandardMaterial({ color: 0x6d543a, roughness: .95, metalness: 0 });
  const matPlasticBlue = new THREE.MeshStandardMaterial({ color: 0x14304f, roughness: .55, metalness: .05 });
  const matDrumRed = new THREE.MeshStandardMaterial({ color: 0x8d2b21, roughness: .55, metalness: .25 });
  const matDrumRib = new THREE.MeshStandardMaterial({ color: 0x5e1a14, roughness: .5, metalness: .3 });
  const matIbc = new THREE.MeshStandardMaterial({ color: 0xcfd2c9, roughness: .28, metalness: .05, transparent: true, opacity: .62 });
  const matIbcFluid = new THREE.MeshStandardMaterial({ color: 0x6b5a2c, roughness: .5, metalness: 0, transparent: true, opacity: .55 });
  const matCage = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: .45, metalness: .6 });
  const matPanel = new THREE.MeshStandardMaterial({ color: 0x8a6d1d, roughness: .62, metalness: .2 });

  // 黄黑斜纹(警示柱)
  const stripeTex = canvasTex(64, 64, (g, w, h) => {
    g.fillStyle = '#d8b52a'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#191a1c'; g.lineWidth = 13;
    for (let i = -h; i < w + h; i += 26) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i + h, h); g.stroke(); }
  }, [1, 2]);
  const matStripe = new THREE.MeshStandardMaterial({ map: stripeTex, roughness: .6, metalness: .1 });

  const W = worldGroup;

  /* 单联货架:宽 3.6 深 1.1 高 4.7,三层横梁 + 层板 */
  function rackUnit(cx, cz, rotY) {
    const g = new THREE.Group();
    const H = 4.7, Wd = 3.6, D = 1.1;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(.09, H, .09), matRackPost);
      post.position.set(sx * (Wd / 2 - .045), H / 2, sz * (D / 2 - .045));
      post.castShadow = true; g.add(post);
    }
    for (const sx of [-1, 1]) {
      const br = new THREE.Mesh(new THREE.BoxGeometry(.05, 2.3, .05), matRackPost);
      br.position.set(sx * (Wd / 2 - .045), 1.2, 0); br.rotation.x = .62; g.add(br);
      const br2 = br.clone(); br2.rotation.x = -.62; br2.position.y = 3.5; g.add(br2);
    }
    const levels = [1.45, 2.95, 4.45];
    for (const y of levels) {
      for (const sz of [-1, 1]) {
        const beam = new THREE.Mesh(new THREE.BoxGeometry(Wd, .12, .07), matRackBeam);
        beam.position.set(0, y, sz * (D / 2 - .035));
        beam.castShadow = true; g.add(beam);
      }
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(Wd - .06, .035, D - .08), matShelf);
      shelf.position.set(0, y + .08, 0); shelf.receiveShadow = true; g.add(shelf);
    }
    g.position.set(cx, 0, cz); g.rotation.y = rotY || 0;
    W.add(g);
    addCollider(cx, cz, Wd / 2 + .1, D / 2 + .1);
    return { g, levels, Wd, D };
  }

  // 货架上随机堆货
  function fillRack(r) {
    for (const y of r.levels) {
      let x = -r.Wd / 2 + .35;
      while (x < r.Wd / 2 - .4) {
        const kind = Math.random();
        if (kind < .55) {
          const w = rand(.45, .8) * .62, h = rand(.35, .55) * .62, d = rand(.4, .6) * .62;
          const b = new THREE.Mesh(new THREE.BoxGeometry(w * 1.6, h * 1.6, d * 1.6), Math.random() < .25 ? matCartonDark : matCarton);
          b.position.set(x + w, y + .1 + h * .8, rand(-.15, .15));
          b.rotation.y = rand(-.08, .08);
          b.castShadow = true; r.g.add(b);
          x += w * 2.4;
        } else if (kind < .8) {
          const b = new THREE.Mesh(new THREE.CylinderGeometry(.21, .21, .72, 10), matPlasticBlue);
          b.position.set(x + .3, y + .46, rand(-.12, .12));
          b.castShadow = true; r.g.add(b);
          x += .78;
        } else {
          x += rand(.4, .9);
        }
      }
    }
  }

  [[34.2, -21.5], [37.8, -21.5], [41.4, -21.5], [45.0, -21.5]].forEach(a => fillRack(rackUnit(a[0], a[1], 0)));
  [[36.5, -11.6], [40.1, -11.6], [43.7, -11.6]].forEach(a => fillRack(rackUnit(a[0], a[1], Math.PI)));

  // 白色 IBC 吨桶
  function ibc(x, z) {
    const g = new THREE.Group();
    const tank = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.12, 1.0), matIbc);
    tank.position.y = .62; tank.castShadow = true; g.add(tank);
    const fluid = new THREE.Mesh(new THREE.BoxGeometry(.92, .78, .92), matIbcFluid);
    fluid.position.y = .52; g.add(fluid);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(.05, 1.2, .05), matCage);
      post.position.set(sx * .49, .62, sz * .49); g.add(post);
    }
    for (const y of [.18, .62, 1.06]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(1.02, .04, 1.02), matCage);
      bar.position.y = y; g.add(bar);
    }
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(.13, .13, .07, 10), matCage);
    cap.position.set(.28, 1.22, -.28); g.add(cap);
    g.position.set(x, 0, z); W.add(g);
    addCollider(x, z, .58, .58);
  }
  ibc(59.6, -21.2); ibc(60.8, -20.0);

  // 蓝塑桶 / 红油桶
  function drum(x, z, mat, rib) {
    const g = new THREE.Group();
    const b = new THREE.Mesh(new THREE.CylinderGeometry(.3, .3, .88, 12), mat);
    b.position.y = .44; b.castShadow = true; g.add(b);
    if (rib) for (const y of [.28, .6]) {
      const r2 = new THREE.Mesh(new THREE.TorusGeometry(.302, .018, 6, 16), matDrumRib);
      r2.rotation.x = Math.PI / 2; r2.position.y = y; g.add(r2);
    }
    g.position.set(x, 0, z); W.add(g);
    addCollider(x, z, .34, .34);
  }
  drum(57.6, -12.2, matPlasticBlue);
  drum(58.4, -12.9, matPlasticBlue);
  drum(32.0, -12.4, matDrumRed, true);
  drum(32.9, -12.4, matDrumRed, true);

  // 入口黄黑警示柱
  [[28.7, -19.4], [28.7, -10.6], [56.0, -8.7]].forEach(a => {
    const post = new THREE.Mesh(new THREE.BoxGeometry(.20, 1.15, .20), matStripe);
    post.position.set(a[0], .58, a[1]); post.castShadow = true; W.add(post);
    addCollider(a[0], a[1], .16, .16);
  });

  // 黄色配电箱
  {
    const x = 60.6, z = -9.4;
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.0, .12, .62), matShelf);
    base.position.set(x, .06, z); W.add(base);
    const box = new THREE.Mesh(new THREE.BoxGeometry(.92, 1.25, .54), matPanel);
    box.position.set(x, .75, z); box.castShadow = true; W.add(box);
    const top = new THREE.Mesh(new THREE.BoxGeometry(1.0, .08, .62), matShelf);
    top.position.set(x, 1.42, z); W.add(top);
    for (let i = 0; i < 6; i++) {
      const lv = new THREE.Mesh(new THREE.BoxGeometry(.7, .02, .03), matShelf);
      lv.position.set(x, .9 + i * .07, z + .28); W.add(lv);
    }
    addCollider(x, z, .55, .35);
  }

  // 三脚架测距仪
  {
    const x = 31.2, z = -16.4;
    for (let i = 0; i < 3; i++) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(.022, .022, 1.45, 6), matCage);
      const a = i * Math.PI * 2 / 3;
      leg.position.set(x + Math.cos(a) * .28, .72, z + Math.sin(a) * .28);
      leg.rotation.z = -Math.cos(a) * .22; leg.rotation.x = Math.sin(a) * .22;
      leg.castShadow = true; W.add(leg);
    }
    const head = new THREE.Mesh(new THREE.BoxGeometry(.26, .18, .3), matShelf);
    head.position.set(x, 1.5, z); head.castShadow = true; W.add(head);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(.055, 10), new THREE.MeshStandardMaterial({ color: 0x1b2230, roughness: .2, metalness: .5 }));
    lens.position.set(x, 1.52, z + .152); W.add(lens);
    addCollider(x, z, .3, .3);
  }
}

/* 路灯 / 火桶 / 杂物 */
const lampLights = [];
function buildProps() {
  const poleMat = matSteel;
  function lamp(x, z, dir, lit) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(.09, .12, 7.4, 8), poleMat);
    pole.position.set(x, 3.7, z); pole.castShadow = true; worldGroup.add(pole);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(.1, .1, 1.7), poleMat);
    arm.position.set(x, 7.2, z + dir * .8); worldGroup.add(arm);
    // 横担:原版高杆灯是一根横杆挑三盏灯
    const yoke = new THREE.Mesh(new THREE.BoxGeometry(2.1, .08, .1), poleMat);
    yoke.position.set(x, 7.28, z + dir * 1.5); worldGroup.add(yoke);
    const headMat = new THREE.MeshStandardMaterial({ color: 0x2a2e36, emissive: 0xffd9a8, emissiveIntensity: lit ? .9 : .25 });
    for (const ox of [-.95, 0, .95]) {
      const hd = new THREE.Mesh(new THREE.BoxGeometry(.34, .13, .52), headMat);
      hd.position.set(x + ox, 7.16, z + dir * 1.55);
      worldGroup.add(hd);
      const gl = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffd9a8, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: lit ? .8 : .28 }));
      gl.scale.set(1.7, 1.7, 1); gl.position.set(x + ox, 7.1, z + dir * 1.55);
      scene.add(gl);
    }
    if (lit) {
      const pl = new THREE.PointLight(0xffd9a0, 16, 26, 2);
      pl.position.set(x, 6.9, z + dir * 1.55);
      scene.add(pl); lampLights.push(pl);
    }
    addCollider(x, z, .3, .3);
  }
  // lit=1 才挂真实点光源(前向渲染每盏灯都是逐像素开销),其余只留自发光灯头+光晕
  [[-52, 58.5, -1, 1], [-20, 58.5, -1, 1], [12, 58.5, -1, 1], [44, 58.5, -1, 1], [-40, -79, 1, 1], [-8, -79, 1, 1], [24, -79, 1, 1]].forEach(a => lamp(...a));

  function fireBarrel(x, z) {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(.4, .42, 1.1, 10), new THREE.MeshStandardMaterial({ color: 0x4a3a30, roughness: .8 }));
    b.position.set(x, .55, z); b.castShadow = true; worldGroup.add(b);
    const flame = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff8c30, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    flame.scale.set(1.5, 2, 1); flame.position.set(x, 1.6, z); scene.add(flame);
    const pl = new THREE.PointLight(0xff8c40, 18, 16, 2); pl.position.set(x, 1.8, z);
    scene.add(pl); lampLights.push(pl);
    fireFlames.push({ flame, pl, x, z });
    addCollider(x, z, .5, .5);
  }
  fireBarrel(-44, 26); fireBarrel(18, -76);

  // 岗亭 & 拦车杆 & 锥桶
  const booth = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.7, 2.6), new THREE.MeshStandardMaterial({ color: 0x8f979e, roughness: .7 }));
  booth.position.set(-6, 1.35, 58); booth.castShadow = true;
  worldGroup.add(booth); occluders.push(booth); addCollider(-6, 58, 1.4, 1.4);
  const win = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1, .1), new THREE.MeshStandardMaterial({ color: 0x1c2128, emissive: 0xffe9b8, emissiveIntensity: .5, roughness: .3 }));
  win.position.set(-6, 1.6, 56.66); worldGroup.add(win);
  const bar = new THREE.Mesh(new THREE.BoxGeometry(.14, .14, 4.6), new THREE.MeshStandardMaterial({ color: 0xc23b2e, roughness: .6 }));
  bar.position.set(-2.6, 1.1, 52.6); bar.rotation.z = -.42; worldGroup.add(bar);
  [[-10, 49], [-12, 53.5], [-8.5, 55]].forEach(([x, z]) => {
    const cone = new THREE.Mesh(new THREE.ConeGeometry(.28, .7, 10), new THREE.MeshStandardMaterial({ color: 0xd8642c, roughness: .7 }));
    cone.position.set(x, .35, z); cone.castShadow = true; worldGroup.add(cone);
  });

  // 叉车
  {
    const fl = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1, 1.9), new THREE.MeshStandardMaterial({ color: 0xc7902e, roughness: .6 }));
    body.position.y = .78; body.castShadow = true; fl.add(body);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.05, .8, 1.1), matDark);
    cab.position.set(0, 1.6, -.25); fl.add(cab);
    const mast1 = new THREE.Mesh(new THREE.BoxGeometry(.1, 2.5, .12), matSteel); mast1.position.set(-.42, 1.35, 1.05);
    const mast2 = mast1.clone(); mast2.position.x = .42;
    fl.add(mast1, mast2);
    const fork = new THREE.Mesh(new THREE.BoxGeometry(.9, .06, .7), matSteel);
    fork.position.set(0, .3, 1.6); fl.add(fork);
    [[-.6, .8], [.6, .8], [-.6, -.7], [.6, -.7]].forEach(([x, z]) => {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(.3, .3, .2, 10), matDark);
      w.rotation.z = Math.PI / 2; w.position.set(x, .3, z); fl.add(w);
    });
    fl.position.set(-34, 0, 38); fl.rotation.y = .7;
    worldGroup.add(fl); addCollider(-34, 38, .9, 1.1);
  }

  // 护栏墩 & 泊位系船柱
  for (let x = -44; x <= 70; x += 14) {
    const jb = new THREE.Mesh(new THREE.BoxGeometry(2.4, .85, .5), slSurface({ color: 0x6a6f76, rough: .9, wet: [.18, .6, .5, .25], macro: [.25, .14, 3, .4] }));
    jb.position.set(x, .43, 44.2); jb.castShadow = true; worldGroup.add(jb);
    addCollider(x, 44.2, 1.3, .35);
  }
  [-44, -32, -4, 20, 32, 44].forEach(x => {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(.32, .38, .55, 10), matDark);
    b.position.set(x, .28, -81.5); b.castShadow = true; worldGroup.add(b);
    addCollider(x, -81.5, .38, .38);
  });

  // 水洼并入地面着色器(见 makeGroundMaterial):原先的独立水洼面片不再需要

  // 铁丝网围栏(南 / 西 / 东)
  const fenceMat = new THREE.MeshBasicMaterial({ map: texFence(), transparent: true, alphaTest: .4, side: THREE.DoubleSide, color: 0x8a929a });
  function fenceRun(x0, z0, x1, z1) {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const f = new THREE.Mesh(new THREE.PlaneGeometry(len, 2.6), fenceMat);
    f.position.set((x0 + x1) / 2, 1.3, (z0 + z1) / 2);
    f.rotation.y = -Math.atan2(z1 - z0, x1 - x0);
    worldGroup.add(f);
    const n = Math.round(len / 8);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(.06, .06, 2.8, 6), matDark);
      post.position.set(lerp(x0, x1, t), 1.4, lerp(z0, z1, t));
      worldGroup.add(post);
    }
  }
  fenceRun(-77, 66, 77, 66);
  fenceRun(-77, -58, -77, 66);
  fenceRun(77, -58, 77, 66);
}
const fireFlames = [];

/* 堆场杂项(照原版实拍补):缠绕膜托盘货 / 木箱堆 / 深蓝方桶 / 黄黑系缆桩
   原版空地上最多的就是这三种货:黑绿缠绕膜+红打包带的托盘垛、浅木色加固条木箱、深蓝塑料方桶 */
function buildYardGoods() {
  const wrapMat = slSurface({ color: 0x2c3a31, rough: .46, wet: [.06, .8, .6, 0], macro: [.12, .07, 4, .2] });
  const bandMat = new THREE.MeshStandardMaterial({ color: 0x9a3324, roughness: .5, emissive: 0x2a0a06, emissiveIntensity: .4 });
  const crateMat = slSurface({ color: 0x8b7150, rough: .85, wet: [.10, .5, .4, 0], macro: [.30, .14, 3, .35] });
  const crateEdge = new THREE.MeshStandardMaterial({ color: 0x453522, roughness: .8 });
  const drumMat = slSurface({ color: 0x1b3a61, rough: .48, metal: .15, wet: [.05, .78, .6, .3], macro: [.10, .06, 4, .2] });
  const palletMat2 = slSurface({ color: 0x5b4c3a, rough: .92, wet: [.12, .5, .4, 0], macro: [.3, .15, 3, .4] });

  // 缠绕膜托盘垛:底部木托盘 + 3 层膜包货,表面 2 竖 1 横红色打包带
  function wrappedLoad(x, z, rotY, scl) {
    const g = new THREE.Group();
    const pal = new THREE.Mesh(new THREE.BoxGeometry(1.30, .15, 1.10), palletMat2);
    pal.position.y = .075; pal.castShadow = true; g.add(pal);
    let y = .15;
    const tiers = 3;
    for (let k = 0; k < tiers; k++) {
      const w = (1.16 - k * .05) * rand(.96, 1.04), d = (.96 - k * .04) * rand(.96, 1.04), h = rand(.42, .55);
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wrapMat);
      b.position.set(rand(-.03, .03), y + h / 2, rand(-.03, .03));
      b.castShadow = true; g.add(b);
      y += h;
    }
    // 打包带:正面两条竖带 + 一条横带
    for (const bx of [-.34, .34]) {
      const st = new THREE.Mesh(new THREE.BoxGeometry(.07, y - .12, .012), bandMat);
      st.position.set(bx, (y - .12) / 2 + .12, .52); g.add(st);
      const sb = st.clone(); sb.position.z = -.52; g.add(sb);
    }
    const hb = new THREE.Mesh(new THREE.BoxGeometry(1.2, .07, .012), bandMat);
    hb.position.set(0, y * .62, .52); g.add(hb);
    const hb2 = hb.clone(); hb2.position.z = -.52; g.add(hb2);
    g.position.set(x, 0, z); g.rotation.y = rotY; g.scale.setScalar(scl || 1);
    worldGroup.add(g);
    addCollider(x, z, .7 * (scl || 1), .6 * (scl || 1));
  }

  // 木箱:浅木色箱体 + 深色加固条(四角竖条 + 上下横条)
  function woodCrate(x, z, rotY, scl) {
    const g = new THREE.Group();
    const W = 1.05 * (scl || 1), H = .82 * (scl || 1), D = .88 * (scl || 1);
    const body = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), crateMat);
    body.position.y = H / 2; body.castShadow = true; g.add(body);
    const t = .07;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const v = new THREE.Mesh(new THREE.BoxGeometry(t, H * 1.02, t), crateEdge);
      v.position.set(sx * (W / 2 - t / 2), H / 2, sz * (D / 2 - t / 2)); g.add(v);
    }
    for (const yy of [.08, H - .08]) {
      for (const sz of [-1, 1]) {
        const hbar = new THREE.Mesh(new THREE.BoxGeometry(W, t, .012), crateEdge);
        hbar.position.set(0, yy, sz * (D / 2 + .004)); g.add(hbar);
      }
    }
    g.position.set(x, 0, z); g.rotation.y = rotY; worldGroup.add(g);
    addCollider(x, z, W * .55, D * .55);
  }

  function blueDrum(x, z) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(.58, .88, .58), drumMat);
    b.position.set(x, .44, z); b.rotation.y = rand(0, 3); b.castShadow = true; worldGroup.add(b);
    const lid = new THREE.Mesh(new THREE.BoxGeometry(.62, .05, .62), matDark);
    lid.position.set(x, .90, z); lid.rotation.y = b.rotation.y; worldGroup.add(lid);
    addCollider(x, z, .34, .34);
  }

  // 空地里的货垛(避开主车道)
  [[-30, -6, .35, 1], [-24, 14, 1.9, .92], [-45, 26, .2, 1.06], [-57, -30, .9, 1],
   [11, 30, .5, .95], [24, -13.4, 2.4, 1.02], [-17, -14, .1, .9], [47, 7, 1.4, 1]]
    .forEach(([x, z, r, s2]) => wrappedLoad(x, z, r, s2));
  [[-34, 40, .3, 1], [-8, 45, 1.1, .9], [22, 21, 2.1, 1], [-61, 2, .6, .85]]
    .forEach(([x, z, r, s2]) => woodCrate(x, z, r, s2));
  [[-26.6, -6.2], [-44.4, 25.6], [8.4, 30.6], [45.6, 7.6]].forEach(([x, z]) => blueDrum(x, z));

  // 黄黑系缆桩:原版码头边一排带反光条纹的矮柱
  const bollardTex = canvasTex(64, 128, (g, w, h) => {
    g.fillStyle = '#d8a22c'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#1a1a1c';
    g.fillRect(0, 18, w, 16); g.fillRect(0, 60, w, 16);
  });
  const bollardMat = new THREE.MeshStandardMaterial({ map: bollardTex, roughness: .55, metalness: .1 });
  [-44, -32, -4, 20, 32, 44].forEach(x => {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(.20, .24, .95, 12), bollardMat);
    b.position.set(x, .48, -81.5); b.castShadow = true; worldGroup.add(b);
  });
}

/* 场景杂物:托盘 / 轮胎堆 / 电缆盘 */
function buildClutter() {
  const palletMat = new THREE.MeshStandardMaterial({ color: 0x5e5142, roughness: .9 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x141518, roughness: .95 });
  [[-44, 2], [-26, -18], [-10, 28], [6, 20], [20, -50], [-2, -40]].forEach(([x, z]) => {
    const n = 2 + (Math.random() * 2 | 0);
    for (let k = 0; k < n; k++) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1.3, .13, 1.3), palletMat);
      m.position.set(x + rand(-.06, .06), .08 + k * .14, z + rand(-.06, .06));
      m.rotation.y = rand(0, 3); m.castShadow = true;
      worldGroup.add(m);
    }
  });
  [[-62, 30], [-4, -30], [34, 30]].forEach(([x, z]) => {
    for (let k = 0; k < 3; k++) {
      const t = new THREE.Mesh(new THREE.TorusGeometry(.5, .2, 8, 16), tireMat);
      t.rotation.x = Math.PI / 2; t.position.set(x + rand(-.1, .1), .22 + k * .4, z);
      t.castShadow = true; worldGroup.add(t);
    }
  });
  [[-14, 40], [52, -8]].forEach(([x, z]) => {
    const r = new THREE.Mesh(new THREE.CylinderGeometry(.7, .7, .35, 14), matDark);
    r.rotation.z = Math.PI / 2; r.rotation.y = rand(0, 3);
    r.position.set(x, .72, z); r.castShadow = true;
    worldGroup.add(r);
  });

  // 巷道指示牌(Saltline 的 "LANE" 吊牌):窄体白字 + 琥珀色编号,微自发光,雨夜里像被下方灯光照亮
  const mkLaneSign = (x, z, rotY, no, sub) => {
    const tex = canvasTex(512, 192, (g, w, h) => {
      g.fillStyle = '#12171e'; g.fillRect(0, 0, w, h);
      g.strokeStyle = 'rgba(233,238,242,.4)'; g.lineWidth = 6; g.strokeRect(9, 9, w - 18, h - 18);
      g.textBaseline = 'middle';
      g.fillStyle = '#e9eef2'; g.textAlign = 'left'; g.font = '600 118px "Bahnschrift", "Arial Narrow", Impact, sans-serif';
      g.fillText('LANE', 34, 84);
      g.fillStyle = '#ffb54d'; g.textAlign = 'right'; g.font = '600 150px "Bahnschrift", "Arial Narrow", Impact, sans-serif';
      g.fillText(no, w - 34, 78);
      g.fillStyle = '#8a93a0'; g.textAlign = 'left'; g.font = '600 34px "Bahnschrift", "Arial Narrow", "Microsoft YaHei", sans-serif';
      g.fillText(sub, 36, 160);
    });
    const boardMat = new THREE.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: .5, roughness: .55, side: THREE.DoubleSide });
    const grp = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(.09, .11, 5.6, 10), matSteel);
    pole.position.y = 2.8; pole.castShadow = true; grp.add(pole);
    const board = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.0, .06), boardMat);
    board.position.set(1.39, 4.9, 0);   // 悬在立杆一侧
    board.castShadow = true; grp.add(board);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(2.6, .07, .07), matDark);
    arm.position.set(1.3, 5.46, 0); grp.add(arm);
    grp.position.set(x, 0, z); grp.rotation.y = rotY;
    worldGroup.add(grp);
    addCollider(x, z, .2, .2);
  };
  mkLaneSign(-36, 5.2, 0, '2', 'BERTH 4 · 四号泊位 →');
  mkLaneSign(-50, -6, Math.PI / 2, '1', 'YARD BLOCK A · 堆场 A 区 →');
}

/* 地面雾气体积感:缓慢漂移的低空雾片 */
const mistSprites = [];
function buildMist() {
  for (let i = 0; i < 9; i++) {
    const m = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, color: 0x46536e, blending: THREE.AdditiveBlending,
      depthWrite: false, transparent: true, opacity: .05 + Math.random() * .04,
    }));
    m.scale.set(rand(22, 34), rand(7, 12), 1);
    m.position.set(rand(-70, 60), rand(1.2, 3.2), rand(-78, 60));
    scene.add(m);
    mistSprites.push({ m, seed: rand(0, 9), spd: rand(.15, .35) });
  }
}
function updateMist(dt) {
  for (const ms of mistSprites) {
    ms.m.position.x += Math.sin(nowSec * .12 + ms.seed) * ms.spd * dt;
    ms.m.position.z += Math.cos(nowSec * .09 + ms.seed * 1.7) * ms.spd * dt;
    ms.m.material.opacity = .05 + Math.sin(nowSec * .2 + ms.seed) * .018;
  }
}

/* 中继装置 */
const relays = [];
function buildRelays() {
  const defs = [
    { x: -36, z: -6, label: '堆场中继' },
    { x: 46, z: -14, label: '仓库中继' },
    { x: -16, z: -70, label: '码头中继' },
  ];
  defs.forEach((d, idx) => {
    const g = new THREE.Group();
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.7, .14, 18), matConcrete);
    pad.position.y = .07; pad.receiveShadow = true; g.add(pad);
    const pedestal = new THREE.Mesh(new THREE.BoxGeometry(.36, 1.05, .36), matDark);
    pedestal.position.y = .62; pedestal.castShadow = true; g.add(pedestal);
    const head = new THREE.Mesh(new THREE.BoxGeometry(.52, .4, .42), matSteel);
    head.position.y = 1.35; g.add(head);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(.44, .07, .02), new THREE.MeshStandardMaterial({ color: 0x0c1116, emissive: 0x36e0ff, emissiveIntensity: 2.2 }));
    strip.position.set(0, 1.35, .22); g.add(strip);
    const ant = new THREE.Mesh(new THREE.CylinderGeometry(.02, .02, .8, 6), matSteel);
    ant.position.set(.12, 1.95, 0); g.add(ant);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.05, .028, 8, 40), new THREE.MeshBasicMaterial({ color: 0x36e0ff, transparent: true, opacity: .8, blending: THREE.AdditiveBlending, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = .18; g.add(ring);
    const light = new THREE.PointLight(0x36e0ff, 1.8, 15, 2);
    light.position.y = 1.6; g.add(light);
    const labelSpr = new THREE.Sprite(new THREE.SpriteMaterial({ map: texLabel(d.label, 'rgba(89,215,255,.9)'), transparent: true, fog: false }));
    labelSpr.scale.set(2.6, .82, 1); labelSpr.position.y = 2.55; g.add(labelSpr);
    // —— Saltline 融合:顶部双转子轴(切断时角速度弹簧归零,对照原作 relay_node) ——
    const rotor = new THREE.Group(); rotor.position.y = 1.62;
    const bar1 = new THREE.Mesh(new THREE.BoxGeometry(.62, .045, .07), matSteel);
    const bar2 = new THREE.Mesh(new THREE.BoxGeometry(.62, .045, .07), matSteel);
    bar2.rotation.y = Math.PI / 2;
    rotor.add(bar1, bar2);
    g.add(rotor);
    g.position.set(d.x, 0, d.z);
    worldGroup.add(g);
    occluders.push(pedestal);
    addCollider(d.x, d.z, .45, .45);
    relays.push({ ...d, idx, group: g, ring, light, strip, rotor, rotorV: 6, cutT: -1, done: false, progress: 0 });
  });
}

/* 撤离信标 */
let beacon, beaconLight, beaconLabel;
function buildBeacon() {
  beacon = new THREE.Group();
  const pillar = new THREE.Mesh(new THREE.CylinderGeometry(.55, .55, 26, 12, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x52e09a, transparent: true, opacity: .14, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  pillar.position.y = 13; beacon.add(pillar);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x52e09a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .9 }));
  glow.scale.set(4.5, 4.5, 1); glow.position.y = 1.2; beacon.add(glow);
  beaconLight = new THREE.PointLight(0x52e09a, 10, 26, 2);
  beaconLight.position.y = 1.6; beacon.add(beaconLight);
  beaconLabel = new THREE.Sprite(new THREE.SpriteMaterial({ map: texLabel('四号泊位 · 登船点', 'rgba(82,224,154,.95)'), transparent: true, fog: false }));
  beaconLabel.scale.set(3.4, 1.06, 1); beaconLabel.position.y = 3; beacon.add(beaconLabel);
  beacon.position.set(10, 0, -80.5);
  beacon.visible = false;
  scene.add(beacon);
}
const EXTRACT = new THREE.Vector3(10, 0, -80.5);

/* ============================================================
   敌人
   ============================================================ */
const ENEMY_DEFS = [
  { x: -52, z: -18, wp: [[-52, -18], [-14, -18]] },
  { x: -18, z: 5, wp: [[-18, 5], [-46, 5]] },
  { x: -60, z: 15, wp: [[-60, 15], [-14, 15]] },
  { x: 38, z: -16, wp: [[38, -16], [58, -16]] },
  { x: 24, z: -15, wp: [[20, -15], [38, -15]] },
  { x: 40, z: 40, wp: [[40, 40], [-40, 40]] },
  { x: -44, z: -72, wp: [[-44, -72], [0, -72]] },
  { x: 20, z: -72, wp: [[20, -72], [56, -72]] },
  { x: -30, z: 28, wp: [[-30, 28], [-30, 42]] },
];
const enemies = [];
const enemyRoot = new THREE.Group(); scene.add(enemyRoot);
const losRay = new THREE.Raycaster();
losRay.camera = camera;

class Enemy {
  constructor(def, idx) {
    this.idx = idx;
    this.spawn = { x: def.x, z: def.z };
    this.wp = def.wp; this.wpIdx = 0;
    this.pos = new THREE.Vector3(def.x, 0, def.z);
    this.yaw = 0;
    this.hp = 100; this.dead = false; this.deadT = 0;
    this.state = 'patrol';
    this.alerted = false;
    this.lastSeen = new THREE.Vector3();
    this.lostT = 0; this.searchT = 0;
    this.fireT = rand(.5, 1.4);
    this.perceiveT = Math.random() * .2;
    this.canSee = false;
    this.walkT = rand(0, 9);
    this.flashT = 0;
    this.buildMesh();
  }
  buildMesh() {
    const g = new THREE.Group();
    /* 人形佣兵(照原版敌人的装备层次重做):硬壳头盔 + 面罩 + 呼吸器、前胸甲 + MOLLE 弹匣袋、
       分段手臂(肩/肘/手)、分段腿(髋/膝/靴)、战术背包、肩部频闪灯、完整的步枪 */
    const matSuit = new THREE.MeshStandardMaterial({ color: 0x38352f, roughness: .9, metalness: .03 });
    const matPlate = new THREE.MeshStandardMaterial({ color: 0x43403a, roughness: .58, metalness: .22 });
    const matWeb = new THREE.MeshStandardMaterial({ color: 0x2a2724, roughness: .94, metalness: .02 });
    const matHelm = new THREE.MeshStandardMaterial({ color: 0x2b302b, roughness: .48, metalness: .32 });
    const matBoot = new THREE.MeshStandardMaterial({ color: 0x191c1b, roughness: .8, metalness: .1 });
    const matGlass = new THREE.MeshStandardMaterial({ color: 0x0e1418, roughness: .18, metalness: .5 });
    const matGun = new THREE.MeshStandardMaterial({ color: 0x1b1f22, roughness: .45, metalness: .55 });
    const matLamp = new THREE.MeshStandardMaterial({ color: 0x14181a, emissive: 0xffb060, emissiveIntensity: 1.7, roughness: .4 });
    this.matBody = matPlate;
    const box = (w, h, d, mat, x, y, z, parent) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z); m.castShadow = true; parent.add(m); return m;
    };

    // ---- 躯干:内衬 + 前后甲板 + 弹匣袋 + 腰带 + 背包 + 频闪灯 ----
    const torso = new THREE.Group(); torso.position.y = .96;
    const core = box(.40, .54, .24, matSuit, 0, .27, 0, torso);
    core.userData = { enemy: this, part: 'body' };
    box(.42, .40, .11, matPlate, 0, .33, .15, torso);
    box(.40, .44, .11, matPlate, 0, .29, -.14, torso);
    for (let i = 0; i < 3; i++) box(.10, .13, .06, matWeb, -.13 + i * .13, .21, .215, torso);
    box(.44, .10, .27, matWeb, 0, .02, 0, torso);
    box(.34, .38, .18, matWeb, 0, .30, -.25, torso);
    box(.24, .10, .10, matSuit, 0, .50, .10, torso);            // 领口/肩带
    const lamp = box(.05, .04, .05, matLamp, .205, .49, .05, torso);
    lamp.castShadow = false;

    // ---- 头:颈 + 头盔壳 + 面罩 + 呼吸器 + 目镜(弱点,爆头加成) ----
    const head = new THREE.Group(); head.position.y = 1.50;
    box(.13, .07, .13, matSuit, 0, .02, 0, head);
    const helm = new THREE.Mesh(new THREE.SphereGeometry(.135, 12, 10), matHelm);
    helm.scale.set(1, 1.08, 1.12); helm.position.y = .155; helm.castShadow = true;
    helm.userData = { enemy: this, part: 'head' };
    head.add(helm);
    box(.10, .10, .06, matHelm, 0, .145, .115, head);          // 面罩框
    const visor = box(.075, .038, .015, matGlass, 0, .148, .143, head);
    visor.userData = { enemy: this, part: 'head' };
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x120c08, emissive: 0xff7a30, emissiveIntensity: 1.9, roughness: .35 });
    this.eyeMat = eyeMat;
    const eye = box(.058, .016, .008, eyeMat, 0, .152, .152, head);
    eye.castShadow = false;
    box(.055, .05, .05, matWeb, 0, .095, .125, head);          // 呼吸器
    box(.02, .09, .02, matHelm, .12, .16, .02, head);          // 侧轨天线座
    const ant = new THREE.Mesh(new THREE.CylinderGeometry(.006, .006, .18, 5), matHelm);
    ant.position.set(.12, .27, .02); head.add(ant);

    // ---- 腿:髋 → 大腿 → 膝 → 小腿 → 靴(分段,膝盖可折) ----
    this.legL = new THREE.Group(); this.legL.position.set(-.115, .96, 0);
    this.legR = new THREE.Group(); this.legR.position.set(.115, .96, 0);
    this.knees = [];
    [this.legL, this.legR].forEach(lg => {
      const thigh = box(.155, .44, .18, matSuit, 0, -.22, 0, lg);
      thigh.userData = { enemy: this, part: 'body' };
      box(.16, .16, .19, matPlate, 0, -.30, .02, lg);          // 大腿护板
      const knee = new THREE.Group(); knee.position.y = -.44; lg.add(knee);
      this.knees.push(knee);
      box(.13, .07, .14, matWeb, 0, -.01, .02, knee);          // 护膝
      box(.125, .36, .145, matSuit, 0, -.20, 0, knee);         // 小腿
      box(.135, .12, .27, matBoot, 0, -.40, .055, knee);       // 靴
    });

    // ---- 臂:肩 → 上臂 → 肘 → 前臂 → 手套(右臂持枪、左臂托护木) ----
    const armL = new THREE.Group(); armL.position.set(-.255, 1.42, 0);
    const armR = new THREE.Group(); armR.position.set(.255, 1.42, 0);
    const buildArm = (root, side) => {
      box(.115, .30, .13, matSuit, 0, -.15, 0, root);
      box(.13, .13, .14, matPlate, 0, -.06, 0, root);          // 护肩
      const elbow = new THREE.Group(); elbow.position.y = -.30; root.add(elbow);
      box(.10, .28, .11, matSuit, 0, -.14, 0, elbow);
      box(.10, .12, .10, matBoot, 0, -.32, .01, elbow);        // 手套
      return elbow;
    };
    const elbowL = buildArm(armL, -1), elbowR = buildArm(armR, 1);
    armR.rotation.set(-1.18, 0, -.16); elbowR.rotation.x = -.62;
    armL.rotation.set(-1.05, 0, .30); elbowL.rotation.set(-.85, .30, 0);

    // ---- 步枪:机匣 + 护木 + 弹匣 + 枪托 + 枪口(端在胸前) ----
    const gun = new THREE.Group();
    box(.062, .095, .40, matGun, 0, 0, 0, gun);
    box(.05, .055, .26, matGun, 0, .005, .30, gun);            // 护木
    const mag = box(.05, .17, .09, matGun, 0, -.11, -.03, gun);
    mag.rotation.x = .18;
    box(.05, .075, .15, matGun, 0, -.01, -.26, gun);           // 枪托
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(.014, .014, .26, 8), matGun);
    barrel.rotation.x = Math.PI / 2; barrel.position.set(0, .005, .48); gun.add(barrel);
    box(.03, .04, .10, matGun, 0, .07, .02, gun);              // 顶部导轨
    const sight = box(.035, .045, .05, matGun, 0, .10, .02, gun);
    sight.castShadow = false;
    this.gunTip = new THREE.Object3D(); this.gunTip.position.set(0, .005, .60); gun.add(this.gunTip);
    this.flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTex, color: 0xffc070, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    this.flash.scale.set(.42, .42, 1); this.flash.visible = false;
    this.gunTip.add(this.flash);
    gun.scale.setScalar(1.15);
    gun.position.set(.135, 1.22, .34);
    gun.rotation.y = -.10;

    const mark = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff7040, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    mark.scale.set(.55, .55, 1); mark.position.y = 2.05; mark.visible = false;
    mark.raycast = () => {};
    this.mark = mark;
    // 头顶血条
    this.hpCv = document.createElement('canvas');
    this.hpCv.width = 96; this.hpCv.height = 12;
    this.hpTex = new THREE.CanvasTexture(this.hpCv);
    this.hpTex.colorSpace = THREE.SRGBColorSpace;
    this.hpBar = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.hpTex, transparent: true, depthWrite: false, fog: false }));
    this.hpBar.scale.set(.8, .1, 1);
    this.hpBar.position.y = 1.92;
    this.hpBar.visible = false;
    this.hpBar.raycast = () => {};
    this.hpBarT = 0;
    g.add(this.hpBar);
    /* 命中盒:不可见(visible=false 不渲染,但仍参与射线),把模型件之间的缝隙填上,
       避免"瞄准躯干边缘打空";头部单独一个盒,用于爆头判定 */
    const hbMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });   // 双面:贴身时射线从盒内出发也能命中
    const hb = (w, h, d, y, part) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), hbMat);
      m.position.y = y; m.visible = false; m.castShadow = false;
      m.userData = { enemy: this, part: part };
      g.add(m);
    };
    hb(.54, 1.12, .40, 1.06, 'body');   // 躯干 + 手臂
    hb(.38, .98, .34, .49, 'body');     // 双腿
    hb(.26, .30, .28, 1.66, 'head');    // 头部
    g.add(torso, head, this.legL, this.legR, armL, armR, gun, mark);
    g.traverse(o => {
      if (o.isMesh && !o.userData.enemy) o.userData = { enemy: this, part: 'body' };
    });
    g.position.copy(this.pos);
    this.group = g;
    enemyRoot.add(g);
  }
  reset() {
    this.pos.set(this.spawn.x, 0, this.spawn.z);
    this.group.position.copy(this.pos);
    this.group.rotation.set(0, 0, 0);
    this.group.visible = true;
    this.hp = 100; this.dead = false; this.deadT = 0;
    this.state = 'patrol'; this.alerted = false; this.canSee = false;
    this.wpIdx = 0; this.fireT = rand(.5, 1.4);
    this.flashT = 0; this.flash.visible = false;
    this.mark.visible = false;
    this.hpBarT = 0; this.hpBar.visible = false;
    this.drawHpBar();
    this.matBody.emissive.setHex(0x000000);
  }
  eyePos(v) { return v.set(this.pos.x, 1.45, this.pos.z); }
  losToPlayer(dist) {
    this.eyePos(_v1);
    _v2.set(player.pos.x, player.pos.y + player.eyeH * .9, player.pos.z);
    const dir = _v3.subVectors(_v2, _v1);
    const d = dir.length();
    if (d > dist) return false;
    dir.normalize();
    losRay.set(_v1, dir);
    losRay.far = d - .4;
    const hits = losRay.intersectObjects(occluders, false);
    return hits.length === 0;
  }
  hearNoise(pos) {
    if (this.dead) return;
    if (!game.firstContact) {
      game.firstContact = true;
      say('锈锚佣兵', '「发现几猫!全体压上去,别放跑了那只猫!」', 3);
    }
    this.alerted = true;
    this.lastSeen.copy(pos);
    if (this.state === 'patrol') this.state = 'hunt';
  }
  damage(amount, part, point) {
    if (this.dead) return;
    this.hp -= part === 'head' ? 100 : amount;
    this.flashT = .16;
    this.matBody.emissive.setHex(0x881414);
    this.hearNoise(player.pos);
    spawnSparks(point, 4, 0xc03040);
    this.hpBarT = 4;
    this.hpBar.visible = this.hp > 0;
    this.drawHpBar();
    if (this.hp <= 0) this.die();
    return this.dead;
  }
  drawHpBar() {
    const g2 = this.hpCv.getContext('2d');
    const f = Math.max(0, this.hp) / 100;
    g2.clearRect(0, 0, 96, 12);
    g2.fillStyle = 'rgba(5,8,12,.82)';
    g2.beginPath(); g2.roundRect ? g2.roundRect(0, 0, 96, 12, 5) : g2.rect(0, 0, 96, 12); g2.fill();
    const w = Math.max(0, 92 * f);
    if (w > 2) {
      g2.fillStyle = f > .6 ? '#52e09a' : f > .3 ? '#ffb54d' : '#ff5a52';
      g2.beginPath(); g2.roundRect ? g2.roundRect(2, 2, w, 8, 3.5) : g2.rect(2, 2, w, 8); g2.fill();
    }
    this.hpTex.needsUpdate = true;
  }
  die() {
    this.dead = true; this.deadT = 0;
    this.mark.visible = false;
    this.hpBar.visible = false;
    game.kills++;
    AudioFX.tick(true);
    showHitmark(true);
  }
  fire() {
    const d = this.pos.distanceTo(player.pos);
    AudioFX.enemyShot(d);
    this.flash.visible = true; this.flashT = .06;
    const hitChance = clamp(.4 - d * .009 - (player.moveFactor > .2 ? .1 : 0) - (player.crouch ? .07 : 0), .06, .4);
    const hit = Math.random() < hitChance;
    _v2.set(player.pos.x, player.pos.y + player.eyeH * .82, player.pos.z);
    if (!hit) { _v2.x += rand(-1.7, 1.7); _v2.y += rand(-.5, 1.1); _v2.z += rand(-1.7, 1.7); }
    this.gunTip.getWorldPosition(_v1);
    spawnTracer(_v1, _v2, 0xffa060);
    if (hit) playerDamage(rand(7, 13) * diff.dmg, this.pos);
  }
  update(dt) {
    if (this.dead) {
      this.deadT += dt;
      const t = Math.min(1, this.deadT / .45);
      this.group.rotation.z = (this.idx % 2 ? 1 : -1) * 1.5 * t;
      this.group.position.y = -.12 * t;
      if (this.flashT > 0) { this.flashT -= dt; if (this.flashT <= 0) this.matBody.emissive.setHex(0x000000); }
      return;
    }
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0) { this.flash.visible = false; this.matBody.emissive.setHex(0x000000); }
    }
    // 血条淡出:受击后 4s 开始隐去,最后 1.2s 渐隐
    if (this.hpBarT > 0) {
      this.hpBarT -= dt;
      if (this.hpBarT <= 0 || this.hp >= 100) { this.hpBar.visible = false; this.hpBarT = 0; }
      else { this.hpBar.visible = true; this.hpBar.material.opacity = Math.min(1, this.hpBarT / 1.2); }
    }
    // 感知(错峰)
    this.perceiveT -= dt;
    if (this.perceiveT <= 0) {
      this.perceiveT = .2 + this.idx * .015;
      const d = this.pos.distanceTo(player.pos);
      const detect = (this.alerted ? 46 : (player.crouch ? 14 : 26)) * diff.vision;
      if (d < detect && !player.dead) {
        // 视角夹角
        _v1.subVectors(player.pos, this.pos).normalize();
        const facing = _v2.set(Math.sin(this.group.rotation.y), 0, Math.cos(this.group.rotation.y));
        const dot = _v1.dot(facing);
        const inFov = this.alerted ? true : dot > 0.34;
        this.canSee = inFov && this.losToPlayer(detect);
        if (this.canSee) {
          this.lastSeen.copy(player.pos);
          if (!this.alerted) { this.alerted = true; AudioFX.warn(); }
          this.state = 'combat'; this.lostT = 0;
        }
      } else this.canSee = false;
      if (this.state === 'combat' && !this.canSee) {
        this.lostT += .22;
        if (this.lostT > 3.2) { this.state = 'hunt'; }
      }
    }
    // 行为
    let mvx = 0, mvz = 0, speed = 0;
    if (this.state === 'patrol') {
      const t = this.wp[this.wpIdx];
      const dx = t[0] - this.pos.x, dz = t[1] - this.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < .6) this.wpIdx = (this.wpIdx + 1) % this.wp.length;
      else { mvx = dx / d; mvz = dz / d; speed = 1.5; }
    } else if (this.state === 'hunt') {
      const dx = this.lastSeen.x - this.pos.x, dz = this.lastSeen.z - this.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < 1.2) { this.searchT += dt; if (this.searchT > 3) { this.searchT = 0; this.state = 'patrol'; this.alerted = false; } }
      else { mvx = dx / d; mvz = dz / d; speed = 3; }
    } else if (this.state === 'combat') {
      const dx = player.pos.x - this.pos.x, dz = player.pos.z - this.pos.z;
      const d = Math.hypot(dx, dz);
      this.yaw = Math.atan2(dx, dz);
      if (d > 17 && this.canSee) { mvx = dx / d; mvz = dz / d; speed = 2.6; }
      else if (!this.canSee) { mvx = dx / d; mvz = dz / d; speed = 3; }
      if (this.canSee && d < 34) {
        this.fireT -= dt;
        if (this.fireT <= 0) { this.fire(); this.fireT = rand(.85, 1.5) * diff.rof; }
      }
    }
    if (speed > 0) {
      slideMove(this.pos, mvx * speed * dt, mvz * speed * dt, .35);
      this.yaw = Math.atan2(mvx, mvz);
      this.walkT += dt * speed * 2.4;
    } else this.walkT *= .9;
    this.group.position.set(this.pos.x, Math.abs(Math.sin(this.walkT)) * .04, this.pos.z);
    // 平滑转向
    let dy = this.yaw - this.group.rotation.y;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.group.rotation.y += dy * Math.min(1, dt * 8);
    const lsw = Math.sin(this.walkT) * .55 * (speed > 0 ? 1 : 0);
    this.legL.rotation.x = lsw;
    this.legR.rotation.x = -lsw;
    // 膝盖只向后折:摆动腿抬起来时小腿收起
    if (this.knees) {
      this.knees[0].rotation.x = Math.max(0, -lsw) * 1.25;
      this.knees[1].rotation.x = Math.max(0, lsw) * 1.25;
    }
    this.mark.visible = this.state === 'combat';
  }
}
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _sv1 = new THREE.Vector3(), _sv2 = new THREE.Vector3();   // 散布锥的正交基

function buildEnemies() {
  ENEMY_DEFS.forEach((d, i) => enemies.push(new Enemy(d, i)));
}

/* ============================================================
   Saltline 逆向融合 · 波次增援系统
   每切断一处中继,港区主控「绫」反手放出一波机器:锈犬巡地、夜鸥巡天。
   出生点远离玩家、错峰进场、场上总数封顶;来向以罗盘方位大字警告。
   (对照 Saltline:waves[3] / maxAlive 9 / spawnStagger .85 / spawnFar + h-warn)
   ============================================================ */
const WAVE_DEFS = [
  { dog: 1, gull: 3 },
  { dog: 2, gull: 3 },
  { dog: 3, gull: 4 },
];
const WAVE_MAX_ALIVE = 6;        // 动态增援同时在场上限(只数增援;Saltline 的 maxAlive 9 对应其小巡逻量)
const WAVE_STAGGER = .85;        // 出生间隔(秒)
const WAVE_SPAWN_MIN_DIST = 26;  // 出生点离玩家的最小距离
const WAVE_HOT_TIME = 30;        // 波次热度:冷却期内不再触发追兵
const DIR8 = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
const waveState = { queue: [], waveHot: 0, pursuitT: 0, pursuitLeft: 0 };
let waveSpawnTotal = 0;          // 本局动态增援总数(结算"击倒敌人"分母)

/* 点射令牌:同时最多 2 组 burst 在打,防止增援齐射秒人(对照 Saltline token 制) */
let burstTokens = 0;
function tryAcquireBurst() {
  if (burstTokens >= 2) return false;
  burstTokens++;
  return true;
}
function releaseBurst() { burstTokens = Math.max(0, burstTokens - 1); }

/* 出生点采样:离玩家足够远、不卡进碰撞体、不占中继/撤离点 */
function waveSpawnSpot() {
  for (let i = 0; i < 50; i++) {
    const x = rand(-73, 73), z = rand(-77, 61);
    if (Math.hypot(x - player.pos.x, z - player.pos.z) < WAVE_SPAWN_MIN_DIST) continue;
    if (Math.hypot(x - EXTRACT.x, z - EXTRACT.z) < 12) continue;
    if (relays.some(r => !r.done && Math.hypot(x - r.x, z - r.z) < 10)) continue;
    if (colliders.some(b => x > b.x0 - 1.6 && x < b.x1 + 1.6 && z > b.z0 - 1.6 && z < b.z1 + 1.6)) continue;
    return { x, z };
  }
  return { x: rand(-60, 60), z: rand(-70, 55) }; // 兜底:可能近了点,总好过卡死
}
function aliveEnemyCount() {
  let n = 0;
  for (const e of enemies) if (!e.dead && e.dynamic) n++;
  return n;
}
/* 触发一波增援:按阵容排出生队列,大字警告报来向 */
function triggerWave(idx) {
  const def = WAVE_DEFS[Math.min(idx, WAVE_DEFS.length - 1)];
  const roster = [];
  for (let i = 0; i < def.gull; i++) roster.push('gull');
  for (let i = 0; i < def.dog; i++) roster.splice(Math.min(roster.length, 1 + i * 2), 0, 'dog');
  let ax = 0, az = 0;
  roster.forEach((type, i) => {
    const p = waveSpawnSpot();
    ax += p.x; az += p.z;
    waveState.queue.push({ type, x: p.x, z: p.z, at: game.elapsed + 1.6 + i * WAVE_STAGGER, tries: 0 });
  });
  waveState.waveHot = WAVE_HOT_TIME;
  // 来向:出生点质心相对玩家的罗盘方位(Saltline "Contact — NORTH-EAST" 的几猫版)
  const deg = (Math.atan2(ax - player.pos.x, -(az - player.pos.z)) * 180 / Math.PI + 360) % 360;
  showWarn('敌影 · ' + DIR8[Math.round(deg / 45) % 8]);
  AudioFX.warn();
  say('指挥中心', WAVE_LINES[Math.min(idx, WAVE_LINES.length - 1)], 4.6);
}
/* 追兵:全部中继切断后的撤退压力(Saltline:pursuitEvery 7s × 5 次,60% 夜鸥,alive<4 才补) */
function updatePursuit(dt) {
  if (!game.extract || waveState.pursuitLeft <= 0) return;
  waveState.pursuitT -= dt;
  if (waveState.pursuitT > 0 || waveState.waveHot > 0) return;
  if (aliveEnemyCount() >= 4) return;
  waveState.pursuitT = 7;
  waveState.pursuitLeft--;
  const p = waveSpawnSpot();
  waveState.queue.push({
    type: Math.random() < .6 ? 'gull' : 'dog',
    x: p.x, z: p.z, at: game.elapsed + .9, tries: 0,
  });
  waveState.waveHot = 12;
}
/* 出生队列:到点且场上未满才放行,卡碰撞体重采样(最多重试 6 次) */
function updateWaveQueue(dt) {
  waveState.waveHot = Math.max(0, waveState.waveHot - dt);
  for (let i = waveState.queue.length - 1; i >= 0; i--) {
    const q = waveState.queue[i];
    if (game.elapsed < q.at) continue;
    if (aliveEnemyCount() >= WAVE_MAX_ALIVE) { q.at = game.elapsed + 1; continue; }
    let spot = { x: q.x, z: q.z };
    if (colliders.some(b => spot.x > b.x0 - 1 && spot.x < b.x1 + 1 && spot.z > b.z0 - 1 && spot.z < b.z1 + 1)) {
      q.tries++;
      if (q.tries < 6) { q.at = game.elapsed + 1.5; continue; }
      spot = waveSpawnSpot();
    }
    const e = q.type === 'dog' ? new DogEnemy(spot, enemies.length)
      : new GullEnemy(spot, enemies.length);
    enemies.push(e);
    waveSpawnTotal++;
    waveState.queue.splice(i, 1);
  }
}
function resetWaves() {
  waveState.queue.length = 0;
  waveState.waveHot = 0;
  waveState.pursuitT = 0;
  waveSpawnTotal = 0;
  // 动态增援不参与下一局:整只移除
  for (let i = enemies.length - 1; i >= 0; i--) {
    if (enemies[i].dynamic) {
      enemies[i].dispose();
      enemies.splice(i, 1);
    }
  }
}

/* ============================================================
   Saltline 逆向融合 · 新敌人
   锈犬(地面四足猎犬,近战冲锋) / 夜鸥(飞行侦察机,盘旋射击)
   对照 Saltline hound/gull:增援出生即搜捕(state alert),犬走地、鸥巡天。
   ============================================================ */

/* 敌人通用小件:头顶血条 canvas(与巡逻兵同款,缩小版) */
function makeMiniHpBar(y) {
  const cv = document.createElement('canvas');
  cv.width = 96; cv.height = 12;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const bar = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  bar.scale.set(.7, .09, 1);
  bar.position.y = y;
  bar.visible = false;
  bar.raycast = () => {}; // 血条不参与弹道
  return { cv, tex, bar };
}
function drawMiniHpBar(hp, cv, tex) {
  const g = cv.getContext('2d');
  const f = Math.max(0, hp) / 100;
  g.clearRect(0, 0, 96, 12);
  g.fillStyle = 'rgba(5,8,12,.82)';
  g.beginPath(); g.roundRect ? g.roundRect(0, 0, 96, 12, 5) : g.rect(0, 0, 96, 12); g.fill();
  const w = Math.max(0, 92 * f);
  if (w > 2) {
    g.fillStyle = f > .6 ? '#52e09a' : f > .3 ? '#ffb54d' : '#ff5a52';
    g.beginPath(); g.roundRect ? g.roundRect(2, 2, w, 8, 3.5) : g.rect(2, 2, w, 8); g.fill();
  }
  tex.needsUpdate = true;
}

/* ---------- 锈犬:「锈锚」的四足看门犬,便宜、快、咬人疼 ---------- */
class DogEnemy {
  constructor(spot, idx) {
    this.idx = idx;
    this.dynamic = true;
    this.spawn = { x: spot.x, z: spot.z };
    this.pos = new THREE.Vector3(spot.x, 0, spot.z);
    this.yaw = 0;
    this.hp = 120; this.dead = false; this.deadT = 0;
    this.state = 'hunt';                    // 增援出生即搜捕(Saltline: alert + target)
    this.alerted = true;
    this.lastSeen = player.pos.clone();
    this.lostT = 0; this.searchT = 0;
    this.biteT = rand(.8, 1.6);             // 咬合冷却
    this.windT = 0;                         // 咬合蓄力(Saltline lunge wind .28s)
    this.coolT = rand(1.4, 2.4);            // 点射冷却(Saltline 1.8-3)
    this.teleT = 0;                         // 开火预警(Saltline telegraph .5s)
    this.burstLeft = 0; this.burstShotT = 0; this.hasToken = false;
    this.mFlashT = 0;                       // 炮口焰余时
    this.perceiveT = Math.random() * .15;
    this.canSee = false;
    this.walkT = rand(0, 9); this.flashT = 0; this.hpBarT = 0;
    this.buildMesh();
  }
  buildMesh() {
    const g = new THREE.Group();
    /* 照着原版敌人(Spot 式四足机器兽)重建:银灰金属壳 + 黑色球关节 + 两段式反屈腿 + 顶部云台球枪 */
    const matBody = new THREE.MeshStandardMaterial({ color: 0x6f757d, roughness: .42, metalness: .62 });
    const matShell = new THREE.MeshStandardMaterial({ color: 0x5c626a, roughness: .48, metalness: .55 });
    const matJoint = new THREE.MeshStandardMaterial({ color: 0x1b1e23, roughness: .58, metalness: .5 });
    const matDark2 = new THREE.MeshStandardMaterial({ color: 0x14171c, roughness: .7, metalness: .35 });
    this.matBody = matBody;
    // 机身:宽扁八角壳(主箱 + 前后斜切面板)+ 侧装甲 + 背部散热格栅
    const torso = new THREE.Mesh(new THREE.BoxGeometry(.60, .24, .92), matBody);
    torso.position.y = .80; torso.castShadow = true;
    torso.userData = { enemy: this, part: 'body' };
    const nose = new THREE.Mesh(new THREE.BoxGeometry(.46, .17, .22), matShell);
    nose.position.set(0, .78, .54); nose.rotation.x = .32; nose.castShadow = true;
    const tail = new THREE.Mesh(new THREE.BoxGeometry(.46, .17, .22), matShell);
    tail.position.set(0, .78, -.54); tail.rotation.x = -.32; tail.castShadow = true;
    for (const sx of [-1, 1]) {
      const plate = new THREE.Mesh(new THREE.BoxGeometry(.03, .13, .62), matShell);
      plate.position.set(sx * .305, .76, 0); plate.rotation.z = sx * .06;
      g.add(plate);
    }
    for (let i = 0; i < 4; i++) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(.40, .012, .02), matJoint);
      rib.position.set(0, .925, -.24 + i * .11);
      g.add(rib);
    }
    // 头部:传感器罩 + 红色目镜条(弱点,爆头 2.4x;预警时增亮)
    const head = new THREE.Group(); head.position.set(0, .78, .62);
    const skull = new THREE.Mesh(new THREE.BoxGeometry(.30, .22, .34), matShell);
    skull.castShadow = true; skull.userData = { enemy: this, part: 'head' };
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x111418, emissive: 0xff4030, emissiveIntensity: 2.4, roughness: .4 });
    const eye = new THREE.Mesh(new THREE.BoxGeometry(.22, .045, .03), eyeMat);
    eye.position.set(0, .03, .175);
    this.eyeMat = eyeMat;
    const visor = new THREE.Mesh(new THREE.BoxGeometry(.26, .07, .22), matJoint);
    visor.position.set(0, .08, .06);
    head.add(skull, eye, visor);
    // 背部云台:转台 + 球体 + 短枪管(原版是 gimbal/ball/gun 三件)
    const turret = new THREE.Group(); turret.position.set(0, .94, -.06);
    const tBase = new THREE.Mesh(new THREE.CylinderGeometry(.10, .12, .09, 10), matJoint);
    tBase.castShadow = true; tBase.userData = { enemy: this, part: 'body' };
    const ball = new THREE.Mesh(new THREE.SphereGeometry(.105, 12, 10), matShell);
    ball.position.y = .10;
    const barrel = new THREE.Mesh(new THREE.BoxGeometry(.045, .045, .34), matJoint);
    barrel.position.set(0, .10, .16); barrel.userData = { enemy: this, part: 'body' };
    this.gunTip = new THREE.Object3D(); this.gunTip.position.set(0, .10, .34);
    const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTex, color: 0xffc070, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    flash.scale.set(.34, .34, 1); flash.visible = false;
    this.flash = flash;
    this.gunTip.add(flash);
    turret.add(tBase, ball, barrel, this.gunTip);
    this.turret = turret;
    // 四条两段式反屈腿:髋球 → 大腿 → 膝球 → 小腿 → 足端
    this.legs = []; this.knees = [];
    [[-.30, .36], [.30, .36], [-.30, -.36], [.30, -.36]].forEach(([x, z]) => {
      const hip = new THREE.Group();
      hip.position.set(x, .74, z);
      hip.rotation.z = x > 0 ? .40 : -.40;   // 外八字撑地(绕 z 正转朝 +x),正面也能看到四条腿
      hip.add(new THREE.Mesh(new THREE.SphereGeometry(.085, 10, 8), matJoint));
      const thigh = new THREE.Mesh(new THREE.BoxGeometry(.085, .30, .085), matShell);
      thigh.position.y = -.15; thigh.castShadow = true;
      thigh.userData = { enemy: this, part: 'body' };
      hip.add(thigh);
      const knee = new THREE.Group();
      knee.position.y = -.30;
      knee.rotation.x = .55;
      knee.add(new THREE.Mesh(new THREE.SphereGeometry(.072, 10, 8), matJoint));
      const shin = new THREE.Mesh(new THREE.BoxGeometry(.066, .30, .066), matShell);
      shin.position.y = -.15; shin.castShadow = true;
      shin.userData = { enemy: this, part: 'body' };
      knee.add(shin);
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(.05, .065, .055, 8), matJoint);
      foot.position.y = -.315;
      knee.add(foot);
      this.legs.push(hip); this.knees.push(knee);
      g.add(hip);
    });
    // 头顶血条 + 交战标记
    const hp = makeMiniHpBar(1.1);
    hp.bar.position.y = .72;
    this.hpCv = hp.cv; this.hpTex = hp.tex; this.hpBar = hp.bar;
    g.add(hp.bar);
    const mark = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff7040, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    mark.scale.set(.5, .5, 1); mark.position.y = 1.3; mark.visible = false;
    this.mark = mark;
    g.add(mark);
    /* 命中盒(不可见):机身 + 腿区 + 云台球 */
    const hbMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });   // 双面:贴身时射线从盒内出发也能命中
    const hb = (w, h, d, y, part) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), hbMat);
      m.position.y = y; m.visible = false; m.castShadow = false;
      m.userData = { enemy: this, part: part };
      g.add(m);
    };
    hb(.72, .46, 1.0, .80, 'body');
    hb(.92, .62, 1.12, .34, 'body');
    hb(.30, .30, .34, 1.02, 'head');
    g.add(torso, head, turret);
    g.traverse(o => { if (o.isMesh && !o.userData.enemy) o.userData = { enemy: this, part: 'body' }; });
    g.position.copy(this.pos);
    this.group = g;
    this.head = head;
    enemyRoot.add(g);
  }
  dispose() {
    enemyRoot.remove(this.group);
    this.group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { if (m.map) m.map.dispose(); m.dispose(); });
      }
    });
  }
  eyePos(v) { return v.set(this.pos.x, .62, this.pos.z); }
  losToPlayer(dist) {
    this.eyePos(_v1);
    _v2.set(player.pos.x, player.pos.y + player.eyeH * .9, player.pos.z);
    const dir = _v3.subVectors(_v2, _v1);
    const d = dir.length();
    if (d > dist) return false;
    dir.normalize();
    losRay.set(_v1, dir);
    losRay.far = d - .4;
    return losRay.intersectObjects(occluders, false).length === 0;
  }
  hearNoise(pos) {
    if (this.dead) return;
    this.alerted = true;
    this.lastSeen.copy(pos);
    if (this.state === 'patrol') this.state = 'hunt';
  }
  damage(amount, part, point) {
    if (this.dead) return;
    this.hp -= part === 'head' ? Math.round(amount * 2.4) : amount;
    this.flashT = .16;
    this.matBody.emissive.setHex(0x881414);
    this.hearNoise(player.pos);
    spawnSparks(point, 4, 0xc03040);
    this.hpBarT = 4;
    this.hpBar.visible = this.hp > 0;
    drawMiniHpBar(this.hp, this.hpCv, this.hpTex);
    if (this.hp <= 0) this.die();
    return this.dead;
  }
  die() {
    this.dead = true; this.deadT = 0;
    this.mark.visible = false;
    this.hpBar.visible = false;
    if (this.hasToken) { releaseBurst(); this.hasToken = false; }
    this.burstLeft = 0; this.teleT = 0; this.windT = 0;
    game.kills++;
    AudioFX.tick(true);
    showHitmark(true);
  }
  /* 点射三连发:令牌 → 预警 → burst(对照 Saltline hound burst 4 @0.11s,这里 3 发) */
  updateBurst(dt) {
    if (this.burstLeft > 0) {
      this.burstShotT -= dt;
      if (this.burstShotT <= 0) {
        this.fireBolt();
        this.burstShotT = .11;
        if (--this.burstLeft <= 0) {
          if (this.hasToken) { releaseBurst(); this.hasToken = false; }
          this.coolT = rand(1.8, 3) * diff.rof;
        }
      }
      return;
    }
    if (this.teleT > 0) {
      this.teleT -= dt;
      if (this.teleT <= 0) {
        if (this.hasToken) { this.burstLeft = 3; this.burstShotT = 0; }
        else this.coolT = .5; // 没抢到令牌:稍后再试
      }
      return;
    }
    this.coolT -= dt;
    if (this.coolT <= 0) {
      if (tryAcquireBurst()) { this.hasToken = true; this.teleT = .5; AudioFX.tele(); }
      else this.coolT = .5;
    }
  }
  /* 蓄力撕咬:0.28s 蓄力(目镜增亮)后一口 9-14 */
  updateBite(dt) {
    if (this.windT > 0) {
      this.windT -= dt;
      if (this.windT <= 0) {
        AudioFX.bite();
        playerDamage(rand(9, 14) * diff.dmg, this.pos);
        this.lungeT = .22;
        this.biteT = rand(2.6, 3.5) * diff.rof;
      }
      return;
    }
    this.biteT -= dt;
    if (this.biteT <= 0 && this.burstLeft <= 0 && this.teleT <= 0) {
      this.windT = .28;
      AudioFX.tele();
    }
  }
  fireBolt() {
    const d = this.pos.distanceTo(player.pos);
    AudioFX.enemyShot(d);
    this.mFlashT = .055;
    const hitChance = clamp(.34 - d * .007, .08, .34);
    const hit = Math.random() < hitChance;
    _v2.set(player.pos.x, player.pos.y + player.eyeH * .82, player.pos.z);
    if (!hit) { _v2.x += rand(-1.7, 1.7); _v2.y += rand(-.5, 1.1); _v2.z += rand(-1.7, 1.7); }
    this.gunTip.getWorldPosition(_v1);
    spawnTracer(_v1, _v2, 0xffa060);
    if (hit) playerDamage(rand(4, 6) * diff.dmg, this.pos);
  }
  update(dt) {
    if (this.dead) {
      // 死亡:侧翻 + 沉降,然后留在原地当掩体装饰
      this.deadT += dt;
      const t = Math.min(1, this.deadT / .5);
      this.group.rotation.z = (this.idx % 2 ? 1 : -1) * 1.35 * t;
      this.group.position.y = -.16 * t;
      if (this.flashT > 0) { this.flashT -= dt; if (this.flashT <= 0) this.matBody.emissive.setHex(0x000000); }
      return;
    }
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0) this.matBody.emissive.setHex(0x000000);
    }
    if (this.mFlashT > 0) { this.mFlashT -= dt; if (this.mFlashT <= 0) this.flash.visible = false; }
    // 预警发光:目镜在 telegraph/蓄力/点射期间增亮(Saltline flare)
    const hot = this.teleT > 0 || this.windT > 0 || this.burstLeft > 0;
    this.eyeMat.emissiveIntensity = hot ? 6 : 2.4;
    if (this.hpBarT > 0) {
      this.hpBarT -= dt;
      if (this.hpBarT <= 0 || this.hp >= 100) { this.hpBar.visible = false; this.hpBarT = 0; }
      else { this.hpBar.visible = true; this.hpBar.material.opacity = Math.min(1, this.hpBarT / 1.2); }
    }
    // 感知:贴地视野窄但听觉极灵,近了闭眼也知道你在哪
    this.perceiveT -= dt;
    if (this.perceiveT <= 0) {
      this.perceiveT = .22 + (this.idx % 5) * .02;
      const d = this.pos.distanceTo(player.pos);
      const detect = (this.alerted ? 40 : 22) * diff.vision;
      if (d < detect && !player.dead) {
        _v1.subVectors(player.pos, this.pos).normalize();
        const facing = _v2.set(Math.sin(this.group.rotation.y), 0, Math.cos(this.group.rotation.y));
        const inFov = this.alerted ? true : _v1.dot(facing) > .1;
        this.canSee = inFov && this.losToPlayer(detect);
        if (this.canSee) {
          this.lastSeen.copy(player.pos);
          if (this.state === 'hunt' && d < 14) AudioFX.dog(); // 近距离嗅到猎物:吠叫
          this.state = 'combat'; this.lostT = 0;
        }
      } else this.canSee = false;
      if (this.state === 'combat' && !this.canSee) {
        this.lostT += .22;
        if (this.lostT > 2.6) this.state = 'hunt';
      }
    }
    // 行为:战斗态直线冲锋,贴近撕咬
    let mvx = 0, mvz = 0, speed = 0;
    if (this.state === 'hunt') {
      const dx = this.lastSeen.x - this.pos.x, dz = this.lastSeen.z - this.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < 1.2) { this.searchT += dt; if (this.searchT > 2.4) { this.searchT = 0; this.state = 'patrol'; this.alerted = false; } }
      else { mvx = dx / d; mvz = dz / d; speed = 3.4; }
    } else if (this.state === 'combat') {
      const dx = player.pos.x - this.pos.x, dz = player.pos.z - this.pos.z;
      const d = Math.hypot(dx, dz);
      this.yaw = Math.atan2(dx, dz);
      if (d > 1.55) { mvx = dx / d; mvz = dz / d; speed = 5.1; }  // 冲锋:全游戏最快
      // 点射:冷却 → 预警(目镜增亮 + 提示音) → 三连发(令牌制防齐射)
      if (this.canSee && d < 30 && d > 2.2) this.updateBurst(dt);
      // 撕咬:近身蓄力 0.28s(目镜增亮),然后咬
      if (d < 1.55) this.updateBite(dt);
    }
    if (speed > 0) {
      slideMove(this.pos, mvx * speed * dt, mvz * speed * dt, .32);
      this.yaw = Math.atan2(mvx, mvz);
      this.walkT += dt * speed * 3.2;
    } else this.walkT *= .9;
    this.group.position.set(this.pos.x, Math.abs(Math.sin(this.walkT)) * .03, this.pos.z);
    let dy = this.yaw - this.group.rotation.y;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.group.rotation.y += dy * Math.min(1, dt * 10);
    // 四腿小跑:对角同步
    const sw = Math.sin(this.walkT) * .5 * (speed > 0 ? 1 : 0);
    this.legs[0].rotation.x = sw; this.legs[3].rotation.x = sw;
    this.legs[1].rotation.x = -sw; this.legs[2].rotation.x = -sw;
    // 膝部与髋反相折叠:抬腿时收小腿,像四足兽的小跑
    if (this.knees) {
      const kn = [sw, -sw, -sw, sw];
      for (let i = 0; i < 4; i++) this.knees[i].rotation.x = .55 - kn[i] * 1.05;
    }
    // 咬合前扑:整体沿朝向点头
    if (this.lungeT > 0) {
      this.lungeT -= dt;
      this.head.position.z = .62 + Math.sin((1 - this.lungeT / .22) * Math.PI) * .18;
    } else this.head.position.z = .62;
    this.mark.visible = this.state === 'combat';
  }
}

/* ---------- 夜鸥:港区上空的侦察机,像海鸥一样盘旋,像麻雀一样烦人 ---------- */
class GullEnemy {
  constructor(spot, idx) {
    this.idx = idx;
    this.dynamic = true;
    this.spawn = { x: spot.x, z: spot.z };
    this.pos = new THREE.Vector3(spot.x, 3.1, spot.z);
    this.yaw = rand(0, 6.3);
    this.hp = 45; this.dead = false; this.deadT = 0; this.vy = 0;
    this.state = 'hunt';
    this.alerted = true;
    this.lastSeen = player.pos.clone();
    this.lostT = 0;
    this.orbitR = rand(13, 19);           // 盘旋半径
    this.orbitDir = Math.random() < .5 ? 1 : -1;
    this.orbitT = rand(3.5, 6.5);         // 换半径/换向周期
    this.coolT = rand(1.2, 2.4);          // 点射冷却(Saltline 1.9-3.3)
    this.teleT = 0;                       // 开火预警(Saltline telegraph .55s)
    this.burstLeft = 0; this.burstShotT = 0; this.hasToken = false;
    this.exploded = false;                // 坠机是否已爆炸
    this.perceiveT = Math.random() * .15;
    this.canSee = false;
    this.walkT = rand(0, 9); this.flashT = 0; this.hpBarT = 0;
    this.buildMesh();
  }
  buildMesh() {
    const g = new THREE.Group();
    /* 四旋翼武装无人机(照原版的 rotor×4 / gimbalYaw / ball / gun / strobe 结构):
       扁八边机身 + 电池仓 + 四条斜伸旋臂 + 旋翼盘 + 底部云台球枪 + 起落架 + 频闪灯 */
    const matShell = new THREE.MeshStandardMaterial({ color: 0x3b4149, roughness: .42, metalness: .55 });
    const matArm = new THREE.MeshStandardMaterial({ color: 0x22262b, roughness: .5, metalness: .5 });
    const matProp = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: .35, metalness: .3, transparent: true, opacity: .5, side: THREE.DoubleSide });
    const matGun = new THREE.MeshStandardMaterial({ color: 0x1a1e22, roughness: .45, metalness: .6 });
    this.matBody = matShell;

    // 机身:扁平八角壳 + 顶部电池仓 + 底部散热
    const hull = new THREE.Mesh(new THREE.CylinderGeometry(.30, .34, .16, 8), matShell);
    hull.castShadow = true;
    hull.userData = { enemy: this, part: 'body' };
    const top = new THREE.Mesh(new THREE.CylinderGeometry(.20, .24, .09, 8), matArm);
    top.position.y = .12;
    const belly = new THREE.Mesh(new THREE.CylinderGeometry(.18, .14, .10, 8), matArm);
    belly.position.y = -.12;

    // 四条斜伸旋臂 + 旋翼(对角两两同向,像真机那样抵消扭矩)
    this.rotors = [];
    const armLen = .46, ang = Math.PI / 4;
    for (let i = 0; i < 4; i++) {
      const a = ang + i * Math.PI / 2;
      const ax = Math.cos(a), az = Math.sin(a);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(armLen, .045, .06), matArm);
      arm.position.set(ax * armLen / 2, .02, az * armLen / 2);
      arm.rotation.y = -a;
      arm.castShadow = true;
      arm.userData = { enemy: this, part: 'body' };
      const motor = new THREE.Mesh(new THREE.CylinderGeometry(.055, .06, .08, 8), matArm);
      motor.position.set(ax * armLen, .05, az * armLen);
      const rotor = new THREE.Group();
      rotor.position.set(ax * armLen, .10, az * armLen);
      for (let k = 0; k < 2; k++) {
        const blade = new THREE.Mesh(new THREE.BoxGeometry(.56, .006, .055), matProp);
        blade.rotation.y = k * Math.PI / 2;
        rotor.add(blade);
      }
      const disc = new THREE.Mesh(new THREE.RingGeometry(.10, .28, 16), matProp);
      disc.rotation.x = -Math.PI / 2; disc.position.y = -.03;
      rotor.add(disc);
      this.rotors.push(rotor);
      g.add(arm, motor, rotor);
    }

    // 云台:Y 轴转环 + 球体 + 镜头(弱点) + 枪管
    const gimbal = new THREE.Group(); gimbal.position.y = -.14;
    const yawRing = new THREE.Mesh(new THREE.CylinderGeometry(.09, .09, .07, 8), matArm);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(.11, 12, 10), matShell);
    ball.position.y = -.07; ball.castShadow = true;
    ball.userData = { enemy: this, part: 'head' };
    const sensorMat = new THREE.MeshStandardMaterial({ color: 0x14181d, emissive: 0x59d7ff, emissiveIntensity: 2, roughness: .35 });
    this.sensorMat = sensorMat;
    const lens = new THREE.Mesh(new THREE.SphereGeometry(.055, 10, 8), sensorMat);
    lens.position.set(0, -.07, .085);
    const barrel = new THREE.Mesh(new THREE.BoxGeometry(.045, .045, .22), matGun);
    barrel.position.set(0, -.09, .18);
    this.gunTip = new THREE.Object3D(); this.gunTip.position.set(0, -.09, .30);
    this.flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTex, color: 0xffc070, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    this.flash.scale.set(.34, .34, 1); this.flash.visible = false;
    this.gunTip.add(this.flash);
    gimbal.add(yawRing, ball, lens, barrel, this.gunTip);
    this.gimbal = gimbal;

    // 起落架
    for (const sx of [-1, 1]) {
      const skid = new THREE.Mesh(new THREE.BoxGeometry(.03, .03, .34), matArm);
      skid.position.set(sx * .17, -.30, 0);
      const legF = new THREE.Mesh(new THREE.BoxGeometry(.025, .18, .025), matArm);
      legF.position.set(sx * .17, -.21, .12);
      const legB = legF.clone(); legB.position.z = -.12;
      g.add(skid, legF, legB);
    }

    // 频闪灯
    const nav = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff4030, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    nav.scale.set(.28, .28, 1); nav.position.set(0, .17, -.14);
    this.nav = nav;
    // 头顶血条(空中也要能读)
    const hp = makeMiniHpBar(.5);
    this.hpCv = hp.cv; this.hpTex = hp.tex; this.hpBar = hp.bar;
    g.add(this.hpBar);
    const mark = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff7040, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    mark.scale.set(.5, .5, 1); mark.position.y = .75; mark.visible = false;
    mark.raycast = () => {};
    this.mark = mark;
    g.add(this.mark);
    /* 命中盒(不可见):旋翼盘 + 云台球(弱点) */
    const hbMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });   // 双面:贴身时射线从盒内出发也能命中
    const hb = (w, h, d, y, part) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), hbMat);
      m.position.y = y; m.visible = false; m.castShadow = false;
      m.userData = { enemy: this, part: part };
      g.add(m);
    };
    hb(1.12, .24, 1.12, .02, 'body');
    hb(.30, .30, .30, -.07, 'head');
    g.add(hull, top, belly, gimbal, nav);
    g.traverse(o => { if (o.isMesh && !o.userData.enemy) o.userData = { enemy: this, part: 'body' }; });
    g.position.copy(this.pos);
    this.group = g;
    enemyRoot.add(g);
  }
  dispose() {
    enemyRoot.remove(this.group);
    this.group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { if (m.map) m.map.dispose(); m.dispose(); });
      }
    });
  }
  eyePos(v) { return v.set(this.pos.x, this.pos.y, this.pos.z); }
  losToPlayer(dist) {
    this.eyePos(_v1);
    _v2.set(player.pos.x, player.pos.y + player.eyeH * .9, player.pos.z);
    const dir = _v3.subVectors(_v2, _v1);
    const d = dir.length();
    if (d > dist) return false;
    dir.normalize();
    losRay.set(_v1, dir);
    losRay.far = d - .3;
    return losRay.intersectObjects(occluders, false).length === 0;
  }
  hearNoise(pos) {
    if (this.dead) return;
    this.alerted = true;
    this.lastSeen.copy(pos);
    if (this.state === 'patrol') { this.state = 'hunt'; AudioFX.gull(); }
  }
  damage(amount, part, point) {
    if (this.dead) return;
    this.hp -= part === 'head' ? Math.round(amount * 2.4) : amount;
    this.flashT = .14;
    this.matBody.emissive.setHex(0x881414);
    this.hearNoise(player.pos);
    spawnSparks(point, 5, 0x40b0d0);
    this.hpBarT = 4;
    this.hpBar.visible = this.hp > 0;
    drawMiniHpBar(this.hp, this.hpCv, this.hpTex);
    if (this.hp <= 0) this.die();
    return this.dead;
  }
  die() {
    this.dead = true; this.deadT = 0; this.vy = 0;
    this.mark.visible = false;
    this.hpBar.visible = false;
    if (this.hasToken) { releaseBurst(); this.hasToken = false; }
    this.burstLeft = 0; this.teleT = 0;
    game.kills++;
    AudioFX.tick(true);
    showHitmark(true);
  }
  /* 单发俯射(三连发由 updateBurst 驱动) */
  fireBolt() {
    const d = this.pos.distanceTo(player.pos);
    AudioFX.enemyShot(d);
    const hitChance = clamp(.26 - d * .004 - (player.moveFactor > .2 ? .08 : 0) - (player.crouch ? .05 : 0), .05, .26);
    const hit = Math.random() < hitChance;
    _v2.set(player.pos.x, player.pos.y + player.eyeH * .82, player.pos.z);
    if (!hit) { _v2.x += rand(-1.9, 1.9); _v2.y += rand(-.6, 1.3); _v2.z += rand(-1.9, 1.9); }
    spawnTracer(this.pos, _v2, 0x7fdcff);
    if (hit) playerDamage(rand(5, 7) * diff.dmg, this.pos);
  }
  /* 点射控制:令牌 → 预警(传感头增亮) → 三连发 @0.12s(对照 Saltline gull burst 3 @0.12s) */
  updateBurst(dt) {
    if (this.burstLeft > 0) {
      this.burstShotT -= dt;
      if (this.burstShotT <= 0) {
        this.fireBolt();
        this.burstShotT = .12;
        if (--this.burstLeft <= 0) {
          if (this.hasToken) { releaseBurst(); this.hasToken = false; }
          this.coolT = rand(1.9, 3.3) * diff.rof;
        }
      }
      return;
    }
    if (this.teleT > 0) {
      this.teleT -= dt;
      if (this.teleT <= 0) {
        if (this.hasToken) { this.burstLeft = 3; this.burstShotT = 0; }
        else this.coolT = .6;
      }
      return;
    }
    this.coolT -= dt;
    if (this.coolT <= 0) {
      if (tryAcquireBurst()) { this.hasToken = true; this.teleT = .55; AudioFX.tele(); }
      else this.coolT = .6;
    }
  }
  update(dt) {
    if (this.dead) {
      // 坠落:螺旋下降,落地即爆(Saltline:坠机爆炸,近距离受伤)
      this.deadT += dt;
      if (!this.exploded) {
        this.vy += 9.8 * dt;
        this.pos.y = Math.max(.14, this.pos.y - this.vy * dt);
        this.group.rotation.z += dt * 7;
        this.group.rotation.x += dt * 2.2;
        this.group.position.set(this.pos.x, this.pos.y, this.pos.z);
        if (this.pos.y <= .15) {
          this.exploded = true;
          AudioFX.boom();
          spawnSparks(this.pos, 14, 0xffa050);
          if (d2(player.pos, this.pos) < 3.5) playerDamage(25 * diff.dmg, this.pos);
        }
      } else if (this.deadT > 5) this.group.visible = false;
      if (this.flashT > 0) { this.flashT -= dt; if (this.flashT <= 0) this.matBody.emissive.setHex(0x000000); }
      return;
    }
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0) this.matBody.emissive.setHex(0x000000);
    }
    if (this.hpBarT > 0) {
      this.hpBarT -= dt;
      if (this.hpBarT <= 0 || this.hp >= 100) { this.hpBar.visible = false; this.hpBarT = 0; }
      else { this.hpBar.visible = true; this.hpBar.material.opacity = Math.min(1, this.hpBarT / 1.2); }
    }
    // 感知:居高临下,视野最远
    this.perceiveT -= dt;
    if (this.perceiveT <= 0) {
      this.perceiveT = .25 + (this.idx % 4) * .02;
      const d = this.pos.distanceTo(player.pos);
      const detect = (this.alerted ? 52 : 30) * diff.vision;
      if (d < detect && !player.dead) {
        this.canSee = this.losToPlayer(detect); // 空中无视线锥,全向感知
        if (this.canSee) {
          this.lastSeen.copy(player.pos);
          if (this.state === 'hunt') { this.state = 'combat'; AudioFX.gull(); }
          this.lostT = 0;
        }
      } else this.canSee = false;
      if (this.state === 'combat' && !this.canSee) {
        this.lostT += .25;
        if (this.lostT > 4) this.state = 'hunt';
      }
    }
    // 行为:绕玩家盘旋,交战时收半径俯射
    this.orbitT -= dt;
    if (this.orbitT <= 0) {
      this.orbitT = rand(3.5, 6.5);
      this.orbitDir = Math.random() < .35 ? -this.orbitDir : this.orbitDir;
      this.orbitR = clamp(this.orbitR + rand(-4, 4), this.state === 'combat' ? 9 : 13, this.state === 'combat' ? 16 : 20);
    }
    const px = player.pos.x, pz = player.pos.z;
    const dx = this.pos.x - px, dz = this.pos.z - pz;
    const cur = Math.max(.1, Math.hypot(dx, dz));
    const ang = Math.atan2(dx, dz) + this.orbitDir * .55 * dt * (this.state === 'combat' ? 1.15 : .8);
    const wantR = cur + (this.orbitR - cur) * Math.min(1, dt * .8);
    const nx = px + Math.sin(ang) * wantR, nz = pz + Math.cos(ang) * wantR;
    const mvx = nx - this.pos.x, mvz = nz - this.pos.z;
    slideMove(this.pos, mvx, mvz, .3);
    const hoverY = this.state === 'combat' ? 2.7 : 3.2;
    this.pos.y = lerp(this.pos.y, hoverY + Math.sin(this.walkT * 1.4) * .3, Math.min(1, dt * 2));
    this.walkT += dt * 3;
    // 朝向:面向玩家,机身侧倾随盘旋方向
    const tdx = px - this.pos.x, tdz = pz - this.pos.z;
    const ty = Math.atan2(tdx, tdz);
    let dyy = ty - this.group.rotation.y;
    dyy = Math.atan2(Math.sin(dyy), Math.cos(dyy));
    this.group.rotation.y += dyy * Math.min(1, dt * 6);
    this.group.rotation.z = lerp(this.group.rotation.z, -this.orbitDir * .3, Math.min(1, dt * 3));
    // 旋翼:对角两两反向,高速旋转
    if (this.rotors) {
      for (let i = 0; i < this.rotors.length; i++) this.rotors[i].rotation.y += dt * (i % 2 ? -46 : 46);
    }
    // 云台球随注视方向微转
    if (this.gimbal) this.gimbal.rotation.y = lerp(this.gimbal.rotation.y, -this.group.rotation.z * .6, Math.min(1, dt * 4));
    // 攻击:预警 → 三连发俯射(令牌制防齐射)
    if (this.canSee && this.state === 'combat' && d2(player.pos, this.pos) < 34) this.updateBurst(dt);
    // 预警发光:传感头在 telegraph/点射期间增亮(Saltline flare ×3.5)
    const hot = this.teleT > 0 || this.burstLeft > 0;
    this.sensorMat.emissiveIntensity = hot ? 5.5 : 2;
    this.mark.visible = this.state === 'combat';
    this.group.position.set(this.pos.x, this.pos.y, this.pos.z);
  }
}
function d2(a, b) { return Math.hypot(a.x - b.x, a.z - b.z); }

/* 增援来袭时的无线电(几猫化,对照 Saltline _l.cut/all) */
const WAVE_LINES = [
  '「中继瘫痪!「绫」察觉到了——增援正在赶来:锈犬巡地,夜鸥巡天。头顶上的先打掉!」',
  '「第二波,数量翻倍。夜鸥在高处标你的位置,锈犬会直冲脸——背靠钢箱打!」',
  '「最后一波,顶住!船已经靠泊,切断声呐里全是金属翅膀——撑住!」',
];

/* ============================================================
   特效池:火花 / 弹壳 / 曳光 / 枪口焰
   ============================================================ */
const starTex = texStar();
const sparks = [];
function buildEffects() {
  for (let i = 0; i < 26; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffa050, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    s.visible = false; scene.add(s);
    sparks.push({ s, vel: new THREE.Vector3(), life: 0 });
  }
  /* 曳光弹:照原版 fx.tracer 的做法——一段有宽度(width .035)、以 speed 260 m/s 沿弹道飞行的光段,
     而不是瞬间铺满全程的 1px 细线 */
  const tGeo = new THREE.BoxGeometry(1, 1, 1);
  for (let i = 0; i < 14; i++) {
    const mesh = new THREE.Mesh(tGeo, new THREE.MeshBasicMaterial({ color: 0xffd2a8, transparent: true, opacity: .8, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    mesh.visible = false; mesh.frustumCulled = false; scene.add(mesh);
    tracers.push({ mesh, a: new THREE.Vector3(), b: new THREE.Vector3(), dir: new THREE.Vector3(), total: 0, t: 0, speed: 0, width: .035, life: 0 });
  }
  const cGeo = new THREE.BoxGeometry(.015, .015, .04);
  const cMat = new THREE.MeshStandardMaterial({ color: 0xc9a86a, roughness: .4, metalness: .7 });
  for (let i = 0; i < 14; i++) {
    const m = new THREE.Mesh(cGeo, cMat);
    m.visible = false; scene.add(m);
    casings.push({ m, vel: new THREE.Vector3(), life: 0, rs: rand(6, 14) });
  }
}
const tracers = [], casings = [];
function spawnSparks(point, n, color) {
  let c = 0;
  for (const sp of sparks) {
    if (sp.life > 0) continue;
    sp.life = rand(.14, .26);
    sp.s.visible = true;
    sp.s.position.copy(point);
    sp.s.material.color.setHex(color || 0xffa050);
    sp.s.scale.setScalar(rand(.1, .22));
    sp.vel.set(rand(-2.2, 2.2), rand(1.4, 3.6), rand(-2.2, 2.2));
    if (++c >= n) break;
  }
}
const _tv = new THREE.Vector3();
function spawnTracer(a, b, color) {
  for (const t of tracers) {
    if (t.life > 0) continue;
    t.a.copy(a); t.b.copy(b);
    t.dir.subVectors(b, a);
    t.total = t.dir.length();
    if (t.total < .08) return;
    t.dir.divideScalar(t.total);
    t.speed = 260;                       // 原版 fx.tracer 的 speed
    t.width = .035;                      // 原版 fx.tracer 的 width
    t.t = 0;
    t.life = t.total / t.speed + .10;    // 飞到命中点后再留一点余辉
    t.mesh.material.color.setHex(color);
    t.mesh.material.opacity = .85;
    t.mesh.visible = true;
    return;
  }
}
function spawnCasing() {
  for (const c of casings) {
    if (c.life > 0) continue;
    c.life = 1;
    muzzle.getWorldPosition(c.m.position);
    camera.getWorldDirection(_v1);
    _v2.crossVectors(_v1, camera.up).normalize();
    c.m.position.addScaledVector(_v2, .12).addScaledVector(_v1, -.3);
    c.vel.copy(_v2).multiplyScalar(rand(1, 1.8)); c.vel.y = rand(1.5, 2.6);
    c.m.visible = true;
    return;
  }
}
/* 弹孔 decal 池 */
const decals = [];
let decalIdx = 0;
const _m4tmp = new THREE.Matrix4(), _nm3 = new THREE.Matrix3();
function texHole() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  gr.addColorStop(0, 'rgba(8,8,10,.95)');
  gr.addColorStop(.45, 'rgba(20,18,16,.72)');
  gr.addColorStop(.75, 'rgba(30,28,26,.26)');
  gr.addColorStop(1, 'rgba(30,28,26,0)');
  g.fillStyle = gr; g.beginPath(); g.arc(32, 32, 30, 0, 7); g.fill();
  g.strokeStyle = 'rgba(10,10,12,.55)';
  for (let i = 0; i < 7; i++) {
    const a = rand(0, 6.3), r1 = rand(8, 16), r2 = rand(18, 27);
    g.beginPath(); g.moveTo(32 + Math.cos(a) * r1, 32 + Math.sin(a) * r1);
    g.lineTo(32 + Math.cos(a) * r2, 32 + Math.sin(a) * r2); g.stroke();
  }
  return new THREE.CanvasTexture(c);
}
function buildDecals() {
  const holeTex = texHole();
  const g = new THREE.PlaneGeometry(1, 1);
  for (let i = 0; i < 40; i++) {
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      map: holeTex, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, opacity: 0,
    }));
    m.visible = false; m.renderOrder = 2;
    scene.add(m);
    decals.push({ m, life: 0 });
  }
}
function spawnDecal(hit) {
  if (!hit.face || !hit.object) return;
  const o = hit.object;
  const n = hit.face.normal.clone();
  if (o.isInstancedMesh && hit.instanceId !== undefined) {
    o.getMatrixAt(hit.instanceId, _m4tmp);
    n.transformDirection(_m4tmp);
  } else {
    _nm3.getNormalMatrix(o.matrixWorld);
    n.applyMatrix3(_nm3);
  }
  n.normalize();
  const d = decals[decalIdx++ % decals.length];
  d.life = 20;
  d.m.visible = true;
  d.m.material.opacity = .9;
  d.m.position.copy(hit.point).addScaledVector(n, .028);
  const s = rand(.16, .3);
  d.m.scale.set(s, s, 1);
  if (Math.abs(n.y) > .9) d.m.rotation.set(n.y > 0 ? -Math.PI / 2 : Math.PI / 2, 0, rand(0, 6.3));
  else { d.m.lookAt(hit.point.x + n.x, hit.point.y + n.y, hit.point.z + n.z); d.m.rotateZ(rand(0, 6.3)); }
}
function updateDecals(dt) {
  for (const d of decals) {
    if (d.life <= 0) continue;
    d.life -= dt;
    if (d.life < 3) d.m.material.opacity = Math.max(0, d.life / 3 * .9);
    if (d.life <= 0) d.m.visible = false;
  }
}

function updateEffects(dt) {
  for (const sp of sparks) {
    if (sp.life <= 0) continue;
    sp.life -= dt;
    sp.vel.y -= 7 * dt;
    sp.s.position.addScaledVector(sp.vel, dt);
    sp.s.material.opacity = clamp(sp.life / .2, 0, 1);
    if (sp.life <= 0) sp.s.visible = false;
  }
  for (const t of tracers) {
    if (t.life <= 0) continue;
    t.life -= dt;
    t.t += dt * t.speed;
    const head = Math.min(t.t, t.total);
    const tail = Math.max(0, t.t - 16);          // 约 16m 长的光段
    const segLen = Math.max(.001, head - tail);
    t.mesh.position.copy(t.a).addScaledVector(t.dir, (head + tail) * .5);
    _tv.copy(t.mesh.position).add(t.dir);
    t.mesh.lookAt(_tv);                          // 长边对准飞行方向
    t.mesh.scale.set(t.width, t.width, segLen);
    const fade = Math.min(1, t.life / .12);
    t.mesh.material.opacity = .85 * fade;
    if (t.life <= 0 || tail >= t.total) { t.mesh.visible = false; t.life = 0; }
  }
  for (const c of casings) {
    if (c.life <= 0) continue;
    c.life -= dt;
    c.vel.y -= 9 * dt;
    c.m.position.addScaledVector(c.vel, dt);
    c.m.rotation.x += c.rs * dt; c.m.rotation.z += c.rs * dt;
    if (c.m.position.y < .03) { c.m.position.y = .03; c.vel.set(0, 0, 0); }
    if (c.life <= 0) c.m.visible = false;
  }
}

/* ============================================================
   雨
   ============================================================ */
/* 雨:远近两层,近层粗快、远层细慢,拉开纵深 */
const rainLayers = [];
function makeRainLayer(N, len, speed, opacity, slant) {
  const posArr = new Float32Array(N * 6);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  const mat = new THREE.LineBasicMaterial({ color: 0x93a7bd, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  const off = [];
  for (let i = 0; i < N; i++) off.push({ x: rand(-42, 42), y: rand(0, 26), z: rand(-42, 42) });
  scene.add(lines);
  const layer = { lines, off, N, len, speed, slant, arr: posArr };
  rainLayers.push(layer);
  return layer;
}
function buildRain() {
  makeRainLayer(IS_TOUCH ? 380 : 780, .62, 28, .3, .12);
  makeRainLayer(IS_TOUCH ? 220 : 460, .36, 21, .15, .2);
}
/* 有顶区域:雨落到屋面就停(仓库屋面高 12.45),天窗带(46.5..57.5)照常落进室内 */
const ROOF = { x0: 27.7, x1: 64.6, z0: -24.6, z1: -7.4, top: 12.45, gx0: 46.5, gx1: 57.5 };
function underRoof(x, z) { return x > ROOF.x0 && x < ROOF.x1 && z > ROOF.z0 && z < ROOF.z1; }
function updateRain(dt) {
  if (!rainLayers[0] || !rainLayers[0].lines.visible) return;
  const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
  for (const L of rainLayers) {
    const arr = L.arr;
    for (let i = 0; i < L.N; i++) {
      const o = L.off[i];
      o.y -= L.speed * dt;
      if (o.y < -1) { o.y += 26; o.x = rand(-42, 42); o.z = rand(-42, 42); }
      const bx = cx + o.x, by = cy + o.y - 4, bz = cz + o.z;
      const j = i * 6;
      if (by < ROOF.top && underRoof(bx, bz) && !(bx > ROOF.gx0 && bx < ROOF.gx1)) {
        arr[j] = arr[j + 1] = arr[j + 2] = arr[j + 3] = arr[j + 4] = arr[j + 5] = -999; continue;
      }
      arr[j] = bx; arr[j + 1] = by; arr[j + 2] = bz;
      arr[j + 3] = bx + L.slant; arr[j + 4] = by - L.len; arr[j + 5] = bz;
    }
    L.lines.geometry.attributes.position.needsUpdate = true;
  }
}

/* ============================================================
   玩家 & 武器
   ============================================================ */
const player = {
  pos: new THREE.Vector3(-66, 0, 54),
  vy: 0, grounded: true,
  yaw: 0, pitch: 0,
  eyeH: 1.66, crouch: false,
  dead: false, moveFactor: 0, bobT: 0, stepAcc: 0,
};
const keys = {};
let firing = false, adsHold = false, adsT = 0, touchAds = false, touchFire = false, touchUse = false, touchCrouch = false;
let noLockMode = false; // 指针锁定不可用时(iframe/受限环境)的降级:右键拖动转视角,左键开火
let recoilPitch = 0, recoilHeat = 0, gunKick = 0, spreadVis = .012;
// 键盘视角/备用开火(鼠标输入被面板拦截时仍可完整游玩)
let kbLeft = false, kbRight = false, kbUp = false, kbDown = false;
let reloading = false, reloadT = 0;

/* ============================================================
   原版 Saltline · PAC-9 程序化枪模(移植)
   机器生成:从原版包按原始顺序抽取,内部保留压缩后的名字,勿手改。
   接口 SLGUN:{ build 枪体 7 组几何, hands 手套, markings 铭牌贴花, lens 红点镜片,
                flash 枪口焰, detail 微表面着色注入, GUN 尺寸参数, wet 雨水湿度 }
   three 别名:et BufferAttribute / He Float32BufferAttribute / nt BufferGeometry / un BoxGeometry /
   ji Shape / or Path / Ae Vector2 / rr ExtrudeGeometry / H0 ShapeGeometry / W Vector3 / Ye Matrix4 /
   In Euler / Lt Quaternion / Jr CatmullRomCurve3 / Kr TubeGeometry / Qe Mesh / Qt MeshStandardMaterial /
   Nn MeshBasicMaterial / zn ShaderMaterial / Ve Color / xs CanvasTexture
   r152 适配:镜片 / 枪口焰着色器末尾的 colorspace_fragment(r154 起的名字)换成 encodings_fragment
   ============================================================ */
const SLGUN = (() => {
  const et = THREE.BufferAttribute, He = THREE.Float32BufferAttribute, nt = THREE.BufferGeometry, un = THREE.BoxGeometry;
  const oa = new THREE.Vector3();
  const ji = THREE.Shape, or = THREE.Path, Ae = THREE.Vector2, rr = THREE.ExtrudeGeometry, H0 = THREE.ShapeGeometry;
  const W = THREE.Vector3, Ye = THREE.Matrix4, In = THREE.Euler, Lt = THREE.Quaternion;
  const Jr = THREE.CatmullRomCurve3, Kr = THREE.TubeGeometry;
  const Qe = THREE.Mesh, Qt = THREE.MeshStandardMaterial, Nn = THREE.MeshBasicMaterial, zn = THREE.ShaderMaterial;
  const Ve = THREE.Color, xs = THREE.CanvasTexture;
  const Sn = 2, hr = 2, wr = 0, Ki = 1, Vn = "srgb", Ln = 1008;
  const Mn = { dir: new W(0.916, 0.225, 0.331).normalize(), color: new Ve(1, 0.72, 0.42), intensity: 9 };
  const en = { zenith: new Ve(0.055, 0.085, 0.13), horizon: new Ve(0.95, 0.55, 0.28), horizonAway: new Ve(0.16, 0.22, 0.3), fog: new Ve(0.42, 0.47, 0.52) };
  var im = (i, e, t) => {
    let n = Math.sin(i * 12.9898 + e * 78.233 + t * 37.719) * 43758.5453;
    return n - Math.floor(n);
  };
  var cC = (i, e, t) => Math.max(Math.abs(i), Math.abs(e), Math.abs(t)) < 0.95;
  var b_ = (i, e, t) => {
    let n = Math.abs(t);
    return n > 0.15 && n < 0.95;
  };
  function sm(i, e, t = 0, n = null) {
    let s = i.attributes.position, o = i.attributes.normal, r = s.count, a = new Float32Array(r * 3);
    for (let l = 0; l < r; l++) {
      let c = s.getX(l), u = s.getY(l), h = s.getZ(l), f = 0.9 + 0.2 * im(Math.round(c * 70), Math.round(u * 70), Math.round(h * 70));
      if (t > 0 && n && n(o.getX(l), o.getY(l), o.getZ(l))) {
        let p = im(Math.round(c * 300), Math.round(u * 300), Math.round(h * 300));
        {
          let d = Math.max(0, p - 0.84) / 0.16;
          f *= 1 + t * 1.6 * d * d;
        }
      }
      a[l * 3] = e[0] * f, a[l * 3 + 1] = e[1] * f, a[l * 3 + 2] = e[2] * f;
    }
    return i.setAttribute("color", new et(a, 3)), i;
  }
  var y_ = new In();
  var uC = new Ye();
  function Rt(i, e, t, n, s, o, r, a, l = 0, c = null) {
    let u = Wi(i, e, t, n);
    return sm(u, a, l, cC), c && (y_.set(c[0], c[1], c[2]), u.applyMatrix4(uC.makeRotationFromEuler(y_))), u.translate(s, o, -r), u;
  }
  function hC(i, e) {
    let t = new ji();
    if (i.forEach((n, s) => s ? t.lineTo(n[0], n[1]) : t.moveTo(n[0], n[1])), t.closePath(), e) for (let n of e) t.holes.push(new or(n.map((s) => new Ae(s[0], s[1]))));
    return t;
  }
  function __(i, e, t, n) {
    return new rr(hC(i, n), { depth: Math.max(1e-4, e - 2 * t), bevelEnabled: t > 0, bevelThickness: t, bevelSize: t, bevelOffset: -t, bevelSegments: 1, steps: 1, curveSegments: 6 });
  }
  function M_(i) {
    i.computeBoundingBox();
    let e = i.boundingBox.min.z, t = i.boundingBox.max.z, n = i.attributes.position, s = i.attributes.normal;
    for (let o = 0; o < n.count; o++) {
      let r = s.getZ(o), a = Math.abs(r);
      if (a < 0.15 || a > 0.95) continue;
      let l = n.getZ(o);
      if (Math.abs(l - e) < 1e-6 || Math.abs(l - t) < 1e-6) s.setXYZ(o, 0, 0, Math.sign(r));
      else {
        let c = Math.hypot(s.getX(o), s.getY(o)) || 1;
        s.setXYZ(o, s.getX(o) / c, s.getY(o) / c, 0);
      }
    }
    return i;
  }
  function xr(i, e, t, n, s, o = 0, r = null) {
    let a = __(i, t - e, n, r);
    return sm(a, s, o, b_), M_(a), a.translate(0, 0, e + n), a.rotateY(Math.PI / 2), a;
  }
  function qo(i, e, t, n, s, o = 0, r = null) {
    let a = __(i, t - e, n, r);
    return sm(a, s, o, b_), M_(a), a.translate(0, 0, -t + n), a;
  }
  function Cn(i, e, t, n = 0, s = 0, o = 0, r = null) {
    let a = [], l = [], c = [], u = [], h = 0;
    for (let p = 0; p < i.length - 1; p++) {
      let [d, v] = i[p], [g, x] = i[p + 1], y = g - d, b = x - v, m = Math.hypot(y, b);
      if (m < 1e-7) continue;
      let A = b / m, _ = -y / m, M = Math.abs(A) > 0.25 && Math.abs(_) > 0.25;
      for (let E = 0; E <= e; E++) {
        let w = E / e * Math.PI * 2, S = Math.cos(w), z = Math.sin(w);
        for (let H = 0; H < 2; H++) {
          let O = H ? g : d, q = H ? x : v, U = s + O * S, T = o + O * z, D = -q;
          a.push(U, T, D), l.push(A * S, A * z, -_);
          let C = 0.9 + 0.2 * im(Math.round(q * 150), Math.round(w * 3), p);
          if (M && n > 0) {
            let j = im(E * 7.1, p * 3.3, q * 100);
            {
              let N = Math.max(0, j - 0.84) / 0.16;
              C *= 1 + n * 1.6 * N * N;
            }
          }
          let G = r ? r(O, q, t) : t;
          c.push(G[0] * C, G[1] * C, G[2] * C);
        }
      }
      for (let E = 0; E < e; E++) {
        let w = h + E * 2, S = w + 2, z = w + 1, H = w + 3;
        u.push(w, z, S, S, z, H);
      }
      h += (e + 1) * 2;
    }
    let f = new nt();
    return f.setAttribute("position", new He(a, 3)), f.setAttribute("normal", new He(l, 3)), f.setAttribute("color", new He(c, 3)), f.setAttribute("uv", new He(new Float32Array(a.length / 3 * 2), 2)), f.setIndex(u), f;
  }
  function Fi(i, e, t, n, s, o, r = 12, a = 0) {
    let l = Math.min(i * 0.25, e * 0.25), c = e / 2, u = Cn([[0, -c], [i - l, -c], [i, -c + l], [i, c - l], [i - l, c], [0, c]], r, o, a);
    return u.rotateY(Math.PI / 2), u.translate(t, n, -s), u;
  }
  function Dv(i, e, t, n, s = 4) {
    let o = [], r = n / 2, a = t / 2 - r;
    for (let l = 0; l <= s; l++) {
      let c = -Math.PI / 2 + l / s * Math.PI;
      o.push([i + a + Math.cos(c) * r, e + Math.sin(c) * r]);
    }
    for (let l = 0; l <= s; l++) {
      let c = Math.PI / 2 + l / s * Math.PI;
      o.push([i - a + Math.cos(c) * r, e + Math.sin(c) * r]);
    }
    return o;
  }
  var fC = (i, e, t, n, s) => [[i + s, e], [t - s, e], [t, e + s], [t, n - s], [t - s, n], [i + s, n], [i, n - s], [i, e + s]];
  var mi = { name: "PAC-9 Longshore", muzzle: [0, 0, -0.531], eject: [0.023, 4e-3, -0.028], sightY: 0.069, lensF: 0.0285, window: [[-0.016, 0.057], [0.016, 0.057], [0.016, 0.0772], [0.0122, 0.081], [-0.0122, 0.081], [-0.016, 0.0772]], magPos: [0, -0.02, -0.0665], boltTravel: 0.062, railTop: 0.0435, grip: [0, -0.1, 0.073], handguard: [0, 0, -0.255], handguardR: 0.021, handlePos: [-0.026, 7e-3, -0.078], squeeze: 0.86 };
  function w_() {
    let i = [1, 1, 1], e = [1, 1, 1], t = [5.5, 5.5, 5.7], n = [0.4, 0.4, 0.42], s = [1, 1, 1], o = [0.022, 0.022, 0.023], r = [], a = [], l = [], c = [], u = [], h = [], f = [], p = 9, d = 5, v = 0.6, g = [[-0.1, -0.02], [0.1, -0.02], [0.1, 0.027], [0.093, 0.034], [-0.088, 0.034], [-0.1, 0.024]];
    r.push(xr(g, 0, 0.0205, 14e-4, i, p, [fC(-0.012, -0.01, 0.06, 0.012, 3e-3)])), r.push(xr(g, -0.0205, 0, 14e-4, i, p, [Dv(0.032, 7e-3, 0.112, 75e-4, 4)])), a.push(Rt(4e-3, 0.036, 0.19, 5e-4, -0.0135, 6e-3, 0, n)), a.push(Rt(4e-3, 0.012, 0.19, 5e-4, 0.0145, 0.022, 0, n)), a.push(Rt(4e-3, 8e-3, 0.19, 5e-4, 0.0145, -0.014, 0, n)), a.push(Cn([[0, 0.058], [0.0128, 0.058], [0.0128, 0.099], [0, 0.099]], 16, [0.8, 0.8, 0.82])), r.push(Rt(9e-3, 0.02, 0.018, 3e-3, 0.0225, 4e-3, -0.026, i, p, [0, -0.35, 0])), r.push(Cn([[0, -0.086], [62e-4, -0.086], [72e-4, -0.084], [72e-4, -0.06], [45e-4, -0.057], [0, -0.057]], 12, i, p, 0.0215, 0.012)), a.push(Cn([[0, -0.094], [48e-4, -0.094], [55e-4, -0.092], [55e-4, -0.086], [0, -0.086]], 12, t, 0, 0.0215, 0.012)), r.push(Rt(4e-3, 0.012, 0.05, 15e-4, -0.0212, -6e-3, -0.055, i, p)), r.push(Rt(4e-3, 6e-3, 0.15, 15e-4, -0.0212, 0.0215, 0.012, i, p)), r.push(Rt(3e-3, 0.01, 0.03, 1e-3, 0.0212, 0.022, 0.075, i, p)), r.push(qo([[-78e-4, 0.0335], [78e-4, 0.0335], [0.0106, 0.0402], [-0.0106, 0.0402]], -0.096, 0.397, 5e-4, i, 0));
    let x = [[-0.0102, 0.0398], [0.0102, 0.0398], [0.0106, 0.0408], [84e-4, 0.0435], [-84e-4, 0.0435], [-0.0106, 0.0408]];
    for (let F = 0; F < 49; F++) {
      let X = -0.094 + F * 0.01;
      r.push(qo(x, X, X + 48e-4, 8e-4, i, p));
    }
    let y = [[-0.1, -0.021], [0.099, -0.021], [0.101, -0.03], [0.098, -0.088], [0.036, -0.082], [0.031, -0.058], [-0.03, -0.058], [-0.04, -0.066], [-0.078, -0.055], [-0.1, -0.044]];
    l.push(xr(y, -0.019, 0.019, 14e-4, s, v)), l.push(Rt(0.043, 0.01, 0.066, 2e-3, 0, -0.0835, 0.0668, s, v, [-0.095, 0, 0])), l.push(Rt(0.0405, 0.052, 5e-3, 8e-4, 0, -0.052, 0.0975, s, v)), l.push(Rt(0.0405, 0.04, 5e-3, 8e-4, 0, -0.048, 0.0345, s, v)), a.push(Fi(38e-4, 0.0396, 0, -0.031, -0.086, t, 12)), a.push(Fi(38e-4, 0.0396, 0, -0.029, 0.087, t, 12)), a.push(Fi(22e-4, 0.0392, 0, -0.04, -0.012, t, 8)), a.push(Fi(22e-4, 0.0392, 0, -0.032, -0.032, t, 8));
    for (let F of [-1, 1]) a.push(Fi(68e-4, 4e-3, F * 0.0205, -0.036, -0.048, e, 14, d)), a.push(Rt(4e-3, 6e-3, 0.024, 15e-4, F * 0.0228, -0.036, -0.036, e, d, [0.5, 0, 0]));
    a.push(Rt(45e-4, 0.024, 0.013, 15e-4, -0.0212, -0.03, 0.022, e, d));
    for (let F = 0; F < 4; F++) a.push(Rt(12e-4, 2e-3, 0.012, 5e-4, -0.0238, -0.021 - F * 45e-4, 0.022, e, d));
    a.push(Fi(58e-4, 5e-3, 0.0205, -0.042, 0.016, e, 12, d)), l.push(Rt(4e-3, 4e-3, 0.026, 8e-4, 0.0205, -0.051, 0.016, s, v)), l.push(Rt(4e-3, 0.02, 4e-3, 8e-4, 0.0205, -0.043, 0.027, s, v)), l.push(xr([[0.033, -0.056], [0.033, -0.093], [0.024, -0.1005], [-0.031, -0.1005], [-0.041, -0.09], [-0.041, -0.06]], -85e-4, 85e-4, 8e-4, s, v, [[[0.028, -0.059], [0.028, -0.091], [0.022, -0.096], [-0.029, -0.096], [-0.036, -0.088], [-0.036, -0.061]]])), a.push(xr([[-6e-3, -0.057], [4e-3, -0.057], [3e-3, -0.069], [65e-4, -0.079], [0.01, -0.086], [65e-4, -0.088], [1e-3, -0.081], [-4e-3, -0.07]], -32e-4, 32e-4, 8e-4, t, 0)), l.push(xr([[-0.038, -0.05], [-0.045, -0.074], [-0.049, -0.086], [-0.049, -0.1], [-0.054, -0.112], [-0.057, -0.13], [-0.064, -0.158], [-0.11, -0.152], [-0.102, -0.112], [-0.096, -0.082], [-0.095, -0.064], [-0.103, -0.046], [-0.08, -0.044]], -0.0165, 0.0165, 5e-3, s, v));
    for (let F = 0; F < 9; F++) {
      let X = -0.078 - F * 82e-4, ne = -0.073 + (X + 0.078) * 0.26;
      l.push(Rt(0.0345, 28e-4, 0.03, 1e-3, 0, X, ne, s, v, [-0.25, 0, 0]));
    }
    for (let F = 0; F < 7; F++) {
      let X = -0.078 - F * 0.01, ne = -0.098 + (X + 0.078) * 0.14;
      l.push(Rt(0.022, 45e-4, 6e-3, 15e-4, 0, X, ne, s, v, [-0.14, 0, 0]));
    }
    l.push(Rt(0.035, 6e-3, 0.05, 2e-3, 0, -0.157, -0.087, s, v, [0.13, 0, 0])), a.push(Fi(3e-3, 0.034, 0, -0.15, -0.085, t, 8));
    let b = mi.handguardR, m = 885e-5, A = 28e-4, _ = 0.101, M = 0.398, E = [[_, -m], [M, -m], [M, m], [_, m]];
    for (let F = 0; F < 8; F++) {
      let X = [];
      if (F === 0 || F === 4 || F === 6) for (let $ = 0; $ < 6; $++) X.push(Dv(0.13 + $ * 0.047, 0, 0.032, 7e-3, 4));
      else if (F !== 2) for (let $ = 0; $ < 10; $++) {
        let ue = 0.124 + $ * 0.027;
        F === 3 && ue > 0.3 || X.push(Dv(ue, 0, 0.013, 52e-4, 3));
      }
      let ne = xr(E, b - A, b, 9e-4, i, p, X);
      ne.rotateZ(F * Math.PI / 4), r.push(ne);
      let re = (F + 0.5) * Math.PI / 4;
      r.push(Cn([[0, _], [3e-3, _], [3e-3, M], [0, M]], 8, i, 0, Math.cos(re) * 0.0197, Math.sin(re) * 0.0197));
    }
    r.push(qo([[-88e-4, 0.02], [88e-4, 0.02], [0.0106, 0.029], [82e-4, 0.0338], [-82e-4, 0.0338], [-0.0106, 0.029]], 0.1012, 0.3978, 12e-4, i, p)), r.push(Cn([[0.016, 0.096], [0.0238, 0.096], [0.0243, 0.0966], [0.0243, 0.106], [0.0232, 0.1075], [0.016, 0.1075]], 24, i, p)), r.push(Cn([[0.018, 0.3985], [0.0224, 0.3985], [0.0224, 0.4003], [0.0218, 0.401], [0.018, 0.401], [0.018, 0.3985]], 8, i, p));
    for (let F of [-1, 1]) for (let X of [0.112, 0.126]) a.push(Fi(24e-4, 24e-4, F * 0.0212, -4e-3, X, t, 10));
    for (let F of [0.115, 0.215, 0.3, 0.385]) for (let X of [-1, 1]) a.push(Cn([[0, -8e-4], [17e-4, -8e-4], [2e-3, -4e-4], [2e-3, 6e-4], [0, 6e-4]], 8, t, 0, 0, 0).rotateX(Math.PI / 2).translate(X * 98e-4, 0.0312, -F));
    {
      let X = [qo([[-78e-4, 0.0206], [78e-4, 0.0206], [0.0106, 0.0242], [-0.0106, 0.0242]], 0.318, 0.396, 5e-4, i, 0)];
      for (let ne = 0; ne < 8; ne++) {
        let re = 0.319 + ne * 0.01;
        X.push(qo(x.map(($) => [$[0], $[1] - 0.016]), re, re + 48e-4, 5e-4, i, p));
      }
      for (let ne of X) ne.rotateZ(Math.PI / 4), r.push(ne);
    }
    {
      let F = [];
      for (let X = 0; X < 4; X++) {
        let ne = 0.352 + X * 0.01;
        F.push(qo(x.map((re) => [re[0], re[1] - 0.016]), ne, ne + 48e-4, 5e-4, i, p));
      }
      F.push(qo([[-78e-4, 0.0206], [78e-4, 0.0206], [0.0106, 0.0242], [-0.0106, 0.0242]], 0.35, 0.392, 5e-4, i, 0));
      for (let X of F) X.rotateZ(Math.PI), r.push(X);
    }
    l.push(xr([[0.35, -0.026], [0.392, -0.026], [0.388, -0.036], [0.372, -0.05], [0.362, -0.05], [0.354, -0.036]], -0.011, 0.011, 3e-3, s, v)), l.push(xr([[0.2395, -0.0215], [0.2725, -0.0215], [0.2725, -0.03], [0.27, -0.092], [0.2665, -0.0965], [0.2455, -0.0975], [0.242, -0.093], [0.2395, -0.03]], -0.014, 0.014, 45e-4, s, v));
    for (let F = 0; F < 6; F++) l.push(Rt(0.0292, 22e-4, 0.0315, 8e-4, 0, -0.04 - F * 85e-4, 0.256 - F * 3e-4, s, v));
    l.push(Rt(0.03, 5e-3, 0.04, 15e-4, 0, -0.024, 0.256, s, v)), a.push(Fi(3e-3, 0.031, 0, -0.025, 0.256, t, 10)), a.push(Cn([[0.0115, 0.095], [0.0115, 0.15], [95e-4, 0.153], [95e-4, 0.285], [9e-3, 0.288], [9e-3, 0.322], [86e-4, 0.326], [86e-4, 0.435], [92e-4, 0.437], [92e-4, 0.453], [75e-4, 0.455], [75e-4, 0.461]], 20, e, d)), a.push(Cn([[92e-4, 0.286], [0.0135, 0.286], [0.0142, 0.2875], [0.0142, 0.3165], [0.0135, 0.318], [92e-4, 0.318]], 16, e, d)), a.push(Rt(0.014, 9e-3, 0.03, 2e-3, 0, 0.0145, 0.302, e, d)), a.push(Cn([[0, 0.1], [26e-4, 0.1], [26e-4, 0.3], [0, 0.3]], 8, t, 0, 0, 0.0172)), a.push(Fi(2e-3, 0.0145, 0, 0.012, 0.308, t, 6)), a.push(Cn([[75e-4, 0.459], [0.0108, 0.459], [0.0116, 0.4605], [0.0116, 0.477], [0.011, 0.478], [52e-4, 0.478]], 20, e, d)), a.push(Cn([[52e-4, 0.477], [52e-4, 0.517]], 12, n));
    for (let F of [0.4865, 0.4965, 0.5065]) a.push(Cn([[52e-4, F - 19e-4], [0.011, F - 19e-4], [0.0116, F - 12e-4], [0.0116, F + 12e-4], [0.011, F + 19e-4], [52e-4, F + 19e-4]], 20, e, d));
    a.push(Cn([[52e-4, 0.5145], [0.011, 0.5145], [0.0116, 0.5155], [0.0116, 0.527], [0.0102, 0.5305], [48e-4, 0.5305], [36e-4, 0.526], [36e-4, 0.495]], 20, e, d, 0, 0, (F, X, ne) => F < 47e-4 ? [0.25, 0.25, 0.25] : ne));
    for (let F of [-1, 1]) a.push(Rt(0.0125, 42e-4, 0.042, 12e-4, 0, F * 96e-4, 0.496, e, d));
    for (let F = 0; F < 3; F++) a.push(Fi(16e-4, 0.0236, 0, 0, 0.4675 + F * 35e-4, n, 6));
    r.push(Cn([[0, -0.292], [0.0142, -0.292], [0.0148, -0.2905], [0.0148, -0.1]], 20, i, p)), r.push(Cn([[0.0148, -0.122], [0.0185, -0.122], [0.0195, -0.1205], [0.0195, -0.1115], [0.0185, -0.11], [0.0148, -0.11]], 12, i, p * 1.5));
    {
      let F = [[-0.019, -0.024], [0.019, -0.024], [0.021, -0.018], [0.021, 0.018], [0.016, 0.024], [-0.016, 0.024], [-0.021, 0.018], [-0.021, 6e-3], [-0.036, 4e-3], [-0.04, -2e-3], [-0.04, -0.014], [-0.034, -0.02], [-0.021, -0.02]], X = [[-0.025, -0.014], [-0.025, -2e-3], [-0.033, -5e-4], [-0.036, -4e-3], [-0.036, -0.012], [-0.032, -0.016]];
      a.push(qo(F, -0.1095, -0.1045, 8e-4, [1.6, 1.6, 1.65], d, [X]));
    }
    l.push(xr([[-0.146, 0.024], [-0.3, 0.024], [-0.331, 0.014], [-0.334, -0.086], [-0.318, -0.101], [-0.29, -0.096], [-0.232, -0.04], [-0.146, -0.024]], -0.019, 0.019, 4e-3, s, v, [[[-0.262, -0.036], [-0.306, -0.036], [-0.306, -0.074], [-0.292, -0.074]]])), l.push(Rt(0.033, 0.016, 0.118, 6e-3, 0, 0.031, -0.232, s, v));
    for (let F of [-0.196, -0.268]) a.push(Fi(32e-4, 0.035, 0, 0.03, F, t, 8));
    l.push(Rt(0.012, 0.012, 0.04, 3e-3, 0, -0.033, -0.19, s, v, [0.2, 0, 0])), f.push(Rt(0.037, 0.12, 0.011, 4e-3, 0, -0.04, -0.3395, o, 0));
    for (let F = 0; F < 9; F++) f.push(Rt(0.031, 4e-3, 3e-3, 1e-3, 0, 4e-3 - F * 0.011, -0.3455, o, 0));
    for (let F of [-1, 1]) a.push(Fi(65e-4, 3e-3, F * 0.0195, -0.06, -0.318, t, 12));
    let w = mi.sightY, S = mi.window, z = [0.012, 0.012, 0.013];
    r.push(Rt(0.03, 92e-4, 0.04, 16e-4, 0, 0.048, 0.021, i, p)), r.push(Rt(45e-4, 85e-4, 0.034, 1e-3, -0.0162, 0.0452, 0.021, i, p));
    for (let F of [9e-3, 0.033]) a.push(Fi(4e-3, 42e-4, -0.02, 0.0452, F, t, 6)), a.push(Fi(3e-3, 22e-4, 0.016, 0.0452, F, t, 10));
    let H = [[-0.0192, 0.0525], [0.0192, 0.0525], [0.0192, 0.0788], [0.0138, 0.0842], [-0.0138, 0.0842], [-0.0192, 0.0788]];
    r.push(qo(H, 8e-3, 0.034, 1e-3, i, p, [S])), f.push(qo(S.map((F) => [F[0] * 1.004, (F[1] - w) * 1.004 + w]), 78e-4, 0.0342, 0, z, 0, [S.map((F) => [F[0] * 0.982, (F[1] - w) * 0.982 + w])]));
    let O = [[-0.0204, 0.06], [-0.0204, 0.0792], [-0.0143, 0.0854], [0.0143, 0.0854], [0.0204, 0.0792], [0.0204, 0.06], [0.0193, 0.06], [0.0193, 0.0788], [0.0138, 0.0843], [-0.0138, 0.0843], [-0.0193, 0.0788], [-0.0193, 0.06]];
    r.push(qo(O, 0.029, 0.038, 3e-4, i, p)), a.push(Cn([[0, -6e-3], [52e-4, -6e-3], [58e-4, -54e-4], [58e-4, 36e-4], [52e-4, 42e-4], [0, 42e-4]], 14, e, d, 0, 0).rotateY(Math.PI / 2).translate(0.0222, 0.0625, -0.021));
    for (let F of [0.0165, 0.0245]) f.push(Rt(22e-4, 55e-4, 55e-4, 9e-4, -0.0196, 0.064, F, o, 0));
    for (let F of [0.012, 0.03]) for (let X of [-1, 1]) a.push(Fi(16e-4, 12e-4, X * 0.0195, 0.0555, F, t, 8));
    f.push(Rt(9e-3, 26e-4, 6e-3, 6e-4, 0, 0.058, 0.0115, z));
    for (let [F, X] of [[0.0128, 0.0548], [-0.0128, 0.0548]]) a.push(Cn([[0, -6e-4], [19e-4, -6e-4], [22e-4, -2e-4], [22e-4, 7e-4], [0, 7e-4]], 10, t, 0, F, X).translate(0, 0, -8e-3 + 1e-4).rotateY(0));
    a.push(Cn([[0, -1e-3], [26e-4, -1e-3], [3e-3, -5e-4], [3e-3, 12e-4], [0, 12e-4]], 12, t, 0, 0, 0).rotateX(Math.PI / 2).translate(9e-3, 0.0842, -0.014)), f.push(Rt(12e-4, 2e-4, 44e-4, 5e-5, 9e-3, 0.0855, 0.014, z)), f.push(qo(S, 0.0304, 0.0318, 0, z, 0, [S.map((F) => [F[0] * 0.955, (F[1] - w) * 0.955 + w])]));
    for (let [F, X] of [[-0.03, 1], [0.372, -1]]) a.push(Rt(0.021, 75e-4, 0.03, 15e-4, 0, 0.0472, F, e, d)), a.push(Rt(0.0125, 4e-3, 0.036, 1e-3, 0, 0.0527, F + X * 4e-3, e, d)), a.push(Fi(28e-4, 0.024, 0, 0.0505, F - X * 0.013, e, 8)), a.push(Rt(4e-3, 6e-3, 6e-3, 1e-3, X * 0.0125, 0.0475, F, e, d)), a.push(Fi(42e-4, 45e-4, -0.0125, 0.0475, F + 6e-3, t, 8));
    a.push(Cn([[16e-4, -12e-4], [34e-4, -12e-4], [38e-4, -8e-4], [38e-4, 8e-4], [34e-4, 12e-4], [16e-4, 12e-4], [16e-4, -12e-4]], 12, e, d, 0, 0).rotateX(Math.PI / 2).translate(0, 0.0553, 0.016)), a.push(Fi(48e-4, 5e-3, 0.015, 0.049, -0.036, e, 12, d));
    for (let F = 0; F < 6; F++) a.push(Rt(44e-4, 1e-3, 1e-3, 3e-4, 0.015, 0.049 + Math.sin(F * 1.047) * 46e-4, -0.036 + Math.cos(F * 1.047) * 46e-4, e, d));
    r.push(Rt(0.016, 5e-3, 0.02, 12e-4, 0, 0.0355, -0.098, i, p)), a.push(Rt(0.01, 3e-3, 8e-3, 8e-4, 0, 0.0392, -0.0985, e, d));
    for (let F = 0; F < 4; F++) a.push(Rt(92e-4, 8e-4, 1e-3, 3e-4, 0, 0.0409, -0.0958 - F * 18e-4, e, d));
    let q = -0.0267, U = 0.0267;
    a.push(Cn([[0, 0.308], [95e-4, 0.308], [0.0108, 0.3095], [0.0108, 0.322], [0.0118, 0.323], [0.0118, 0.378], [0.0128, 0.38], [0.0142, 0.382], [0.0142, 0.404], [0.0136, 0.406], [0.0142, 0.408], [0.0142, 0.412], [0.0128, 0.4135], [0.0118, 0.4135], [0.0112, 0.409]], 18, e, d, q, U)), a.push(Cn([[0.0112, 0.409], [0, 0.409]], 18, [0.35, 0.4, 0.45], 0, q, U));
    for (let F = 0; F < 5; F++) a.push(Cn([[0.0118, 0.33 + F * 8e-3], [0.0124, 0.3305 + F * 8e-3], [0.0124, 0.3335 + F * 8e-3], [0.0118, 0.334 + F * 8e-3]], 18, e, d, q, U));
    {
      let F = Rt(0.02, 8e-3, 0.04, 12e-4, 0, 0.028, 0.352, e, d);
      F.rotateZ(Math.PI / 4), a.push(F);
    }
    {
      let F = Fi(4e-3, 6e-3, 0.0135, 0.028, 0.352, t, 8);
      F.rotateZ(Math.PI / 4), a.push(F);
    }
    f.push(Rt(0.0185, 65e-4, 0.07, 25e-4, 0, 0.0468, 0.214, o, 0));
    for (let F = 0; F < 6; F++) f.push(Rt(0.014, 12e-4, 4e-3, 5e-4, 0, 0.0503, 0.192 + F * 9e-3, o, 0));
    let T = Fn([[q, U, -0.308], [q - 1e-3, U + 2e-3, -0.296], [-0.0265, 0.0235, -0.284], [-0.0255, 0.0215, -0.272], [-0.0235, 0.027, -0.262], [-0.016, 0.04, -0.256], [-7e-3, 0.0465, -0.252], [-2e-3, 0.047, -0.247]], 18e-4, 6);
    sm(T, o, 0), f.push(T);
    for (let F of [[-0.0262, 0.0228, 0.28], [-0.0242, 0.0255, 0.265]]) {
      let X = Rt(65e-4, 26e-4, 35e-4, 8e-4, 0, 0, 0, [0.03, 0.03, 0.03], 0);
      X.rotateZ(Math.PI / 4), X.translate(F[0], F[1], -F[2]), f.push(X);
    }
    c.push(Cn([[0, -0.058], [0.0118, -0.058], [0.0124, -0.057], [0.0124, -0.01], [0.0116, -8e-3], [0.0116, -2e-3], [0.0124, 0], [0.0124, 0.046], [0.0105, 0.048], [0.0105, 0.056], [62e-4, 0.056], [62e-4, 0.06], [0, 0.06]], 16, [7, 7, 7.2], 0, 0, 1e-3));
    for (let F = 0; F < 5; F++) c.push(Rt(15e-4, 8e-3, 3e-3, 5e-4, 0.0122, 1e-3, 0.01 + F * 7e-3, [1.2, 1.2, 1.2], 0));
    c.push(Rt(0.012, 55e-4, 0.014, 15e-4, -0.0165, 7e-3, 0.078, e, d));
    {
      let F = Cn([[0, -9e-3], [45e-4, -9e-3], [56e-4, -78e-4], [56e-4, -3e-3], [48e-4, -2e-3], [48e-4, 2e-3], [56e-4, 3e-3], [56e-4, 78e-4], [45e-4, 9e-3], [0, 9e-3]], 12, e, d);
      F.rotateY(Math.PI / 2), F.translate(-0.031, 7e-3, -0.078), c.push(F);
    }
    let D = (F) => 1.5 * Math.pow(Math.max(0, F - 0.07), 2), C = (F) => 3 * Math.max(0, F - 0.07), G = [1, 1, 1], j = [], N = 0.212, Q = 12;
    for (let F = 0; F <= Q; F++) {
      let X = -4e-3 + (N + 4e-3) * F / Q;
      j.push([D(X) + 0.0298, -X]);
    }
    for (let F = Q; F >= 0; F--) {
      let X = -4e-3 + (N + 4e-3) * F / Q;
      j.push([D(X) - 0.0298, -X]);
    }
    u.push(xr(j, -0.0113, 0.0113, 2e-3, G, 0.25));
    for (let F = 0; F < 8; F++) {
      let X = 0.082 + F * 0.0155;
      u.push(Rt(0.0246, 58e-4, 0.05, 16e-4, 0, -X, D(X), G, 0.3, [Math.atan(C(X)), 0, 0]));
    }
    for (let F = 0; F < 10; F++) {
      let X = 0.078 + F * 0.013;
      u.push(Rt(0.012, 0.011, 4e-3, 1e-3, 0, -X, D(X) + 0.0302, G, 0.3, [Math.atan(C(X)), 0, 0]));
    }
    u.push(Rt(0.027, 9e-3, 0.068, 3e-3, 0, -N - 3e-3, D(N) + 1e-3, G, 0.3, [Math.atan(C(N)), 0, 0])), u.push(Rt(0.01, 4e-3, 0.012, 1e-3, 0, -N - 8e-3, D(N) - 0.01, [0.6, 0.6, 0.6], 0, [Math.atan(C(N)), 0, 0])), u.push(Rt(3e-3, 6e-3, 0.04, 1e-3, -85e-4, 45e-4, 4e-3, G, 0.3)), u.push(Rt(3e-3, 6e-3, 0.04, 1e-3, 85e-4, 45e-4, 4e-3, G, 0.3));
    let K = [1.25, 0.72, 0.5];
    h.push(Cn([[0, -0.02], [4e-3, -0.02], [47e-4, -0.019], [47e-4, 0.01], [34e-4, 0.014], [34e-4, 0.018]], 12, [1, 1, 1], 0, 2e-3, 62e-4)), h.push(Cn([[3e-3, 0.018], [29e-4, 0.024], [22e-4, 0.03], [1e-3, 0.0345], [0, 0.0352]], 12, K, 0, 2e-3, 62e-4)), h.push(Cn([[0, -0.02], [4e-3, -0.02], [47e-4, -0.019], [47e-4, 0.01]], 10, [0.8, 0.8, 0.8], 0, -3e-3, 5e-4));
    let ie = { ano: Ii(r), gun: Ii(a), poly: Ii(l), plain: Ii(f), bolt: Ii(c), mag: Ii(u), round: Ii(h) };
    for (let F of ["ano", "gun", "poly", "plain", "bolt"]) {
      let X = ie[F].attributes.position;
      for (let ne = 0; ne < X.count; ne++) X.getZ(ne) > -0.1002 && X.getY(ne) < 0.0341 && X.setX(ne, X.getX(ne) * mi.squeeze);
    }
    for (let F in ie) ie[F].computeBoundingSphere();
    return ie;
  }
  var Kc = (i) => (i.index ? i.index.count : i.attributes.position.count) / 3;
  var ti = W;
  var vl = Lt;
  var rm = Ye;
  var Bv = [31, 21.5, 12.5];
  var Fv = [5.6, 5.3, 5];
  var Lv = [3.2, 3.1, 3];
  var am = [12.5, 10, 7.6];
  var lm = [16, 11, 6.6];
  var dC = [3, 2.6, 2.2];
  var kf = [36, 27, 16];
  var gl = [20, 14, 8.4];
  var Df = [4.8, 4.5, 4.2];
  var pC = [30, 9.5, 2.2];
  var E_ = [5, 6.9, 9];
  var mC = [30, 9.5, 2.2];
  var gC = [26, 26, 25];
  var um = (i) => i < 0 ? 0 : i > 1 ? 1 : i;
  var xl = (i, e, t) => (t = um((t - i) / (e - i)), t * t * (3 - 2 * t));
  var Ff = (i, e) => Math.sign(i) * Math.pow(Math.abs(i), e);
  var vC = (i) => {
    let e = Math.sin(i * 127.1 + 311.7) * 43758.5453;
    return e - Math.floor(e);
  };
  var Xo = new ti();
  var S_ = new ti(0, 0, -1);
  var yl = class {
    constructor(e) {
      this.N = e, this.P = [], this.C = [], this.weld = [];
    }
    v(e, t, n = 1) {
      this.P.push(e.x, e.y, e.z), this.C.push(t[0] * n, t[1] * n, t[2] * n);
    }
    rings() {
      return this.P.length / 3 / this.N;
    }
    collapse() {
      this.weld.push(this.rings() - 1);
    }
    geo(e = false) {
      let t = this.N, n = this.rings(), s = [];
      for (let a = 0; a < n - 1; a++) for (let l = 0; l < t; l++) {
        let c = a * t + l, u = a * t + (l + 1) % t, h = c + t, f = u + t;
        e ? s.push(c, u, h, u, f, h) : s.push(c, h, u, u, h, f);
      }
      let o = new nt();
      o.setAttribute("position", new He(this.P, 3)), o.setAttribute("color", new He(this.C, 3)), o.setAttribute("uv", new He(new Float32Array(this.P.length / 3 * 2), 2)), o.setIndex(s), o.computeVertexNormals();
      let r = o.attributes.normal;
      for (let a of this.weld) {
        let l = 0, c = 0, u = 0;
        for (let f = 0; f < t; f++) l += r.getX(a * t + f), c += r.getY(a * t + f), u += r.getZ(a * t + f);
        let h = Math.hypot(l, c, u) || 1;
        for (let f = 0; f < t; f++) r.setXYZ(a * t + f, l / h, c / h, u / h);
      }
      return o;
    }
  };
  function I_(i, e, t) {
    let n = [], s = [], o = [], r = i.length, a = e.length;
    for (let c = 0; c < a; c++) for (let u = 0; u < r; u++) {
      let h = t(i[u], e[c], Xo);
      n.push(Xo.x, Xo.y, Xo.z), s.push(h[0], h[1], h[2]);
    }
    for (let c = 0; c < a - 1; c++) for (let u = 0; u < r - 1; u++) {
      let h = c * r + u, f = h + 1, p = h + r, d = p + 1;
      o.push(h, f, p, f, d, p);
    }
    let l = new nt();
    return l.setAttribute("position", new He(n, 3)), l.setAttribute("color", new He(s, 3)), l.setAttribute("uv", new He(new Float32Array(n.length / 3 * 2), 2)), l.setIndex(o), l.computeVertexNormals(), l;
  }
  var Uv = [-1, -0.9, -0.5, 0, 0.5, 0.9, 1];
  var cm = (i) => Math.abs(i) > 0.95 ? -1 : Math.abs(i) > 0.8 ? 0.82 : 1;
  function Lf(i, e, t, n, s, o, r, a = null, l = false, c = Uv, u = Uv) {
    return I_(c, u, (h, f, p) => {
      let d = i + h * t, v = e + (l ? f : -f) * n, g = Math.min(cm(h), cm(f)), x = r(d, v) + (g < 0 ? -22e-4 : s * g);
      p.set(d, l ? -x : x, v), a && a(p);
      let y = typeof o == "function" ? o(h, f) : o, b = g < 0 ? 0.5 : g < 1 ? 0.8 : 1;
      return [y[0] * b, y[1] * b, y[2] * b];
    });
  }
  var om = [{ base: [-0.031, 0, -0.094], len: [0.044, 0.026, 0.022], rad: [96e-4, 9e-3, 83e-4, 76e-4] }, { base: [-0.0105, 1e-3, -0.099], len: [0.049, 0.03, 0.023], rad: [97e-4, 91e-4, 84e-4, 77e-4] }, { base: [0.0105, 0, -0.095], len: [0.045, 0.028, 0.022], rad: [94e-4, 88e-4, 81e-4, 74e-4] }, { base: [0.03, -2e-3, -0.086], len: [0.035, 0.021, 0.02], rad: [84e-4, 78e-4, 72e-4, 66e-4] }];
  var Nv = [12, 34, 44, 68, 90, 112, 136, 146, 168, 192, 220, 245, 270, 295, 320, 348].map((i) => i * Math.PI / 180);
  var T_ = Nv.length;
  var A_ = 12e-4;
  var R_ = [0.14, 0.22, 0.27, 0.73, 0.78, 0.88];
  var xC = [0.1, 0.17, 0.1];
  function z_(i) {
    let e = new yl(T_), { base: t, qs: n, len: s, rad: o } = i, r = i.pads || [1, 1, 0], a = i.patchJ ?? 1, l = i.bump || xC, c = i.tipW || 1, u = i.tipH || 1, h = [], f = [], p = t.clone();
    for (let M = 0; M < 3; M++) h.push(p.clone()), f.push(S_.clone().applyQuaternion(n[M + 1])), p.addScaledVector(f[M], s[M]);
    let d = S_.clone().applyQuaternion(n[0]), v = (M) => M ? f[M - 1] : d, g = [0, 1, 2].map((M) => new ti().addVectors(v(M), f[M]).normalize()), x = (M, E) => (M.x - h[E].x) * g[E].x + (M.y - h[E].y) * g[E].y + (M.z - h[E].z) * g[E].z, y = (M, E) => {
      let w = x(M, E);
      w > 0 && M.addScaledVector(v(E), -w / v(E).dot(g[E]));
    }, b = (M, E) => {
      let w = x(M, E);
      w < 0 && M.addScaledVector(f[E], -w / f[E].dot(g[E]));
    }, m = new ti(), A = new vl(), _ = (M, E, w, S) => {
      let z = S.kD || 1, H = S.kP || 1, O = S.ao || 1;
      for (let q = 0; q < T_; q++) {
        let U = Math.cos(Nv[q]), T = Math.sin(Nv[q]), D = q >= 1 && q <= 7, C = q >= 2 && q <= 6, G = w * U, j = T > 0 ? w * 0.96 * T * (C ? z : 1 + (z - 1) * 0.4) : w * 0.98 * T * H;
        S.pad && C && (G += U * A_, j += T * A_), G *= S.wx || 1, j *= S.wy || 1, m.set(G, j, 0).applyQuaternion(M).add(E), S.a >= 0 && y(m, S.a), S.b >= 0 && b(m, S.b);
        let N = D ? Bv : q >= 10 && q <= 14 ? am : lm, Q = O;
        S.pad && C ? N = Fv : S.patch && C && (N = lm, Q *= 0.9), (S.pad && D && !C || S.edge && D) && (N = dC), S.saddle && q >= 8 && (N = am, Q *= 0.9), S.stitch && D && (N = kf, Q *= 0.8), (q === 0 || q === 8 || q === 9 || q === 15) && (Q *= 0.72), q >= 9 && (Q *= S.aoP || 1), e.v(m, N, Q);
      }
    };
    _(n[0], Xo.copy(h[0]).addScaledVector(d, -(i.rootBack || 0.012) - 2e-3), 1e-5, { a: 0, b: -1, ao: i.rootAo || 0.5 }), e.collapse(), _(n[0], Xo.copy(h[0]).addScaledVector(d, -(i.rootBack || 0.012)), o[0] * (i.rootK || 1), { a: 0, b: -1, ao: i.rootAo || 0.5, saddle: i.saddle });
    for (let M = 0; M < 3; M++) {
      for (let E = 0; E < 4; E++) {
        let w = E / 3;
        A.slerpQuaternions(n[M], n[M + 1], w), _(A, Xo.copy(h[M]).addScaledVector(E < 2 ? v(M) : f[M], (E - 1.5) * 4e-4), o[M], { a: w < 0.5 ? M : -1, b: w < 0.5 ? -1 : M, kD: 1 + l[M] * (E === 0 || E === 3 ? 0.55 : 1), patch: M === a, saddle: i.saddle && M < 2, wx: M === 2 ? 1 + (c - 1) * 0.5 : 1, wy: M === 2 ? 1 + (u - 1) * 0.5 : 1, ao: M === 0 && !i.rootAo ? 0.62 + 0.1 * E : 1, aoP: E === 1 || E === 2 ? 0.55 : 0.8 });
      }
      if (M < 2) for (let E = 0; E < R_.length; E++) {
        let w = R_[E], S = (o[M] + (o[M + 1] - o[M]) * w) * (1 - 0.06 * Math.sin(Math.PI * w));
        _(n[M + 1], Xo.copy(h[M]).addScaledVector(f[M], s[M] * w), S, { a: M + 1, b: M, pad: r[M] && (E === 2 || E === 3), edge: r[M] && (E === 1 || E === 4), saddle: i.saddle && M === 0, ao: M === 0 && !i.rootAo ? 0.86 + 0.14 * xl(0, 0.5, w) : 1 });
      }
      else {
        let E = o[3], w = s[2] - E;
        _(n[3], Xo.copy(h[2]).addScaledVector(f[2], s[2] * 0.2), o[2] * 0.97, { a: -1, b: 2, stitch: 1, wx: c, wy: u }), _(n[3], Xo.copy(h[2]).addScaledVector(f[2], s[2] * 0.42), (o[2] + E) * 0.5, { a: -1, b: 2, kP: 1.08, wx: c, wy: u });
        for (let S of [0, 0.6, 1.05, 1.36]) _(n[3], Xo.copy(h[2]).addScaledVector(f[2], w + E * 1.08 * Math.sin(S)), E * Math.cos(S), { a: -1, b: -1, kP: 1.06, wx: c, wy: u });
        _(n[3], Xo.copy(h[2]).addScaledVector(f[2], w + E * 1.08), 1e-5, { a: -1, b: -1 }), e.collapse();
      }
    }
    return e.geo();
  }
  var yC = (i) => new vl().setFromAxisAngle(new ti(0, 1, 0), i);
  var bC = (i) => new vl().setFromAxisAngle(new ti(1, 0, 0), i);
  function C_(i, e) {
    let t = [yC(e[3] || 0)];
    for (let n = 0; n < 3; n++) t.push(t[n].clone().multiply(bC(-e[n])));
    return z_({ base: new ti(i.base[0], i.base[1], i.base[2]), qs: t, len: i.len, rad: i.rad });
  }
  function _C(i, e) {
    let t = i.clone().negate(), n = new ti().crossVectors(e, t);
    n.lengthSq() < 1e-6 && n.set(1, 0, 0), n.normalize();
    let s = new ti().crossVectors(t, n);
    return new vl().setFromRotationMatrix(new rm().makeBasis(n, s, t));
  }
  function MC(i) {
    let e = i.map((o) => new ti(o[0], o[1], o[2]).normalize()), t = new ti(-0.72, 0.69, 0), n = [], s = e[2].clone().sub(e[0]);
    s.length() > 0.12 && t.multiplyScalar(0.25).addScaledVector(s.normalize(), -1);
    for (let o = 0; o < 3; o++) n.push(_C(e[o], t));
    return n.unshift(n[0].clone()), z_({ base: new ti(-0.028, -7e-3, -0.014), qs: n, len: [0.044, 0.031, 0.026], rad: [0.0165, 0.0118, 0.011, 0.01], pads: [0, 1, 0], patchJ: 2, bump: [0, 0.2, 0.2], tipW: 1.12, tipH: 0.86, saddle: 1, rootBack: 0.01, rootK: 0.72, rootAo: 0.9 });
  }
  var Qc = 6e-3;
  var D_ = (i) => -0.0975 + 0.0125 * Math.pow((i + 8e-3) / 0.04, 2);
  var Ov = (i) => D_(i) + 6e-3;
  var Hv = (i) => 0.029 + 0.014 * xl(0.05, 0.85, i);
  var L_ = (i) => 0.0185 - 65e-4 * xl(0.1, 1, i);
  var k_ = (i) => 0.0185 + 3e-3 * Math.sin(Math.PI * um(i * 1.6)) - 55e-4 * xl(0.3, 1, i);
  function kv(i, e) {
    let t = um((Qc - e) / (Qc - Ov(i))), n = Math.min(0.999, Math.abs(i / Hv(t)));
    return L_(t) * Math.pow(1 - Math.pow(n, 2.5), 0.4);
  }
  function wC(i, e) {
    let t = um((Qc - e) / (Qc - Ov(i))), n = Hv(t), s = Math.min(0.999, Math.abs(i / n));
    return k_(t) * Math.pow(1 - Math.pow(s, 2.5), 0.4) * (1 + 0.14 * Math.max(0, i / n) * Math.sin(Math.PI * t));
  }
  function EC() {
    let e = new yl(24), t = new ti(), n = [[0, 0, 1, 1], [0.1, 0, 1, 1], [0.22, 0, 1, 1], [0.36, 0, 1, 1], [0.5, 0, 1, 1], [0.64, 0, 1, 1], [0.77, 0, 1, 1], [0.89, 0, 1, 1], [1, 0, 1, 1], [1, -5e-3, 0.8, 1], [1, -9e-3, 0.45, 0.985], [1, -0.0105, 0.04, 0.97]];
    for (let [s, o, r, a] of n) {
      let l = Hv(s) * a, c = L_(s) * r, u = k_(s) * r;
      for (let h = 0; h < 24; h++) {
        let f = (h + 0.5) / 24 * Math.PI * 2, p = Math.cos(f), d = Math.sin(f), v = l * Ff(p, 0.8), g = d >= 0 ? c * Ff(d, 0.8) : u * Ff(d, 0.8) * (1 + 0.14 * Math.max(0, v / l) * Math.sin(Math.PI * s));
        t.set(v, g, Qc + (Ov(v) - Qc) * s + o);
        let x = d > 0.3 ? Bv : d < -0.3 ? am : lm, y = 1;
        s === 0.1 && d > 0.3 && (x = kf, y = 0.75), o < 0 && (x = lm, y = 0.7 + o * 30), d < -0.3 && (y *= 0.82 + 0.18 * Math.abs(p)), e.v(t, x, y);
      }
    }
    return e.geo();
  }
  function SC(i) {
    let t = new yl(12), n = new ti(), s = new ti(), o = new ti(), r = new ti(), a = new ti(), l = new ti(i.x, i.y, i.z - 1).normalize(), c = [-0.12, 0, 0.2, 0.4, 0.6, 0.78, 0.9];
    for (let d = 0; d < c.length; d++) {
      let v = c[d], g = d === 0 || d === c.length - 1;
      s.set(-0.028, -7e-3, -0.014).addScaledVector(i, 0.044 * v), o.set(-0.03, -3e-3, -0.022 - 0.06 * v), r.subVectors(s, o);
      let x = r.length() * 0.5 + 5e-3;
      r.normalize(), a.crossVectors(r, l).normalize();
      let y = g ? 1e-5 : 85e-4 * (1 - 0.55 * v), b = g ? 1e-5 : x * (1 - 0.3 * v * v);
      for (let m = 0; m < 12; m++) {
        let A = (m + 0.5) / 12 * Math.PI * 2, _ = Math.cos(A), M = Math.sin(A);
        n.copy(s).add(o).multiplyScalar(0.5).addScaledVector(r, _ * b).addScaledVector(a, M * y);
        let E = a.y * M < 0;
        t.v(n, E ? am : Bv, E ? 0.85 : 0.92);
      }
      g && t.collapse();
    }
    let u = t.geo(), h = u.attributes.position, f = u.index.array, p = 0;
    for (let d = 0; d < f.length; d += 3) s.fromBufferAttribute(h, f[d]), o.fromBufferAttribute(h, f[d + 1]), n.fromBufferAttribute(h, f[d + 2]), p += s.dot(o.cross(n));
    if (p < 0) {
      for (let d = 0; d < f.length; d += 3) {
        let v = f[d + 1];
        f[d + 1] = f[d + 2], f[d + 2] = v;
      }
      u.computeVertexNormals();
    }
    return u;
  }
  function P_(i) {
    if (i.scale(-1, 1, 1), !i.index) {
      let t = i.attributes.position.count, n = new Uint32Array(t);
      for (let s = 0; s < t; s++) n[s] = s;
      i.setIndex(new et(n, 1));
    }
    let e = i.index.array;
    for (let t = 0; t < e.length; t += 3) {
      let n = e[t + 1];
      e[t + 1] = e[t + 2], e[t + 2] = n;
    }
    return i;
  }
  function Vv(i) {
    let e = [], t = i.debugParts || null, n = (d, v) => (e.push(v), t && t.push([d, v]), v);
    n("palm", EC());
    {
      let d = [];
      for (let v = 0; v <= 30; v++) d.push(-1 + v / 15);
      n("guard", I_(d, [-1, -0.9, -0.5, 0, 0.5, 0.9, 1], (v, g, x) => {
        let y = -5e-4 + v * 0.0405, b = D_(y) + 45e-4 - g * 0.011, m = Math.min(cm(v), cm(g)), A = 0;
        for (let M = 0; M < 4; M++) {
          let E = (y - om[M].base[0]) / 58e-4;
          A += (M === 3 ? 0.8 : 1) * Math.exp(-E * E);
        }
        A = Math.min(1, A) * (1 - 0.55 * g * g), x.set(y, kv(y, b) + (m < 0 ? g > 0.95 ? -8e-3 : -3e-3 : (16e-4 + 6e-3 * A) * m), b);
        let _ = m < 0 ? 0.6 : 0.85 + 1.3 * A;
        return [Lv[0] * _, Lv[1] * _, Lv[2] * _];
      }));
    }
    for (let d = 0; d < 3; d++) n("bar", Lf(1e-3, -0.034 - d * 0.015, 0.023 + d * 25e-4, 52e-4, 19e-4, Fv, kv));
    n("seam", Lf(0, -0.0225, 0.027, 13e-4, 9e-4, kf.map((d) => d * 0.8), kv, null, false, Uv, [-1, 0, 1].map((d) => d * 0.9))), n("heelPad", Lf(0.013, -0.03, 0.0135, 0.017, 17e-4, Fv, wC, null, true));
    let s = [];
    for (let d = 0; d < 4; d++) {
      if (d === 0 && i.indexPoses) {
        for (let v of i.indexPoses) s.push(C_(om[0], v));
        continue;
      }
      n("finger" + d, C_(om[d], i.fingers[d]));
    }
    n("thumb", MC(i.thumb)), n("web", SC(new ti(i.thumb[0][0], i.thumb[0][1], i.thumb[0][2]).normalize()));
    let o = new ti(i.forearm[0], i.forearm[1], i.forearm[2]).normalize(), r = i.sleeve || 0.36, a = 0.022, l = new vl().setFromUnitVectors(new ti(0, 0, 1), o), c = new vl(), u = new vl(), h = (d) => (u.slerpQuaternions(c, l, xl(2e-3, 0.042, d.z)), d.z -= a, d.applyQuaternion(u), d.z += a, d);
    {
      let v = new yl(24), g = new ti(), x = [[-85e-4, -15e-4, Df, 0.6], [-9e-3, 22e-4, Df, 1.3], [-6e-3, 26e-4, Df, 1.3], [-52e-4, 2e-3, gl, 0.75], [4e-3, 14e-4, gl, 1], [0.011, 16e-4, gl, 0.7], [0.0122, 3e-3, Df, 1.2], [0.0305, 32e-4, Df, 1.2], [0.0317, 18e-4, gl, 0.7], [0.04, 2e-3, gl, 1], [0.054, 24e-4, gl, 1], [0.058, 26e-4, kf, 0.7], [0.058, -4e-3, gl, 0.4]];
      for (let [y, b, m, A] of x) for (let _ = 0; _ < 24; _++) {
        let M = (_ + 0.5) / 24 * Math.PI * 2, E = Math.sin(M);
        v.v(h(g.set((0.0296 + b) * Ff(Math.cos(M), 0.8), (E >= 0 ? 0.0185 + b : 0.0204 + b) * Ff(E, 0.8), y)), m, A);
      }
      n("cuff", v.geo(true));
    }
    n("strapTab", Lf(9e-3, 0.0215, 0.0135, 76e-4, 17e-4, (d) => d > 0.55 ? kf.map((v) => v * 0.75) : [9, 9, 9.6], (d) => 0.0217 * Math.pow(1 - Math.pow(Math.min(0.999, Math.abs(d / 0.0328)), 2.5), 0.4), h)), n("pullTab", Lf(3e-3, 4e-3, 65e-4, 0.0115, 22e-4, pC, () => 0.022, h, true));
    {
      let d = [];
      for (let z = 0; z < 24; z++) d.push(z * 15), (z === 4 || z === 16) && d.push(z * 15 + 11.5), (z === 5 || z === 17) && d.push(z * 15 + 3.5);
      d.sort((z, H) => z - H);
      let v = d.length, g = d.indexOf(75), x = d.indexOf(255), y = new yl(v), b = new ti(), m = 0.04 + r, A = [[0.0415, 0], [0.04, 1], [0.044, 2], [0.049, 3], [0.055, 3], [0.061, 3], [0.0655, 4], [0.0685, 5]], _ = [0.1415, 0.143, 0.157, 0.1582, 0.1662, 0.1674, 0.181, 0.1825], M = _.slice(), E = Math.ceil((m - 0.074) / 52e-4);
      for (let z = 0; z <= E; z++) {
        let H = 0.074 + (m - 0.074) * z / E;
        _.some((O) => Math.abs(O - H) < 16e-4) || M.push(H);
      }
      M.sort((z, H) => z - H);
      for (let z of M) A.push([z, 6]);
      let w = 0;
      for (let [z, H] of A) for (let O = 0; O < v; O++) {
        let q = d[O] * Math.PI / 180, U, T = 1, D = E_;
        if (H === 0) U = 0.0292, T = 0.4;
        else if (H === 1) U = 0.0372, T = 1.15;
        else if (H === 2) U = 0.0377, T = 1.1;
        else if (H === 3) {
          let C = Math.cos(q * 12);
          U = 0.0368 + 12e-4 * C, T = 0.62 + 0.26 * C;
        } else if (H === 4) U = 0.0356, T = 0.55;
        else if (H === 5) U = 0.038, T = 0.9;
        else {
          let C = (z - 0.0685) / (m - 0.0685), G = 48e-4 * Math.exp(-Math.pow((C - 0.13) / 0.11, 2)), j = 48e-4 * xl(0.62, 0.85, C), N = Math.pow(Math.abs(Math.sin(Math.PI * z / 0.027 + 1.7 * Math.sin(q + 0.5) + 0.8 * Math.sin(2 * q + 1.3))), 0.6) * 2 - 1.25, Q = Math.pow(Math.abs(Math.sin(Math.PI * z / 0.034 + 1.9 * Math.sin(q - 0.8) + 0.7 * Math.sin(2 * q))), 0.6) * 2 - 1.25, K = Math.sin(z * 40 + 2 * Math.sin(q * 2 + 1)) + 0.6 * Math.sin(3 * q + z * 25);
          U = 0.0405 + 0.012 * Math.pow(C, 0.85) + 25e-4 * Math.exp(-Math.pow((z - 0.082) / 0.012, 2)) + G * N + j * Q + 16e-4 * K, T = 0.78 + 0.26 * xl(-1.1, 0.5, (G * N + j * Q) / (G + j + 8e-4)) + 0.04 * K;
          let ie = vC(w);
          z > 0.1575 && z < 0.167 ? (D = gC, T *= 0.85 + 0.25 * ie) : z > 0.1425 && z < 0.1815 && (D = mC, T *= 0.78 + 0.3 * ie);
        }
        H > 0 && (O === g || O === x ? (U += 19e-4, T *= 1.3) : (Math.abs(O - g) === 1 || Math.abs(O - x) === 1) && (T *= 0.52)), b.set(Math.cos(q) * U, Math.sin(q) * U * 0.84, z), y.v(b, D, T), w++;
      }
      for (let z = 0; z < v; z++) y.v(b.set(0, 0, m + 6e-3), E_, 0.3);
      y.collapse();
      let S = y.geo(true);
      S.applyMatrix4(new rm().makeTranslation(0, 0, a).multiply(new rm().makeRotationFromQuaternion(l)).multiply(new rm().makeTranslation(0, 0, -a))), n("sleeve", S);
    }
    let p = { fabric: Ii(e), rubber: null, index: s.length ? s : null, knuckle: om[0].base.slice() };
    return i.mirror && (P_(p.fabric), p.index && p.index.forEach(P_), p.knuckle[0] *= -1), p;
  }
  var hm = { model: [8, 8, 330, 84], maker: [8, 100, 560, 40], cal: [8, 146, 560, 40], prop: [8, 192, 700, 40], safe: [8, 240, 90, 34], semi: [110, 240, 90, 34], auto: [212, 240, 90, 34], rack: [8, 290, 300, 110], warn: [330, 290, 420, 110], optic: [580, 8, 300, 60], light: [580, 76, 300, 60], dots: [320, 240, 60, 34], r2: [8, 420, 56, 40], r4: [72, 420, 56, 40], r6: [136, 420, 56, 40], r8: [200, 420, 56, 40], r10: [264, 420, 56, 40], r12: [328, 420, 56, 40] };
  var Uf = 1024;
  var Nf = 512;
  function TC() {
    let i = document.createElement("canvas");
    i.width = Uf, i.height = Nf;
    let e = i.getContext("2d");
    e.clearRect(0, 0, Uf, Nf), e.textBaseline = "middle";
    let t = (u, h, f, p, d = "left") => {
      let [v, g, x, y] = hm[u];
      e.font = f, e.fillStyle = p, e.textAlign = d, e.fillText(h, d === "left" ? v + 2 : v + x / 2, g + y / 2 + 1, x - 4);
    }, n = '"Barlow Condensed", "Arial Narrow", Arial, sans-serif', s = '"IBM Plex Mono", "Courier New", monospace', o = '"Big Shoulders Display", "Barlow Condensed", Impact, sans-serif', r = "rgba(196,198,194,0.92)";
    t("model", "JMA-9", `700 78px ${o}`, r), t("maker", "JIMAO ARMS WORKS  \xB7  PORT OF JIMAO", `600 30px ${n}`, r), t("cal", "CAL 5.8\xD740   SN JM-004217", `500 27px ${s}`, r), t("prop", "PROPERTY OF JIMAO PORT AUTHORITY \u2014 BERTH 4 ARMOURY", `600 28px ${n}`, r), t("safe", "S", `700 30px ${n}`, r, "center"), t("semi", "1", `700 30px ${n}`, r, "center"), t("auto", "A", `700 30px ${n}`, "rgba(205,60,40,0.95)", "center"), t("rack", "B4-07", `800 104px ${o}`, "rgba(214,206,170,0.9)", "center");
    for (let u of [2, 4, 6, 8, 10, 12]) t("r" + u, "T" + u, `600 30px ${s}`, "rgba(190,192,188,0.85)", "center");
    t("optic", "HX-2 REFLEX", `700 44px ${n}`, r, "center"), t("light", "900 LM  IPX8", `600 40px ${n}`, r, "center");
    {
      let [u, h] = hm.warn;
      e.fillStyle = r, e.textAlign = "left", e.font = `600 24px ${n}`, ["WARNING \u2014 CLEAR CHAMBER BEFORE", "STOWAGE. AUTHORISED BREACH", "PERSONNEL ONLY. PA-REG 44/7"].forEach((f, p) => e.fillText(f, u + 2, h + 20 + p * 34));
    }
    {
      let [u, h, f, p] = hm.dots;
      e.fillStyle = r, e.beginPath(), e.arc(u + 12, h + p / 2, 7, 0, 7), e.fill(), e.fillStyle = "rgba(205,60,40,0.95)", e.beginPath(), e.arc(u + 40, h + p / 2, 7, 0, 7), e.fill();
    }
    e.globalCompositeOperation = "destination-out";
    let a = 7, l = () => (a = a * 16807 % 2147483647, a / 2147483647);
    for (let u = 0; u < 2600; u++) {
      e.fillStyle = `rgba(0,0,0,${0.25 + l() * 0.6})`;
      let h = l() < 0.9 ? 1 + l() * 1.5 : 2 + l() * 5;
      e.fillRect(l() * Uf, l() * Nf, h, h * (0.4 + l()));
    }
    let c = new xs(i);
    return c.colorSpace = Vn, c.anisotropy = 8, c.generateMipmaps = true, c.minFilter = Ln, c;
  }
  function F_(i) {
    let e = [], t = [], n = [], s = [];
    for (let [l, c, u, h, f, p, d = 0] of i) {
      let [v, g, x, y] = hm[l], b = f * x / y, m = v / Uf, A = (v + x) / Uf, _ = 1 - g / Nf, M = 1 - (g + y) / Nf, E = e.length / 3, w;
      if (p === "L" ? w = [[c, u - f / 2, -(h + b / 2)], [c, u - f / 2, -(h - b / 2)], [c, u + f / 2, -(h - b / 2)], [c, u + f / 2, -(h + b / 2)]] : p === "R" ? w = [[c, u - f / 2, -(h - b / 2)], [c, u - f / 2, -(h + b / 2)], [c, u + f / 2, -(h + b / 2)], [c, u + f / 2, -(h - b / 2)]] : w = [[c - b / 2, u, -(h - f / 2)], [c + b / 2, u, -(h - f / 2)], [c + b / 2, u, -(h + f / 2)], [c - b / 2, u, -(h + f / 2)]], d) {
        let z = Math.cos(d), H = Math.sin(d), O = u, q = -h;
        for (let U of w) {
          let T = U[1] - O, D = U[2] - q;
          U[1] = O + T * z - D * H, U[2] = q + T * H + D * z;
        }
      }
      for (let z of w) e.push(z[0], z[1], z[2]);
      t.push(m, M, A, M, A, _, m, _);
      let S = p === "L" ? [-1, 0, 0] : p === "R" ? [1, 0, 0] : [0, 1, 0];
      for (let z = 0; z < 4; z++) n.push(S[0], S[1], S[2]);
      s.push(E, E + 1, E + 2, E, E + 2, E + 3);
    }
    let o = new nt();
    o.setAttribute("position", new He(e, 3)), o.setAttribute("uv", new He(t, 2)), o.setAttribute("normal", new He(n, 3)), o.setIndex(s);
    let r = new Qt({ map: TC(), transparent: true, roughness: 0.62, metalness: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, side: Sn }), a = new Qe(o, r);
    return a.renderOrder = 2, a;
  }
  function U_(i, e) {
    let t = new ji();
    i.forEach((r, a) => a ? t.lineTo(r[0], r[1]) : t.moveTo(r[0], r[1])), t.closePath();
    let n = new H0(t);
    n.translate(0, 0, -e);
    {
      let r = 1e9, a = -1e9, l = 1e9, c = -1e9;
      for (let f of i) r = Math.min(r, f[0]), a = Math.max(a, f[0]), l = Math.min(l, f[1]), c = Math.max(c, f[1]);
      let u = n.attributes.position, h = n.attributes.uv;
      for (let f = 0; f < u.count; f++) h.setXY(f, (u.getX(f) - r) / (a - r), (u.getY(f) - l) / (c - l));
    }
    let s = new zn({ transparent: true, premultipliedAlpha: true, depthWrite: false, side: Sn, uniforms: { uBright: { value: 7 }, uSun: { value: Mn.dir.clone() }, uSunCol: { value: Mn.color.clone() }, uZen: { value: en.zenith.clone() }, uHor: { value: en.horizonAway.clone() }, uTilt: { value: 0.1 } }, vertexShader: `
      varying vec3 vView, vFwd, vRight, vUp, vWPos, vWN; varying vec2 vUv;
      uniform float uTilt;
      void main(){
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0); vView = mv.xyz;
        vFwd = (modelViewMatrix * vec4(0.0, 0.0, -1.0, 0.0)).xyz; vRight = (modelViewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz; vUp = (modelViewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
        vWPos = (modelMatrix * vec4(position, 1.0)).xyz;
        vWN = normalize(mat3(modelMatrix) * normalize(vec3(0.0, -uTilt, 1.0)));   // real sights tilt the glass a few degrees
        gl_Position = projectionMatrix * mv;
      }`, fragmentShader: `
      varying vec3 vView, vFwd, vRight, vUp, vWPos, vWN; varying vec2 vUv;
      uniform float uBright; uniform vec3 uSun, uSunCol, uZen, uHor;
      void main(){
        vec3 d = normalize(vView), fw = normalize(vFwd);
        float k = max(dot(d, fw), 1e-3);
        vec2 a = vec2(dot(d, normalize(vRight)), dot(d, normalize(vUp))) / k;      // tangent of the angle off the bore axis
        float r = length(a), px = max(fwidth(r), 1e-5);
        float dotR = max(0.0011, px * 0.9), ringW = max(0.00045, px * 0.6);
        float dotI = 1.0 - smoothstep(dotR - px, dotR + px, r);
        float ring = 1.0 - smoothstep(ringW - px * 0.5, ringW + px, abs(r - 0.0128));
        float ang = atan(a.y, a.x);
        float tick = (1.0 - smoothstep(0.0, px * 1.2 + 0.0004, min(abs(a.x), abs(a.y)))) * step(0.0128, r) * (1.0 - smoothstep(0.0165, 0.0175, r));
        float ret = clamp(dotI + ring * 0.8 + tick * 0.8, 0.0, 1.0);
        // faint halo so the bloom has something to hold on to
        ret += 0.05 * exp(-r * r / 0.00002);
        vec3 retCol = vec3(1.0, 0.11, 0.045) * ret * uBright;
        // coated glass: sky/sun reflection through a ruby-teal dichroic coating, stronger at grazing angles
        vec3 wv = normalize(vWPos - cameraPosition); vec3 n = normalize(vWN); if (dot(n, wv) > 0.0) n = -n;
        vec3 rf = reflect(wv, n);
        float fres = pow(1.0 - abs(dot(wv, n)), 3.0);
        vec3 sky = mix(uHor, uZen, clamp(rf.y * 1.4 + 0.2, 0.0, 1.0));
        float sd = max(dot(rf, uSun), 0.0);
        sky += uSunCol * (pow(sd, 6.0) * 0.6 + pow(sd, 90.0) * 6.0);
        // blue -> amber dichroic coating across the glass, a soft diagonal sheen band, and a thin dark edge
        float band = smoothstep(0.25, 0.5, vUv.x * 0.6 + vUv.y) * (1.0 - smoothstep(0.62, 0.95, vUv.x * 0.6 + vUv.y));
        vec3 coat = mix(vec3(0.30, 0.50, 0.95), vec3(1.0, 0.62, 0.28), clamp(fres * 2.2 + vUv.y * 0.75 - 0.15, 0.0, 1.0));
        vec2 e = abs(vUv - 0.5) * 2.0; float edge = smoothstep(0.90, 1.0, max(e.x, e.y));
        float refl = 0.12 + 0.60 * fres + 0.07 * band;
        // faint emitter glow that stays visible off-axis (what you see of a powered sight from the hip)
        vec2 eg = (vUv - vec2(0.5, 0.16)) * vec2(1.0, 1.6); retCol += vec3(1.0, 0.10, 0.04) * 0.20 * exp(-dot(eg, eg) * 60.0) * (1.0 - smoothstep(0.985, 0.9995, k));
        vec3 col = (sky * 1.5 + vec3(0.03, 0.035, 0.045)) * coat * refl * (1.0 - edge) + retCol;
        float alpha = clamp(0.20 + 0.32 * fres + 0.05 * band + 0.6 * edge, 0.0, 0.94);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <encodings_fragment>
      }` }), o = new Qe(n, s);
    return o.renderOrder = 5, o;
  }
  function N_() {
    let i = [], e = [], t = [], n = [], s = (d, v, g, x, y) => {
      let b = i.length / 3;
      for (let m of [d, v, g, x]) i.push(m[0], m[1], m[2]);
      e.push(0, 0, 1, 0, 1, 1, 0, 1);
      for (let m = 0; m < 4; m++) t.push(y);
      n.push(b, b + 1, b + 2, b, b + 2, b + 3);
    };
    s([-0.13, -0.13, -0.03], [0.13, -0.13, -0.03], [0.13, 0.13, -0.03], [-0.13, 0.13, -0.03], 0), s([-0.13 * 0.7, -0.13 * 0.7, -0.09], [0.13 * 0.7, -0.13 * 0.7, -0.09], [0.13 * 0.7, 0.13 * 0.7, -0.09], [-0.13 * 0.7, 0.13 * 0.7, -0.09], 0);
    let r = 0.065, a = 0.34;
    s([-r, 0, 0.01], [r, 0, 0.01], [r, 0, -a], [-r, 0, -a], 1), s([0, -r, 0.01], [0, r, 0.01], [0, r, -a], [0, -r, -a], 1);
    let l = 0.17, c = 0.05, u = 0.035;
    s([-l, -c, u], [l, -c, u], [l, c, u], [-l, c, u], 2), s([-l, 0, u + c], [l, 0, u + c], [l, 0, u - c], [-l, 0, u - c], 2), s([-0.05, -0.05, -0.01], [0.05, -0.05, -0.01], [0.05, 0.05, -0.01], [-0.05, 0.05, -0.01], 3), s([-0.03, -0.03, 0.02], [0.03, -0.03, 0.02], [0.03, 0.03, 0.02], [-0.03, 0.03, 0.02], 4);
    let h = new nt();
    h.setAttribute("position", new He(i, 3)), h.setAttribute("uv", new He(e, 2)), h.setAttribute("aType", new He(t, 1)), h.setIndex(n);
    let f = new zn({ transparent: true, depthWrite: false, blending: hr, side: Sn, uniforms: { uSeed: { value: 0 }, uInt: { value: 0 }, uHeat: { value: 0 }, uJet: { value: 1 } }, vertexShader: `attribute float aType; varying vec2 vUv; varying float vType;
      void main(){ vUv = uv; vType = aType; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`, fragmentShader: `varying vec2 vUv; varying float vType; uniform float uSeed, uInt, uHeat, uJet;
      float h1(float n){ return fract(sin(n * 127.1 + uSeed * 311.7) * 43758.5453); }
      void main(){
        vec2 p = vUv * 2.0 - 1.0; float r = length(p), a = atan(p.y, p.x); float I = 0.0; vec3 tintc = vec3(1.0, 0.50, 0.16);
        if (vType < 0.5) {
          float n1 = 3.0 + floor(h1(1.0) * 3.0), n2 = 5.0 + floor(h1(2.0) * 4.0);
          float pet = pow(abs(cos(a * n1 * 0.5 + h1(3.0) * 6.283)), 5.0) * (0.55 + 0.45 * h1(4.0));
          pet += pow(abs(cos(a * n2 * 0.5 + h1(5.0) * 6.283)), 14.0) * 0.55;
          float reach = 0.35 + 0.65 * pet;
          I = (0.25 + pet) * smoothstep(reach, reach * 0.15, r) * (0.75 + 0.25 * sin(r * 26.0 + h1(6.0) * 20.0));
        } else if (vType < 1.5) {
          float y = vUv.y, x = p.x * (1.0 + 0.5 * sin(y * 17.0 + h1(7.0) * 30.0) * y);
          float wdt = mix(0.20, 0.75, smoothstep(0.0, 0.35, y)) * (1.0 - y * 0.75);
          I = exp(-x * x / (wdt * wdt * 0.35)) * pow(1.0 - y, 1.4) * (0.7 + 0.3 * sin(y * 31.0 + h1(8.0) * 9.0)) * 0.9;
        } else if (vType < 2.5) {
          float u = abs(p.x), len = 0.55 + 0.45 * h1(9.0 + step(0.0, p.x));
          float wv = p.y * (1.0 + u * 3.0) + 0.12 * sin(u * 14.0 + h1(10.0) * 20.0) * u;
          I = exp(-wv * wv * 22.0) * smoothstep(len, 0.06, u) * smoothstep(0.02, 0.10, u) * 0.85 * uJet;
        } else if (vType < 3.5) {
          I = exp(-r * r * 5.0) * 2.4 * smoothstep(1.0, 0.6, r); tintc = vec3(1.0, 0.82, 0.58);
        } else {
          gl_FragColor = vec4(vec3(1.0, 0.28, 0.06) * exp(-r * r * 4.0) * smoothstep(1.0, 0.5, r) * uHeat, 1.0);
          #include <tonemapping_fragment>
          #include <encodings_fragment>
          return;
        }
        vec3 col = mix(tintc, vec3(1.0, 0.90, 0.70), clamp(I * I * 0.7, 0.0, 1.0)) * I * uInt;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <encodings_fragment>
      }` }), p = new Qe(h, f);
    return p.renderOrder = 10, p.frustumCulled = false, p;
  }
  function sa(i, e = false) {
    let t = i[0].index !== null, n = new Set(Object.keys(i[0].attributes)), s = new Set(Object.keys(i[0].morphAttributes)), o = {}, r = {}, a = i[0].morphTargetsRelative, l = new nt(), c = 0;
    for (let u = 0; u < i.length; ++u) {
      let h = i[u], f = 0;
      if (t !== (h.index !== null)) return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + u + ". All geometries must have compatible attributes; make sure index attribute exists among all geometries, or in none of them."), null;
      for (let p in h.attributes) {
        if (!n.has(p)) return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + u + '. All geometries must have compatible attributes; make sure "' + p + '" attribute exists among all geometries, or in none of them.'), null;
        o[p] === void 0 && (o[p] = []), o[p].push(h.attributes[p]), f++;
      }
      if (f !== n.size) return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + u + ". Make sure all geometries have the same number of attributes."), null;
      if (a !== h.morphTargetsRelative) return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + u + ". .morphTargetsRelative must be consistent throughout all geometries."), null;
      for (let p in h.morphAttributes) {
        if (!s.has(p)) return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + u + ".  .morphAttributes must be consistent throughout all geometries."), null;
        r[p] === void 0 && (r[p] = []), r[p].push(h.morphAttributes[p]);
      }
      if (e) {
        let p;
        if (t) p = h.index.count;
        else if (h.attributes.position !== void 0) p = h.attributes.position.count;
        else return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index " + u + ". The geometry must have either an index or a position attribute"), null;
        l.addGroup(c, p, u), c += p;
      }
    }
    if (t) {
      let u = 0, h = [];
      for (let f = 0; f < i.length; ++f) {
        let p = i[f].index;
        for (let d = 0; d < p.count; ++d) h.push(p.getX(d) + u);
        u += i[f].attributes.position.count;
      }
      l.setIndex(h);
    }
    for (let u in o) {
      let h = Ly(o[u]);
      if (!h) return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed while trying to merge the " + u + " attribute."), null;
      l.setAttribute(u, h);
    }
    for (let u in r) {
      let h = r[u][0].length;
      if (h === 0) break;
      l.morphAttributes = l.morphAttributes || {}, l.morphAttributes[u] = [];
      for (let f = 0; f < h; ++f) {
        let p = [];
        for (let v = 0; v < r[u].length; ++v) p.push(r[u][v][f]);
        let d = Ly(p);
        if (!d) return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed while trying to merge the " + u + " morphAttribute."), null;
        l.morphAttributes[u].push(d);
      }
    }
    return l;
  }
  function Ly(i) {
    let e, t, n, s = -1, o = 0;
    for (let c = 0; c < i.length; ++c) {
      let u = i[c];
      if (e === void 0 && (e = u.array.constructor), e !== u.array.constructor) return console.error("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.array must be of consistent array types across matching attributes."), null;
      if (t === void 0 && (t = u.itemSize), t !== u.itemSize) return console.error("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.itemSize must be consistent across matching attributes."), null;
      if (n === void 0 && (n = u.normalized), n !== u.normalized) return console.error("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.normalized must be consistent across matching attributes."), null;
      if (s === -1 && (s = u.gpuType), s !== u.gpuType) return console.error("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.gpuType must be consistent across matching attributes."), null;
      o += u.count * t;
    }
    let r = new e(o), a = new et(r, t, n), l = 0;
    for (let c = 0; c < i.length; ++c) {
      let u = i[c];
      if (u.isInterleavedBufferAttribute) {
        let h = l / t;
        for (let f = 0, p = u.count; f < p; f++) for (let d = 0; d < t; d++) {
          let v = u.getComponent(f, d);
          a.setComponent(f + h, d, v);
        }
      } else r.set(u.array, l);
      l += u.count * t;
    }
    return s !== void 0 && (a.gpuType = s), a;
  }
  function Wi(i, e, t, n = 0.02, s = "center") {
    n = Math.min(n, i / 2 - 1e-4, e / 2 - 1e-4, t / 2 - 1e-4);
    let o = new un(i, e, t, 3, 3, 3), r = o.attributes.position, a = o.attributes.normal, l = o.attributes.uv, c = i / 2, u = e / 2, h = t / 2, f = (p, d) => {
      let v = Math.abs(p), g = Math.sign(p);
      return v > d - 1e-5 ? g * d : g * (d - n);
    };
    for (let p = 0; p < r.count; p++) {
      let d = f(r.getX(p), c), v = f(r.getY(p), u), g = f(r.getZ(p), h), x = Math.max(-(c - n), Math.min(c - n, d)), y = Math.max(-(u - n), Math.min(u - n, v)), b = Math.max(-(h - n), Math.min(h - n, g));
      if (oa.set(d - x, v - y, g - b), oa.lengthSq() > 1e-10) {
        oa.normalize();
        let M = a.getX(p), E = a.getY(p), w = a.getZ(p);
        (Math.abs(d) > c - 1e-5 ? 1 : 0) + (Math.abs(v) > u - 1e-5 ? 1 : 0) + (Math.abs(g) > h - 1e-5 ? 1 : 0) >= 2 ? (d = x + oa.x * n, v = y + oa.y * n, g = b + oa.z * n, a.setXYZ(p, oa.x, oa.y, oa.z)) : a.setXYZ(p, M, E, w);
      }
      r.setXYZ(p, d, v, g);
      let m = Math.abs(a.getX(p)), A = Math.abs(a.getY(p)), _ = Math.abs(a.getZ(p));
      m >= A && m >= _ ? l.setXY(p, g, v) : A >= m && A >= _ ? l.setXY(p, d, g) : l.setXY(p, d, v);
    }
    return s === "bottom" && o.translate(0, e / 2, 0), o;
  }
  function Fn(i, e = 0.03, t = 8, n = false, s = 0) {
    let o = i.map((h) => h.isVector3 ? h : new W(h[0], h[1], h[2])), r = new Jr(o, n, "catmullrom", s), a = r.getLength(), l = Math.max(2, Math.ceil(a / Math.max(0.08, e * 3))), c = new Kr(r, Math.min(l, 400), e, t, n), u = c.attributes.uv;
    for (let h = 0; h < u.count; h++) u.setXY(h, u.getX(h) * a, u.getY(h) * Math.PI * 2 * e);
    return c;
  }
  function Ii(i) {
    let e = i.filter(Boolean).map((l) => (l.attributes.uv || l.setAttribute("uv", new et(new Float32Array(l.attributes.position.count * 2), 2)), l.attributes.normal || l.computeVertexNormals(), l));
    if (!e.length) return new nt();
    let t = e.some((l) => l.attributes.color), n = e.map((l) => {
      let c = (l.index, l);
      if (t && !c.attributes.color) {
        let u = new Float32Array(c.attributes.position.count * 3).fill(1);
        c.setAttribute("color", new et(u, 3));
      }
      for (let u of Object.keys(c.attributes)) ["position", "normal", "uv", "color"].includes(u) || c.deleteAttribute(u);
      return c;
    }), s = n.every((l) => l.index), o = n.every((l) => !l.index), r = s || o ? n : n.map((l) => l.index ? l.toNonIndexed() : l);
    return sa(r, false) || new nt();
  }
  var Wv = { value: 1 };
  var AC = `
varying vec3 vObjP; varying vec3 vWNrm; varying vec3 vONrm; uniform float uKind; uniform float uRain;
float dh3(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float dn3(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(dh3(i), dh3(i + vec3(1,0,0)), f.x), mix(dh3(i + vec3(0,1,0)), dh3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(dh3(i + vec3(0,0,1)), dh3(i + vec3(1,0,1)), f.x), mix(dh3(i + vec3(0,1,1)), dh3(i + vec3(1,1,1)), f.x), f.y), f.z); }
vec2 dh2(vec2 p){ return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
vec2 dDrops(vec2 uv, float cell, float seed){ vec2 g = uv / cell, i = floor(g), f = fract(g); float best = 0.0;
  for (int a = -1; a <= 1; a++) for (int b = -1; b <= 1; b++) { vec2 o = vec2(float(a), float(b)); vec2 r = dh2(i + o + seed);
    float keep = step(0.70, fract(r.x * 7.31 + r.y * 3.17)); vec2 c = o + 0.2 + 0.6 * r; float rad = (0.16 + 0.22 * fract(r.x * 13.7)) * keep;
    float d = length(f - c); best = max(best, sqrt(max(rad * rad - d * d, 0.0))); }
  return vec2(best * cell, step(1e-6, best)); }
vec3 dBump(vec3 N, float h){ vec3 dpdx = dFdx(-vViewPosition), dpdy = dFdy(-vViewPosition); float dhx = dFdx(h), dhy = dFdy(h);
  vec3 r1 = cross(dpdy, N), r2 = cross(N, dpdx); float det = dot(dpdx, r1); vec3 g = sign(det) * (dhx * r1 + dhy * r2);
  return normalize(abs(det) * N - g); }
`;
  var RC = `
vec3 dP = vObjP; vec3 dAn = abs(vONrm);
vec2 dUV = (dAn.y > dAn.x && dAn.y > dAn.z) ? dP.xz : (dAn.x > dAn.z ? dP.zy : dP.xy);
float dSm = dn3(dP * 36.0), dSm2 = dn3(dP * 150.0 + 7.0), dFine = dn3(dP * 2400.0);
float dHt = 0.0, dR = 0.0;
if (uKind < 0.5) {
  float scuff = smoothstep(0.70, 0.9, dn3(dP * vec3(420.0, 420.0, 26.0) + 3.0));
  float smudge = smoothstep(0.55, 0.8, dn3(dP * 55.0 + 11.0));
  dR = (dSm - 0.5) * 0.20 + (dSm2 - 0.5) * 0.10 + (dFine - 0.5) * 0.08 + scuff * 0.18 - smudge * 0.12;
  dHt = dFine * 0.000010 - scuff * 0.000015;
} else if (uKind < 1.5) {
  float ring = sin(dP.z * 5200.0) * 0.5 + 0.5, streak = dn3(vec3(dP.z * 950.0, 1.0, 2.0));
  dR = (streak - 0.5) * 0.26 + (dSm - 0.5) * 0.14 + (dFine - 0.5) * 0.10;
  dHt = ring * 0.000014 + dFine * 0.000010;
} else {
  float st = dn3(dP * 1500.0) * 0.6 + dn3(dP * 3100.0 + 5.0) * 0.4;
  dR = (dSm - 0.5) * 0.18 + (st - 0.5) * 0.14 - smoothstep(0.6, 0.85, dSm2) * 0.10;
  dHt = st * 0.000075;
}
float dUp = smoothstep(0.30, 0.75, vWNrm.y) * uRain;
vec2 dD1 = dDrops(dUV, 0.0046, 3.0), dD2 = dDrops(dUV + 0.31, 0.0023, 9.0);
float dDrop = max(dD1.y, dD2.y) * dUp, dDropH = max(dD1.x, dD2.x) * dUp;
float dWet = dUp * (0.5 + 0.5 * smoothstep(0.3, 0.7, dSm));
roughnessFactor = clamp(roughnessFactor + dR, 0.10, 1.0);
roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.5, dWet);
roughnessFactor = mix(roughnessFactor, 0.10, dDrop);
diffuseColor.rgb *= 1.0 - 0.18 * dWet;
`;
  var CC = `
normal = dBump(normal, dHt + dDropH * 0.32);
`;
  function Bf(i, e) {
    return i.onBeforeCompile = (t) => {
      t.uniforms.uKind = { value: e }, t.uniforms.uRain = Wv, t.vertexShader = t.vertexShader.replace("#include <common>", `#include <common>
varying vec3 vObjP; varying vec3 vWNrm; varying vec3 vONrm;`).replace("#include <begin_vertex>", `#include <begin_vertex>
vObjP = position; vONrm = normal; vWNrm = normalize(mat3(modelMatrix) * normal);`), t.fragmentShader = t.fragmentShader.replace("#include <common>", `#include <common>
` + AC).replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
` + RC).replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
` + CC);
    }, i.customProgramCacheKey = () => "pac9-detail-" + e, i;
  }
  return { build: w_, hands: Vv, markings: F_, lens: U_, flash: N_, detail: Bf, GUN: mi, wet: Wv, tris: Kc };
})();


/* 武器系统:步枪(全自动) + 手枪(半自动副武器,Q/1/2 或触屏切换) */
const WEAPONS = {
  rifle: { name: '几猫九式·改', magSize: 30, auto: true, dmg: 34, rof: .105, rld: 2.02, mag: 30, reserve: 60 },
  pistol: { name: '几猫短刃', magSize: 12, auto: false, dmg: 62, rof: .22, rld: 1.5, mag: 12, reserve: 12 },
  // 狙击枪:切断三处中继后由指挥中心投放(单发、高伤害、一枪一个普通兵)
  sniper: { name: '几猫长铳', magSize: 5, auto: false, dmg: 130, rof: 1.15, rld: 3.0, mag: 0, reserve: 15 },
};
let curWeapon = 'rifle', prevFiring = false, switchT = -1, gunPistol = null, muzzle2 = null, muzzleFlash2 = null;
let gunSniper = null, muzzle3 = null, muzzleFlash3 = null, sniperBolt = null, sniperUnlocked = false, scopeEl = null;
let sniperMag = null, sniperMagRest = new THREE.Vector3();
let sniperHand = null;
const SN_HAND_REST = new THREE.Vector3(-.02, -.085, -.255);
let autoReloadT = -1; // 空仓后自动换弹的倒计时(-1 = 未触发)
let lastShot = 0, dryPlayed = false;
/* 本次换弹的时长 / 补弹时刻 / 是否空仓(步枪空仓多一段拉机柄,共 2.66s) */
let reloadDur = 2.1, reloadFill = 1.55, reloadEmpty = false;

const raycaster = new THREE.Raycaster();
raycaster.far = 300;
raycaster.camera = camera; // Sprite.raycast 需要引用相机,否则 intersectObjects 会空指针

/* 枪模:「几猫九式·改」= 原版 Saltline 的 PAC-9 程序化枪模(整机移植,铭牌换成几猫) */
const gun = new THREE.Group();
/* 视角模型通道(Saltline 做法):独立相机 FOV 54,世界画完后清深度再叠画一遍。
   枪挂在随主相机位姿同步的 rig 上、整棵树在图层 1:不进倒影 / 测光,也不随开镜 FOV 缩放 */
let viewCam = null, viewPass = null;
const viewRig = new THREE.Group();
scene.add(viewRig);
/* 视角模型专属补光:挂在 rig 上跟着相机走,只在图层 1 被收集。
   现在只给手枪用——原版步枪(PAC-9)的视图模型不挂灯,只吃环境反射,见 updateGun */
const viewKey = new THREE.DirectionalLight(0xffe2c4, 1.6);
viewKey.position.set(-.6, 1, .35);
viewKey.target.position.set(.2, -.25, -1);
viewKey.layers.set(1);
viewRig.add(viewKey, viewKey.target);
const viewHemi = new THREE.HemisphereLight(0x9fb4d0, 0x2a2622, .3);
viewHemi.layers.set(1);
viewRig.add(viewHemi);
function viewModelLayer(root) { root.traverse(o => { if (!o.isLight) o.layers.set(1); }); }
/* 手套 / 袖料:深色织物 + 原版 glove_fabric 的湿参数(略暗化、变滑、无雨珠) */
function vmFabric(color) {
  return slAddFx(new THREE.MeshStandardMaterial({ color, roughness: .92, metalness: 0, envMapIntensity: .6 }), [.3, .7, .6, 0]);
}
function syncViewModel() {
  viewRig.position.copy(camera.position);
  viewRig.quaternion.copy(camera.quaternion);
  if (viewCam) {
    camera.updateMatrixWorld();
    viewCam.matrixWorld.copy(camera.matrixWorld);
    viewCam.matrixWorldInverse.copy(camera.matrixWorldInverse);
  }
}
function renderFrame() {
  syncViewModel();
  if (composer) { composer.render(); return; }
  renderer.render(scene, camera);
  if (viewCam) {   // 无后期链:清深度后直画视角模型
    renderer.autoClear = false; renderer.clearDepth(); renderer.render(scene, viewCam); renderer.autoClear = true;
  }
}
let muzzle, muzzleLight;                      // muzzle:世界锚点(曳光 / 抛壳起点)
let magMesh, roundMesh;                       // 弹匣 / 匣内子弹(空匣不画)
/* 狙击开镜遮罩:圆形镜筒暗角(只有长铳开镜时出现) */
function makeScopeMask() {
  scopeEl = document.createElement('div');
  scopeEl.className = 'jm-scope';
  // 挂在舞台上而不是 HUD 里:HUD 在菜单/暂停时 display:none,会把遮罩一起藏掉
  const host = document.getElementById('jm-stage') || document.body;
  host.appendChild(scopeEl);
  // 镜孔半径用 CSS 变量驱动:移动/开火时收小(三角洲 AWM 的镜筒收束感)
  scopeEl.style.setProperty('--jr', '32.5vh');
  /* 分划算在 512² 画布上:细十字(中心留缺口)+ 中心红点 + 下方密位刻度 + 外圈,
     贴到镜孔里,随镜孔等比缩放 */
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const g = c.getContext('2d');
  const C = 256;
  g.clearRect(0, 0, 512, 512);
  // —— 镜片边缘的淡色差:内红外蓝两道极淡的环,模拟镀膜镜片的边缘色散 ——
  g.strokeStyle = 'rgba(255,86,52,.10)'; g.lineWidth = 9;
  g.beginPath(); g.arc(C, C, 236, 0, 7); g.stroke();
  g.strokeStyle = 'rgba(86,150,255,.10)'; g.lineWidth = 9;
  g.beginPath(); g.arc(C, C, 244, 0, 7); g.stroke();
  g.strokeStyle = 'rgba(8,12,14,.92)';
  g.lineWidth = 2;
  g.lineCap = 'butt';
  // 四段十字,中心留 12px 缺口
  for (const sgn of [-1, 1]) {
    g.beginPath(); g.moveTo(C + sgn * 12, C); g.lineTo(C + sgn * 236, C); g.stroke();
    g.beginPath(); g.moveTo(C, C + sgn * 12); g.lineTo(C, C + sgn * 236); g.stroke();
  }
  // 中心红点 + 细环
  g.fillStyle = 'rgba(228,58,36,.95)';
  g.beginPath(); g.arc(C, C, 2.6, 0, 7); g.fill();
  g.strokeStyle = 'rgba(8,12,14,.5)'; g.lineWidth = 1.4;
  g.beginPath(); g.arc(C, C, 7, 0, 7); g.stroke();
  // 下方密位刻度(长短交替)+ 距离数字
  g.strokeStyle = 'rgba(8,12,14,.85)'; g.lineWidth = 2;
  g.font = '600 15px "Barlow Condensed", Consolas, monospace';
  g.fillStyle = 'rgba(8,12,14,.9)';
  g.textAlign = 'left'; g.textBaseline = 'middle';
  for (let i = 1; i <= 8; i++) {
    const y = C + 34 + i * 20;
    const w = i % 2 === 0 ? 15 : 8;
    g.beginPath(); g.moveTo(C - w, y); g.lineTo(C + w, y); g.stroke();
    if (i % 2 === 0) g.fillText(String(i * 100), C + 20, y);
  }
  // 左右风偏/密位刻度(对称,长短交替)
  for (let i = 1; i <= 6; i++) {
    const x = 26 + i * 22;
    const h = i % 2 === 0 ? 10 : 5;
    g.beginPath(); g.moveTo(C - x, C - h); g.lineTo(C - x, C + h); g.stroke();
    g.beginPath(); g.moveTo(C + x, C - h); g.lineTo(C + x, C + h); g.stroke();
  }
  // 外圈(镜筒边缘的暗环)
  g.strokeStyle = 'rgba(6,9,11,.9)'; g.lineWidth = 3;
  g.beginPath(); g.arc(C, C, 249, 0, 7); g.stroke();
  const ret = document.createElement('div');
  ret.className = 'jm-scope-ret';
  ret.style.backgroundImage = 'url(' + c.toDataURL('image/png') + ')';
  scopeEl.appendChild(ret);
}
let flashGroup, flashCore, flashGlow, boltMesh, magGroup, handLGroup, indexMesh, markMesh;   // PAC-9 可动部件与贴花
let idxA = null, idxB = null, fingerT = 0, fingerLast = -1;            // 扳机指两个姿态的属性 + 插值进度
let flashT = 0, flashDur = .05, boltT = 9, boltLocked = false;
let sprintT = 0;   // 冲刺姿态权重(0..1,阻尼趋近;原版 9/s)
let sniperFlashT = 0;
let sniperCycle = 9;   // 长铳每发后的拉栓计时(秒);9 = 已完成
let sniperSndClosed = true;  // 本次拉栓是否已播过闭锁声
const snSnd = { magOut: false, magIn: false, boltOpen: false, boltClose: false };   // 长铳音效触发标记
let sniperShell = null;       // 抛出的弹壳(挂在场景里,做自由落体)
let shellLife = 0, shellSpin = 0, shellEjected = true;
const shellVel = new THREE.Vector3();
let sniperTilt = 0;    // 拉栓时枪身向右倾的角度
const PAC_FLASH = { uInt: 9.5, uHeat: 2.2 };   // 枪口焰亮度 / 余热(过高会让泛光出黑块,见 updateGun)         // 枪口焰剩余时间 / 枪机计时 / 空仓挂机
let trackReload, trackRack, magBase, qInvMag, handRest;                // 左手换弹关键帧轨道与基准
let handPistol, forePistol;
/* 三把枪共用的手套材质:和步枪 PAC-9 的 matGlove 是同一个实例(顶点色 + 湿参数 + 跟随 pacEnv),
   保证切枪前后手的质感完全一致 */
let GLOVE_MAT = null;
function gloveMat() {
  if (GLOVE_MAT) return GLOVE_MAT;
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, color: 0x232622, roughness: .95, metalness: 0 });
  m.fog = false; m.name = 'pac9_glove';
  slAddFx(m, [.3, .7, .6, 0]);
  m.envMapIntensity = .6 * pacEnv;
  PAC_MATS.push(m);
  GLOVE_MAT = m;
  return m;
}
let plateP; // 手枪铭牌贴花(Saltline canvas 铭牌做法)
const magRest = new THREE.Vector3(), _va = new THREE.Vector3(), _qa = new THREE.Quaternion();
const PAC_MATS = [];   // PAC-9 全部材质(调环境反射强度用)
let pacEnv = 5;       // PAC-9 的环境反射强度倍率(原版环境强度 1.35,但原版天空的辐射量约是我这边烘出的 3.7 倍)
/* 步枪视角模型补光倍率:原版视图模型不挂灯、只吃环境反射,但原版天空在太阳方向有大片暖光;
   我的天空云层更厚、环境偏冷,所以留一路暖天光(pacHemi)把顶面的暖调补回来 */
const PAC_LIGHT = { key: 0, hemi: .35 };
const pacHemi = new THREE.HemisphereLight(0xf6e9dc, 0x141a24, 0);   // 低饱和暖白:补亮度与一点暖调,不把卡其手套推成亮黄
pacHemi.layers.set(1);
viewRig.add(pacHemi);
/* 姿态常量:步枪 = 原版腰射 eu / 开镜 qv / 换弹下压 nu,手枪沿用旧值 */
const PAC_POSE = {
  hip: { p: [.118, -.122, -.275], r: [.034, .085, -.03] },
  ads: { p: [0, -.069, -.135], r: [0, 0, 0] },
  reload: { p: [-.03, .1, -.02], r: [.46, .22, -.8] },
};
const SNIPER_POSE = {
  hip: { p: [.205, -.205, -.60], r: [.012, .115, -.012] },
  ads: { p: [0, -.045, -.13], r: [0, 0, 0] },
  reload: { p: [-.03, .1, -.02], r: [.46, .22, -.8] },
};
const PISTOL_POSE = {
  hip: { p: [.185, -.175, -.395], r: [0, 0, 0] },
  ads: { p: [0, -.072, -.255], r: [0, 0, 0] },
  reload: { p: [0, 0, 0], r: [0, 0, 0] },
};
function buildGun() {
  const t = SLGUN.build(), G = SLGUN.GUN;
  const mesh = (geo, mat) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = false; m.receiveShadow = true; m.frustumCulled = false;
    return m;
  };
  const std = o => { const m = new THREE.MeshStandardMaterial(Object.assign({ vertexColors: true }, o)); m.fog = false; return m; };
  /* 原版五种材质:顶点色是 HDR 倍数(钢件 5.5×),基色取得极暗,明暗全靠环境反射 */
  const matAno = std({ color: new THREE.Color(.0085, .009, .0105), roughness: .4, metalness: .45 });
  const matPhos = std({ color: new THREE.Color(.016, .016, .0165), roughness: .5, metalness: .7 });
  const matPoly = std({ color: new THREE.Color(.0125, .0128, .0135), roughness: .62, metalness: 0 });
  const matTan = std({ color: new THREE.Color(.105, .08, .05), roughness: .62, metalness: 0 });
  const matMatte = std({ color: 0xffffff, roughness: .92, metalness: 0 });
  const matBrass = std({ color: 0xffffff, roughness: .34, metalness: 1 });
  const matGlove = gloveMat();
  // 微表面:磨痕 / 磷化纹 / 聚合物颗粒 + 雨珠(原版 Bf)
  SLGUN.detail(matAno, 0); SLGUN.detail(matPhos, 1); SLGUN.detail(matPoly, 2); SLGUN.detail(matTan, 2);
  for (const m of [matAno, matPhos, matPoly, matTan, matMatte, matBrass]) {
    m.envMapIntensity = pacEnv;   // 原版视图模型通道的环境强度(viewFill = 1.35×)
    PAC_MATS.push(m);
  }
  gun.add(mesh(t.ano, matAno), mesh(t.gun, matPhos), mesh(t.poly, matPoly), mesh(t.plain, matMatte));
  boltMesh = mesh(t.bolt, matPhos);
  gun.add(boltMesh);
  magGroup = new THREE.Group();
  magGroup.position.fromArray(G.magPos);
  magRest.copy(magGroup.position);
  magMesh = mesh(t.mag, matTan);
  roundMesh = mesh(t.round, matBrass);
  magGroup.add(magMesh, roundMesh);
  gun.add(magGroup);
  /* 铭牌贴花(canvas 贴图):HUD 同款三套字体就绪后重画一次 */
  const MARKS = [
    ['model', -0.0168, -0.0315, 0.064, 95e-4, 'L'], ['maker', -0.0168, -0.042, 0.064, 3e-3, 'L'], ['cal', -0.0168, -0.0465, 0.064, 28e-4, 'L'], ['prop', -0.0168, -0.071, 0.066, 26e-4, 'L'],
    ['auto', -0.0168, -0.027, -0.0335, 36e-4, 'L'], ['semi', -0.0168, -0.0262, -0.049, 36e-4, 'L'], ['safe', -0.0168, -0.0362, -0.062, 36e-4, 'L'], ['rack', -0.0168, -4e-3, -0.205, 0.02, 'L'], ['warn', -0.0181, -0.01, 0.03, 62e-4, 'L'], ['optic', -0.0195, 0.0735, 0.021, 24e-4, 'L'],
    ['model', 0.0168, -0.0315, 0.068, 95e-4, 'R'], ['warn', 0.0168, -0.066, 0.066, 75e-4, 'R'], ['rack', 0.0168, -4e-3, -0.205, 0.02, 'R'], ['auto', 0.0168, -0.027, -0.0335, 36e-4, 'R'], ['safe', 0.0168, -0.0362, -0.062, 36e-4, 'R'], ['optic', 0.0195, 0.0735, 0.021, 24e-4, 'R'], ['cal', 0.0181, 0.0245, -0.055, 26e-4, 'R'],
    ['r2', 0, 0.04365, -0.0816, 3e-3, 'T'], ['r4', 0, 0.04365, -0.0616, 3e-3, 'T'], ['r6', 0, 0.04365, 0.0584, 3e-3, 'T'], ['r8', 0, 0.04365, 0.0784, 3e-3, 'T'], ['r10', 0, 0.04365, 0.0984, 3e-3, 'T'], ['r12', 0, 0.04365, 0.1184, 3e-3, 'T'],
  ];
  try {
    markMesh = SLGUN.markings(MARKS);
    markMesh.material.fog = false;
    gun.add(markMesh);
    const redraw = () => {
      if (!markMesh || !markMesh.parent) return;
      const fresh = SLGUN.markings(MARKS);
      fresh.material.fog = false;
      fresh.layers.set(1);
      gun.remove(markMesh);
      markMesh.material.map.dispose();
      markMesh.material.dispose();
      markMesh = fresh;
      gun.add(fresh);
    };
    if (document.fonts && document.fonts.load) {
      Promise.all(['700 20px "Big Shoulders Display"', '600 20px "Barlow Condensed"', '500 20px "IBM Plex Mono"'].map(f => document.fonts.load(f))).then(redraw, () => {});
    }
  } catch (e) { console.warn('[jimao] 铭牌贴花跳过', e); }
  /* 红点镜片(玻璃里直接画红点 + 二向色镀膜反射)与枪口焰 */
  gun.add(SLGUN.lens(G.window.map(p => [p[0] * 1.01, (p[1] - G.sightY) * 1.01 + G.sightY]), G.lensF + 25e-4));
  /* 枪口焰:两层星芒 sprite(核心亮白 + 外层暖橙)。原版的五类面片着色器在本作的 HDR + 泛光链里会出黑块,
     这里改用 sprite 叠加,形态朴素但干净可控 */
  flashGroup = new THREE.Group();
  flashGroup.position.fromArray(G.muzzle);
  const mkFlash = (sz, col, op) => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTex, color: col, transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    sp.scale.setScalar(sz);
    flashGroup.add(sp);
    return sp;
  };
  flashCore = mkFlash(.11, 0xfff6e2, 1);
  flashGlow = mkFlash(.30, 0xffa95a, .8);
  flashGroup.visible = false;
  gun.add(flashGroup);
  muzzle = new THREE.Object3D(); muzzle.position.fromArray(G.muzzle); gun.add(muzzle);
  muzzleLight = new THREE.PointLight(0xffb36b, 0, 8, 2);
  muzzleLight.position.set(0, .02, G.muzzle[2] + .3); gun.add(muzzleLight);
  // 不开图层 1:原版的枪口焰不照亮枪身,视图模型只吃环境反射(手枪仍开,见 switchWeapon)
  const quat = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
  const localDir = (q, v, mirror) => {   // 世界方向 → 手部局部方向(左手镜像)
    const o = new THREE.Vector3(v[0], v[1], v[2]).normalize().applyQuaternion(q.clone().invert());
    if (mirror) o.x *= -1;
    return [o.x, o.y, o.z];
  };
  /* 右手:握把手枪式握把;食指在「贴扳机墙 / 扣扳机」两个姿态间按扳机插值 */
  const qR = quat(-.24, 0, 0).multiply(quat(0, 0, -Math.PI / 2));
  const handR = SLGUN.hands({ mirror: false, fingers: [null, [.62, 1.72, .8, 0], [.68, 1.7, .8, -.03], [.74, 1.66, .8, -.09]], indexPoses: [[.1, .16, .1, .05], [.46, 1.15, .5, 0]], thumb: [localDir(qR, [-.85, .05, -.5]), localDir(qR, [-.6, -.05, -.8]), localDir(qR, [-.05, -.2, -.97])], forearm: localDir(qR, [.27, -.44, .86]), sleeve: .34 });
  const handRig = new THREE.Group();
  handRig.quaternion.copy(qR);
  handRig.position.fromArray(G.grip).sub(new THREE.Vector3(.006, -.031, -.085).applyQuaternion(qR));
  handRig.add(mesh(handR.fabric, matGlove));
  indexMesh = mesh(handR.index[0].clone(), matGlove);
  idxA = handR.index[0].attributes; idxB = handR.index[1].attributes;
  handRig.add(indexMesh);
  gun.add(handRig);
  /* 左手(镜像):腰射托护木;换弹时按关键帧伸到弹匣井 / 拉机柄 */
  const qL = quat(0, 0, Math.PI / 2).multiply(quat(.06, 0, 0));
  const handL = SLGUN.hands({ mirror: true, fingers: [[1.27, 1.42, .75, .02], [1.3, 1.45, .75, 0], [1.3, 1.45, .75, -.02], [1.33, 1.45, .75, -.05]], thumb: [localDir(qL, [0, .25, -.97], true), localDir(qL, [.05, .1, -.99], true), localDir(qL, [0, 0, -1], true)], forearm: localDir(qL, [-.5, -.35, .79], true), sleeve: .34 });
  handLGroup = new THREE.Group();
  handLGroup.add(mesh(handL.fabric, matGlove));
  gun.add(handLGroup);
  const pivot = new THREE.Vector3(0, -.015, -.055);
  const pose = (q, p, base = pivot) => ({ q: q.clone(), p: new THREE.Vector3(p[0], p[1], p[2]).sub(base.clone().applyQuaternion(q)) });
  const shift = (P, dx, dy, dz, altQ) => ({ q: altQ ? altQ.clone() : P.q.clone(), p: P.p.clone().add(new THREE.Vector3(dx, dy, dz)) });
  const qMag = quat(0, 0, Math.PI / 2).multiply(quat(.12, 0, 0));
  handRest = pose(qL, [-.015, -.062, -.236]);
  const atMag = pose(qMag, [-.0135, -.15, -.0745]);
  const low = shift(atMag, -.035, -.02, .01);
  const fetch = shift(atMag, -.06, -.3, .13, qMag.clone().multiply(quat(-.5, 0, .25)));
  const seat = shift(atMag, 0, -.035, .004), tap1 = shift(atMag, -.004, -.06, 0), tap2 = shift(atMag, 0, -.012, 0);
  const qBolt = quat(-.6, 0, 0).multiply(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, -1, 0))));
  const atBolt = pose(qBolt, [G.handlePos[0] - .004, G.handlePos[1], G.handlePos[2]], new THREE.Vector3(0, -.024, -.118));
  trackReload = [[0, handRest], [.1, handRest], [.36, low], [.44, atMag], [.5, atMag], [.8, fetch], [.98, fetch], [1.28, seat], [1.35, atMag], [1.45, tap1], [1.52, tap2], [1.62, atMag], [1.7, low], [2.02, handRest], [9, handRest]];
  trackRack = [...trackReload.slice(0, 12), [1.7, low], [1.96, atBolt], [2.02, atBolt], [2.14, shift(atBolt, 0, 0, G.boltTravel)], [2.19, shift(atBolt, 0, 0, G.boltTravel)], [2.26, atBolt], [2.36, atBolt], [2.66, handRest], [9, handRest]];
  magBase = atMag;
  qInvMag = qMag.clone().invert();
  handLGroup.position.copy(handRest.p);
  handLGroup.quaternion.copy(handRest.q);
  gun.rotation.order = 'YXZ';
  gun.position.fromArray(PAC_POSE.hip.p);
  viewModelLayer(gun);
  viewRig.add(gun);
}

/* 副武器:几猫短刃(半自动手枪) */
/* —— 长铳 v2:照《三角洲行动》AWM(幻视洋流涂装)重做 ——
   白色/紫色涂装一体枪托 + 黑色圆柱机匣 + 凹槽长枪管 + 方体制退器 + 折叠两脚架 +
   大倍镜(物镜喇叭口 / 目镜橡胶罩 / 调节旋钮 / 顶部测距液晶屏) + 拉栓球柄 + 下挂弹匣 +
   激光模块;双手复用步枪那套 SLGUN 手套(带手指、袖口、缝线) */
let sniperHandR = null;
let sniperLcdTex = null, sniperLcdCtx = null, sniperLcdT = 0, sniperLcdMesh = null;
let snL = null, snR = null;            // 左 / 右手关键帧姿态 {q, p}
let snMagBase = null;
const SN_POSE = { p: [0, 0, 0], r: [0, 0, 0] };   // 本帧附加到枪身的位置 / 旋转

function buildSniper() {
  gunSniper = new THREE.Group();
  const std = o => { const m = new THREE.MeshStandardMaterial(o); m.fog = false; return m; };
  const matSteel = std({ color: 0x2c3138, roughness: .32, metalness: .85, envMapIntensity: 1.35 });
  const matDark = std({ color: 0x14171b, roughness: .5, metalness: .6, envMapIntensity: 1.1 });
  const matRubber = std({ color: 0x0e1012, roughness: .95, metalness: .04 });
  const matScope = std({ color: 0x191d21, roughness: .3, metalness: .78, envMapIntensity: 1.3 });
  const matGlass = std({ color: 0x0a1c26, roughness: .05, metalness: .35, emissive: 0x164a60, emissiveIntensity: .35 });
  const matGlove = gloveMat();

  /* —— 涂装贴图:白底 + 紫/品红/青色闪电块 + 深色分缝 + JIMAO 字样 —— */
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 256;
  const cx = cv.getContext('2d');
  cx.fillStyle = '#e9e8ee'; cx.fillRect(0, 0, 1024, 256);
  const blobs = ['#7a35c8', '#a03fd8', '#5b2bb0', '#c74be0', '#3fb6d8', '#e8d24a'];
  for (let i = 0; i < 34; i++) {
    const x = (i * 137.3) % 1024, y = (i * 71.7) % 256, w = 60 + ((i * 29) % 130), h = 16 + ((i * 13) % 44);
    cx.save(); cx.translate(x, y); cx.rotate(-0.55 + ((i * 7) % 10) * 0.05);
    cx.fillStyle = blobs[i % blobs.length]; cx.globalAlpha = .82;
    cx.beginPath(); cx.moveTo(-w / 2, -h / 2); cx.lineTo(w / 2, -h / 2 + 6); cx.lineTo(w / 2 - 26, h / 2); cx.lineTo(-w / 2 + 20, h / 2 - 4); cx.closePath(); cx.fill();
    cx.restore();
  }
  cx.globalAlpha = 1;
  cx.strokeStyle = 'rgba(20,22,28,.55)'; cx.lineWidth = 2;
  for (const x of [150, 420, 700, 900]) { cx.beginPath(); cx.moveTo(x, 0); cx.lineTo(x - 18, 256); cx.stroke(); }
  cx.fillStyle = '#1b1d24'; cx.font = '700 30px "Barlow Condensed", "Microsoft YaHei", sans-serif';
  cx.fillText('JIMAO · 长铳', 470, 60);
  const camo = new THREE.CanvasTexture(cv);
  camo.wrapS = camo.wrapT = THREE.RepeatWrapping;
  camo.repeat.set(1, 1 / .22); camo.offset.set(.534, .13 / .22);
  camo.colorSpace = THREE.SRGBColorSpace; camo.anisotropy = 4;
  const matChassis = std({ color: 0xffffff, map: camo, roughness: .5, metalness: .18, envMapIntensity: 1.15 });

  const add = (m, x, y, z, rx, ry, rz) => { m.position.set(x, y, z); if (rx) m.rotation.x = rx; if (ry) m.rotation.y = ry; if (rz) m.rotation.z = rz; m.castShadow = false; m.receiveShadow = true; m.frustumCulled = false; gunSniper.add(m); return m; };
  const box = (w, h, d, mat, x, y, z, rx, ry, rz) => add(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat), x, y, z, rx, ry, rz);
  const cyl = (rt, rb, len, seg, mat, x, y, z) => add(new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, len, seg), mat), x, y, z, Math.PI / 2);
  const cylX = (rt, rb, len, seg, mat, x, y, z) => add(new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, len, seg), mat), x, y, z, 0, 0, Math.PI / 2);
  const cylY = (rt, rb, len, seg, mat, x, y, z) => add(new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, len, seg), mat), x, y, z);

  // —— 一体式枪托:侧面轮廓(含拇指孔)沿厚度挤出 ——
  const sp = new THREE.Shape();
  const P = [
    [.440, .060], [.452, .030], [.448, -.010], [.380, -.022], [.190, -.022],
    [.120, -.115], [.058, -.128], [.020, -.098], [.004, -.030], [-.060, -.024],
    [-.500, -.026], [-.530, -.008], [-.530, .022], [-.360, .030], [-.120, .030],
    [.060, .030], [.210, .052], [.300, .086], [.410, .086],
  ];
  sp.moveTo(P[0][0], P[0][1]);
  for (let i = 1; i < P.length; i++) sp.lineTo(P[i][0], P[i][1]);
  sp.closePath();
  const hole = new THREE.Path();
  hole.absellipse(.070, -.008, .040, .030, 0, Math.PI * 2);
  sp.holes.push(hole);
  const chassisGeo = new THREE.ExtrudeGeometry(sp, { depth: .050, bevelEnabled: true, bevelSize: .0035, bevelThickness: .0035, bevelSegments: 2, steps: 1 });
  chassisGeo.rotateY(-Math.PI / 2);       // 长度方向转到 -z(负号:否则枪托会翻到枪口端)
  chassisGeo.translate(.025, 0, 0);       // 厚度居中
  add(new THREE.Mesh(chassisGeo, matChassis), 0, 0, 0);
  // 握把防滑纹 + 侧面螺钉
  for (let i = 0; i < 5; i++) box(.004, .006, .026, matDark, .027, -.055 - i * .014, .088, .38);
  for (const [z2, y2] of [[.34, .070], [.16, .018], [-.20, .012], [-.44, .004]]) for (const sx of [-1, 1]) cylX(.005, .005, .006, 8, matSteel, sx * .0265, y2, z2);
  // 黑色托腮板 + 后坐垫 + 托底纹
  box(.044, .020, .150, matRubber, 0, .094, .315);
  box(.030, .026, .050, matDark, 0, .082, .250);
  box(.052, .105, .028, matRubber, 0, .028, .462);
  for (let i = 0; i < 5; i++) box(.054, .006, .006, matRubber, 0, .058 - i * .016, .474);
  cylY(.014, .014, .014, 10, matSteel, 0, -.020, .430);
  // 背带环
  for (const [z2, y2] of [[-.395, -.030], [.395, -.020]]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(.010, .0025, 6, 12), matSteel);
    ring.position.set(0, y2, z2); ring.rotation.y = Math.PI / 2; gunSniper.add(ring);
  }

  // —— 圆柱机匣 + 顶部导轨 + 抛壳口 ——
  cyl(.023, .023, .330, 16, matSteel, 0, .052, .040);
  box(.036, .010, .320, matDark, 0, .078, .040);
  for (let i = 0; i < 12; i++) box(.040, .005, .008, matSteel, 0, .084, .190 - i * .027);
  box(.005, .016, .050, matDark, .0235, .060, .105);
  // 枪机护套(拉栓时跟着后退)
  sniperBolt = new THREE.Group();
  sniperBolt.position.set(0, .052, 0);        // 旋转轴 = 枪管轴线
  {
    const shroud = new THREE.Mesh(new THREE.CylinderGeometry(.0125, .0125, .12, 12), matDark);
    shroud.rotation.x = Math.PI / 2; shroud.position.set(0, .004, .150);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(.008, .008, .066, 8), matSteel);
    stem.rotation.z = Math.PI / 2; stem.position.set(.048, .006, .088);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(.019, 14, 12), matDark);
    knob.position.set(.084, .006, .088);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(.011, .011, .012, 10), matSteel);
    collar.rotation.z = Math.PI / 2; collar.position.set(.020, .006, .088);
    sniperBolt.add(shroud, stem, knob, collar);
  }
  gunSniper.add(sniperBolt);

  // —— 凹槽长枪管 + 方体制退器 ——
  cyl(.0135, .0155, .470, 14, matDark, 0, .052, -.355);
  for (let i = 0; i < 5; i++) cyl(.0168, .0168, .004, 14, matSteel, 0, .052, -.420 - i * .036);
  box(.040, .030, .090, matDark, 0, .052, -.628);
  for (let i = 0; i < 3; i++) {
    box(.044, .012, .012, matSteel, 0, .052, -.602 - i * .022);
  }
  cyl(.017, .017, .012, 12, matSteel, 0, .052, -.676);

  // —— 折叠两脚架 ——
  for (const sx of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(.0065, .0065, .26, 6), matSteel);
    leg.position.set(sx * .022, -.045, -.430); leg.rotation.x = Math.PI / 2 - .12; leg.rotation.z = sx * .10;
    gunSniper.add(leg);
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(.011, .011, .012, 8), matRubber);
    foot.position.set(sx * .032, -.060, -.552); gunSniper.add(foot);
  }
  box(.030, .014, .040, matDark, 0, -.030, -.545);

  // —— 下挂弹匣(独立 group) ——
  sniperMag = new THREE.Group();
  {
    const mb = new THREE.Mesh(new THREE.BoxGeometry(.042, .120, .078), matDark);
    mb.position.y = -.060; mb.rotation.x = .04;
    const mbase = new THREE.Mesh(new THREE.BoxGeometry(.046, .012, .084), matRubber);
    mbase.position.y = -.122; mbase.rotation.x = .04;
    sniperMag.add(mb, mbase);
  }
  sniperMag.position.set(0, -.030, .130);
  sniperMagRest = sniperMag.position.clone();
  gunSniper.add(sniperMag);

  // —— 扳机护圈 + 扳机 ——
  box(.005, .005, .052, matSteel, -.024, -.032, .004);
  box(.005, .005, .052, matSteel, .024, -.032, .004);
  box(.046, .005, .006, matSteel, 0, -.032, -.022);
  box(.006, .022, .005, matDark, 0, -.018, .000, .14);

  // —— 大倍镜:镜座 / 镜筒 / 物镜喇叭口 / 目镜橡胶罩 / 旋钮 / 顶部测距屏 ——
  for (const z2 of [.130, -.060]) {
    box(.032, .046, .026, matDark, 0, .100, z2);
    cylX(.006, .006, .038, 8, matSteel, 0, .112, z2);
  }
  cyl(.0165, .0165, .200, 18, matScope, 0, .130, -.010);   // 中段
  cyl(.0300, .0220, .150, 20, matScope, 0, .130, -.170);   // 物镜喇叭口
  cyl(.0335, .0335, .014, 20, matDark, 0, .130, -.246);
  cyl(.0335, .0335, .070, 20, matScope, 0, .130, -.290);   // 遮阳罩
  cyl(.0195, .0230, .110, 20, matScope, 0, .130, .120);    // 目镜段
  cyl(.0275, .0275, .034, 20, matRubber, 0, .130, .192);   // 目镜橡胶罩
  for (const z2 of [-.088, .062]) cyl(.0255, .0255, .012, 18, matSteel, 0, .130, z2);
  cylY(.0195, .0195, .022, 16, matDark, 0, .158, -.010);    // 俯仰旋钮
  cylY(.0205, .0205, .008, 16, matSteel, 0, .172, -.010);
  cylX(.0155, .0155, .020, 14, matDark, .030, .130, -.010); // 风偏旋钮
  cylX(.0165, .0165, .006, 14, matSteel, .042, .130, -.010);
  const front = new THREE.Mesh(new THREE.CircleGeometry(.0295, 24), matGlass);
  front.position.set(0, .130, -.3255); front.rotation.y = Math.PI; gunSniper.add(front);
  const rear = new THREE.Mesh(new THREE.CircleGeometry(.0225, 24), matGlass);
  rear.position.set(0, .130, .2095); gunSniper.add(rear);
  // 测距液晶屏:镜筒顶上的一块小屏
  const lcdCv = document.createElement('canvas'); lcdCv.width = 256; lcdCv.height = 128;
  sniperLcdCtx = lcdCv.getContext('2d');
  sniperLcdTex = new THREE.CanvasTexture(lcdCv);
  sniperLcdTex.colorSpace = THREE.SRGBColorSpace;
  box(.064, .050, .022, matDark, 0, .176, .070, -.32);
  sniperLcdMesh = new THREE.Mesh(new THREE.PlaneGeometry(.056, .040), new THREE.MeshBasicMaterial({ map: sniperLcdTex, fog: false }));
  sniperLcdMesh.position.set(0, .178, .0815); sniperLcdMesh.rotation.x = -.32;
  gunSniper.add(sniperLcdMesh);
  drawSniperLcd(null);

  // —— 侧挂激光模块(挂左侧,第一人称看得见) + 绿色激光线 ——
  box(.022, .022, .050, matDark, -.0335, .028, -.230);
  {
    const win = new THREE.Mesh(new THREE.CircleGeometry(.007, 10), new THREE.MeshBasicMaterial({ color: 0x38ff6a, fog: false }));
    win.rotation.y = -Math.PI / 2; win.position.set(-.0448, .028, -.246); gunSniper.add(win);
  }

  // —— 双手:复用步枪的 SLGUN 手套(手指 / 袖口 / 缝线) ——
  const quat = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
  const localDir = (q, v, mirror) => {
    const o = new THREE.Vector3(v[0], v[1], v[2]).normalize().applyQuaternion(q.clone().invert());
    if (mirror) o.x *= -1;
    return [o.x, o.y, o.z];
  };
  const handMesh = geo => { const m = new THREE.Mesh(geo, matGlove); m.castShadow = false; m.receiveShadow = true; m.frustumCulled = false; return m; };
  const pivot = new THREE.Vector3(0, -.015, -.055);
  const pose = (q, p) => ({ q: q.clone(), p: new THREE.Vector3(p[0], p[1], p[2]).sub(pivot.clone().applyQuaternion(q)) });
  const shift = (P0, dx, dy, dz, altQ) => ({ q: altQ ? altQ.clone() : P0.q.clone(), p: P0.p.clone().add(new THREE.Vector3(dx, dy, dz)) });

  // 左手:腰射托护木
  const qL = quat(0, 0, Math.PI / 2).multiply(quat(.06, 0, 0));
  const handL = SLGUN.hands({
    mirror: true,
    fingers: [[1.27, 1.42, .75, .02], [1.3, 1.45, .75, 0], [1.3, 1.45, .75, -.02], [1.33, 1.45, .75, -.05]],
    thumb: [localDir(qL, [0, .25, -.97], true), localDir(qL, [.05, .1, -.99], true), localDir(qL, [0, 0, -1], true)],
    forearm: localDir(qL, [-.5, -.35, .79], true), sleeve: .34,
  });
  sniperHand = new THREE.Group();
  sniperHand.add(handMesh(handL.fabric));
  gunSniper.add(sniperHand);
  const qMag = quat(0, 0, Math.PI / 2).multiply(quat(.12, 0, 0));
  const lRest = pose(qL, [-.012, -.052, -.270]);
  const lAtMag = pose(qMag, [-.0135, -.135, .128]);
  snL = {
    rest: lRest,
    atMag: lAtMag,
    low: shift(lAtMag, -.03, -.03, .01),
    fetch: shift(lAtMag, -.08, -.32, .16, qMag.clone().multiply(quat(-.5, 0, .25))),
    tap: shift(lAtMag, 0, -.02, .004),
  };
  sniperHand.position.copy(snL.rest.p);
  sniperHand.quaternion.copy(snL.rest.q);

  // 右手:平时在画外右下,拉栓时伸到拉栓柄
  const qR = quat(-.5, 0, -.9);
  const handR = SLGUN.hands({
    mirror: false,
    fingers: [[.9, 1.35, .8, 0], [.62, 1.72, .8, 0], [.68, 1.7, .8, -.03], [.74, 1.66, .8, -.09]],
    thumb: [localDir(qR, [-.85, .05, -.5]), localDir(qR, [-.6, -.05, -.8]), localDir(qR, [-.05, -.2, -.97])],
    forearm: localDir(qR, [.62, -.5, .6]), sleeve: .34,
  });
  sniperHandR = new THREE.Group();
  sniperHandR.add(handMesh(handR.fabric));
  gunSniper.add(sniperHandR);
  const rAtBolt = pose(qR, [.094, .060, .092]);   // 掌心压在拉栓球头上
  snR = {
    out: shift(rAtBolt, .30, -.22, .20),
    atBolt: rAtBolt,
    back: shift(rAtBolt, 0, 0, .135),
  };
  sniperHandR.position.copy(snR.out.p);
  sniperHandR.quaternion.copy(snR.out.q);

  // —— 弹壳(拉栓时抛出):挂在场景里做自由落体 ——
  sniperShell = new THREE.Mesh(new THREE.CylinderGeometry(.0055, .0062, .052, 8),
    std({ color: 0xd8b256, roughness: .26, metalness: .9, envMapIntensity: 1.6, emissive: 0x3a2a08, emissiveIntensity: .8 }));
  sniperShell.visible = false; sniperShell.castShadow = false;
  scene.add(sniperShell);

  // —— 枪口锚点 / 枪口焰 ——
  muzzle3 = new THREE.Object3D(); muzzle3.position.set(0, .052, -.690); gunSniper.add(muzzle3);
  muzzleFlash3 = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTex, color: 0xffd8a8, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  muzzleFlash3.scale.set(.34, .34, 1); muzzleFlash3.visible = false;
  muzzle3.add(muzzleFlash3);

  gunSniper.traverse(o => { o.castShadow = false; o.receiveShadow = true; if (o.material && o.material.isMeshStandardMaterial) o.material.fog = false; });
  gunSniper.position.set(.16, -.16, -.40);
  gunSniper.visible = false;
  viewModelLayer(gunSniper);
  viewRig.add(gunSniper);
}

/* 测距屏:显示准星附近最近敌人的距离(没有目标时显示 ---) */
function drawSniperLcd(dist) {
  const g = sniperLcdCtx; if (!g) return;
  const W = 256, H = 128;
  const grd = g.createLinearGradient(0, 0, 0, H);
  grd.addColorStop(0, '#2f6fd0'); grd.addColorStop(1, '#143a86');
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(210,235,255,.55)'; g.lineWidth = 2; g.strokeRect(6, 6, W - 12, H - 12);
  g.fillStyle = '#d6ecff';
  g.font = '700 54px "Barlow Condensed", Consolas, monospace';
  g.textAlign = 'right'; g.textBaseline = 'middle';
  g.fillText(dist == null ? '----' : String(Math.round(dist)).padStart(4, '0'), W - 46, 68);
  g.font = '700 30px "Barlow Condensed", Consolas, monospace';
  g.fillText('M', W - 16, 76);
  g.textAlign = 'left'; g.font = '600 18px "Barlow Condensed", Consolas, monospace';
  g.fillText('RNG', 16, 30);
  sniperLcdTex.needsUpdate = true;
}

function ejectSniperShell() {
  if (!sniperShell || !gunSniper) return;
  gunSniper.updateMatrixWorld();
  sniperShell.position.set(.030, .066, .100);       // 抛壳口
  gunSniper.localToWorld(sniperShell.position);
  /* 相对相机抛壳:朝画面上方偏左飞出去(枪身此时是左倾的,弹壳走枪身上方,
     不会被枪挡住),再靠重力落下 */
  const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  const camLeft = new THREE.Vector3(-1, 0, 0).applyQuaternion(camera.quaternion);
  const camFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  shellVel.copy(camUp).multiplyScalar(1.55).addScaledVector(camLeft, 1.05).addScaledVector(camFwd, .18);
  shellLife = 1.4;
  shellSpin = rand(14, 24);
  sniperShell.visible = true;
}

/* 关键帧插值:[t, pose] 列表,按时间取当前段并用 ss 平滑 */
const _snq = new THREE.Quaternion(), _snp = new THREE.Vector3();
function snTrack(KF, t) {
  let i = 0;
  while (i < KF.length - 2 && t > KF[i + 1][0]) i++;
  const A = KF[i], B = KF[i + 1];
  const k = ss(0, 1, (t - A[0]) / Math.max(1e-4, B[0] - A[0]));
  _snp.lerpVectors(A[1].p, B[1].p, k);
  _snq.slerpQuaternions(A[1].q, B[1].q, k);
  return k;
}

/* 长铳全部动作编排:换弹(翻枪 → 左手换匣 → 回腰射 → 右手拉栓)与每发后的栓动 */
function updateSniperAnim(dt) {
  SN_POSE.p[0] = SN_POSE.p[1] = SN_POSE.p[2] = 0;
  SN_POSE.r[0] = SN_POSE.r[1] = SN_POSE.r[2] = 0;
  if (!gunSniper || !snL || !snR) return;

  // 测距屏刷新
  sniperLcdT -= dt;
  if (sniperLcdT <= 0) {
    sniperLcdT = .4;
    let best = null, bestA = .985;
    for (const e of enemies) {
      if (e.dead || !e.pos) continue;
      _v1.set(e.pos.x, e.pos.y + 1.2, e.pos.z).sub(camera.position);
      const d = _v1.length(); if (d < 1) continue;
      const a = _v1.normalize().dot(camera.getWorldDirection(_v2));
      if (a > bestA) { bestA = a; best = d; }
    }
    drawSniperLcd(best);
  }

  if (reloading) {
    /* —— 换弹:照《三角洲行动》AWM 的三段式 —— */
    const t = reloadT;
    if (!snSnd.wasReloading) { snSnd.magOut = snSnd.magIn = snSnd.boltOpen = snSnd.boltClose = false; }
    snSnd.wasReloading = true;
    // ① 枪身整体左翻(镜筒顶上的测距屏转过来对着镜头),弹匣在左下露出
    const wIn = ss(0, 1, t / .34), wOut = 1 - ss(0, 1, (t - 1.58) / .38);
    const w = Math.min(wIn, wOut);
    SN_POSE.p[0] = -.185 * w; SN_POSE.p[1] = .115 * w; SN_POSE.p[2] = .020 * w;
    SN_POSE.r[0] = .34 * w; SN_POSE.r[1] = -.42 * w; SN_POSE.r[2] = 1.22 * w;
    // 换弹音:每个动作一次,采样没加载好就退回合成音
    if (!snSnd.magOut && t >= .40) { snSnd.magOut = true; AudioFX.bolt(false); }   // 拔匣:合成金属咔哒
    if (!snSnd.magIn && t >= 1.22) { snSnd.magIn = true; AudioFX.bolt(true); }     // 推匣到位
    if (!snSnd.boltOpen && t >= 2.06) { snSnd.boltOpen = true; if (!AudioFX.sample('awm-bolt-open', { gain: 1 })) AudioFX.bolt(false); }
    if (!snSnd.boltClose && t >= 2.70) { snSnd.boltClose = true; if (!AudioFX.sample('awm-bolt-close', { gain: 1 })) AudioFX.bolt(true); }
    // ② 弹匣:0.40 拔出 → 0.62 掉落 → 1.05 带新匣上来 → 1.30 到位
    let my = 0, mVis = true;
    if (t > .40 && t < .62) my = -(t - .40) / .22 * .26;
    else if (t >= .62 && t < 1.05) { mVis = false; my = -.26; }
    else if (t >= 1.05 && t < 1.30) my = -(1 - (t - 1.05) / .25) * .26;
    sniperMag.position.copy(sniperMagRest); sniperMag.position.y += my;
    sniperMag.visible = mVis;
    // ③ 左手:到弹匣 → 拔出 → 取新匣 → 推回 → 回护木
    snTrack([
      [0, snL.rest], [.34, snL.rest], [.42, snL.atMag], [.50, snL.atMag], [.62, snL.low],
      [.84, snL.fetch], [.98, snL.fetch], [1.24, snL.atMag], [1.34, snL.tap], [1.40, snL.atMag],
      [1.52, snL.low], [1.90, snL.rest], [99, snL.rest],
    ], t);
    sniperHand.position.copy(_snp); sniperHand.quaternion.copy(_snq);
    // ④ 右手:从右侧伸进来拉栓(2.02 握住 → 2.22 拉到底 → 2.52 推回 → 2.80 撤出)
    snTrack([
      [0, snR.out], [1.86, snR.out], [2.06, snR.atBolt], [2.26, snR.back], [2.50, snR.back],
      [2.70, snR.atBolt], [2.98, snR.out], [99, snR.out],
    ], t);
    sniperHandR.position.copy(_snp); sniperHandR.quaternion.copy(_snq);
    const bp = t > 2.06 && t < 2.70 ? (t < 2.26 ? (t - 2.06) / .20 : t < 2.50 ? 1 : 1 - (t - 2.50) / .20) : 0;
    sniperBolt.position.z = bp * .135; sniperBolt.rotation.z = bp * 1.30;
    // 拉栓时枪身再往左压一点,方便右手够到
    SN_POSE.r[2] += bp * .12;
    sniperTilt = 0;
  } else {
    /* —— 每发后的栓动:枪身左倾 + 右手伸进来拉栓 + 抛壳 —— */
    snSnd.wasReloading = false;
    sniperCycle += dt;
    const cy = clamp(sniperCycle / 0.80, 0, 1);
    let pull = 0;
    if (cy < .28) pull = cy / .28;
    else if (cy < .70) pull = 1;
    else pull = Math.max(0, 1 - (cy - .70) / .30);
    sniperBolt.position.z = pull * .135;
    sniperBolt.rotation.z = pull * 1.30;
    if (!sniperSndClosed && cy >= .70) { sniperSndClosed = true; if (!AudioFX.sample('awm-bolt-close', { gain: 1 })) AudioFX.bolt(true); }
    if (!snSnd.boltOpen && cy >= .10) { snSnd.boltOpen = true; if (!AudioFX.sample('awm-bolt-open', { gain: 1 })) AudioFX.bolt(false); }
    if (!shellEjected && cy >= .34) { shellEjected = true; ejectSniperShell(); }
    sniperTilt = pull * .52;
    if (sniperCycle < .80) {
      snTrack([
        [0, snR.out], [.10, snR.atBolt], [.22, snR.back], [.56, snR.back],
        [.68, snR.atBolt], [.80, snR.out], [99, snR.out],
      ], sniperCycle);
      sniperHandR.position.copy(_snp); sniperHandR.quaternion.copy(_snq);
    } else {
      sniperHandR.position.copy(snR.out.p); sniperHandR.quaternion.copy(snR.out.q);
    }
    sniperMag.position.copy(sniperMagRest); sniperMag.visible = true;
    sniperHand.position.copy(snL.rest.p); sniperHand.quaternion.copy(snL.rest.q);
  }
  // 弹壳物理
  if (shellLife > 0 && sniperShell) {
    shellLife -= dt;
    shellVel.y -= 6.4 * dt;
    sniperShell.position.addScaledVector(shellVel, dt);
    sniperShell.rotation.x += shellSpin * dt;
    sniperShell.rotation.z += shellSpin * .35 * dt;
    if (shellLife <= 0) sniperShell.visible = false;
  }
}

function buildPistol() {
  gunPistol = new THREE.Group();
  /* 「几猫短刃」= 照原版 PAC-9 的拆件思路拼的战术手枪:
     套筒(前后防滑纹/顶部开槽/抛壳口) + 聚合物框架 + 斜握把(横纹/弹匣底板) +
     扳机护圈 + 准星照门 + 下挂灯 */
  const matSlide = new THREE.MeshStandardMaterial({ color: 0x4a525c, roughness: .34, metalness: .72, envMapIntensity: 1.2 });
  const matFrame = new THREE.MeshStandardMaterial({ color: 0x2b3138, roughness: .5, metalness: .38, envMapIntensity: 1.1 });
  const matGrip = new THREE.MeshStandardMaterial({ color: 0x1a1e23, roughness: .86, metalness: .06 });
  const matDark2 = new THREE.MeshStandardMaterial({ color: 0x0d1013, roughness: .6, metalness: .5 });
  const matGlow = new THREE.MeshStandardMaterial({ color: 0x0a2229, emissive: 0x37e2ff, emissiveIntensity: 1.5, roughness: .4 });
  const mk = (w, h, d, mat, x, y, z, rx = 0) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.rotation.x = rx;
    m.userData.jmBody = true;
    gunPistol.add(m); return m;
  };
  // —— 套筒 ——
  mk(.052, .042, .195, matSlide, 0, .014, -.175);          // 主体
  mk(.046, .033, .024, matSlide, 0, .014, -.284);          // 前端收窄
  for (let i = 0; i < 5; i++) mk(.054, .028, .0035, matDark2, 0, .014, -.098 - i * .0085);   // 后防滑纹
  for (let i = 0; i < 4; i++) mk(.054, .026, .0035, matDark2, 0, .014, -.238 - i * .0085);   // 前防滑纹
  mk(.017, .004, .085, matDark2, 0, .0355, -.19);          // 顶部开槽
  mk(.005, .015, .048, matDark2, .0255, .021, -.128);      // 抛壳口
  // —— 框架 / 护圈 / 扳机 ——
  mk(.048, .026, .155, matFrame, 0, -.012, -.17);
  mk(.005, .005, .052, matFrame, -.0205, -.050, -.108);    // 护圈左
  mk(.005, .005, .052, matFrame, .0205, -.050, -.108);     // 护圈右
  mk(.046, .005, .006, matFrame, 0, -.050, -.082);         // 护圈前闭口
  mk(.0075, .026, .0055, matDark2, 0, -.036, -.106, .12);  // 扳机
  // —— 握把(后倾 12°) + 握把纹 + 弹匣底板 ——
  const GA = .21;
  mk(.046, .112, .058, matGrip, 0, -.077, -.052, GA);
  for (let i = 0; i < 5; i++) mk(.0475, .0055, .049, matDark2, 0, -.048 - i * .018, -.050 + i * .0042, GA);
  mk(.050, .011, .060, matDark2, 0, -.137, -.036, GA);
  // —— 准星 / 照门 ——
  mk(.0045, .009, .006, matDark2, 0, .0385, -.268);
  for (const sx of [-1, 1]) mk(.0045, .010, .006, matDark2, sx * .0115, .0385, -.086);
  // —— 枪管口 ——
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(.0105, .0105, .022, 10), matDark2);
  ring.rotation.x = Math.PI / 2; ring.position.set(0, .014, -.293); ring.userData.jmBody = true;
  gunPistol.add(ring);
  // —— 下挂战术灯 ——
  mk(.030, .017, .048, matDark2, 0, -.030, -.225);
  mk(.012, .012, .004, matGlow, 0, -.030, -.2505);
  // 侧面铭牌
  plateP = new THREE.Mesh(new THREE.PlaneGeometry(.085, .020),
    new THREE.MeshStandardMaterial({ map: texGunPlate('几猫短刃', 'JIMAO POCKET ARMS', 'CAL 9×19   SN JM-00227', '几猫突击队制式'), roughness: .45, metalness: .55 }));
  plateP.position.set(-.0272, .012, -.165); plateP.rotation.y = -Math.PI / 2;
  gunPistol.add(plateP);
  // 双手:和步枪/长铳同一套 SLGUN 手套(带手指、袖口、缝线),右手握把、左手托握
  const matGlove = gloveMat();
  const quat = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
  const localDir = (q, v, mirror) => {
    const o = new THREE.Vector3(v[0], v[1], v[2]).normalize().applyQuaternion(q.clone().invert());
    if (mirror) o.x *= -1;
    return [o.x, o.y, o.z];
  };
  const handMesh = geo => { const m = new THREE.Mesh(geo, matGlove); m.castShadow = false; m.receiveShadow = true; m.frustumCulled = false; return m; };
  const pivot = new THREE.Vector3(0, -.015, -.055);
  const place = (grp, q, p) => { grp.quaternion.copy(q); grp.position.copy(new THREE.Vector3(p[0], p[1], p[2]).sub(pivot.clone().applyQuaternion(q))); };
  /* 右手:用和步枪/长铳左手同一套朝向(手背 + 袖口朝向镜头),否则掌心会正对镜头,
     看起来像另一只手 */
  const qR = quat(0, 0, -Math.PI / 2).multiply(quat(.06, 0, 0));
  const handR = SLGUN.hands({
    mirror: false,
    fingers: [[1.27, 1.42, .75, .02], [1.3, 1.45, .75, 0], [1.3, 1.45, .75, -.02], [1.33, 1.45, .75, -.05]],
    thumb: [localDir(qR, [0, .25, -.97]), localDir(qR, [.05, .1, -.99]), localDir(qR, [0, 0, -1])],
    forearm: localDir(qR, [.5, -.35, .79]), sleeve: .34,
  });
  handPistol = new THREE.Group();
  handPistol.add(handMesh(handR.fabric));
  place(handPistol, qR, [.018, -.072, -.052]);    // 握把:实测在 z≈-0.05、y -0.05~-0.14
  gunPistol.add(handPistol);
  const qL = quat(0, 0, Math.PI / 2).multiply(quat(.06, 0, 0));
  const handL = SLGUN.hands({
    mirror: true,
    fingers: [[1.27, 1.42, .75, .02], [1.3, 1.45, .75, 0], [1.3, 1.45, .75, -.02], [1.33, 1.45, .75, -.05]],
    thumb: [localDir(qL, [0, .25, -.97], true), localDir(qL, [.05, .1, -.99], true), localDir(qL, [0, 0, -1], true)],
    forearm: localDir(qL, [-.5, -.35, .79], true), sleeve: .34,
  });
  forePistol = new THREE.Group();
  forePistol.add(handMesh(handL.fabric));
  place(forePistol, qL, [-.030, -.118, -.036]);   // 左手从左下托住握把
  gunPistol.add(forePistol);
  muzzle2 = new THREE.Object3D(); muzzle2.position.set(0, .014, -.30); gunPistol.add(muzzle2);
  muzzleFlash2 = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTex, color: 0xffd090, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  muzzleFlash2.scale.set(.2, .2, 1); muzzleFlash2.visible = false;
  muzzle2.add(muzzleFlash2);
  gunPistol.traverse(o => { o.castShadow = false; o.receiveShadow = true; if (o.material) o.material.fog = false; });
  gunPistol.position.set(.2, -.23, -.42);
  gunPistol.visible = false;
  viewModelLayer(gunPistol);
  viewRig.add(gunPistol);
}

/* —— CC0 枪模融合:Quaternius「Low Poly Animated Guns」(opengameart.org, 公有领域) ——
   Pistol → 几猫短刃(副武器)。程序化手枪保留为加载失败兜底;加载成功后仅替换枪身网格,
   枪口锚点 / 铭牌 / 手重接到模型上,后坐 / ADS / 换弹逻辑零改动。
   (步枪已换成原版 PAC-9 的整机移植,见 SLGUN;jm-rifle.glb 不再加载) */
const GUN_MODEL_BASE = '/images/jimao/';
function prepModelMat(root) {
  root.traverse(o => {
    if (o.isMesh) {
      o.castShadow = false; o.receiveShadow = true;
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      ms.forEach(m => {
        m.fog = false;
        // 原版 gunmetal / anodized_black 的做法:高金属度 + 极暗基色 → 反射率只有几个百分点,
        // 朝着亮天空也不会泛白;形体靠专属补光(viewKey)的高光与雨珠来读
        if (m.roughness !== undefined) { m.roughness = .52; m.metalness = .78; }
        if (m.color) m.color.setRGB(.05, .056, .082);
        if (m.envMapIntensity !== undefined) m.envMapIntensity = 1.0;
        if (m.isMeshStandardMaterial) slAddFx(m, [0, .75, .6, .5]);   // 原版 gunmetal 的湿参数:不暗化、变滑、雨珠
      });
    }
  });
}
function clearBody(g) {
  for (let i = g.children.length - 1; i >= 0; i--) {
    const c = g.children[i];
    if (c.userData && c.userData.jmBody) g.remove(c);
  }
}
function dressPistol(gltf) {
  clearBody(gunPistol);
  const model = gltf.scene;
  prepModelMat(model);
  /* 顶点投影标定:rotY +π/2 时投影宽高比 0.76(枪口指向屏幕内,正确朝向);
     ADS 枪口尖端 ≈ 屏幕中心,枪身坠于下方 */
  model.scale.setScalar(.042);
  model.rotation.y = Math.PI / 2;          // X 长轴 → -Z(枪口向前)
  model.position.set(.184, -.01, -.058);   // 腰射姿态
  gunPistol.add(model);
  gunPistol.userData.jmModel = model;
  muzzle2.position.set(.071, -.013, -.377); // 枪口锚点 → 模型枪口尖端(标定值)
  plateP.position.set(.1418, .05, -.05);   // 铭牌贴套筒左侧(顶点投影标定)
  plateP.rotation.y = -Math.PI / 2;
  plateP.scale.setScalar(1.3);
  // 手套已经按握把位置摆好,这里不再挪动
  viewModelLayer(gunPistol);
}
function loadGunModels() {
  // 两把枪都改成了程序化建模(步枪 = 原版 PAC-9 移植,手枪 = 上面那把战术手枪),
  // CC0 低模型与场景风格不统一,不再加载
}

function shoot() {
  if (reloading || player.dead || sprintT > .45) return;   // 冲刺中枪口朝下,不能开火(原版同条件)
  const now = game.elapsed;
  if (game.mag <= 0) {
    if (!dryPlayed) { AudioFX.dry(); dryPlayed = true; }
    if (game.reserve > 0) autoReloadT = 0; // 触发空仓自动换弹
    if (!game.tipReload) {
      game.tipReload = true;
      showTip(IS_TOUCH ? '弹匣打空了——点「换弹」按钮' : '弹匣打空了——按 R 换弹', 3.2);
    }
    return;
  }
  const W = WEAPONS[curWeapon];
  // now < lastShot 说明时钟被重置过(重开局/暂停恢复),这时不该用差值锁死射速
  if (now >= lastShot && now - lastShot < W.rof) return;
  lastShot = now;
  game.mag--; game.shots++;
  dryPlayed = false;
  // 散布
  /* 散布:锥形(角度随机 + 半径按 sqrt 分布)。
     静止时基础散布压到几乎为零——准星压在敌人身上就该命中(50m 处不到 5cm 偏移);
     真正让子弹飘的是玩家移动和连射累积的后坐力,这两项保留 */
  const spread = lerp(.0009, .0003, adsT) + player.moveFactor * lerp(.014, .007, adsT) + recoilHeat * .020;
  spreadVis = spread;
  camera.getWorldDirection(_v1);
  _sv1.set(0, 1, 0);
  _sv2.crossVectors(_v1, _sv1);
  if (_sv2.lengthSq() < 1e-8) _sv2.set(1, 0, 0); else _sv2.normalize();
  _sv1.crossVectors(_sv2, _v1).normalize();
  {
    const ang = rand(0, Math.PI * 2), rad = Math.tan(spread) * Math.sqrt(Math.random());
    _v1.addScaledVector(_sv2, Math.cos(ang) * rad).addScaledVector(_sv1, Math.sin(ang) * rad).normalize();
  }
  _v2.set(camera.position.x, camera.position.y - .02, camera.position.z);
  raycaster.set(_v2, _v1);
  const hits = raycaster.intersectObjects([worldGroup, enemyRoot], true);
  const isSniperShot = curWeapon === 'sniper';
  const mz = curWeapon === 'rifle' ? muzzle : isSniperShot ? (muzzle3 || muzzle) : muzzle2;
  mz.getWorldPosition(_v3);
  let tracerEnd = null, hitEnemy = false;
  for (const h of hits) {
    if (h.object.isSprite) continue;   // 雾片 / 交战标记 / 火花等 Sprite 不是实体,不该挡子弹
    const ud = h.object.userData;
    if (ud && ud.enemy && !ud.enemy.dead) {
      game.hits++;
      hitEnemy = true;
      tracerEnd = h.point;
      const killed = ud.enemy.damage(W.dmg, ud.part, h.point);
      if (!killed) { AudioFX.tick(false); showHitmark(false); }
      break;
    }
    if (h.distance > .8) {
      spawnDecal(h);
      spawnSparks(h.point, 3, 0xffa050);
      tracerEnd = h.point;
      break;
    }
  }
  /* 贴身兜底:极近距离时相机可能已经进入敌人的命中盒内部(或射线从模型缝隙穿过),
     单靠几何求交会打空。这里对 2.8m 内、准星大致对着(约 44° 内)的敌人直接判定命中 */
  if (!hitEnemy) {
    let best = null, bestD = 2.8;
    for (const e of enemies) {
      if (e.dead || !e.group || !e.pos) continue;
      const ex = e.pos.x - camera.position.x, ez = e.pos.z - camera.position.z;
      const hd = Math.hypot(ex, ez);
      if (hd >= bestD) continue;
      _sv1.set(ex, 1.2 - camera.position.y, ez);
      if (_sv1.lengthSq() < 1e-6) continue;
      _sv1.normalize();
      if (_sv1.dot(_v1) < .94) continue;   // 约 20° 内算对着(再宽会误伤侧面敌人)
      best = e; bestD = hd;
    }
    if (best) {
      game.hits++;
      hitEnemy = true;
      const hp = new THREE.Vector3(best.pos.x, 1.2, best.pos.z);
      tracerEnd = hp;
      const killed = best.damage(W.dmg, 'body', hp);
      if (!killed) { AudioFX.tick(false); showHitmark(false); }
      spawnSparks(hp, 2, 0xffa050);
    }
  }
  if (tracerEnd && tracerEnd.distanceTo(_v3) > .3) spawnTracer(_v3, tracerEnd, 0xffd2a8);
  // 后坐
  if (isSniperShot) {
    // 栓动狙击:后坐更重(枪身后坐 + 镜头上跳明显),并进入拉栓周期
    recoilHeat = Math.min(1, recoilHeat + .38);
    recoilPitch += .034 + rand(0, .006);
    gunKick = 1.75;
    sniperCycle = 0; sniperSndClosed = false; shellEjected = false; snSnd.boltOpen = false;
    AudioFX.bolt(false);
  } else {
    recoilHeat = Math.min(1, recoilHeat + .11);
    recoilPitch += .011 + rand(0, .004);
    gunKick = 1;
  }
  // 枪口焰:步枪 = 原版 PAC-9 的着色器焰(每发换种子 / 喷流,开镜时缩小),枪机同时开始往返,打空则挂机
  if (curWeapon === 'rifle') {
    flashT = flashDur = .045 + rand(0, .02);
    boltT = 0;
    if (game.mag <= 0) boltLocked = true;
    flashGroup.visible = true;
    flashCore.material.rotation = rand(0, 6.28);
    flashGlow.material.rotation = rand(0, 6.28);
    const fsc = rand(.85, 1.2) * lerp(1, .62, adsT);
    flashCore.scale.setScalar(.11 * fsc);
    flashGlow.scale.setScalar(.30 * fsc * rand(.9, 1.15));
  } else if (isSniperShot) {
    muzzleFlash3.visible = true;
    muzzleFlash3.material.rotation = rand(0, 6.3);
    muzzleFlash3.scale.setScalar(rand(.26, .36));
    sniperFlashT = .05;
  } else {
    muzzleFlash2.visible = true;
    muzzleFlash2.material.rotation = rand(0, 6.3);
    muzzleFlash2.scale.setScalar(rand(.2, .3));
  }
  muzzleLight.intensity = 30;
  spawnCasing();
  if (curWeapon === 'rifle') AudioFX.shot();
  else if (curWeapon === 'sniper') { if (!AudioFX.sample('awm-shot', { gain: 1 })) AudioFX.shotSniper(); }
  else AudioFX.shotPistol();
  // 枪声惊动周围敌人
  for (const e of enemies) {
    if (!e.dead && e.pos.distanceTo(player.pos) < 45) e.hearNoise(player.pos);
  }
  updateAmmoHUD();
}

function startReload() {
  const W = WEAPONS[curWeapon];
  if (reloading || switchT >= 0 || game.mag >= W.magSize || game.reserve <= 0 || player.dead) return;
  reloading = true; reloadT = 0; if (curWeapon === 'sniper') sniperCycle = 9;
  // 步枪沿用原版编排:战术换弹 2.02s、空仓 2.66s(多一段拉机柄),弹匣入井的 1.345s 补弹;其他武器在结束前 0.55s 补弹
  reloadEmpty = curWeapon === 'rifle' && game.mag <= 0;
  reloadDur = reloadEmpty ? 2.66 : W.rld;
  // 长铳的弹匣在 0.86 处才回位,补弹要排在它之后
  reloadFill = curWeapon === 'rifle' ? 1.345 : curWeapon === 'sniper' ? reloadDur * .88 : reloadDur - .55;
  AudioFX.reload();
}
function finishReloadStep() {
  const W = WEAPONS[curWeapon];
  const need = W.magSize - game.mag;
  const take = Math.min(need, game.reserve);
  game.mag += take; game.reserve -= take;
  if (!reloadEmpty) boltLocked = false;   // 满匣入井,枪机复位;空仓则等左手拉机柄
  updateAmmoHUD();
}
function switchWeapon(w) {
  if (w === curWeapon || switchT >= 0) return;
  const cur = WEAPONS[curWeapon];
  cur.mag = game.mag; cur.reserve = game.reserve;      // 存回当前
  reloading = false; reloadT = 0;
  curWeapon = w;
  game.mag = WEAPONS[w].mag; game.reserve = WEAPONS[w].reserve; // 载入目标
  firing = false; touchFire = false;                   // 切枪期间禁止幻影开火
  gun.visible = w === 'rifle';
  if (gunPistol) gunPistol.visible = w === 'pistol';
  if (gunSniper) gunSniper.visible = w === 'sniper';
  const host = w === 'rifle' ? gun : w === 'sniper' ? (gunSniper || gun) : gunPistol;
  host.add(muzzleLight);  // 枪口灯跟随武器
  muzzleLight.position.set(0, .05, w === 'rifle' ? -.25 : w === 'sniper' ? -.5 : -.7);
  // 枪口灯只照世界;手枪另外照一层枪身,步枪/狙击不开
  if (w === 'pistol') muzzleLight.layers.enable(1); else muzzleLight.layers.disable(1);
  switchT = 0; adsT = 0; dryPlayed = false; autoReloadT = -1;
  updateAmmoHUD();
  AudioFX.ui();
}

function playerDamage(d, srcPos) {
  if (player.dead || phase.cur !== 'playing') return;
  game.hp -= d;
  game.lastHurt = game.elapsed;
  AudioFX.hurt();
  showDamageArc(srcPos); // Saltline 融合:弧线指向火力来源
  updateHealthHUD();
  if (game.hp <= 0) {
    game.hp = 0;
    player.dead = true;
    lose(LOSE_DEATH_TEXT);
  }
}

/* 碰撞:点是否落在(按半径膨胀的)碰撞盒内 */
function hitCollider(px, pz, r) {
  for (const b of colliders) {
    if (px > b.x0 - r && px < b.x1 + r && pz > b.z0 - r && pz < b.z1 + r) return true;
  }
  return false;
}
function slideMove(pos, dx, dz, r) {
  if (!hitCollider(pos.x + dx, pos.z, r)) pos.x += dx;
  if (!hitCollider(pos.x, pos.z + dz, r)) pos.z += dz;
  pos.x = clamp(pos.x, -76.5, 76.5);
  pos.z = clamp(pos.z, -82, 64.5);
}

function updatePlayer(dt) {
  // 输入方向
  let ix = 0, iz = 0;
  if (!IS_TOUCH) {
    if (keys.KeyW) iz -= 1;
    if (keys.KeyS) iz += 1;
    if (keys.KeyA) ix -= 1;
    if (keys.KeyD) ix += 1;
  } else { ix = stickVec.x; iz = stickVec.y; }
  const imLen = Math.hypot(ix, iz);
  if (imLen > 1) { ix /= imLen; iz /= imLen; }
  player.crouch = !!(keys.KeyC || touchCrouch);
  // 瞄准不再受移动限制(移动时精度下降,但可以边走边瞄)
  // 长铳:开火后进入拉栓周期,这期间强制退出镜内视野,拉完才能重新开镜
  const wantADS = (adsHold || touchAds) && !reloading && !(curWeapon === 'sniper' && sniperCycle < .90);
  adsT = clamp(adsT + (wantADS ? 1 : -1) * dt * 6.5, 0, 1);
  const sprintKey = !!(keys.ShiftLeft || keys.ShiftRight);
  const sprinting = sprintKey && iz < -.3 && !player.crouch && adsT < .4 && !reloading && imLen > .2;
  player.sprinting = sprinting;
  const speed = player.crouch ? 2.7 : sprinting ? 8.2 : lerp(5.4, 3.6, adsT);
  // 世界方向(forward = (-sinYaw, -cosYaw),right = (cosYaw, -sinYaw))
  const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  const dirX = (-sy) * (-iz) + cy * ix;
  const dirZ = (-cy) * (-iz) + (-sy) * ix;
  player.moveFactor = lerp(player.moveFactor, clamp(imLen * (sprinting ? 1.5 : 1), 0, 1.5), Math.min(1, dt * 8));
  slideMove(player.pos, dirX * speed * dt, dirZ * speed * dt, .38);
  // 跳跃 & 重力
  if (player.grounded && (keys.Space || touchJumpQueued)) {
    player.vy = 7.2; player.grounded = false;
    touchJumpQueued = false;
  }
  player.vy -= 21 * dt;
  player.pos.y += player.vy * dt;
  if (player.pos.y <= 0) { player.pos.y = 0; player.vy = 0; player.grounded = true; }
  // 脚步声
  if (player.grounded && imLen > .2) {
    player.stepAcc += speed * dt;
    if (player.stepAcc > 2.4) { player.stepAcc = 0; AudioFX.step(); }
    player.bobT += dt * (sprinting ? 11 : 7.5);
  } else player.bobT *= .95;
  // 键盘视角(方向键;鼠标输入被拦截时的备用通道)
  if (kbLeft) player.yaw += 2.4 * dt;
  if (kbRight) player.yaw -= 2.4 * dt;
  if (kbUp) player.pitch = clamp(player.pitch + 1.5 * dt, -1.45, 1.45);
  if (kbDown) player.pitch = clamp(player.pitch - 1.5 * dt, -1.45, 1.45);
  // 视高
  const eyeTarget = player.crouch ? .98 : 1.66;
  player.eyeH = lerp(player.eyeH, eyeTarget, Math.min(1, dt * 10));
  // 回血
  if (game.elapsed - game.lastHurt > 4 && game.hp > 0 && game.hp < 100) {
    game.hp = Math.min(100, game.hp + diff.regen * dt);
    updateHealthHUD();
  }
}
let touchJumpQueued = false;

function updateCamera(dt) {
  recoilPitch += (0 - recoilPitch) * Math.min(1, dt * 9);
  recoilHeat = Math.max(0, recoilHeat - dt * 1.3);
  const bobY = player.grounded ? Math.abs(Math.sin(player.bobT)) * .028 * (1 - adsT) : 0;
  camera.position.set(player.pos.x, player.pos.y + player.eyeH + bobY, player.pos.z);
  camera.rotation.set(player.pitch + recoilPitch, player.yaw, 0);
  // FOV
  const targetFov = 75 - adsT * (curWeapon === 'sniper' ? 49 : curWeapon === 'rifle' ? 17 : 7);
  if (Math.abs(camera.fov - targetFov) > .05) {
    camera.fov = lerp(camera.fov, targetFov, Math.min(1, dt * 10));
    camera.updateProjectionMatrix();
  }
}

/* 采样关键帧轨道 → 左手位置 _va / 姿态 _qa */
function trackPose(track, t) {
  let i = 0;
  while (i < track.length - 2 && t > track[i + 1][0]) i++;
  const a = track[i], b = track[i + 1];
  const k = ss(0, 1, (t - a[0]) / Math.max(1e-4, b[0] - a[0]));
  _va.copy(a[1].p).lerp(b[1].p, k);
  _qa.copy(a[1].q).slerp(b[1].q, k);
}
/* PAC-9 部件:枪机往返与空仓挂机、扳机指、左手与弹匣的换弹编排 */
function updatePacParts(dt) {
  boltT += dt;
  let rack = 0;
  if (reloading && reloadEmpty) {
    // 空仓换弹:2.02s 左手到拉机柄,2.19s 松手释放枪机
    if (reloadT >= 2.02) rack = reloadT < 2.14 ? ss(0, 1, (reloadT - 2.02) / .12) : reloadT < 2.19 ? 1 : Math.max(0, 1 - (reloadT - 2.19) / .035);
    if (reloadT >= 2.19) boltLocked = false;
  }
  const back = boltT < .072 ? Math.sin(Math.PI * boltT / .072) : 0;
  boltMesh.position.z = SLGUN.GUN.boltTravel * Math.max(Math.max(back, boltLocked && boltT > .036 ? .86 : 0) * .95, rack);
  // 扳机指:按住扳机时从「贴扳机墙」过渡到「扣扳机」
  fingerT += ((firing && game.mag > 0 && !reloading ? 1 : 0) - fingerT) * Math.min(1, dt * 30);
  if (Math.abs(fingerT - fingerLast) >= .004) {
    fingerLast = fingerT;
    const P = indexMesh.geometry.attributes.position, N = indexMesh.geometry.attributes.normal;
    const p0 = idxA.position.array, p1 = idxB.position.array, n0 = idxA.normal.array, n1 = idxB.normal.array;
    for (let i = 0; i < p0.length; i++) {
      P.array[i] = p0[i] + (p1[i] - p0[i]) * fingerT;
      N.array[i] = n0[i] + (n1[i] - n0[i]) * fingerT;
    }
    P.needsUpdate = true; N.needsUpdate = true;
  }
  magGroup.quaternion.identity();
  magGroup.position.copy(magRest);
  if (reloading) {
    trackPose(reloadEmpty ? trackRack : trackReload, reloadT);
    handLGroup.position.copy(_va);
    handLGroup.quaternion.copy(_qa);
    if (reloadT >= .47 && reloadT < 1.345) {   // 弹匣离井期间跟着左手
      _qa.multiply(qInvMag);
      magGroup.quaternion.copy(_qa);
      magGroup.position.copy(magRest).sub(magBase.p).applyQuaternion(_qa).add(_va);
    }
  } else {
    handLGroup.position.copy(handRest.p);
    handLGroup.quaternion.copy(handRest.q);
  }
  roundMesh.visible = game.mag > 0 || (reloading && reloadT >= .86);   // 空匣不画子弹,换到一半换上满匣
}
function updateGun(dt) {
  // 空仓自动换弹:松开扳机一小段时间后自动上弹
  if (autoReloadT >= 0) {
    if (game.mag > 0 || game.reserve <= 0 || reloading) autoReloadT = -1;
    else {
      autoReloadT += dt;
      if (autoReloadT >= .45) { autoReloadT = -1; startReload(); }
    }
  }
  const isRifle = curWeapon === 'rifle';
  gunKick = Math.max(0, gunKick - dt * 7);
  // 枪口焰:PAC-9 用原版着色器焰,强度按剩余时间开方衰减,连射后枪口有余辉;手枪是贴图焰
  if (flashGroup) {
    flashT -= dt;
    const k = clamp(flashT / flashDur, 0, 1);
    flashGroup.visible = k > 0;
    flashGlow.material.opacity = .8 * k * PAC_FLASH.uInt / 9.5;
    flashCore.material.opacity = k;
  }
  if (muzzleFlash2 && muzzleFlash2.visible && game.elapsed - lastShot > .045) muzzleFlash2.visible = false;
  if (muzzleFlash3) { sniperFlashT -= dt; if (sniperFlashT <= 0) muzzleFlash3.visible = false; }
  muzzleLight.intensity = Math.max(0, muzzleLight.intensity - dt * 160);
  if (reloading) {
    reloadT += dt;
    if (reloadT >= reloadFill && reloadT - dt < reloadFill) finishReloadStep();
    if (reloadT >= reloadDur) reloading = false;
  }
  // 姿态:步枪 = 原版腰射 / 开镜 / 换弹三组常量,手枪沿用旧值
  const isSniper = curWeapon === 'sniper';
  const g = isRifle ? gun : isSniper ? (gunSniper || gunPistol) : gunPistol;
  const P = isRifle ? PAC_POSE : isSniper ? SNIPER_POSE : PISTOL_POSE;
  const t = ss(0, 1, adsT);
  const base = [lerp(P.hip.p[0], P.ads.p[0], t), lerp(P.hip.p[1], P.ads.p[1], t), lerp(P.hip.p[2], P.ads.p[2], t)];
  const rot = [lerp(P.hip.r[0], P.ads.r[0], t), lerp(P.hip.r[1], P.ads.r[1], t), lerp(P.hip.r[2], P.ads.r[2], t)];
  /* 长铳的全部动作(换弹三段式 / 每发栓动 / 抛壳 / 双手)都在 updateSniperAnim 里 */
  if (isSniper) updateSniperAnim(dt);
  else {
    SN_POSE.p[0] = SN_POSE.p[1] = SN_POSE.p[2] = 0;
    SN_POSE.r[0] = SN_POSE.r[1] = SN_POSE.r[2] = 0;
    sniperTilt = 0;
    if (sniperBolt) { sniperBolt.position.z = 0; sniperBolt.rotation.z = 0; }
    if (sniperMag) { sniperMag.position.copy(sniperMagRest); sniperMag.visible = true; }
  }
  // 冲刺:枪斜挎到胸前(原版 tu 叠加量 p[-.035,.004,.03] / r[-.04,.62,.26]),阻尼 9/s
  const wantSprint = !!player.sprinting && !adsHold && !reloading && adsT < .4;
  sprintT += ((wantSprint ? 1 : 0) - sprintT) * Math.min(1, dt * 9);
  if (sprintT > .002) {
    base[0] += -.035 * sprintT; base[1] += .004 * sprintT; base[2] += .03 * sprintT;
    rot[0] += -.04 * sprintT; rot[1] += .62 * sprintT; rot[2] += .26 * sprintT;
  }
  let swapDip = 0;
  if (switchT >= 0) {
    switchT += dt;
    swapDip = -.26 * Math.sin(Math.min(1, switchT / .38) * Math.PI);
    if (switchT >= .38) switchT = -1;
  }
  const bobAmp = (player.grounded ? .013 : .004) * (1 - adsT * .85) * clamp(player.moveFactor, 0, 1) * (1 + sprintT * .9);
  const breath = Math.sin(performance.now() / 1000 * 1.7) * .0032 * (1 - adsT);
  let rx = gunKick * .09 + breath * 2;
  let ry = 0, rz = Math.sin(player.bobT) * bobAmp * .4;
  let off = [0, 0, 0], add = [0, 0, 0];   // 换弹附加位移 / 旋转
  if (reloading) {
    if (isRifle) {
      // 原版:进 0.3s、出 0.4s 两个平滑窗口下压翻转;空仓再多一段拉机柄的俯仰 + 滚转
      const out = 1 - ss(0, 1, (reloadT - (reloadDur - .46)) / .4);
      const w = Math.min(ss(0, 1, reloadT / .3), out);
      const rack = reloadEmpty ? ss(0, 1, (reloadT - 1.62) / .3) * out : 0;
      off = PAC_POSE.reload.p.map(v => v * w);
      add = [PAC_POSE.reload.r[0] * w - .16 * rack, PAC_POSE.reload.r[1] * w, PAC_POSE.reload.r[2] * w + .62 * rack];
    } else if (!isSniper) {
      const dip = ss(0, .22, reloadT / reloadDur) * (1 - ss(.82, 1, reloadT / reloadDur));
      rx -= .55 * dip; rz += .3 * dip;
    }
  }
  g.position.set(
    base[0] + Math.sin(player.bobT) * bobAmp * .6 + off[0] + SN_POSE.p[0],
    base[1] + Math.abs(Math.cos(player.bobT)) * bobAmp + breath + swapDip + off[1] + SN_POSE.p[1],
    base[2] + gunKick * .05 + off[2] + SN_POSE.p[2]
  );
  g.rotation.set(
    rot[0] + rx + add[0] + SN_POSE.r[0],
    rot[1] + ry + add[1] + SN_POSE.r[1],
    rot[2] + rz + add[2] + SN_POSE.r[2] + sniperTilt
  );
  if (isSniper && sniperTilt > 0) { g.position.y -= sniperTilt * .09; g.position.z += sniperTilt * .04; g.position.x -= sniperTilt * .05; }
  // 原版视图模型不挂灯、只吃环境反射:步枪关掉手枪用的补光,只留 pacHemi 暖天光(强度可为 0)
  /* 三把枪的视图模型共用同一套光照(步枪的暖天光 pacHemi)。
     之前手枪/长铳走 viewKey + viewHemi 的冷光,同一只手套在不同武器下会一个偏橄榄黄、
     一个偏青绿,看起来不像同一只手 */
  viewKey.visible = PAC_LIGHT.key > 0;
  viewKey.intensity = 1.6 * PAC_LIGHT.key;
  viewHemi.visible = false;
  pacHemi.visible = PAC_LIGHT.hemi > 0;
  pacHemi.intensity = PAC_LIGHT.hemi;
  if (isRifle) updatePacParts(dt);
  // 手枪 CC0 枪模:ADS 时枪体下沉 + 略缩,避让近裁剪面;双手渐隐
  const jmModel = g.userData.jmModel;
  if (jmModel && !isRifle) {
    jmModel.position.set(.184 - adsT * .064, -.01 - adsT * .17, -.058);
    jmModel.scale.setScalar(.042 * (1 - adsT * .15));
    const handOp = Math.max(0, 1 - adsT * 1.2);
    for (const hm of [handPistol, forePistol]) if (hm) hm.visible = handOp > .02;
  }
  // 准星
  if (scopeEl) {
    scopeEl.style.opacity = (curWeapon === 'sniper' ? adsT : 0).toFixed(2);
    /* 镜筒收束:奔跑/移动时镜孔收小,刚开火后进一步收(后坐把眼睛顶离目镜) */
    const shrink = clamp(player.moveFactor, 0, 1) * 5.6 + recoilHeat * 3.6 + (reloading ? 2.2 : 0);
    scopeEl.style.setProperty('--jr', (32.5 - shrink).toFixed(2) + 'vh');
  }
  // 长铳开镜:枪身贴脸会撑满画面,过半直接收起,只留镜筒遮罩里的视野
  if (isSniper && gunSniper) gunSniper.visible = adsT < .55;
  const xh = 7 + spreadVis * 240;
  crossEl.style.setProperty('--xh', xh.toFixed(1) + 'px');
  // 长铳不带准星图标:腰射与开镜都不显示 DOM 十字(开镜靠镜片分划,腰射靠枪身)
  crossEl.style.opacity = (curWeapon === 'sniper' ? 0 : (1 - adsT)).toFixed(2);
  reticleEl.style.opacity = '0';   // 开镜只靠镜片里的红点(原版做法),DOM 准星环不再叠加
}

/* ============================================================
   任务流程
   ============================================================ */
/* 剧情线:主控 AI「绫」凌晨倒戈,玩家为几猫突击小队 B4 队员 */
const introEvents = [
  { t: .8, who: '指挥中心', text: '几猫队员,这里是指挥中心。凌晨 05:42,港区主控 AI「绫」突然倒戈——泊区防御网反转,炮口对准了我们。' },
  { t: 7.2, who: '指挥中心', text: '她在堆场、仓库、码头部署了三台中继站,把整个泊区锁死了。我要你徒手掐断这三根线。' },
  { t: 13.6, who: '夜枭', text: '我是夜枭,在你的耳机里。守卫是「锈锚」的佣兵——枪声会引来他们,别恋战。' },
  { t: 19.4, who: '指挥中心', text: '撤离艇在四号泊位待命。05:42 封港倒计时一过,谁都走不了。行动。' },
];
const relayLines = [
  '堆场中继离线!「绫」把一半巡逻调去了仓库那边——压力会小一点,快走。',
  '仓库中继离线……等等,货架上全是空箱子。他们把「绫」的核心模组装上船了,就是四号泊位那艘货轮!',
  '三处中继全部切断!——等等,频道里有杂音……「绫」:小猫,船是我的了。队员,做好最坏打算,快登船!',
];
const LOSE_TIMEOUT_TEXT = '05:42 到了,泊区封锁完成,撤离窗口关闭。指挥中心:我们失去了一位好队员……还有那艘船。';
const LOSE_DEATH_TEXT = '你在港区的雨夜里倒下了。夜枭:记下你的位置了,兄弟。下一个五分钟,我们替你掐断它。';
const WIN_TEXT = '你跳上舷梯的瞬间,「绫」的声音在雾里散了。货轮拉响汽笛驶出港区,指挥中心在频道里沉默了很久,然后说:欢迎回家,几猫。';

/* 字幕 */
const subQ = [];
let subT = 0, subShowing = false;
function say(who, text, dur = 4.2) { subQ.push({ who, text, dur }); }
function updateSub(dt) {
  const el = $('jm-sub');
  if (subShowing) {
    subT -= dt;
    if (subT <= 0) { el.classList.remove('jm-show'); subShowing = false; subT = .35; }
  } else {
    subT -= dt;
    if (subT <= 0 && subQ.length) {
      const s = subQ.shift();
      AudioFX.radio();
      $('jm-sub-who').textContent = s.who;
      $('jm-sub-text').textContent = s.text;
      el.classList.add('jm-show');
      subShowing = true; subT = s.dur;
    }
  }
}
let tipT = 0, tipHideTimer = null;
function showTip(text, dur = 3) {
  const el = $('jm-tip');
  clearTimeout(tipHideTimer);
  el.textContent = text; el.hidden = false; el.style.opacity = 1;
  tipT = dur;
}
function updateTip(dt) {
  if (tipT > 0) {
    tipT -= dt;
    if (tipT <= 0) {
      $('jm-tip').style.opacity = 0;
      tipHideTimer = setTimeout(() => { $('jm-tip').hidden = true; }, 350);
      tipT = 0;
    }
  }
}

/* 命中标记 */
let hmTimer = null;
function showHitmark(kill) {
  const el = $('jm-hitmark');
  el.classList.remove('jm-show', 'jm-kill');
  void el.offsetWidth;
  el.classList.add('jm-show');
  if (kill) el.classList.add('jm-kill');
  clearTimeout(hmTimer);
  hmTimer = setTimeout(() => el.classList.remove('jm-show'), 220);
}

/* HUD 更新 */
const crossEl = $('jm-cross'), reticleEl = $('jm-reticle');
function updateAmmoHUD() {
  const W = WEAPONS[curWeapon];
  $('jm-ammo-name').textContent = W.name;
  const magEl = $('jm-ammo-mag');
  magEl.textContent = game.mag;
  $('jm-ammo-res').textContent = game.reserve;
  const lowAt = Math.ceil(W.magSize / 5);
  magEl.classList.toggle('jm-ammo-low', game.mag <= lowAt);
  $('jm-ammo-warn').hidden = game.mag > lowAt || (game.mag === 0 && game.reserve === 0);
  if (game.mag === 0 && game.reserve === 0) { $('jm-ammo-warn').hidden = false; $('jm-ammo-warn').textContent = '弹药耗尽'; }
  else $('jm-ammo-warn').textContent = '弹药不足';
  syncAmmoPips();
}
function updateHealthHUD() {
  const hp = Math.round(game.hp);
  $('jm-health-num').textContent = hp;
  $('jm-health-fill').style.width = hp + '%';
  $('jm-health').classList.toggle('jm-low', hp <= 32);
}

/* ============================================================
   Saltline 逆向融合 · HUD 增件
   伤害方向弧 / 弹药逐发条 / 大字警告 / 结算评级
   (参数与交互对照 Saltline artifact:h-arc / h-pips / h-warn / m-rating)
   ============================================================ */

/* ---------- 伤害方向弧:受击时弧线指向火力来源,随转身实时跟踪,1.4s 渐隐 ---------- */
const dmgArcs = [];
function buildDamageArcs() {
  const wrap = document.createElement('div');
  wrap.className = 'jm-arcs';
  // 弧线固定画在圆环正上方(=正前方),指向由外层元素 rotate 承担
  const SVG_ARC = '<svg viewBox="0 0 100 100" aria-hidden="true">'
    + '<path d="M 33.4 8.6 A 42 42 0 0 1 66.6 8.6" vector-effect="non-scaling-stroke"/></svg>';
  for (let i = 0; i < 4; i++) {
    const el = document.createElement('div');
    el.className = 'jm-arc';
    el.innerHTML = SVG_ARC;
    wrap.appendChild(el);
    dmgArcs.push({ el, src: null, t: 0 });
  }
  $('jm-hud').appendChild(wrap);
}
function showDamageArc(srcPos) {
  if (!dmgArcs.length || !srcPos) return;
  const slot = dmgArcs.find(a => a.t <= 0)
    || dmgArcs.reduce((m, a) => (a.t < m.t ? a : m), dmgArcs[0]);
  slot.src = { x: srcPos.x, z: srcPos.z };
  slot.t = 1.5;
}
function updateDamageArcs(dt) {
  const heading = (-player.yaw * 180 / Math.PI) % 360;
  for (const a of dmgArcs) {
    if (a.t <= 0) { if (a.el.style.opacity !== '0') a.el.style.opacity = '0'; continue; }
    a.t -= dt;
    // 弧线粘住伤害源:玩家转身时方位角实时重算(与罗盘同一符号系)
    const b = Math.atan2(a.src.x - player.pos.x, -(a.src.z - player.pos.z)) * 180 / Math.PI;
    const deg = ((b - heading) % 360 + 360) % 360;
    a.el.style.transform = `translate(-50%, -50%) rotate(${deg.toFixed(1)}deg)`;
    a.el.style.opacity = Math.min(1, a.t / .5).toFixed(3);
  }
}

/* ---------- 弹药逐发条:随弹匣容量重建,发射逐发熄灭,低弹整排变红 ---------- */
let pipsEl = null, pipsCount = 0;
function buildAmmoPips() {
  if (pipsEl) return;
  pipsEl = document.createElement('div');
  pipsEl.className = 'jm-pips';
  const ammoBox = document.querySelector('.jm-ammo');
  ammoBox.insertBefore(pipsEl, $('jm-ammo-warn'));
}
function syncAmmoPips() {
  if (!pipsEl) return;
  const W = WEAPONS[curWeapon];
  if (pipsCount !== W.magSize) {
    pipsCount = W.magSize;
    let html = '';
    for (let i = 0; i < W.magSize; i++) html += '<i></i>';
    pipsEl.innerHTML = html;
  }
  const kids = pipsEl.children;
  for (let i = 0; i < kids.length; i++) kids[i].classList.toggle('jm-off', i >= game.mag);
  const lowAt = Math.ceil(W.magSize / 5);
  document.querySelector('.jm-ammo').classList.toggle('jm-low', game.mag <= lowAt);
}

/* ---------- 大字警告横幅(增援来袭 / 登船窗口) ---------- */
let warnEl = null;
function buildWarn() {
  if (warnEl) return;
  warnEl = document.createElement('div');
  warnEl.className = 'jm-warn';
  $('jm-hud').appendChild(warnEl);
}
function showWarn(text) {
  if (!warnEl) return;
  warnEl.textContent = text;
  warnEl.classList.remove('on');
  void warnEl.offsetWidth; // 重置动画:连续警告也能从头播
  warnEl.classList.add('on');
}

/* ---------- 结算评级:用时 / 命中率 / 击杀比 / 剩余生命 四项计分 ---------- */
const RATING_WORDS = { S: '无痕', A: '利落', B: '混乱', C: '狼狈' }; // 对照 Saltline Messy→Surgical
function ratingFor() {
  const acc = game.shots ? game.hits / game.shots : 0;
  const killRatio = game.kills / Math.max(1, ENEMY_DEFS.length + waveSpawnTotal);
  let score = 0;
  if (game.elapsed <= 170) score += 2; else if (game.elapsed <= 260) score += 1;
  if (acc >= .45) score += 2; else if (acc >= .28) score += 1;
  if (killRatio >= .75) score += 2; else if (killRatio >= .45) score += 1;
  if (game.hp >= 75) score += 2; else if (game.hp >= 45) score += 1;
  return score >= 7 ? ['S', 'jm-r-s'] : score >= 5 ? ['A', 'jm-r-a'] : score >= 3 ? ['B', ''] : ['C', 'jm-r-c'];
}
function renderRating() {
  const host = $('jm-result-stats');
  if (!host) return;
  const old = host.parentElement.querySelector('.jm-rating');
  if (old) old.remove();
  const [grade, cls] = ratingFor();
  const el = document.createElement('div');
  el.className = 'jm-rating';
  el.innerHTML = `<span>行动评级 · ${RATING_WORDS[grade]}</span><b class="${cls}">${grade}</b>`;
  host.parentElement.insertBefore(el, host);
}

/* 罗盘 */
const PPD = 2.2, HALF_W = 170;
let compassMarks = [];
function buildCompass() {
  const tape = $('jm-compass-tape');
  const letters = ['北', '东', '南', '西']; // 与原版视频一致,罗盘用中文方位
  for (let i = -60; i <= 780; i += 15) {
    const deg = ((i % 360) + 360) % 360;
    const left = (i + 60) * PPD;
    if (deg % 90 === 0) {
      const b = document.createElement('b');
      b.textContent = letters[deg / 90];
      b.style.left = left + 'px';
      tape.appendChild(b);
    } else if (deg % 30 === 0) {
      const b = document.createElement('b');
      b.className = 'jm-deg';
      b.textContent = String(deg).padStart(3, '0');
      b.style.left = left + 'px';
      tape.appendChild(b);
    } else {
      const sp = document.createElement('span');
      sp.className = deg % 45 === 0 ? 'jm-tick-big' : '';
      sp.style.left = left + 'px';
      tape.appendChild(sp);
    }
  }
  compassMarks = [];
  for (let i = 0; i < 3; i++) {
    const u = document.createElement('u');
    u.className = 'jm-mk';
    tape.appendChild(u);
    compassMarks.push(u);
  }
  const ext = document.createElement('u');
  ext.className = 'jm-mk-ext';
  ext.style.display = 'none';
  tape.appendChild(ext);
  compassMarks.push(ext);
}
function bearingDeg(tx, tz) {
  const dx = tx - player.pos.x, dz = tz - player.pos.z;
  let b = Math.atan2(dx, -dz) * 180 / Math.PI;
  return (b + 360) % 360;
}
function updateCompass() {
  const heading = ((-player.yaw * 180 / Math.PI) % 360 + 360) % 360;
  $('jm-compass-tape').style.transform = `translateX(${(HALF_W - (heading + 60) * PPD).toFixed(1)}px)`;
  const targets = relays.map(r => r);
  compassMarks.forEach((u, i) => {
    let bx, bz, done;
    if (i < 3) { bx = targets[i].x; bz = targets[i].z; done = targets[i].done; }
    else { bx = EXTRACT.x; bz = EXTRACT.z; done = true; }
    if (i === 3 && !game.extract) { u.style.display = 'none'; return; }
    u.style.display = '';
    const b = bearingDeg(bx, bz);
    let rel = ((b - heading + 540) % 360) - 180;
    if (Math.abs(rel) > 62) { u.style.opacity = 0; return; }
    u.style.opacity = 1;
    const left = ((b + 360 * Math.round((heading - b) / 360)) + 60) * PPD;
    u.style.left = left + 'px';
    if (i < 3) u.classList.toggle('jm-mk-done', done);
  });
  // 目标列表:实时距离 + 当前目标高亮
  let curObj = -1;
  for (let i = 0; i < 3; i++) {
    const r = relays[i];
    const d = Math.hypot(r.x - player.pos.x, r.z - player.pos.z);
    const el = document.getElementById('jm-obj-dist-' + i);
    if (el) el.textContent = r.done ? '✓' : Math.round(d) + 'm';
    if (!r.done && curObj < 0) curObj = i;
  }
  for (let i = 0; i < 3; i++) {
    const el = $('jm-obj-' + i);
    if (el) el.classList.toggle('jm-current', i === curObj && !game.extract);
  }
}

/* 左侧任务导航:常驻轨 + Tab 展开面板 */
const MISSIONS = [
  { short: '堆场中继', name: '切断 · 堆场中继', desc: '「绫」在集装箱堆场架起第一台中继。贴着货箱走,切断它,泊区防御网撕开第一道口子。' },
  { short: '仓库中继', name: '切断 · 仓库中继', desc: '第二台藏在仓库货架深处。「锈锚」的巡逻队会闻枪声而来——脚步要轻,枪法要快。' },
  { short: '码头中继', name: '切断 · 码头中继', desc: '最后一台在码头泊位旁。切断它,撤离艇的引擎就能点火。' },
  { short: '登船撤离', name: '登船撤离', desc: '三处中继全部离线。赶在 05:42 封港前登上四号泊位的撤离艇——别回头。' },
];
let navDots = [], navItems = [], navStateKey = '';
function buildNav() {
  const rail = $('jm-nav-rail'), list = $('jm-nav-list');
  MISSIONS.forEach((m, i) => {
    const dot = document.createElement('i');
    dot.className = 'jm-nav-dot';
    dot.innerHTML = `<b>${String(i + 1).padStart(2, '0')}</b><span class="jm-nav-tag">${m.short}</span>`;
    rail.appendChild(dot); navDots.push(dot);
    const li = document.createElement('li');
    li.innerHTML = `<i class="jm-nav-idx">${String(i + 1).padStart(2, '0')}</i><div class="jm-nav-body"><b class="jm-nav-name">${m.name}</b><p class="jm-nav-desc">${m.desc}</p></div><em class="jm-nav-st"></em>`;
    list.appendChild(li); navItems.push(li);
  });
  updateNav();
}
function updateNav() {
  // 状态指纹:三个中继 + 撤离阶段,无变化时跳过 DOM 写入
  const key = relays.map(r => r.done ? 1 : 0).join('') + (game.extract ? 1 : 0) + '|' + phase.cur;
  if (key === navStateKey) return;
  navStateKey = key;
  const firstUndone = relays.findIndex(r => !r.done);
  let doneCnt = 0;
  navDots.forEach((dot, i) => {
    const li = navItems[i];
    let state;
    if (i < 3) {
      if (relays[i].done) { state = 'done'; doneCnt++; }
      else state = (i === firstUndone && !game.extract) ? 'cur' : 'todo';
    } else {
      state = game.extract ? 'cur' : 'lock';
    }
    dot.className = 'jm-nav-dot ' + state;
    li.className = state;
    li.querySelector('.jm-nav-st').textContent =
      state === 'done' ? '已完成' : state === 'cur' ? '进行中' : state === 'lock' ? '未解锁' : '待执行';
  });
  $('jm-nav-progress').textContent = `进度 ${doneCnt} / ${MISSIONS.length}`;
  const curIdx = game.extract ? 3 : (firstUndone < 0 ? 3 : firstUndone);
  $('jm-nav-cur').textContent = '当前 ▸ ' + MISSIONS[curIdx].name;
}

/* M 键港区地图:启动时正交俯视烘焙 worldGroup 底图,打开时叠加实时标记 */
let mapOpen = false, mapBake = null, mapProj = null;
function bakeMap() {
  const W = 880, H = 645;
  const sea = (typeof seaMesh !== 'undefined' && seaMesh) ? seaMesh : null;
  try {
    const ren = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    ren.setSize(W, H);
    ren.setClearColor(0x0a0f16);
    const sc = new THREE.Scene();
    sc.add(worldGroup); // 临时借用:渲染后归位主场景
    sc.add(new THREE.AmbientLight(0xbfd4e6, 1.6));
    const dl = new THREE.DirectionalLight(0xffffff, 2.4); dl.position.set(30, 80, 20); sc.add(dl);
    if (sea) sea.visible = false;
    // 取景以码头地面为基准:货轮/水面在码头以北且不可行走,纳入只会留黑边
    const box = new THREE.Box3().setFromObject(groundMesh);
    const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
    const half = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2 + 3;
    const cam = new THREE.OrthographicCamera(-half, half, half * H / W, -half * H / W, 1, 260);
    cam.position.set(cx, 120, cz);
    cam.up.set(0, 0, -1); // 北(-Z)朝上,与罗盘一致
    cam.lookAt(cx, 0, cz);
    ren.render(sc, cam);
    if (sea) sea.visible = true;
    const img = new Image();
    img.onload = () => { mapBake = img; };
    img.src = ren.domElement.toDataURL('image/png');
    mapProj = { cx, cz, half, W, H };
    ren.dispose();
    scene.add(worldGroup);
  } catch (e) {
    console.warn('[jimao] 地图烘焙失败,地图仅显示标记层', e);
    try { scene.add(worldGroup); } catch (_) { /* 已在主场景 */ }
    if (sea) sea.visible = true;
    mapProj = { cx: 0, cz: -7, half: 122, W, H };
  }
}
function toggleMap(force) {
  const want = force !== undefined ? force : !mapOpen;
  if (want === mapOpen) return;
  mapOpen = want;
  $('jm-map').hidden = !mapOpen;
  if (mapOpen) { AudioFX.ui(); drawMapMarkers(); }
}
function drawMapMarkers() {
  const cv = $('jm-map-canvas');
  if (!cv || !mapProj) return;
  if (cv.width !== mapProj.W || cv.height !== mapProj.H) { cv.width = mapProj.W; cv.height = mapProj.H; }
  const ctx = cv.getContext('2d');
  const { cx, cz, half, W, H } = mapProj;
  const s = W / (2 * half);
  const px = x => (x - cx) * s + W / 2;
  const py = z => (z - cz) * s + H / 2;
  ctx.clearRect(0, 0, W, H);
  if (mapBake) ctx.drawImage(mapBake, 0, 0, W, H);
  else { ctx.fillStyle = '#0d141d'; ctx.fillRect(0, 0, W, H); }
  // 撤离点(绿方块;撤离阶段脉冲)
  const extPulse = game.extract ? 3 + Math.sin(nowSec * 5) * 2 : 0;
  ctx.save();
  ctx.translate(px(EXTRACT.x), py(EXTRACT.z));
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = 'rgba(82,224,154,.3)';
  ctx.strokeStyle = '#52e09a';
  ctx.lineWidth = 1.5;
  const es = 7 + extPulse;
  ctx.fillRect(-es / 2, -es / 2, es, es);
  ctx.strokeRect(-es / 2, -es / 2, es, es);
  ctx.restore();
  ctx.fillStyle = '#8fe9bd';
  ctx.font = '10px Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.fillText('四号泊位', px(EXTRACT.x), py(EXTRACT.z) - 12);
  // 中继(青菱形,已切断绿色)
  relays.forEach(r => {
    ctx.save();
    ctx.translate(px(r.x), py(r.z));
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = r.done ? 'rgba(82,224,154,.4)' : 'rgba(89,215,255,.35)';
    ctx.strokeStyle = r.done ? '#52e09a' : '#59d7ff';
    ctx.lineWidth = 1.5;
    ctx.fillRect(-5, -5, 10, 10);
    ctx.strokeRect(-5, -5, 10, 10);
    ctx.restore();
    if (!r.done) {
      ctx.fillStyle = '#7fdcff';
      ctx.fillText(r.label.slice(0, 2), px(r.x), py(r.z) + 16);
    }
  });
  // 补给点(黄方块=弹药,白圆红十字=医疗)
  for (const s of supplies) {
    if (s.taken) continue;
    const sx2 = px(s.x), sy2 = py(s.z);
    if (s.type === 'ammo') {
      ctx.fillStyle = '#ffb54d';
      ctx.fillRect(sx2 - 3.5, sy2 - 3.5, 7, 7);
      ctx.strokeStyle = 'rgba(40,26,6,.8)';
      ctx.lineWidth = 1;
      ctx.strokeRect(sx2 - 3.5, sy2 - 3.5, 7, 7);
    } else {
      ctx.beginPath();
      ctx.arc(sx2, sy2, 4.5, 0, 6.3);
      ctx.fillStyle = '#e8ecf0';
      ctx.fill();
      ctx.fillStyle = '#ff5a52';
      ctx.fillRect(sx2 - .8, sy2 - 2.8, 1.6, 5.6);
      ctx.fillRect(sx2 - 2.8, sy2 - .8, 5.6, 1.6);
    }
  }
  // 50m 内敌人(红点雷达)
  for (const e of enemies) {
    if (e.dead) continue;
    const d = Math.hypot(e.pos.x - player.pos.x, e.pos.z - player.pos.z);
    if (d > 50) continue;
    ctx.beginPath();
    ctx.arc(px(e.pos.x), py(e.pos.z), 3.2, 0, 6.3);
    ctx.fillStyle = '#ff5a52';
    ctx.shadowColor = 'rgba(255,90,82,.9)';
    ctx.shadowBlur = 6;
    ctx.fill();
    ctx.shadowBlur = 0;
  }
  // 玩家:视野扇形 + 白色箭头
  const fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw);
  const ang = Math.atan2(fz, fx);
  ctx.save();
  ctx.translate(px(player.pos.x), py(player.pos.z));
  ctx.rotate(ang);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, 44, -.55, .55);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255,255,255,.12)';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(9, 0);
  ctx.lineTo(-6, 5.5);
  ctx.lineTo(-3, 0);
  ctx.lineTo(-6, -5.5);
  ctx.closePath();
  ctx.fillStyle = '#f2f5f8';
  ctx.strokeStyle = 'rgba(89,215,255,.9)';
  ctx.lineWidth = 1;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/* 地图补给:弹药/医疗包随机投放,走近自动拾取,场上不足时定时补货 */
const supplies = [];
let supplyRespawnT = 0;
function supplySpot() {
  // 采样范围对齐 slideMove 的可行走夹取(x ±76.5 / z [-82, 64.5]),留出可抵达余量
  for (let i = 0; i < 40; i++) {
    const x = rand(-73, 73), z = rand(-77, 61);
    if (Math.hypot(x + 66, z - 54) < 16) continue;
    if (Math.hypot(x - EXTRACT.x, z - EXTRACT.z) < 10) continue;
    if (relays.some(r => Math.hypot(x - r.x, z - r.z) < 8)) continue;
    if (colliders.some(b => x > b.x0 - 1.8 && x < b.x1 + 1.8 && z > b.z0 - 1.8 && z < b.z1 + 1.8)) continue;
    return { x, z };
  }
  return null;
}
function spawnSupply(type) {
  const s = supplySpot(); if (!s) return;
  const isAmmo = type === 'ammo';
  const g = new THREE.Group();
  const box = new THREE.Mesh(new THREE.BoxGeometry(.7, .45, .5), new THREE.MeshStandardMaterial({
    color: isAmmo ? 0x5a4a22 : 0xcfd6da, roughness: .6, metalness: .2,
    emissive: isAmmo ? 0xffa030 : 0xff4040, emissiveIntensity: isAmmo ? .3 : .2 }));
  box.position.y = .3; box.castShadow = true; g.add(box);
  const strip = new THREE.Mesh(new THREE.BoxGeometry(.72, .06, .52), new THREE.MeshStandardMaterial({
    color: 0x0c1116, emissive: isAmmo ? 0xffa030 : 0x36e0ff, emissiveIntensity: 2 }));
  strip.position.y = .56; g.add(strip);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(.9, .025, 8, 32), new THREE.MeshBasicMaterial({
    color: isAmmo ? 0xffa030 : 0x52e09a, transparent: true, opacity: .7, blending: THREE.AdditiveBlending, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = .12; g.add(ring);
  const labelSpr = new THREE.Sprite(new THREE.SpriteMaterial({ map: texLabel(isAmmo ? '弹药补给' : '医疗包', isAmmo ? 'rgba(255,160,48,.9)' : 'rgba(82,224,154,.9)'), transparent: true, fog: false }));
  labelSpr.scale.set(2.1, .66, 1); labelSpr.position.y = 1.55; g.add(labelSpr);
  g.position.set(s.x, 0, s.z);
  worldGroup.add(g);
  supplies.push({ type, x: s.x, z: s.z, group: g, ring, taken: false, t: rand(0, 6) });
}
function spawnSupplies() {
  for (const s of supplies) worldGroup.remove(s.group);
  supplies.length = 0;
  spawnSupply('ammo'); spawnSupply('ammo');
  spawnSupply('medkit'); spawnSupply('medkit');
}
function takeSupply(s) {
  s.taken = true;
  worldGroup.remove(s.group);
  if (s.type === 'ammo') {
    WEAPONS.rifle.reserve = Math.min(120, WEAPONS.rifle.reserve + 30);
    WEAPONS.pistol.reserve = Math.min(48, WEAPONS.pistol.reserve + 10);
    game.reserve = WEAPONS[curWeapon].reserve;
    showTip(curWeapon === 'rifle' ? '弹药补给 · 步枪备弹 +30' : '弹药补给 · 手枪备弹 +10', 2.2);
  } else {
    game.hp = Math.min(100, game.hp + 40);
    updateHealthHUD();
    showTip('医疗包 · 生命 +40', 2.2);
  }
  AudioFX.pick();
  updateAmmoHUD();
}
function updateSupplies(dt) {
  for (const s of supplies) {
    if (s.taken) continue;
    s.t += dt;
    s.group.position.y = Math.sin(s.t * 2.2) * .08;
    s.ring.scale.setScalar(1 + Math.sin(s.t * 3) * .12);
    if (Math.hypot(s.x - player.pos.x, s.z - player.pos.z) < 1.7) takeSupply(s);
  }
  if (supplies.filter(s => !s.taken).length < 4) {
    supplyRespawnT += dt;
    if (supplyRespawnT >= 22) { supplyRespawnT = 0; spawnSupply(Math.random() < .55 ? 'ammo' : 'medkit'); }
  } else supplyRespawnT = 0;
}

/* 互动:切断中继 */
function updateInteract(dt) {
  const prompt = $('jm-prompt');
  let near = null, nd = 1e9;
  for (const r of relays) {
    if (r.done) continue;
    const d = Math.hypot(r.x - player.pos.x, r.z - player.pos.z);
    if (d < 3.4 && d < nd) { nd = d; near = r; }
  }
  const holding = keys.KeyE || touchUse;
  if (near) {
    prompt.hidden = false;
    $('jm-prompt-text').textContent = `切断${near.label.replace('中继', '')}中继`;
    if (holding) {
      near.progress += dt / 1.9;
      if (near.progress >= 1) completeRelay(near);
    } else near.progress = Math.max(0, near.progress - dt * 1.2);
    $('jm-prompt-fill').style.width = (near.progress * 100).toFixed(0) + '%';
  } else {
    prompt.hidden = true;
    for (const r of relays) if (!r.done) r.progress = Math.max(0, r.progress - dt * 1.2);
  }
  const useBtn = document.querySelector('.jm-tbtn-use');
  if (useBtn) useBtn.hidden = !near;
}
function completeRelay(r) {
  r.done = true;
  r.progress = 0;
  r.cutT = 0; // 触发断电抖灭序列(Saltline relay setState('cut'))
  r.ring.material.color.setHex(0x52e09a);
  r.light.color.setHex(0x52e09a);
  r.strip.material.emissive.setHex(0x52e09a);
  AudioFX.zap(); AudioFX.objective();
  game.relaysDone++;
  game.reserve = Math.min(240, game.reserve + 30);
  updateAmmoHUD();
  const obj = $('jm-obj-' + r.idx);
  obj.classList.remove('jm-active'); obj.classList.add('jm-done');
  say('指挥中心', relayLines[r.idx], 4.4);
  triggerWave(game.relaysDone - 1); // Saltline 融合:每处中继瘫痪,「绫」反手放出增援
  if (game.relaysDone >= 1 && !sniperUnlocked && game.relaysDone >= 3) {
    sniperUnlocked = true;
    WEAPONS.sniper.mag = 5; WEAPONS.sniper.reserve = 15;
    showTip('长铳已空投到装备位——按 3 换枪', 4.5);
    say('指挥中心', '给你补了个硬家伙:长铳进装备位了,按 3 取。别用它打近的。', 4.2);
  }
  if (game.relaysDone >= 3) {
    game.extract = true;
    waveState.pursuitLeft = 5; // Saltline:撤退路上还有 5 波追兵
    AudioFX.horn();
    $('jm-obj-ext').hidden = false;
    beacon.visible = true;
    showTip('跟随罗盘上的绿色标记,前往四号泊位登船', 4);
  }
}

/* 主更新(子系统报错隔离:单个系统抛错不再拖垮整局) */
let damageAlpha = 0;
const safeErr = {};
function safe(name, fn) {
  try { fn(); } catch (e) {
    if (!safeErr[name]) { safeErr[name] = 1; console.error('[jimao:' + name + ']', e); }
  }
}
function update(dt) {
  game.elapsed += dt;
  game.remaining = MISSION_TIME - game.elapsed;
  // 开场字幕
  introEvents.forEach((ev, i) => {
    if (!game.introFired[i] && game.elapsed >= ev.t) {
      game.introFired[i] = true;
      say(ev.who, ev.text, 4.6);
    }
  });
  if (!game.warn60 && game.remaining <= 60) {
    game.warn60 = true;
    say('指挥中心', '还剩一分钟,泊区封锁即将完成——快!', 3.5);
    AudioFX.warn();
  }
  if (!game.lowSaid && game.hp > 0 && game.hp < 35) {
    game.lowSaid = true; // Saltline _l.low:重伤时指挥中心喊你找掩护
    say('指挥中心', '「你伤得很重——躲到钢箱后面喘口气,补给点有医疗包!」', 3.8);
    AudioFX.radio();
  }
  if (game.remaining <= 0) {
    lose(LOSE_TIMEOUT_TEXT);
    return;
  }
  safe('player', () => updatePlayer(dt));
  safe('camera', () => updateCamera(dt));
  safe('gun', () => updateGun(dt));
  safe('fire', () => {
    const wantFire = firing || touchFire;
    const W = WEAPONS[curWeapon];
    if (wantFire && (W.auto || !prevFiring) && switchT < 0) shoot();
    if (!wantFire) spreadVis = lerp(spreadVis, .011 + (1 - adsT) * .013 + player.moveFactor * .02, Math.min(1, dt * 6));
    prevFiring = wantFire;
  });
  safe('enemies', () => { for (const e of enemies) e.update(dt); });
  safe('waves', () => { updateWaveQueue(dt); updatePursuit(dt); });
  safe('fx', () => { updateEffects(dt); updateDecals(dt); updateRain(dt); });
  safe('interact', () => updateInteract(dt));
  safe('supplies', () => updateSupplies(dt));
  safe('ui', () => { updateSub(dt); updateTip(dt); updateDamageArcs(dt); updateCompass(); updateNav(); if (mapOpen) drawMapMarkers(); });
  // 灯光呼吸 / 火焰 / 信标
  const t = game.elapsed;
  for (let i = 0; i < fireFlames.length; i++) {
    const f = fireFlames[i];
    f.flame.scale.set(1.4 + Math.sin(t * 9 + i * 2) * .18, 1.9 + Math.sin(t * 12 + i) * .3, 1);
    f.pl.intensity = 6 + Math.sin(t * 11 + i * 3) * 2;
  }
  // Saltline 场景融合:中继三态灯效 + 转子(live 脉动 / 切断中 5.5Hz 频闪+减速 / 断电抖灭)
  for (const r of relays) {
    if (!r.done) {
      const s = 1 + Math.sin(t * 2.4 + r.idx) * .14;
      r.ring.scale.setScalar(s);
      r.light.intensity = 4 + Math.sin(t * 3 + r.idx) * 1.6;
      r.rotor.rotation.y += r.rotorV * dt;
      if (r.progress > 0) {
        r.strip.material.emissiveIntensity = Math.sin(t * 34.5) > 0 ? 9 : .5;
        r.rotorV = 6 * (1 - r.progress) + .4;
      } else {
        r.strip.material.emissiveIntensity = 2.2 + Math.sin(t * 2.4 + r.idx) * .5;
        r.rotorV = 6;
      }
    } else {
      r.ring.scale.setScalar(1);
      r.cutT += dt;
      // 断电:2.6s 抖动熄灭序列(Saltline setState('cut')),然后余烬微光
      r.strip.material.emissiveIntensity = r.cutT < 2.6
        ? (Math.sin(t * 60 + r.idx * 7) > (r.cutT / 2.6) * 1.6 - .3 ? .4 : 2.2)
        : .06;
      r.light.intensity = Math.max(0, r.light.intensity - dt * 10);
      r.rotorV = Math.max(0, r.rotorV - dt * 4);
      r.rotor.rotation.y += r.rotorV * dt;
    }
  }
  // 旋转件:起重机/货轮雷达 + 仓库排风扇
  for (const s of spinners) s.obj.rotation.y += s.speed * dt;
  // 货轮随涌浪起伏(Saltline hullGrp 摇摆)
  if (shipGrp) {
    shipGrp.position.y = Math.sin(t * .55) * .13;
    shipGrp.rotation.z = Math.sin(t * .43 + 1.2) * .011;
  }
  // 远景海鸥群:绕海面盘旋 + 扑翅
  if (flock) {
    for (const b of flock.children) {
      const u = b.userData;
      u.ang += u.sp * dt;
      b.position.set(Math.cos(u.ang) * u.r, u.h + Math.sin(u.phase + t * .7) * 1.2, Math.sin(u.ang) * u.r);
      b.rotation.y = -u.ang + Math.PI / 2;
      const flap = Math.sin(t * 7 + u.phase) * .45;
      u.wl.rotation.z = flap; u.wr.rotation.z = -flap;
    }
  }
  // 环境音调度(Saltline ambient scheduler:雾角 40-70s / 鸥鸣 9-25s / 箱体撞响 28-62s)
  ambient.fog -= dt;
  if (ambient.fog <= 0) { ambient.fog = rand(40, 70); AudioFX.horn(); }
  ambient.gull -= dt;
  if (ambient.gull <= 0) { ambient.gull = rand(9, 25); AudioFX.gull(); }
  ambient.bang -= dt;
  if (ambient.bang <= 0) { ambient.bang = rand(28, 62); AudioFX.bang(); }
  if (beacon.visible) {
    beacon.getObjectByProperty('type', 'Sprite').scale.setScalar(4 + Math.sin(t * 3) * .8);
    beaconLight.intensity = 9 + Math.sin(t * 3) * 3;
  }
  if (navLight) navLight.material.opacity = (Math.sin(t * 2.2) > .3) ? 1 : .12;
  // 受伤红晕
  const hurtRecent = clamp(1 - (game.elapsed - game.lastHurt) / 1.1, 0, 1);
  const lowHp = game.hp < 32 ? .3 + Math.sin(t * 5) * .12 : 0;
  damageAlpha = lerp(damageAlpha, Math.max(hurtRecent * .85, lowHp), Math.min(1, dt * 6));
  $('jm-damage').style.opacity = damageAlpha.toFixed(3);
  // 计时
  const timerEl = $('jm-timer');
  const txt = fmtTime(game.remaining);
  if (timerEl.textContent !== txt) timerEl.textContent = txt;
  timerEl.classList.toggle('jm-timer-warn', game.remaining <= 60);
  // 撤离判定
  if (game.extract && player.pos.distanceTo(EXTRACT) < 4.2) win();
}

/* ============================================================
   输入
   ============================================================ */
const stickVec = { x: 0, y: 0 };
function bindInput() {
  // 触摸守卫:触屏操作后浏览器会补发模拟 mouse 事件,700ms 内全部忽略,
  // 否则点触屏按钮会被当成"全局开火"(切枪/换弹被幻影射击吞掉的根因)
  let touchGuardUntil = 0;
  const guardTouch = () => { touchGuardUntil = performance.now() + 700; };
  window.addEventListener('touchstart', guardTouch, true);
  window.addEventListener('touchend', guardTouch, true);
  window.addEventListener('touchmove', guardTouch, true);
  window.addEventListener('keydown', e => {
    if (phase.cur !== 'playing' && phase.cur !== 'paused') return;
    keys[e.code] = true;
    if (phase.cur === 'playing') {
      if (e.code === 'Space') { e.preventDefault(); touchJumpQueued = true; }
      if (e.code === 'KeyR') startReload();
      if (e.code === 'ArrowLeft') { e.preventDefault(); kbLeft = true; }
      if (e.code === 'ArrowRight') { e.preventDefault(); kbRight = true; }
      if (e.code === 'ArrowUp') { e.preventDefault(); kbUp = true; }
      if (e.code === 'ArrowDown') { e.preventDefault(); kbDown = true; }
      if (e.code === 'KeyQ' || e.code === 'Digit2') {
        // Q 循环:步枪 → 手枪 → 长铳(未解锁则只在步枪/手枪间切)
        const order = sniperUnlocked ? ['rifle', 'pistol', 'sniper'] : ['rifle', 'pistol'];
        switchWeapon(order[(order.indexOf(curWeapon) + 1) % order.length]);
      }
      if (e.code === 'Digit3') {
        if (sniperUnlocked) switchWeapon('sniper');
        else showTip('长铳还没投放——切断三处中继后由指挥中心空投', 2.6);
      }
      if (e.code === 'Digit1') switchWeapon('rifle');
      // 调试用:直接解锁并切到长铳(方便调参数),不影响正常解锁流程
      if (e.code === 'KeyJ') {
        sniperUnlocked = true;
        WEAPONS.sniper.mag = Math.max(WEAPONS.sniper.mag, 5);
        WEAPONS.sniper.reserve = Math.max(WEAPONS.sniper.reserve, 15);
        if (curWeapon !== 'sniper') switchWeapon('sniper');
        showTip('调试:长铳已解锁(J 键)', 1.6);
      }
      if (e.code === 'KeyM') toggleMap();
      if (e.code === 'Escape' && mapOpen) toggleMap(false);
      else if (e.code === 'Escape' && !IS_TOUCH && !document.pointerLockElement) pauseGame();
      if (e.code === 'Tab') { e.preventDefault(); $('jm-nav-panel').classList.add('jm-open'); }
    }
    if (e.code === 'Escape' && phase.cur === 'paused') resumeGame();
  });
  window.addEventListener('keyup', e => {
    keys[e.code] = false;
    if (e.code === 'ArrowLeft') kbLeft = false;
    if (e.code === 'ArrowRight') kbRight = false;
    if (e.code === 'ArrowUp') kbUp = false;
    if (e.code === 'ArrowDown') kbDown = false;
    if (e.code === 'Tab') $('jm-nav-panel').classList.remove('jm-open');
  });

  stage.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('mousemove', e => {
    if (phase.cur !== 'playing') return;
    if (performance.now() < touchGuardUntil) return;
    const dragLook = noLockMode && (e.buttons & 2) !== 0;
    if (!document.pointerLockElement && !dragLook) return;
    const s = .0021 * settings.sens * (adsT > .5 ? .62 : 1);
    player.yaw -= e.movementX * s;
    player.pitch = clamp(player.pitch - e.movementY * s, -1.45, 1.45);
  });
  document.addEventListener('mousedown', e => {
    if (phase.cur !== 'playing') return;
    if (performance.now() < touchGuardUntil) return; // 触屏按钮操作后的模拟鼠标不触发射击
    // 触屏笔记本同样走鼠标路径;指针锁定改为"附带尝试"——按下永远计入开火,
    // 不再被锁定流程拦截(修复:锁定挂起/失败的环境里第一击无效 → 开不了火)
    if (!document.pointerLockElement && !noLockMode) lockPointer();
    if (e.button === 0) firing = true;
    if (e.button === 2) adsHold = true;
  });
  document.addEventListener('mouseup', e => {
    if (e.button === 0) firing = false;
    if (e.button === 2) adsHold = false;
  });
  document.addEventListener('pointerlockchange', () => {
    if (document.pointerLockElement) lockEverWorked = true;
    // 从未锁定成功过(降级模式)时,锁定状态抖动不应触发暂停
    if (!document.pointerLockElement && phase.cur === 'playing' && !IS_TOUCH && !noLockMode) pauseGame();
  });
  renderer.domElement.addEventListener('click', () => {
    if (phase.cur === 'playing' && !document.pointerLockElement && performance.now() >= touchGuardUntil) lockPointer();
  });

  /* 触屏(常驻绑定:手机 / 触屏本 / 窄窗口通用,桌面鼠标互不干扰) */
  {
    let stickId = null, lookId = null, lookLast = null;
    const stickEl = $('jm-stick'), knob = $('jm-stick-knob');
    const zone = { x: 0, y: 0 };
    stage.addEventListener('touchstart', e => {
      if (phase.cur !== 'playing') return;
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.target.closest('.jm-tbtn') || t.target.closest('a')) continue;
        const r = stage.getBoundingClientRect();
        const lx = t.clientX - r.left, ly = t.clientY - r.top;
        if (stickId === null && lx < r.width * .42 && ly > r.height * .2) {
          stickId = t.identifier;
          zone.x = lx; zone.y = ly;
          stickEl.style.left = (lx - 52) + 'px';
          stickEl.style.bottom = 'auto';
          stickEl.style.top = (ly - 52) + 'px';
        } else if (lookId === null) {
          lookId = t.identifier;
          lookLast = { x: t.clientX, y: t.clientY };
        }
      }
    }, { passive: false });
    stage.addEventListener('touchmove', e => {
      if (phase.cur !== 'playing') return;
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.identifier === stickId) {
          const r = stage.getBoundingClientRect();
          let dx = (t.clientX - r.left) - zone.x, dy = (t.clientY - r.top) - zone.y;
          const d = Math.hypot(dx, dy);
          if (d > 46) { dx *= 46 / d; dy *= 46 / d; }
          knob.style.transform = `translate(${dx}px,${dy}px)`;
          stickVec.x = dx / 46; stickVec.y = dy / 46;
        } else if (t.identifier === lookId && lookLast) {
          const s = .0042 * settings.sens;
          player.yaw -= (t.clientX - lookLast.x) * s;
          player.pitch = clamp(player.pitch - (t.clientY - lookLast.y) * s, -1.45, 1.45);
          lookLast = { x: t.clientX, y: t.clientY };
        }
      }
    }, { passive: false });
    const endTouch = e => {
      for (const t of e.changedTouches) {
        if (t.identifier === stickId) {
          stickId = null; stickVec.x = 0; stickVec.y = 0;
          knob.style.transform = 'translate(0,0)';
          const st = $('jm-stick');
          st.style.left = '74px'; st.style.top = 'auto'; st.style.bottom = '84px';
        }
        if (t.identifier === lookId) { lookId = null; lookLast = null; }
      }
    };
    stage.addEventListener('touchend', endTouch);
    stage.addEventListener('touchcancel', endTouch);

    document.querySelectorAll('.jm-tbtn[data-act]').forEach(btn => {
      const act = btn.dataset.act;
      const isPause = act === 'pause';
      btn.addEventListener('touchstart', e => {
        e.preventDefault(); e.stopPropagation();
        if (isPause) { if (phase.cur === 'playing') pauseGame(); return; }
        if (act === 'fire') touchFire = true;
        if (act === 'ads') { touchAds = !touchAds; btn.classList.toggle('jm-on', touchAds); }
        if (act === 'reload') startReload();
        if (act === 'swap') {
          const order2 = sniperUnlocked ? ['rifle', 'pistol', 'sniper'] : ['rifle', 'pistol'];
          switchWeapon(order2[(order2.indexOf(curWeapon) + 1) % order2.length]);
        }
        if (act === 'jump') touchJumpQueued = true;
        if (act === 'crouch') { touchCrouch = !touchCrouch; btn.classList.toggle('jm-on', touchCrouch); }
        if (act === 'use') touchUse = true;
        if (phase.cur === 'playing') AudioFX.resume();
      }, { passive: false });
      btn.addEventListener('touchend', e => {
        e.preventDefault();
        if (act === 'fire') touchFire = false;
        if (act === 'use') touchUse = false;
      }, { passive: false });
    });
  }
}
let lockEverWorked = false; // 本次会话指针锁定是否成功过(ESC 冷却期内的重锁失败不该永久降级)
function lockPointer() {
  if (noLockMode) return; // 本环境从未锁定成功、已降级:不再重复请求(按住右键拖动转视角)
  try {
    const p = renderer.domElement.requestPointerLock();
    if (p && p.catch) p.catch(() => {
      if (lockEverWorked) return; // 锁定功能正常,只是处于浏览器 ESC 冷却期:下次点击会重试
      noLockMode = true;
      if (phase.cur === 'playing') showTip('当前环境不支持锁定鼠标:按住右键拖动转视角,左键开火', 5);
    });
    // 兜底:某些环境请求静默挂起(既不锁定也不报错),800ms 后仍无锁定即降级
    setTimeout(() => {
      if (phase.cur === 'playing' && !document.pointerLockElement && !noLockMode && !lockEverWorked) {
        noLockMode = true;
        showTip('当前环境不支持锁定鼠标:按住右键拖动转视角,左键开火', 5);
      }
    }, 800);
  } catch (e) { noLockMode = true; }
}
document.addEventListener('pointerlockerror', () => {
  if (lockEverWorked) return; // 同上:冷却期瞬时失败不永久降级
  noLockMode = true;
  if (phase.cur === 'playing') showTip('当前环境不支持锁定鼠标:按住右键拖动转视角,左键开火', 5);
});

/* ============================================================
   流程控制
   ============================================================ */
function setPhase(p) {
  phase.cur = p;
  stage.classList.toggle('jm-playing', p === 'playing');
  stage.scrollTop = 0; stage.scrollLeft = 0; // 防御:内部滚动容器归零
  stage.classList.toggle('jm-menu-open', p === 'menu' || p === 'loading');
  if (p !== 'playing') {
    const np = $('jm-nav-panel'); if (np) np.classList.remove('jm-open'); // 换阶段收起任务面板
    if (mapOpen) toggleMap(false); // 换阶段关闭地图
  }
  if (gun) gun.visible = (p === 'playing' || p === 'paused') && curWeapon === 'rifle';
  if (gunPistol) gunPistol.visible = (p === 'playing' || p === 'paused') && curWeapon === 'pistol';
}
function startGame() {
  AudioFX.init(); AudioFX.resume();
  /* 长铳的换弹/拉栓声:实录音频(路径相对脚本解析,部署到子目录也不会错) */
  try {
    const base = new URL('../jimao/audio/', import.meta.url).href;
    for (const n of ['awm-shot', 'awm-bolt-open', 'awm-bolt-close']) AudioFX.loadSample(n, base + n + '.mp3');
  } catch (e) { console.warn('[jimao] 长铳音频路径解析失败', e); }
  resetGame();
  const menuEl = $('jm-menu');
  menuEl.classList.add('jm-exit');
  setTimeout(() => { menuEl.hidden = true; menuEl.classList.remove('jm-exit'); }, 400);
  $('jm-pause').hidden = true;
  $('jm-result').hidden = true;
  $('jm-hud').hidden = false;
  if (IS_TOUCH || innerWidth < 700) $('jm-touch').hidden = false; // 窄屏窗口也给出触屏按钮
  AudioFX.ambStart();
  setPhase('playing');
  lockPointer(); // 纯平板上会失败 → noLockMode 降级,不影响触屏操作
}
function resetGame() {
  game.elapsed = 0; game.remaining = MISSION_TIME;
  game.hp = 100; game.lastHurt = -99;
  game.mag = 30; game.reserve = 60;
  game.kills = 0; game.shots = 0; game.hits = 0;
  game.relaysDone = 0; game.extract = false; game.firstContact = false; game.lowSaid = false;
  sniperUnlocked = false; WEAPONS.sniper.mag = 0;
  if (curWeapon === 'sniper') { curWeapon = 'rifle'; game.mag = WEAPONS.rifle.mag; game.reserve = WEAPONS.rifle.reserve; }
  if (gunSniper) gunSniper.visible = false;
  navStateKey = ''; if (navDots.length) updateNav(); // 重置左侧任务导航
  if (mapOpen) toggleMap(false);
  game.introFired = [false, false, false, false];
  game.warn60 = false; game.tipReload = false;
  player.pos.set(-66, 0, 54); player.vy = 0; player.grounded = true;
  player.yaw = 0; player.pitch = 0; player.dead = false;
  player.eyeH = 1.66; player.moveFactor = 0;
  firing = false; adsHold = false; adsT = 0; touchAds = false; touchFire = false; touchUse = false; touchCrouch = false;
  recoilPitch = 0; recoilHeat = 0; gunKick = 0; spreadVis = .012;
  reloading = false; reloadT = 0; dryPlayed = false; autoReloadT = -1;
  boltLocked = false; flashT = 0; fingerT = 0;
  lastShot = -1; prevFiring = false; sprintT = 0; boltT = 9; gunKick = 0;
  curWeapon = 'rifle'; prevFiring = false; switchT = -1;
  WEAPONS.rifle.mag = 30; WEAPONS.rifle.reserve = 60;
  WEAPONS.pistol.mag = 12; WEAPONS.pistol.reserve = 12;
  spawnSupplies(); supplyRespawnT = 0; // 每局在地图上随机投放弹药/医疗补给
  ambient.fog = rand(26, 60); ambient.gull = rand(8, 22); ambient.bang = rand(24, 55);
  if (gunPistol) gunPistol.visible = false;
  diff = DIFFS[settings.difficulty] || DIFFS.normal;
  subQ.length = 0; subShowing = false; subT = 0;
  $('jm-sub').classList.remove('jm-show');
  $('jm-tip').hidden = true; tipT = 0;
  $('jm-obj-ext').hidden = true;
  beacon.visible = false;
  relays.forEach(r => {
    r.done = false; r.progress = 0;
    r.rotorV = 6; r.cutT = -1;
    r.light.intensity = 1.8;
    r.ring.material.color.setHex(0x36e0ff);
    r.light.color.setHex(0x36e0ff);
    r.strip.material.emissive.setHex(0x36e0ff);
    const obj = $('jm-obj-' + r.idx);
    obj.classList.remove('jm-done', 'jm-active');
  });
  $('jm-obj-0').classList.add('jm-active');
  resetWaves(); // 先移除上一局的动态增援(锈犬/夜鸥没有 reset),再重置巡逻兵
  enemies.forEach(e => e.reset());
  $('jm-timer').textContent = fmtTime(MISSION_TIME);
  $('jm-timer').classList.remove('jm-timer-warn');
  updateAmmoHUD(); updateHealthHUD();
  $('jm-prompt').hidden = true;
  damageAlpha = 0; $('jm-damage').style.opacity = 0;
  const touchUseBtn = document.querySelector('.jm-tbtn-use');
  if (touchUseBtn) touchUseBtn.hidden = true;
}
function pauseGame() {
  if (phase.cur !== 'playing') return;
  setPhase('paused');
  $('jm-pause').hidden = false;
  if (document.pointerLockElement) document.exitPointerLock();
  AudioFX.ambStop();
}
function resumeGame() {
  if (phase.cur !== 'paused') return;
  $('jm-pause').hidden = true;
  $('jm-modal').hidden = true;
  AudioFX.ambStart(); AudioFX.resume();
  setPhase('playing');
  if (!IS_TOUCH) lockPointer();
}
function win() {
  if (phase.cur !== 'playing') return;
  setPhase('win');
  if (document.pointerLockElement) document.exitPointerLock();
  AudioFX.ambStop(); AudioFX.win();
  $('jm-hud').hidden = true;
  $('jm-touch').hidden = true;
  const title = $('jm-result-title');
  title.textContent = '任务完成 · 撤离成功';
  title.classList.remove('jm-bad');
  $('jm-result-desc').textContent = WIN_TEXT;
  const acc = game.shots ? Math.round(game.hits / game.shots * 100) : 0;
  $('jm-result-stats').innerHTML =
    `<div><span>行动用时</span><b>${fmtTime(game.elapsed)}</b></div>` +
    `<div><span>击倒敌人</span><b>${game.kills} / ${ENEMY_DEFS.length + waveSpawnTotal}</b></div>` +
    `<div><span>命中率</span><b>${acc}%</b></div>` +
    `<div><span>剩余生命</span><b>${Math.round(game.hp)}</b></div>`;
  renderRating();
  $('jm-result').hidden = false;
  try {
    const best = JSON.parse(localStorage.getItem('jm-best') || 'null');
    if (!best || game.elapsed < best.t) localStorage.setItem('jm-best', JSON.stringify({ t: game.elapsed, k: game.kills }));
  } catch (e) { }
}
function lose(desc) {
  if (phase.cur !== 'playing') return;
  setPhase('lose');
  player.dead = true;
  if (document.pointerLockElement) document.exitPointerLock();
  AudioFX.ambStop(); AudioFX.lose();
  $('jm-hud').hidden = true;
  $('jm-touch').hidden = true;
  const title = $('jm-result-title');
  title.textContent = '任务失败';
  title.classList.add('jm-bad');
  $('jm-result-desc').textContent = desc;
  $('jm-result-stats').innerHTML =
    `<div><span>坚持时间</span><b>${fmtTime(game.elapsed)}</b></div>` +
    `<div><span>击倒敌人</span><b>${game.kills} / ${ENEMY_DEFS.length + waveSpawnTotal}</b></div>`;
  $('jm-result').hidden = false;
}

/* 弹窗 */
function openModal(title, html) {
  $('jm-modal-title').textContent = title;
  $('jm-modal-body').innerHTML = html;
  $('jm-modal').hidden = false;
  AudioFX.ui();
}
function closeModal() { $('jm-modal').hidden = true; }
function settingsHTML() {
  return `
    <div class="jm-set-row"><label>鼠标 / 视角灵敏度</label><input type="range" id="jm-set-sens" min="0.4" max="2" step="0.05" value="${settings.sens}"><b id="jm-set-sens-v">${Number(settings.sens).toFixed(2)}</b></div>
    <div class="jm-set-row"><label>音量</label><input type="range" id="jm-set-vol" min="0" max="1" step="0.05" value="${settings.vol}"><b id="jm-set-vol-v">${Number(settings.vol).toFixed(2)}</b></div>
    <div class="jm-set-row"><label>难度</label><select id="jm-set-diff">
      <option value="easy"${settings.difficulty === 'easy' ? ' selected' : ''}>简单(侦察渗入)</option>
      <option value="normal"${settings.difficulty === 'normal' ? ' selected' : ''}>普通</option>
      <option value="hard"${settings.difficulty === 'hard' ? ' selected' : ''}>困难(锈锚精锐)</option>
    </select></div>
    <div class="jm-set-row"><label>画质</label><select id="jm-set-q">
      <option value="high"${settings.quality === 'high' ? ' selected' : ''}>高(阴影 + 全特效)</option>
      <option value="mid"${settings.quality === 'mid' ? ' selected' : ''}>中</option>
      <option value="low"${settings.quality === 'low' ? ' selected' : ''}>低(流畅优先)</option>
    </select></div>
    <p style="font-size:12px;color:#6d757e;margin-top:10px;">设置即时生效并保存在本地浏览器。</p>`;
}
function bindSettings() {
  const sens = $('jm-set-sens'), vol = $('jm-set-vol'), q = $('jm-set-q'), df = $('jm-set-diff');
  if (!sens) return;
  sens.addEventListener('input', () => { settings.sens = +sens.value; $('jm-set-sens-v').textContent = settings.sens.toFixed(2); saveSettings(); });
  vol.addEventListener('input', () => { settings.vol = +vol.value; $('jm-set-vol-v').textContent = settings.vol.toFixed(2); AudioFX.setVol(settings.vol); saveSettings(); });
  q.addEventListener('change', () => { settings.quality = q.value; saveSettings(); applyQuality(); });
  if (df) df.addEventListener('change', () => { settings.difficulty = df.value; diff = DIFFS[settings.difficulty] || DIFFS.normal; saveSettings(); });
}
function bindUI() {
  $('jm-btn-start').addEventListener('click', () => { AudioFX.init(); AudioFX.ui(); startGame(); });
  $('jm-btn-again').addEventListener('click', () => { AudioFX.ui(); startGame(); });
  $('jm-btn-resume').addEventListener('click', () => { AudioFX.ui(); resumeGame(); });
  $('jm-btn-restart').addEventListener('click', () => { AudioFX.ui(); startGame(); });
  $('jm-btn-help').addEventListener('click', () => openModal('操作说明', `
    <h3>移动</h3><b>W A S D</b> 移动 · <b>SHIFT</b> 冲刺 · <b>SPACE</b> 跳跃 · <b>C</b> 蹲伏(蹲伏更难被察觉)
    <h3>备用通道</h3><b>← → ↑ ↓</b> 转动视角(鼠标异常时可用)
    <h3>战斗</h3><b>左键</b> 开火(全自动) · <b>右键</b> 全息瞄准 · <b>R</b> 换弹 · 爆头一枪倒地
    <h3>任务</h3>走近中继装置,按住 <b>E</b> 约 2 秒切断;切断全部三处后,前往四号泊位登船撤离。
    <h3>提示</h3>枪声会惊动 45 米内的巡逻兵;利用集装箱转角和仓库掩体周旋;05:42 内完成全部任务。`));
  $('jm-btn-about').addEventListener('click', () => openModal('项目介绍', `
    <h3>几猫港区 Jimao Port</h3>
    一个跑在浏览器里的第一人称射击任务关卡:雨夜、逆光、集装箱迷宫、龙门吊与货轮。
    <h3>技术</h3>Three.js r152 渲染,全部贴图(集装箱、路面、雨、枪口焰)与音效(WebAudio 合成)均由代码实时生成,零外部资源、零联网、开箱即玩。
    <h3>致意</h3>玩法概念致敬小红书 @7Hui 的「几猫」网页 FPS 演示视频——本页面为独立复刻练习,与原作者无关。「3A大作」是个玩笑,摸鱼要适度。`));
  $('jm-btn-settings').addEventListener('click', () => { openModal('设置', settingsHTML()); bindSettings(); });
  $('jm-btn-psettings').addEventListener('click', () => { openModal('设置', settingsHTML()); bindSettings(); });
  $('jm-modal-close').addEventListener('click', closeModal);
  document.addEventListener('visibilitychange', () => { if (document.hidden && phase.cur === 'playing') pauseGame(); });
  window.addEventListener('resize', onResize);
}
function onResize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (viewCam) { viewCam.aspect = w / h; viewCam.updateProjectionMatrix(); }
  if (composer) {
    composer.setSize(w, h);
    if (gradePass) gradePass.uniforms.uAspect.value = w / h;
  }
}

/* ============================================================
   画质
   ============================================================ */
function applyQuality() {
  const q = settings.quality;
  const dpr = Math.min(window.devicePixelRatio || 1, q === 'high' ? 1.75 : q === 'mid' ? 1.4 : 1.1);
  renderer.setPixelRatio(dpr);
  renderer.shadowMap.enabled = q !== 'low';
  sun.shadow.mapSize.setScalar(q === 'high' ? 2048 : q === 'mid' ? 1024 : 512);
  if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  // 双层雨:低画质只留近层
  if (rainLayers.length) {
    rainLayers[0].lines.visible = q !== 'low';
    if (rainLayers[1]) rainLayers[1].lines.visible = q !== 'low';
  }
  // 平面反射:高/中开启,低画质降级为光泽材质
  const useRefl = q !== 'low' && !!reflRT;
  reflEnabled = useRefl;
  if (!useRefl && groundUniforms) groundUniforms.uReflOn.value = 0;
  if (seaMesh) seaMesh.material = useRefl ? reflMatSea : seaFallbackMat;
  // 后期链:低画质关 bloom 与体积光(调色保留,单 pass 开销小)
  if (bloomPass) bloomPass.enabled = q !== 'low';
  if (godRayPass) godRayPass.enabled = q !== 'low';
  if (q === 'low' && lampLights.length) {
    lampLights.forEach((l, i) => { l.visible = i % 2 === 0; });
  } else lampLights.forEach(l => { l.visible = true; });
  scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
  onResize();
}

/* ============================================================
   加载 & 主循环
   ============================================================ */
function setLoading(pct, msg) {
  $('jm-loading-fill').style.width = pct + '%';
  if (msg) $('jm-loading-sub').textContent = msg;
}

/* 菜单运镜:贴地穿行堆场巷道(attract mode) */
const MENU_PATH = [
  { p: [-64, 1.8, 48], l: [-38, 1.9, 44] },
  { p: [-40, 1.8, 44], l: [-27, 1.8, 16] },
  { p: [-27, 1.8, 15], l: [-36, 1.7, -6] },
  { p: [-36, 1.7, -6], l: [-70, 1.8, -6] },
  { p: [-70, 1.8, -6], l: [-70, 1.8, -16] },
  { p: [-70, 1.8, -16], l: [-70, 1.8, 28] },
  { p: [-70, 1.8, 28], l: [-64, 1.8, 48] },
];
let menuT = 0;
function menuCamera(dt) {
  menuT += dt * .3;
  const n = MENU_PATH.length;
  const f = ((menuT % n) + n) % n;
  const i = Math.floor(f), t = ss(0, 1, f - i);
  const a = MENU_PATH[i], b = MENU_PATH[(i + 1) % n];
  camera.position.set(
    lerp(a.p[0], b.p[0], t),
    lerp(a.p[1], b.p[1], t) + Math.sin(menuT * 7) * .02,
    lerp(a.p[2], b.p[2], t)
  );
  _v1.set(lerp(a.l[0], b.l[0], t), lerp(a.l[1], b.l[1], t), lerp(a.l[2], b.l[2], t));
  camera.lookAt(_v1);
}

let lastT = performance.now();
let nowSec = 0;
function loop(t) {
  requestAnimationFrame(loop);
  // 调试:冻结实时循环,只由 __jm.tick(dt) 推进(截图核对动画用)
  if (window.__jmFreeze) { lastT = t; return; }
  const dt = Math.min(.05, Math.max(0, (t - lastT) / 1000)); // 时间戳倒退(异常环境)时按 0 处理,防止 NaN/负数渗入动画
  lastT = t;
  nowSec = t / 1000;
  updateSky(dt); // 天空时间/片状闪电:全阶段驱动(菜单里云也在飘)
  if (phase.cur === 'playing') update(dt);
  else if (phase.cur === 'menu' || phase.cur === 'loading') {
    menuCamera(dt);
    updateRain(dt);
    const tt = nowSec;
    fireFlames.forEach((f, i) => {
      f.flame.scale.set(1.4 + Math.sin(tt * 9 + i * 2) * .18, 1.9 + Math.sin(tt * 12 + i) * .3, 1);
      f.pl.intensity = 6 + Math.sin(tt * 11 + i * 3) * 2;
    });
    if (navLight) navLight.material.opacity = (Math.sin(tt * 2.2) > .3) ? 1 : .12;
    for (const r of relays) {
      const s = 1 + Math.sin(tt * 2.4 + r.idx) * .14;
      r.ring.scale.setScalar(s);
    }
  }
  updateMist(dt);
  updateReflector();
  AudioFX.setIndoor(underRoof(camera.position.x, camera.position.z));
  // 眼睛适应:每 30 帧测一次场景 log 平均亮度得到目标曝光,逐帧向目标平滑(τ=1.5s,同原版 adaptTau)
  if (adaptRT && composer) {
    adaptFrame++;
    if (adaptFrame % 30 === 0) {
      try {
        const prevRT = renderer.getRenderTarget();
        renderer.setRenderTarget(adaptRT);
        renderer.render(scene, camera);
        // 浮点帧缓冲只保证 FLOAT 回读:three 的 readRenderTargetPixels 对 HalfFloat 目标用 HALF_FLOAT,
        // 在 ANGLE/D3D11 上会静默失败(缓冲全 0 → 曝光永远压到下限)。这里直接按 FLOAT 读。
        gl.readPixels(0, 0, 64, 36, gl.RGBA, gl.FLOAT, adaptBuf);
        renderer.setRenderTarget(prevRT);
        let sum = 0, wsum = 0;
        for (let y = 0; y < 36; y++) for (let x = 0; x < 64; x++) {
          const i = (y * 64 + x) * 4;
          const lum = .2126 * adaptBuf[i] + .7152 * adaptBuf[i + 1] + .0722 * adaptBuf[i + 2];
          const w = 1 + 3 * (1 - Math.hypot(x - 32, y - 18) / 40);
          sum += Math.log2(Math.max(Number.isFinite(lum) ? lum : 0, 1e-4)) * w; wsum += w;
        }
        const avg = Math.pow(2, sum / wsum);
        adaptTarget = clamp(1.1 * Math.pow(ADAPT_KEY / Math.max(avg, 1e-4), .85), ADAPT_MIN, ADAPT_MAX);
        if (!adaptInit) { adaptExp = adaptTarget; adaptInit = true; } // 首次测光直接到位,避免开场渐变
        adaptLast = { avg: +avg.toFixed(4), target: +adaptTarget.toFixed(3), exp: +adaptExp.toFixed(3), stats: meterStats(adaptBuf) };
      } catch (e) { /* 测光失败:沿用上一次曝光 */ }
    }
    adaptExp += (adaptTarget - adaptExp) * (1 - Math.exp(-dt / 1.5));
  }
  // 太阳屏幕位置 + 遮挡测试:体积光与光斑共用
  let sunVis = 0;
  if (godRayPass || gradePass) {
    _sunNdc.copy(sunDir).multiplyScalar(700).project(camera);
    const front = _sunNdc.z < 1;
    if (front) {
      volRay.set(camera.position, sunDir);
      volRay.far = 700;
      sunVis = volRay.intersectObjects(occluders, false).length > 0 ? .12 : 1;
    }
    const su = new THREE.Vector2(_sunNdc.x * .5 + .5, _sunNdc.y * .5 + .5);
    if (godRayPass) {
      godRayPass.uniforms.uSunUv.value.copy(su);
      godRayPass.uniforms.uVisible.value = sunVis;
    }
  }
  // 调色合成的逐帧联动参数(受击/低血/ADS/闪电/太阳)
  if (gradePass) {
    gradePass.uniforms.uTime.value = nowSec;
    gradePass.uniforms.uDamage.value = damageAlpha;
    gradePass.uniforms.uLowHealth.value = (phase.cur === 'playing' && game.hp < 32) ? clamp(1 - game.hp / 32, 0, 1) * .9 : 0;
    gradePass.uniforms.uAds.value = adsT;
    gradePass.uniforms.uFlash.value = 0; // 预留:受击/爆炸闪白(当前无来源,切勿接雷电——会整屏发白)
    gradePass.uniforms.uSunUv.value.set(_sunNdc.x * .5 + .5, _sunNdc.y * .5 + .5);
    gradePass.uniforms.uSunVis.value = sunVis;
    gradePass.uniforms.uExposure.value = adaptExp;
  }
  renderFrame();
}

/* 预热视角模型:先把两把枪的材质着色器编好(枪的补光随当前武器切换——步枪不挂灯 / 手枪挂 viewKey + viewHemi,
   两种灯光组合各有一份程序),再用完整的后期链真实地渲一帧,把后期各遍的首帧工作也一并做掉。
   枪要到点击开始后才第一次显示,不预热的话开局头几帧每帧要卡 1 秒上下 */
function warmViewModels() {
  if (!viewCam) return;
  const compile = (root, lightsOn) => {
    viewKey.visible = viewHemi.visible = lightsOn;
    pacHemi.visible = false;
    try { renderer.compile(root, viewCam, scene); } catch (e) { console.warn('[jimao] 视角模型着色器预热失败(不影响游戏)', e); }
  };
  compile(gun, false);
  if (gunSniper) compile(gunSniper, false);
  if (gunPistol) compile(gunPistol, false);
  // 完整渲一帧(菜单状态下枪是隐藏的,临时显示)
  const vis = [gun.visible, gunPistol ? gunPistol.visible : false];
  const menuShot = phase.cur === 'menu';
  gun.visible = curWeapon === 'rifle';
  if (gunPistol) gunPistol.visible = curWeapon === 'pistol';
  syncViewModel();
  viewKey.visible = viewHemi.visible = false; pacHemi.visible = PAC_LIGHT.hemi > 0; pacHemi.intensity = PAC_LIGHT.hemi;
  try { renderFrame(); } catch (e) { console.warn('[jimao] 视角模型预热渲染失败(不影响游戏)', e); }
  if (menuShot) { gun.visible = vis[0]; if (gunPistol) gunPistol.visible = vis[1]; }
}
async function boot() {
  try {
    // 直接挂到 body:博客内容容器若带 transform/filter,fixed 会退化为相对定位(舞台被侧栏推歪)
    if (stage.parentElement && stage.parentElement !== document.body) document.body.appendChild(stage);
    // 主题祖先若带 transform/filter,position:fixed 会退化为相对定位 → 逐个清除
    let anc = stage.parentElement;
    while (anc && anc !== document.body) {
      const cs = getComputedStyle(anc);
      if (cs.transform !== 'none' || cs.filter !== 'none' || cs.perspective !== 'none' || (cs.willChange || '').includes('transform') || (cs.contain || '').includes('paint')) {
        anc.style.transform = 'none';
        anc.style.filter = 'none';
        anc.style.willChange = 'auto';
        anc.style.contain = 'none';
      }
      anc = anc.parentElement;
    }
    setLoading(4, '正在准备脊峰画面');
    const t0 = performance.now();
    bakeSkyEnvironment(); // Saltline Vy:天空 → PMREM 环境贴图
    // —— Saltline 后期链:HDR 场景 → UnrealBloom → 调色合成 ——
    try {
      let EffectComposer = null, RenderPass = null, ShaderPass = null, UnrealBloomPass = null;
      ({ EffectComposer } = await import('/js/lib/addons/postprocessing/EffectComposer.js'));
      ({ RenderPass } = await import('/js/lib/addons/postprocessing/RenderPass.js'));
      ({ ShaderPass } = await import('/js/lib/addons/postprocessing/ShaderPass.js'));
      ({ UnrealBloomPass } = await import('/js/lib/addons/postprocessing/UnrealBloomPass.js'));
      if (renderer.capabilities.isWebGL2) {
        const size = renderer.getDrawingBufferSize(new THREE.Vector2());
        const rt = new THREE.WebGLRenderTarget(size.x, size.y, {
          type: THREE.HalfFloatType,
          samples: settings.quality === 'low' ? 0 : 4,
        });
        composer = new EffectComposer(renderer, rt);
        composer.addPass(new RenderPass(scene, camera));
        viewCam = new THREE.PerspectiveCamera(54, size.x / size.y, .01, 10);
        viewCam.layers.set(1);
        viewCam.matrixAutoUpdate = false; viewCam.matrixWorldAutoUpdate = false;
        viewPass = new RenderPass(scene, viewCam);
        viewPass.clear = false; viewPass.clearDepth = true;
        composer.insertPass(viewPass, 1);
        bloomPass = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), .5, .5, .82);
        composer.addPass(bloomPass);
        godRayPass = new ShaderPass(GODRAY_PASS);
        composer.addPass(godRayPass);
        gradePass = new ShaderPass(GRADE_PASS);
        gradePass.uniforms.uAspect.value = size.x / size.y;
        composer.addPass(gradePass);
        // 眼适应测光 RT
        adaptRT = new THREE.WebGLRenderTarget(64, 36, { type: THREE.HalfFloatType });
        adaptBuf = new Float32Array(64 * 36 * 4);
      }
    } catch (e) {
      console.warn('[jimao] 后期链不可用,回退直渲', e);
    }
    const cset = makeContainerSet();
    const contOpts = { map: cset.map, orm: cset.orm, normalMap: cset.normalMap, tile: [CONTAINER_TILE, 2.6], tint: 1, wet: SL_WET_PAINT, macro: SL_MACRO_STD, env: .78, uvOff: [CONTAINER_TILE / 2, 1.3] };
    matContainer = slSurface(contOpts);   // 实例化堆场箱:底色由实例颜色给
    // 非实例化的集装箱(吊具下 / 甲板上)没有实例颜色,着色模式的底色要自带,否则是白箱
    matContainerTinted = palette.map(hex => slSurface(Object.assign({}, contOpts, { color: hex })));
    matConcrete = slSurface({ color: 0x3a3e45, rough: .95, wet: [.18, .6, .5, .25], macro: [.25, .14, 3, .4] });
    matWood = slSurface({ color: 0x6b543a, rough: .9, wet: [.15, .55, .4, 0], macro: [.3, .16, 4, .45] });
    matDark = slSurface({ color: 0x1a1e24, rough: .7, metal: .2, wet: [.08, .6, .5, .3], macro: [.1, .08, 5, .15] });
    matSteel = slSurface({ color: 0x2a2e36, rough: .65, metal: .35, wet: [0, .75, .6, .5], macro: [.08, .06, 6, 0] });
    matYellow = slSurface({ color: 0xc7902e, rough: .6, wet: SL_WET_PAINT, macro: SL_MACRO_STD });
    // 全同步构建:不依赖任何定时器/rAF,后台标签被强节流也不会卡死
    buildReflector();
    buildGround(); setLoading(16, '正在浇湿港区地面');
    buildContainers(); setLoading(34, '正在堆放集装箱');
    buildWarehouse(); buildWarehouseProps(); setLoading(46, '正在给仓库拉闸');
    buildCrane(-16, -69); buildCrane(45, -62); buildShip(); setLoading(56, '正在唤醒龙门吊与货轮');
    buildProps(); buildClutter(); buildYardGoods(); buildMist(); setLoading(68, '正在点亮码头路灯');
    buildFlock(); // 远景海鸥群
    buildRelays(); buildBeacon(); setLoading(76, '正在部署三处中继');
    buildEnemies(); setLoading(84, '正在安排巡逻兵摸鱼');
    buildGun(); buildPistol(); buildSniper(); buildEffects(); buildDecals(); buildRain(); setLoading(92, '正在给弹匣压入子弹');
    loadGunModels(); // 异步融合 CC0 手枪模;失败或未加载完成时程序化枪模兜底
    makeScopeMask();
    buildCompass(); buildNav(); buildDamageArcs(); buildAmmoPips(); buildWarn(); bindUI(); bindInput(); applyQuality(); bakeMap(); setLoading(98, '正在校准全息瞄具');
    warmViewModels(); // 枪要到点击开始后才第一次显示,趁 loading 把它的着色器先编好,免得开局头几帧卡顿
    // 页面在后台标签里加载时不会派发 resize,渲染缓冲会停在 0×0(画面全黑);主动同步一次
    window.dispatchEvent(new Event('resize'));
    setLoading(100, '行动准备完毕');
    const wait = Math.max(0, 1400 - (performance.now() - t0));
    await new Promise(r => setTimeout(r, wait + 30));
    $('jm-loading').classList.add('jm-hide');
    setTimeout(() => { $('jm-loading').hidden = true; }, 700);
    setPhase('menu');
    $('jm-menu').hidden = false;
    const best = JSON.parse(localStorage.getItem('jm-best') || 'null');
    if (best) {
      $('jm-menu-best').hidden = false;
      $('jm-menu-best').textContent = `最佳战绩 ${fmtTime(best.t)} · 击倒 ${best.k}`;
    }
    lastT = performance.now();
    requestAnimationFrame(loop);
  } catch (err) {
    $('jm-loading-sub').textContent = '初始化失败:' + ((err && err.message) || err);
    console.error(err);
  }
}
boot().catch(err => {
  $('jm-loading-sub').textContent = '初始化失败:' + ((err && err.message) || err);
  console.error(err);
});

/* 供自动化测试与调参使用 */
window.__jm = {
  game, player, enemies, relays, supplies, keys, shoot, startReload, settings, EXTRACT, decals,
  gun: () => gun, pistol: () => gunPistol, sniper: () => gunSniper, shell: () => sniperShell, snd: n => AudioFX.hasSample(n),
  weapon: w => switchWeapon(w), unlockSniper() { sniperUnlocked = true; WEAPONS.sniper.mag = 5; WEAPONS.sniper.reserve = 15; },
  // PAC-9 调参 / 自检:环境反射强度、补光倍率、雨水湿度、部件状态
  pac(o = {}) {
    if (o.env !== undefined) {
      pacEnv = o.env;
      for (const m of PAC_MATS) m.envMapIntensity = (m.name === 'pac9_glove' ? .6 : 1) * pacEnv;
    }
    if (o.key !== undefined) PAC_LIGHT.key = o.key;
    if (o.hemi !== undefined) PAC_LIGHT.hemi = o.hemi;
    if (o.flashInt !== undefined) PAC_FLASH.uInt = o.flashInt;
    if (o.flashHeat !== undefined) PAC_FLASH.uHeat = o.flashHeat;
    if (o.wet !== undefined) SLGUN.wet.value = clamp(o.wet, 0, 1);
    return flashGroup ? {
      env: pacEnv, key: PAC_LIGHT.key, hemi: PAC_LIGHT.hemi, flashInt: PAC_FLASH.uInt, wet: SLGUN.wet.value, tris: SLGUN.tris, mats: PAC_MATS.map(m => m.type + ':' + m.envMapIntensity.toFixed(2)),
      boltZ: +boltMesh.position.z.toFixed(4), boltLocked, mag: magGroup.position.toArray().map(v => +v.toFixed(3)), rounds: roundMesh.visible,
      flash: flashGroup && flashGroup.visible ? +flashGlow.material.opacity.toFixed(2) : 0, gunPos: gun.position.toArray().map(v => +v.toFixed(3)),
    } : null;
  },
  // Saltline 融合增件:波次/新敌人/方向弧/评级/天空
  waveState, triggerWave, resetWaves,
  sky: () => skyMat, thunder, grade: () => gradePass, godRay: () => godRayPass,
  adapt: () => ({ exp: adaptExp, target: adaptTarget, last: adaptLast }), // 眼适应测光诊断
  spawnDog: (x, z) => { const e = new DogEnemy({ x, z }, enemies.length); enemies.push(e); waveSpawnTotal++; return e; },
  spawnGull: (x, z) => { const e = new GullEnemy({ x, z }, enemies.length); enemies.push(e); waveSpawnTotal++; return e; },
  showWarn, showDamageArc, rating: () => ratingFor(),
  setADS(on) { adsHold = !!on; },
  // 自动化测试用:免指针锁定直接开局(嵌入式浏览器里 requestPointerLock 不稳定)
  noLock() { noLockMode = true; }, startGame,
  tick(dt = .016) { update(dt); updateReflector(); renderFrame(); },
  probe(nx, ny) {
    const r2 = new THREE.Raycaster();
    r2.camera = camera;
    r2.setFromCamera(new THREE.Vector2(nx, ny), camera);
    const hits = r2.intersectObjects([worldGroup, enemyRoot], true);
    return hits.slice(0, 3).map(h => ({
      dist: +h.distance.toFixed(1),
      pos: h.point.toArray().map(v => +v.toFixed(1)),
      type: h.object.type,
      instanced: !!h.object.isInstancedMesh,
      mat: h.object.material && h.object.material.type,
    }));
  },
  readPixel(pageX, pageY) {
    const rect = renderer.domElement.getBoundingClientRect();
    const px = Math.floor((pageX - rect.left) * renderer.getPixelRatio());
    const py = Math.floor(rect.height * renderer.getPixelRatio() - (pageY - rect.top) * renderer.getPixelRatio());
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const buf = new Uint8Array(4);
    gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return [...buf];
  },
  scene, renderer, camera,
  layoutCheck() {
    const sels = {
      compass: '.jm-compass', objectives: '.jm-objectives', pauseBtn: '.jm-tbtn-pause',
      sub: '.jm-sub', stick: '.jm-stick', fire: '.jm-tbtn-fire', ads: '[data-act="ads"]',
      reload: '[data-act="reload"]', swap: '[data-act="swap"]', jump: '[data-act="jump"]',
      crouch: '[data-act="crouch"]', use: '.jm-tbtn-use', health: '.jm-health', ammo: '.jm-ammo',
    };
    const boxes = {};
    for (const [k, sel] of Object.entries(sels)) {
      const el = document.querySelector(sel);
      if (!el) { boxes[k] = null; continue; }
      const r = el.getBoundingClientRect();
      boxes[k] = { x: Math.round(r.left), y: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) };
    }
    // 成对交叠检测(可见的都查)
    const names = Object.keys(boxes).filter(k => boxes[k] && boxes[k].r > boxes[k].x && boxes[k].b > boxes[k].y);
    const overlaps = [];
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      const a = boxes[names[i]], b = boxes[names[j]];
      const ox = Math.min(a.r, b.r) - Math.max(a.x, b.x);
      const oy = Math.min(a.b, b.b) - Math.max(a.y, b.y);
      if (ox > 4 && oy > 4) overlaps.push(names[i] + '×' + names[j] + ` (${Math.round(ox)}x${Math.round(oy)})`);
    }
    // 按钮点击区 ≥44×44
    const smallBtns = ['fire', 'ads', 'reload', 'swap', 'jump', 'crouch', 'pauseBtn'].filter(k => boxes[k] && boxes[k].r - boxes[k].x > 2 && (boxes[k].r - boxes[k].x < 44 || boxes[k].b - boxes[k].y < 44));
    const stEl = document.getElementById('jm-stage');
    const stR = stEl.getBoundingClientRect();
    const stageScroll = { top: stEl.scrollTop, left: stEl.scrollLeft };
    // 内部滚动会把子元素 rect 顶出可视区:安全判定计入滚动偏移
    const clippedByScroll = stageScroll.top > 1 || stageScroll.left > 1;
    return {
      stage: { x: Math.round(stR.left), y: Math.round(stR.top), w: Math.round(stR.width), h: Math.round(stR.height) },
      stageScroll,
      scrollHeight: document.documentElement.scrollHeight,
      viewport: [innerWidth, innerHeight],
      overlaps,
      smallBtns,
      inSafeArea: !clippedByScroll && Object.values(boxes).filter(Boolean).every(b => b.x >= 0 && b.y >= 0 && b.r <= innerWidth + 1 && b.b <= innerHeight + 40),
    };
  },
  dbg() { return { phase: phase.cur, elapsed: +game.elapsed.toFixed(2), firing, noLockMode, locked: !!document.pointerLockElement, reloading, curWeapon, mag: game.mag, lastShot: +lastShot.toFixed(2), adsT: +adsT.toFixed(2), adsHold }; },
  perf() { const i = renderer.info; return { calls: i.render.calls, tris: i.render.triangles, geo: i.memory.geometries, tex: i.memory.textures }; },
  lights() {
    const L = [];
    scene.traverse(o => { if (o.isLight) L.push({ type: o.type, i: +o.intensity.toFixed(1), color: o.color.getHexString(), pos: o.position.toArray().map(v => +v.toFixed(1)), vis: o.visible }); });
    return L;
  },
  seaInfo() {
    return {
      reflEnabled, quality: settings.quality,
      seaMatType: seaMesh && seaMesh.material.type,
      uReflK: seaMesh && seaMesh.material.uniforms ? seaMesh.material.uniforms.uReflK.value : null,
    };
  },
};
