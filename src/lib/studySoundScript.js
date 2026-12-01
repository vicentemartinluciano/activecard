// Síntesis Web Audio orgánica y táctil para feedback de ActiveCard (web y WebView en Android).
// Todas las recetas son declarativas y JSON-serializables para compartir una única
// fuente de verdad entre el cliente web y el puente HTML de Android.

export const SOUND_KINDS = [
  "flip",
  "good",
  "hard",
  "again",
  "complete",
  "undo",
  "star",
  "gym",
  "create",
];

export const DEFAULT_SOUND_VOLUME = "normal";

export const SOUND_VOLUME_LEVELS = {
  subtle: 0.55,
  normal: 1.0,
  loud: 1.45,
};

const MAX_GAIN = 0.35;
const noiseBufferCache = new WeakMap();
const warmedContexts = new WeakSet();

function getCachedNoiseBuffer(ctx, length, sampleRate) {
  let byLength = noiseBufferCache.get(ctx);
  if (!byLength) {
    byLength = new Map();
    noiseBufferCache.set(ctx, byLength);
  }
  let buffer = byLength.get(length);
  if (!buffer) {
    buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer?.getChannelData?.(0);
    if (data) {
      for (let i = 0; i < length; i += 1) {
        data[i] = Math.random() * 2 - 1;
      }
    }
    byLength.set(length, buffer);
  }
  return buffer;
}

export function warmAudioContext(ctx) {
  if (!ctx) return;
  if (ctx.state === "suspended" && typeof ctx.resume === "function") {
    try {
      Promise.resolve(ctx.resume()).catch(() => {});
    } catch {}
  }
  if (warmedContexts.has(ctx)) return;
  if (typeof ctx.createBuffer !== "function" || typeof ctx.createBufferSource !== "function" || !ctx.destination) {
    return;
  }
  try {
    const sampleRate = ctx.sampleRate || 44100;
    const silent = ctx.createBuffer(1, 1, sampleRate);
    const src = ctx.createBufferSource();
    src.buffer = silent;
    src.connect(ctx.destination);
    src.start(0);
    warmedContexts.add(ctx);
  } catch {}
}

export function normalizeSoundVolume(volume) {
  if (typeof volume === "string" && Object.prototype.hasOwnProperty.call(SOUND_VOLUME_LEVELS, volume)) {
    return volume;
  }
  return DEFAULT_SOUND_VOLUME;
}

export function resolveSoundVolume(volume = DEFAULT_SOUND_VOLUME) {
  if (typeof volume === "string" && Object.prototype.hasOwnProperty.call(SOUND_VOLUME_LEVELS, volume)) {
    return SOUND_VOLUME_LEVELS[volume];
  }
  if (typeof volume === "number" && Number.isFinite(volume)) {
    return Math.min(1.6, Math.max(0.1, volume));
  }
  return SOUND_VOLUME_LEVELS[DEFAULT_SOUND_VOLUME];
}

