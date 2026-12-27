import { validColumnWidths } from "./richTable";
import {
  CALLOUT_SENTINEL,
  CODE_BLOCK_SENTINEL,
  decodeCallout,
  decodeCodeBlock,
  decodeFormatted,
  decodeList,
  LIST_SENTINEL,
  FORMATTED_SENTINEL,
} from "./richContent";
import { decodeLinkBlock, LINK_BLOCK_SENTINEL, matchMarkdownLinkAt } from "./richLink";
import { matchMathAt } from "./mathLatex";

// Formato liviano tipo Notion, guardado como marcas dentro del mismo TEXT
// de front/back — sin migración de esquema, 100% compatible con tarjetas
// viejas (que simplemente no tienen marcas).
//
// Gramática (una línea = un bloque; "- " al inicio = ítem de lista):
//   **negrita**   *cursiva*   __subrayado__   ==resaltado==
//   [[color:texto]]   (color: clave de theme.textColors, ej. [[rojo:urgente]])
//
// parseRich(text) -> [{ type: 'p'|'li', spans: [{text, bold, italic,
//   underline, highlight, color}] }]

const MARKERS = [
  { open: "**", close: "**", prop: "bold" },
  { open: "__", close: "__", prop: "underline" },
  { open: "==", close: "==", prop: "highlight" },
  { open: "~~", close: "~~", prop: "strike" },
  { open: "*", close: "*", prop: "italic" },
];

// Alineación por bloque: un sentinel invisible (Unicode de uso privado, que el
// usuario no puede tipear) al inicio de la línea marca la alineación EXPLÍCITA
// (izquierda/centro/derecha). SIN sentinel = "sin tocar" → default por cara. parseRich lo ve como texto plano; lo
// quitan describeBlock (richhtml.js) al renderizar/convertir y toPlainText acá.
// Nunca se muestra crudo, así que no colisiona con contenido real.
export const ALIGN_SENTINELS = { left: "\uE002", center: "\uE000", right: "\uE001" };
export const ALIGN_BY_CHAR = { "\uE002": "left", "\uE000": "center", "\uE001": "right" };
const ALIGN_STRIP_RE = /^[\uE000\uE001\uE002]/;

// Bloque imagen: una l\u00EDnea entera que empieza con este sentinel invisible, con
// el data URI (base64 comprimido) a continuaci\u00F3n. Va inline en el TEXT de la
// tarjeta (entra al respaldo). parseRich lo ve como texto plano; describeBlock
// (richhtml.js) lo interpreta y RichText lo renderiza como <Image>. toPlainText
// lo omite (as\u00ED no ensucia previews / b\u00FAsqueda / contexto de IA).
export const IMG_SENTINEL = "\uE010";
export const TABLE_SENTINEL = "\uE030";
export const TOGGLE_SENTINEL = "\uE031";

// El estado abierto/cerrado es de presentación; solo persistimos el contenido.
export function encodeToggle(summary, content) {
  return TOGGLE_SENTINEL + encodeURIComponent(JSON.stringify({ summary, content }));
}

export function decodeToggle(line) {
  if (!line.startsWith(TOGGLE_SENTINEL)) return null;
  try {
    const value = JSON.parse(decodeURIComponent(line.slice(1)));
    return typeof value?.summary === "string" && typeof value?.content === "string" ? value : null;
  } catch { return null; }
}
// Inicio explícito de otra cita contigua; las líneas E023 siguen perteneciendo
// a la misma cita. Conserva la lectura de todas las tarjetas anteriores.
export const QUOTE_START_SENTINEL = "\uE024";

export function encodeTable(rows) {
  return TABLE_SENTINEL + encodeURIComponent(JSON.stringify(rows));
}

export function decodeTable(line) {
  if (!line.startsWith(TABLE_SENTINEL)) return null;
  try {
    const rows = JSON.parse(decodeURIComponent(line.slice(1)));
    if (!Array.isArray(rows) || !rows.length || rows.some((row) => !Array.isArray(row) || row.some((cell) => typeof cell?.text !== "string"))) return null;
    for (const row of rows) for (const cell of row) {
      for (const key of ["colspan", "rowspan"]) {
        if (cell[key] == null) cell[key] = 1;
        if (!Number.isSafeInteger(cell[key]) || cell[key] < 1 || cell[key] > 1000) return null;
      }
      if (cell.colwidth != null && !validColumnWidths(cell.colwidth, cell.colspan)) delete cell.colwidth;
    }
    return rows;
  } catch { return null; }
}

