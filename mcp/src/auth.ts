import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { PUBLIC_KEY, SYNC_URL } from "../../src/lib/syncRemote";
import { createBearerActiveCardRemote, createRemoteUserCache } from "./remoteAuth";
import type { ActiveCardRemoteLike } from "./store";
import type { SyncRemoteInstance } from "./types";

export interface StoredMcpSession {
  url: string;
  userId: string;
  email: string;
  refreshToken: string;
  updatedAt: string;
}

export interface McpSyncConfig {
  url: string;
  publicKey: string;
}

function isServiceRoleKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("sb_secret_")) return true;
  const parts = trimmed.split(".");
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { role?: unknown };
    return payload?.role === "service_role";
  } catch {
    return false;
  }
}

export function resolveMcpSyncConfig(env: NodeJS.ProcessEnv = process.env): McpSyncConfig {
  const rawUrl = env.ACTIVECARD_SUPABASE_URL?.trim() || SYNC_URL;
  const url = rawUrl.replace(/\/+$/, "");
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

  const publicKey = (env.ACTIVECARD_SUPABASE_KEY?.trim() || PUBLIC_KEY).trim();
  if (!publicKey) {
    throw new Error("Falta la clave pública de Supabase para ActiveCard.");
  }
  if (isServiceRoleKey(publicKey)) {
    throw new Error("Por seguridad nunca se permite una clave service_role en activecard-mcp.");
  }

  return { url, publicKey };
}

export function resolveSessionPath(env: NodeJS.ProcessEnv = process.env, explicitPath?: string): string {
  const override = explicitPath?.trim() || env.ACTIVECARD_SESSION_PATH?.trim();
  if (override) return path.resolve(override);
  const appData = env.APPDATA?.trim();
  if (appData) {
    return path.join(appData, "activecard-mcp", "session.json");
  }
  const xdgConfig = env.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) {
    return path.join(xdgConfig, "activecard-mcp", "session.json");
  }
  return path.join(os.homedir(), ".config", "activecard-mcp", "session.json");
}

function validateStoredSession(raw: unknown): StoredMcpSession {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("El archivo de sesión de activecard-mcp no tiene un formato válido.");
  }
  const data = raw as Record<string, unknown>;
  if (
    typeof data.url !== "string" ||
    !data.url.trim() ||
    typeof data.userId !== "string" ||
    !data.userId.trim() ||
    typeof data.refreshToken !== "string" ||
    !data.refreshToken.trim() ||
    typeof data.email !== "string"
  ) {
    throw new Error("La sesión guardada de activecard-mcp está incompleta.");
  }
  return {
    url: data.url.trim().replace(/\/+$/, ""),
    userId: data.userId.trim(),
    email: data.email.trim(),
    refreshToken: data.refreshToken,
    updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : new Date(0).toISOString(),
  };
}

export function loadStoredSession(sessionPath: string): StoredMcpSession | null {
  if (!fs.existsSync(sessionPath)) return null;
  const raw = fs.readFileSync(sessionPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`No pude leer la sesión en ${sessionPath}. Ejecutá "npm run mcp:login" nuevamente.`);
  }
  return validateStoredSession(parsed);
}

export function saveStoredSession(sessionPath: string, session: StoredMcpSession): StoredMcpSession {
  const sanitized = validateStoredSession(session);
  const dir = path.dirname(sessionPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(dir, `.session-${process.pid}-${randomUUID()}.tmp`);
  try {
    // Nunca persistimos contraseña ni accessToken: solo el refreshToken rotatorio y metadatos de cuenta.
    fs.writeFileSync(tmpPath, JSON.stringify(sanitized, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmpPath, sessionPath);
    try {
      fs.chmodSync(sessionPath, 0o600);
    } catch {
      // En Windows chmod POSIX puede no aplicar; se ignora sin romper.
    }
  } finally {
    if (fs.existsSync(tmpPath)) {
      fs.rmSync(tmpPath, { force: true });
    }
  }
  return sanitized;
}

export function clearStoredSession(sessionPath: string): void {
  fs.rmSync(sessionPath, { force: true });
}

const SESSION_LOCK_STALE_MS = 30_000;
const SESSION_LOCK_TIMEOUT_MS = 20_000;

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withSessionFileLock<T>(sessionPath: string, fn: () => Promise<T>): Promise<T> {
  const dir = path.dirname(sessionPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lockPath = `${sessionPath}.lock`;
  const deadline = Date.now() + SESSION_LOCK_TIMEOUT_MS;

  while (true) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: Date.now() }), "utf8");
      } finally {
        fs.closeSync(fd);
      }
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== "EEXIST") throw error;

      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > SESSION_LOCK_STALE_MS) {
          fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`Tiempo de espera agotado al coordinar la sesión en ${sessionPath}.`);
      }
      await sleepMs(50);
    }
  }

  try {
    return await fn();
  } finally {
    fs.rmSync(lockPath, { force: true });
  }
}

