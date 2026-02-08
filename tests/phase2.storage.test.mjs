import assert from "node:assert/strict";
import test from "node:test";

import { createEnvelope } from "../src/shared/ipc.js";
import { KernelRuntime } from "../src/worker/runtime.js";

let requestCounter = 0;
let namespaceCounter = 0;

function nextNamespace(prefix = "phase2") {
  namespaceCounter += 1;
  return `${prefix}-${namespaceCounter}`;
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
  opfsSupported = true,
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
  const requestId = `phase2-${requestCounter}`;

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
    payload: { shell: "phase2-test-shell" },
  });
  assert.equal(ack.ok, true);
}

async function createBootedRuntime({
  backendFactories = null,
  storageHost = globalThis,
  storageNamespace = nextNamespace(),
} = {}) {
  const outbound = [];
  const runtime = new KernelRuntime({
    postMessage: (message) => outbound.push(structuredClone(message)),
    storageBackendFactories: backendFactories,
    storageHost,
    storageNamespace,
  });
  await boot(runtime, outbound);
  return { runtime, outbound };
}

test("phase2: /tmp memfs supports fs ops and resets after runtime re-init", async () => {
  const backendFactories = createBackendFactories({
    opfsSupported: false,
    idbSupported: false,
  });
  const sharedNamespace = nextNamespace("tmp-reset");

  const first = await createBootedRuntime({
    backendFactories,
    storageNamespace: sharedNamespace,
  });

  const writeTmp = await invoke(first.runtime, first.outbound, {
    method: "kernel.fs.write",
    payload: {
      path: "/tmp//cache/../note.txt",
      data: "hello-tmp",
      encoding: "utf8",
    },
  });
  assert.equal(writeTmp.ok, true);
  assert.equal(writeTmp.result.path, "/tmp/note.txt");

  const openTmp = await invoke(first.runtime, first.outbound, {
    method: "kernel.fs.open",
    payload: {
      path: "/tmp/note.txt",
    },
  });
  assert.equal(openTmp.ok, true);
  assert.equal(openTmp.result.type, "file");

  const readTmp = await invoke(first.runtime, first.outbound, {
    method: "kernel.fs.read",
    payload: {
      path: "/tmp/note.txt",
      encoding: "utf8",
    },
  });
  assert.equal(readTmp.ok, true);
  assert.equal(readTmp.result.data, "hello-tmp");

  const listTmp = await invoke(first.runtime, first.outbound, {
    method: "kernel.fs.list",
    payload: {
      path: "/tmp",
    },
  });
  assert.equal(listTmp.ok, true);
  assert.deepEqual(
    listTmp.result.entries.map((entry) => entry.path),
    ["/tmp/note.txt"],
  );

  const renameTmp = await invoke(first.runtime, first.outbound, {
    method: "kernel.fs.rename",
    payload: {
      from: "/tmp/note.txt",
      to: "/tmp/renamed.txt",
    },
  });
  assert.equal(renameTmp.ok, true);
  assert.equal(renameTmp.result.to, "/tmp/renamed.txt");

  const statTmp = await invoke(first.runtime, first.outbound, {
    method: "kernel.fs.stat",
    payload: {
      path: "/tmp/renamed.txt",
    },
  });
  assert.equal(statTmp.ok, true);
  assert.equal(statTmp.result.type, "file");
  assert.equal(statTmp.result.size, "hello-tmp".length);

  const deleteTmp = await invoke(first.runtime, first.outbound, {
    method: "kernel.fs.delete",
    payload: {
      path: "/tmp/renamed.txt",
    },
  });
  assert.equal(deleteTmp.ok, true);

  const emptyTmp = await invoke(first.runtime, first.outbound, {
    method: "kernel.fs.list",
    payload: {
      path: "/tmp",
    },
  });
  assert.equal(emptyTmp.ok, true);
  assert.equal(emptyTmp.result.entries.length, 0);

  const writeAfterDelete = await invoke(first.runtime, first.outbound, {
    method: "kernel.fs.write",
    payload: {
      path: "/tmp/restart-marker.txt",
      data: "tmp-only",
    },
  });
  assert.equal(writeAfterDelete.ok, true);

  const second = await createBootedRuntime({
    backendFactories,
    storageNamespace: sharedNamespace,
  });

  const tmpAfterReinit = await invoke(second.runtime, second.outbound, {
    method: "kernel.fs.list",
    payload: {
      path: "/tmp",
    },
  });
  assert.equal(tmpAfterReinit.ok, true);
  assert.equal(tmpAfterReinit.result.entries.length, 0);
});

