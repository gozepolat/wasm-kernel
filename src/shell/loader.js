import { assertEnvelope, createEnvelope, nextRequestId } from "../shared/ipc.js";

const statusNode = document.getElementById("status");
const workerCountNode = document.getElementById("worker-count");
const instanceNode = document.getElementById("instance-state");
const netInstanceNode = document.getElementById("net-instance-state");
const wsStateNode = document.getElementById("ws-state");
const artifactNode = document.getElementById("artifact-state");
const pingButton = document.getElementById("ping-btn");
const spawnNetButton = document.getElementById("spawn-net-btn");
const handlesButton = document.getElementById("handles-btn");
const netStateButton = document.getElementById("net-state-btn");
const httpSendButton = document.getElementById("http-send-btn");
const wsConnectButton = document.getElementById("ws-connect-btn");
const wsSendButton = document.getElementById("ws-send-btn");
const wsRecvButton = document.getElementById("ws-recv-btn");
const wsCloseButton = document.getElementById("ws-close-btn");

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

const consoleNode = document.getElementById("console");
const inspectOutputNode = document.getElementById("inspect-output");

const DEFAULT_CHANNEL = "stable";
const DEFAULT_PING_APP_ID = "demo.ping-logger";
const DEFAULT_NET_DEBUG_APP_ID = "demo.net-debug";
const BOOT_CACHE_URLS = ["/", "/index.html", "/shell/loader.js", "/worker/kernel.worker.js", "/shared/ipc.js"];

