import { validColumnWidths } from "./richTable";
import { encodeCallout, encodeCodeBlock, encodeFormatted, encodeList } from "./richContent";
import { encodeLinkBlock, sanitizeLinkUrl } from "./richLink";
import { matchMathAt } from "./mathLatex";
// Conversión entre las marcas de richtext.js y HTML (TipTap) — el puente del
// editor Notion (NotionField). Sin DOM: un solo code path para jest-expo,
// nativo y web. Reusa parseRich (única implementación marcas→spans de la app;
// richtext.js NO se toca).
//
// Convenciones SOBRE el formato de marcas (parseRich las ve como texto plano,
// así las tarjetas viejas y el render de estudio no cambian):
//   - línea "---"        ↔ <hr>   (divisor)
//   - líneas "N. texto"  ↔ <ol>   (lista numerada; la numeración se regenera)
//   - títulos/cita       ↔ sentinel privado invisible al inicio de la línea
//   - "→" es un carácter literal (el atajo "->" lo inserta el editor)
//
// Cuando la gramática anterior no alcanza (estilos combinados, marcadores
// literales o saltos internos), una línea estructurada conserva todos los spans.
// Las listas complejas guardan sus ítems recursivamente; las simples mantienen
// las marcas anteriores.

import {
  ALIGN_BY_CHAR,
  ALIGN_SENTINELS,
  BLOCK_BY_CHAR,
  BLOCK_SENTINELS,
  IMG_SENTINEL,
  QUOTE_START_SENTINEL,
  encodeTable,
  encodeToggle,
  parseRich,
} from "./richtext";
import { textColors } from "../theme";

// ---------------------------------------------------------------------------
// marcas → HTML

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ESCAPES[c]);
}

// Un span a HTML, anidando de adentro hacia afuera (en HTML el orden no
// tiene la ambigüedad del lado de las marcas).
function spanToHtml(span) {
  let html = escapeHtml(span.text).replace(/\n/g, "<br>");
  if (span.code) html = `<code>${html}</code>`;
  if (span.italic) html = `<em>${html}</em>`;
  if (span.bold) html = `<strong>${html}</strong>`;
  if (span.underline) html = `<u>${html}</u>`;
  if (span.highlight) html = `<mark>${html}</mark>`;
  if (span.strike) html = `<s>${html}</s>`;
  if (span.color && textColors[span.color]) {
    html = `<span data-color="${span.color}" style="color: ${textColors[span.color]}">${html}</span>`;
  }
  if (span.link?.href) {
    const display = span.link.display === "mention" ? "mention" : "inline";
    html = `<a href="${escapeHtml(span.link.href)}" data-link-display="${display}">${html}</a>`;
  }
  return html;
}

function spansToHtml(spans) {
  return spans.map(spanToHtml).join("");
}

// Consume `n` caracteres del inicio de una lista de spans (para sacar el
// prefijo "N. " de las líneas de lista numerada).
function stripSpanChars(spans, n) {
  const out = [];
  let remaining = n;
  for (const span of spans) {
    if (remaining >= span.text.length) {
      remaining -= span.text.length;
      continue;
    }
    out.push(remaining > 0 ? { ...span, text: span.text.slice(remaining) } : span);
    remaining = 0;
  }
  return out;
}

const OL_RE = /^(\d{1,4})\. /;

// Forma de un bloque de parseRich, con los bloques NUEVOS del formato ya
// interpretados: "---" = divisor, "N. " = ítem de lista numerada. Es la única
// definición de esto en la app — la usan marksToHtml y el render (RichText).
export function describeBlock(block) {
  if (block.type === "formatted") return { ...block, kind: block.kind };
  if (block.type === "list") return { kind: "list", ordered: block.ordered, start: block.start, items: block.items, spans: [] };
  if (block.type === "codeBlock") return { kind: "codeBlock", language: block.language || "", code: block.code, spans: [] };
  if (block.type === "callout") return { kind: "callout", tone: block.tone || "azul", icon: block.icon || "", content: block.content, spans: [] };
  if (block.type === "toggle") return { kind: "toggle", summary: block.summary, content: block.content, spans: [] };
  if (block.type === "table") return { kind: "table", rows: block.rows, spans: [] };
  if (block.type === "linkBlock") return { kind: "linkBlock", link: block.link, spans: [], align: null };
  // Las listas nunca llevan alineación (align null → el render las deja a la
  // izquierda, no heredan el default de la cara).
  if (block.type === "li") return { kind: "li", spans: block.spans, align: null };

  // Sentinel de alineación al inicio de la línea (invisible): alineación
  // EXPLÍCITA. Sin sentinel → align null ("sin tocar", el render aplica el
  // default de la cara).
  let spans = block.spans;
  let align = null;
  const firstChar = spans.length ? spans[0].text[0] : undefined;
  if (firstChar && ALIGN_BY_CHAR[firstChar]) {
    align = ALIGN_BY_CHAR[firstChar];
    spans = stripSpanChars(spans, 1);
  }

  let kind = "p";
  const blockChar = spans.length ? spans[0].text[0] : undefined;
  const quoteStart = blockChar === QUOTE_START_SENTINEL;
  if (quoteStart) {
    kind = "quote";
    spans = stripSpanChars(spans, 1);
  }
  if (blockChar && BLOCK_BY_CHAR[blockChar]) {
    kind = BLOCK_BY_CHAR[blockChar];
    spans = stripSpanChars(spans, 1);
  }

  const plain = spans.map((s) => s.text).join("");
  // Imagen: sentinel + "<ancho%> " + data URI. Sin ancho (marcador viejo que
  // arranca directo con "data:") = 100 (a todo lo ancho).
  if (kind === "p" && plain.startsWith(IMG_SENTINEL)) {
    const rest = plain.slice(IMG_SENTINEL.length);
    const m = /^(\d{1,3}) (data:[\s\S]*)$/.exec(rest);
    const width = m ? Number(m[1]) : 100;
    const src = m ? m[2] : rest;
    return { kind: "img", src, width, spans: [], align };
  }
  if (kind === "p" && plain.trim() === "---") return { kind: "hr", spans: [], align };
  const m = OL_RE.exec(plain);
  if (kind === "p" && m) {
    // La numeración es un bloque de lista → sin alineación.
    return { kind: "ol", number: Number(m[1]), spans: stripSpanChars(spans, m[0].length), align: null };
  }
  return { kind, spans, align, ...(quoteStart ? { quoteStart: true } : {}) };
}

