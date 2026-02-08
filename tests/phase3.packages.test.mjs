import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createEnvelope } from "../src/shared/ipc.js";
import { KernelRuntime } from "../src/worker/runtime.js";
import { createLocalFetch, TEST_RUNTIME_URL } from "./test-utils.mjs";

let requestCounter = 0;
let namespaceCounter = 0;

function nextNamespace(prefix = "phase3") {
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
  const requestId = `phase3-${requestCounter}`;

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
    payload: { shell: "phase3-test-shell" },
  });
  assert.equal(ack.ok, true);
}

async function createBootedRuntime({
  fetchImpl = createLocalFetch(import.meta.url),
  runtimeUrl = TEST_RUNTIME_URL,
  backendFactories = null,
  storageNamespace = nextNamespace(),
} = {}) {
  const outbound = [];
  const runtime = new KernelRuntime({
    postMessage: (message) => outbound.push(structuredClone(message)),
    fetchImpl,
    runtimeUrl,
    storageBackendFactories: backendFactories,
    storageNamespace,
  });
  await boot(runtime, outbound);
  return { runtime, outbound };
}

async function readTemplateWasmBase64() {
  const bytes = await readFile(new URL("../src/apps/demo-app.wasm", import.meta.url));
  return Buffer.from(bytes).toString("base64");
}