const state = {
  worker: null,
  kernelReady: false,
  pingInstanceId: null,
  netInstanceId: null,
  netWsConnectionId: null,
  pending: new Map(),
  pingCount: 0,
  serviceWorkerRegistration: null,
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

function getActiveNetAppId() {
  const appId = netAppIdInput.value.trim();
  if (appId.length > 0) {
    return appId;
  }
  return DEFAULT_NET_DEBUG_APP_ID;
}

function requireNetInstanceId() {
  if (!state.netInstanceId) {
    throw new Error("Spawn a net app instance first");
  }
  return state.netInstanceId;
}

function requireNetWsConnectionId() {
  if (!state.netWsConnectionId) {
    throw new Error("Connect a WebSocket first");
  }
  return state.netWsConnectionId;
}

function updateNetUiState() {
  const hasKernel = state.kernelReady;
  const hasNetInstance = hasKernel && typeof state.netInstanceId === "string";
  const hasWs = hasNetInstance && typeof state.netWsConnectionId === "string";

  pingButton.disabled = !hasKernel || !state.pingInstanceId;
  spawnNetButton.disabled = !hasKernel;
  handlesButton.disabled = !hasNetInstance;
  netStateButton.disabled = !hasKernel;
  httpSendButton.disabled = !hasNetInstance;
  wsConnectButton.disabled = !hasNetInstance;
  wsSendButton.disabled = !hasWs;
  wsRecvButton.disabled = !hasWs;
  wsCloseButton.disabled = !hasWs;

  netInstanceNode.textContent = state.netInstanceId ?? "none";
  wsStateNode.textContent = state.netWsConnectionId ?? "disconnected";
}

function showBootError(code, message) {
  setStatus("error", `Boot failed (${code}): ${message}`);
  appendLog("shell", `boot error ${code}: ${message}`, "error");

  state.kernelReady = false;
  state.pingInstanceId = null;
  state.netInstanceId = null;
  state.netWsConnectionId = null;
  updateNetUiState();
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

function sendRequest(method, payload, transfer = [], timeoutMs = 8000) {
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

async function spawnNetApp() {
  if (!state.kernelReady) {
    return;
  }

  const appId = getActiveNetAppId();
  try {
    if (state.netInstanceId) {
      try {
        await sendRequest("kernel.stop", { instanceId: state.netInstanceId });
      } catch (error) {
        appendLog("shell", `previous net app stop failed: ${error.message}`, "warn");
      }
      state.netInstanceId = null;
      state.netWsConnectionId = null;
      updateNetUiState();
    }

    const result = await spawnApp(DEFAULT_CHANNEL, appId);
    state.netInstanceId = result.spawn.instanceId;
    state.netWsConnectionId = null;
    updateNetUiState();

    renderInspect("Net App Spawn Result", result);
    appendLog("shell", `net app ready: ${state.netInstanceId}`);
  } catch (error) {
    appendLog("shell", `net app spawn failed: ${error.message}`, "error");
  }
}

async function handleWorkerReady(payload) {
  appendLog("kernel", `worker.ready (${payload.bootSessionId})`);
  await sendRequest("worker.ack", { shell: "shell-ui" });
  appendLog("shell", "worker acked");

  state.kernelReady = true;
  state.pingInstanceId = null;
  state.netInstanceId = null;
  state.netWsConnectionId = null;
  updateNetUiState();

  setStatus("ready", "Kernel ready. Installing ping demo app...");
  artifactNode.textContent = "resolving";

  let result = null;
  try {
    result = await spawnApp(DEFAULT_CHANNEL, DEFAULT_PING_APP_ID);
  } catch (error) {
    artifactNode.textContent = "ping app failed";
    instanceNode.textContent = "failed";
    setStatus("ready", "Kernel ready. Ping demo app failed; network debug remains available.");
    appendLog("shell", `ping app auto-spawn failed: ${error.message}`, "warn");
    renderInspect("Ping App Boot Warning", {
      error: error.message,
      tip: "Use 'Spawn Net App' to continue Phase 4 debugging.",
    });
    return;
  }

  state.pingInstanceId = result.spawn.instanceId;

  const packageRef = result.install.packageRef;
  const manifestShort = packageRef.manifestDigest.slice(0, 12);
  const moduleShort = packageRef.moduleDigest.slice(0, 12);
  artifactNode.textContent = `${result.install.appId} (m:${manifestShort} w:${moduleShort})`;

  instanceNode.textContent = `${state.pingInstanceId} (${result.spawn.status})`;
  setStatus("ready", `Kernel ready. Ping app: ${state.pingInstanceId}`);

  updateNetUiState();
  renderInspect("Kernel Boot", {
    pingApp: result.spawn,
    tip: "Spawn demo.net-debug to test Phase 4 HTTP/WS APIs.",
  });
}

function summarizeNetEvent(payload) {
  const eventName = payload?.event ?? "event";
  const code = payload?.code ? ` (${payload.code})` : "";
  const conn = payload?.connectionId ? ` [${payload.connectionId}]` : "";
  return `${eventName}${code}${conn}`;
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

      if (instanceId === state.pingInstanceId) {
        instanceNode.textContent = `${instanceId} (${status})`;
      }

      if (instanceId === state.netInstanceId && status !== "running") {
        state.netInstanceId = null;
        state.netWsConnectionId = null;
        updateNetUiState();
      }

      appendLog("kernel", `lifecycle ${instanceId} -> ${status}`);
      break;
    }
    case "log.event":
      appendLog(
        envelope.payload.instanceId ?? "app",
        envelope.payload.message ?? "log event",
        envelope.payload.level ?? "info",
      );
      break;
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

      if (payload.event === "ws.close" && payload.connectionId === state.netWsConnectionId) {
        state.netWsConnectionId = null;
        updateNetUiState();
      }
      break;
    }
    default:
      appendLog("kernel", `event ${envelope.method}`);
      break;
  }
}

function initializeWorker() {
  const workerUrl = new URL("../worker/kernel.worker.js", import.meta.url);
  const currentParams = new URL(window.location.href).searchParams;
  if (currentParams.get("failBoot") === "1") {
    workerUrl.searchParams.set("failBoot", "1");
  }

  state.worker = new Worker(workerUrl, { type: "module" });
  workerCountNode.textContent = "1";

  state.worker.onmessage = (event) => {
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
  if (!state.kernelReady || !state.pingInstanceId) {
    return;
  }

  state.pingCount += 1;
  const message = `ping-${state.pingCount}`;
  try {
    const response = await sendRequest("kernel.app.ping", {
      instanceId: state.pingInstanceId,
      message,
    });
    appendLog("shell", `${message} -> ${response.reply}`);
    renderInspect("Ping Result", response);
  } catch (error) {
    appendLog("shell", `ping failed: ${error.message}`, "error");
  }
});