// La persistencia representa cada párrafo de una cita como una línea con su
// sentinel. Para mostrarla, las líneas consecutivas deben volver a ser un solo
// bloque visual, igual que el <blockquote> del editor.
export function groupQuoteRuns(blocks) {
  const grouped = [];
  for (const block of blocks) {
    const previous = grouped[grouped.length - 1];
    if (block.kind === "quote" && !block.quoteStart && previous?.kind === "quoteGroup") {
      previous.blocks.push(block);
    } else if (block.kind === "quote") {
      grouped.push({ kind: "quoteGroup", blocks: [block] });
    } else {
      grouped.push(block);
    }
  }
  return grouped;
}

// Reúne bloques de ecuación en bloque ($$...$$ o \[...\], en una línea o multilínea)
// para que RichText los renderice centrados y sin partirse entre párrafos.
export function groupDisplayMathBlocks(blocks) {
  const out = [];
  let i = 0;
  while (i < blocks.length) {
    const block = blocks[i];
    if (block.kind === "p" && Array.isArray(block.spans)) {
      const plain = block.spans.map((s) => s.text).join("").trim();
      const single = plain ? matchMathAt(plain, 0) : null;
      if (single && single.display && single.end === plain.length) {
        out.push({ kind: "mathBlock", latex: single.latex, align: block.align || null });
        i += 1;
        continue;
      }
      if ((plain.startsWith("$$") || plain.startsWith("\\[")) && !single) {
        let matched = null;
        let closeIdx = -1;
        for (let j = i + 1; j < blocks.length; j += 1) {
          if (blocks[j].kind !== "p" || !Array.isArray(blocks[j].spans)) break;
          const combined = blocks
            .slice(i, j + 1)
            .map((item) => item.spans.map((s) => s.text).join(""))
            .join("\n")
            .trim();
          const candidate = matchMathAt(combined, 0);
          if (candidate && candidate.display && candidate.end === combined.length) {
            matched = candidate;
            closeIdx = j;
            break;
          }
        }
        if (matched && closeIdx !== -1) {
          out.push({ kind: "mathBlock", latex: matched.latex, align: block.align || null });
          i = closeIdx + 1;
          continue;
        }
      }
    }
    out.push(block);
    i += 1;
  }
  return out;
}

// style="text-align:..." para un bloque. Se emite para cualquier alineación
// EXPLÍCITA (incluida izquierda); align null → sin style.
function alignStyle(align) {
  return align ? ` style="text-align: ${align}"` : "";
}

