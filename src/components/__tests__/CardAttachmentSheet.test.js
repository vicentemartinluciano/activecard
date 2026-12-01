import React from "react";
import { act, create } from "react-test-renderer";
import { ScrollView, StyleSheet } from "react-native";

import CardAttachmentSheet from "../CardAttachmentSheet";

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
  const host = (name) => ({ children, ...props }) => react.createElement(name, props, children);
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: jest.fn().mockResolvedValue(true),
      addEventListener: jest.fn(() => ({ remove: jest.fn() })),
    },
    ActivityIndicator: host("ActivityIndicator"),
    Alert: { alert: jest.fn() },
    Animated: {
      Value: AnimatedValue,
      View: host("AnimatedView"),
      timing: (val, { toValue }) => ({
        start: (cb) => {
          val.setValue(toValue);
          cb?.({ finished: true });
        },
        stop: () => {},
      }),
      spring: (val, { toValue }) => ({
        start: (cb) => {
          val.setValue(toValue);
          cb?.({ finished: true });
        },
        stop: () => {},
      }),
    },
    Keyboard: {
      addListener: jest.fn(() => ({ remove: jest.fn() })),
    },
    Modal: ({ visible, children, ...props }) => (visible ? react.createElement("Modal", props, children) : null),
    Platform: { OS: "ios", select: (values) => values.ios ?? values.default },
    Pressable: host("Pressable"),
    ScrollView: host("ScrollView"),
    StyleSheet: {
      create: (styles) => styles,
      hairlineWidth: 1,
      flatten: (style) => {
        const list = Array.isArray(style) ? style.flat(Infinity) : [style];
        return Object.assign({}, ...list.filter((item) => item && typeof item === "object"));
      },
    },
    Text: host("Text"),
    TextInput: host("TextInput"),
    View: host("View"),
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});

jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children, ...props }) => require("react").createElement("SafeAreaView", props, children),
}));
jest.mock("../../db/cards", () => ({
  listAllCardsForSearch: jest.fn(),
}));
jest.mock("../../db/decks", () => ({
  listDecks: jest.fn(),
}));
jest.mock("../../db/folders", () => ({
  listFolders: jest.fn(),
}));

const { listAllCardsForSearch } = require("../../db/cards");
const { listDecks } = require("../../db/decks");
const { listFolders } = require("../../db/folders");

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("CardAttachmentSheet", () => {
  beforeEach(() => {
    listFolders.mockResolvedValue([{ id: 10, name: "Marketing" }]);
    listDecks.mockResolvedValue([
      { id: 1, name: "Ofertas", folder_id: 10, tags: [{ id: 100, name: "Parcial" }] },
    ]);
    listAllCardsForSearch.mockResolvedValue([
      { id: 501, deck_id: 1, front: "¿Qué es valor?", back: "Beneficio percibido" },
      { id: 502, deck_id: 1, front: "¿Qué es precio?", back: "Sacrificio monetario" },
    ]);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test("mantiene sin colapsar los filtros horizontales y permite seleccionar y confirmar tarjetas", async () => {
    const onConfirm = jest.fn();
    const onClose = jest.fn();
    let tree;
    try {
      await act(async () => {
        tree = create(
          <CardAttachmentSheet visible onClose={onClose} selected={[]} onConfirm={onConfirm} />
        );
        await flush();
      });

      const horizontalScrolls = tree.root.findAll(
        (node) => node.type === ScrollView && node.props.horizontal === true
      );
      expect(horizontalScrolls.length).toBe(3);
      for (const scroller of horizontalScrolls) {
        const flat = StyleSheet.flatten(scroller.props.style);
        expect(flat.flexShrink).toBe(0);
        expect(flat.flexGrow).toBe(0);
      }

      const firstCardRow = tree.root.find(
        (node) =>
          typeof node.props?.onPress === "function" &&
          node.props?.accessibilityState?.selected === false &&
          node.findAll((child) => child.props?.children === "¿Qué es valor?").length > 0
      );
      await act(async () => {
        firstCardRow.props.onPress();
      });

      const confirmBtn = tree.root.find(
        (node) => typeof node.props?.onPress === "function" && node.props?.label === "Adjuntar 1"
      );
      await act(async () => {
        confirmBtn.props.onPress();
      });

      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(onConfirm.mock.calls[0][0]).toEqual([
        expect.objectContaining({ id: 501, deckName: "Ofertas" }),
      ]);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        tree?.unmount();
      });
    }
  });
});
