import React from "react";
import { Animated } from "react-native";
import { act, create } from "react-test-renderer";

import { computeAnchoredPosition } from "../ActionSheet";
import CloudSyncProvider, { useCloudSync } from "../CloudSyncProvider";
import PercentSlider from "../PercentSlider";
import Skeleton from "../Skeleton";
import SquashSwitch from "../SquashSwitch";
import Toast from "../Toast";
import { Button } from "../ui";
import {
  __resetReducedMotionForTest,
  useAppActive,
  useReducedMotion,
} from "../useReducedMotion";
import { useSyncRefresh } from "../useSyncRefresh";
import { toPlainText } from "../../lib/richtext";
import { normalizeSearch } from "../../lib/search";

let mockReduceMotion = false;
let mockAppState = "active";
let mockAppStateListener = null;
let mockReduceMotionListener = null;
let mockPlatformOS = "android";
let mockSyncOnStatus = null;

jest.mock("react-native", () => {
  const react = require("react");
  class AnimatedValue {
    constructor(val) {
      this.val = val;
    }
    setValue(v) {
      this.val = v;
    }
    stopAnimation() {}
    interpolate(config) {
      return { input: this.val, ...config };
    }
  }
  const makeAnim = (val, config) => ({
    start: (cb) => {
      if (config && typeof config.toValue === "number") val.setValue(config.toValue);
      cb?.({ finished: true });
    },
    stop: jest.fn(),
  });
  return {
    Platform: {
      get OS() {
        return mockPlatformOS;
      },
      select: (values) => values[mockPlatformOS] ?? values.default,
    },
    StyleSheet: {
      create: (styles) => styles,
      flatten: (style) => (Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : style),
      absoluteFillObject: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 },
    },
    AccessibilityInfo: {
      isReduceMotionEnabled: jest.fn(() => Promise.resolve(mockReduceMotion)),
      addEventListener: jest.fn((event, cb) => {
        if (event === "reduceMotionChanged") mockReduceMotionListener = cb;
        return { remove: jest.fn() };
      }),
    },
    AppState: {
      get currentState() {
        return mockAppState;
      },
      addEventListener: jest.fn((event, cb) => {
        if (event === "change") mockAppStateListener = cb;
        return { remove: jest.fn() };
      }),
    },
    InteractionManager: {
      runAfterInteractions: jest.fn((fn) => {
        fn();
        return { cancel: jest.fn() };
      }),
    },
    Easing: {
      linear: (t) => t,
      out: (fn) => fn,
      cubic: (t) => t,
    },
    Keyboard: {
      addListener: jest.fn(() => ({ remove: jest.fn() })),
    },
    Modal: ({ visible, children, ...props }) =>
      visible ? react.createElement("Modal", props, children) : null,
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    View: ({ children, ...props }) => react.createElement("View", props, children),
    Text: ({ children, ...props }) => react.createElement("Text", props, children),
    Pressable: ({ children, ...props }) => react.createElement("Pressable", props, children),
    Switch: (props) => react.createElement("Switch", props),
    Animated: {
      Value: AnimatedValue,
      View: ({ children, ...props }) => react.createElement("AnimatedView", props, children),
      timing: jest.fn((val, cfg) => makeAnim(val, cfg)),
      spring: jest.fn((val, cfg) => makeAnim(val, cfg)),
      parallel: jest.fn((anims) => ({
        start: (cb) => {
          anims.forEach((a) => a.start?.());
          cb?.({ finished: true });
        },
        stop: () => anims.forEach((a) => a.stop?.()),
      })),
      sequence: jest.fn((anims) => ({
        start: (cb) => {
          anims.forEach((a) => a.start?.());
          cb?.({ finished: true });
        },
        stop: () => anims.forEach((a) => a.stop?.()),
      })),
      loop: jest.fn((anim) => ({
        start: jest.fn(() => anim.start?.()),
        stop: jest.fn(() => anim.stop?.()),
      })),
    },
  };
});

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children, ...props }) => require("react").createElement("SafeAreaView", props, children),
}));
jest.mock("react-native-gesture-handler", () => {
  const react = require("react");
  const makePan = () => {
    const pan = {
      runOnJS: () => pan,
      minDistance: () => pan,
      onBegin: () => pan,
      onUpdate: () => pan,
      onFinalize: () => pan,
    };
    return pan;
  };
  return {
    Gesture: { Pan: makePan },
    GestureDetector: ({ children }) => react.createElement(react.Fragment, null, children),
  };
});
jest.mock("expo-router", () => ({
  usePathname: () => "/",
  useFocusEffect: (cb) => require("react").useEffect(cb, [cb]),
}));
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("expo-haptics", () => ({ selectionAsync: jest.fn(() => Promise.resolve()) }));
jest.mock("../../db/client", () => ({ getDb: jest.fn(() => Promise.resolve({})) }));
jest.mock("../../db/transactions", () => ({ subscribeDatabaseChanges: jest.fn(() => () => {}) }));
jest.mock("../../lib/syncLocal", () => ({ readLocalSync: jest.fn(() => Promise.resolve({ clean: true })) }));
jest.mock("../../lib/syncRemote", () => ({ createSyncRemote: jest.fn(() => ({})) }));
jest.mock("../../lib/syncEngine", () => ({
  createSyncEngine: jest.fn(({ onStatus }) => {
    mockSyncOnStatus = onStatus;
    return { restore: jest.fn(), sync: jest.fn() };
  }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  __resetReducedMotionForTest();
  mockReduceMotion = false;
  mockAppState = "active";
  mockPlatformOS = "android";
  mockAppStateListener = null;
  mockReduceMotionListener = null;
  mockSyncOnStatus = null;
});

test("useReducedMotion y useAppActive reaccionan a cambios del sistema", async () => {
  let latestReduced = null;
  let latestActive = null;
  function Probe() {
    latestReduced = useReducedMotion();
    latestActive = useAppActive();
    return null;
  }
  mockReduceMotion = true;
  let tree;
  try {
    await act(async () => {
      tree = create(<Probe />);
    });
    expect(latestReduced).toBe(true);
    expect(latestActive).toBe(true);
    await act(async () => {
      mockReduceMotionListener?.(false);
      mockAppStateListener?.("background");
    });
    expect(latestReduced).toBe(false);
    expect(latestActive).toBe(false);
  } finally {
    await act(async () => tree?.unmount());
  }
});

test("Button en busy mantiene minWidth, bloquea doble envío y expone accessibilityState.busy", async () => {
  const onPress = jest.fn();
  let tree;
  try {
    await act(async () => {
      tree = create(<Button label="Guardar" kind="primary" onPress={onPress} />);
    });
    const outer = tree.root.findByType("AnimatedView");
    await act(async () => {
      outer.props.onLayout({ nativeEvent: { layout: { width: 148 } } });
    });
    await act(async () => {
      tree.update(<Button label="Guardando…" kind="primary" busy onPress={onPress} />);
    });
    const busyOuter = tree.root.findByType("AnimatedView");
    expect(busyOuter.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ minWidth: 148 })])
    );
    const pressable = tree.root.findByType("Pressable");
    expect(pressable.props.disabled).toBe(true);
    expect(pressable.props.accessibilityState).toEqual({ disabled: true, busy: true });
    await act(async () => {
      pressable.props.onPress?.();
    });
    expect(onPress).not.toHaveBeenCalled();
  } finally {
    await act(async () => tree?.unmount());
  }
});

