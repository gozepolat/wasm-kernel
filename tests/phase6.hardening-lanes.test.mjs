import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createEnvelope } from "../src/shared/ipc.js";
import { KernelRuntime } from "../src/worker/runtime.js";
import { createLocalFetch, TEST_RUNTIME_URL } from "./test-utils.mjs";

let requestCounter = 0;
let namespaceCounter = 0;

function nextNamespace(prefix = "phase6-hardening") {
  namespaceCounter += 1;
  return `${prefix}-${namespaceCounter}`;
}

function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function responseFromBytes(bytes, status = 200) {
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

function responseFromJson(value, status = 200) {
  return responseFromBytes(new TextEncoder().encode(JSON.stringify(value)), status);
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
  opfsFailCreate = false,
  idbFailCreate = false,
  sharedPersistentState = null,
} = {}) {
  const persistentState = sharedPersistentState ?? new Map();
  return {
    opfs: createSnapshotBackend("opfs", {
      supported: opfsSupported,
      failCreate: opfsFailCreate,
      sharedState: persistentState,
    }),
    idb: createSnapshotBackend("idb", {
      supported: idbSupported,
      failCreate: idbFailCreate,
      sharedState: persistentState,
    }),
    memory: createSnapshotBackend("memory", {
      supported: true,
    }),
  };
}

function takeResponse(outbound, requestId) {
  const response = outbound.find((message) => message.method === "ipc.response" && message.requestId === requestId);
  assert.ok(response, `missing response for ${requestId}`);
  return response.payload;
}

async function invoke(runtime, outbound, { method, payload = {}, from = "shell" }) {
  requestCounter += 1;
  const requestId = `phase6-hardening-${requestCounter}`;
  await runtime.handleEnvelope(
    createEnvelope({
      from,
      to: "kernel",
      method,
      requestId,
      payload,
    }),
  );
  return takeResponse(outbound, requestId);
}

async function boot(runtime, outbound) {
  runtime.start();
  assert.equal(outbound[0]?.method, "worker.ready");
  const ack = await invoke(runtime, outbound, {
    method: "worker.ack",
    payload: { shell: "phase6-hardening-shell" },
  });
  assert.equal(ack.ok, true);
}

async function createBootedRuntime({
  fetchImpl = createLocalFetch(import.meta.url),
  runtimeUrl = TEST_RUNTIME_URL,
  backendFactories = null,
  storageNamespace = nextNamespace(),
  signaturePolicy = null,
} = {}) {
  const outbound = [];
  const runtime = new KernelRuntime({
    postMessage: (message) => outbound.push(structuredClone(message)),
    fetchImpl,
    runtimeUrl,
    storageBackendFactories: backendFactories,
    storageNamespace,
    signaturePolicy,
  });
  await boot(runtime, outbound);
  return { runtime, outbound };
}

function stableChannelAppEntry(appId) {
  return readFile(new URL("../src/channels/stable.json", import.meta.url), "utf8").then((raw) => {
    const stable = JSON.parse(raw);
    const appEntry = stable.apps?.[appId];
    assert.ok(appEntry, `missing stable pointer entry for ${appId}`);
    return appEntry;
  });
}

async function hmacSignBase64(bytes, keyBytes) {
  const cryptoApi = globalThis.crypto;
  assert.ok(cryptoApi?.subtle, "crypto.subtle is required for signature tests");
  const key = await cryptoApi.subtle.importKey(
    "raw",
    keyBytes,
    {
      name: "HMAC",
      hash: "SHA-256",
    },
    false,
    ["sign"],
  );
  const signature = await cryptoApi.subtle.sign("HMAC", key, bytes);
  return Buffer.from(signature).toString("base64");
}

