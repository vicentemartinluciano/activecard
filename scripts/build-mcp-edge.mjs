import { build } from "esbuild";
import { Buffer } from "node:buffer";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outFile = resolve(root, "supabase/functions/activecard-mcp/bundle.js");

await mkdir(dirname(outFile), { recursive: true });

const activeCardEdgeStubsPlugin = {
  name: "activecard-mcp-edge-stubs",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^react-native$/ }, () => ({
      path: "react-native",
      namespace: "ac-edge-rn-stub",
    }));
    pluginBuild.onLoad({ filter: /.*/, namespace: "ac-edge-rn-stub" }, () => ({
      contents: `export const Platform = { OS: "web", select: (map) => map?.default ?? map?.web };\n`,
      loader: "js",
    }));

    pluginBuild.onResolve({ filter: /^expo-crypto$/ }, () => ({
      path: "expo-crypto",
      namespace: "ac-edge-crypto-stub",
    }));
    pluginBuild.onLoad({ filter: /.*/, namespace: "ac-edge-crypto-stub" }, () => ({
      contents: `const textEncoder = new TextEncoder();
export const CryptoDigestAlgorithm = { SHA256: "SHA-256" };
export async function digestStringAsync(alg, text) {
  const algo = String(alg || "SHA-256").toUpperCase() === "SHA256" ? "SHA-256" : String(alg || "SHA-256");
  const digest = await globalThis.crypto.subtle.digest(algo, textEncoder.encode(String(text)));
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}
export function randomUUID() {
  return globalThis.crypto.randomUUID();
}
`,
      loader: "js",
    }));

    pluginBuild.onResolve({ filter: /^\.\/syncSession$/ }, () => ({
      path: "syncSession",
      namespace: "ac-edge-sync-session-stub",
    }));
    pluginBuild.onLoad({ filter: /.*/, namespace: "ac-edge-sync-session-stub" }, () => ({
      contents: `export const readRefreshToken = async () => null;
export const readRememberSession = async () => false;
export async function saveRefreshToken() {}
`,
      loader: "js",
    }));
  },
};

const result = await build({
  entryPoints: [resolve(root, "mcp/src/edgeEntry.ts")],
  outfile: outFile,
  bundle: true,
  platform: "neutral",
  mainFields: ["module", "main"],
  format: "esm",
  target: "es2022",
  plugins: [activeCardEdgeStubsPlugin],
  logLevel: "info",
});

if (result.errors.length) {
  throw new Error("Falló la compilación del bundle Edge MCP.");
}

const code = await readFile(outFile, "utf8");
if (/\bfrom\s+["']node:|\bimport\s*\(\s*["']node:|\brequire\(\s*["']node:/.test(code)) {
  throw new Error("El bundle Edge MCP no debe importar módulos node:* nativos.");
}

const fileStat = await stat(outFile);
const kb = Math.round(Buffer.byteLength(code, "utf8") / 1024);
console.log(`supabase/functions/activecard-mcp/bundle.js generado (${kb} KB, ${fileStat.size} bytes)`);