test("SquashSwitch expone rol switch, estado checked/aria-checked y alterna el valor", async () => {
  const onValueChange = jest.fn();
  mockPlatformOS = "web";
  let tree;
  try {
    await act(async () => {
      tree = create(
        <SquashSwitch
          accessibilityLabel="Sonidos de estudio"
          value={false}
          onValueChange={onValueChange}
        />
      );
    });
    const control = tree.root.findByType("Pressable");
    expect(control.props.accessibilityRole).toBe("switch");
    expect(control.props.accessibilityState).toEqual({ checked: false, disabled: false });
    expect(control.props["aria-checked"]).toBe(false);
    await act(async () => {
      control.props.onPress();
    });
    expect(onValueChange).toHaveBeenCalledWith(true);
  } finally {
    await act(async () => tree?.unmount());
  }
});

test("Toast incluye live region y mantiene el botón cerrar 44x44 junto a Reintentar", async () => {
  const onRetry = jest.fn();
  const onDismiss = jest.fn();
  let tree;
  try {
    await act(async () => {
      tree = create(<Toast message="Error de lectura" onRetry={onRetry} onDismiss={onDismiss} />);
    });
    const root = tree.root.findByType("AnimatedView");
    expect(root.props.accessibilityRole).toBe("alert");
    expect(root.props.accessibilityLiveRegion).toBe("assertive");
    const closeBtn = tree.root
      .findAllByType("Pressable")
      .find((p) => p.props.accessibilityLabel === "Cerrar aviso");
    expect(closeBtn).toBeTruthy();
    expect(closeBtn.props.style.minWidth).toBe(44);
    expect(closeBtn.props.style.minHeight).toBe(44);
    await act(async () => closeBtn.props.onPress());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => tree?.unmount());
  }
});

