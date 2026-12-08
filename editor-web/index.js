// Entry del bundle que corre DENTRO del WebView (nativo). esbuild lo compila
// a un IIFE que se embebe en assets/editor/editorHtml.js (generado y
// commiteado → viaja por OTA, funciona sin conexión).
//
// Contrato con React Native (NotionField.js):
//   RN → web:  window.__editor.setContent(html) / setPlaceholder(t) / setMinHeight(px)
//   web → RN:  postMessage {type:"ready"} | {type:"change", html} | {type:"height", height}

import { Editor } from "@tiptap/core";
import { attachEditorBlockControls } from "../src/lib/editorBlockSelection";
import { attachEditorToolbar } from "../src/lib/editorToolbar";
import { sanitizeLinkUrl } from "../src/lib/richLink";
import { TOGGLE_ICON } from "../src/lib/tiptapToggle";

import { EDITOR_BODY_CSS, EDITOR_CSS } from "../src/lib/editorCss";
import {
  activeStates,
  applyColor,
  applyFormat,
  buildExtensions,
  BUBBLE_BUTTONS,
  CALLOUT_BTN_SVG,
  CODE_BLOCK_BTN_SVG,
  COLOR_BUTTON,
  colorButtonHtml,
  COLOR_KEYS,
  currentImageWidth,
  EDITOR_TEXT_COLORS,
  focusEditorBottom,
  FORMAT_BUTTON,
  formatButtonHtml,
  FORMAT_OPTIONS,
  handleImagePaste,
  IMAGE_BTN_SVG,
  IMAGE_SIZES,
  insertCallout,
  insertCodeBlock,
  insertImageFile,
  insertMathFormula,
  isImageSelected,
  LINK_BTN_SVG,
  MATH_BTN_SVG,
  openLinkEditor,
  PLUS_SVG,
  runBubbleAction,
  setImageWidth,
  mountTableToolbar, insertTable, TABLE_BTN_SVG,
  STRUCTURE_BUTTONS, canStructureAction, setCopiedFormat, subscribeCopiedFormat,
} from "../src/lib/editorSetup";

const post = (msg) => window.ReactNativeWebView?.postMessage(JSON.stringify(msg));
document.documentElement.classList.add("nf-native-document");

// --- estilos ---------------------------------------------------------------
const style = document.createElement("style");
style.textContent = EDITOR_BODY_CSS + EDITOR_CSS;
document.head.appendChild(style);

// --- DOM -------------------------------------------------------------------
if (window.__nfPage) {
  document.documentElement.style.background = "transparent";
  document.body.style.background = "transparent";
}
const host = document.createElement("div");
host.className = `nf-root${window.__nfDefaultAlign === "center" ? " nf-align-center" : ""}${window.__nfPage ? " nf-page" : ""}`;
document.body.appendChild(host);

// Botón + input para insertar imágenes desde el archivo (compresión por canvas
// adentro de la propia página del WebView, sin librería nativa).
const imgInput = document.createElement("input");
imgInput.type = "file";
imgInput.accept = "image/*";
imgInput.style.display = "none";
document.body.appendChild(imgInput);
imgInput.addEventListener("change", () => {
  const file = imgInput.files && imgInput.files[0];
  if (file) insertImageFile(editor, file);
  imgInput.value = "";
});

const imgBtn = document.createElement("button");
imgBtn.className = "nf-btn";
imgBtn.type = "button";
imgBtn.title = "Insertar imagen";
imgBtn.setAttribute("aria-label", "Insertar imagen");
imgBtn.innerHTML = IMAGE_BTN_SVG + "<span>Imagen</span>";
imgBtn.addEventListener("pointerdown", (event) => event.preventDefault());
imgBtn.addEventListener("click", () => { host.classList.add("nf-picking"); imgInput.click(); });
const finishPicker = () => { host.classList.remove("nf-picking", "nf-inserting"); editor.commands.focus(); };
imgInput.addEventListener("cancel", finishPicker);
imgInput.addEventListener("change", finishPicker);


const bubble = document.createElement("div");
bubble.className = "nf-bubble";
bubble.hidden = true;
host.appendChild(bubble);

const row = document.createElement("div");
row.className = "nf-row";
bubble.appendChild(row);

const swatches = document.createElement("div");
swatches.className = "nf-row nf-swatches";
bubble.appendChild(swatches);

const formats = document.createElement("div");
formats.className = "nf-row nf-formats";
bubble.appendChild(formats);

