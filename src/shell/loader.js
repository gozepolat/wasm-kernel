import { assertEnvelope, createEnvelope, nextRequestId } from "../shared/ipc.js";
import {
  createSharedIpcBootstrap,
  createSharedIpcEndpoint,
  decodeSharedEnvelopeBytes,
  encodeSharedEnvelope,
  isSharedEnvelopeSerializable,
} from "../shared/shared-memory-ipc.js";
import { createDefaultLayout, parseStoredLayout, serializeLayout, WindowSessionModel } from "./windowing.js";

const statusNode = document.getElementById("status");
const workerCountNode = document.getElementById("worker-count");
const instanceNode = document.getElementById("instance-state");
const netInstanceNode = document.getElementById("net-instance-state");
const wsStateNode = document.getElementById("ws-state");
const artifactNode = document.getElementById("artifact-state");
const runtimeModeNode = document.getElementById("runtime-mode");
const ipcModeNode = document.getElementById("ipc-mode");

const pingButton = document.getElementById("ping-btn");
const spawnNetButton = document.getElementById("spawn-net-btn");
const handlesButton = document.getElementById("handles-btn");
const netStateButton = document.getElementById("net-state-btn");
const httpSendButton = document.getElementById("http-send-btn");
const wsConnectButton = document.getElementById("ws-connect-btn");
const wsSendButton = document.getElementById("ws-send-btn");
const wsRecvButton = document.getElementById("ws-recv-btn");
const wsCloseButton = document.getElementById("ws-close-btn");
const openPingWindowButton = document.getElementById("open-ping-window-btn");
const openNetWindowButton = document.getElementById("open-net-window-btn");
const resetLayoutButton = document.getElementById("reset-layout-btn");

const netAppIdInput = document.getElementById("net-app-id");
const httpUrlInput = document.getElementById("http-url");
const httpMethodInput = document.getElementById("http-method");
const httpTimeoutInput = document.getElementById("http-timeout");
const httpHeaderNameInput = document.getElementById("http-header-name");
const httpHeaderValueInput = document.getElementById("http-header-value");
const httpBodyInput = document.getElementById("http-body");

const wsUrlInput = document.getElementById("ws-url");
const wsProtocolsInput = document.getElementById("ws-protocols");
const wsTimeoutInput = document.getElementById("ws-timeout");
const wsMessageInput = document.getElementById("ws-message");

const windowListNode = document.getElementById("window-list");
const windowFocusSummaryNode = document.getElementById("window-focus-summary");
const windowIpcOutputNode = document.getElementById("window-ipc-output");
const windowLogOutputNode = document.getElementById("window-log-output");

const consoleNode = document.getElementById("console");
const inspectOutputNode = document.getElementById("inspect-output");

const DEFAULT_CHANNEL = "stable";
const DEFAULT_PING_APP_ID = "demo.ping-logger";
const DEFAULT_NET_DEBUG_APP_ID = "demo.net-debug";
const BOOT_CACHE_URLS = ["/", "/index.html", "/shell/loader.js", "/worker/kernel.worker.js", "/shared/ipc.js"];
const SHELL_LAYOUT_STORAGE_PATH = "/data/shell/layout.v1.json";
const LAYOUT_SAVE_DEBOUNCE_MS = 220;

const urlParams = new URL(window.location.href).searchParams;
const requestedRuntimeMode = urlParams.get("mode") === "performance" ? "performance" : "baseline";

const state = {
  worker: null,
  kernelReady: false,
  pending: new Map(),
  pingCount: 0,
  serviceWorkerRegistration: null,
  layoutSaveTimer: null,
  isRestoringLayout: false,
  runtimeMode: {
    requested: requestedRuntimeMode,
    selected: "baseline",
    transport: "postMessage",
    crossOriginIsolated: Boolean(globalThis.crossOriginIsolated),
    reason: null,
  },
  sharedIpc: {
    enabled: false,
    endpoint: null,
  },
  windowModel: new WindowSessionModel({
    layout: createDefaultLayout({
      channel: DEFAULT_CHANNEL,
      pingAppId: DEFAULT_PING_APP_ID,
    }),
  }),
};

function appendLog(source, message, level = "info") {
  const timestamp = new Date().toISOString();
  consoleNode.textContent += `[${timestamp}] [${source}] [${level}] ${message}\n`;
  consoleNode.scrollTop = consoleNode.scrollHeight;
}

function setStatus(nextState, text) {
  statusNode.dataset.state = nextState;
  statusNode.textContent = text;
}

function safeStringify(value) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function renderInspect(title, payload) {
  const at = new Date().toISOString();
  inspectOutputNode.textContent = `[${at}] ${title}\n${safeStringify(payload)}`;
  inspectOutputNode.scrollTop = 0;
}

function parseIntField(inputNode, fallbackValue) {
  const parsed = Number.parseInt(inputNode.value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallbackValue;
  }
  return parsed;
}