export function marksToHtml(marcas) {
  const blocks = parseRich(marcas == null ? "" : marcas).map(describeBlock);
  const out = [];
  let i = 0;
  while (i < blocks.length) {
    const block = blocks[i];

    if (block.kind === "list") {
      const tag = block.ordered ? "ol" : "ul";
      out.push(`<${tag}${block.ordered && block.start !== 1 ? ` start="${block.start}"` : ""}>${block.items.map(item => `<li>${marksToHtml(item) || "<p></p>"}</li>`).join("")}</${tag}>`);
      i++;
      continue;
    }

    if (block.kind === "codeBlock") {
      const langAttr = block.language ? ` class="language-${escapeHtml(block.language)}"` : "";
      out.push(`<pre><code${langAttr}>${escapeHtml(block.code)}</code></pre>`);
      i++;
      continue;
    }

    if (block.kind === "callout") {
      out.push(
        `<aside data-type="callout" data-tone="${escapeHtml(block.tone || "azul")}" data-icon="${escapeHtml(block.icon || "")}">${marksToHtml(block.content) || "<p></p>"}</aside>`
      );
      i++;
      continue;
    }

    if (block.kind === "toggle") {
      out.push(`<details data-type="toggle"><summary>${marksToHtml(block.summary) || "<p></p>"}</summary><div data-type="toggle-content">${marksToHtml(block.content) || "<p></p>"}</div></details>`);
      i++;
      continue;
    }

    if (block.kind === "table") {
      out.push(`<table><tbody>${block.rows.map((row) => `<tr>${row.map((cell) => {
        const tag = cell.header ? "th" : "td";
        const span = (name) => Number.isInteger(cell[name]) && cell[name] > 1 && cell[name] <= 100 ? ` ${name}="${cell[name]}"` : "";
        const widths = validColumnWidths(cell.colwidth, cell.colspan || 1) ? ` colwidth="${cell.colwidth.join(",")}"` : "";
        return `<${tag}${span("colspan")}${span("rowspan")}${widths}>${marksToHtml(cell.text) || "<p></p>"}</${tag}>`;
      }).join("")}</tr>`).join("")}</tbody></table>`);
      i++;
      continue;
    }

    if (block.kind === "linkBlock") {
      out.push(
        `<div data-link-url="${escapeHtml(block.link.url)}" data-link-title="${escapeHtml(block.link.title || "")}" data-link-desc="${escapeHtml(block.link.description || "")}" data-link-variant="${block.link.variant === "card" ? "card" : "bookmark"}"></div>`
      );
      i++;
      continue;
    }

    if (block.kind === "hr") {
      out.push("<hr>");
      i++;
      continue;
    }

    if (block.kind === "img") {
      const w = block.width && block.width !== 100 ? ` style="width: ${block.width}%"` : "";
      out.push(`<img src="${escapeHtml(block.src)}"${w}>`);
      i++;
      continue;
    }

    // Corridas consecutivas de viñetas o numeradas → una sola lista
    // (TipTap anida <p> dentro de cada <li>).
    if (block.kind === "li" || block.kind === "ol") {
      const tag = block.kind === "li" ? "ul" : "ol";
      const start = block.kind === "ol" ? block.number : 1;
      const items = [];
      while (i < blocks.length && blocks[i].kind === block.kind && (tag !== "ol" || blocks[i].number === start + items.length)) {
        items.push(blocks[i].spans);
        i++;
      }
      const attr = tag === "ol" && start !== 1 ? ` start="${start}"` : "";
      out.push(
        `<${tag}${attr}>${items.map((sp) => `<li><p>${spansToHtml(sp)}</p></li>`).join("")}</${tag}>`
      );
      continue;
    }

    // TipTap modela una cita de varios párrafos como un blockquote que contiene
    // varios <p>. Agrupar las líneas citadas consecutivas evita que al reabrir
    // el editor aparezcan como citas separadas.
    if (block.kind === "quote") {
      const quotes = [];
      while (i < blocks.length && blocks[i].kind === "quote" && (!quotes.length || !blocks[i].quoteStart)) {
        quotes.push(blocks[i]);
        i++;
      }
      if (quotes.length === 1) {
        const quote = quotes[0];
        out.push(`<blockquote${alignStyle(quote.align)}>${spansToHtml(quote.spans)}</blockquote>`);
      } else {
        out.push(
          `<blockquote>${quotes
            .map((quote) => `<p${alignStyle(quote.align)}>${spansToHtml(quote.spans)}</p>`)
            .join("")}</blockquote>`
        );
      }
      continue;
    }

    const tag = block.kind === "heading1" ? "h1"
      : block.kind === "heading2" ? "h2"
        : block.kind === "heading3" ? "h3"
          : "p";
    out.push(`<${tag}${alignStyle(block.align)}>${spansToHtml(block.spans)}</${tag}>`);
    i++;
  }
  return out.join("");
}

// ---------------------------------------------------------------------------
// HTML → marcas

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s) {
  return s.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, code) => {
    if (code[0] === "#") {
      const isHex = code[1] === "x" || code[1] === "X";
      const num = isHex ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(num) ? String.fromCodePoint(num) : all;
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, code) ? ENTITIES[code] : all;
  });
}

function attrFromAttrs(attrs, name) {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs);
  return m ? decodeEntities(m[1] != null ? m[1] : m[2]) : "";
}

