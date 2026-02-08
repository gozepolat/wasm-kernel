import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { assertEnvelope, createEnvelope } from "../src/shared/ipc.js";
import {
  createSharedIpcBootstrap,
  createSharedIpcEndpoint,
  decodeSharedEnvelopeBytes,
  encodeSharedEnvelope,
} from "../src/shared/shared-memory-ipc.js";
import {
  WINDOW_LAYOUT_SCHEMA,
  WindowSessionModel,
  createDefaultLayout,
  parseStoredLayout,
  serializeLayout,
} from "../src/shell/windowing.js";
import { KernelRuntime } from "../src/worker/runtime.js";
import { createLocalFetch, TEST_RUNTIME_URL } from "./test-utils.mjs";

let requestCounter = 0;
let namespaceCounter = 0;

function nextNamespace(prefix = "phase5") {
  namespaceCounter += 1;
  return `${prefix}-${namespaceCounter}`;
}

function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function responseFromJson(value, status = 200) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return {
    ok: status >= 200 && status < 300,
    status,
    async arrayBuffer() {
      return toArrayBuffer(bytes);
    },
    async json() {
      return JSON.parse(new TextDecoder().decode(bytes));
    },
  };
}

function createSnapshotBackend(name, { supported = true, failCreate = false, sharedState = null } = {}) {
  const state = sharedState ?? new Map();
  return {
    name,
    supported: () => supported,
    createStore: async (mountName) => {
      if (failCreate) {
        const error = new Error(`${name} store initialization failed`);
        error.code = "E_BACKEND_INIT";
        throw error;
      }

      return {
        async load() {
          const snapshot = state.get(mountName);
          return snapshot ? structuredClone(snapshot) : null;
        },
        async save(snapshot) {
          state.set(mountName, structuredClone(snapshot));
        },
      };
    },
    state,
  };
}

function createBackendFactories({
  opfsSupported = false,
  idbSupported = true,
  sharedPersistentState = null,
} = {}) {
  const persistentState = sharedPersistentState ?? new Map();
  return {
    opfs: createSnapshotBackend("opfs", {
      supported: opfsSupported,
      sharedState: persistentState,
    }),
    idb: createSnapshotBackend("idb", {
      supported: idbSupported,
      sharedState: persistentState,
    }),
    memory: createSnapshotBackend("memory", {
      supported: true,
    }),
  };
}

function createHarness(runtimeOptions = {}) {
  const rawOutbound = [];
  const decodedOutbound = [];
  let shellSharedEndpoint = null;

  const runtime = new KernelRuntime({
    postMessage: (message) => rawOutbound.push(structuredClone(message)),
    fetchImpl: createLocalFetch(import.meta.url),
    runtimeUrl: TEST_RUNTIME_URL,
    storageNamespace: nextNamespace("phase5-runtime"),
    ...runtimeOptions,
  });

  function setShellSharedEndpoint(endpoint) {
    shellSharedEndpoint = endpoint;
  }

  function flushOutbound() {
    while (rawOutbound.length > 0) {
      const message = rawOutbound.shift();
      if (message && typeof message === "object" && message.type === "IPC_SHARED_NOTIFY") {
        if (!shellSharedEndpoint) {
          continue;
        }
        const frames = shellSharedEndpoint.inbound.drainFrames();
        for (const frame of frames) {
          decodedOutbound.push(assertEnvelope(decodeSharedEnvelopeBytes(frame)));
        }
        continue;
      }
      decodedOutbound.push(message);
    }
    return decodedOutbound;
  }

  async function invoke({ method, payload = {}, from = "shell" }) {
    requestCounter += 1;
    const requestId = `phase5-${requestCounter}`;

    await runtime.handleEnvelope(
      createEnvelope({
        from,
        to: "kernel",
        method,
        requestId,
        payload,
      }),
    );

    flushOutbound();
    const response = decodedOutbound.find((message) => message.method === "ipc.response" && message.requestId === requestId);
    assert.ok(response, `missing response for ${requestId} (${method})`);
    return response.payload;
  }

  async function invokeViaShared(endpoint, { method, payload = {}, from = "shell" }) {
    requestCounter += 1;
    const requestId = `phase5-shared-${requestCounter}`;

    const envelope = createEnvelope({
      from,
      to: "kernel",
      method,
      requestId,
      payload,
    });

    const wrote = endpoint.outbound.tryWrite(encodeSharedEnvelope(envelope));
    assert.equal(wrote, true, `shared ring write failed for ${method}`);

    await runtime.handleSharedIpcNotify();
    flushOutbound();

    const response = decodedOutbound.find((message) => message.method === "ipc.response" && message.requestId === requestId);
    assert.ok(response, `missing shared response for ${requestId} (${method})`);
    return response.payload;
  }

  return {
    runtime,
    rawOutbound,
    decodedOutbound,
    flushOutbound,
    invoke,
    invokeViaShared,
    setShellSharedEndpoint,
  };
}