function parseProtocols(value) {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function getKernelErrorCode(error) {
  if (!error || typeof error.message !== "string") {
    return null;
  }
  const index = error.message.indexOf(":");
  if (index <= 0) {
    return null;
  }
  return error.message.slice(0, index).trim();
}

function getActiveNetAppId() {
  const appId = netAppIdInput.value.trim();
  if (appId.length > 0) {
    return appId;
  }
  return DEFAULT_NET_DEBUG_APP_ID;
}

function updateRuntimeModeNodes() {
  if (state.runtimeMode.selected !== state.runtimeMode.requested) {
    runtimeModeNode.textContent = `${state.runtimeMode.selected} (requested ${state.runtimeMode.requested})`;
  } else {
    runtimeModeNode.textContent = state.runtimeMode.selected;
  }
  ipcModeNode.textContent = state.runtimeMode.transport;
}

function summarizeNetEvent(payload) {
  const eventName = payload?.event ?? "event";
  const code = payload?.code ? ` (${payload.code})` : "";
  const conn = payload?.connectionId ? ` [${payload.connectionId}]` : "";
  return `${eventName}${code}${conn}`;
}

function formatSessionLogLine(entry) {
  const at = typeof entry?.timestamp === "string" ? entry.timestamp : new Date().toISOString();
  const source = typeof entry?.source === "string" ? entry.source : "session";
  const level = typeof entry?.level === "string" ? entry.level : "info";
  const message = typeof entry?.message === "string" ? entry.message : "";
  return `[${at}] [${source}] [${level}] ${message}`;
}

function refreshDerivedSessionState() {
  const sessions = state.windowModel.listSessions();
  const pingSession = sessions.find(
    (session) =>
      session.role === "ping" &&
      typeof session.instanceId === "string" &&
      session.instanceId.length > 0 &&
      session.status === "running",
  );

  const focusedSession = state.windowModel.getActiveSession();
  const focusedNetSession =
    focusedSession &&
    focusedSession.supportsNet &&
    typeof focusedSession.instanceId === "string" &&
    focusedSession.instanceId.length > 0 &&
    focusedSession.status === "running"
      ? focusedSession
      : null;

  instanceNode.textContent = pingSession ? `${pingSession.instanceId} (${pingSession.status})` : "none";
  netInstanceNode.textContent = focusedNetSession ? focusedNetSession.instanceId : "none";
  wsStateNode.textContent = focusedNetSession?.wsConnectionId ?? "disconnected";

  const hasKernel = state.kernelReady;
  const hasFocusedNet = Boolean(focusedNetSession);
  const hasFocusedWs = hasFocusedNet && typeof focusedNetSession.wsConnectionId === "string";

  pingButton.disabled = !hasKernel || !pingSession;
  spawnNetButton.disabled = !hasKernel;
  handlesButton.disabled = !hasFocusedNet;
  netStateButton.disabled = !hasKernel;
  httpSendButton.disabled = !hasFocusedNet;
  wsConnectButton.disabled = !hasFocusedNet;
  wsSendButton.disabled = !hasFocusedWs;
  wsRecvButton.disabled = !hasFocusedWs;
  wsCloseButton.disabled = !hasFocusedWs;

  openPingWindowButton.disabled = !hasKernel;
  openNetWindowButton.disabled = !hasKernel;
  resetLayoutButton.disabled = !hasKernel;

  const focused = state.windowModel.getActiveSession();
  artifactNode.textContent = focused ? `${focused.appId}@${focused.channel}` : "unloaded";
}

function renderFocusedSessionPanes() {
  const focused = state.windowModel.getActiveSession();
  if (!focused) {
    windowFocusSummaryNode.textContent = "No session selected.";
    windowIpcOutputNode.textContent = "No IPC data.";
    windowLogOutputNode.textContent = "No session logs.";
    return;
  }

  windowFocusSummaryNode.textContent = `${focused.title} (${focused.appId}) · ${focused.status}${
    focused.instanceId ? ` · ${focused.instanceId}` : ""
  }`;

  windowIpcOutputNode.textContent = safeStringify({
    sessionId: focused.sessionId,
    instanceId: focused.instanceId,
    status: focused.status,
    capabilities: focused.capabilities,
    wsConnectionId: focused.wsConnectionId,
    ipc: focused.ipc,
  });

  if (focused.logEntries.length === 0) {
    windowLogOutputNode.textContent = "No session logs.";
    return;
  }

  windowLogOutputNode.textContent = focused.logEntries.map((entry) => formatSessionLogLine(entry)).join("\n");
  windowLogOutputNode.scrollTop = windowLogOutputNode.scrollHeight;
}

function renderWindowList() {
  windowListNode.textContent = "";
  const sessions = state.windowModel.listSessions();
  if (sessions.length === 0) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "No windows. Open a ping or net session.";
    windowListNode.appendChild(empty);
    return;
  }

  for (const session of sessions) {
    const card = document.createElement("article");
    card.className = "window-card";
    card.dataset.active = String(state.windowModel.activeSessionId === session.sessionId);

    const title = document.createElement("h3");
    title.textContent = `${session.title} (${session.role})`;
    card.appendChild(title);

    const summary = document.createElement("p");
    summary.textContent = `${session.appId} · ${session.status}${
      session.instanceId ? ` · ${session.instanceId}` : ""
    }`;
    card.appendChild(summary);

    const ipc = document.createElement("p");
    const lastEvent = session.ipc.lastEvent ?? session.ipc.lastAction ?? "none";
    ipc.textContent = `IPC: ${lastEvent}${session.ipc.lastError ? ` · ${session.ipc.lastError}` : ""}`;
    card.appendChild(ipc);

    const actions = document.createElement("div");
    actions.className = "actions";

    const focusButton = document.createElement("button");
    focusButton.type = "button";
    focusButton.textContent = "Focus";
    focusButton.disabled = state.windowModel.activeSessionId === session.sessionId;
    focusButton.addEventListener("click", () => {
      state.windowModel.focusSession(session.sessionId);
      renderWindowState();
      scheduleLayoutPersist("focus");
    });
    actions.appendChild(focusButton);

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "warn";
    closeButton.textContent = "Close";
    closeButton.addEventListener("click", () => {
      void closeWindowSession(session.sessionId);
    });
    actions.appendChild(closeButton);

    card.appendChild(actions);
    windowListNode.appendChild(card);
  }
}

