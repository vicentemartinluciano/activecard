import { sanitizeLinkUrl } from "./richLink";

// Extensiones del formato de texto: se usan solo donde las marcas anteriores
// no pueden representar el contenido sin pérdidas. Los lectores nuevos siguen
// leyendo todas las tarjetas anteriores; un cliente viejo debe actualizarse.
export const LIST_SENTINEL = "\uE032";
export const FORMATTED_SENTINEL = "\uE033";
export const CODE_BLOCK_SENTINEL = "\uE035";
export const CALLOUT_SENTINEL = "\uE036";
export const CALLOUT_TONES = ["azul", "verde", "rojo", "amarillo", "violeta"];

const encode = (sentinel, value) => sentinel + encodeURIComponent(JSON.stringify(value));
function decode(line, sentinel) {
  if (!line.startsWith(sentinel)) return null;
  try { return JSON.parse(decodeURIComponent(line.slice(1))); } catch { return null; }
}
export const encodeList = (value) => encode(LIST_SENTINEL, value);
export function decodeList(line) {
  const value = decode(line, LIST_SENTINEL);
  if (!value || typeof value.ordered !== "boolean" || !Number.isSafeInteger(value.start) || value.start < 1 ||
      !Array.isArray(value.items) || !value.items.length || value.items.some(item => typeof item !== "string")) return null;
  return { ordered: value.ordered, start: value.start, items: value.items };
}
export const encodeCodeBlock = (value) => {
  const code = typeof value?.code === "string" ? value.code : "";
  const rawLang = typeof value?.language === "string" ? value.language.trim() : "";
  const language = /^[a-zA-Z0-9_+#.-]{1,32}$/.test(rawLang) ? rawLang.toLowerCase() : "";
  return encode(CODE_BLOCK_SENTINEL, { language, code });
};

export function decodeCodeBlock(line) {
  const value = decode(line, CODE_BLOCK_SENTINEL);
  if (!value || typeof value.code !== "string") return null;
  const rawLang = typeof value.language === "string" ? value.language.trim() : "";
  const language = /^[a-zA-Z0-9_+#.-]{1,32}$/.test(rawLang) ? rawLang.toLowerCase() : "";
  return { language, code: value.code };
}

export const encodeCallout = (value) => {
  const tone = CALLOUT_TONES.includes(value?.tone) ? value.tone : "azul";
  const icon = typeof value?.icon === "string" ? value.icon.trim().slice(0, 8) : "";
  const content = typeof value?.content === "string" ? value.content : "";
  return encode(CALLOUT_SENTINEL, { tone, ...(icon ? { icon } : {}), content });
};

export function decodeCallout(line) {
  const value = decode(line, CALLOUT_SENTINEL);
  if (!value || typeof value.content !== "string") return null;
  const tone = CALLOUT_TONES.includes(value.tone) ? value.tone : "azul";
  const icon = typeof value.icon === "string" ? value.icon.trim().slice(0, 8) : "";
  return { tone, icon, content: value.content };
}

export const encodeFormatted = (value) => encode(FORMATTED_SENTINEL, normalizeFormatted(value));
function normalizeFormatted(value) {
  if (!value || !["p", "heading1", "heading2", "heading3", "quote", "li", "ol"].includes(value.kind) ||
      ![null, "left", "center", "right"].includes(value.align) || !Array.isArray(value.spans) ||
      value.spans.some(span => typeof span?.text !== "string")) return null;
  if (value.kind === "ol" && (!Number.isSafeInteger(value.number) || value.number < 1)) return null;
  return { kind: value.kind, align: value.align, ...(value.kind === "ol" ? { number: value.number } : {}),
    ...(value.quoteStart ? { quoteStart: true } : {}), spans: value.spans.map(span => {
      const linkHref = span.link?.href ? sanitizeLinkUrl(span.link.href) : null;
      return {
        text: span.text,
        ...Object.fromEntries(["bold", "italic", "underline", "strike", "highlight", "code"].filter(flag => span[flag] === true).map(flag => [flag, true])),
        ...(["rojo", "naranja", "amarillo", "verde", "azul", "violeta"].includes(span.color) ? { color: span.color } : {}),
        ...(linkHref ? { link: { href: linkHref, display: span.link.display === "mention" ? "mention" : "inline" } } : {}),
      };
    }) };
}
export const decodeFormatted = line => normalizeFormatted(decode(line, FORMATTED_SENTINEL));
