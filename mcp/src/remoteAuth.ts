import {
  canonical,
  COLUMNS,
  emptyDocument,
  validateDocument,
} from "../../src/lib/syncDocument";
import { splitText, validateManifest } from "../../src/lib/syncRemote";
import type { ActiveCardRemoteLike } from "./store";
import type { SyncCheckpoint, SyncDocument } from "./types";

const BUCKET = "activecard-private";
const CHUNK = 256 * 1024;
const MAX_DOCUMENT = 256 * 1024 * 1024;
const MAX_CACHED_BLOBS = 1500;
const DEFAULT_READ_CONCURRENCY = 5;
const DEFAULT_RETRY_BASE_MS = 300;
const RETRYABLE_HTTP_STATUS = new Set([429, 500, 502, 503, 504]);
const LINK_TABLES = new Set(["deck_tags", "note_decks", "note_folders", "note_tags"]);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface RemoteSyncConfig {
  url: string;
  publicKey: string;
}

export interface VerifiedBearerUser {
  userId: string;
  email: string;
}

export interface RemoteUserCache {
  checkpoint: SyncCheckpoint | null;
  knownBlobs: Set<string>;
  cachedBlobs: Map<string, string>;
  inFlightRead: Promise<{ revision: number; document: SyncDocument }> | null;
}

export class RemoteAuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function decodeBase64UrlUtf8(encoded: string): string {
  const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(`${normalized}${padding}`);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return textDecoder.decode(bytes);
}

function isServiceRoleKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("sb_secret_")) return true;
  const parts = trimmed.split(".");
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(decodeBase64UrlUtf8(parts[1])) as { role?: unknown };
    return payload?.role === "service_role";
  } catch {
    return false;
  }
}

export function validateRemoteSyncConfig(raw: { url?: string; publicKey?: string }): RemoteSyncConfig {
  const url = String(raw.url || "").trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("ACTIVECARD_SUPABASE_URL no es una URL válida.");
  }
  const isLocalHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !isLocalHttp) {
    throw new Error("ACTIVECARD_SUPABASE_URL debe usar HTTPS.");
  }

  const publicKey = String(raw.publicKey || "").trim();
  if (!publicKey) {
    throw new Error("Falta la clave pública de Supabase para ActiveCard.");
  }
  if (isServiceRoleKey(publicKey)) {
    throw new Error("Por seguridad nunca se permite una clave service_role en activecard-mcp.");
  }

  return { url, publicKey };
}

export function parseAllowedUserIds(raw?: string): Set<string> {
  if (!raw || typeof raw !== "string") return new Set();
  return new Set(
    raw
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean)
  );
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", textEncoder.encode(text));
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function createRemoteUserCache(): RemoteUserCache {
  return {
    checkpoint: null,
    knownBlobs: new Set(),
    cachedBlobs: new Map(),
    inFlightRead: null,
  };
}

