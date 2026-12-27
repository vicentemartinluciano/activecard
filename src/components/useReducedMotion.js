import { useEffect, useState } from "react";
import { AccessibilityInfo, AppState, Platform } from "react-native";

let cachedReducedMotion = null;

function readInitialReducedMotion() {
  if (cachedReducedMotion !== null) return cachedReducedMotion;
  if (Platform.OS !== "web" || typeof window === "undefined") return false;
  try {
    return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}

export function __resetReducedMotionForTest() {
  cachedReducedMotion = null;
}

function readInitialAppActive() {
  if (Platform.OS === "web" && typeof document !== "undefined" && document.visibilityState) {
    return document.visibilityState !== "hidden";
  }
  const state = AppState?.currentState;
  return state ? state !== "background" : true;
}

/**
 * Escucha la preferencia de movimiento reducido del sistema (Android/iOS/web)
 * con caché en memoria tras la primera lectura y guardas defensivas para Jest.
 */
export function useReducedMotion() {
  const [reduced, setReduced] = useState(readInitialReducedMotion);

  useEffect(() => {
    let alive = true;
    let subscription = null;
    let mediaQuery = null;
    let onMediaChange = null;

    if (typeof AccessibilityInfo?.isReduceMotionEnabled === "function") {
      try {
        Promise.resolve(AccessibilityInfo.isReduceMotionEnabled())
          .then((value) => {
            if (typeof value === "boolean") {
              cachedReducedMotion = value;
              if (alive) setReduced(value);
            }
          })
          .catch(() => {});
      } catch {
        // Algunos entornos de test no implementan la promesa nativa.
      }
    }

    if (typeof AccessibilityInfo?.addEventListener === "function") {
      try {
        subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (value) => {
          const next = Boolean(value);
          cachedReducedMotion = next;
          if (alive) setReduced(next);
        });
      } catch {
        subscription = null;
      }
    }

    if (Platform.OS === "web" && typeof window !== "undefined" && typeof window.matchMedia === "function") {
      try {
        mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
        if (mediaQuery) {
          const initial = Boolean(mediaQuery.matches);
          cachedReducedMotion = initial;
          if (alive) setReduced(initial);
          onMediaChange = (event) => {
            const next = Boolean(event?.matches);
            cachedReducedMotion = next;
            if (alive) setReduced(next);
          };
          if (typeof mediaQuery.addEventListener === "function") {
            mediaQuery.addEventListener("change", onMediaChange);
          } else if (typeof mediaQuery.addListener === "function") {
            mediaQuery.addListener(onMediaChange);
          }
        }
      } catch {
        mediaQuery = null;
      }
    }

    return () => {
      alive = false;
      subscription?.remove?.();
      if (mediaQuery && onMediaChange) {
        if (typeof mediaQuery.removeEventListener === "function") {
          mediaQuery.removeEventListener("change", onMediaChange);
        } else if (typeof mediaQuery.removeListener === "function") {
          mediaQuery.removeListener(onMediaChange);
        }
      }
    };
  }, []);

  return reduced;
}

/**
 * Indica si la app está en primer plano/visible. Sirve para pausar loops
 * decorativos cuando el usuario sale de la app o cambia de pestaña web.
 */
export function useAppActive() {
  const [active, setActive] = useState(readInitialAppActive);

  useEffect(() => {
    let alive = true;
    let subscription = null;
    let onVisibility = null;

    if (typeof AppState?.addEventListener === "function") {
      try {
        subscription = AppState.addEventListener("change", (nextState) => {
          if (alive) setActive(nextState !== "background");
        });
      } catch {
        subscription = null;
      }
    }

    if (Platform.OS === "web" && typeof document !== "undefined" && typeof document.addEventListener === "function") {
      onVisibility = () => {
        if (alive) setActive(document.visibilityState !== "hidden");
      };
      document.addEventListener("visibilitychange", onVisibility);
    }

    return () => {
      alive = false;
      subscription?.remove?.();
      if (Platform.OS === "web" && onVisibility && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, []);

  return active;
}