export const SOUND_RECIPES = {
  flip: {
    noise: { delay: 0, duration: 0.044, gain: 0.075, freq: 1150, toFreq: 680, q: 1.4 },
    tones: [
      { freq: 185, toFreq: 255, delay: 0, duration: 0.036, gain: 0.042, type: "sine", filterFrom: 650, filterTo: 320, attack: 0.003 },
    ],
  },
  good: {
    tones: [
      { freq: 293.66, delay: 0, duration: 0.17, gain: 0.1, type: "sine", harmonic: 0.18, filterFrom: 1800, filterTo: 520, attack: 0.004 },
      { freq: 440.0, delay: 0.058, duration: 0.24, gain: 0.115, type: "sine", harmonic: 0.18, filterFrom: 1800, filterTo: 520, attack: 0.004 },
    ],
  },
  hard: {
    tones: [
      { freq: 329.63, delay: 0, duration: 0.135, gain: 0.085, type: "sine", filterFrom: 950, filterTo: 420, attack: 0.005 },
      { freq: 220.0, delay: 0, duration: 0.12, gain: 0.038, type: "sine", filterFrom: 700, filterTo: 340, attack: 0.005 },
    ],
  },
  again: {
    tones: [
      { freq: 246.94, delay: 0, duration: 0.095, gain: 0.075, type: "sine", filterFrom: 620, filterTo: 260, attack: 0.005 },
      { freq: 196.0, delay: 0.055, duration: 0.145, gain: 0.08, type: "sine", filterFrom: 620, filterTo: 260, attack: 0.005 },
    ],
  },
  complete: {
    tones: [
      { freq: 293.66, delay: 0, duration: 0.18, gain: 0.09, type: "sine", harmonic: 0.16, filterFrom: 2200, filterTo: 700, attack: 0.005 },
      { freq: 369.99, delay: 0.07, duration: 0.18, gain: 0.095, type: "sine", harmonic: 0.16, filterFrom: 2200, filterTo: 700, attack: 0.005 },
      { freq: 440.0, delay: 0.14, duration: 0.2, gain: 0.1, type: "sine", harmonic: 0.16, filterFrom: 2200, filterTo: 700, attack: 0.005 },
      { freq: 146.83, delay: 0.21, duration: 0.4, gain: 0.06, type: "sine", filterFrom: 900, filterTo: 360, attack: 0.008 },
      { freq: 587.33, delay: 0.21, duration: 0.4, gain: 0.115, type: "sine", harmonic: 0.16, filterFrom: 2200, filterTo: 700, attack: 0.005 },
    ],
  },
  undo: {
    tones: [
      { freq: 350, toFreq: 270, delay: 0, duration: 0.048, gain: 0.065, type: "sine", filterFrom: 900, filterTo: 380, attack: 0.004 },
      { freq: 235, delay: 0.036, duration: 0.065, gain: 0.055, type: "sine", filterFrom: 900, filterTo: 380, attack: 0.004 },
    ],
  },
  star: {
    tones: [
      { freq: 440.0, delay: 0, duration: 0.085, gain: 0.055, type: "sine", filterFrom: 2000, filterTo: 900, attack: 0.003 },
      { freq: 587.33, delay: 0.032, duration: 0.12, gain: 0.055, type: "sine", filterFrom: 2000, filterTo: 900, attack: 0.003 },
    ],
  },
  gym: {
    tones: [
      { freq: 329.63, delay: 0, duration: 0.11, gain: 0.075, type: "sine", harmonic: 0.14, filterFrom: 1800, filterTo: 680, attack: 0.004 },
      { freq: 493.88, delay: 0.042, duration: 0.15, gain: 0.08, type: "sine", harmonic: 0.14, filterFrom: 1800, filterTo: 680, attack: 0.004 },
    ],
  },
  create: {
    tones: [
      { freq: 349.23, delay: 0, duration: 0.1, gain: 0.075, type: "sine", harmonic: 0.14, filterFrom: 1700, filterTo: 600, attack: 0.004 },
      { freq: 523.25, delay: 0.048, duration: 0.15, gain: 0.085, type: "sine", harmonic: 0.14, filterFrom: 1700, filterTo: 600, attack: 0.004 },
    ],
  },
};

function clampGain(value) {
  return Math.min(MAX_GAIN, Math.max(0.0002, value));
}

function connectFilteredNode(ctx, sourceNode, start, end, filterConfig) {
  if (typeof ctx.createBiquadFilter === "function" && filterConfig) {
    const filter = ctx.createBiquadFilter();
    filter.type = filterConfig.type || "lowpass";
    if (filter.Q && typeof filter.Q.setValueAtTime === "function" && filterConfig.q != null) {
      filter.Q.setValueAtTime(filterConfig.q, start);
    }
    if (filter.frequency && typeof filter.frequency.setValueAtTime === "function") {
      filter.frequency.setValueAtTime(filterConfig.freq, start);
      if (filterConfig.toFreq && filterConfig.toFreq !== filterConfig.freq && typeof filter.frequency.exponentialRampToValueAtTime === "function") {
        filter.frequency.exponentialRampToValueAtTime(filterConfig.toFreq, end);
      }
    }
    sourceNode.connect(filter);
    filter.connect(ctx.destination);
    return;
  }
  sourceNode.connect(ctx.destination);
}