test("phase2: OPFS backend is selected when supported and /pkg stays immutable", async () => {
  const backendFactories = createBackendFactories({
    opfsSupported: true,
    idbSupported: true,
  });
  const { runtime, outbound } = await createBootedRuntime({
    backendFactories,
    storageNamespace: nextNamespace("opfs-select"),
  });

  const stateResponse = await invoke(runtime, outbound, {
    method: "kernel.storage.state",
    payload: {},
  });
  assert.equal(stateResponse.ok, true);
  assert.equal(stateResponse.result.backend, "opfs");
  assert.equal(stateResponse.result.mounts.pkg.backend, "opfs");
  assert.equal(stateResponse.result.mounts.data.backend, "opfs");
  assert.equal(stateResponse.result.mounts.pkg.immutable, true);
  assert.equal(stateResponse.result.mounts.data.immutable, false);

  const writePkg = await invoke(runtime, outbound, {
    method: "kernel.fs.write",
    payload: {
      path: "/pkg/not-allowed.txt",
      data: "immutable",
    },
  });
  assert.equal(writePkg.ok, false);
  assert.equal(writePkg.error.code, "E_FS_IMMUTABLE");

  const mountReadyEvent = outbound.find(
    (message) => message.method === "runtime.storage" && message.payload?.event === "storage.mounts.ready",
  );
  assert.ok(mountReadyEvent, "expected runtime.storage mount health event");
  assert.equal(mountReadyEvent.payload.state.backend, "opfs");
});

test("phase2: falls back to IndexedDB backend when OPFS init fails", async () => {
  const backendFactories = createBackendFactories({
    opfsSupported: true,
    opfsFailCreate: true,
    idbSupported: true,
  });
  const { runtime, outbound } = await createBootedRuntime({
    backendFactories,
    storageNamespace: nextNamespace("idb-fallback"),
  });

  const stateResponse = await invoke(runtime, outbound, {
    method: "kernel.storage.state",
    payload: {},
  });
  assert.equal(stateResponse.ok, true);
  assert.equal(stateResponse.result.backend, "idb");
  assert.equal(stateResponse.result.mounts.pkg.backend, "idb");
  assert.equal(stateResponse.result.mounts.data.backend, "idb");
  assert.ok(Array.isArray(stateResponse.result.fallback));
  assert.equal(stateResponse.result.fallback[0].backend, "opfs");
});

async function runCoreDataFsScenario(backendName) {
  const backendFactories =
    backendName === "opfs"
      ? createBackendFactories({
          opfsSupported: true,
          idbSupported: false,
        })
      : createBackendFactories({
          opfsSupported: false,
          idbSupported: true,
        });

  const { runtime, outbound } = await createBootedRuntime({
    backendFactories,
    storageNamespace: nextNamespace(`parity-${backendName}`),
  });

  const write = await invoke(runtime, outbound, {
    method: "kernel.fs.write",
    payload: {
      path: "/data/a.txt",
      data: "alpha",
      encoding: "utf8",
    },
  });
  assert.equal(write.ok, true);

  const read = await invoke(runtime, outbound, {
    method: "kernel.fs.read",
    payload: {
      path: "/data/a.txt",
      encoding: "utf8",
    },
  });
  assert.equal(read.ok, true);

  const listAfterWrite = await invoke(runtime, outbound, {
    method: "kernel.fs.list",
    payload: {
      path: "/data",
    },
  });
  assert.equal(listAfterWrite.ok, true);

  const rename = await invoke(runtime, outbound, {
    method: "kernel.fs.rename",
    payload: {
      from: "/data/a.txt",
      to: "/data/b.txt",
    },
  });
  assert.equal(rename.ok, true);

  const stat = await invoke(runtime, outbound, {
    method: "kernel.fs.stat",
    payload: {
      path: "/data/b.txt",
    },
  });
  assert.equal(stat.ok, true);

  const deleted = await invoke(runtime, outbound, {
    method: "kernel.fs.delete",
    payload: {
      path: "/data/b.txt",
    },
  });
  assert.equal(deleted.ok, true);

  const listAfterDelete = await invoke(runtime, outbound, {
    method: "kernel.fs.list",
    payload: {
      path: "/data",
    },
  });
  assert.equal(listAfterDelete.ok, true);

  return {
    readText: read.result.data,
    listPathsAfterWrite: listAfterWrite.result.entries.map((entry) => entry.path),
    renamedTo: rename.result.path,
    statSizeAfterRename: stat.result.size,
    listCountAfterDelete: listAfterDelete.result.entries.length,
  };
}

test("phase2: OPFS and IndexedDB adapters keep core fs behavior parity", async () => {
  const opfsResult = await runCoreDataFsScenario("opfs");
  const idbResult = await runCoreDataFsScenario("idb");
  assert.deepEqual(opfsResult, idbResult);
});

test("phase2: persistence status query + log event handles supported and unsupported hosts", async () => {
  const factories = createBackendFactories({
    opfsSupported: false,
    idbSupported: false,
  });

  const grantedHost = {
    navigator: {
      storage: {
        persist: async () => true,
      },
    },
  };

  const grantedRuntime = await createBootedRuntime({
    backendFactories: factories,
    storageHost: grantedHost,
    storageNamespace: nextNamespace("persist-granted"),
  });
  const grantedStatus = await invoke(grantedRuntime.runtime, grantedRuntime.outbound, {
    method: "kernel.storage.persistence.status",
    payload: {},
  });
  assert.equal(grantedStatus.ok, true);
  assert.equal(grantedStatus.result.persistence.status, "granted");
  assert.equal(typeof grantedStatus.result.persistence.timestamp, "string");

  const grantedEvent = grantedRuntime.outbound.find(
    (message) => message.method === "runtime.storage" && message.payload?.event === "storage.persistence",
  );
  assert.ok(grantedEvent, "expected storage.persistence event for supported host");
  assert.equal(grantedEvent.payload.persistence.status, "granted");

  const unsupportedRuntime = await createBootedRuntime({
    backendFactories: factories,
    storageHost: {},
    storageNamespace: nextNamespace("persist-unsupported"),
  });
  const unsupportedStatus = await invoke(unsupportedRuntime.runtime, unsupportedRuntime.outbound, {
    method: "kernel.storage.persistence.status",
    payload: {},
  });
  assert.equal(unsupportedStatus.ok, true);
  assert.equal(unsupportedStatus.result.persistence.status, "unsupported");
});

