import {
  assertEnvelope,
  createEnvelope,
  isRequestEnvelope,
  makeFailurePayload,
  makeSuccessPayload,
  normalizeError,
} from "../shared/ipc.js";

const DEMO_CAPABILITIES = Object.freeze(["log", "ipc"]);
const TEXT_ENCODER = new TextEncoder();

const DEFAULT_MAX_MESSAGE_BYTES = 64 * 1024;
const DEFAULT_MAX_IPC_QUEUE_DEPTH = 64;
const DEFAULT_MAX_MEMORY_PAGES = 256;

const HANDLE_RIGHTS = Object.freeze({
  proc: Object.freeze(["spawn", "stop", "list", "inspect", "proxy"]),
  ipc: Object.freeze(["send", "recv", "transfer"]),
  log: Object.freeze(["emit"]),
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function estimateValueBytes(value, seen = new Set()) {
  if (value === null || value === undefined) {
    return 0;
  }

  if (typeof value === "string") {
    return TEXT_ENCODER.encode(value).byteLength;
  }

  if (typeof value === "number" || typeof value === "bigint") {
    return 8;
  }

  if (typeof value === "boolean") {
    return 1;
  }

  if (value instanceof ArrayBuffer) {
    return value.byteLength;
  }

  if (ArrayBuffer.isView(value)) {
    return value.byteLength;
  }

  if (value instanceof Date) {
    return TEXT_ENCODER.encode(value.toISOString()).byteLength;
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new KernelError("E_IPC_SIZE", "Circular arrays are not allowed in IPC payloads");
    }
    seen.add(value);
    let total = 2;
    for (const item of value) {
      total += estimateValueBytes(item, seen);
    }
    seen.delete(value);
    return total;
  }

  if (isPlainObject(value)) {
    if (seen.has(value)) {
      throw new KernelError("E_IPC_SIZE", "Circular objects are not allowed in IPC payloads");
    }
    seen.add(value);
    let total = 2;
    for (const [key, item] of Object.entries(value)) {
      total += TEXT_ENCODER.encode(key).byteLength;
      total += estimateValueBytes(item, seen);
    }
    seen.delete(value);
    return total;
  }

  throw new KernelError("E_IPC_SIZE", `Unsupported IPC payload value type: ${typeof value}`);
}

function ensurePayloadObject(payload, methodName) {
  if (!isPlainObject(payload)) {
    throw new KernelError("E_IPC", `${methodName} payload must be an object`);
  }

  return payload;
}

function ensureNonEmptyString(value, fieldName, code = "E_IPC") {
  if (typeof value !== "string" || value.length === 0) {
    throw new KernelError(code, `${fieldName} must be a non-empty string`);
  }
  return value;
}

function ensureNonNegativeInteger(value, fieldName, code = "E_QUOTA") {
  if (!Number.isInteger(value) || value < 0) {
    throw new KernelError(code, `${fieldName} must be a non-negative integer`);
  }
  return value;
}

function uniqueStrings(values, fieldName, code = "E_IPC") {
  if (!Array.isArray(values)) {
    throw new KernelError(code, `${fieldName} must be an array`);
  }

  const deduped = [];
  const seen = new Set();
  for (const value of values) {
    ensureNonEmptyString(value, `${fieldName} item`, code);
    if (!seen.has(value)) {
      seen.add(value);
      deduped.push(value);
    }
  }
  return deduped;
}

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

class HandleTable {
  constructor() {
    this.nextHandleId = 1;
    this.entries = new Map();
    this.ownerIndex = new Map();
  }

  create({ ownerId, type, rights, transferable = true }) {
    ensureNonEmptyString(ownerId, "ownerId", "E_HANDLE");
    ensureNonEmptyString(type, "type", "E_HANDLE");
    const dedupedRights = uniqueStrings(rights, "rights", "E_HANDLE");
    if (dedupedRights.length === 0) {
      throw new KernelError("E_HANDLE", "Handle rights cannot be empty");
    }

    const handleId = `h-${this.nextHandleId}`;
    this.nextHandleId += 1;

    const entry = {
      handleId,
      ownerId,
      type,
      rights: new Set(dedupedRights),
      transferable,
    };
    this.entries.set(handleId, entry);
    this.addOwnerHandle(ownerId, handleId);
    return entry;
  }

  addOwnerHandle(ownerId, handleId) {
    const ownedHandles = this.ownerIndex.get(ownerId) ?? new Set();
    ownedHandles.add(handleId);
    this.ownerIndex.set(ownerId, ownedHandles);
  }

  removeOwnerHandle(ownerId, handleId) {
    const ownedHandles = this.ownerIndex.get(ownerId);
    if (!ownedHandles) {
      return;
    }

    ownedHandles.delete(handleId);
    if (ownedHandles.size === 0) {
      this.ownerIndex.delete(ownerId);
    }
  }

  get(handleId) {
    return this.entries.get(handleId) ?? null;
  }

  hasRight(ownerId, type, right) {
    const ownedHandles = this.ownerIndex.get(ownerId);
    if (!ownedHandles) {
      return false;
    }

    for (const handleId of ownedHandles) {
      const entry = this.entries.get(handleId);
      if (!entry) {
        continue;
      }
      if (entry.type === type && entry.rights.has(right)) {
        return true;
      }
    }

    return false;
  }

  transfer(handleId, fromOwnerId, toOwnerId) {
    const entry = this.get(handleId);
    if (!entry) {
      throw new KernelError("E_HANDLE", `Unknown handle id: ${handleId}`);
    }

    if (entry.ownerId !== fromOwnerId) {
      throw new KernelError("E_HANDLE_TRANSFER", `Handle ${handleId} is not owned by ${fromOwnerId}`);
    }

    if (!entry.transferable || !entry.rights.has("transfer")) {
      throw new KernelError("E_HANDLE_TRANSFER", `Handle ${handleId} cannot be transferred`);
    }

    this.removeOwnerHandle(fromOwnerId, handleId);
    this.addOwnerHandle(toOwnerId, handleId);
    entry.ownerId = toOwnerId;
    return entry;
  }

  listForOwner(ownerId) {
    const handleIds = Array.from(this.ownerIndex.get(ownerId) ?? []);
    handleIds.sort((a, b) => a.localeCompare(b));
    return handleIds
      .map((handleId) => this.describe(handleId))
      .filter((entry) => entry !== null);
  }

  revokeOwner(ownerId) {
    const ownedHandles = Array.from(this.ownerIndex.get(ownerId) ?? []);
    this.ownerIndex.delete(ownerId);
    const revoked = [];
    for (const handleId of ownedHandles) {
      const entry = this.entries.get(handleId);
      if (!entry) {
        continue;
      }
      this.entries.delete(handleId);
      revoked.push(this.toPublicEntry(entry));
    }
    return revoked;
  }

  describe(handleId) {
    const entry = this.entries.get(handleId);
    if (!entry) {
      return null;
    }
    return this.toPublicEntry(entry);
  }

  toPublicEntry(entry) {
    return {
      handleId: entry.handleId,
      ownerId: entry.ownerId,
      type: entry.type,
      rights: Array.from(entry.rights).sort(),
      transferable: entry.transferable,
    };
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
  if (!isPlainObject(manifest)) {
    throw new KernelError("E_MANIFEST", "Demo manifest must be an object");
  }

  if (typeof manifest.id !== "string" || manifest.id.length === 0) {
    throw new KernelError("E_MANIFEST", "Demo manifest requires non-empty 'id'");
  }

  if (!Array.isArray(manifest.requiredCapabilities)) {
    throw new KernelError("E_MANIFEST", "Demo manifest requires 'requiredCapabilities' array");
  }

  const requiredCapabilities = uniqueStrings(manifest.requiredCapabilities, "requiredCapabilities", "E_MANIFEST");
  for (const capability of requiredCapabilities) {
    if (!DEMO_CAPABILITIES.includes(capability)) {
      throw new KernelError("E_CAPABILITY", `Unsupported capability requested: ${capability}`);
    }
  }

  return {
    ...manifest,
    requiredCapabilities,
  };
}

function resolveRequestedMemoryPages(payload, manifest) {
  if ("memoryPages" in payload) {
    return ensureNonNegativeInteger(payload.memoryPages, "kernel.spawn memoryPages", "E_SPAWN");
  }

  if ("memoryPages" in manifest) {
    return ensureNonNegativeInteger(manifest.memoryPages, "manifest memoryPages", "E_MANIFEST");
  }

  return 0;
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
  constructor({
    postMessage,
    failBoot = false,
    maxQueueDepth = 64,
    maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES,
    maxIpcQueueDepth = DEFAULT_MAX_IPC_QUEUE_DEPTH,
    maxMemoryPages = DEFAULT_MAX_MEMORY_PAGES,
  } = {}) {
    if (typeof postMessage !== "function") {
      throw new TypeError("KernelRuntime requires a postMessage function");
    }

    this.maxMessageBytes = ensureNonNegativeInteger(maxMessageBytes, "maxMessageBytes", "E_QUOTA");
    this.maxIpcQueueDepth = ensureNonNegativeInteger(maxIpcQueueDepth, "maxIpcQueueDepth", "E_QUOTA");
    this.maxMemoryPages = ensureNonNegativeInteger(maxMemoryPages, "maxMemoryPages", "E_QUOTA");
    this.maxRequestQueueDepth = ensureNonNegativeInteger(maxQueueDepth, "maxQueueDepth", "E_QUOTA");

    this.postMessage = postMessage;
    this.failBoot = failBoot;
    this.bootSessionId = `boot-${Date.now()}`;
    this.bootAcknowledged = false;
    this.started = false;
    this.instanceCounter = 1;
    this.messageCounter = 1;
    this.instances = new Map();
    this.shellState = {
      id: "shell",
      status: "running",
      mailbox: [],
    };
    this.handleTable = new HandleTable();
    this.handleTable.create({
      ownerId: "shell",
      type: "proc",
      rights: HANDLE_RIGHTS.proc,
      transferable: false,
    });
    this.handleTable.create({
      ownerId: "shell",
      type: "ipc",
      rights: HANDLE_RIGHTS.ipc,
      transferable: false,
    });
    this.requestQueue = new RequestQueue(
      (requestEnvelope) => this.processRequest(requestEnvelope),
      this.maxRequestQueueDepth,
    );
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

    try {
      this.assertMessageWithinQuota(envelope, "request envelope");
      return await this.requestQueue.push(envelope);
    } catch (error) {
      const normalized = normalizeKernelError(error);
      this.emitResponse(envelope, makeFailurePayload(normalized));
      return null;
    }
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
    const { method, payload, from } = requestEnvelope;
    this.assertBootSequence(method);

    switch (method) {
      case "worker.ack":
        return this.handleWorkerAck(payload, from);
      case "kernel.spawn":
        this.assertPrincipalRight(from, "proc", "spawn", method);
        return this.handleSpawn(payload);
      case "kernel.stop":
        this.assertPrincipalRight(from, "proc", "stop", method);
        return this.handleStop(payload);
      case "kernel.app.ping":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handlePing(payload);
      case "kernel.app.net.request":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleNetRequest(payload);
      case "kernel.instances.list":
        this.assertPrincipalRight(from, "proc", "list", method);
        return this.handleListInstances();
      case "kernel.handles.list":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleListHandles(payload);
      case "kernel.ipc.send":
        return this.handleIpcSend(payload, from);
      case "kernel.ipc.recv":
        return this.handleIpcRecv(payload, from);
      default:
        throw new KernelError("E_METHOD", `Unsupported IPC method: ${method}`);
    }
  }

  handleWorkerAck(payload, from) {
    if (from !== "shell") {
      throw new KernelError("E_AUTH", "worker.ack is only accepted from shell principal");
    }

    this.bootAcknowledged = true;
    const shell = payload && typeof payload.shell === "string" ? payload.shell : "shell";
    return {
      acknowledged: true,
      bootSessionId: this.bootSessionId,
      shell,
    };
  }

  async handleSpawn(payload) {
    if (!isPlainObject(payload)) {
      throw new KernelError("E_SPAWN", "kernel.spawn payload must be an object");
    }

    const manifest = ensureManifest(payload.manifest);
    const wasmBytes = toArrayBuffer(payload.wasmBytes);
    const memoryPages = resolveRequestedMemoryPages(payload, manifest);

    const usedMemoryPages = this.getUsedMemoryPages();
    if (usedMemoryPages + memoryPages > this.maxMemoryPages) {
      throw new KernelError("E_QUOTA_MEMORY", "kernel.spawn exceeds configured memory page quota", {
        requestedPages: memoryPages,
        usedPages: usedMemoryPages,
        maxMemoryPages: this.maxMemoryPages,
      });
    }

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
      memoryPages,
      mailbox: [],
      createdAt: new Date().toISOString(),
    };
    this.instances.set(instanceId, instance);

    if (grantedCapabilities.includes("log")) {
      this.handleTable.create({
        ownerId: instanceId,
        type: "log",
        rights: HANDLE_RIGHTS.log,
        transferable: false,
      });
    }
    if (grantedCapabilities.includes("ipc")) {
      this.handleTable.create({
        ownerId: instanceId,
        type: "ipc",
        rights: HANDLE_RIGHTS.ipc,
        transferable: true,
      });
    }

    this.emitLifecycle(instanceId, instance.status);
    this.emitLog(instanceId, "info", "demo app spawned", {
      appId: manifest.id,
      capabilities: grantedCapabilities,
      memoryPages,
    });

    return {
      instanceId,
      appId: manifest.id,
      status: instance.status,
      capabilities: grantedCapabilities,
      memoryPages,
      handles: this.handleTable.listForOwner(instanceId),
    };
  }

  handlePing(payload) {
    if (!isPlainObject(payload)) {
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

    this.assertPrincipalRight(instanceId, "ipc", "recv", "kernel.app.ping");
    this.assertPrincipalRight(instanceId, "ipc", "send", "kernel.app.ping");

    const message = typeof payload.message === "string" ? payload.message : "ping";
    if (this.hasPrincipalRight(instanceId, "log", "emit")) {
      this.emitLog(instanceId, "info", "ping received by demo app", { message });
    }

    return {
      instanceId,
      reply: "pong",
      echo: message,
    };
  }

  handleNetRequest(payload) {
    if (!isPlainObject(payload)) {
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

    if (!this.hasPrincipalRight(instanceId, "net", "request")) {
      throw new KernelError("E_CAPABILITY", "network request denied: instance lacks net capability");
    }

    return { ok: true };
  }

  handleStop(payload) {
    if (!isPlainObject(payload)) {
      throw new KernelError("E_STOP", "kernel.stop payload must be an object");
    }

    const instanceId = ensureNonEmptyString(payload.instanceId, "kernel.stop instanceId", "E_STOP");
    const instance = this.instances.get(instanceId);
    if (!instance) {
      throw new KernelError("E_NO_INSTANCE", `Unknown instance id: ${instanceId}`);
    }

    if (instance.status !== "running") {
      throw new KernelError("E_STATE", `Instance ${instanceId} is already ${instance.status}`);
    }

    instance.status = "stopped";
    instance.stoppedAt = new Date().toISOString();
    instance.mailbox = [];

    const revokedHandles = this.handleTable.revokeOwner(instanceId);
    this.emitLifecycle(instanceId, instance.status);

    return {
      instanceId,
      status: instance.status,
      revokedHandleCount: revokedHandles.length,
    };
  }

  handleListInstances() {
    const instances = Array.from(this.instances.values())
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((instance) => ({
        instanceId: instance.id,
        appId: instance.appId,
        status: instance.status,
        capabilities: Array.from(instance.capabilities),
        memoryPages: instance.memoryPages,
        inboxDepth: instance.mailbox.length,
        handleCount: this.handleTable.listForOwner(instance.id).length,
      }));

    return {
      instances,
      quotas: {
        maxRequestQueueDepth: this.maxRequestQueueDepth,
        maxMessageBytes: this.maxMessageBytes,
        maxIpcQueueDepth: this.maxIpcQueueDepth,
        maxMemoryPages: this.maxMemoryPages,
      },
      usage: {
        runningInstanceCount: instances.filter((instance) => instance.status === "running").length,
        usedMemoryPages: this.getUsedMemoryPages(),
      },
    };
  }

  handleListHandles(payload) {
    const target = payload?.instanceId ?? "shell";
    ensureNonEmptyString(target, "kernel.handles.list instanceId", "E_HANDLE");

    if (!this.getPrincipal(target)) {
      throw new KernelError("E_NO_PRINCIPAL", `Unknown principal: ${target}`);
    }

    return {
      ownerId: target,
      handles: this.handleTable.listForOwner(target),
    };
  }

  handleIpcSend(payload, callerId) {
    const request = ensurePayloadObject(payload, "kernel.ipc.send");
    const from = ensureNonEmptyString(request.from, "kernel.ipc.send from");
    const to = ensureNonEmptyString(request.to, "kernel.ipc.send to");

    if (callerId !== from) {
      this.assertPrincipalRight(callerId, "proc", "proxy", "kernel.ipc.send");
    }

    const sender = this.requirePrincipal(from, "kernel.ipc.send");
    const receiver = this.requirePrincipal(to, "kernel.ipc.send");
    this.assertPrincipalRunning(sender, "kernel.ipc.send");
    this.assertPrincipalRunning(receiver, "kernel.ipc.send");
    this.assertPrincipalRight(from, "ipc", "send", "kernel.ipc.send");
    this.assertPrincipalRight(to, "ipc", "recv", "kernel.ipc.send");

    if (receiver.mailbox.length >= this.maxIpcQueueDepth) {
      throw new KernelError("E_QUEUE_FULL", "Destination IPC queue depth exceeded", {
        destination: to,
        maxQueueDepth: this.maxIpcQueueDepth,
      });
    }

    const rawTransferHandles = request.transferHandles ?? [];
    if (!Array.isArray(rawTransferHandles)) {
      throw new KernelError("E_IPC", "kernel.ipc.send transferHandles must be an array");
    }
    const transferHandles = uniqueStrings(rawTransferHandles, "kernel.ipc.send transferHandles");
    if (transferHandles.length !== rawTransferHandles.length) {
      throw new KernelError("E_HANDLE_TRANSFER", "kernel.ipc.send transferHandles contains duplicates");
    }
    if (transferHandles.length > 0) {
      this.assertPrincipalRight(from, "ipc", "transfer", "kernel.ipc.send");
    }

    for (const handleId of transferHandles) {
      const entry = this.handleTable.get(handleId);
      if (!entry) {
        throw new KernelError("E_HANDLE_TRANSFER", `Unknown transfer handle id: ${handleId}`);
      }
      if (entry.ownerId !== from) {
        throw new KernelError("E_HANDLE_TRANSFER", `Transfer handle ${handleId} is not owned by ${from}`);
      }
      if (!entry.transferable || !entry.rights.has("transfer")) {
        throw new KernelError("E_HANDLE_TRANSFER", `Transfer handle ${handleId} is not transferable`);
      }
    }

    const messageId = `msg-${this.messageCounter}`;
    this.messageCounter += 1;

    const message = {
      messageId,
      from,
      to,
      payload: "message" in request ? request.message : null,
      transferHandles,
      timestamp: new Date().toISOString(),
    };

    this.assertMessageWithinQuota(message, "ipc message");

    for (const handleId of transferHandles) {
      this.handleTable.transfer(handleId, from, to);
    }

    receiver.mailbox.push(message);
    return {
      messageId,
      queueDepth: receiver.mailbox.length,
      transferredHandleCount: transferHandles.length,
    };
  }

  handleIpcRecv(payload, callerId) {
    const request = isPlainObject(payload) ? payload : {};
    const endpointId = ensureNonEmptyString(request.endpointId ?? callerId, "kernel.ipc.recv endpointId");

    if (callerId !== endpointId) {
      this.assertPrincipalRight(callerId, "proc", "proxy", "kernel.ipc.recv");
    }

    const receiver = this.requirePrincipal(endpointId, "kernel.ipc.recv");
    this.assertPrincipalRunning(receiver, "kernel.ipc.recv");
    this.assertPrincipalRight(endpointId, "ipc", "recv", "kernel.ipc.recv");

    const message = receiver.mailbox.shift();
    if (!message) {
      return {
        message: null,
        queueDepth: 0,
      };
    }

    const handles = message.transferHandles
      .map((handleId) => this.handleTable.describe(handleId))
      .filter((entry) => entry !== null);

    return {
      message: {
        messageId: message.messageId,
        from: message.from,
        to: message.to,
        payload: message.payload,
        handles,
        timestamp: message.timestamp,
      },
      queueDepth: receiver.mailbox.length,
    };
  }

  getPrincipal(principalId) {
    if (principalId === "shell") {
      return this.shellState;
    }
    return this.instances.get(principalId) ?? null;
  }

  requirePrincipal(principalId, methodName) {
    const principal = this.getPrincipal(principalId);
    if (!principal) {
      throw new KernelError("E_NO_PRINCIPAL", `${methodName} target principal not found: ${principalId}`);
    }
    return principal;
  }

  assertPrincipalRunning(principal, methodName) {
    if (principal.id === "shell") {
      return;
    }
    if (principal.status !== "running") {
      throw new KernelError("E_STATE", `${methodName} requires a running principal`);
    }
  }

  hasPrincipalRight(principalId, type, right) {
    return this.handleTable.hasRight(principalId, type, right);
  }

  assertPrincipalRight(principalId, type, right, methodName) {
    if (!this.getPrincipal(principalId)) {
      throw new KernelError("E_AUTH", `${methodName} unknown caller principal: ${principalId}`);
    }
    if (!this.hasPrincipalRight(principalId, type, right)) {
      throw new KernelError("E_CAPABILITY", `${methodName} denied: ${principalId} lacks ${type}:${right}`);
    }
  }

  getUsedMemoryPages() {
    let total = 0;
    for (const instance of this.instances.values()) {
      if (instance.status === "running") {
        total += instance.memoryPages;
      }
    }
    return total;
  }

  assertMessageWithinQuota(value, label) {
    const bytes = estimateValueBytes(value);
    if (bytes > this.maxMessageBytes) {
      throw new KernelError("E_QUOTA_MSG_SIZE", `${label} exceeds max message size`, {
        actualBytes: bytes,
        maxMessageBytes: this.maxMessageBytes,
      });
    }
    return bytes;
  }

  emitResponse(requestEnvelope, payload) {
    let responseEnvelope = createEnvelope({
      from: "kernel",
      to: requestEnvelope.from,
      method: "ipc.response",
      requestId: requestEnvelope.requestId,
      payload,
    });

    try {
      this.assertMessageWithinQuota(responseEnvelope, "response envelope");
    } catch (error) {
      const fallbackPayload = makeFailurePayload(normalizeKernelError(error));
      responseEnvelope = createEnvelope({
        from: "kernel",
        to: requestEnvelope.from,
        method: "ipc.response",
        requestId: requestEnvelope.requestId,
        payload: fallbackPayload,
      });
      this.assertMessageWithinQuota(responseEnvelope, "response envelope fallback");
    }

    this.emitEnvelope(responseEnvelope);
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
    const envelope = createEnvelope({
      from: "kernel",
      to: "shell",
      method,
      requestId: null,
      payload,
    });

    try {
      this.assertMessageWithinQuota(envelope, `event envelope ${method}`);
      this.emitEnvelope(envelope);
    } catch (error) {
      if (method === "worker.error") {
        return;
      }

      this.emitEnvelope(
        createEnvelope({
          from: "kernel",
          to: "shell",
          method: "worker.error",
          requestId: null,
          payload: {
            code: "E_QUOTA_MSG_SIZE",
            message: `Dropped oversized event: ${method}`,
            details: normalizeKernelError(error).details,
          },
        }),
      );
    }
  }

  emitEnvelope(envelope) {
    this.postMessage(envelope);
  }

  assertBootSequence(method) {
    if (method === "worker.ack") {
      return;
    }

    if (!this.bootAcknowledged) {
      throw new KernelError("E_BOOT_SEQUENCE", `Method '${method}' denied before worker.ack`);
    }
  }
}