function renderWindowState() {
  renderWindowList();
  renderFocusedSessionPanes();
  refreshDerivedSessionState();
}

function showBootError(code, message) {
  setStatus("error", `Boot failed (${code}): ${message}`);
  appendLog("shell", `boot error ${code}: ${message}`, "error");

  state.kernelReady = false;
  state.sharedIpc.enabled = false;
  state.sharedIpc.endpoint = null;
  state.runtimeMode.transport = "postMessage";
  updateRuntimeModeNodes();
  renderWindowState();
}

function settlePendingResponse(envelope) {
  const pending = state.pending.get(envelope.requestId);
  if (!pending) {
    return false;
  }

  clearTimeout(pending.timeoutId);
  state.pending.delete(envelope.requestId);

  const payload = envelope.payload ?? {};
  if (payload.ok) {
    pending.resolve(payload.result);
  } else {
    const error = payload.error ?? {
      code: "E_RESPONSE",
      message: "Kernel returned an unknown error response",
    };
    const rejectError = new Error(`${error.code}: ${error.message}`);
    rejectError.details = error.details ?? null;
    pending.reject(rejectError);
  }
  return true;
}

function trySendEnvelopeViaShared(envelope) {
  if (!state.sharedIpc.enabled || !state.sharedIpc.endpoint) {
    return false;
  }
  if (!isSharedEnvelopeSerializable(envelope)) {
    return false;
  }

  let bytes;
  try {
    bytes = encodeSharedEnvelope(envelope);
  } catch {
    return false;
  }

  const wrote = state.sharedIpc.endpoint.outbound.tryWrite(bytes);
  if (!wrote) {
    return false;
  }

  state.worker?.postMessage({ type: "IPC_SHARED_NOTIFY" });
  return true;
}

function drainSharedInboundEnvelopes() {
  if (!state.sharedIpc.enabled || !state.sharedIpc.endpoint) {
    return;
  }

  const frames = state.sharedIpc.endpoint.inbound.drainFrames();
  for (const frame of frames) {
    try {
      const envelope = assertEnvelope(decodeSharedEnvelopeBytes(frame));
      if (typeof envelope.requestId === "string" && settlePendingResponse(envelope)) {
        continue;
      }
      handleKernelEvent(envelope);
    } catch (error) {
      showBootError("E_PROTOCOL", error.message);
      return;
    }
  }
}

function sendRequest(method, payload, transfer = [], timeoutMs = 8000, options = {}) {
  if (!state.worker) {
    return Promise.reject(new Error("Kernel worker is not initialized"));
  }

  const requestId = nextRequestId("shell");
  const envelope = createEnvelope({
    from: "shell",
    to: "kernel",
    method,
    requestId,
    payload,
  });

  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      state.pending.delete(requestId);
      reject(new Error(`Timeout waiting for kernel response to ${method}`));
    }, timeoutMs);

    state.pending.set(requestId, {
      resolve,
      reject,
      timeoutId,
    });

    const forcePostMessage = options.forcePostMessage === true;
    if (!forcePostMessage && transfer.length === 0 && trySendEnvelopeViaShared(envelope)) {
      return;
    }
    state.worker.postMessage(envelope, transfer);
  });
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    appendLog("shell", "service worker unavailable; continuing without offline cache");
    return null;
  }

  try {
    const swUrl = new URL("../service-worker.js", import.meta.url);
    const registration = await navigator.serviceWorker.register(swUrl, { scope: "/" });
    state.serviceWorkerRegistration = registration;
    appendLog("shell", "service worker registered");

    registration.addEventListener("updatefound", () => {
      appendLog("shell", "service worker update found; activating", "info");
      if (registration.waiting) {
        registration.waiting.postMessage({ type: "SKIP_WAITING" });
      }
    });

    if (registration.waiting) {
      registration.waiting.postMessage({ type: "SKIP_WAITING" });
    }

    void registration.update().catch(() => {
      appendLog("shell", "service worker update check failed", "warn");
    });

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      appendLog("shell", "service worker controller updated");
    });

    return registration;
  } catch (error) {
    appendLog("shell", `service worker registration failed: ${error.message}`, "warn");
    return null;
  }
}

