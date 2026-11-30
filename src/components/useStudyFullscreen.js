import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

function readFullscreenElement() {
  if (typeof document === "undefined") return null;
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

function canUseFullscreen() {
  if (Platform.OS !== "web" || typeof document === "undefined") return false;
  const root = document.documentElement;
  return Boolean(root?.requestFullscreen || root?.webkitRequestFullscreen);
}

/**
 * Gestiona la pantalla completa real del navegador durante el estudio en web
 * y la revierte al salir de la pantalla si fue activada desde esta vista.
 */
export default function useStudyFullscreen() {
  const supported = canUseFullscreen();
  const [isFullscreen, setIsFullscreen] = useState(() => Boolean(readFullscreenElement()));
  const enteredHereRef = useRef(false);

  useEffect(() => {
    if (!supported || typeof document === "undefined") return undefined;
    const sync = () => {
      const active = Boolean(readFullscreenElement());
      setIsFullscreen(active);
      if (!active) enteredHereRef.current = false;
    };
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.removeEventListener("webkitfullscreenchange", sync);
      if (enteredHereRef.current && readFullscreenElement()) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (typeof exit === "function") {
          Promise.resolve(exit.call(document)).catch(() => {});
        }
      }
      enteredHereRef.current = false;
    };
  }, [supported]);

  const toggleFullscreen = useCallback(() => {
    if (!supported || typeof document === "undefined") return;
    if (readFullscreenElement()) {
      enteredHereRef.current = false;
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (typeof exit === "function") {
        Promise.resolve(exit.call(document)).catch(() => {});
      }
    } else {
      const root = document.documentElement;
      const enter = root?.requestFullscreen || root?.webkitRequestFullscreen;
      if (typeof enter === "function") {
        enteredHereRef.current = true;
        Promise.resolve(enter.call(root)).catch(() => {
          enteredHereRef.current = false;
        });
      }
    }
    const active = document.activeElement;
    if (active && (active.tagName === "BUTTON" || active.getAttribute?.("role") === "button")) {
      active.blur?.();
    }
  }, [supported]);

  return { supported, isFullscreen, toggleFullscreen };
}