function scheduleOscillator(ctx, spec, volumeScale, overrideFreq, overrideGain, overrideType) {
  const start = ctx.currentTime + (spec.delay || 0);
  const duration = spec.duration || 0.12;
  const end = start + duration;
  const attack = Math.min(duration * 0.45, spec.attack ?? 0.005);
  const peak = clampGain(overrideGain * volumeScale);
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = overrideType || spec.type || "sine";
  osc.frequency.setValueAtTime(overrideFreq, start);
  if (spec.toFreq && !overrideType && spec.toFreq !== overrideFreq) {
    osc.frequency.exponentialRampToValueAtTime(spec.toFreq, end);
  }
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.linearRampToValueAtTime(peak, start + attack);
  amp.gain.exponentialRampToValueAtTime(0.0001, end);
  osc.connect(amp);
  connectFilteredNode(
    ctx,
    amp,
    start,
    end,
    spec.filterFrom ? { type: "lowpass", freq: spec.filterFrom, toFreq: spec.filterTo } : null
  );
  osc.start(start);
  osc.stop(end + 0.015);
}

function scheduleNoise(ctx, noise, volumeScale) {
  if (typeof ctx.createBuffer !== "function" || typeof ctx.createBufferSource !== "function") {
    return;
  }
  const sampleRate = ctx.sampleRate || 44100;
  const duration = noise.duration || 0.044;
  const length = Math.max(1, Math.floor(sampleRate * duration));
  const buffer = getCachedNoiseBuffer(ctx, length, sampleRate);
  if (!buffer) return;
  const start = ctx.currentTime + (noise.delay || 0);
  const end = start + duration;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const amp = ctx.createGain();
  const peak = clampGain((noise.gain || 0.06) * volumeScale);
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.linearRampToValueAtTime(peak, start + 0.004);
  amp.gain.exponentialRampToValueAtTime(0.0001, end);
  src.connect(amp);
  connectFilteredNode(ctx, amp, start, end, {
    type: "bandpass",
    freq: noise.freq || 1000,
    toFreq: noise.toFreq || 680,
    q: noise.q || 1.4,
  });
  src.start(start);
  src.stop(end + 0.015);
}

export function playSynthSound(ctx, kind, volume = DEFAULT_SOUND_VOLUME) {
  if (!ctx || typeof ctx.createOscillator !== "function" || typeof ctx.createGain !== "function") {
    return false;
  }
  const recipe = SOUND_RECIPES[kind];
  if (!recipe) return false;
  const scale = resolveSoundVolume(volume);
  if (recipe.noise) {
    scheduleNoise(ctx, recipe.noise, scale);
  }
  (recipe.tones || []).forEach((tone) => {
    scheduleOscillator(ctx, tone, scale, tone.freq, tone.gain, tone.type);
    if (tone.harmonic) {
      scheduleOscillator(ctx, tone, scale, tone.freq * 2, tone.gain * tone.harmonic, "triangle");
    }
  });
  return true;
}

const SERIALIZED_RECIPES = JSON.stringify(SOUND_RECIPES);
const SERIALIZED_VOLUMES = JSON.stringify(SOUND_VOLUME_LEVELS);