async function warmServiceWorkerCache(cachePlan) {
  if (!("serviceWorker" in navigator)) {
    return;
  }

  const immutableUrls = Array.isArray(cachePlan?.immutableUrls) ? cachePlan.immutableUrls : [];
  const mutableUrls = Array.isArray(cachePlan?.mutableUrls) ? cachePlan.mutableUrls : [];
  const bootUrls = BOOT_CACHE_URLS.map((value) => new URL(value, window.location.origin).toString());

  const registration = state.serviceWorkerRegistration ?? (await navigator.serviceWorker.ready);
  const target = navigator.serviceWorker.controller ?? registration.active ?? registration.waiting;
  if (!target) {
    appendLog("shell", "service worker ready but no active controller for cache warm", "warn");
    return;
  }

  target.postMessage({
    type: "WARM_PACKAGE_CACHE",
    immutableUrls,
    mutableUrls,
    bootUrls,
  });
  appendLog("shell", `requested cache warm (${immutableUrls.length} immutable assets)`);
}

function markSessionIpc(session, patch) {
  if (!session || typeof session.instanceId !== "string" || session.instanceId.length === 0) {
    return;
  }
  state.windowModel.recordIpcByInstance(session.instanceId, patch);
}

async function installPackage(channel, appId) {
  appendLog("shell", `installing ${appId} from ${channel}`);
  const installResult = await sendRequest("kernel.package.install", { channel, appId });

  const packageRef = installResult.packageRef;
  const manifestShort = packageRef.manifestDigest.slice(0, 12);
  const moduleShort = packageRef.moduleDigest.slice(0, 12);
  appendLog(
    "kernel",
    `installed ${installResult.appId}@${installResult.channel} [${manifestShort} / ${moduleShort}]${
      installResult.reusedAll ? " (reused)" : ""
    }`,
  );

  try {
    await warmServiceWorkerCache(installResult.cachePlan);
  } catch (error) {
    appendLog("shell", `cache warm failed: ${error.message}`, "warn");
  }

  return installResult;
}

async function spawnApp(channel, appId) {
  const installResult = await installPackage(channel, appId);
  const spawnResult = await sendRequest("kernel.spawn", { packageRef: installResult.packageRef });
  appendLog("kernel", `spawned ${spawnResult.instanceId} with [${spawnResult.capabilities.join(", ")}]`);
  return {
    install: installResult,
    spawn: spawnResult,
  };
}

async function persistLayoutNow(reason = "update") {
  if (!state.kernelReady || state.isRestoringLayout) {
    return;
  }

  const layoutDoc = state.windowModel.toLayoutDocument();
  try {
    await sendRequest("kernel.fs.write", {
      path: SHELL_LAYOUT_STORAGE_PATH,
      encoding: "utf8",
      data: serializeLayout(layoutDoc),
    });
    appendLog("shell", `layout persisted (${reason})`);
  } catch (error) {
    appendLog("shell", `layout persist failed (${reason}): ${error.message}`, "warn");
  }
}

function scheduleLayoutPersist(reason = "update") {
  if (!state.kernelReady || state.isRestoringLayout) {
    return;
  }
  clearTimeout(state.layoutSaveTimer);
  state.layoutSaveTimer = setTimeout(() => {
    void persistLayoutNow(reason);
  }, LAYOUT_SAVE_DEBOUNCE_MS);
}

async function loadPersistedLayout() {
  const fallbackLayout = createDefaultLayout({
    channel: DEFAULT_CHANNEL,
    pingAppId: DEFAULT_PING_APP_ID,
  });

  let loadedText = "";
  try {
    const readResult = await sendRequest("kernel.fs.read", {
      path: SHELL_LAYOUT_STORAGE_PATH,
      encoding: "utf8",
    });
    loadedText = readResult.data;
  } catch (error) {
    const code = getKernelErrorCode(error);
    if (code !== "E_FS_NOT_FOUND") {
      appendLog("shell", `layout read failed: ${error.message}`, "warn");
    }
  }

  const parsed = parseStoredLayout(loadedText, {
    fallbackLayout,
  });

  state.windowModel.loadLayout(parsed.layout);
  if (parsed.resetReason) {
    appendLog("shell", `layout reset due to corrupt state: ${parsed.resetReason}`, "warn");
    await persistLayoutNow("reset-corrupt");
  }
}

function makeIntentFromSession(session) {
  return {
    sessionId: session.sessionId,
    channel: session.channel,
    appId: session.appId,
    title: session.title,
    role: session.role,
    supportsNet: session.supportsNet,
    restore: session.restore,
  };
}

