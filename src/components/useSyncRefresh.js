import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { useCloudSyncData } from "./CloudSyncProvider";

// Actualiza una pantalla conservada en el Stack recién cuando vuelve a foco.
// Suscribe solo a DataContext para no re-renderizar pantallas ante mensajes transitorios de sync.
export function useSyncRefresh(refresh) {
  const revision = useCloudSyncData?.()?.dataRevision ?? 0;
  const previous = useRef(revision);
  useFocusEffect(useCallback(() => {
    if (previous.current === revision) return;
    previous.current = revision;
    refresh();
  }, [revision, refresh]));
}
export function useSyncHold(held) {
  const hold = useCloudSyncData?.()?.hold;
  useEffect(() => (held && hold ? hold() : undefined), [held, hold]);
}