async function createSignedPointer({ channelName, appId, keyId, keyBytes }) {
  const localFetch = createLocalFetch(import.meta.url);
  const appEntry = await stableChannelAppEntry(appId);
  const pointerUrl = new URL(`/channels/${channelName}.json`, TEST_RUNTIME_URL).toString();
  const manifestUrl = new URL(appEntry.manifest.url, pointerUrl).toString();
  const moduleUrl = new URL(appEntry.module.url, pointerUrl).toString();

  const manifestBytes = new Uint8Array(await (await localFetch(manifestUrl)).arrayBuffer());
  const moduleBytes = new Uint8Array(await (await localFetch(moduleUrl)).arrayBuffer());
  const manifestSig = await hmacSignBase64(manifestBytes, keyBytes);
  const moduleSig = await hmacSignBase64(moduleBytes, keyBytes);

  return {
    schema: "web-kernel.channel.v1",
    channel: channelName,
    updatedAt: "2026-02-08T00:00:00.000Z",
    apps: {
      [appId]: {
        manifest: {
          digest: appEntry.manifest.digest,
          url: appEntry.manifest.url,
          sig: manifestSig,
          keyId,
          alg: "HS256",
        },
        module: {
          digest: appEntry.module.digest,
          url: appEntry.module.url,
          sig: moduleSig,
          keyId,
          alg: "HS256",
        },
      },
    },
  };
}

test("phase6: browser matrix and release checklist are versioned and actionable", async () => {
  const browserMatrix = JSON.parse(await readFile(new URL("../config/browser-matrix.json", import.meta.url), "utf8"));
  assert.equal(browserMatrix.schema, "web-kernel.browser-matrix.v1");
  assert.equal(typeof browserMatrix.version, "string");
  assert.ok(browserMatrix.version.length > 0);
  assert.ok(Array.isArray(browserMatrix.gates));
  assert.ok(browserMatrix.gates.length >= 5);
  const gateIds = new Set(browserMatrix.gates.map((gate) => gate.id));
  assert.ok(gateIds.has("phase6.storage-eviction-recovery"));

  for (const browserName of ["chromium", "firefox", "safari"]) {
    const browser = browserMatrix.browsers?.[browserName];
    assert.ok(browser, `missing browser matrix entry for ${browserName}`);
    assert.equal(typeof browser.minimumVersion, "string");
    assert.ok(Array.isArray(browser.requiredGates));
    assert.ok(browser.requiredGates.includes("phase6.storage-eviction-recovery"));
  }

  assert.equal(typeof browserMatrix.execution?.cadence, "string");
  assert.ok(browserMatrix.execution.cadence.length > 0);
  assert.equal(typeof browserMatrix.execution?.owner, "string");
  assert.ok(browserMatrix.execution.owner.length > 0);
  assert.equal(Number.isInteger(browserMatrix.execution?.evidenceRetentionDays), true);
  assert.ok(browserMatrix.execution.evidenceRetentionDays > 0);
  assert.equal(typeof browserMatrix.execution?.triageTemplate?.environment, "string");
  assert.equal(typeof browserMatrix.execution?.triageTemplate?.reproSteps, "string");
  assert.equal(typeof browserMatrix.execution?.triageTemplate?.expectedResult, "string");
  assert.equal(typeof browserMatrix.execution?.triageTemplate?.actualResult, "string");
  assert.equal(typeof browserMatrix.execution?.triageTemplate?.severity, "string");
  assert.equal(typeof browserMatrix.execution?.triageTemplate?.rollbackImpact, "string");

  const releaseChecklist = JSON.parse(
    await readFile(new URL("../config/release-checklist.json", import.meta.url), "utf8"),
  );
  assert.equal(releaseChecklist.schema, "web-kernel.release-checklist.v1");
  assert.ok(Array.isArray(releaseChecklist.gates));
  const checklistGateIds = new Set(releaseChecklist.gates.map((gate) => gate.id));
  assert.ok(checklistGateIds.has("rollback.pointer-rehearsal"));
  assert.ok(checklistGateIds.has("signature.trust-store-validation"));
  const signatureGate = releaseChecklist.gates.find((gate) => gate.id === "signature.trust-store-validation");
  assert.ok(signatureGate);
  assert.match(signatureGate.command, /config\/signature-policy\.release\.json/);
  assert.match(signatureGate.command, /\srelease(\s|$)/);
});