interface AuthTokenPayload {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: {
    id?: string;
    email?: string;
    email_confirmed_at?: string | null;
    is_anonymous?: boolean;
  };
}

interface ActiveLocalSession {
  userId: string;
  email: string;
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
}

class AuthHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function createAuthenticatedClient(
  options: {
    env?: NodeJS.ProcessEnv;
    fetch?: typeof fetch;
    sessionPath?: string;
    requireSession?: boolean;
    concurrency?: number;
    retryBaseDelayMs?: number;
  } = {}
) {
  const env = options.env || process.env;
  const fetcher = options.fetch || globalThis.fetch;
  const config = resolveMcpSyncConfig(env);
  const sessionPath = resolveSessionPath(env, options.sessionPath);
  const stored = loadStoredSession(sessionPath);
  if (stored && stored.url !== config.url) {
    throw new Error(
      `La sesión guardada en ${sessionPath} pertenece a otro proyecto Supabase (${stored.url}). Cerrá sesión con "npm run mcp:logout" antes de cambiar de proyecto.`
    );
  }

  const envRefreshToken = env.ACTIVECARD_REFRESH_TOKEN?.trim() || "";
  const persistOnRefresh = Boolean(stored) || !envRefreshToken || Boolean(env.ACTIVECARD_SESSION_PATH?.trim());

  let currentRefreshToken: string | null = envRefreshToken || stored?.refreshToken || null;
  let session: ActiveLocalSession | null = null;
  let generation = 0;
  let refreshing: Promise<{ id: string; email: string }> | null = null;
  const userCache = createRemoteUserCache();
  let bearerRemote: ActiveCardRemoteLike | null = null;
  let bearerRemoteOwner: string | null = null;

  function readDiskRefreshToken(expectedUserId?: string): string | null {
    if (!persistOnRefresh) return null;
    try {
      const disk = loadStoredSession(sessionPath);
      if (!disk || disk.url !== config.url) return null;
      if (expectedUserId && disk.userId !== expectedUserId) return null;
      return disk.refreshToken;
    } catch {
      return null;
    }
  }

  async function authFetchJson(
    apiPath: string,
    opts: { body?: unknown; accessToken?: string; timeoutMs?: number } = {}
  ): Promise<{ ok: boolean; status: number; data: unknown }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20_000);
    try {
      const response = await fetcher(`${config.url}${apiPath}`, {
        method: "POST",
        signal: controller.signal,
        redirect: "error",
        headers: {
          apikey: config.publicKey,
          "Content-Type": "application/json",
          ...(opts.accessToken ? { Authorization: `Bearer ${opts.accessToken}` } : {}),
        },
        body: JSON.stringify(opts.body ?? {}),
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    } catch (error) {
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

  function ensureBearerRemote(userId: string, email: string): ActiveCardRemoteLike {
    if (!bearerRemote || bearerRemoteOwner !== userId) {
      if (bearerRemoteOwner && bearerRemoteOwner !== userId) {
        userCache.checkpoint = null;
        userCache.knownBlobs.clear();
        userCache.cachedBlobs.clear();
        userCache.inFlightRead = null;
      }
      bearerRemoteOwner = userId;
      bearerRemote = createBearerActiveCardRemote({
        config,
        userId,
        email,
        getAccessToken,
        fetchImpl: fetcher,
        concurrency: options.concurrency,
        retryBaseDelayMs: options.retryBaseDelayMs,
        userCache,
      });
    }
    return bearerRemote;
  }

  async function acceptSession(raw: unknown, epoch: number): Promise<{ id: string; email: string }> {
    const data = raw as AuthTokenPayload | null;
    if (
      !data?.refresh_token ||
      !data?.access_token ||
      !data.user?.id ||
      !data.user.email_confirmed_at ||
      data.user.is_anonymous
    ) {
      throw new Error("Usá tu cuenta privada confirmada de REANCLA.");
    }

    const accessRes = await authFetchJson("/rest/v1/rpc/activecard_access", {
      accessToken: data.access_token,
      body: {},
    });
    if (!accessRes.ok) {
      if (accessRes.status === 401 || accessRes.status === 403) {
        throw new AuthHttpError("Esta cuenta no tiene habilitado el acceso privado a ActiveCard.", accessRes.status);
      }
      throw new Error("No pudimos verificar el acceso privado de ActiveCard temporalmente.");
    }
    if (accessRes.data !== true) {
      throw new AuthHttpError("Esta cuenta no tiene habilitado el acceso privado a ActiveCard.", 403);
    }
    if (epoch !== generation) {
      throw new Error("La sesión cambió. Volvé a conectar la cuenta.");
    }

    const userId = data.user.id;
    const email = data.user.email || "";
    const refreshToken = data.refresh_token;
    if (persistOnRefresh) {
      saveStoredSession(sessionPath, {
        url: config.url,
        userId,
        email,
        refreshToken,
        updatedAt: new Date().toISOString(),
      });
    }
    if (epoch !== generation) {
      throw new Error("La sesión cambió.");
    }

    currentRefreshToken = refreshToken;
    session = {
      userId,
      email,
      accessToken: data.access_token,
      refreshToken,
      expiresAtMs: Date.now() + Math.max(0, Number(data.expires_in || 3600)) * 1000,
    };
    ensureBearerRemote(userId, email);
    return { id: userId, email };
  }

  async function refreshWithRotationRecovery(
    initialToken: string,
    epoch: number
  ): Promise<{ id: string; email: string }> {
    const expectedUserId = session?.userId || stored?.userId;
    const preDiskToken = readDiskRefreshToken(expectedUserId);
    const firstToken = preDiskToken && preDiskToken !== initialToken ? preDiskToken : initialToken;

    if (!firstToken) {
      throw new Error(
        `No hay una sesión conectada para ActiveCard MCP (${sessionPath}). Ejecutá "npm run mcp:login" para iniciar sesión con tu cuenta.`
      );
    }

    const attemptRefresh = (token: string) =>
      authFetchJson("/auth/v1/token?grant_type=refresh_token", {
        body: { refresh_token: token },
      });

    let res = await attemptRefresh(firstToken);
    if (res.ok) {
      return await acceptSession(res.data, epoch);
    }

    if (res.status !== 400 && res.status !== 401) {
      // Error transitorio (5xx, etc.): nunca borrar session.json.
      throw new Error("No pudimos renovar la sesión en Supabase temporalmente. Reintentá en unos segundos.");
    }

    let failedToken = firstToken;
    const postDiskToken = readDiskRefreshToken(expectedUserId);
    if (postDiskToken && postDiskToken !== firstToken) {
      failedToken = postDiskToken;
      res = await attemptRefresh(postDiskToken);
      if (res.ok) {
        return await acceptSession(res.data, epoch);
      }
      if (res.status !== 400 && res.status !== 401) {
        throw new Error("No pudimos renovar la sesión en Supabase temporalmente. Reintentá en unos segundos.");
      }
    }

    if (epoch === generation) {
      session = null;
      currentRefreshToken = null;
      if (persistOnRefresh) {
        const latestDiskToken = readDiskRefreshToken(expectedUserId);
        if (!latestDiskToken || latestDiskToken === failedToken) {
          clearStoredSession(sessionPath);
        }
      }
    }
    throw new AuthHttpError(
      'La sesión venció o no tiene acceso. Ejecutá "npm run mcp:login" nuevamente.',
      res.status
    );
  }

  async function refresh(explicitToken?: string): Promise<{ id: string; email: string }> {
    if (refreshing) return refreshing;
    const epoch = generation;
    const seedToken = explicitToken || session?.refreshToken || currentRefreshToken || "";
    const runRefresh = () =>
      persistOnRefresh && !envRefreshToken
        ? withSessionFileLock(sessionPath, () => refreshWithRotationRecovery(seedToken, epoch))
        : refreshWithRotationRecovery(seedToken, epoch);
    refreshing = runRefresh().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function getAccessToken(forceRefresh = false): Promise<string> {
    if (!session) {
      throw new Error(
        `No hay una sesión conectada para ActiveCard MCP (${sessionPath}). Ejecutá "npm run mcp:login" para iniciar sesión con tu cuenta.`
      );
    }
    if (forceRefresh || session.expiresAtMs <= Date.now() + 60_000) {
      await refresh(session.refreshToken);
    }
    if (!session) {
      throw new Error("La sesión se cerró.");
    }
    return session.accessToken;
  }

  const remote: SyncRemoteInstance = {
    async login(email, password) {
      const epoch = ++generation;
      session = null;
      currentRefreshToken = null;
      bearerRemote = null;
      bearerRemoteOwner = null;
      userCache.checkpoint = null;
      userCache.knownBlobs.clear();
      userCache.cachedBlobs.clear();
      userCache.inFlightRead = null;

      const res = await authFetchJson("/auth/v1/token?grant_type=password", {
        body: { email: email.trim(), password },
      });
      if (!res.ok) {
        if (res.status === 400 || res.status === 401) {
          throw new AuthHttpError("No pudimos iniciar sesión. Revisá tu correo y contraseña de REANCLA.", res.status);
        }
        throw new Error("No pudimos iniciar sesión en Supabase temporalmente. Reintentá en unos segundos.");
      }
      return await acceptSession(res.data, epoch);
    },

    async restore() {
      const token = currentRefreshToken || readDiskRefreshToken(stored?.userId);
      if (!token) return null;
      return await refresh(token);
    },

    async logout() {
      generation += 1;
      session = null;
      currentRefreshToken = null;
      bearerRemote = null;
      bearerRemoteOwner = null;
      userCache.checkpoint = null;
      userCache.knownBlobs.clear();
      userCache.cachedBlobs.clear();
      userCache.inFlightRead = null;
      if (persistOnRefresh) clearStoredSession(sessionPath);
    },

    getSession() {
      return session ? { userId: session.userId, email: session.email } : null;
    },

    async read(progress, checkpoint = null) {
      if (!session) {
        throw new Error(
          `No hay una sesión conectada para ActiveCard MCP (${sessionPath}). Ejecutá "npm run mcp:login" para iniciar sesión con tu cuenta.`
        );
      }
      const activeRemote = ensureBearerRemote(session.userId, session.email);
      return await activeRemote.read(progress, checkpoint);
    },

    async commit(document, revision) {
      if (!session) {
        throw new Error(
          `No hay una sesión conectada para ActiveCard MCP (${sessionPath}). Ejecutá "npm run mcp:login" para iniciar sesión con tu cuenta.`
        );
      }
      const activeRemote = ensureBearerRemote(session.userId, session.email);
      return await activeRemote.commit(document, revision);
    },
  };

  if (currentRefreshToken) {
    await remote.restore();
  } else if (options.requireSession !== false) {
    throw new Error(
      `No hay una sesión conectada para ActiveCard MCP (${sessionPath}). Ejecutá "npm run mcp:login" para iniciar sesión con tu cuenta.`
    );
  }

  return {
    remote,
    config,
    sessionPath,
    getSession: () => remote.getSession(),
  };
}

async function promptLine(label: string, hidden = false): Promise<string> {
  const stdin = process.stdin;
  const stderr = process.stderr;

  if (!hidden || !stdin.isTTY) {
    const rl = readline.createInterface({ input: stdin, output: stderr, terminal: Boolean(stdin.isTTY) });
    return await new Promise<string>((resolve) => {
      rl.question(label, (answer: string) => {
        rl.close();
        resolve(answer.trim());
      });
    });
  }

  stderr.write(label);
  return await new Promise<string>((resolve, reject) => {
    const wasRaw = Boolean((stdin as NodeJS.ReadStream).isRaw);
    let value = "";
    const cleanup = () => {
      stdin.off("data", onData);
      if (typeof (stdin as NodeJS.ReadStream).setRawMode === "function") {
        (stdin as NodeJS.ReadStream).setRawMode(wasRaw);
      }
      stdin.pause();
    };
    const onData = (chunk: Buffer | Uint8Array | string) => {
      const str = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      for (const ch of str) {
        if (ch === "\r" || ch === "\n") {
          stderr.write("\n");
          cleanup();
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          stderr.write("\n");
          cleanup();
          reject(new Error("Inicio de sesión cancelado."));
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };
    (stdin as NodeJS.ReadStream).setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

export async function runCliLogin(
  options: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; sessionPath?: string } = {}
) {
  const env = options.env || process.env;
  const { remote, sessionPath, config } = await createAuthenticatedClient({
    ...options,
    env: { ...env, ACTIVECARD_REFRESH_TOKEN: "" },
    requireSession: false,
  });

  const existing = loadStoredSession(sessionPath);
  if (existing && existing.url !== config.url) {
    throw new Error(
      `Existe una sesión previa de otro proyecto (${existing.url}). Ejecutá logout primero o usá ACTIVECARD_SESSION_PATH.`
    );
  }

  const emailDefault = env.ACTIVECARD_EMAIL?.trim() || existing?.email || "";
  const emailPrompt = emailDefault ? `Email de ActiveCard [${emailDefault}]: ` : "Email de ActiveCard: ";
  const enteredEmail = await promptLine(emailPrompt, false);
  const email = enteredEmail || emailDefault;
  if (!email) {
    throw new Error("Falta el email de tu cuenta ActiveCard.");
  }

  const password = await promptLine("Contraseña (no se guarda en disco): ", true);
  if (!password) {
    throw new Error("Falta la contraseña.");
  }

  const user = await remote.login(email, password, true);
  process.stderr.write(
    `Sesión conectada para ${user.email || "(sin email)"} (userId: ${user.id}).\nGuardada en: ${sessionPath}\n`
  );
  return user;
}

export async function runCliLogout(
  options: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; sessionPath?: string } = {}
) {
  const env = options.env || process.env;
  const sessionPath = resolveSessionPath(env, options.sessionPath);
  const stored = loadStoredSession(sessionPath);
  if (!stored) {
    process.stderr.write(`No había ninguna sesión guardada en ${sessionPath}.\n`);
    return { signedOut: false, sessionPath };
  }
  try {
    const auth = await createAuthenticatedClient({ ...options, requireSession: true });
    await auth.remote.logout();
  } catch {
    // Si el refresh token ya venció remotamente, igual limpiamos la sesión local.
    clearStoredSession(sessionPath);
  }
  process.stderr.write(`Sesión desconectada y eliminada de ${sessionPath}.\n`);
  return { signedOut: true, sessionPath };
}

export async function runCliStatus(
  options: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; sessionPath?: string } = {}
) {
  const env = options.env || process.env;
  const sessionPath = resolveSessionPath(env, options.sessionPath);
  const stored = loadStoredSession(sessionPath);
  if (!stored && !env.ACTIVECARD_REFRESH_TOKEN?.trim()) {
    process.stderr.write(`Sin sesión activa (${sessionPath}).\n`);
    return { connected: false, sessionPath };
  }
  const auth = await createAuthenticatedClient({ ...options, requireSession: true });
  const session = auth.getSession();
  const snapshot = await auth.remote.read();
  const doc = snapshot.document;
  const counts = {
    folders: Object.keys(doc.folders).length,
    decks: Object.keys(doc.decks).length,
    cards: Object.keys(doc.cards).length,
    notes: Object.keys(doc.notes).length,
  };
  process.stderr.write(
    `Conectado como ${session?.email || stored?.email || "(sin email)"} (${session?.userId}).\nProyecto: ${auth.config.url}\nRevisión nube: ${snapshot.revision}\nBiblioteca: ${counts.folders} carpetas, ${counts.decks} mazos, ${counts.cards} tarjetas, ${counts.notes} notas\nSesión: ${sessionPath}\n`
  );
  return {
    connected: true,
    email: session?.email || "",
    userId: session?.userId || "",
    projectUrl: auth.config.url,
    revision: snapshot.revision,
    counts,
    sessionPath,
  };
}

export async function runCliWarmCache(
  options: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; sessionPath?: string } = {}
) {
  const auth = await createAuthenticatedClient({ ...options, requireSession: true, concurrency: 4 });
  const session = auth.getSession();
  const snapshot = await auth.remote.read();
  const doc = snapshot.document;
  const counts = {
    folders: Object.keys(doc.folders).length,
    decks: Object.keys(doc.decks).length,
    cards: Object.keys(doc.cards).length,
    notes: Object.keys(doc.notes).length,
  };
  process.stderr.write(
    `Caché MCP poblada para ${session?.email || "(sin email)"} (${session?.userId}).\nRevisión: ${snapshot.revision}\nBiblioteca: ${counts.folders} carpetas, ${counts.decks} mazos, ${counts.cards} tarjetas, ${counts.notes} notas\n`
  );
  return {
    revision: snapshot.revision,
    userId: session?.userId || "",
    counts,
  };
}
