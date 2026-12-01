import { DEFAULT_SOUND_VOLUME, normalizeSoundVolume, playSynthSound, SOUND_KINDS, warmAudioContext } from "./studySoundScript";

export { DEFAULT_SOUND_VOLUME };

const SETTING_KEY = "studySounds";
const VOLUME_KEY = "studySoundVolume";

let enabledCache = true;
let volumeCache = DEFAULT_SOUND_VOLUME;
let liveCtx = null;
let listenersBound = false;
const subscribers = new Set();

function loadSettingsDb() {
  try {
    return require("../db/settings");
  } catch {
    return null;
  }
}

function notifySubscribers() {
  subscribers.forEach((fn) => fn(enabledCache, volumeCache));
}

function getContext() {
  if (typeof window === "undefined") return null;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (typeof AudioCtx !== "function") return null;
  if (!liveCtx) {
    try {
      liveCtx = new AudioCtx({ latencyHint: "interactive" });
    } catch {
      return null;
    }
  }
  return liveCtx;
}

function unlockContext() {
  const ctx = getContext();
  if (!ctx) return;
  warmAudioContext(ctx);
}

export function warmStudySounds() {
  if (!enabledCache) return false;
  unlockContext();
  return true;
}

function bindUnlockOnce() {
  if (listenersBound || typeof document === "undefined") return;
  listenersBound = true;
  document.addEventListener("pointerdown", unlockContext, { capture: true, passive: true });
  document.addEventListener("keydown", unlockContext, { capture: true, passive: true });
}

bindUnlockOnce();

export function isStudySoundsEnabled() {
  return enabledCache;
}

export function getStudySoundVolume() {
  return volumeCache;
}

export async function loadStudySoundSettings() {
  try {
    const db = loadSettingsDb();
    if (typeof db?.getSetting === "function") {
      const [storedEnabled, storedVolume] = await Promise.all([
        db.getSetting(SETTING_KEY, true),
        db.getSetting(VOLUME_KEY, DEFAULT_SOUND_VOLUME),
      ]);
      enabledCache = storedEnabled !== false;
      volumeCache = normalizeSoundVolume(storedVolume);
    } else {
      enabledCache = true;
      volumeCache = DEFAULT_SOUND_VOLUME;
    }
  } catch {
    enabledCache = true;
    volumeCache = DEFAULT_SOUND_VOLUME;
  }
  notifySubscribers();
  return { enabled: enabledCache, volume: volumeCache };
}

export async function loadStudySoundsEnabled() {
  const settings = await loadStudySoundSettings();
  return settings.enabled;
}

export async function setStudySoundsEnabled(enabled) {
  enabledCache = Boolean(enabled);
  notifySubscribers();
  const db = loadSettingsDb();
  if (typeof db?.setSetting === "function") {
    await db.setSetting(SETTING_KEY, enabledCache);
  }
  return enabledCache;
}

export async function setStudySoundVolume(volume) {
  volumeCache = normalizeSoundVolume(volume);
  notifySubscribers();
  const db = loadSettingsDb();
  if (typeof db?.setSetting === "function") {
    await db.setSetting(VOLUME_KEY, volumeCache);
  }
  return volumeCache;
}

export function subscribeStudySoundsEnabled(listener) {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

export function playStudySound(kind, { force = false, volume } = {}) {
  if (!SOUND_KINDS.includes(kind)) return false;
  if (!force && !enabledCache) return false;
  if (typeof document !== "undefined" && document.hidden) return false;
  const ctx = getContext();
  if (!ctx) return false;
  const resolvedVolume = volume != null ? normalizeSoundVolume(volume) : volumeCache;
  try {
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      Promise.resolve(ctx.resume())
        .then(() => {
          playSynthSound(ctx, kind, resolvedVolume);
        })
        .catch(() => {});
      return true;
    }
    return playSynthSound(ctx, kind, resolvedVolume);
  } catch {
    return false;
  }
}

export function registerStudySoundBridge() {
  return () => {};
}

export function registerStudySoundWarmBridge() {
  return () => {};
}

export function __resetStudySoundsForTest() {
  enabledCache = true;
  volumeCache = DEFAULT_SOUND_VOLUME;
  liveCtx = null;
}
