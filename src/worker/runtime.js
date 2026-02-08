import {
  assertEnvelope,
  createEnvelope,
  isRequestEnvelope,
  makeFailurePayload,
  makeSuccessPayload,
  normalizeError,
} from "../shared/ipc.js";

const DEMO_CAPABILITIES = Object.freeze(["log", "ipc"]);

export class KernelError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "KernelError";
    this.code = code;
    this.details = details;
  }
}

class RequestQueue {
  constructor(handler, maxDepth = 64) {
    this.handler = handler;
    this.maxDepth = maxDepth;
    this.items = [];
    this.running = false;
  }

  async push(item) {
    if (this.items.length >= this.maxDepth) {
      throw new KernelError("E_QUEUE_FULL", "Kernel IPC queue depth exceeded", {
        maxDepth: this.maxDepth,
      });
    }

    return new Promise((resolve, reject) => {
      this.items.push({ item, resolve, reject });
      void this.drain();
    });
  }

  async drain() {
    if (this.running) {
      return;
    }

    this.running = true;
    while (this.items.length > 0) {
      const next = this.items.shift();
      if (!next) {
        break;
      }

      try {
        const result = await this.handler(next.item);
        next.resolve(result);
      } catch (error) {
        next.reject(error);
      }
    }
    this.running = false;
  }
}

function toArrayBuffer(value) {
  if (value instanceof ArrayBuffer) {
    return value;
  }

  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }

  throw new KernelError("E_ARTIFACT", "Expected Wasm bytes to be an ArrayBuffer");
}

function ensureManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new KernelError("E_MANIFEST", "Demo manifest must be an object");
  }

  if (typeof manifest.id !== "string" || manifest.id.length === 0) {
    throw new KernelError("E_MANIFEST", "Demo manifest requires non-empty 'id'");
  }

  if (!Array.isArray(manifest.requiredCapabilities)) {
    throw new KernelError("E_MANIFEST", "Demo manifest requires 'requiredCapabilities' array");
  }

  for (const capability of manifest.requiredCapabilities) {
    if (!DEMO_CAPABILITIES.includes(capability)) {
      throw new KernelError("E_CAPABILITY", `Unsupported capability requested: ${capability}`);
    }
  }

  return manifest;
}

function normalizeKernelError(error) {
  const normalized = normalizeError(error);
  return {
    code: normalized.code,
    message: normalized.message,
    details: normalized.details,
  };
}

export class KernelRuntime {
  constructor({ postMessage, failBoot = false, maxQueueDepth = 64 } = {}) {
    if (typeof postMessage !== "function") {
      throw new TypeError("KernelRuntime requires a postMessage function");
    }

    this.postMessage = postMessage;
    this.failBoot = failBoot;
    this.bootSessionId = `boot-${Date.now()}`;
    this.bootAcknowledged = false;
    this.started = false;
    this.instanceCounter = 1;
    this.instances = new Map();
    this.requestQueue = new RequestQueue((requestEnvelope) => this.processRequest(requestEnvelope), maxQueueDepth);
  }

  start() {
    if (this.started) {
      return;
    }

    this.started = true;
    try {
      if (this.failBoot) {
        throw new KernelError("E_BOOT", "Boot failed due to failBoot flag");
      }

      this.emitEvent("worker.ready", {
        protocol: "phase0.v1",
        bootSessionId: this.bootSessionId,
      });
    } catch (error) {
      this.emitWorkerError(normalizeKernelError(error));
    }
  }

  async handleEnvelope(incomingEnvelope) {
    const envelope = assertEnvelope(incomingEnvelope);
    if (!isRequestEnvelope(envelope)) {
      return null;
    }

    return this.requestQueue.push(envelope);
  }

  reportProtocolError(error) {
    this.emitWorkerError({
      code: "E_PROTOCOL",
      message: `Invalid envelope: ${normalizeError(error).message}`,
      details: null,
    });
  }

  async processRequest(requestEnvelope) {
    try {
      const result = await this.dispatchRequest(requestEnvelope);
      this.emitResponse(requestEnvelope, makeSuccessPayload(result));
      return result;
    } catch (error) {
      const normalized = normalizeKernelError(error);
      this.emitResponse(requestEnvelope, makeFailurePayload(normalized));
      return null;
    }
  }

  async dispatchRequest(requestEnvelope) {
    const { method, payload } = requestEnvelope;

    switch (method) {
      case "worker.ack":
        return this.handleWorkerAck(payload);
      case "kernel.spawn":
        return this.handleSpawn(payload);
      case "kernel.app.ping":
        return this.handlePing(payload);
      case "kernel.app.net.request":
        return this.handleNetRequest(payload);
      case "kernel.instances.list":
        return this.handleListInstances();
      default:
        throw new KernelError("E_METHOD", `Unsupported IPC method: ${method}`);
    }
  }

