import { Node, mergeAttributes } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { CALLOUT_TONES } from "./richContent";

export const CALLOUT_BTN_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.7.5 1 1.2 1 2h6c0-.8.3-1.5 1-2A7 7 0 0 0 12 2Z"/></svg>';

function sanitizeTone(raw) {
  const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return CALLOUT_TONES.includes(clean) ? clean : "azul";
}

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      tone: {
        default: "azul",
        parseHTML: (el) => sanitizeTone(el.getAttribute("data-tone")),
        renderHTML: (attrs) => ({ "data-tone": sanitizeTone(attrs.tone) }),
      },
      icon: {
        default: "",
        parseHTML: (el) => String(el.getAttribute("data-icon") || "").trim().slice(0, 8),
        renderHTML: (attrs) => (attrs.icon ? { "data-icon": String(attrs.icon).trim().slice(0, 8) } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'aside[data-type="callout"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["aside", mergeAttributes({ "data-type": "callout" }, HTMLAttributes), 0];
  },

  addCommands() {
    return {
      insertCallout:
        (attrs = {}) =>
        ({ chain }) =>
          chain()
            .insertContent({
              type: this.name,
              attrs: {
                tone: sanitizeTone(attrs.tone),
                icon: typeof attrs.icon === "string" ? attrs.icon.trim().slice(0, 8) : "",
              },
              content: [{ type: "paragraph" }],
            })
            .run(),
      toggleCallout:
        (attrs = {}) =>
        ({ commands }) =>
          commands.toggleWrap(this.name, {
            tone: sanitizeTone(attrs.tone),
            icon: typeof attrs.icon === "string" ? attrs.icon.trim().slice(0, 8) : "",
          }),
      setCalloutTone:
        (tone) =>
        ({ commands }) =>
          commands.updateAttributes(this.name, { tone: sanitizeTone(tone) }),
    };
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty || $from.parent.type.name !== "paragraph" || $from.parent.content.size > 0 || $from.depth < 2) {
          return false;
        }
        const parent = $from.node($from.depth - 1);
        if (parent.type.name !== this.name || $from.index($from.depth - 1) !== parent.childCount - 1) {
          return false;
        }
        if (parent.childCount === 1) return false;
        const end = $from.after($from.depth - 1);
        const tr = state.tr.delete($from.before(), $from.after());
        const pos = tr.mapping.map(end);
        tr.insert(pos, state.schema.nodes.paragraph.create());
        this.editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView());
        return true;
      },
    };
  },
});