export async function verifyBearerUser(options: {
  token: string;
  config: RemoteSyncConfig;
  allowedUserIds?: Set<string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<VerifiedBearerUser> {
  const { token, config, allowedUserIds, timeoutMs = 10_000 } = options;
  const fetcher = options.fetchImpl || fetch;

  if (typeof token !== "string" || !token || token.length > 8192 || /\s/.test(token)) {
    throw new RemoteAuthError("Token de acceso inválido.", 401);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(`${config.url}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: config.publicKey,
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
      redirect: "error",
    });

    if (!response.ok) {
      throw new RemoteAuthError(
        response.status === 401 || response.status === 403
          ? "Token vencido o no autorizado. Volvé a conectar tu cuenta ActiveCard."
          : "No pude validar tu cuenta con Supabase Auth.",
        response.status === 401 || response.status === 403 ? 401 : 503
      );
    }

    const user = (await response.json()) as {
      id?: unknown;
      email?: unknown;
      role?: unknown;
      is_anonymous?: unknown;
      email_confirmed_at?: unknown;
    } | null;

    if (
      !user ||
      typeof user.id !== "string" ||
      !user.id.trim() ||
      user.role !== "authenticated" ||
      Boolean(user.is_anonymous) ||
      !user.email_confirmed_at
    ) {
      throw new RemoteAuthError("Esta cuenta no cumple los requisitos de acceso de ActiveCard.", 403);
    }

    if (allowedUserIds && allowedUserIds.size > 0 && !allowedUserIds.has(user.id)) {
      throw new RemoteAuthError("Esta cuenta no tiene permiso en esta instancia MCP.", 403);
    }

    const accessRes = await fetcher(`${config.url}/rest/v1/rpc/activecard_access`, {
      method: "POST",
      headers: {
        apikey: config.publicKey,
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: "{}",
      signal: controller.signal,
      redirect: "error",
    });

    if (!accessRes.ok) {
      throw new RemoteAuthError(
        accessRes.status === 401
          ? "Token vencido o no autorizado. Volvé a conectar tu cuenta ActiveCard."
          : accessRes.status === 403
            ? "Esta cuenta no tiene habilitado el acceso privado a ActiveCard."
            : "No pude verificar el acceso privado de ActiveCard en Supabase.",
        accessRes.status === 401 ? 401 : accessRes.status === 403 ? 403 : 503
      );
    }

    const allowed = await accessRes.json().catch(() => null);
    if (allowed !== true) {
      throw new RemoteAuthError("Esta cuenta no tiene habilitado el acceso privado a ActiveCard.", 403);
    }

    return {
      userId: user.id,
      email: typeof user.email === "string" ? user.email : "",
    };
  } catch (error) {
    if (error instanceof RemoteAuthError) throw error;
    throw new RemoteAuthError("Error temporal validando autenticación en Supabase.", 503);
  } finally {
    clearTimeout(timer);
  }
}

async function runPool<T>(items: T[], concurrency: number, task: (item: T, index: number) => Promise<void>) {
  if (!items.length) return;
  let next = 0;
  let failure: unknown = null;
  const workers = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (!failure && next < items.length) {
        const index = next;
        next += 1;
        try {
          await task(items[index], index);
        } catch (error) {
          failure ||= error;
        }
      }
    })
  );
  if (failure) throw failure;
}

function parseRetryDelayMs(
  status: number,
  retryAfterHeader: string | null,
  attempt: number,
  baseMs: number
): number {
  const numeric = retryAfterHeader ? Number(retryAfterHeader.trim()) : NaN;
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.min(4000, Math.max(200, Math.round(numeric * 1000)));
  }
  const jitter = Math.floor(Math.random() * 150);
  if (status === 429) {
    return Math.min(4000, Math.max(900, baseMs * Math.pow(2, attempt + 1)) + jitter);
  }
  return Math.min(4000, baseMs * Math.pow(2, attempt) + jitter);
}

export function createBearerActiveCardRemote(options: {
  config: RemoteSyncConfig;
  accessToken?: string;
  getAccessToken?: (forceRefresh?: boolean) => Promise<string>;
  userId: string;
  email: string;
  fetchImpl?: typeof fetch;
  concurrency?: number;
  retryBaseDelayMs?: number;
  userCache?: RemoteUserCache;
}): ActiveCardRemoteLike {
  const { config, userId, email } = options;
  const staticAccessToken = options.accessToken;
  const getAccessToken = options.getAccessToken;
  if (!staticAccessToken && !getAccessToken) {
    throw new Error("createBearerActiveCardRemote requiere accessToken o getAccessToken.");
  }
  const resolveAccessToken = async (forceRefresh = false): Promise<string> => {
    if (getAccessToken) return await getAccessToken(forceRefresh);
    return staticAccessToken!;
  };
  const fetcher = options.fetchImpl || fetch;
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_READ_CONCURRENCY);
  const retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_MS);
  const cache = options.userCache || createRemoteUserCache();

  if (cache.checkpoint && cache.checkpoint.owner !== userId) {
    cache.checkpoint = null;
    cache.knownBlobs.clear();
    cache.cachedBlobs.clear();
  }

  let confirmedBase: { owner: string; revision: number; document: SyncDocument } | null =
    cache.checkpoint && cache.checkpoint.owner === userId
      ? { owner: userId, revision: cache.checkpoint.revision, document: cache.checkpoint.document }
      : null;

  const downloads = new Map<string, Promise<string>>();
  const uploads = new Map<string, Promise<void>>();
  let cooldownUntilMs = 0;

  const waitForCooldown = async () => {
    if (retryBaseDelayMs <= 0) return;
    const remaining = cooldownUntilMs - Date.now();
    if (remaining > 0) {
      await new Promise((resolve) => setTimeout(resolve, remaining));
    }
  };

  const bumpCooldown = (delayMs: number) => {
    if (delayMs <= 0 || retryBaseDelayMs <= 0) return;
    const target = Date.now() + delayMs;
    if (target > cooldownUntilMs) cooldownUntilMs = target;
  };

  function rememberBlob(id: string, text: string) {
    cache.knownBlobs.add(id);
    if (cache.cachedBlobs.has(id)) return;
    if (cache.cachedBlobs.size >= MAX_CACHED_BLOBS) {
      const oldest = cache.cachedBlobs.keys().next().value;
      if (oldest) cache.cachedBlobs.delete(oldest);
    }
    cache.cachedBlobs.set(id, text);
  }

  async function request(
    path: string,
    opts: { body?: unknown; method?: string; text?: boolean; existing?: boolean } = {}
  ) {
    const { body, method = "GET", text = false, existing = false } = opts;
    const isIdempotentStoragePost = method === "POST" && path.startsWith(`/storage/v1/object/${BUCKET}/`);
    const maxAttempts = method === "GET" ? 6 : isIdempotentStoragePost ? 4 : 1;
    let retriedAuth = false;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      await waitForCooldown();
      const token = await resolveAccessToken(false);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      try {
        const response = await fetcher(`${config.url}${path}`, {
          method,
          signal: controller.signal,
          redirect: "error",
          headers: {
            apikey: config.publicKey,
            Authorization: `Bearer ${token}`,
            ...(body !== undefined ? { "Content-Type": text ? "text/plain; charset=utf-8" : "application/json" } : {}),
          },
          ...(body !== undefined ? { body: text ? String(body) : JSON.stringify(body) } : {}),
        });

        let failure: { error?: unknown; code?: unknown; message?: unknown } | null = null;
        if (!response.ok) {
          failure = (await response.json().catch(() => null)) as {
            error?: unknown;
            code?: unknown;
            message?: unknown;
          } | null;
        }

        if (response.status === 401 && getAccessToken && !retriedAuth) {
          retriedAuth = true;
          await resolveAccessToken(true);
          attempt -= 1;
          continue;
        }

        if (existing && [400, 409].includes(response.status)) {
          if (
            response.status === 409 ||
            failure?.error === "Duplicate" ||
            ["ResourceAlreadyExists", "KeyAlreadyExists"].includes(String(failure?.code || "")) ||
            failure?.message === "Asset Already Exists"
          ) {
            return null;
          }
        }

        if (!response.ok) {
          if (RETRYABLE_HTTP_STATUS.has(response.status) && attempt + 1 < maxAttempts) {
            const delayMs =
              retryBaseDelayMs === 0
                ? 0
                : parseRetryDelayMs(
                    response.status,
                    response.headers?.get?.("Retry-After") ?? null,
                    attempt,
                    retryBaseDelayMs
                  );
            bumpCooldown(delayMs);
            await waitForCooldown();
            continue;
          }
          if (response.status === 429) {
            throw Object.assign(
              new Error("Supabase Storage limitó temporalmente las lecturas (HTTP 429). Reintentá en unos segundos."),
              { status: 429, retryable: true }
            );
          }
          if (response.status === 404) {
            throw Object.assign(new Error("Falta habilitar la sincronización de ActiveCard en Supabase."), {
              status: 404,
            });
          }
          if (response.status === 401 || response.status === 403) {
            throw Object.assign(new Error("La sesión no tiene acceso a la cuenta privada de ActiveCard."), {
              status: response.status,
            });
          }
          if (response.status === 413 || response.status === 507) {
            throw Object.assign(new Error("El almacenamiento está lleno o este contenido supera su límite."), {
              status: response.status,
            });
          }
          if (response.status === 400 && path.endsWith("/rpc/activecard_commit")) {
            const detail = String(failure?.message || "");
            if (detail === "Missing content") {
              throw new Error("Supabase no encontró un fragmento subido al confirmar la sincronización.");
            }
            if (/^[A-Za-z0-9 _.-]{3,60}$/.test(detail)) {
              throw new Error(`No pudimos completar la sincronización (${detail}).`);
            }
          }
          throw Object.assign(new Error("El servicio de sincronización no está disponible temporalmente."), {
            status: response.status,
          });
        }

        return text ? await response.text() : await response.json();
      } catch (error) {
        if (error instanceof TypeError && attempt + 1 < maxAttempts) {
          const delayMs = retryBaseDelayMs === 0 ? 0 : Math.min(2000, retryBaseDelayMs * (attempt + 1));
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          continue;
        }
        if (error instanceof TypeError || (error as Error)?.name === "AbortError") {
          throw Object.assign(new Error("Sin conexión con Supabase. Reintentá en unos segundos."), {
            retryable: true,
          });
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  async function getBlob(id: string): Promise<string> {
    const cached = cache.cachedBlobs.get(id);
    if (cached !== undefined) return cached;
    const inFlight = downloads.get(id);
    if (inFlight) return inFlight;

    const pending = (async () => {
      const text = (await request(
        `/storage/v1/object/authenticated/${BUCKET}/${encodeURIComponent(userId)}/${id}`,
        { text: true }
      )) as string;
      if (text.length > CHUNK || (await sha256Hex(text)) !== id) {
        throw new Error("Una parte del contenido está dañada. No se modificaron los datos en la nube.");
      }
      rememberBlob(id, text);
      return text;
    })();
    downloads.set(id, pending);
    try {
      return await pending;
    } finally {
      downloads.delete(id);
    }
  }

  async function putBlob(digest: string, part: string): Promise<void> {
    if (cache.knownBlobs.has(digest)) return;
    const inFlight = uploads.get(digest);
    if (inFlight) return inFlight;

    const pending = (async () => {
      const uploaded = await request(`/storage/v1/object/${BUCKET}/${encodeURIComponent(userId)}/${digest}`, {
        method: "POST",
        body: part,
        text: true,
        existing: true,
      });
      if (uploaded === null) {
        await getBlob(digest);
      }
      rememberBlob(digest, part);
    })();
    uploads.set(digest, pending);
    try {
      return await pending;
    } finally {
      uploads.delete(digest);
    }
  }

  async function readPersistentCache(): Promise<{ owner: string; revision: number; document: SyncDocument } | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const token = await resolveAccessToken(false);
      const response = await fetcher(
        `${config.url}/rest/v1/activecard_mcp_cache?owner_id=eq.${encodeURIComponent(userId)}&select=revision,document`,
        {
          method: "GET",
          signal: controller.signal,
          redirect: "error",
          headers: {
            apikey: config.publicKey,
            Authorization: `Bearer ${token}`,
          },
        }
      );
      if (!response.ok) return null;
      const rows = (await response.json().catch(() => null)) as
        | { revision?: unknown; document?: unknown }[]
        | null;
      if (!Array.isArray(rows) || rows.length !== 1) return null;
      const rev = rows[0].revision;
      if (!Number.isSafeInteger(rev) || (rev as number) < 0) return null;
      const document = validateDocument(rows[0].document);
      return { owner: userId, revision: rev as number, document };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function writePersistentCache(revision: number, document: SyncDocument): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const token = await resolveAccessToken(false);
      await fetcher(`${config.url}/rest/v1/activecard_mcp_cache?on_conflict=owner_id`, {
        method: "POST",
        signal: controller.signal,
        redirect: "error",
        headers: {
          apikey: config.publicKey,
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=minimal",
        },
        body: JSON.stringify({
          owner_id: userId,
          revision,
          document,
          updated_at: new Date().toISOString(),
        }),
      });
    } catch {
      // Best-effort: nunca romper lectura ni commit si la tabla de caché falla o no existe.
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    getSession: () => ({ userId, email }),

    async read(_progress = () => {}, explicitCheckpoint = null) {
      if (cache.inFlightRead && !explicitCheckpoint) {
        const res = await cache.inFlightRead;
        confirmedBase = { owner: userId, revision: res.revision, document: res.document };
        return res;
      }

      const performRead = async (): Promise<{ revision: number; document: SyncDocument }> => {
        let known: { owner: string; revision: number; document: SyncDocument } | null =
          cache.checkpoint?.owner === userId ? cache.checkpoint : null;

        if (explicitCheckpoint?.owner === userId) {
          if (!Number.isSafeInteger(explicitCheckpoint.revision) || explicitCheckpoint.revision < 0) {
            throw new Error("Revisión local inválida.");
          }
          const validated = validateDocument(explicitCheckpoint.document);
          if (!known || explicitCheckpoint.revision >= known.revision) {
            known = { owner: userId, revision: explicitCheckpoint.revision, document: validated };
          }
        }

        const validateRevision = (rows: unknown): number => {
          if (!Array.isArray(rows) || rows.length > 1) {
            throw new Error("Respuesta de sincronización inválida.");
          }
          const rev = rows.length ? (rows[0] as { revision?: unknown }).revision : 0;
          if (!Number.isSafeInteger(rev) || (rev as number) < 0) {
            throw new Error("Revisión inválida.");
          }
          if (known && (rev as number) < known.revision) {
            throw new Error("La nube perdió una versión confirmada.");
          }
          return rev as number;
        };

        if (known) {
          const metadata = await request("/rest/v1/activecard_sync?select=revision");
          const revision = validateRevision(metadata);
          if (revision === known.revision) {
            confirmedBase = { owner: userId, revision, document: known.document };
            cache.checkpoint = { owner: userId, revision, document: known.document };
            return { revision, document: known.document };
          }
        } else {
          const [metadata, persistentCache] = await Promise.all([
            request("/rest/v1/activecard_sync?select=revision"),
            readPersistentCache(),
          ]);
          const syncRevision = validateRevision(metadata);
          if (syncRevision === 0) {
            const empty = emptyDocument() as SyncDocument;
            cache.checkpoint = { owner: userId, revision: 0, document: empty };
            confirmedBase = { owner: userId, revision: 0, document: empty };
            return { revision: 0, document: empty };
          }
          if (persistentCache) {
            if (persistentCache.revision === syncRevision) {
              cache.checkpoint = {
                owner: userId,
                revision: syncRevision,
                document: persistentCache.document,
              };
              confirmedBase = {
                owner: userId,
                revision: syncRevision,
                document: persistentCache.document,
              };
              return { revision: syncRevision, document: persistentCache.document };
            }
            if (persistentCache.revision < syncRevision) {
              known = persistentCache;
            }
          }
        }

        const rows = (await request("/rest/v1/activecard_sync?select=revision,manifest")) as
          | { revision: number; manifest: unknown }[]
          | null;
        const revision = validateRevision(rows);
        if (!rows || !rows.length) {
          const empty = emptyDocument() as SyncDocument;
          cache.checkpoint = { owner: userId, revision: 0, document: empty };
          confirmedBase = { owner: userId, revision: 0, document: empty };
          return { revision: 0, document: empty };
        }

        const manifest = validateManifest(rows[0].manifest) as {
          schema: 1;
          entries: [string, string, string[]][];
        };
        const document = emptyDocument() as SyncDocument;
        let total = 0;

        const installRow = (table: string, id: string, row: unknown, length: number) => {
          total += length;
          if (total > MAX_DOCUMENT) {
            throw new Error("El contenido excede el límite de sincronización.");
          }
          if (LINK_TABLES.has(table)) {
            (document as unknown as Record<string, unknown>)[table] = row;
          } else {
            Object.defineProperty((document as unknown as Record<string, Record<string, unknown>>)[table], id, {
              value: row,
              enumerable: true,
              configurable: true,
              writable: true,
            });
          }
        };

        const missing = new Set<number>();
        await runPool(manifest.entries, concurrency, async ([table, id, hashes], index) => {
          const row = known
            ? LINK_TABLES.has(table)
              ? (known.document as unknown as Record<string, unknown>)[table]
              : (known.document as unknown as Record<string, Record<string, unknown>>)[table]?.[id]
            : undefined;
          if (row !== undefined) {
            const text = canonical(row);
            const parts = splitText(text);
            if (parts.length === hashes.length) {
              const digests = await Promise.all(parts.map(sha256Hex));
              if (digests.every((digest, partIdx) => digest === hashes[partIdx])) {
                hashes.forEach((digest) => cache.knownBlobs.add(digest));
                installRow(table, id, row, text.length);
                return;
              }
            }
          }
          missing.add(index);
        });

        const changedRows = manifest.entries.filter((_, index) => missing.has(index));
        if (changedRows.length) {
          await runPool(changedRows, concurrency, async ([table, id, hashes]) => {
            let serialized = "";
            for (const part of hashes) {
              serialized += await getBlob(part);
            }
            installRow(table, id, JSON.parse(serialized), serialized.length);
          });
        }

        const validatedDoc = validateDocument(document);
        cache.checkpoint = { owner: userId, revision, document: validatedDoc };
        confirmedBase = { owner: userId, revision, document: validatedDoc };
        await writePersistentCache(revision, validatedDoc);
        return { revision, document: validatedDoc };
      };

      if (explicitCheckpoint) {
        return await performRead();
      }
      const pending = performRead();
      cache.inFlightRead = pending;
      try {
        return await pending;
      } finally {
        if (cache.inFlightRead === pending) {
          cache.inFlightRead = null;
        }
      }
    },

    async commit(document: SyncDocument, revision: number) {
      const validatedDoc = validateDocument(document);
      const entries: [string, string, string[]][] = [];
      let total = 0;
      const records: [string, string, unknown][] = [];

      for (const table of [...Object.keys(COLUMNS), ...LINK_TABLES]) {
        const rows = LINK_TABLES.has(table)
          ? table === "deck_tags" ||
            ((validatedDoc as unknown as Record<string, unknown[]>)[table]?.length ?? 0) > 0
            ? [["links", (validatedDoc as unknown as Record<string, unknown>)[table]] as [string, unknown]]
            : []
          : Object.entries(
              (validatedDoc as unknown as Record<string, Record<string, unknown>>)[table]
            ).sort(([a], [b]) => a.localeCompare(b));
        for (const [id, row] of rows) {
          records.push([table, id, row]);
        }
      }

      await runPool(records, concurrency, async ([table, id, row], index) => {
        const text = canonical(row);
        const previous = confirmedBase
          ? LINK_TABLES.has(table)
            ? (confirmedBase.document as unknown as Record<string, unknown>)[table]
            : (confirmedBase.document as unknown as Record<string, Record<string, unknown>>)[table]?.[id]
          : undefined;
        const unchanged =
          confirmedBase?.owner === userId &&
          confirmedBase.revision === revision &&
          previous !== undefined &&
          canonical(previous) === text;
        total += text.length;
        if (total > MAX_DOCUMENT) {
          throw new Error("El contenido excede el límite de sincronización.");
        }
        const hashes: string[] = [];
        for (const part of splitText(text)) {
          const digest = await sha256Hex(part);
          hashes.push(digest);
          if (unchanged) cache.knownBlobs.add(digest);
          await putBlob(digest, part);
        }
        entries[index] = [table, id, hashes];
      });

      const manifest = validateManifest({ schema: 1, entries });
      const result = (await request("/rest/v1/rpc/activecard_commit", {
        method: "POST",
        body: {
          p_manifest: manifest,
          p_expected_revision: revision,
          p_change_id: globalThis.crypto.randomUUID(),
        },
      })) as { ok?: unknown; revision?: unknown } | null;

      if (
        typeof result?.ok !== "boolean" ||
        !Number.isSafeInteger(result.revision) ||
        (result.revision as number) < revision
      ) {
        throw new Error("Respuesta de sincronización inválida.");
      }

      if (result.ok) {
        const nextRev = result.revision as number;
        cache.checkpoint = { owner: userId, revision: nextRev, document: validatedDoc };
        confirmedBase = { owner: userId, revision: nextRev, document: validatedDoc };
        await writePersistentCache(nextRev, validatedDoc);
      }

      return { ok: result.ok, revision: result.revision as number };
    },
  };
}

export async function derivePerUserUndoKey(secret: string, userId: string): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    textEncoder.encode(`activecard-mcp-undo:${userId}`)
  );
  const bytes = new Uint8Array(sig);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}
