// Selección y lectura de fuentes para Crear y Gimnasio Mental.
// En Android el picker muestra también Google Drive como proveedor,
// así que los documentos del Drive entran por acá (exportados a PDF/texto).

import { Platform } from "react-native";

export const MAX_DECK_FILES = 6;
export const MAX_DECK_FILE_BYTES = 10 * 1024 * 1024;

export function base64FromArrayBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function estimateTextBytes(text) {
  const value = String(text || "");
  if (typeof TextEncoder === "function") {
    return new TextEncoder().encode(value).length;
  }
  return value.length;
}

export function formatFileSize(bytes) {
  const size = Math.max(0, Number(bytes) || 0);
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  const mb = size / (1024 * 1024);
  return `${mb.toFixed(1).replace(".", ",")} MB`;
}

async function readUri(uri, { asBase64 }) {
  if (Platform.OS === "web") {
    const res = await fetch(uri);
    if (asBase64) return base64FromArrayBuffer(await res.arrayBuffer());
    return res.text();
  }
  // Nativo: API legacy de expo-file-system (estable para leer strings).
  const FileSystem = await import("expo-file-system/legacy");
  return FileSystem.readAsStringAsync(uri, {
    encoding: asBase64 ? FileSystem.EncodingType.Base64 : FileSystem.EncodingType.UTF8,
  });
}

const GYM_FILE_TYPES = [
  "application/pdf",
  "text/plain",
  "text/markdown",
  "image/*",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
];

const MIME_BY_EXTENSION = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

function fileMimeType(asset, name) {
  if (asset.mimeType && asset.mimeType !== "application/octet-stream") return asset.mimeType;
  const extension = name.split(".").pop()?.toLowerCase();
  return MIME_BY_EXTENSION[extension] || "application/octet-stream";
}

export async function pickDeckFiles({
  maxCount = MAX_DECK_FILES,
  maxBytes = MAX_DECK_FILE_BYTES,
} = {}) {
  const cap = Math.max(0, Number(maxCount) || 0);
  if (cap === 0) {
    throw new Error(`Cada mazo admite hasta ${MAX_DECK_FILES} archivos.`);
  }
  const DocumentPicker = await import("expo-document-picker");
  const result = await DocumentPicker.getDocumentAsync({
    type: GYM_FILE_TYPES,
    copyToCacheDirectory: true,
    multiple: cap > 1,
  });
  if (result.canceled || !result.assets?.length) return [];

  const files = [];
  for (const asset of result.assets.slice(0, cap)) {
    const name = asset.name || "documento";
    const mimeType = fileMimeType(asset, name);
    const isText = mimeType.startsWith("text/") || /\.(txt|md)$/i.test(name);
    if (isText) {
      const text = await readUri(asset.uri, { asBase64: false });
      if (!text.trim()) continue;
      const sizeBytes = estimateTextBytes(text);
      if (sizeBytes > maxBytes) {
        throw new Error(`"${name}" supera el límite de ~10 MB por archivo.`);
      }
      files.push({ kind: "text", name, mimeType, sizeBytes, text, base64: null });
      continue;
    }
    const base64 = await readUri(asset.uri, { asBase64: true });
    const sizeBytes = Math.round((base64.length * 3) / 4);
    if (sizeBytes > maxBytes) {
      throw new Error(`"${name}" supera el límite de ~10 MB por archivo.`);
    }
    files.push({ kind: "file", name, mimeType, sizeBytes, text: null, base64 });
  }
  return files;
}

export async function pickGymFiles() {
  const DocumentPicker = await import("expo-document-picker");
  const result = await DocumentPicker.getDocumentAsync({
    type: GYM_FILE_TYPES,
    copyToCacheDirectory: true,
    multiple: true,
  });
  if (result.canceled || !result.assets?.length) return [];

  const files = [];
  for (const asset of result.assets.slice(0, 6)) {
    const name = asset.name || "documento";
    const mimeType = fileMimeType(asset, name);
    const isText = mimeType.startsWith("text/") || /\.(txt|md)$/i.test(name);
    if (isText) {
      const text = await readUri(asset.uri, { asBase64: false });
      if (text.trim()) files.push({ kind: "text", name, mimeType, text });
      continue;
    }
    const base64 = await readUri(asset.uri, { asBase64: true });
    if (base64.length > 24_000_000) {
      throw new Error(`"${name}" es demasiado grande (máximo aproximado: 18 MB).`);
    }
    files.push({ kind: "file", name, mimeType, base64 });
  }
  return files;
}

// Abre el picker y devuelve:
//   { kind: 'text', name, text }  para TXT/MD
//   { kind: 'pdf',  name, base64 } para PDF
//   null si el usuario canceló.
export async function pickStudyFile() {
  const DocumentPicker = await import("expo-document-picker");
  const result = await DocumentPicker.getDocumentAsync({
    type: ["application/pdf", "text/plain", "text/markdown"],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets || result.assets.length === 0) return null;

  const asset = result.assets[0];
  const name = asset.name || "documento";
  const isPdf =
    (asset.mimeType && asset.mimeType.includes("pdf")) || /\.pdf$/i.test(name);

  if (isPdf) {
    const base64 = await readUri(asset.uri, { asBase64: true });
    // Tope preventivo para no mandar documentos enormes desde el teléfono.
    if (base64.length > 24_000_000) {
      throw new Error("El PDF es demasiado grande (máximo ~18MB). Divídilo o exportá menos páginas.");
    }
    return { kind: "pdf", name, base64 };
  }

  const text = await readUri(asset.uri, { asBase64: false });
  if (!text.trim()) throw new Error("El archivo está vacío.");
  return { kind: "text", name, text };
}