async function openWindowSession(intent, { sessionId = null, activate = true, persist = true } = {}) {
  if (!state.kernelReady) {
    throw new Error("Kernel is not ready");
  }

  const normalizedIntent = {
    channel: typeof intent.channel === "string" && intent.channel.length > 0 ? intent.channel : DEFAULT_CHANNEL,
    appId: intent.appId,
    title: intent.title ?? intent.appId,
    role: intent.role ?? "custom",
    supportsNet: intent.supportsNet === true,
    restore: intent.restore !== false,
  };

  const session = state.windowModel.openSession(normalizedIntent, {
    sessionId,
    activate,
  });
  renderWindowState();
  if (persist) {
    scheduleLayoutPersist("open");
  }

  try {
    const result = await spawnApp(normalizedIntent.channel, normalizedIntent.appId);
    state.windowModel.attachInstance(session.sessionId, result.spawn.instanceId, {
      capabilities: result.spawn.capabilities,
      status: result.spawn.status,
    });

    markSessionIpc(state.windowModel.getSession(session.sessionId), {
      lastAction: "spawn",
      lastEvent: "spawn.success",
      lastError: null,
      packageRef: result.install.packageRef,
    });

    appendLog("shell", `window opened ${session.sessionId} -> ${result.spawn.instanceId}`);
    renderWindowState();
    if (persist) {
      scheduleLayoutPersist("open-complete");
    }
    return state.windowModel.getSession(session.sessionId);
  } catch (error) {
    state.windowModel.markSessionError(session.sessionId, error.message);
    appendLog("shell", `window open failed (${session.sessionId}): ${error.message}`, "error");
    renderWindowState();
    if (persist) {
      scheduleLayoutPersist("open-error");
    }
    throw error;
  }
}

async function closeWindowSession(sessionId) {
  const session = state.windowModel.getSession(sessionId);
  if (!session) {
    return;
  }

  if (typeof session.instanceId === "string" && session.instanceId.length > 0 && state.kernelReady) {
    try {
      await sendRequest("kernel.stop", {
        instanceId: session.instanceId,
      });
      appendLog("shell", `stopped ${session.instanceId} for ${session.sessionId}`);
    } catch (error) {
      appendLog("shell", `stop failed for ${session.sessionId}: ${error.message}`, "warn");
    }
  }

  state.windowModel.closeSession(sessionId);
  renderWindowState();
  scheduleLayoutPersist("close");
}

async function restoreSessionsFromLayout() {
  state.isRestoringLayout = true;
  const snapshot = state.windowModel.toLayoutDocument();
  const intents = snapshot.sessions.map((session) => makeIntentFromSession(session));
  const preferredActiveSessionId = snapshot.activeSessionId;

  state.windowModel.clearSessions();
  renderWindowState();

  const queue = intents.length > 0 ? intents : createDefaultLayout({
    channel: DEFAULT_CHANNEL,
    pingAppId: DEFAULT_PING_APP_ID,
  }).sessions;

  for (const intent of queue) {
    try {
      await openWindowSession(intent, {
        sessionId: intent.sessionId,
        activate: false,
        persist: false,
      });
    } catch (error) {
      appendLog("shell", `session restore failed for ${intent.appId}: ${error.message}`, "warn");
    }
  }

  if (preferredActiveSessionId && state.windowModel.getSession(preferredActiveSessionId)) {
    state.windowModel.focusSession(preferredActiveSessionId);
  } else {
    const first = state.windowModel.listSessions()[0] ?? null;
    if (first) {
      state.windowModel.focusSession(first.sessionId);
    }
  }

  state.isRestoringLayout = false;
  renderWindowState();
  scheduleLayoutPersist("restore");
}

async function resetLayoutToDefault() {
  if (!state.kernelReady) {
    return;
  }

  state.isRestoringLayout = true;
  const existingSessions = state.windowModel.listSessions();
  for (const session of existingSessions) {
    if (!session.instanceId) {
      continue;
    }
    try {
      await sendRequest("kernel.stop", {
        instanceId: session.instanceId,
      });
    } catch (error) {
      appendLog("shell", `reset stop failed for ${session.instanceId}: ${error.message}`, "warn");
    }
  }

  state.windowModel.loadLayout(
    createDefaultLayout({
      channel: DEFAULT_CHANNEL,
      pingAppId: DEFAULT_PING_APP_ID,
    }),
  );
  state.isRestoringLayout = false;

  await restoreSessionsFromLayout();
  await persistLayoutNow("manual-reset");
  appendLog("shell", "layout reset to default");
}

function requireFocusedNetSession() {
  const focused = state.windowModel.getActiveSession();
  if (!focused) {
    throw new Error("Focus a session first");
  }
  if (!focused.supportsNet) {
    throw new Error("Focused session does not have network capabilities");
  }
  if (!focused.instanceId || focused.status !== "running") {
    throw new Error("Focused net session is not running");
  }
  return focused;
}

function requireFocusedNetConnectionSession() {
  const session = requireFocusedNetSession();
  if (!session.wsConnectionId) {
    throw new Error("Connect a WebSocket for the focused net session first");
  }
  return session;
}

function requirePingSession() {
  const focused = state.windowModel.getActiveSession();
  if (
    focused &&
    focused.role === "ping" &&
    typeof focused.instanceId === "string" &&
    focused.instanceId.length > 0 &&
    focused.status === "running"
  ) {
    return focused;
  }

  const fallback = state.windowModel
    .listSessions()
    .find(
      (session) =>
        session.role === "ping" &&
        typeof session.instanceId === "string" &&
        session.instanceId.length > 0 &&
        session.status === "running",
    );

  if (!fallback) {
    throw new Error("No running ping session is available");
  }
  return fallback;
}

async function spawnNetWindow() {
  if (!state.kernelReady) {
    return;
  }

  const appId = getActiveNetAppId();
  try {
    await openWindowSession({
      channel: DEFAULT_CHANNEL,
      appId,
      title: `Net ${appId}`,
      role: "net",
      supportsNet: true,
      restore: true,
    });
  } catch (error) {
    appendLog("shell", `net app spawn failed: ${error.message}`, "error");
  }
}