spawnNetButton.addEventListener("click", () => {
  void spawnNetApp();
});

handlesButton.addEventListener("click", async () => {
  try {
    const handles = await sendRequest("kernel.handles.list", {
      instanceId: requireNetInstanceId(),
    });
    renderInspect("Net Handles", handles);
    appendLog("shell", `listed ${handles.handles.length} handles for ${handles.ownerId}`);
  } catch (error) {
    appendLog("shell", `handles list failed: ${error.message}`, "error");
  }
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
  try {
    const instanceId = requireNetInstanceId();
    const method = httpMethodInput.value;
    const timeoutMs = parseIntField(httpTimeoutInput, 3500);
    const payload = {
      instanceId,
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

    renderInspect("HTTP Response", response);
    appendLog("shell", `http ${response.status} (${response.body?.byteLength ?? 0} bytes)`);
  } catch (error) {
    appendLog("shell", `http request failed: ${error.message}`, "error");
  }
});

wsConnectButton.addEventListener("click", async () => {
  try {
    const instanceId = requireNetInstanceId();
    const timeoutMs = parseIntField(wsTimeoutInput, 3500);
    const protocols = parseProtocols(wsProtocolsInput.value);

    const payload = {
      instanceId,
      url: wsUrlInput.value.trim(),
      timeoutMs,
    };
    if (protocols.length > 0) {
      payload.protocols = protocols;
    }

    const response = await sendRequest("kernel.net.ws.connect", payload, [], Math.max(8000, timeoutMs + 2500));
    state.netWsConnectionId = response.connectionId;
    updateNetUiState();

    renderInspect("WS Connect", response);
    appendLog("shell", `ws connected: ${response.connectionId}`);
  } catch (error) {
    appendLog("shell", `ws connect failed: ${error.message}`, "error");
    if (error && typeof error === "object" && error.details) {
      renderInspect("WS Connect Error", {
        message: error.message,
        details: error.details,
      });
    }
  }
});

wsSendButton.addEventListener("click", async () => {
  try {
    const payload = {
      instanceId: requireNetInstanceId(),
      connectionId: requireNetWsConnectionId(),
      data: wsMessageInput.value,
      encoding: "utf8",
    };

    const response = await sendRequest("kernel.net.ws.send", payload);
    renderInspect("WS Send", response);
    appendLog("shell", `ws send bytes=${response.sent.byteLength}`);
  } catch (error) {
    appendLog("shell", `ws send failed: ${error.message}`, "error");
  }
});

wsRecvButton.addEventListener("click", async () => {
  try {
    const payload = {
      instanceId: requireNetInstanceId(),
      connectionId: requireNetWsConnectionId(),
    };

    const response = await sendRequest("kernel.net.ws.recv", payload);
    renderInspect("WS Recv", response);

    if (!response.message) {
      appendLog("shell", `ws recv: no message (queue=${response.queueDepth})`);
      return;
    }

    if (response.message.kind === "text") {
      appendLog("shell", `ws recv text: ${response.message.data}`);
    } else {
      appendLog("shell", `ws recv binary: ${response.message.byteLength} bytes`);
    }
  } catch (error) {
    appendLog("shell", `ws recv failed: ${error.message}`, "error");
  }
});

wsCloseButton.addEventListener("click", async () => {
  try {
    const payload = {
      instanceId: requireNetInstanceId(),
      connectionId: requireNetWsConnectionId(),
      code: 1000,
      reason: "shell-close",
    };

    const response = await sendRequest("kernel.net.ws.close", payload);
    state.netWsConnectionId = null;
    updateNetUiState();

    renderInspect("WS Close", response);
    appendLog("shell", "ws closed");
  } catch (error) {
    appendLog("shell", `ws close failed: ${error.message}`, "error");
  }
});

setStatus("booting", "Booting kernel worker...");
appendLog("shell", "starting boot");
updateNetUiState();

netAppIdInput.value = DEFAULT_NET_DEBUG_APP_ID;
void registerServiceWorker();
initializeWorker();