test("phase3: package resolve/install uses channel pointers and digest-addressed /pkg paths", async () => {
  const { runtime, outbound } = await createBootedRuntime({
    storageNamespace: nextNamespace("p3-install"),
  });

  const resolved = await invoke(runtime, outbound, {
    method: "kernel.package.resolve",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(resolved.ok, true);
  assert.match(resolved.result.manifestDigest, /^[a-f0-9]{64}$/);
  assert.match(resolved.result.moduleDigest, /^[a-f0-9]{64}$/);

  const installed = await invoke(runtime, outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(installed.ok, true);
  assert.equal(installed.result.packageRef.channel, "stable");
  assert.equal(installed.result.packageRef.appId, "demo.ping-logger");

  const secondInstall = await invoke(runtime, outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(secondInstall.ok, true);
  assert.equal(secondInstall.result.reusedAll, true);

  const packages = await invoke(runtime, outbound, {
    method: "kernel.packages.list",
    payload: {},
  });
  assert.equal(packages.ok, true);
  assert.equal(packages.result.installCount, 1);
  assert.equal(packages.result.artifactCount, 2);

  const installEntry = packages.result.installs[0];
  assert.equal(installEntry.channel, "stable");
  assert.equal(installEntry.appId, "demo.ping-logger");
  assert.ok(installEntry.manifestPath.startsWith("/pkg/sha256/"));
  assert.ok(installEntry.modulePath.startsWith("/pkg/sha256/"));

  const writePkg = await invoke(runtime, outbound, {
    method: "kernel.fs.write",
    payload: {
      path: "/pkg/attempt.txt",
      data: "blocked",
    },
  });
  assert.equal(writePkg.ok, false);
  assert.equal(writePkg.error.code, "E_FS_IMMUTABLE");
});

test("phase3: spawn is restricted to verified package references", async () => {
  const { runtime, outbound } = await createBootedRuntime({
    storageNamespace: nextNamespace("p3-spawn-ref"),
  });

  const legacySpawn = await invoke(runtime, outbound, {
    method: "kernel.spawn",
    payload: {
      manifest: { id: "legacy", requiredCapabilities: ["ipc"] },
      wasmBytes: new ArrayBuffer(8),
    },
  });
  assert.equal(legacySpawn.ok, false);
  assert.equal(legacySpawn.error.code, "E_SPAWN_SOURCE");

  const installed = await invoke(runtime, outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(installed.ok, true);

  const spawned = await invoke(runtime, outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: installed.result.packageRef,
    },
  });
  assert.equal(spawned.ok, true);
  assert.ok(spawned.result.instanceId.startsWith("app-"));
});

test("phase3: tampered manifest or module fails verification before install", async () => {
  const baseFetch = createLocalFetch(import.meta.url);

  const tamperManifestFetch = async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input.url;
    const url = new URL(rawUrl, TEST_RUNTIME_URL);
    if (url.pathname.includes("/manifest.json")) {
      return responseFromBytes(new TextEncoder().encode('{"id":"tampered","requiredCapabilities":["log"]}'));
    }
    return baseFetch(input, init);
  };

  const manifestRuntime = await createBootedRuntime({
    fetchImpl: tamperManifestFetch,
    storageNamespace: nextNamespace("p3-tamper-manifest"),
  });
  const badManifestInstall = await invoke(manifestRuntime.runtime, manifestRuntime.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(badManifestInstall.ok, false);
  assert.equal(badManifestInstall.error.code, "E_VERIFY");

  const pkgAfterManifestFailure = await invoke(manifestRuntime.runtime, manifestRuntime.outbound, {
    method: "kernel.fs.list",
    payload: { path: "/pkg" },
  });
  assert.equal(pkgAfterManifestFailure.ok, true);
  assert.equal(pkgAfterManifestFailure.result.entries.length, 0);

  const verifyManifestEvent = manifestRuntime.outbound.find(
    (message) =>
      message.method === "runtime.package" &&
      message.payload?.event === "package.verify.failed" &&
      message.payload?.artifact === "manifest",
  );
  assert.ok(verifyManifestEvent, "expected verification failure event for manifest tamper");

  const tamperModuleFetch = async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input.url;
    const url = new URL(rawUrl, TEST_RUNTIME_URL);
    if (url.pathname.includes("/module.wasm")) {
      return responseFromBytes(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x02]));
    }
    return baseFetch(input, init);
  };

  const moduleRuntime = await createBootedRuntime({
    fetchImpl: tamperModuleFetch,
    storageNamespace: nextNamespace("p3-tamper-module"),
  });
  const badModuleInstall = await invoke(moduleRuntime.runtime, moduleRuntime.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(badModuleInstall.ok, false);
  assert.equal(badModuleInstall.error.code, "E_VERIFY");

  const pkgAfterModuleFailure = await invoke(moduleRuntime.runtime, moduleRuntime.outbound, {
    method: "kernel.fs.list",
    payload: { path: "/pkg" },
  });
  assert.equal(pkgAfterModuleFailure.ok, true);
  assert.equal(pkgAfterModuleFailure.result.entries.length, 0);
});

test("phase3: install -> reload -> offline spawn works from persisted /pkg", async () => {
  const sharedPersistentState = new Map();
  const backendFactories = createBackendFactories({
    opfsSupported: false,
    idbSupported: true,
    sharedPersistentState,
  });
  const storageNamespace = nextNamespace("p3-offline");

  const online = await createBootedRuntime({
    backendFactories,
    storageNamespace,
  });

  const installed = await invoke(online.runtime, online.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(installed.ok, true);

  const offlineFetch = async () => {
    throw new Error("network offline");
  };

  const reloaded = await createBootedRuntime({
    fetchImpl: offlineFetch,
    backendFactories,
    storageNamespace,
  });

  const offlineSpawn = await invoke(reloaded.runtime, reloaded.outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: installed.result.packageRef,
    },
  });
  assert.equal(offlineSpawn.ok, true);
  assert.ok(offlineSpawn.result.instanceId.startsWith("app-"));

  const offlineInstall = await invoke(reloaded.runtime, reloaded.outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(offlineInstall.ok, false);
  assert.equal(offlineInstall.error.code, "E_PACKAGE_FETCH");
});

test("phase3: invalid channel pointers fail deterministically", async () => {
  const baseFetch = createLocalFetch(import.meta.url);
  const invalidPointerFetch = async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input.url;
    const url = new URL(rawUrl, TEST_RUNTIME_URL);
    if (url.pathname === "/channels/bad.json") {
      return responseFromJson({
        schema: "web-kernel.channel.v1",
        channel: "stable",
        apps: {
          "demo.ping-logger": {
            manifest: {
              digest: "sha256:88a44e70e3985161b5c58f40a5f948c25a817fcbb4cf3eca4fb8a0c1fbb9c53f",
              url: "../apps/sha256/88a44e70e3985161b5c58f40a5f948c25a817fcbb4cf3eca4fb8a0c1fbb9c53f/manifest.json",
            },
          },
        },
      });
    }
    return baseFetch(input, init);
  };

  const { runtime, outbound } = await createBootedRuntime({
    fetchImpl: invalidPointerFetch,
    storageNamespace: nextNamespace("p3-invalid-pointer"),
  });

  const resolved = await invoke(runtime, outbound, {
    method: "kernel.package.resolve",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
      pointerUrl: "https://kernel.test/channels/bad.json",
    },
  });
  assert.equal(resolved.ok, false);
  assert.equal(resolved.error.code, "E_PACKAGE_POINTER");
});