export const STUDY_SOUND_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin:0;background:transparent">
<script>
(function(){
  var RECIPES = ${SERIALIZED_RECIPES};
  var VOLUMES = ${SERIALIZED_VOLUMES};
  var ctx = null;
  var noiseCache = {};
  var warmed = false;
  function resolveVol(v){
    if (typeof v === "string" && VOLUMES[v] != null) return VOLUMES[v];
    if (typeof v === "number" && isFinite(v)) return Math.min(1.6, Math.max(0.1, v));
    return VOLUMES.normal;
  }
  function getCtx(){
    var C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    if (!ctx) ctx = new C({ latencyHint: "interactive" });
    return ctx;
  }
  function clampGain(v){
    return Math.min(${MAX_GAIN}, Math.max(0.0002, v));
  }
  function connectOut(c, node, start, end, f){
    if (typeof c.createBiquadFilter === "function" && f) {
      var flt = c.createBiquadFilter();
      flt.type = f.type || "lowpass";
      if (flt.Q && f.q != null) flt.Q.setValueAtTime(f.q, start);
      if (flt.frequency) {
        flt.frequency.setValueAtTime(f.freq, start);
        if (f.toFreq && f.toFreq !== f.freq) flt.frequency.exponentialRampToValueAtTime(f.toFreq, end);
      }
      node.connect(flt);
      flt.connect(c.destination);
      return;
    }
    node.connect(c.destination);
  }
  function oscTone(c, t, scale, freq, gain, type){
    var start = c.currentTime + (t.delay || 0);
    var dur = t.duration || 0.12;
    var end = start + dur;
    var atk = Math.min(dur * 0.45, t.attack != null ? t.attack : 0.005);
    var osc = c.createOscillator();
    var amp = c.createGain();
    osc.type = type || t.type || "sine";
    osc.frequency.setValueAtTime(freq, start);
    if (t.toFreq && !type && t.toFreq !== freq) osc.frequency.exponentialRampToValueAtTime(t.toFreq, end);
    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.linearRampToValueAtTime(clampGain(gain * scale), start + atk);
    amp.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(amp);
    connectOut(c, amp, start, end, t.filterFrom ? { type: "lowpass", freq: t.filterFrom, toFreq: t.filterTo } : null);
    osc.start(start);
    osc.stop(end + 0.015);
  }
  function getNoiseBuffer(c, len, sr){
    if (noiseCache[len]) return noiseCache[len];
    var buf = c.createBuffer(1, len, sr);
    var ch = buf.getChannelData(0);
    for (var i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    noiseCache[len] = buf;
    return buf;
  }
  function noiseBurst(c, n, scale){
    if (!c.createBuffer || !c.createBufferSource) return;
    var sr = c.sampleRate || 44100;
    var dur = n.duration || 0.044;
    var len = Math.max(1, Math.floor(sr * dur));
    var buf = getNoiseBuffer(c, len, sr);
    var start = c.currentTime + (n.delay || 0);
    var end = start + dur;
    var src = c.createBufferSource();
    src.buffer = buf;
    var amp = c.createGain();
    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.linearRampToValueAtTime(clampGain((n.gain || 0.06) * scale), start + 0.004);
    amp.gain.exponentialRampToValueAtTime(0.0001, end);
    src.connect(amp);
    connectOut(c, amp, start, end, { type: "bandpass", freq: n.freq || 1000, toFreq: n.toFreq || 680, q: n.q || 1.4 });
    src.start(start);
    src.stop(end + 0.015);
  }
  function trigger(c, kind, volume){
    var r = RECIPES[kind];
    if (!r) return;
    var scale = resolveVol(volume);
    if (r.noise) noiseBurst(c, r.noise, scale);
    var list = r.tones || [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      oscTone(c, t, scale, t.freq, t.gain, t.type);
      if (t.harmonic) oscTone(c, t, scale, t.freq * 2, t.gain * t.harmonic, "triangle");
    }
  }
  window.__acWarmAudio = function(){
    var c = getCtx();
    if (!c) return;
    if (c.state === "suspended" && c.resume) Promise.resolve(c.resume()).catch(function(){});
    if (warmed || !c.createBuffer || !c.createBufferSource || !c.destination) return;
    try {
      var silent = c.createBuffer(1, 1, c.sampleRate || 44100);
      var src = c.createBufferSource();
      src.buffer = silent;
      src.connect(c.destination);
      src.start(0);
      warmed = true;
    } catch (e) {}
  };
  window.__acPlaySound = function(kind, volume){
    var c = getCtx();
    if (!c) return;
    if (c.state === "suspended" && c.resume) {
      Promise.resolve(c.resume()).then(function(){ trigger(c, kind, volume); }).catch(function(){});
      return;
    }
    trigger(c, kind, volume);
  };
})();
</script>
</body>
</html>`;