  handleWorkerAck(payload) {
    this.bootAcknowledged = true;
    const shell = payload && typeof payload.shell === "string" ? payload.shell : "shell";
    return {
      acknowledged: true,
      bootSessionId: this.bootSessionId,
      shell,
    };
  }

  async handleSpawn(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new KernelError("E_SPAWN", "kernel.spawn payload must be an object");
    }

    const manifest = ensureManifest(payload.manifest);
    const wasmBytes = toArrayBuffer(payload.wasmBytes);

    try {
      await WebAssembly.compile(wasmBytes);
    } catch (error) {
      throw new KernelError("E_ARTIFACT", `Invalid Wasm artifact: ${normalizeError(error).message}`);
    }

    const instanceId = `app-${this.instanceCounter}`;
    this.instanceCounter += 1;

    const grantedCapabilities = DEMO_CAPABILITIES.filter((capability) =>
      manifest.requiredCapabilities.includes(capability),
    );

    const instance = {
      id: instanceId,
      appId: manifest.id,
      status: "running",
      capabilities: new Set(grantedCapabilities),
    };
    this.instances.set(instanceId, instance);

    this.emitLifecycle(instanceId, instance.status);
    this.emitLog(instanceId, "info", "demo app spawned", {
      appId: manifest.id,
      capabilities: grantedCapabilities,
    });

    return {
      instanceId,
      appId: manifest.id,
      status: instance.status,
      capabilities: grantedCapabilities,
    };
  }

  handlePing(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new KernelError("E_IPC", "kernel.app.ping payload must be an object");
    }

    const instanceId = payload.instanceId;
    if (typeof instanceId !== "string" || instanceId.length === 0) {
      throw new KernelError("E_IPC", "kernel.app.ping requires a non-empty instanceId");
    }

    const instance = this.instances.get(instanceId);
    if (!instance) {
      throw new KernelError("E_NO_INSTANCE", `Unknown instance id: ${instanceId}`);
    }

    if (instance.status !== "running") {
      throw new KernelError("E_STATE", `Instance ${instanceId} is not running`);
    }

    if (!instance.capabilities.has("ipc")) {
      throw new KernelError("E_CAPABILITY", `Instance ${instanceId} does not have ipc capability`);
    }

    const message = typeof payload.message === "string" ? payload.message : "ping";
    if (instance.capabilities.has("log")) {
      this.emitLog(instanceId, "info", "ping received by demo app", { message });
    }

    return {
      instanceId,
      reply: "pong",
      echo: message,
    };
  }

  handleNetRequest(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new KernelError("E_CAPABILITY", "network request denied: invalid payload");
    }

    const instanceId = payload.instanceId;
    if (typeof instanceId !== "string" || instanceId.length === 0) {
      throw new KernelError("E_CAPABILITY", "network request denied: missing instanceId");
    }

    const instance = this.instances.get(instanceId);
    if (!instance) {
      throw new KernelError("E_NO_INSTANCE", `Unknown instance id: ${instanceId}`);
    }

    if (!instance.capabilities.has("net")) {
      throw new KernelError("E_CAPABILITY", "network request denied: instance lacks net capability");
    }

    return { ok: true };
  }

  handleListInstances() {
    return {
      instances: Array.from(this.instances.values()).map((instance) => ({
        instanceId: instance.id,
        appId: instance.appId,
        status: instance.status,
        capabilities: Array.from(instance.capabilities),
      })),
    };
  }

  emitResponse(requestEnvelope, payload) {
    this.emitEnvelope(
      createEnvelope({
        from: "kernel",
        to: requestEnvelope.from,
        method: "ipc.response",
        requestId: requestEnvelope.requestId,
        payload,
      }),
    );
  }

  emitLifecycle(instanceId, status) {
    this.emitEvent("app.lifecycle", {
      instanceId,
      status,
    });
  }

  emitLog(instanceId, level, message, fields = null) {
    this.emitEvent("log.event", {
      instanceId,
      level,
      message,
      fields,
      timestamp: new Date().toISOString(),
    });
  }

  emitWorkerError(errorPayload) {
    this.emitEvent("worker.error", errorPayload);
  }

  emitEvent(method, payload) {
    this.emitEnvelope(
      createEnvelope({
        from: "kernel",
        to: "shell",
        method,
        requestId: null,
        payload,
      }),
    );
  }

  emitEnvelope(envelope) {
    this.postMessage(envelope);
  }
}