test("phase6: signature policy profiles keep dev permissive and release hardened", async () => {
  const devPolicy = JSON.parse(
    await readFile(new URL("../config/signature-policy.dev.json", import.meta.url), "utf8"),
  );
  assert.equal(devPolicy.profile, "dev");
  assert.equal(devPolicy.defaultMode, "allow-unsigned");

  const releasePolicy = JSON.parse(
    await readFile(new URL("../config/signature-policy.release.json", import.meta.url), "utf8"),
  );
  assert.equal(releasePolicy.profile, "release");
  assert.ok(Object.keys(releasePolicy.trustedKeys ?? {}).length > 0);
  const hardenedRules = [
    ...Object.values(releasePolicy.channels ?? {}),
    ...Object.values(releasePolicy.apps ?? {}),
  ].filter((rule) => rule && typeof rule === "object" && rule.mode === "require-trusted");
  const releaseModeRequiresTrusted =
    releasePolicy.defaultMode === "require-trusted" || hardenedRules.length > 0;
  assert.equal(releaseModeRequiresTrusted, true);
});

test("phase6: storage eviction drill validates /pkg re-fetch and /data import restore", async () => {
  const sharedPersistentState = new Map();
  const backendFactories = createBackendFactories({
    opfsSupported: false,
    idbSupported: true,
    sharedPersistentState,
  });
  const storageNamespace = nextNamespace("p6-eviction");
  const baseFetch = createLocalFetch(import.meta.url);
  const fetchCounters = {
    manifest: 0,
    module: 0,
  };
  const countingFetch = async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input?.url;
    const url = new URL(rawUrl, TEST_RUNTIME_URL);
    if (url.pathname.endsWith("/manifest.json")) {
      fetchCounters.manifest += 1;
    }
    if (url.pathname.endsWith("/module.wasm")) {
      fetchCounters.module += 1;
    }
    return baseFetch(input, init);
  };

  const first = await createBootedRuntime({
    fetchImpl: countingFetch,
    backendFactories,
    storageNamespace,
  });

  const initialInstall = await invoke(first.runtime, first.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(initialInstall.ok, true);
  assert.ok(fetchCounters.manifest >= 1);
  assert.ok(fetchCounters.module >= 1);

  const writeData = await invoke(first.runtime, first.outbound, {
    method: "kernel.fs.write",
    payload: {
      path: "/data/recovery/user-note.txt",
      data: "recover-me",
      encoding: "utf8",
    },
  });
  assert.equal(writeData.ok, true);

  const exported = await invoke(first.runtime, first.outbound, {
    method: "kernel.data.export",
    payload: {},
  });
  assert.equal(exported.ok, true);

  sharedPersistentState.clear();
  fetchCounters.manifest = 0;
  fetchCounters.module = 0;

  const second = await createBootedRuntime({
    fetchImpl: countingFetch,
    backendFactories,
    storageNamespace,
  });

  const missingData = await invoke(second.runtime, second.outbound, {
    method: "kernel.fs.read",
    payload: {
      path: "/data/recovery/user-note.txt",
      encoding: "utf8",
    },
  });
  assert.equal(missingData.ok, false);
  assert.equal(missingData.error.code, "E_FS_NOT_FOUND");

  const refetchedInstall = await invoke(second.runtime, second.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(refetchedInstall.ok, true);
  assert.ok(fetchCounters.manifest >= 1, "expected manifest re-fetch after eviction");
  assert.ok(fetchCounters.module >= 1, "expected module re-fetch after eviction");

  const restored = await invoke(second.runtime, second.outbound, {
    method: "kernel.data.import",
    payload: {
      bundle: exported.result.bundle,
    },
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.result.checksumVerified, true);

  const restoredRead = await invoke(second.runtime, second.outbound, {
    method: "kernel.fs.read",
    payload: {
      path: "/data/recovery/user-note.txt",
      encoding: "utf8",
    },
  });
  assert.equal(restoredRead.ok, true);
  assert.equal(restoredRead.result.data, "recover-me");

  const spawned = await invoke(second.runtime, second.outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: refetchedInstall.result.packageRef,
    },
  });
  assert.equal(spawned.ok, true);
});