test("Skeleton detiene/evita loop con reducedMotion cacheado y respeta delayMs", async () => {
  jest.useFakeTimers();
  mockReduceMotion = true;
  let warm;
  let tree;
  try {
    await act(async () => {
      warm = create(<Skeleton height={24} />);
    });
    const firstLoop = Animated.loop.mock.results[0]?.value;
    if (firstLoop) expect(firstLoop.stop).toHaveBeenCalled();

    Animated.loop.mockClear();
    await act(async () => {
      tree = create(<Skeleton height={24} />);
    });
    expect(Animated.loop).not.toHaveBeenCalled();
    expect(tree.root.findByType("AnimatedView").props.accessible).toBe(false);
    expect(tree.root.findByType("AnimatedView").props.pointerEvents).toBe("none");

    mockReduceMotion = false;
    await act(async () => {
      mockReduceMotionListener?.(false);
      tree.update(<Skeleton height={24} delayMs={150} />);
    });
    await act(async () => {
      jest.advanceTimersByTime(150);
    });
    expect(Animated.loop).toHaveBeenCalled();
  } finally {
    await act(async () => {
      warm?.unmount();
      tree?.unmount();
    });
    jest.useRealTimers();
  }
});

test("computeAnchoredPosition abre arriba/abajo y clampa dentro del viewport", () => {
  const bottomTrigger = computeAnchoredPosition(
    { top: 700, bottom: 740, left: 20, right: 60 },
    1200,
    800
  );
  expect(bottomTrigger.openUpward).toBe(true);
  expect(bottomTrigger.transformOrigin).toBe("bottom left");
  expect(bottomTrigger.bottom).toBeGreaterThanOrEqual(12);

  const topRightTrigger = computeAnchoredPosition(
    { top: 40, bottom: 80, left: 1120, right: 1160 },
    1200,
    800
  );
  expect(topRightTrigger.openUpward).toBe(false);
  expect(topRightTrigger.transformOrigin).toBe("top right");
  expect(topRightTrigger.left).toBeLessThanOrEqual(1200 - 280 - 12);
});

test("PercentSlider soporta increment/decrement accesible sin exceder límites", async () => {
  const onChange = jest.fn();
  let tree;
  try {
    await act(async () => {
      tree = create(<PercentSlider value={95} min={0} max={100} step={5} onChange={onChange} />);
    });
    const slider = tree.root.findByProps({ accessibilityRole: "adjustable" });
    await act(async () => {
      slider.props.onAccessibilityAction({ nativeEvent: { actionName: "increment" } });
    });
    expect(onChange).toHaveBeenCalledWith(100);
    await act(async () => {
      tree.update(<PercentSlider value={100} min={0} max={100} step={5} onChange={onChange} />);
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityRole: "adjustable" })
        .props.onAccessibilityAction({ nativeEvent: { actionName: "increment" } });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    await act(async () => {
      tree.root
        .findByProps({ accessibilityRole: "adjustable" })
        .props.onAccessibilityAction({ nativeEvent: { actionName: "decrement" } });
    });
    expect(onChange).toHaveBeenLastCalledWith(95);
  } finally {
    await act(async () => tree?.unmount());
  }
});

test("CloudSyncProvider aísla mensajes transitorios de sync de los consumidores de useSyncRefresh", async () => {
  let refreshRenders = 0;
  let fullRenders = 0;
  const onRefresh = jest.fn();
  function DataConsumer() {
    refreshRenders += 1;
    useSyncRefresh(onRefresh);
    return null;
  }
  function StatusConsumer() {
    fullRenders += 1;
    useCloudSync();
    return null;
  }
  let tree;
  try {
    await act(async () => {
      tree = create(
        <CloudSyncProvider>
          <DataConsumer />
          <StatusConsumer />
        </CloudSyncProvider>
      );
    });
    const baseRefreshRenders = refreshRenders;
    const baseFullRenders = fullRenders;
    await act(async () => {
      mockSyncOnStatus({ busy: true, message: "Leyendo registros…" });
    });
    expect(fullRenders).toBeGreaterThan(baseFullRenders);
    expect(refreshRenders).toBe(baseRefreshRenders);
    expect(onRefresh).not.toHaveBeenCalled();

    await act(async () => {
      mockSyncOnStatus({ busy: false, message: "Al día", dataRevision: 1 });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => tree?.unmount());
  }
});

test("toPlainText y normalizeSearch devuelven resultados consistentes usando caché LRU", () => {
  const sample = "**Concepto** con ==resaltado== y [[azul:nota]]";
  expect(toPlainText(sample)).toBe("Concepto con resaltado y nota");
  expect(toPlainText(sample)).toBe("Concepto con resaltado y nota");

  expect(normalizeSearch("Programación Lineál")).toBe("programacion lineal");
  expect(normalizeSearch("Programación Lineál")).toBe("programacion lineal");
});
