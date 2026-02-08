import { assertEnvelope, createEnvelope, nextRequestId } from "../shared/ipc.js";

const statusNode = document.getElementById("status");
const workerCountNode = document.getElementById("worker-count");
const instanceNode = document.getElementById("instance-state");
const artifactNode = document.getElementById("artifact-state");
const pingButton = document.getElementById("ping-btn");
const consoleNode = document.getElementById("console");

const state = {
  worker: null,
  bootCompleted: false,
  instanceId: null,
  pending: new Map(),
  pingCount: 0,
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

function showBootError(code, message) {
  setStatus("error", `Boot failed (${code}): ${message}`);
  pingButton.disabled = true;
  appendLog("shell", `boot error ${code}: ${message}`, "error");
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
    pending.reject(new Error(`${error.code}: ${error.message}`));
  }
  return true;
}

function sendRequest(method, payload, transfer = []) {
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
    }, 5000);

    state.pending.set(requestId, {
      resolve,
      reject,
      timeoutId,
    });

    state.worker.postMessage(envelope, transfer);
  });
}

async function loadDemoArtifact() {
  artifactNode.textContent = "loading";
  appendLog("shell", "loading demo artifact");

  const [manifestResponse, wasmResponse] = await Promise.all([
    fetch("./apps/demo-app.manifest.json", { cache: "no-store" }),
    fetch("./apps/demo-app.wasm", { cache: "no-store" }),
  ]);

  if (!manifestResponse.ok) {
    throw new Error(`Failed to load demo manifest (${manifestResponse.status})`);
  }
  if (!wasmResponse.ok) {
    throw new Error(`Failed to load demo Wasm (${wasmResponse.status})`);
  }

  const manifest = await manifestResponse.json();
  const wasmBytes = await wasmResponse.arrayBuffer();
  artifactNode.textContent = `${manifest.id} (${wasmBytes.byteLength} bytes)`;
  return { manifest, wasmBytes };
}

async function handleWorkerReady(payload) {
  appendLog("kernel", `worker.ready (${payload.bootSessionId})`);
  await sendRequest("worker.ack", { shell: "shell-ui" });
  appendLog("shell", "worker acked");

  const artifact = await loadDemoArtifact();
  const spawnResult = await sendRequest("kernel.spawn", artifact, [artifact.wasmBytes]);

  state.bootCompleted = true;
  state.instanceId = spawnResult.instanceId;
  instanceNode.textContent = `${spawnResult.instanceId} (${spawnResult.status})`;
  pingButton.disabled = false;
  setStatus("ready", `Kernel ready. Spawned ${spawnResult.instanceId}`);
  appendLog("kernel", `spawned ${spawnResult.instanceId} with [${spawnResult.capabilities.join(", ")}]`);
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
    case "app.lifecycle":
      instanceNode.textContent = `${envelope.payload.instanceId} (${envelope.payload.status})`;
      appendLog("kernel", `lifecycle ${envelope.payload.instanceId} -> ${envelope.payload.status}`);
      break;
    case "log.event":
      appendLog(
        envelope.payload.instanceId ?? "app",
        envelope.payload.message ?? "log event",
        envelope.payload.level ?? "info",
      );
      break;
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
  if (!state.bootCompleted || !state.instanceId) {
    return;
  }

  state.pingCount += 1;
  const message = `ping-${state.pingCount}`;
  try {
    const response = await sendRequest("kernel.app.ping", {
      instanceId: state.instanceId,
      message,
    });
    appendLog("shell", `${message} -> ${response.reply}`);
  } catch (error) {
    appendLog("shell", `ping failed: ${error.message}`, "error");
  }
});

setStatus("booting", "Booting kernel worker...");
appendLog("shell", "starting boot");
initializeWorker();