async function hmacSignBase64(bytes, keyBytes) {
  const cryptoApi = globalThis.crypto;
  assert.ok(cryptoApi?.subtle, "crypto.subtle is required for signature tests");
  const cryptoKey = await cryptoApi.subtle.importKey(
    "raw",
    keyBytes,
    {
      name: "HMAC",
      hash: "SHA-256",
    },
    false,
    ["sign"],
  );
  const signatureBuffer = await cryptoApi.subtle.sign("HMAC", cryptoKey, bytes);
  return Buffer.from(signatureBuffer).toString("base64");
}

async function createSignedPointer({ channelName, keyId, keyBytes, tamper = null, overrideKeyId = null }) {
  const localFetch = createLocalFetch(import.meta.url);
  const stableChannel = JSON.parse(await readFile(new URL("../src/channels/stable.json", import.meta.url), "utf8"));
  const appEntry = stableChannel.apps["demo.ping-logger"];
  assert.ok(appEntry, "missing stable pointer for demo.ping-logger");

  const pointerUrl = new URL(`/channels/${channelName}.json`, TEST_RUNTIME_URL).toString();
  const manifestUrl = new URL(appEntry.manifest.url, pointerUrl).toString();
  const moduleUrl = new URL(appEntry.module.url, pointerUrl).toString();

  const manifestResponse = await localFetch(manifestUrl);
  const moduleResponse = await localFetch(moduleUrl);
  const manifestBytes = new Uint8Array(await manifestResponse.arrayBuffer());
  const moduleBytes = new Uint8Array(await moduleResponse.arrayBuffer());

  let manifestSig = await hmacSignBase64(manifestBytes, keyBytes);
  let moduleSig = await hmacSignBase64(moduleBytes, keyBytes);

  if (tamper === "manifest") {
    manifestSig = `${manifestSig.slice(0, -2)}AA`;
  }
  if (tamper === "module") {
    moduleSig = `${moduleSig.slice(0, -2)}AA`;
  }

  return {
    schema: "web-kernel.channel.v1",
    channel: channelName,
    updatedAt: "2026-02-08T00:00:00.000Z",
    apps: {
      "demo.ping-logger": {
        manifest: {
          digest: appEntry.manifest.digest,
          url: appEntry.manifest.url,
          sig: manifestSig,
          keyId: overrideKeyId ?? keyId,
          alg: "HS256",
        },
        module: {
          digest: appEntry.module.digest,
          url: appEntry.module.url,
          sig: moduleSig,
          keyId: overrideKeyId ?? keyId,
          alg: "HS256",
        },
      },
    },
  };
}

function createPointerFetch(pointersByPath) {
  const localFetch = createLocalFetch(import.meta.url);
  return async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input?.url;
    const url = new URL(rawUrl, TEST_RUNTIME_URL);
    const pointer = pointersByPath.get(url.pathname);
    if (pointer) {
      return responseFromJson(pointer, 200);
    }
    return localFetch(input, init);
  };
}

test("phase5: window model handles open/focus/close and corrupt-layout reset", () => {
  const defaultLayout = createDefaultLayout({
    channel: "stable",
    pingAppId: "demo.ping-logger",
  });
  assert.equal(defaultLayout.schema, WINDOW_LAYOUT_SCHEMA);

  const model = new WindowSessionModel({
    layout: defaultLayout,
    maxLogsPerSession: 3,
  });

  const netSession = model.openSession(
    {
      channel: "stable",
      appId: "demo.net-debug",
      title: "Net Demo",
      role: "net",
      supportsNet: true,
      restore: true,
    },
    {
      sessionId: "session-2",
      activate: true,
    },
  );

  model.attachInstance(netSession.sessionId, "app-2", {
    capabilities: ["log", "ipc", "net:http", "net:ws"],
    status: "running",
  });
  model.recordIpcByInstance("app-2", {
    lastAction: "spawn",
    lastEvent: "spawn.success",
  });
  model.recordLogByInstance("app-2", {
    source: "app-2",
    level: "info",
    message: "window-opened",
  });

  assert.equal(model.getActiveSession()?.sessionId, "session-2");

  model.focusSession("session-1");
  assert.equal(model.getActiveSession()?.sessionId, "session-1");

  model.closeSession("session-2");
  assert.equal(model.getSession("session-2"), null);

  const persisted = serializeLayout(model.toLayoutDocument());
  const parsed = parseStoredLayout(persisted, {
    fallbackLayout: defaultLayout,
  });
  assert.equal(parsed.resetReason, null);
  assert.equal(parsed.layout.sessions.length, 1);

  const corrupt = parseStoredLayout("{\"schema\":\"bad\"}", {
    fallbackLayout: defaultLayout,
  });
  assert.ok(corrupt.resetReason, "expected reset reason for corrupt layout");
  assert.equal(corrupt.layout.schema, WINDOW_LAYOUT_SCHEMA);
});