// Clave de color a partir de data-color o de style="color: hex|rgb(...)".
function colorFromAttrs(attrs) {
  const dm = /data-color\s*=\s*["']?([a-zA-Z]+)["']?/.exec(attrs);
  if (dm && textColors[dm[1]]) return dm[1];
  const sm = /color\s*:\s*(#[0-9a-fA-F]{6}|rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\))/.exec(attrs);
  if (!sm) return null;
  let hex = sm[1];
  if (hex.startsWith("rgb")) {
    const [r, g, b] = hex.match(/\d+/g).map(Number);
    hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  }
  hex = hex.toLowerCase();
  for (const [key, value] of Object.entries(textColors)) {
    if (value.toLowerCase() === hex) return key;
  }
  return null;
}

const MARK_TAGS = {
  strong: "bold",
  b: "bold",
  em: "italic",
  i: "italic",
  u: "underline",
  mark: "highlight",
  s: "strike",
  del: "strike",
  strike: "strike",
  code: "code",
};
const BLOCK_TAGS = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "tr"]);

// src de un <img> (data URI). Soporta comillas dobles o simples.
function srcFromAttrs(attrs) {
  const m = /src\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attrs);
  if (!m) return "";
  return decodeEntities(m[1] != null ? m[1] : m[2]);
}