test("phase6: channel rollback rehearsal reuses immutable artifacts without rewrite", async () => {
  const appId = "demo.ping-logger";
  const stableEntry = await stableChannelAppEntry(appId);
  const stableManifestDigest = stableEntry.manifest.digest.slice("sha256:".length).toLowerCase();
  const stableModuleDigest = stableEntry.module.digest.slice("sha256:".length).toLowerCase();

  const upgradedManifest = {
    id: appId,
    name: "Phase0 Ping Logger",
    version: "0.0.2",
    entry: "demo-app.wasm",
    requiredCapabilities: ["log", "ipc"],
    description: "Release upgrade candidate for rollback rehearsal.",
  };
  const upgradedManifestBytes = new TextEncoder().encode(JSON.stringify(upgradedManifest));
  const upgradedManifestDigest = createHash("sha256").update(upgradedManifestBytes).digest("hex");

  const releasePointerOld = {
    schema: "web-kernel.channel.v1",
    channel: "release",
    updatedAt: "2026-02-08T00:00:00.000Z",
    apps: {
      [appId]: {
        manifest: {
          digest: stableEntry.manifest.digest,
          url: stableEntry.manifest.url,
        },
        module: {
          digest: stableEntry.module.digest,
          url: stableEntry.module.url,
        },
      },
    },
  };
  const releasePointerNew = {
    schema: "web-kernel.channel.v1",
    channel: "release",
    updatedAt: "2026-02-09T00:00:00.000Z",
    apps: {
      [appId]: {
        manifest: {
          digest: `sha256:${upgradedManifestDigest}`,
          url: `../apps/sha256/${upgradedManifestDigest}/manifest.json`,
        },
        module: {
          digest: stableEntry.module.digest,
          url: stableEntry.module.url,
        },
      },
    },
  };

  let currentPointer = releasePointerOld;
  const localFetch = createLocalFetch(import.meta.url);
  const pointerFetch = async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input?.url;
    const url = new URL(rawUrl, TEST_RUNTIME_URL);
    if (url.pathname === "/channels/release.json") {
      return responseFromJson(currentPointer);
    }
    if (url.pathname === `/apps/sha256/${upgradedManifestDigest}/manifest.json`) {
      return responseFromBytes(upgradedManifestBytes);
    }
    return localFetch(input, init);
  };

  const sharedPersistentState = new Map();
  const backendFactories = createBackendFactories({
    opfsSupported: false,
    idbSupported: true,
    sharedPersistentState,
  });

  const harness = await createBootedRuntime({
    fetchImpl: pointerFetch,
    backendFactories,
    storageNamespace: nextNamespace("p6-rollback"),
  });

  const firstInstall = await invoke(harness.runtime, harness.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "release",
      appId,
      pointerUrl: "https://kernel.test/channels/release.json",
    },
  });
  assert.equal(firstInstall.ok, true);
  assert.equal(firstInstall.result.reusedAll, false);
  assert.equal(firstInstall.result.packageRef.manifestDigest, stableManifestDigest);
  assert.equal(firstInstall.result.packageRef.moduleDigest, stableModuleDigest);

  currentPointer = releasePointerNew;
  const upgradeInstall = await invoke(harness.runtime, harness.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "release",
      appId,
      pointerUrl: "https://kernel.test/channels/release.json",
    },
  });
  assert.equal(upgradeInstall.ok, true);
  assert.equal(upgradeInstall.result.reusedAll, false);
  assert.equal(upgradeInstall.result.packageRef.manifestDigest, upgradedManifestDigest);

  currentPointer = releasePointerOld;
  const rollbackInstall = await invoke(harness.runtime, harness.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "release",
      appId,
      pointerUrl: "https://kernel.test/channels/release.json",
    },
  });
  assert.equal(rollbackInstall.ok, true);
  assert.equal(rollbackInstall.result.packageRef.manifestDigest, stableManifestDigest);
  assert.equal(rollbackInstall.result.reusedAll, true);
  assert.equal(rollbackInstall.result.artifacts.every((artifact) => artifact.reused), true);

  const packageState = await invoke(harness.runtime, harness.outbound, {
    method: "kernel.packages.list",
    payload: {},
  });
  assert.equal(packageState.ok, true);
  assert.equal(packageState.result.artifactCount, 3);
  const rollbackInstallRecord = packageState.result.installs.find((entry) => entry.channel === "release");
  assert.ok(rollbackInstallRecord);
  assert.equal(rollbackInstallRecord.manifestDigest, stableManifestDigest);
});