test("phase3: pointer artifact URLs enforce immutable digest-addressed http(s) paths", async () => {
  const baseFetch = createLocalFetch(import.meta.url);
  const pointerBase = {
    schema: "web-kernel.channel.v1",
    channel: "stable",
    apps: {
      "demo.ping-logger": {
        manifest: {
          digest: "sha256:88a44e70e3985161b5c58f40a5f948c25a817fcbb4cf3eca4fb8a0c1fbb9c53f",
          url: "../apps/sha256/88a44e70e3985161b5c58f40a5f948c25a817fcbb4cf3eca4fb8a0c1fbb9c53f/manifest.json",
        },
        module: {
          digest: "sha256:93a44bbb96c751218e4c00d479e4c14358122a389acca16205b1e4d0dc5f9476",
          url: "../apps/sha256/93a44bbb96c751218e4c00d479e4c14358122a389acca16205b1e4d0dc5f9476/module.wasm",
        },
      },
    },
  };

  const invalidArtifactUrlFetch = async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input.url;
    const url = new URL(rawUrl, TEST_RUNTIME_URL);
    if (url.pathname === "/channels/bad-artifact-url.json") {
      return responseFromJson({
        ...pointerBase,
        apps: {
          ...pointerBase.apps,
          "demo.ping-logger": {
            ...pointerBase.apps["demo.ping-logger"],
            manifest: {
              ...pointerBase.apps["demo.ping-logger"].manifest,
              url: "ftp://cdn.test/apps/sha256/88a44e70e3985161b5c58f40a5f948c25a817fcbb4cf3eca4fb8a0c1fbb9c53f/manifest.json",
            },
          },
        },
      });
    }
    if (url.pathname === "/channels/mutable-artifact-url.json") {
      return responseFromJson({
        ...pointerBase,
        apps: {
          ...pointerBase.apps,
          "demo.ping-logger": {
            ...pointerBase.apps["demo.ping-logger"],
            module: {
              ...pointerBase.apps["demo.ping-logger"].module,
              url: "../apps/sha256/93a44bbb96c751218e4c00d479e4c14358122a389acca16205b1e4d0dc5f9476/module.wasm?v=1",
            },
          },
        },
      });
    }
    if (url.pathname === "/channels/mismatch-digest-path.json") {
      return responseFromJson({
        ...pointerBase,
        apps: {
          ...pointerBase.apps,
          "demo.ping-logger": {
            ...pointerBase.apps["demo.ping-logger"],
            module: {
              ...pointerBase.apps["demo.ping-logger"].module,
              url: "../apps/sha256/0000000000000000000000000000000000000000000000000000000000000000/module.wasm",
            },
          },
        },
      });
    }
    return baseFetch(input, init);
  };

  const { runtime, outbound } = await createBootedRuntime({
    fetchImpl: invalidArtifactUrlFetch,
    storageNamespace: nextNamespace("p3-artifact-url-guard"),
  });

  const invalidProtocol = await invoke(runtime, outbound, {
    method: "kernel.package.resolve",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
      pointerUrl: "https://kernel.test/channels/bad-artifact-url.json",
    },
  });
  assert.equal(invalidProtocol.ok, false);
  assert.equal(invalidProtocol.error.code, "E_PACKAGE_POINTER");

  const mutableArtifact = await invoke(runtime, outbound, {
    method: "kernel.package.resolve",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
      pointerUrl: "https://kernel.test/channels/mutable-artifact-url.json",
    },
  });
  assert.equal(mutableArtifact.ok, false);
  assert.equal(mutableArtifact.error.code, "E_PACKAGE_POINTER");

  const mismatchedDigestPath = await invoke(runtime, outbound, {
    method: "kernel.package.resolve",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
      pointerUrl: "https://kernel.test/channels/mismatch-digest-path.json",
    },
  });
  assert.equal(mismatchedDigestPath.ok, false);
  assert.equal(mismatchedDigestPath.error.code, "E_PACKAGE_POINTER");
});

