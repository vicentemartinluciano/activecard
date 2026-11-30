import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

import { useDesktopStudyLayout } from "./DesktopStudyLayoutContext";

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
 * Gestiona la pantalla completa durante el estudio en web: oculta el riel lateral
 * de secciones en DesktopShell y activa la pantalla completa real del navegador
 * cuando está disponible, revirtiendo ambos estados al salir.
 */
export default function useStudyFullscreen() {
  const desktopStudy = useDesktopStudyLayout();
  const browserSupported = canUseFullscreen();
  const supported = Platform.OS === "web" && (browserSupported || Boolean(desktopStudy));
  const [browserFullscreen, setBrowserFullscreen] = useState(() => Boolean(readFullscreenElement()));
  const enteredHereRef = useRef(false);
  const desktopStudyRef = useRef(desktopStudy);
  desktopStudyRef.current = desktopStudy;

  const isFullscreen = Boolean(browserFullscreen || desktopStudy?.focused);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return undefined;
    const sync = () => {
      const active = Boolean(readFullscreenElement());
      setBrowserFullscreen(active);
      if (!active && enteredHereRef.current) {
        enteredHereRef.current = false;
        desktopStudyRef.current?.setFocused(false);
      }
    };
    if (browserSupported) {
      document.addEventListener("fullscreenchange", sync);
      document.addEventListener("webkitfullscreenchange", sync);
    }
    return () => {
      if (browserSupported) {
        document.removeEventListener("fullscreenchange", sync);
        document.removeEventListener("webkitfullscreenchange", sync);
      }
      desktopStudyRef.current?.setFocused(false);
      if (enteredHereRef.current && readFullscreenElement()) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (typeof exit === "function") {
          Promise.resolve(exit.call(document)).catch(() => {});
        }
      }
      enteredHereRef.current = false;
    };
  }, [browserSupported]);

  const toggleFullscreen = useCallback(() => {
    if (!supported || typeof document === "undefined") return;
    if (isFullscreen) {
      desktopStudyRef.current?.setFocused(false);
      enteredHereRef.current = false;
      if (readFullscreenElement()) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (typeof exit === "function") {
          Promise.resolve(exit.call(document)).catch(() => {});
        }
      }
    } else {
      desktopStudyRef.current?.setFocused(true);
      if (browserSupported) {
        const root = document.documentElement;
        const enter = root?.requestFullscreen || root?.webkitRequestFullscreen;
        if (typeof enter === "function") {
          enteredHereRef.current = true;
          Promise.resolve(enter.call(root)).catch(() => {
            enteredHereRef.current = false;
          });
        }
      }
    }
    const active = document.activeElement;
    if (active && (active.tagName === "BUTTON" || active.getAttribute?.("role") === "button")) {
      active.blur?.();
    }
  }, [supported, isFullscreen, browserSupported]);

  return { supported, isFullscreen, toggleFullscreen };
}