async function spawnPingWindow() {
  if (!state.kernelReady) {
    return;
  }
  try {
    await openWindowSession({
      channel: DEFAULT_CHANNEL,
      appId: DEFAULT_PING_APP_ID,
      title: "Ping Demo",
      role: "ping",
      supportsNet: false,
      restore: true,
    });
  } catch (error) {
    appendLog("shell", `ping app spawn failed: ${error.message}`, "error");
  }
}

function applyRuntimeModeFromReady(payload) {
  if (!payload || typeof payload !== "object") {
    updateRuntimeModeNodes();
    return;
  }

  const runtimeMode = payload.runtimeMode;
  if (!runtimeMode || typeof runtimeMode !== "object") {
    updateRuntimeModeNodes();
    return;
  }

  if (runtimeMode.requested === "performance" || runtimeMode.requested === "baseline") {
    state.runtimeMode.requested = runtimeMode.requested;
  }
  if (runtimeMode.selected === "performance" || runtimeMode.selected === "baseline") {
    state.runtimeMode.selected = runtimeMode.selected;
  }
  if (runtimeMode.transport === "shared-memory" || runtimeMode.transport === "postMessage") {
    state.runtimeMode.transport = runtimeMode.transport;
  }
  if (typeof runtimeMode.reason === "string") {
    state.runtimeMode.reason = runtimeMode.reason;
  }
  if (typeof runtimeMode.crossOriginIsolated === "boolean") {
    state.runtimeMode.crossOriginIsolated = runtimeMode.crossOriginIsolated;
  }

  updateRuntimeModeNodes();
}

async function maybeEnableSharedIpcTransport() {
  if (state.runtimeMode.selected !== "performance") {
    return false;
  }
  if (state.sharedIpc.enabled) {
    return true;
  }
  if (!state.runtimeMode.crossOriginIsolated) {
    appendLog("shell", "performance mode requested but crossOriginIsolated is false; using postMessage fallback", "warn");
    return false;
  }

  let bootstrap;
  let endpoint;
  try {
    bootstrap = createSharedIpcBootstrap();
    endpoint = createSharedIpcEndpoint(bootstrap, "shell");
  } catch (error) {
    appendLog("shell", `shared IPC bootstrap unavailable: ${error.message}`, "warn");
    return false;
  }

  try {
    const result = await sendRequest(
      "worker.ipc.shared.init",
      {
        bootstrap,
      },
      [],
      8000,
      {
        forcePostMessage: true,
      },
    );

    if (!result?.enabled) {
      appendLog("shell", "shared IPC init declined by worker; using postMessage fallback", "warn");
      return false;
    }

    state.sharedIpc.endpoint = endpoint;
    state.sharedIpc.enabled = true;
    state.runtimeMode.transport = "shared-memory";
    applyRuntimeModeFromReady({
      runtimeMode: result.runtimeMode,
    });
    updateRuntimeModeNodes();
    appendLog("shell", "shared-memory IPC fast path enabled");
    drainSharedInboundEnvelopes();
    return true;
  } catch (error) {
    appendLog("shell", `shared IPC init failed: ${error.message}`, "warn");
    return false;
  }
}

async function handleWorkerReady(payload) {
  appendLog("kernel", `worker.ready (${payload.bootSessionId})`);
  applyRuntimeModeFromReady(payload);

  await sendRequest("worker.ack", { shell: "shell-ui" });
  appendLog("shell", "worker acked");
  await maybeEnableSharedIpcTransport();

  state.kernelReady = true;
  renderWindowState();

  setStatus("ready", "Kernel ready. Restoring shell layout...");
  artifactNode.textContent = "restoring";

  await loadPersistedLayout();
  await restoreSessionsFromLayout();

  const active = state.windowModel.getActiveSession();
  if (active) {
    setStatus("ready", `Kernel ready. Active: ${active.title}`);
  } else {
    setStatus("ready", "Kernel ready. No active sessions.");
  }

  renderInspect("Kernel Boot", {
    runtimeMode: state.runtimeMode,
    sessions: state.windowModel.toLayoutDocument().sessions,
  });
}