test("phase2: export -> wipe -> import roundtrip restores /data", async () => {
  const backendFactories = createBackendFactories({
    opfsSupported: false,
    idbSupported: true,
  });
  const { runtime, outbound } = await createBootedRuntime({
    backendFactories,
    storageNamespace: nextNamespace("roundtrip"),
  });

  const writeConfig = await invoke(runtime, outbound, {
    method: "kernel.fs.write",
    payload: {
      path: "/data/profile/settings.json",
      data: "{\"theme\":\"light\"}",
    },
  });
  assert.equal(writeConfig.ok, true);

  const writeNote = await invoke(runtime, outbound, {
    method: "kernel.fs.write",
    payload: {
      path: "/data/notes/today.txt",
      data: "phase2-roundtrip",
    },
  });
  assert.equal(writeNote.ok, true);

  const exported = await invoke(runtime, outbound, {
    method: "kernel.data.export",
    payload: {},
  });
  assert.equal(exported.ok, true);
  assert.equal(exported.result.bundle.schema, "web-kernel.data.export");
  assert.equal(exported.result.bundle.version, 1);
  assert.ok(exported.result.bundle.checksum.startsWith("sha256:"));

  const wipe = await invoke(runtime, outbound, {
    method: "kernel.fs.delete",
    payload: {
      path: "/data",
      recursive: true,
    },
  });
  assert.equal(wipe.ok, true);

  const emptyData = await invoke(runtime, outbound, {
    method: "kernel.fs.list",
    payload: {
      path: "/data",
    },
  });
  assert.equal(emptyData.ok, true);
  assert.equal(emptyData.result.entries.length, 0);

  const imported = await invoke(runtime, outbound, {
    method: "kernel.data.import",
    payload: {
      bundle: exported.result.bundle,
    },
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.result.checksumVerified, true);
  assert.equal(imported.result.importedFileCount, 2);

  const readConfig = await invoke(runtime, outbound, {
    method: "kernel.fs.read",
    payload: {
      path: "/data/profile/settings.json",
      encoding: "utf8",
    },
  });
  assert.equal(readConfig.ok, true);
  assert.equal(readConfig.result.data, "{\"theme\":\"light\"}");

  const readNote = await invoke(runtime, outbound, {
    method: "kernel.fs.read",
    payload: {
      path: "/data/notes/today.txt",
      encoding: "utf8",
    },
  });
  assert.equal(readNote.ok, true);
  assert.equal(readNote.result.data, "phase2-roundtrip");
});

test("phase2: corrupt or incompatible imports are rejected atomically", async () => {
  const backendFactories = createBackendFactories({
    opfsSupported: false,
    idbSupported: true,
  });
  const { runtime, outbound } = await createBootedRuntime({
    backendFactories,
    storageNamespace: nextNamespace("import-guard"),
  });

  const seedWrite = await invoke(runtime, outbound, {
    method: "kernel.fs.write",
    payload: {
      path: "/data/keep.txt",
      data: "keep-original",
    },
  });
  assert.equal(seedWrite.ok, true);

  const exportSeed = await invoke(runtime, outbound, {
    method: "kernel.data.export",
    payload: {},
  });
  assert.equal(exportSeed.ok, true);

  const corruptBundle = structuredClone(exportSeed.result.bundle);
  corruptBundle.data.files[0].dataBase64 = "AAAA";
  const corruptImport = await invoke(runtime, outbound, {
    method: "kernel.data.import",
    payload: {
      bundle: corruptBundle,
    },
  });
  assert.equal(corruptImport.ok, false);
  assert.equal(corruptImport.error.code, "E_STORAGE_IMPORT");

  const incompatibleBundle = structuredClone(exportSeed.result.bundle);
  incompatibleBundle.version = 99;
  const incompatibleImport = await invoke(runtime, outbound, {
    method: "kernel.data.import",
    payload: {
      bundle: incompatibleBundle,
    },
  });
  assert.equal(incompatibleImport.ok, false);
  assert.equal(incompatibleImport.error.code, "E_STORAGE_IMPORT");

  const readAfterFailure = await invoke(runtime, outbound, {
    method: "kernel.fs.read",
    payload: {
      path: "/data/keep.txt",
      encoding: "utf8",
    },
  });
  assert.equal(readAfterFailure.ok, true);
  assert.equal(readAfterFailure.result.data, "keep-original");
});
