import { DEFAULT_SOUND_VOLUME, normalizeSoundVolume, SOUND_KINDS } from "./studySoundScript";

export { DEFAULT_SOUND_VOLUME };

const SETTING_KEY = "studySounds";
const VOLUME_KEY = "studySoundVolume";

let enabledCache = true;
let volumeCache = DEFAULT_SOUND_VOLUME;
let activeBridge = null;
let warmBridge = null;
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

export function registerStudySoundBridge(dispatcher) {
  activeBridge = dispatcher;
  return () => {
    if (activeBridge === dispatcher) activeBridge = null;
  };
}

export function registerStudySoundWarmBridge(warmer) {
  warmBridge = warmer;
  return () => {
    if (warmBridge === warmer) warmBridge = null;
  };
}

export function warmStudySounds() {
  if (!enabledCache || typeof warmBridge !== "function") return false;
  try {
    warmBridge();
    return true;
  } catch {
    return false;
  }
}

export function playStudySound(kind, { force = false, volume } = {}) {
  if (!SOUND_KINDS.includes(kind)) return false;
  if (!force && !enabledCache) return false;
  if (typeof activeBridge !== "function") return false;
  try {
    activeBridge(kind, volume != null ? normalizeSoundVolume(volume) : volumeCache);
    return true;
  } catch {
    return false;
  }
}

export function __resetStudySoundsForTest() {
  enabledCache = true;
  volumeCache = DEFAULT_SOUND_VOLUME;
  activeBridge = null;
  warmBridge = null;
}