test("phase3: package publish supports local userland apps without channel pointers", async () => {
  const { runtime, outbound } = await createBootedRuntime({
    storageNamespace: nextNamespace("p3-local-publish"),
  });
  const moduleBase64 = await readTemplateWasmBase64();
  const appId = "user.hello-local";
  const channel = "user";
  const manifest = {
    id: appId,
    name: "User Hello Local",
    version: "0.1.0",
    entry: "module.wasm",
    requiredCapabilities: ["log", "ipc"],
    description: "Published from terminal userland flow.",
  };

  const publish = await invoke(runtime, outbound, {
    method: "kernel.package.publish",
    payload: {
      channel,
      appId,
      manifest,
      module: moduleBase64,
      moduleEncoding: "base64",
      manifestSource: "/data/home/user_id/apps/user.hello-local/manifest.json",
      moduleSource: "/data/home/user_id/apps/user.hello-local/module.wasm",
    },
  });
  assert.equal(publish.ok, true);
  assert.equal(publish.result.packageRef.channel, channel);
  assert.equal(publish.result.packageRef.appId, appId);
  assert.match(publish.result.packageRef.manifestDigest, /^[a-f0-9]{64}$/);
  assert.match(publish.result.packageRef.moduleDigest, /^[a-f0-9]{64}$/);

  const republish = await invoke(runtime, outbound, {
    method: "kernel.package.publish",
    payload: {
      channel,
      appId,
      manifest,
      module: moduleBase64,
      moduleEncoding: "base64",
    },
  });
  assert.equal(republish.ok, true);
  assert.equal(republish.result.reusedAll, true);

  const packages = await invoke(runtime, outbound, {
    method: "kernel.packages.list",
    payload: {},
  });
  assert.equal(packages.ok, true);
  const installEntry = packages.result.installs.find((entry) => entry.channel === channel && entry.appId === appId);
  assert.ok(installEntry, "expected local published app in package index");

  const spawn = await invoke(runtime, outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: publish.result.packageRef,
    },
  });
  assert.equal(spawn.ok, true);
  assert.equal(spawn.result.appId, appId);
});

test("phase3: package publish is capability-gated and rejects invalid Wasm payloads", async () => {
  const { runtime, outbound } = await createBootedRuntime({
    storageNamespace: nextNamespace("p3-local-publish-guardrails"),
  });

  const installed = await invoke(runtime, outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(installed.ok, true);

  const spawned = await invoke(runtime, outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: installed.result.packageRef,
    },
  });
  assert.equal(spawned.ok, true);

  const deniedPublish = await invoke(runtime, outbound, {
    from: spawned.result.instanceId,
    method: "kernel.package.publish",
    payload: {
      channel: "user",
      appId: "user.denied",
      manifest: {
        id: "user.denied",
        name: "Denied",
        version: "0.1.0",
        entry: "module.wasm",
        requiredCapabilities: ["log", "ipc"],
      },
      module: "AGFzbQEAAAA=",
      moduleEncoding: "base64",
    },
  });
  assert.equal(deniedPublish.ok, false);
  assert.equal(deniedPublish.error.code, "E_CAPABILITY");

  const invalidWasm = await invoke(runtime, outbound, {
    method: "kernel.package.publish",
    payload: {
      channel: "user",
      appId: "user.invalid-wasm",
      manifest: {
        id: "user.invalid-wasm",
        name: "Invalid Wasm",
        version: "0.1.0",
        entry: "module.wasm",
        requiredCapabilities: ["log"],
      },
      module: Buffer.from("not-wasm", "utf8").toString("base64"),
      moduleEncoding: "base64",
    },
  });
  assert.equal(invalidWasm.ok, false);
  assert.equal(invalidWasm.error.code, "E_ARTIFACT");
});
