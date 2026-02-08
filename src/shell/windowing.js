const DEFAULT_MAX_WINDOWS = 24;
const DEFAULT_MAX_LOG_ENTRIES = 120;
const SESSION_ID_PREFIX = "session-";

export const WINDOW_LAYOUT_SCHEMA = "web-kernel.shell.window-layout";
export const WINDOW_LAYOUT_VERSION = 1;
export const MAX_LAYOUT_WINDOWS = DEFAULT_MAX_WINDOWS;
export const MAX_SESSION_LOG_ENTRIES = DEFAULT_MAX_LOG_ENTRIES;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nowIso() {
  return new Date().toISOString();
}

function ensureShortString(value, fieldName, { maxLength = 120 } = {}) {
  if (typeof value !== "string") {
    throw new TypeError(`${fieldName} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new TypeError(`${fieldName} must not be empty`);
  }
  if (trimmed.length > maxLength) {
    throw new TypeError(`${fieldName} must be at most ${maxLength} characters`);
  }
  return trimmed;
}

function normalizeRole(value) {
  if (value === "ping" || value === "net" || value === "custom") {
    return value;
  }
  return "custom";
}

function normalizePreferences(raw) {
  if (!isPlainObject(raw)) {
    return {
      autoRestore: true,
    };
  }
  return {
    autoRestore: raw.autoRestore !== false,
  };
}

function normalizeIntent(rawIntent, index) {
  if (!isPlainObject(rawIntent)) {
    throw new TypeError(`layout.sessions[${index}] must be an object`);
  }

  const sessionId = ensureShortString(rawIntent.sessionId, `layout.sessions[${index}].sessionId`, {
    maxLength: 64,
  });
  const channel = ensureShortString(rawIntent.channel ?? "stable", `layout.sessions[${index}].channel`, {
    maxLength: 64,
  });
  const appId = ensureShortString(rawIntent.appId, `layout.sessions[${index}].appId`, {
    maxLength: 120,
  });
  const title = ensureShortString(rawIntent.title ?? appId, `layout.sessions[${index}].title`, {
    maxLength: 120,
  });
  const role = normalizeRole(rawIntent.role);
  const supportsNet = rawIntent.supportsNet === true;

  return {
    sessionId,
    channel,
    appId,
    title,
    role,
    supportsNet,
    restore: rawIntent.restore !== false,
  };
}

function normalizeLayoutDocument(layout, { maxWindows = MAX_LAYOUT_WINDOWS } = {}) {
  if (!isPlainObject(layout)) {
    throw new TypeError("layout must be an object");
  }
  if (layout.schema !== WINDOW_LAYOUT_SCHEMA) {
    throw new TypeError(`layout schema must be ${WINDOW_LAYOUT_SCHEMA}`);
  }
  if (layout.version !== WINDOW_LAYOUT_VERSION) {
    throw new TypeError(`layout version must be ${WINDOW_LAYOUT_VERSION}`);
  }
  if (!Array.isArray(layout.sessions)) {
    throw new TypeError("layout.sessions must be an array");
  }
  if (layout.sessions.length > maxWindows) {
    throw new TypeError(`layout.sessions exceeds ${maxWindows} windows`);
  }

  const seenSessionIds = new Set();
  const sessions = layout.sessions.map((intent, index) => {
    const normalized = normalizeIntent(intent, index);
    if (seenSessionIds.has(normalized.sessionId)) {
      throw new TypeError(`duplicate sessionId in layout.sessions: ${normalized.sessionId}`);
    }
    seenSessionIds.add(normalized.sessionId);
    return normalized;
  });

  const activeSessionId =
    typeof layout.activeSessionId === "string" && seenSessionIds.has(layout.activeSessionId)
      ? layout.activeSessionId
      : sessions[0]?.sessionId ?? null;

  return {
    schema: WINDOW_LAYOUT_SCHEMA,
    version: WINDOW_LAYOUT_VERSION,
    updatedAt: typeof layout.updatedAt === "string" && layout.updatedAt.length > 0 ? layout.updatedAt : nowIso(),
    preferences: normalizePreferences(layout.preferences),
    sessions,
    activeSessionId,
  };
}

function parseSessionCounter(sessionId) {
  if (!sessionId.startsWith(SESSION_ID_PREFIX)) {
    return 0;
  }
  const suffix = sessionId.slice(SESSION_ID_PREFIX.length);
  const parsed = Number.parseInt(suffix, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return 0;
  }
  return parsed;
}

function createRuntimeSession(intent) {
  return {
    sessionId: intent.sessionId,
    appId: intent.appId,
    channel: intent.channel,
    title: intent.title,
    role: intent.role,
    supportsNet: intent.supportsNet === true,
    restore: intent.restore !== false,
    instanceId: null,
    wsConnectionId: null,
    status: "idle",
    capabilities: [],
    createdAt: nowIso(),
    focusedAt: null,
    logEntries: [],
    ipc: {
      lastAction: null,
      lastError: null,
      lastEvent: null,
      lastUpdatedAt: null,
      pingCount: 0,
    },
  };
}

function cloneLayoutIntent(session) {
  return {
    sessionId: session.sessionId,
    channel: session.channel,
    appId: session.appId,
    title: session.title,
    role: session.role,
    supportsNet: session.supportsNet === true,
    restore: session.restore !== false,
  };
}

export function createDefaultLayout({ channel = "stable", pingAppId = "demo.ping-logger" } = {}) {
  return {
    schema: WINDOW_LAYOUT_SCHEMA,
    version: WINDOW_LAYOUT_VERSION,
    updatedAt: nowIso(),
    preferences: {
      autoRestore: true,
    },
    sessions: [
      {
        sessionId: `${SESSION_ID_PREFIX}1`,
        channel,
        appId: pingAppId,
        title: "Ping Demo",
        role: "ping",
        supportsNet: false,
        restore: true,
      },
    ],
    activeSessionId: `${SESSION_ID_PREFIX}1`,
  };
}

export function parseStoredLayout(rawText, { fallbackLayout = createDefaultLayout(), maxWindows = MAX_LAYOUT_WINDOWS } = {}) {
  const fallback = normalizeLayoutDocument(fallbackLayout, { maxWindows });
  if (typeof rawText !== "string" || rawText.trim().length === 0) {
    return {
      layout: fallback,
      resetReason: null,
    };
  }

  try {
    const parsed = JSON.parse(rawText);
    const normalized = normalizeLayoutDocument(parsed, { maxWindows });
    return {
      layout: normalized,
      resetReason: null,
    };
  } catch (error) {
    return {
      layout: fallback,
      resetReason: error instanceof Error ? error.message : String(error),
    };
  }
}

export function serializeLayout(layout) {
  const normalized = normalizeLayoutDocument(layout);
  return JSON.stringify(normalized, null, 2);
}

export class WindowSessionModel {
  constructor({ layout = createDefaultLayout(), maxLogsPerSession = MAX_SESSION_LOG_ENTRIES } = {}) {
    this.maxLogsPerSession = Math.max(1, Math.floor(maxLogsPerSession));
    this.preferences = {
      autoRestore: true,
    };
    this.sessions = new Map();
    this.instanceIndex = new Map();
    this.sessionOrder = [];
    this.activeSessionId = null;
    this.nextSessionCounter = 1;
    this.loadLayout(layout);
  }

  loadLayout(layout) {
    const normalized = normalizeLayoutDocument(layout);
    this.preferences = normalizePreferences(normalized.preferences);
    this.sessions.clear();
    this.instanceIndex.clear();
    this.sessionOrder = [];
    this.activeSessionId = normalized.activeSessionId ?? null;
    this.nextSessionCounter = 1;

    for (const intent of normalized.sessions) {
      const session = createRuntimeSession(intent);
      this.sessions.set(session.sessionId, session);
      this.sessionOrder.push(session.sessionId);
      this.nextSessionCounter = Math.max(this.nextSessionCounter, parseSessionCounter(session.sessionId) + 1);
    }

    if (this.activeSessionId && !this.sessions.has(this.activeSessionId)) {
      this.activeSessionId = this.sessionOrder[0] ?? null;
    }
  }

  createSessionId() {
    const sessionId = `${SESSION_ID_PREFIX}${this.nextSessionCounter}`;
    this.nextSessionCounter += 1;
    return sessionId;
  }

  listSessions() {
    return this.sessionOrder.map((sessionId) => this.sessions.get(sessionId)).filter(Boolean);
  }

  getSession(sessionId) {
    if (typeof sessionId !== "string") {
      return null;
    }
    return this.sessions.get(sessionId) ?? null;
  }

  getActiveSession() {
    if (!this.activeSessionId) {
      return null;
    }
    return this.getSession(this.activeSessionId);
  }

  getSessionByInstance(instanceId) {
    if (typeof instanceId !== "string") {
      return null;
    }
    const sessionId = this.instanceIndex.get(instanceId);
    if (!sessionId) {
      return null;
    }
    return this.getSession(sessionId);
  }

  openSession(intent, { activate = true, sessionId = null } = {}) {
    if (!isPlainObject(intent)) {
      throw new TypeError("session intent must be an object");
    }

    const id = sessionId ?? intent.sessionId ?? this.createSessionId();
    if (this.sessions.has(id)) {
      throw new TypeError(`session id already exists: ${id}`);
    }
    const normalized = normalizeIntent(
      {
        ...intent,
        sessionId: id,
      },
      0,
    );
    const session = createRuntimeSession(normalized);
    session.status = "opening";

    this.sessions.set(session.sessionId, session);
    this.sessionOrder.push(session.sessionId);
    this.nextSessionCounter = Math.max(this.nextSessionCounter, parseSessionCounter(session.sessionId) + 1);

    if (activate || !this.activeSessionId) {
      this.focusSession(session.sessionId);
    }
    return session;
  }

  attachInstance(sessionId, instanceId, { capabilities = [], status = "running" } = {}) {
    const session = this.getSession(sessionId);
    if (!session) {
      return null;
    }

    if (typeof session.instanceId === "string" && session.instanceId.length > 0) {
      this.instanceIndex.delete(session.instanceId);
    }

    session.instanceId = ensureShortString(instanceId, "instanceId", { maxLength: 120 });
    session.status = status;
    session.capabilities = Array.isArray(capabilities) ? [...capabilities] : [];
    session.supportsNet = session.supportsNet || session.capabilities.includes("net:http");
    this.instanceIndex.set(session.instanceId, session.sessionId);
    return session;
  }

  focusSession(sessionId) {
    if (!this.sessions.has(sessionId)) {
      return null;
    }
    this.activeSessionId = sessionId;
    const session = this.sessions.get(sessionId);
    session.focusedAt = nowIso();
    return session;
  }

  closeSession(sessionId) {
    const session = this.getSession(sessionId);
    if (!session) {
      return null;
    }

    if (typeof session.instanceId === "string" && session.instanceId.length > 0) {
      this.instanceIndex.delete(session.instanceId);
    }

    this.sessions.delete(sessionId);
    this.sessionOrder = this.sessionOrder.filter((id) => id !== sessionId);

    if (this.activeSessionId === sessionId) {
      this.activeSessionId = this.sessionOrder[0] ?? null;
    }

    return session;
  }

  clearSessions() {
    this.sessions.clear();
    this.instanceIndex.clear();
    this.sessionOrder = [];
    this.activeSessionId = null;
  }

  setSessionWsConnection(sessionId, connectionId) {
    const session = this.getSession(sessionId);
    if (!session) {
      return null;
    }
    session.wsConnectionId = typeof connectionId === "string" && connectionId.length > 0 ? connectionId : null;
    return session;
  }

  markStatusByInstance(instanceId, status) {
    const session = this.getSessionByInstance(instanceId);
    if (!session) {
      return null;
    }
    session.status = status;
    if (status !== "running") {
      session.wsConnectionId = null;
    }
    return session;
  }

  markSessionError(sessionId, message) {
    const session = this.getSession(sessionId);
    if (!session) {
      return null;
    }
    session.status = "error";
    session.ipc.lastError = message;
    session.ipc.lastUpdatedAt = nowIso();
    return session;
  }

  recordLogByInstance(instanceId, entry) {
    const session = this.getSessionByInstance(instanceId);
    if (!session) {
      return null;
    }
    const nextEntry = {
      timestamp: typeof entry?.timestamp === "string" ? entry.timestamp : nowIso(),
      source: typeof entry?.source === "string" ? entry.source : instanceId,
      level: typeof entry?.level === "string" ? entry.level : "info",
      message: typeof entry?.message === "string" ? entry.message : "",
    };
    session.logEntries.push(nextEntry);
    if (session.logEntries.length > this.maxLogsPerSession) {
      session.logEntries.splice(0, session.logEntries.length - this.maxLogsPerSession);
    }
    return session;
  }

  recordIpcByInstance(instanceId, patch) {
    const session = this.getSessionByInstance(instanceId);
    if (!session) {
      return null;
    }
    if (isPlainObject(patch)) {
      for (const [key, value] of Object.entries(patch)) {
        session.ipc[key] = value;
      }
    }
    session.ipc.lastUpdatedAt = nowIso();
    return session;
  }

  toLayoutDocument() {
    const sessionIntents = this.listSessions().map((session) => cloneLayoutIntent(session));
    const activeSessionId =
      typeof this.activeSessionId === "string" && this.sessions.has(this.activeSessionId)
        ? this.activeSessionId
        : sessionIntents[0]?.sessionId ?? null;

    return {
      schema: WINDOW_LAYOUT_SCHEMA,
      version: WINDOW_LAYOUT_VERSION,
      updatedAt: nowIso(),
      preferences: normalizePreferences(this.preferences),
      sessions: sessionIntents,
      activeSessionId,
    };
  }
}