const buttons = {};
for (const def of [FORMAT_BUTTON, ...BUBBLE_BUTTONS, COLOR_BUTTON]) {
  if (def.key === "color") {
    const sep = document.createElement("div");
    sep.className = "nf-sep";
    row.appendChild(sep);
  }
  const btn = document.createElement("button");
  btn.className = "nf-btn";
  btn.type = "button";
  btn.title = def.label;
  btn.setAttribute("aria-label", def.label);
  btn.innerHTML = def.html;
  // pointerdown + preventDefault: si no, el botón le roba el foco al editor
  // y se pierde la selección justo antes de aplicar la marca.
  btn.addEventListener("pointerdown", (e) => e.preventDefault());
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (def.key === "color") {
      swatches.classList.toggle("open");
      formats.classList.remove("open");
      host.classList.remove("nf-inserting");
      host.dispatchEvent(new Event("nf:position-toolbar"));
    } else if (def.key === "format") {
      formats.classList.toggle("open");
      swatches.classList.remove("open");
      host.classList.remove("nf-inserting");
      host.dispatchEvent(new Event("nf:position-toolbar"));
    } else {
      runBubbleAction(editor, def.key);
      swatches.classList.remove("open");
      formats.classList.remove("open");
      host.classList.remove("nf-inserting");
    }
  });
  row.appendChild(btn);
  buttons[def.key] = btn;
}

const structureSep = document.createElement("div");
structureSep.className = "nf-sep";
row.appendChild(structureSep);
const structureButtons = {};
for (const action of STRUCTURE_BUTTONS) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "nf-btn";
  button.title = action.label;
  button.setAttribute("aria-label", action.label);
  button.innerHTML = action.html;
  if (action.key === "copyFormat") button.setAttribute("aria-pressed", "false");
  if (["outdent", "indent"].includes(action.key)) button.hidden = true;
  button.addEventListener("pointerdown", (event) => event.preventDefault());
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    runBubbleAction(editor, action.key);
    swatches.classList.remove("open");
    formats.classList.remove("open");
    host.classList.remove("nf-inserting");
  });
  row.appendChild(button);
  structureButtons[action.key] = button;
}

const insertMenu = document.createElement("div");
insertMenu.className = "nf-insert-menu";
insertMenu.setAttribute("aria-label", "Insertar contenido");
bubble.appendChild(insertMenu);
insertMenu.appendChild(imgBtn);
const insertBtn = document.createElement("button");
insertBtn.type = "button";
insertBtn.className = "nf-btn";
insertBtn.title = "Insertar";
insertBtn.innerHTML = PLUS_SVG;
insertBtn.setAttribute("aria-label", "Insertar");
insertBtn.addEventListener("pointerdown", (event) => event.preventDefault());
insertBtn.addEventListener("click", () => {
  host.classList.toggle("nf-inserting");
  swatches.classList.remove("open"); formats.classList.remove("open");
  host.dispatchEvent(new Event("nf:position-toolbar"));
});
row.appendChild(insertBtn);
const tableBtn = document.createElement("button");
tableBtn.type = "button"; tableBtn.className = "nf-btn";
tableBtn.setAttribute("aria-label", "Insertar tabla");
tableBtn.innerHTML = TABLE_BTN_SVG + "<span>Tabla</span>";
tableBtn.addEventListener("pointerdown", (event) => event.preventDefault());
tableBtn.addEventListener("click", () => { insertTable(editor); host.classList.remove("nf-inserting"); });
insertMenu.appendChild(tableBtn);
const toggleBtn = document.createElement("button");
toggleBtn.type = "button"; toggleBtn.className = "nf-btn";
toggleBtn.setAttribute("aria-label", "Insertar desplegable");
toggleBtn.innerHTML = TOGGLE_ICON + "<span>Desplegable</span>";
toggleBtn.addEventListener("pointerdown", (event) => event.preventDefault());
toggleBtn.addEventListener("click", () => { editor.chain().focus().insertToggle().run(); host.classList.remove("nf-inserting"); });
insertMenu.appendChild(toggleBtn);
const linkMenuBtn = document.createElement("button");
linkMenuBtn.type = "button"; linkMenuBtn.className = "nf-btn";
linkMenuBtn.setAttribute("aria-label", "Insertar enlace");
linkMenuBtn.innerHTML = LINK_BTN_SVG + "<span>Enlace</span>";
linkMenuBtn.addEventListener("pointerdown", (event) => event.preventDefault());
linkMenuBtn.addEventListener("click", () => { host.classList.remove("nf-inserting"); openLinkEditor(editor, { defaultMode: "bookmark" }); });
insertMenu.appendChild(linkMenuBtn);
const mathMenuBtn = document.createElement("button");
mathMenuBtn.type = "button"; mathMenuBtn.className = "nf-btn";
mathMenuBtn.setAttribute("aria-label", "Insertar fórmula");
mathMenuBtn.innerHTML = MATH_BTN_SVG + "<span>Fórmula</span>";
mathMenuBtn.addEventListener("pointerdown", (event) => event.preventDefault());
mathMenuBtn.addEventListener("click", () => { host.classList.remove("nf-inserting"); insertMathFormula(editor); });
insertMenu.appendChild(mathMenuBtn);
const codeMenuBtn = document.createElement("button");
codeMenuBtn.type = "button"; codeMenuBtn.className = "nf-btn";
codeMenuBtn.setAttribute("aria-label", "Insertar bloque de código");
codeMenuBtn.innerHTML = CODE_BLOCK_BTN_SVG + "<span>Código</span>";
codeMenuBtn.addEventListener("pointerdown", (event) => event.preventDefault());
codeMenuBtn.addEventListener("click", () => { host.classList.remove("nf-inserting"); insertCodeBlock(editor); });
insertMenu.appendChild(codeMenuBtn);
const calloutMenuBtn = document.createElement("button");
calloutMenuBtn.type = "button"; calloutMenuBtn.className = "nf-btn";
calloutMenuBtn.setAttribute("aria-label", "Insertar destacado");
calloutMenuBtn.innerHTML = CALLOUT_BTN_SVG + "<span>Destacado</span>";
calloutMenuBtn.addEventListener("pointerdown", (event) => event.preventDefault());
calloutMenuBtn.addEventListener("click", () => { host.classList.remove("nf-inserting"); insertCallout(editor); });
insertMenu.appendChild(calloutMenuBtn);