test("phase6: signature key rotation and revocation enforce deterministic stale-signature outcomes", async () => {
  const appId = "demo.ping-logger";
  const keyABytes = new TextEncoder().encode("phase6-rotation-key-a");
  const keyBBytes = new TextEncoder().encode("phase6-rotation-key-b");
  const keyABase64 = Buffer.from(keyABytes).toString("base64");
  const keyBBase64 = Buffer.from(keyBBytes).toString("base64");

  const pointerSignedByA = await createSignedPointer({
    channelName: "sig-rotation",
    appId,
    keyId: "publisher-a",
    keyBytes: keyABytes,
  });
  const pointerSignedByB = await createSignedPointer({
    channelName: "sig-rotation",
    appId,
    keyId: "publisher-b",
    keyBytes: keyBBytes,
  });

  let activePointer = pointerSignedByA;
  const localFetch = createLocalFetch(import.meta.url);
  const pointerFetch = async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input?.url;
    const url = new URL(rawUrl, TEST_RUNTIME_URL);
    if (url.pathname === "/channels/sig-rotation.json") {
      return responseFromJson(activePointer);
    }
    return localFetch(input, init);
  };

  const sharedPersistentState = new Map();
  const backendFactories = createBackendFactories({
    opfsSupported: false,
    idbSupported: true,
    sharedPersistentState,
  });
  const namespace = nextNamespace("p6-signature-rotation");

  const preRotationPolicy = {
    defaultMode: "allow-unsigned",
    trustedKeys: {
      "publisher-a": {
        alg: "HS256",
        keyBase64: keyABase64,
      },
      "publisher-b": {
        alg: "HS256",
        keyBase64: keyBBase64,
      },
    },
    channels: {
      "sig-rotation": {
        mode: "require-trusted",
        allowedKeyIds: ["publisher-a", "publisher-b"],
      },
    },
  };

  const beforeRotation = await createBootedRuntime({
    fetchImpl: pointerFetch,
    backendFactories,
    storageNamespace: namespace,
    signaturePolicy: preRotationPolicy,
  });

  const installA = await invoke(beforeRotation.runtime, beforeRotation.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "sig-rotation",
      appId,
      pointerUrl: "https://kernel.test/channels/sig-rotation.json",
    },
  });
  assert.equal(installA.ok, true);
  assert.equal(installA.result.signatures.manifest.keyId, "publisher-a");
  const stalePackageRef = installA.result.packageRef;

  const postRotationPolicy = {
    defaultMode: "allow-unsigned",
    trustedKeys: {
      "publisher-b": {
        alg: "HS256",
        keyBase64: keyBBase64,
      },
    },
    channels: {
      "sig-rotation": {
        mode: "require-trusted",
        allowedKeyIds: ["publisher-b"],
      },
    },
  };

  const afterRotation = await createBootedRuntime({
    fetchImpl: pointerFetch,
    backendFactories,
    storageNamespace: namespace,
    signaturePolicy: postRotationPolicy,
  });

  const staleSpawn = await invoke(afterRotation.runtime, afterRotation.outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: stalePackageRef,
    },
  });
  assert.equal(staleSpawn.ok, false);
  assert.equal(staleSpawn.error.code, "E_SIGNATURE_UNKNOWN_KEY");

  const staleInstall = await invoke(afterRotation.runtime, afterRotation.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "sig-rotation",
      appId,
      pointerUrl: "https://kernel.test/channels/sig-rotation.json",
    },
  });
  assert.equal(staleInstall.ok, false);
  assert.equal(staleInstall.error.code, "E_SIGNATURE_UNKNOWN_KEY");

  activePointer = pointerSignedByB;
  const rotatedInstall = await invoke(afterRotation.runtime, afterRotation.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "sig-rotation",
      appId,
      pointerUrl: "https://kernel.test/channels/sig-rotation.json",
    },
  });
  assert.equal(rotatedInstall.ok, true);
  assert.equal(rotatedInstall.result.signatures.manifest.keyId, "publisher-b");

  const rotatedSpawn = await invoke(afterRotation.runtime, afterRotation.outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: rotatedInstall.result.packageRef,
    },
  });
  assert.equal(rotatedSpawn.ok, true);
  assert.ok(rotatedSpawn.result.instanceId.startsWith("app-"));

  const signatureFailureEvent = afterRotation.outbound.find(
    (message) =>
      message.method === "runtime.package" &&
      message.payload?.event === "package.signature.failed" &&
      message.payload?.reason === "unknown-key",
  );
  assert.ok(signatureFailureEvent, "expected package.signature.failed unknown-key event after key revocation");
});