// Ancho de un <img> desde style="width: N%" (o el atributo width="N%"); 100 si
// no está.
function widthFromAttrs(attrs) {
  const m = /width\s*:\s*(\d{1,3})\s*%/i.exec(attrs) || /width\s*=\s*["']?(\d{1,3})%/i.exec(attrs);
  return m ? Number(m[1]) : 100;
}

// Alineación de un block tag desde style="text-align:..." o data-align.
// Devuelve left/center/right si hay alineación EXPLÍCITA, o null si no hay
// (el editor solo emite el style cuando difiere de su default de cara).
function alignFromAttrs(attrs) {
  const sm = /text-align\s*:\s*(left|center|right)/i.exec(attrs);
  if (sm) return sm[1].toLowerCase();
  const dm = /data-align\s*=\s*["']?(left|center|right)["']?/i.exec(attrs);
  return dm ? dm[1].toLowerCase() : null;
}

export function htmlToMarks(html) {
  const codeBlocks = [];
  const callouts = [];
  const tables = [];
  const toggles = [];
  const cleaned = (html == null ? "" : String(html))
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<style[\s\S]*?<\/style\s*>/gi, "");

  const restoreInnerPlaceholders = (fragment) =>
    fragment
      .replace(/<accode data-index="(\d+)"><\/accode>/g, (_, index) =>
        marksToHtml(encodeCodeBlock(codeBlocks[Number(index)]))
      )
      .replace(/<actoggle data-index="(\d+)"><\/actoggle>/g, (_, index) => {
        const toggle = toggles[Number(index)];
        return marksToHtml(encodeToggle(toggle.summary, toggle.content));
      })
      .replace(/<accallout data-index="(\d+)"><\/accallout>/g, (_, index) =>
        marksToHtml(encodeCallout(callouts[Number(index)]))
      )
      .replace(/<actable data-index="(\d+)"><\/actable>/g, (_, index) =>
        marksToHtml(encodeTable(tables[Number(index)]))
      );

  // 1. Extraer bloques <pre><code> antes de que el parser inline vea <code>.
  const withoutPre = cleaned.replace(/<pre\b([^>]*)>([\s\S]*?)<\/pre\s*>/gi, (_, preAttrs, inner) => {
    const codeTag = /<code\b([^>]*)>([\s\S]*?)<\/code\s*>/i.exec(inner);
    const codeAttrs = codeTag ? codeTag[1] : preAttrs;
    const rawCode = (codeTag ? codeTag[2] : inner)
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "");
    const classAttr = attrFromAttrs(codeAttrs, "class") || attrFromAttrs(preAttrs, "class");
    const langMatch = /\blanguage-([a-zA-Z0-9_+#.-]{1,32})\b/i.exec(classAttr);
    const dataLang = attrFromAttrs(codeAttrs, "data-language") || attrFromAttrs(preAttrs, "data-language");
    const rawLang = (langMatch?.[1] || dataLang || "").trim().toLowerCase();
    const language = /^[a-zA-Z0-9_+#.-]{1,32}$/.test(rawLang) ? rawLang : "";
    codeBlocks.push({ language, code: decodeEntities(rawCode) });
    return `<accode data-index="${codeBlocks.length - 1}"></accode>`;
  });

  // 2. Extraer pares balanceados de <details> (un desplegable puede contener tablas,
  // bloques de código, callouts y otros desplegables).
  let depth = 0, start = 0, bodyStart = 0, cursor = 0, extracted = "";
  for (const match of withoutPre.matchAll(/<(\/?)details\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
    if (!match[1]) {
      if (depth++ === 0) { start = match.index; bodyStart = start + match[0].length; }
    } else if (depth > 0 && --depth === 0) {
      const body = withoutPre.slice(bodyStart, match.index);
      const summary = /<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i.exec(body);
      const content = (summary ? body.replace(summary[0], "") : body).trim()
        .replace(/^<div\b[^>]*data-type=["']toggle-content["'][^>]*>([\s\S]*)<\/div\s*>$/i, "$1");
      toggles.push({
        summary: htmlToMarks(restoreInnerPlaceholders(summary?.[1] || "")),
        content: htmlToMarks(restoreInnerPlaceholders(content)),
      });
      extracted += withoutPre.slice(cursor, start) + `<actoggle data-index="${toggles.length - 1}"></actoggle>`;
      cursor = match.index + match[0].length;
    }
  }
  let src = extracted + withoutPre.slice(cursor);

  // 3. Extraer callouts (<aside data-type="callout">...</aside>) balanceados.
  let cDepth = 0, cStart = 0, cBodyStart = 0, cCursor = 0, cExtracted = "", cAttrs = "", cActive = false;
  for (const match of src.matchAll(/<(\/?)aside\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    if (!match[1]) {
      if (cDepth === 0) {
        const attrs = match[2] || "";
        if (attrFromAttrs(attrs, "data-type") === "callout") {
          cActive = true;
          cStart = match.index;
          cBodyStart = cStart + match[0].length;
          cAttrs = attrs;
          cDepth = 1;
        }
      } else if (cActive) {
        cDepth += 1;
      }
    } else if (cActive && cDepth > 0 && --cDepth === 0) {
      const body = src.slice(cBodyStart, match.index);
      const tone = attrFromAttrs(cAttrs, "data-tone") || "azul";
      const icon = attrFromAttrs(cAttrs, "data-icon") || "";
      callouts.push({ tone, icon, content: htmlToMarks(restoreInnerPlaceholders(body)) });
      cExtracted += src.slice(cCursor, cStart) + `<accallout data-index="${callouts.length - 1}"></accallout>`;
      cCursor = match.index + match[0].length;
      cActive = false;
    }
  }
  src = (cExtracted + src.slice(cCursor))
    .replace(/<div\s+class=["']tableWrapper["']\s*>/gi, "")
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi, (_, body) => {
      const rows = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)].map((row) =>
        [...row[1].matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)].map((cell) => {
          const span = (name) => Math.max(1, Math.min(100, Number(new RegExp(`${name}\\s*=\\s*["']?(\\d+)`, "i").exec(cell[2])?.[1]) || 1));
          const colwidth = (/\bcolwidth\s*=\s*["']([^"']*)["']/i.exec(cell[2])?.[1] || "").split(",").map(Number);
          return { text: htmlToMarks(restoreInnerPlaceholders(cell[3])), header: cell[1].toLowerCase() === "th", colspan: span("colspan"), rowspan: span("rowspan"),
            ...(validColumnWidths(colwidth, span("colspan")) ? { colwidth } : {}) };
        })
      );
      if (!rows.some((row) => row.length)) return "";
      tables.push(rows);
      return `<actable data-index="${tables.length - 1}"></actable>`;
    });

  // Extraer listas complejas balanceadas. Cada ítem vuelve a pasar por este
  // conversor, por lo que conserva sublistas, párrafos, tablas, código, callouts y desplegables.
  const lists = [];
  let listDepth = 0, listStart = 0, listBody = 0, listCursor = 0, listOutput = "", listAttrs = "", listTag = "";
  for (const match of src.matchAll(/<(\/?)((?:ul|ol))\b([^>]*)>/gi)) {
    if (!match[1]) {
      if (listDepth++ === 0) { listStart = match.index; listBody = match.index + match[0].length; listTag = match[2].toLowerCase(); listAttrs = match[3]; }
    } else if (listDepth > 0 && --listDepth === 0) {
      const body = src.slice(listBody, match.index);
      const complex =
        /<(?:ul|ol|blockquote|h[1-3]|actoggle|accallout|accode|actable|img|hr)\b/i.test(body) ||
        /<div\b[^>]*\bdata-link-url\s*=/i.test(body) ||
        /<\/p>\s*<p\b/i.test(body);
      if (!complex) continue;
      const items = [];
      let itemDepth = 0, itemStart = 0;
      for (const item of body.matchAll(/<(\/?)li\b[^>]*>/gi)) {
        if (!item[1]) { if (itemDepth++ === 0) itemStart = item.index + item[0].length; }
        else if (itemDepth > 0 && --itemDepth === 0) {
          const content = restoreInnerPlaceholders(body.slice(itemStart, item.index));
          items.push(htmlToMarks(content));
        }
      }
      if (!items.length) continue;
      const start = Math.max(1, Number(/start\s*=\s*["']?(\d+)/i.exec(listAttrs)?.[1]) || 1);
      lists.push({ ordered: listTag === "ol", start, items });
      listOutput += src.slice(listCursor, listStart) + `<aclist data-index="${lists.length - 1}"></aclist>`;
      listCursor = match.index + match[0].length;
    }
  }
  src = listOutput + src.slice(listCursor);

  const blocks = []; // { prefix: "" | "- " | "N. " | "hr", spans: [] }
  let cur = null;
  const stack = []; // pila de estilos inline: { tag, style }
  const listStack = []; // { type: 'ul'|'ol', count }
  const quoteStack = []; // { align }; un blockquote puede contener varios <p>
  let liJustOpened = false;

  const curStyle = () => (stack.length ? stack[stack.length - 1].style : {});
  const openBlock = (prefix = "", align = null) => {
    cur = { prefix, spans: [], align, quoteId: quoteStack[quoteStack.length - 1] };
    blocks.push(cur);
  };
  const closeBlock = () => {
    cur = null;
  };
  const pushText = (text) => {
    const clean = decodeEntities(text);
    if (!clean) return;
    if (!cur && !clean.trim()) return; // whitespace entre bloques: ignorar
    if (!cur) openBlock();
    cur.spans.push({ text: clean, ...curStyle() });
  };

  const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/g;
  let last = 0;
  let m;
  while ((m = TAG_RE.exec(src))) {
    pushText(src.slice(last, m.index));
    last = TAG_RE.lastIndex;
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    const attrs = m[3] || "";
    const wasLiJustOpened = liJustOpened;
    liJustOpened = false;

    if (!closing) {
      if (tag === "aclist") {
        closeBlock();
        blocks.push({ prefix: "list", list: lists[Number(/data-index="(\d+)"/.exec(attrs)?.[1])], spans: [] });
        continue;
      }
      if (tag === "accode") {
        closeBlock();
        blocks.push({ prefix: "codeBlock", codeBlock: codeBlocks[Number(/data-index="(\d+)"/.exec(attrs)?.[1])], spans: [] });
        continue;
      }
      if (tag === "accallout") {
        closeBlock();
        blocks.push({ prefix: "callout", callout: callouts[Number(/data-index="(\d+)"/.exec(attrs)?.[1])], spans: [] });
        continue;
      }
      if (tag === "actoggle") {
        closeBlock();
        blocks.push({ prefix: "toggle", ...toggles[Number(/data-index="(\d+)"/.exec(attrs)?.[1])], spans: [] });
        continue;
      }
      if (tag === "actable") {
        closeBlock();
        blocks.push({ prefix: "table", rows: tables[Number(/data-index="(\d+)"/.exec(attrs)?.[1])], spans: [] });
        continue;
      }
      if (tag === "div" && /\bdata-link-url\s*=/.test(attrs)) {
        closeBlock();
        const url = sanitizeLinkUrl(attrFromAttrs(attrs, "data-link-url"));
        if (url) {
          blocks.push({
            prefix: "linkBlock",
            link: {
              url,
              title: attrFromAttrs(attrs, "data-link-title"),
              description: attrFromAttrs(attrs, "data-link-desc"),
              variant: attrFromAttrs(attrs, "data-link-variant") === "card" ? "card" : "bookmark",
            },
            spans: [],
          });
        }
        let divDepth = 1;
        let endLast = TAG_RE.lastIndex;
        let token;
        while ((token = TAG_RE.exec(src))) {
          if (token[2].toLowerCase() !== "div") continue;
          divDepth += token[1] === "/" ? -1 : 1;
          if (!divDepth) {
            endLast = TAG_RE.lastIndex;
            break;
          }
        }
        last = divDepth ? src.length : endLast;
        if (divDepth) break;
        continue;
      }
      if (tag === "br") {
        if (!cur) openBlock();
        cur.spans.push({ text: "\n", ...curStyle() });
        continue;
      }
      if (tag === "hr") {
        closeBlock();
        if (tag === "hr") {
          blocks.push({ prefix: "hr", spans: [] });
        }
        continue;
      }
      if (tag === "img") {
        closeBlock();
        const src = srcFromAttrs(attrs);
        if (src) blocks.push({ prefix: "img", src, width: widthFromAttrs(attrs), spans: [] });
        continue;
      }
      if (tag === "ul" || tag === "ol") {
        const sm = /start\s*=\s*["']?(\d+)["']?/.exec(attrs);
        listStack.push({ type: tag, count: sm ? Number(sm[1]) - 1 : 0 });
        closeBlock();
        continue;
      }
      if (tag === "li") {
        const list = listStack[listStack.length - 1];
        if (list && list.type === "ol") {
          list.count += 1;
          openBlock(`${list.count}. `);
        } else {
          openBlock("- ");
        }
        liJustOpened = true;
        continue;
      }
      if (BLOCK_TAGS.has(tag)) {
        if (tag === "blockquote") {
          closeBlock();
          const quote = { align: alignFromAttrs(attrs) };
          quoteStack.push(quote);
          // También soporta HTML compacto: <blockquote>texto</blockquote>.
          openBlock("quote", quote.align);
          continue;
        }
        // <li><p>: el <p> reusa el bloque recién abierto por el <li>.
        if (wasLiJustOpened && cur && cur.spans.length === 0) continue;
        const quote = quoteStack[quoteStack.length - 1];
        if (quote) {
          const align = alignFromAttrs(attrs) || quote.align;
          // El primer <p> reutiliza el bloque vacío abierto por <blockquote>;
          // los siguientes crean nuevas líneas, todas con formato de cita.
          if (cur?.prefix === "quote" && cur.spans.length === 0) {
            cur.align = align;
          } else {
            closeBlock();
            openBlock("quote", align);
          }
          continue;
        }
        closeBlock();
        const prefix = tag === "h1" ? "heading1"
          : tag === "h2" ? "heading2"
            : tag === "h3" ? "heading3"
              : tag === "blockquote" ? "quote"
                : "";
        openBlock(prefix, alignFromAttrs(attrs));
        continue;
      }
      // Tags inline: los de marca aplican estilo; los desconocidos solo se
      // apilan para que sus cierres no desbalanceen (el texto se conserva).
      const prop = MARK_TAGS[tag];
      let style = curStyle();
      if (prop) style = { ...style, [prop]: true };
      else if (tag === "span") {
        const color = colorFromAttrs(attrs);
        if (color) style = { ...style, color };
      } else if (tag === "a") {
        const hrefMatch = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attrs);
        const rawHref = hrefMatch ? decodeEntities(hrefMatch[1] ?? hrefMatch[2]) : "";
        const href = sanitizeLinkUrl(rawHref);
        if (href) {
          const display = attrFromAttrs(attrs, "data-link-display") === "mention" ? "mention" : "inline";
          style = { ...style, link: { href, display } };
        }
      }
      stack.push({ tag, style });
      continue;
    }

    // Cierres.
    if (tag === "ul" || tag === "ol") {
      listStack.pop();
      closeBlock();
      continue;
    }
    if (tag === "li" || tag === "br" || tag === "hr") {
      closeBlock();
      continue;
    }
    if (tag === "blockquote") {
      closeBlock();
      quoteStack.pop();
      continue;
    }
    if (BLOCK_TAGS.has(tag)) {
      closeBlock();
      continue;
    }
    // Cierre inline tolerante: pop hasta encontrar el tag (si está).
    for (let k = stack.length - 1; k >= 0; k--) {
      if (stack[k].tag === tag) {
        stack.length = k;
        break;
      }
    }
  }
  pushText(src.slice(last));

  return blocksToMarks(blocks);
}

// ---------------------------------------------------------------------------
// spans → marcas (serialización canónica)

function flagsKey(s) {
  const linkKey = s.link?.href ? `${s.link.display === "mention" ? "mention" : "inline"}:${s.link.href}` : "";
  return `${!!s.bold}|${!!s.italic}|${!!s.underline}|${!!s.highlight}|${!!s.strike}|${!!s.code}|${s.color || ""}|${linkKey}`;
}

function mergeSpans(spans) {
  const out = [];
  for (const span of spans) {
    if (!span.text) continue;
    const prev = out[out.length - 1];
    if (prev && flagsKey(prev) === flagsKey(span)) prev.text += span.text;
    else out.push({ ...span });
  }
  return out;
}

// Orden canónico (afuera → adentro): link → [[color: == __ ~~ ** * `
const RANK = { "==": 1, "__": 2, "~~": 3, "**": 4, "*": 5, "`": 6 };
const rankOf = (mark) => (mark.startsWith("link:") ? -1 : mark.startsWith("color:") ? 0 : RANK[mark]);

// Marcadores presentes en un span, en orden canónico.
// ***a*** NO es expresable en la gramática de richtext.js: si el span tiene
// bold+italic y ninguna marca intermedia, el candidato anterior no alcanza.
// blocksToMarks detecta la diferencia y conserva ambos en una línea estructurada.
function marksOf(span) {
  const linkHref = span.link?.href ? sanitizeLinkUrl(span.link.href) : null;
  const linkDisplay = span.link?.display === "mention" ? "mention" : "inline";
  const colorKey = span.color && textColors[span.color] ? span.color : null;
  const bold = !!span.bold;
  const underline = !!span.underline;
  const highlight = !!span.highlight;
  const strike = !!span.strike;
  const code = !!span.code;
  const hasSeparator = !!colorKey || highlight || underline || strike;
  const italic = bold && span.italic && !hasSeparator ? false : !!span.italic;

  const out = [];
  if (linkHref) out.push(`link:${linkDisplay}:${linkHref}`);
  if (colorKey) out.push(`color:${colorKey}`);
  if (highlight) out.push("==");
  if (underline) out.push("__");
  if (strike) out.push("~~");
  if (bold) out.push("**");
  if (italic) out.push("*");
  if (code) out.push("`");
  return out;
}

function wrapMark(mark, inner) {
  if (mark.startsWith("link:")) {
    const first = mark.indexOf(":");
    const second = mark.indexOf(":", first + 1);
    const display = mark.slice(first + 1, second);
    const href = mark.slice(second + 1);
    return display === "mention" ? `[${inner}](${href} "mention")` : `[${inner}](${href})`;
  }
  return mark.startsWith("color:") ? `[[${mark.slice(6)}:${inner}]]` : `${mark}${inner}${mark}`;
}

// Qué marcadores puede emitir AHORA un span, dado lo ya aplicado por fuera:
//  - "*" y "`" solo cuando quedan al final (el más interno);
//  - si ** y * conviven, se RESERVA un separador para que quede entre ambos
//    (**__*a*__**) y así ** y * nunca terminan adyacentes.
function choosableMarks(marks, applied) {
  const remaining = marks.filter((m) => !applied.includes(m));
  if (remaining.length === 0) return [];
  const seps = remaining.filter((m) => m !== "**" && m !== "*" && m !== "`" && !m.startsWith("link:"));
  const reserved =
    remaining.includes("**") && remaining.includes("*") && seps.length === 1 ? seps[0] : null;
  let out = remaining.filter((m) => m !== reserved);
  if (out.length > 1) out = out.filter((m) => m !== "`");
  if (out.length > 1) out = out.filter((m) => m !== "*");
  return out;
}

// Serializa factorizando marcadores comunes de spans ADYACENTES: se elige el
// que abarque el tramo más largo (empate → orden canónico), así
// "==a [[rojo:b]]==" sale con UN solo par de ==. Sin esto cada span repetiría
// su marcador ("==a ==[[rojo:==b==]]"): parseRich lo entiende igual, pero el
// texto guardado queda ilegible.
function serializeSpans(items, applied) {
  let out = "";
  let i = 0;
  while (i < items.length) {
    const choosable = choosableMarks(items[i].marks, applied);
    if (choosable.length === 0) {
      out += items[i].span.text;
      i++;
      continue;
    }
    const runOf = (mark) => {
      let j = i;
      while (j < items.length && choosableMarks(items[j].marks, applied).includes(mark)) j++;
      return j - i;
    };
    let best = choosable[0];
    let bestRun = 0;
    for (const mark of choosable) {
      const run = runOf(mark);
      if (run > bestRun || (run === bestRun && rankOf(mark) < rankOf(best))) {
        best = mark;
        bestRun = run;
      }
    }
    const end = i + runOf(best);
    out += wrapMark(best, serializeSpans(items.slice(i, end), [...applied, best]));
    i = end;
  }
  return out;
}

function blocksToMarks(blocks) {
  const lines = blocks.map((b, index) => {
    if (b.prefix === "list") return encodeList(b.list);
    if (b.prefix === "codeBlock") return encodeCodeBlock(b.codeBlock);
    if (b.prefix === "callout") return encodeCallout(b.callout);
    if (b.prefix === "toggle") return encodeToggle(b.summary, b.content);
    if (b.prefix === "table") return encodeTable(b.rows);
    if (b.prefix === "linkBlock") return encodeLinkBlock(b.link);
    if (b.prefix === "hr") return "---";
    if (b.prefix === "img") return `${IMG_SENTINEL}${b.width || 100} ${b.src}`;
    const spans = mergeSpans(b.spans);
    const items = spans.map((span) => ({ span, marks: marksOf(span) }));
    // Sentinel de alineación EXPLÍCITA solo en párrafos (las listas van sin
    // alineación). b.align null = "sin tocar" → sin sentinel.
    const previous = blocks[index - 1];
    const separateQuote = b.prefix === "quote" && previous?.prefix === "quote" && previous.quoteId !== b.quoteId;
    const blockSentinel = separateQuote ? QUOTE_START_SENTINEL : BLOCK_SENTINELS[b.prefix] || "";
    const textualPrefix = blockSentinel ? "" : b.prefix || "";
    const sentinel = !textualPrefix && b.align ? ALIGN_SENTINELS[b.align] || "" : "";
    const candidate = `${sentinel}${blockSentinel}${textualPrefix}${serializeSpans(items, [])}`;
    const expected = { kind: b.prefix === "- " ? "li" : /^\d+\. $/.test(b.prefix) ? "ol" : b.prefix || "p",
      spans, align: b.align || null, ...(separateQuote ? { quoteStart: true } : {}),
      ...(/^\d+\. $/.test(b.prefix) ? { number: Number(b.prefix.split(".")[0]) } : {}) };
    const decoded = parseRich(candidate).map(describeBlock);
    const signature = block => JSON.stringify({ kind: block.kind, align: block.align || null, number: block.number,
      spans: mergeSpans(block.spans).map(span => ({ text: span.text, flags: flagsKey(span) })) });
    // Una cita vacía nueva no debe activar la recuperación de citas del formato
    // antiguo y absorber el párrafo normal que venga después.
    const legacyEmptyQuote = b.prefix === "quote" && spans.length === 0;
    return !legacyEmptyQuote && decoded.length === 1 && signature(decoded[0]) === signature(expected) ? candidate : encodeFormatted(expected);
  });
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  return lines.join("\n");
}