test("phase5: signature policy enforces required, unknown-key, and invalid-signature branches", async () => {
  const keyBytes = new TextEncoder().encode("phase5-shared-secret-key");
  const keyBase64 = Buffer.from(keyBytes).toString("base64");

  const signedPointer = await createSignedPointer({
    channelName: "signed",
    keyId: "publisher-a",
    keyBytes,
  });
  const unknownKeyPointer = await createSignedPointer({
    channelName: "signed-unknown",
    keyId: "publisher-a",
    keyBytes,
    overrideKeyId: "publisher-missing",
  });
  const invalidSignaturePointer = await createSignedPointer({
    channelName: "signed-invalid",
    keyId: "publisher-a",
    keyBytes,
    tamper: "manifest",
  });

  const pointers = new Map([
    ["/channels/signed.json", signedPointer],
    ["/channels/signed-unknown.json", unknownKeyPointer],
    ["/channels/signed-invalid.json", invalidSignaturePointer],
  ]);
  const fetchImpl = createPointerFetch(pointers);

  const requiredPolicy = {
    defaultMode: "allow-unsigned",
    trustedKeys: {
      "publisher-a": {
        alg: "HS256",
        keyBase64,
      },
    },
    channels: {
      stable: {
        mode: "require-trusted",
      },
      signed: {
        mode: "require-trusted",
        allowedKeyIds: ["publisher-a"],
      },
      "signed-unknown": {
        mode: "require-trusted",
        allowedKeyIds: ["publisher-a"],
      },
      "signed-invalid": {
        mode: "require-trusted",
        allowedKeyIds: ["publisher-a"],
      },
    },
  };

  const missingSigHarness = createHarness({
    fetchImpl,
    signaturePolicy: requiredPolicy,
  });
  missingSigHarness.runtime.start();
  missingSigHarness.flushOutbound();
  const ackMissing = await missingSigHarness.invoke({
    method: "worker.ack",
    payload: { shell: "phase5-test-shell" },
  });
  assert.equal(ackMissing.ok, true);

  const missingSignatureInstall = await missingSigHarness.invoke({
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(missingSignatureInstall.ok, false);
  assert.equal(missingSignatureInstall.error.code, "E_SIGNATURE_REQUIRED");

  const signedHarness = createHarness({
    fetchImpl,
    signaturePolicy: requiredPolicy,
  });
  signedHarness.runtime.start();
  signedHarness.flushOutbound();
  const ackSigned = await signedHarness.invoke({
    method: "worker.ack",
    payload: { shell: "phase5-test-shell" },
  });
  assert.equal(ackSigned.ok, true);

  const signedInstall = await signedHarness.invoke({
    method: "kernel.package.install",
    payload: {
      channel: "signed",
      appId: "demo.ping-logger",
      pointerUrl: "../channels/signed.json",
    },
  });
  assert.equal(signedInstall.ok, true);

  const unknownKeyInstall = await signedHarness.invoke({
    method: "kernel.package.install",
    payload: {
      channel: "signed-unknown",
      appId: "demo.ping-logger",
      pointerUrl: "../channels/signed-unknown.json",
    },
  });
  assert.equal(unknownKeyInstall.ok, false);
  assert.equal(unknownKeyInstall.error.code, "E_SIGNATURE_UNKNOWN_KEY");

  const invalidInstall = await signedHarness.invoke({
    method: "kernel.package.install",
    payload: {
      channel: "signed-invalid",
      appId: "demo.ping-logger",
      pointerUrl: "../channels/signed-invalid.json",
    },
  });
  assert.equal(invalidInstall.ok, false);
  assert.equal(invalidInstall.error.code, "E_SIGNATURE_INVALID");
});

test("phase5: spawn enforces signature policy against installed packages", async () => {
  const sharedPersistentState = new Map();
  const backendFactories = createBackendFactories({
    opfsSupported: false,
    idbSupported: true,
    sharedPersistentState,
  });
  const namespace = nextNamespace("phase5-spawn-policy");

  const installHarness = createHarness({
    storageBackendFactories: backendFactories,
    storageNamespace: namespace,
    signaturePolicy: {
      defaultMode: "allow-unsigned",
    },
  });
  installHarness.runtime.start();
  installHarness.flushOutbound();
  const installAck = await installHarness.invoke({
    method: "worker.ack",
    payload: { shell: "phase5-test-shell" },
  });
  assert.equal(installAck.ok, true);

  const installed = await installHarness.invoke({
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(installed.ok, true);

  const packageRef = installed.result.packageRef;

  const enforceHarness = createHarness({
    storageBackendFactories: backendFactories,
    storageNamespace: namespace,
    signaturePolicy: {
      defaultMode: "allow-unsigned",
      channels: {
        stable: {
          mode: "require-trusted",
        },
      },
      trustedKeys: {
        "publisher-a": {
          alg: "HS256",
          keyBase64: Buffer.from("phase5-other-secret").toString("base64"),
        },
      },
    },
  });
  enforceHarness.runtime.start();
  enforceHarness.flushOutbound();
  const enforceAck = await enforceHarness.invoke({
    method: "worker.ack",
    payload: { shell: "phase5-test-shell" },
  });
  assert.equal(enforceAck.ok, true);

  const deniedSpawn = await enforceHarness.invoke({
    method: "kernel.spawn",
    payload: {
      packageRef,
    },
  });
  assert.equal(deniedSpawn.ok, false);
  assert.equal(deniedSpawn.error.code, "E_SIGNATURE_REQUIRED");
});

test("phase5: performance mode negotiates shared-memory IPC while preserving response contract", async () => {
  const baselineHarness = createHarness({
    requestedRuntimeMode: "baseline",
    crossOriginIsolated: false,
  });
  baselineHarness.runtime.start();
  baselineHarness.flushOutbound();
  const baselineAck = await baselineHarness.invoke({
    method: "worker.ack",
    payload: { shell: "phase5-test-shell" },
  });
  assert.equal(baselineAck.ok, true);

  const baselineStart = Date.now();
  let baselineSample = null;
  for (let index = 0; index < 25; index += 1) {
    const response = await baselineHarness.invoke({
      method: "kernel.instances.list",
      payload: {},
    });
    if (index === 0) {
      baselineSample = response;
    }
    assert.equal(response.ok, true);
  }
  const baselineDurationMs = Date.now() - baselineStart;

  const perfHarness = createHarness({
    requestedRuntimeMode: "performance",
    crossOriginIsolated: true,
  });
  perfHarness.runtime.start();
  perfHarness.flushOutbound();

  const readyEvent = perfHarness.decodedOutbound.find((message) => message.method === "worker.ready");
  assert.ok(readyEvent, "expected worker.ready event");
  assert.equal(readyEvent.payload.runtimeMode.selected, "performance");

  const perfAck = await perfHarness.invoke({
    method: "worker.ack",
    payload: { shell: "phase5-test-shell" },
  });
  assert.equal(perfAck.ok, true);

  const bootstrap = createSharedIpcBootstrap();
  const shellEndpoint = createSharedIpcEndpoint(bootstrap, "shell");
  perfHarness.setShellSharedEndpoint(shellEndpoint);

  const sharedInit = await perfHarness.invoke({
    method: "worker.ipc.shared.init",
    payload: {
      bootstrap,
    },
  });
  assert.equal(sharedInit.ok, true);
  assert.equal(sharedInit.result.enabled, true);
  assert.equal(sharedInit.result.runtimeMode.transport, "shared-memory");

  const sharedStart = Date.now();
  let sharedSample = null;
  for (let index = 0; index < 25; index += 1) {
    const response = await perfHarness.invokeViaShared(shellEndpoint, {
      method: "kernel.instances.list",
      payload: {},
    });
    if (index === 0) {
      sharedSample = response;
    }
    assert.equal(response.ok, true);
  }
  const sharedDurationMs = Date.now() - sharedStart;

  assert.ok(Number.isFinite(baselineDurationMs));
  assert.ok(Number.isFinite(sharedDurationMs));
  assert.ok(sharedDurationMs >= 0);
  assert.ok(baselineDurationMs >= 0);

  assert.deepEqual(Object.keys(sharedSample.result), Object.keys(baselineSample.result));
  assert.equal(sharedSample.result.runtimeMode.transport, "shared-memory");
  assert.equal(baselineSample.result.runtimeMode.transport, "postMessage");
});