const formatEls = {};
for (const def of FORMAT_OPTIONS) {
  const btn = document.createElement("button");
  btn.className = `nf-btn nf-format-btn${def.key === "toggle" ? " nf-toggle-option" : ""}`;
  btn.type = "button";
  btn.title = def.label;
  btn.setAttribute("aria-label", def.label);
  btn.textContent = def.html;
  btn.addEventListener("pointerdown", (e) => e.preventDefault());
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    applyFormat(editor, def.key);
    formats.classList.remove("open");
  });
  formats.appendChild(btn);
  formatEls[def.key] = btn;
}

const swatchEls = {};
for (const key of COLOR_KEYS) {
  const sw = document.createElement("button");
  sw.className = "nf-swatch";
  sw.type = "button";
  sw.title = key;
  sw.setAttribute("aria-label", key);
  sw.style.background = EDITOR_TEXT_COLORS[key];
  sw.addEventListener("pointerdown", (e) => e.preventDefault());
  sw.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    applyColor(editor, key, activeStates(editor).colorKey);
  });
  swatches.appendChild(sw);
  swatchEls[key] = sw;
}

// Fila de tamaños de imagen (visible solo con una imagen seleccionada).
const imgRow = document.createElement("div");
imgRow.className = "nf-row nf-imgrow";
bubble.appendChild(imgRow);
const sizeBtns = {};
for (const size of IMAGE_SIZES) {
  const b = document.createElement("button");
  b.className = "nf-btn";
  b.type = "button";
  b.title = size.label;
  b.setAttribute("aria-label", size.label);
  b.textContent = size.html;
  b.addEventListener("pointerdown", (e) => e.preventDefault());
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    setImageWidth(editor, size.pct);
  });
  imgRow.appendChild(b);
  sizeBtns[size.pct] = b;
}

// --- editor ----------------------------------------------------------------
let lastHtml = "";

