import { usePathname } from "expo-router";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, InteractionManager, Platform } from "react-native";
import { getDb } from "../db/client";
import { subscribeDatabaseChanges } from "../db/transactions";
import { readLocalSync } from "../lib/syncLocal";
import { createSyncEngine } from "../lib/syncEngine";
import { createSyncRemote } from "../lib/syncRemote";

const Context = createContext(null);
const DataContext = createContext(null);

const NAV_SYNC_MIN_INTERVAL_MS = 20000;
const NAV_SYNC_DEBOUNCE_MS = 1800;

function isAppVisible() {
  if (Platform.OS === "web" && typeof document !== "undefined" && document.hidden) return false;
  return AppState.currentState !== "background";
}

function sameStatus(a, b) {
  return (
    a.user?.id === b.user?.id &&
    a.user?.email === b.user?.email &&
    a.busy === b.busy &&
    a.pending === b.pending &&
    a.localPending === b.localPending &&
    a.error === b.error &&
    a.message === b.message &&
    a.syncedAt === b.syncedAt &&
    a.dataRevision === b.dataRevision
  );
}

export const useCloudSync = () => useContext(Context);
export const useCloudSyncData = () => useContext(DataContext);

export default function CloudSyncProvider({ children }) {
  const path = usePathname();
  const safe = useRef(false);
  const holds = useRef(0);
  const generation = useRef(0);
  const lastSyncedAtMsRef = useRef(0);
  const lastSyncedGenRef = useRef(-1);
  const mounted = useRef(true);
  const hold = useCallback(() => { holds.current++; return () => { holds.current--; }; }, []);
  safe.current = path === "/ajustes";
  const [status, setStatus] = useState({ user: null, busy: false, localPending: true, message: "Conectá tu cuenta de REANCLA para sincronizar" });
  const onStatus = useCallback((update) => {
    if (update.syncedAt) {
      lastSyncedAtMsRef.current = Date.now();
      lastSyncedGenRef.current = generation.current;
    }
    setStatus((current) => {
      const next = {
        ...current,
        ...update,
        ...(current.user?.id !== update.user?.id || (Platform.OS === "web" && update.syncedAt)
          ? { localPending: true }
          : {}),
      };
      return sameStatus(current, next) ? current : next;
    });
    if (Platform.OS !== "web" || !update.user || !update.syncedAt) return;
    const observed = generation.current;
    readLocalSync(update.user.id).then((local) => {
      if (!mounted.current) return;
      setStatus((current) => {
        if (current.user?.id !== update.user.id || current.syncedAt !== update.syncedAt) return current;
        const nextLocalPending = !local.clean || generation.current !== observed;
        return current.localPending === nextLocalPending ? current : { ...current, localPending: nextLocalPending };
      });
    }).catch(() => { /* Sin verificación local el indicador conserva su estado pendiente. */ });
  }, []);
  const [engine] = useState(() => createSyncEngine({ remote: createSyncRemote(), canApply: () => safe.current && holds.current === 0 && AppState.currentState !== "background", onStatus }));
  useEffect(() => {
    mounted.current = true;
    let unsubscribe;
    let active = true;
    if (Platform.OS === "web") getDb().then((db) => {
      if (!active) return;
      unsubscribe = subscribeDatabaseChanges(db, () => {
        generation.current++;
        setStatus((current) => (current.localPending ? current : { ...current, localPending: true }));
      });
    }).catch(() => {});
    return () => { active = false; mounted.current = false; unsubscribe?.(); };
  }, []);
  useEffect(() => {
    engine.restore();
    const timer = setInterval(() => { if (isAppVisible()) engine.sync(); }, 30000);
    const subscription = AppState.addEventListener("change", (state) => { if (state === "active") engine.sync(); });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [engine]);
  useEffect(() => {
    let interactionTask = null;
    let debounceTimer = null;
    const schedule = (fn) => {
      if (typeof InteractionManager?.runAfterInteractions === "function") {
        interactionTask = InteractionManager.runAfterInteractions(fn);
      } else {
        fn();
      }
    };
    if (path === "/ajustes") {
      schedule(() => { if (mounted.current && isAppVisible()) engine.sync(); });
    } else {
      const recentlySynced =
        lastSyncedAtMsRef.current > 0 &&
        Date.now() - lastSyncedAtMsRef.current < NAV_SYNC_MIN_INTERVAL_MS &&
        generation.current === lastSyncedGenRef.current;
      if (!recentlySynced) {
        debounceTimer = setTimeout(() => {
          schedule(() => { if (mounted.current && isAppVisible()) engine.sync(); });
        }, NAV_SYNC_DEBOUNCE_MS);
      }
    }
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      interactionTask?.cancel?.();
    };
  }, [path, engine]);

  const dataRevision = status.dataRevision || 0;
  const dataValue = useMemo(() => ({ dataRevision, hold }), [dataRevision, hold]);
  const fullValue = useMemo(() => ({ status, engine, hold }), [status, engine, hold]);

  return (
    <DataContext.Provider value={dataValue}>
      <Context.Provider value={fullValue}>{children}</Context.Provider>
    </DataContext.Provider>
  );
}