function handleKernelEvent(envelope) {
  switch (envelope.method) {
    case "worker.ready":
      handleWorkerReady(envelope.payload).catch((error) => {
        showBootError("E_BOOT_SEQUENCE", error.message);
      });
      break;
    case "worker.error":
      showBootError(envelope.payload?.code ?? "E_BOOT", envelope.payload?.message ?? "Unknown boot error");
      break;
    case "app.lifecycle": {
      const instanceId = envelope.payload?.instanceId;
      const status = envelope.payload?.status;
      if (typeof instanceId === "string" && typeof status === "string") {
        state.windowModel.markStatusByInstance(instanceId, status);
      }
      renderWindowState();
      appendLog("kernel", `lifecycle ${instanceId} -> ${status}`);
      break;
    }
    case "log.event": {
      const payload = envelope.payload ?? {};
      appendLog(payload.instanceId ?? "app", payload.message ?? "log event", payload.level ?? "info");
      if (typeof payload.instanceId === "string") {
        state.windowModel.recordLogByInstance(payload.instanceId, {
          timestamp: payload.timestamp,
          source: payload.instanceId,
          level: payload.level,
          message: payload.message,
        });
      }
      renderWindowState();
      break;
    }
    case "runtime.package":
      appendLog(
        "package",
        `${envelope.payload?.event ?? "event"}${envelope.payload?.code ? ` (${envelope.payload.code})` : ""}`,
        envelope.payload?.code ? "warn" : "info",
      );
      break;
    case "runtime.net": {
      const payload = envelope.payload ?? {};
      appendLog("net", summarizeNetEvent(payload), payload.code ? "warn" : "info");

      if (typeof payload.instanceId === "string") {
        state.windowModel.recordIpcByInstance(payload.instanceId, {
          lastAction: payload.event,
          lastEvent: payload.event,
          lastError: payload.code ? `${payload.code}: ${payload.message ?? "network error"}` : null,
          lastConnectionId: payload.connectionId ?? null,
          lastQueueDepth: payload.queueDepth ?? null,
        });

        if (payload.event === "ws.close" && typeof payload.connectionId === "string") {
          const session = state.windowModel.getSessionByInstance(payload.instanceId);
          if (session && session.wsConnectionId === payload.connectionId) {
            state.windowModel.setSessionWsConnection(session.sessionId, null);
          }
        }
      }

      renderWindowState();
      break;
    }
    default:
      appendLog("kernel", `event ${envelope.method}`);
      break;
  }
}

function initializeWorker() {
  state.sharedIpc.enabled = false;
  state.sharedIpc.endpoint = null;
  state.runtimeMode.transport = "postMessage";
  updateRuntimeModeNodes();

  const workerUrl = new URL("../worker/kernel.worker.js", import.meta.url);
  const currentParams = new URL(window.location.href).searchParams;
  if (currentParams.get("failBoot") === "1") {
    workerUrl.searchParams.set("failBoot", "1");
  }
  if (state.runtimeMode.requested === "performance") {
    workerUrl.searchParams.set("mode", "performance");
  }

  state.worker = new Worker(workerUrl, { type: "module" });
  workerCountNode.textContent = "1";

  state.worker.onmessage = (event) => {
    if (event.data && typeof event.data === "object" && event.data.type === "IPC_SHARED_NOTIFY") {
      drainSharedInboundEnvelopes();
      return;
    }

    try {
      const envelope = assertEnvelope(event.data);
      if (typeof envelope.requestId === "string" && settlePendingResponse(envelope)) {
        return;
      }
      handleKernelEvent(envelope);
    } catch (error) {
      showBootError("E_PROTOCOL", error.message);
    }
  };

  state.worker.onmessageerror = () => {
    showBootError("E_MESSAGE", "Failed to deserialize worker message");
  };

  state.worker.onerror = (event) => {
    showBootError("E_WORKER", event.message || "Uncaught worker error");
  };
}

pingButton.addEventListener("click", async () => {
  if (!state.kernelReady) {
    return;
  }

  let session;
  try {
    session = requirePingSession();
  } catch (error) {
    appendLog("shell", error.message, "warn");
    return;
  }

  state.pingCount += 1;
  const message = `ping-${state.pingCount}`;
  try {
    const response = await sendRequest("kernel.app.ping", {
      instanceId: session.instanceId,
      message,
    });

    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ping",
      lastEvent: "pong",
      lastError: null,
      lastMessage: response.reply,
      pingCount: (session.ipc.pingCount ?? 0) + 1,
    });

    appendLog("shell", `${message} -> ${response.reply}`);
    renderInspect("Ping Result", response);
    renderWindowState();
  } catch (error) {
    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ping",
      lastError: error.message,
    });
    appendLog("shell", `ping failed: ${error.message}`, "error");
    renderWindowState();
  }
});

spawnNetButton.addEventListener("click", () => {
  void spawnNetWindow();
});

openPingWindowButton.addEventListener("click", () => {
  void spawnPingWindow();
});

openNetWindowButton.addEventListener("click", () => {
  void spawnNetWindow();
});

resetLayoutButton.addEventListener("click", () => {
  void resetLayoutToDefault();
});

handlesButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetSession();
    const handles = await sendRequest("kernel.handles.list", {
      instanceId: session.instanceId,
    });
    renderInspect("Net Handles", handles);
    appendLog("shell", `listed ${handles.handles.length} handles for ${handles.ownerId}`);
  } catch (error) {
    if (session && session.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "handles.list",
        lastError: error.message,
      });
    }
    appendLog("shell", `handles list failed: ${error.message}`, "error");
  }
  renderWindowState();
});

netStateButton.addEventListener("click", async () => {
  try {
    const netState = await sendRequest("kernel.net.state", {});
    renderInspect("Network State", netState);
    appendLog(
      "shell",
      `network usage: sockets=${netState.usage.activeSockets}, httpInFlight=${netState.usage.activeHttpRequests}`,
    );
  } catch (error) {
    appendLog("shell", `network state failed: ${error.message}`, "error");
  }
});

httpSendButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetSession();
    const method = httpMethodInput.value;
    const timeoutMs = parseIntField(httpTimeoutInput, 3500);
    const payload = {
      instanceId: session.instanceId,
      url: httpUrlInput.value.trim(),
      method,
      headers: {},
      responseEncoding: "utf8",
      timeoutMs,
    };

    const headerName = httpHeaderNameInput.value.trim().toLowerCase();
    const headerValue = httpHeaderValueInput.value;
    if (headerName.length > 0) {
      payload.headers[headerName] = headerValue;
    }

    const bodyText = httpBodyInput.value;
    if (bodyText.length > 0 && method !== "GET") {
      payload.body = bodyText;
      payload.bodyEncoding = "utf8";
      if (!payload.headers["content-type"]) {
        payload.headers["content-type"] = "application/json";
      }
    }

    const localTimeout = Math.max(8000, timeoutMs + 2500);
    const response = await sendRequest("kernel.net.http.request", payload, [], localTimeout);

    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "http.request",
      lastEvent: `http.${response.status}`,
      lastError: null,
      lastHttpStatus: response.status,
      lastHttpBytes: response.body?.byteLength ?? 0,
    });

    renderInspect("HTTP Response", response);
    appendLog("shell", `http ${response.status} (${response.body?.byteLength ?? 0} bytes)`);
  } catch (error) {
    if (session?.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "http.request",
        lastError: error.message,
      });
    }
    appendLog("shell", `http request failed: ${error.message}`, "error");
  }
  renderWindowState();
});

wsConnectButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetSession();
    const timeoutMs = parseIntField(wsTimeoutInput, 3500);
    const protocols = parseProtocols(wsProtocolsInput.value);

    const payload = {
      instanceId: session.instanceId,
      url: wsUrlInput.value.trim(),
      timeoutMs,
    };
    if (protocols.length > 0) {
      payload.protocols = protocols;
    }

    const response = await sendRequest("kernel.net.ws.connect", payload, [], Math.max(8000, timeoutMs + 2500));
    state.windowModel.setSessionWsConnection(session.sessionId, response.connectionId);
    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ws.connect",
      lastEvent: "ws.connect.success",
      lastError: null,
      lastConnectionId: response.connectionId,
    });

    renderInspect("WS Connect", response);
    appendLog("shell", `ws connected: ${response.connectionId}`);
  } catch (error) {
    if (session?.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "ws.connect",
        lastError: error.message,
      });
    }
    appendLog("shell", `ws connect failed: ${error.message}`, "error");
    if (error && typeof error === "object" && error.details) {
      renderInspect("WS Connect Error", {
        message: error.message,
        details: error.details,
      });
    }
  }
  renderWindowState();
});

wsSendButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetConnectionSession();
    const payload = {
      instanceId: session.instanceId,
      connectionId: session.wsConnectionId,
      data: wsMessageInput.value,
      encoding: "utf8",
    };

    const response = await sendRequest("kernel.net.ws.send", payload);
    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ws.send",
      lastEvent: "ws.send",
      lastError: null,
      lastSentBytes: response.sent.byteLength,
    });

    renderInspect("WS Send", response);
    appendLog("shell", `ws send bytes=${response.sent.byteLength}`);
  } catch (error) {
    if (session?.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "ws.send",
        lastError: error.message,
      });
    }
    appendLog("shell", `ws send failed: ${error.message}`, "error");
  }
  renderWindowState();
});

wsRecvButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetConnectionSession();
    const payload = {
      instanceId: session.instanceId,
      connectionId: session.wsConnectionId,
    };

    const response = await sendRequest("kernel.net.ws.recv", payload);
    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ws.recv",
      lastEvent: response.message ? `ws.recv.${response.message.kind}` : "ws.recv.empty",
      lastError: null,
      lastQueueDepth: response.queueDepth,
    });

    renderInspect("WS Recv", response);

    if (!response.message) {
      appendLog("shell", `ws recv: no message (queue=${response.queueDepth})`);
      renderWindowState();
      return;
    }

    if (response.message.kind === "text") {
      appendLog("shell", `ws recv text: ${response.message.data}`);
    } else {
      appendLog("shell", `ws recv binary: ${response.message.byteLength} bytes`);
    }
  } catch (error) {
    if (session?.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "ws.recv",
        lastError: error.message,
      });
    }
    appendLog("shell", `ws recv failed: ${error.message}`, "error");
  }
  renderWindowState();
});

wsCloseButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetConnectionSession();
    const payload = {
      instanceId: session.instanceId,
      connectionId: session.wsConnectionId,
      code: 1000,
      reason: "shell-close",
    };

    const response = await sendRequest("kernel.net.ws.close", payload);
    state.windowModel.setSessionWsConnection(session.sessionId, null);
    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ws.close",
      lastEvent: "ws.close",
      lastError: null,
    });

    renderInspect("WS Close", response);
    appendLog("shell", "ws closed");
  } catch (error) {
    if (session?.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "ws.close",
        lastError: error.message,
      });
    }
    appendLog("shell", `ws close failed: ${error.message}`, "error");
  }
  renderWindowState();
});

setStatus("booting", "Booting kernel worker...");
appendLog("shell", "starting boot");
netAppIdInput.value = DEFAULT_NET_DEBUG_APP_ID;
updateRuntimeModeNodes();
renderWindowState();

void registerServiceWorker();
initializeWorker();