const editor = new Editor({
  element: host,
  extensions: buildExtensions({ placeholder: "", defaultAlign: window.__nfDefaultAlign || "left" }),
  content: "",
  autofocus: false,
  onUpdate: ({ editor: ed }) => {
    lastHtml = ed.getHTML();
    post({ type: "change", html: lastHtml });
  },
  onFocus: () => requestAnimationFrame(reportHeight),
  onTransaction: () => {
    const imgSel = isImageSelected(editor);
    bubble.classList.toggle("img-mode", imgSel);
    if (imgSel) {
      const w = currentImageWidth(editor);
      for (const size of IMAGE_SIZES) {
        sizeBtns[size.pct].classList.toggle("is-active", size.pct === w);
      }
      return;
    }
    const state = activeStates(editor);
    for (const action of STRUCTURE_BUTTONS) {
      structureButtons[action.key].disabled = !canStructureAction(editor, action.key);
      structureButtons[action.key].hidden = ["outdent", "indent"].includes(action.key) && !state.inList && !state.toggleActive;
    }
    structureButtons.copyFormat.classList.toggle("is-active", !!state.hasCopiedFormat);
    structureButtons.copyFormat.setAttribute("aria-pressed", String(!!state.hasCopiedFormat));
    for (const def of BUBBLE_BUTTONS) {
      buttons[def.key].classList.toggle("is-active", !!state[def.key]);
    }
    buttons.color.classList.toggle("is-active", !!state.colorKey);
    const colorTag = state.colorKey || "";
    if (buttons.color.dataset.color !== colorTag) {
      buttons.color.innerHTML = colorButtonHtml(state.colorKey);
      buttons.color.dataset.color = colorTag;
    }
    buttons.format.classList.toggle("is-active", state.formatKey !== "paragraph" || state.toggleActive);
    const fmtTag = `${state.formatKey || "paragraph"}:${!!state.toggleActive}`;
    if (buttons.format.dataset.fmt !== fmtTag) {
      buttons.format.innerHTML = formatButtonHtml(state);
      buttons.format.dataset.fmt = fmtTag;
    }
    for (const def of FORMAT_OPTIONS) {
      const active = def.key === "toggle" ? state.toggleActive : state.formatKey === def.key;
      formatEls[def.key].classList.toggle("is-active", active);
      formatEls[def.key].setAttribute("aria-pressed", String(active));
    }
    for (const key of COLOR_KEYS) {
      swatchEls[key].classList.toggle("is-active", state.colorKey === key);
    }
  },
});

mountTableToolbar(editor, host);

attachEditorToolbar(editor, host, bubble);
attachEditorBlockControls(editor, host);

subscribeCopiedFormat((format) => {
  post({ type: "copyFormat", format });
});

// Pegar imágenes desde el portapapeles (además del botón de archivo).
editor.view.dom.addEventListener("paste", (e) => handleImagePaste(editor, e));
host.addEventListener("nf:open-url", (event) => {
  const safeUrl = sanitizeLinkUrl(event.detail?.url);
  if (safeUrl) post({ type: "openUrl", url: safeUrl });
});

// --- alto dinámico ---------------------------------------------------------
let lastHeight = 0;
const reportHeight = () => {
  // Los popovers son absolutos: el tamaño del documento no los incluye.
  // El WebView crece mientras están abiertos y vuelve al contenido al cerrar,
  // de modo que el menú completo sea tocable incluso en un campo de una línea.
  let bottom = host.getBoundingClientRect().height;
  for (const panel of host.querySelectorAll(".nf-bubble,.nf-table-panel,.nf-math-popover,.nf-link-popover,.nf-link-hover,.nf-multi-bar")) {
    if (!panel.hidden && getComputedStyle(panel).display !== "none") {
      bottom = Math.max(bottom, panel.offsetTop + panel.scrollHeight + 8);
    }
  }
  const height = Math.ceil(bottom);
  if (height && height !== lastHeight) {
    lastHeight = height;
    post({ type: "height", height });
  }
};
new ResizeObserver(() => requestAnimationFrame(reportHeight)).observe(host);
host.addEventListener("nf:layout", reportHeight);

// --- API para React Native -------------------------------------------------
window.__editor = {
  setContent(html) {
    lastHtml = html;
    editor.commands.setContent(html, { emitUpdate: false });
    requestAnimationFrame(reportHeight);
  },
  setPlaceholder(text) {
    const ext = editor.extensionManager.extensions.find((e) => e.name === "placeholder");
    if (ext) {
      ext.options.placeholder = text;
      // Transacción vacía: fuerza recalcular las decoraciones del placeholder.
      editor.view.dispatch(editor.state.tr);
    }
  },
  setMinHeight(px) {
    host.style.minHeight = `${px}px`;
    requestAnimationFrame(reportHeight);
  },
  focus() {
    editor.commands.focus("end");
  },
  focusBottom() {
    focusEditorBottom(editor);
    requestAnimationFrame(reportHeight);
  },
  dismissControls() {
    host.dispatchEvent(new Event("nf:dismiss-controls"));
    editor.commands.blur();
  },
  setCopiedFormat(format) {
    setCopiedFormat(format, { notify: false });
    editor.view.dispatch(editor.state.tr.setMeta("nfFormatPainter", true).setMeta("addToHistory", false));
  },
};

post({ type: "ready" });