// Formato por bloque (títulos y cita). Al igual que la alineación, vive como
// un sentinel privado e invisible al inicio de la línea para conservar el
// WYSIWYG sin cambiar el esquema SQLite ni mostrar Markdown al usuario.
export const BLOCK_SENTINELS = {
  heading1: "\uE020",
  heading2: "\uE021",
  heading3: "\uE022",
  quote: "\uE023",
};
export const BLOCK_BY_CHAR = Object.fromEntries(
  Object.entries(BLOCK_SENTINELS).map(([key, value]) => [value, key])
);
const BLOCK_STRIP_RE = /^[\uE020-\uE024]/;
const LEGACY_EMPTY_QUOTE_RE = /^([\uE000\uE001\uE002]?)\uE023$/;

const COLOR_RE = /^\[\[([a-zA-Z]+):/;

// Parsea una línea a una lista de spans, aplicando los estilos heredados
// del contexto (para que las marcas puedan anidarse: **a ==b==**).
function parseLine(line, inherited) {
  const spans = [];
  let i = 0;

  const flushText = (text) => {
    if (text) spans.push({ text, ...inherited });
  };

  let buffer = "";
  while (i < line.length) {
    // Fórmulas LaTeX ($...$, $$...$$, \(...\), \[...\]): las marcas (*, _, ~~, ==)
    // adentro del modo matemático se conservan literales sin abrir estilos rich text.
    if (line[i] === "$" || (line[i] === "\\" && (line[i + 1] === "(" || line[i + 1] === "["))) {
      const mathMatch = matchMathAt(line, i);
      if (mathMatch) {
        buffer += mathMatch.raw;
        i = mathMatch.end;
        continue;
      }
    }

    // Código inline (`...`): protege guiones bajos, asteriscos y signos $ internos.
    if (line[i] === "`" && !inherited.code) {
      const closeIdx = line.indexOf("`", i + 1);
      if (closeIdx > i + 1) {
        flushText(buffer);
        buffer = "";
        spans.push({ text: line.slice(i + 1, closeIdx), ...inherited, code: true });
        i = closeIdx + 1;
        continue;
      }
    }

    // Color: [[clave:contenido]]
    if (line[i] === "[" && line[i + 1] === "[") {
      const m = COLOR_RE.exec(line.slice(i));
      if (m) {
        const closeIdx = line.indexOf("]]", i);
        if (closeIdx !== -1) {
          flushText(buffer);
          buffer = "";
          const inner = line.slice(i + m[0].length, closeIdx);
          spans.push(...parseLine(inner, { ...inherited, color: m[1] }));
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // Enlaces inline ([texto](https://...)) y menciones ([texto](https://... "mention")).
    if (line[i] === "[" && line[i + 1] !== "[" && !inherited.link) {
      const linkMatch = matchMarkdownLinkAt(line, i);
      if (linkMatch) {
        flushText(buffer);
        buffer = "";
        spans.push(
          ...parseLine(linkMatch.label, {
            ...inherited,
            link: { href: linkMatch.href, display: linkMatch.display },
          })
        );
        i = linkMatch.end;
        continue;
      }
    }

    // Marcas de estilo (probar las de 2 chars antes que las de 1, para que
    // ** no se interprete como dos *).
    let matched = false;
    for (const marker of MARKERS) {
      if (line.startsWith(marker.open, i) && !inherited[marker.prop]) {
        const closeIdx = line.indexOf(marker.close, i + marker.open.length);
        if (closeIdx !== -1) {
          flushText(buffer);
          buffer = "";
          const inner = line.slice(i + marker.open.length, closeIdx);
          spans.push(...parseLine(inner, { ...inherited, [marker.prop]: true }));
          i = closeIdx + marker.close.length;
        } else {
          // Sin cierre: los caracteres se toman como texto literal, de un
          // saque, para que un marcador más corto que comparte carácter
          // (el * suelto dentro de un ** sin cerrar) no lo reinterprete.
          buffer += marker.open;
          i += marker.open.length;
        }
        matched = true;
        break;
      }
    }
    if (matched) continue;

    buffer += line[i];
    i++;
  }
  flushText(buffer);
  return spans;
}

export function parseRich(text) {
  const raw = text == null ? "" : String(text);
  const lines = raw.split("\n");

  // Compatibilidad con citas guardadas por el conversor anterior. TipTap
  // entrega <blockquote><p>texto</p></blockquote> y antes se persistía como
  // una cita vacía seguida por un párrafo normal. Al leer ese patrón exacto,
  // reunimos la barra y el texto; la próxima edición ya lo guarda canónico.
  for (let i = 0; i < lines.length - 1; i++) {
    const legacy = LEGACY_EMPTY_QUOTE_RE.exec(lines[i]);
    if (!legacy || !lines[i + 1]) continue;

    const nextAlign = ALIGN_BY_CHAR[lines[i + 1][0]] ? lines[i + 1][0] : "";
    const nextContent = nextAlign ? lines[i + 1].slice(1) : lines[i + 1];
    if (BLOCK_BY_CHAR[nextContent[0]] || [QUOTE_START_SENTINEL, IMG_SENTINEL, TABLE_SENTINEL, TOGGLE_SENTINEL, LIST_SENTINEL, FORMATTED_SENTINEL, LINK_BLOCK_SENTINEL, CODE_BLOCK_SENTINEL, CALLOUT_SENTINEL].some(prefix => nextContent.startsWith(prefix))) continue;

    lines[i + 1] = `${nextAlign || legacy[1]}${BLOCK_SENTINELS.quote}${nextContent}`;
    lines.splice(i, 1);
    i--;
  }
  const isSentinelLine = (line) =>
    [QUOTE_START_SENTINEL, IMG_SENTINEL, TABLE_SENTINEL, TOGGLE_SENTINEL, LIST_SENTINEL, FORMATTED_SENTINEL, LINK_BLOCK_SENTINEL, CODE_BLOCK_SENTINEL, CALLOUT_SENTINEL].some(
      (prefix) => line.startsWith(prefix)
    );

  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const formatted = decodeFormatted(line);
    if (formatted) { out.push({ type: "formatted", ...formatted }); i += 1; continue; }
    const list = decodeList(line);
    if (list) { out.push({ type: "list", ...list, spans: [] }); i += 1; continue; }
    const codeBlock = decodeCodeBlock(line);
    if (codeBlock) { out.push({ type: "codeBlock", ...codeBlock, spans: [] }); i += 1; continue; }
    const callout = decodeCallout(line);
    if (callout) { out.push({ type: "callout", ...callout, spans: [] }); i += 1; continue; }
    const toggle = decodeToggle(line);
    if (toggle) { out.push({ type: "toggle", ...toggle, spans: [] }); i += 1; continue; }
    const rows = decodeTable(line);
    if (rows) { out.push({ type: "table", rows, spans: [] }); i += 1; continue; }
    const linkBlock = decodeLinkBlock(line);
    if (linkBlock) { out.push({ type: "linkBlock", link: linkBlock, spans: [] }); i += 1; continue; }

    // Bloques de código cercados en Markdown literal (```lang ... ```)
    const fenceOpen = /^```([a-zA-Z0-9_+#.-]{0,32})\s*$/.exec(line.trim());
    if (fenceOpen) {
      let fenceClose = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (/^```\s*$/.test(lines[j].trim())) {
          fenceClose = j;
          break;
        }
      }
      if (fenceClose !== -1) {
        out.push({
          type: "codeBlock",
          language: fenceOpen[1] ? fenceOpen[1].toLowerCase() : "",
          code: lines.slice(i + 1, fenceClose).join("\n"),
          spans: [],
        });
        i = fenceClose + 1;
        continue;
      }
    }

    const stripped = line.replace(ALIGN_STRIP_RE, "").trim();
    const opensMultilineDisplay =
      (stripped.startsWith("$$") && !matchMathAt(stripped, 0)) ||
      (stripped.startsWith("\\[") && !matchMathAt(stripped, 0));
    if (opensMultilineDisplay) {
      const closer = stripped.startsWith("$$") ? "$$" : "\\]";
      let closeIdx = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (isSentinelLine(lines[j])) break;
        const candidate = lines.slice(i, j + 1).join("\n").replace(ALIGN_STRIP_RE, "").trim();
        if (lines[j].trim().endsWith(closer) && matchMathAt(candidate, 0)) {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx !== -1) {
        for (let k = i; k <= closeIdx; k += 1) {
          out.push({ type: "p", spans: lines[k] ? [{ text: lines[k] }] : [] });
        }
        i = closeIdx + 1;
        continue;
      }
    }

    const isListItem = line.startsWith("- ");
    const content = isListItem ? line.slice(2) : line;
    out.push({
      type: isListItem ? "li" : "p",
      spans: parseLine(content, {}),
    });
    i += 1;
  }
  return out;
}

const PLAIN_TEXT_CACHE_MAX = 2000;
const PLAIN_TEXT_MAX_LEN = 32768;
const plainTextCache = new Map();

// Texto sin ninguna marca — para previews de una línea, para el contexto
// que se le manda a la IA, y para comparar contenido "de verdad".
export function toPlainText(text) {
  const raw = text == null ? "" : String(text);
  if (raw.length === 0) return "";
  const canCache = raw.length <= PLAIN_TEXT_MAX_LEN;
  if (canCache && plainTextCache.has(raw)) {
    const cached = plainTextCache.get(raw);
    plainTextCache.delete(raw);
    plainTextCache.set(raw, cached);
    return cached;
  }
  const result = parseRich(raw)
    .map((block) => {
      if (block.type === "list") return block.items.map(toPlainText).join("\n");
      if (block.type === "formatted") return block.spans.map(span => span.text).join("");
      if (block.type === "codeBlock") return block.code;
      if (block.type === "callout") return toPlainText(block.content);
      if (block.type === "toggle") return [toPlainText(block.summary), toPlainText(block.content)].filter(Boolean).join("\n");
      if (block.type === "table") return block.rows.map((row) => row.map((cell) => toPlainText(cell.text)).join(" | ")).join("\n");
      if (block.type === "linkBlock") return block.link.title ? `${block.link.title} (${block.link.url})` : block.link.url;
      const plain = block.spans.map((s) => s.text).join("")
        .replace(ALIGN_STRIP_RE, "")
        .replace(BLOCK_STRIP_RE, "");
      // Los bloques imagen no aportan texto (evita volcar el data URI base64 en
      // previews / búsqueda / contexto de IA).
      return plain.startsWith(IMG_SENTINEL) ? "" : plain;
    })
    .join("\n");
  if (canCache) {
    if (plainTextCache.size >= PLAIN_TEXT_CACHE_MAX) {
      plainTextCache.delete(plainTextCache.keys().next().value);
    }
    plainTextCache.set(raw, result);
  }
  return result;
}

// Una imagen dentro de un desplegable también completa una cara, aunque su
// título esté vacío. Un contenedor vacío sigue siendo un borrador incompleto.
export function hasRichContent(text) {
  return Boolean(toPlainText(text).trim()) || parseRich(text).some((block) =>
    (block.type === "list" && block.items.some(hasRichContent)) ||
    block.type === "table" ||
    block.type === "linkBlock" ||
    (block.type === "codeBlock" && Boolean(block.code.trim())) ||
    (block.type === "callout" && hasRichContent(block.content)) ||
    (block.type === "toggle" && hasRichContent(block.content)) ||
    block.spans.some((span) => span.text.includes(IMG_SENTINEL)));
}

// Envuelve (o desenvuelve, si ya está envuelto exacto) el rango [start, end)
// de `text` con el marcador dado ("**", "*", "__", "=="). Devuelve
// { text, start, end } con la selección reubicada sobre el resultado.
export function wrapSelection(text, start, end, marker) {
  if (start === end) return { text, start, end };
  const before = text.slice(0, start);
  const selected = text.slice(start, end);
  const after = text.slice(end);

  const alreadyWrapped =
    selected.startsWith(marker) &&
    selected.endsWith(marker) &&
    selected.length >= marker.length * 2;

  if (alreadyWrapped) {
    const inner = selected.slice(marker.length, selected.length - marker.length);
    return {
      text: before + inner + after,
      start,
      end: start + inner.length,
    };
  }

  const wrapped = marker + selected + marker;
  return {
    text: before + wrapped + after,
    start,
    end: start + wrapped.length,
  };
}

// Envuelve el rango en un color: [[clave:...]]. Sin toggle (los colores no
// se anidan entre sí en la UI — elegir otro color reemplaza, no se pide acá).
export function wrapColor(text, start, end, colorKey) {
  if (start === end) return { text, start, end };
  const before = text.slice(0, start);
  const selected = text.slice(start, end);
  const after = text.slice(end);
  const wrapped = `[[${colorKey}:${selected}]]`;
  return { text: before + wrapped + after, start, end: start + wrapped.length };
}

// Agrega o quita "- " al inicio de cada línea tocada por [start, end).
export function toggleListLines(text, start, end) {
  const lines = text.split("\n");
  // Ubicar qué líneas caen dentro del rango de selección.
  let pos = 0;
  const touched = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const lineStart = pos;
    const lineEnd = pos + lines[idx].length;
    if (lineEnd >= start && lineStart <= end) touched.push(idx);
    pos = lineEnd + 1; // +1 por el \n
  }
  const allAreLists = touched.every((idx) => lines[idx].startsWith("- "));
  for (const idx of touched) {
    lines[idx] = allAreLists ? lines[idx].slice(2) : `- ${lines[idx]}`;
  }
  return lines.join("\n");
}
