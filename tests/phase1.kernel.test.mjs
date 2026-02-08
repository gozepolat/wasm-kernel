import assert from "node:assert/strict";
import test from "node:test";

import { createEnvelope } from "../src/shared/ipc.js";
import { KernelRuntime } from "../src/worker/runtime.js";
import { createLocalFetch, TEST_RUNTIME_URL } from "./test-utils.mjs";

let requestCounter = 0;

function takeResponse(outbound, requestId) {
  const response = outbound.find((message) => message.method === "ipc.response" && message.requestId === requestId);
  assert.ok(response, `missing response for ${requestId}`);
  return response.payload;
}

async function invoke(runtime, outbound, { method, payload, from = "shell" }) {
  requestCounter += 1;
  const requestId = `req-${requestCounter}`;
  const messageCountBefore = outbound.length;

  await runtime.handleEnvelope(
    createEnvelope({
      from,
      to: "kernel",
      method,
      requestId,
      payload,
    }),
  );

  const response = outbound
    .slice(messageCountBefore)
    .find((message) => message.method === "ipc.response" && message.requestId === requestId);
  assert.ok(response, `missing response for ${requestId} (${method})`);
  return response.payload;
}

function createRuntime(overrides = {}) {
  const outbound = [];
  const runtime = new KernelRuntime({
    postMessage: (message) => outbound.push(structuredClone(message)),
    fetchImpl: createLocalFetch(import.meta.url),
    runtimeUrl: TEST_RUNTIME_URL,
    ...overrides,
  });
  return { runtime, outbound };
}

async function boot(runtime, outbound) {
  runtime.start();
  assert.equal(outbound[0]?.method, "worker.ready");

  const ack = await invoke(runtime, outbound, {
    method: "worker.ack",
    payload: { shell: "test-shell" },
  });
  assert.equal(ack.ok, true);
}

async function installPackage(runtime, outbound, appId = "demo.ping-logger", overrides = {}) {
  const response = await invoke(runtime, outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId,
      ...overrides,
    },
  });
  assert.equal(response.ok, true);
  return response.result;
}

async function spawn(runtime, outbound, appId = "demo.ping-logger", overrides = {}) {
  const install = await installPackage(runtime, outbound, appId, overrides.install ?? {});
  const response = await invoke(runtime, outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: install.packageRef,
      ...overrides,
    },
  });
  assert.equal(response.ok, true);
  return response.result;
}

test("phase1: methods are gated until worker.ack", async () => {
  const { runtime, outbound } = createRuntime();

  runtime.start();
  assert.equal(outbound[0]?.method, "worker.ready");

  const preAckList = await invoke(runtime, outbound, {
    method: "kernel.instances.list",
    payload: {},
  });
  assert.equal(preAckList.ok, false);
  assert.equal(preAckList.error.code, "E_BOOT_SEQUENCE");

  const ack = await invoke(runtime, outbound, {
    method: "worker.ack",
    payload: { shell: "test-shell" },
  });
  assert.equal(ack.ok, true);

  const postAckList = await invoke(runtime, outbound, {
    method: "kernel.instances.list",
    payload: {},
  });
  assert.equal(postAckList.ok, true);
});

test("phase1: handle rights checks and lifecycle stop/list", async () => {
  const { runtime, outbound } = createRuntime();

  await boot(runtime, outbound);
  const spawned = await spawn(runtime, outbound);

  const deniedList = await invoke(runtime, outbound, {
    from: spawned.instanceId,
    method: "kernel.instances.list",
    payload: {},
  });
  assert.equal(deniedList.ok, false);
  assert.equal(deniedList.error.code, "E_CAPABILITY");

  const stopped = await invoke(runtime, outbound, {
    method: "kernel.stop",
    payload: { instanceId: spawned.instanceId },
  });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.result.status, "stopped");
  assert.ok(stopped.result.revokedHandleCount > 0);

  const listed = await invoke(runtime, outbound, {
    method: "kernel.instances.list",
    payload: {},
  });
  assert.equal(listed.ok, true);
  assert.equal(listed.result.instances.length, 1);
  assert.equal(listed.result.instances[0].status, "stopped");
  assert.equal(listed.result.instances[0].handleCount, 0);
  assert.equal(listed.result.quotas.maxRequestQueueDepth, 64);

  const pingStopped = await invoke(runtime, outbound, {
    method: "kernel.app.ping",
    payload: { instanceId: spawned.instanceId, message: "still-there?" },
  });
  assert.equal(pingStopped.ok, false);
  assert.equal(pingStopped.error.code, "E_STATE");
});

test("phase1: ipc send/recv with handle transfer rules", async () => {
  const { runtime, outbound } = createRuntime();

  await boot(runtime, outbound);
  const app1 = await spawn(runtime, outbound);
  const app2 = await spawn(runtime, outbound);

  const listedHandles = await invoke(runtime, outbound, {
    method: "kernel.handles.list",
    payload: { instanceId: app1.instanceId },
  });
  assert.equal(listedHandles.ok, true);

  const logHandle = listedHandles.result.handles.find((handle) => handle.type === "log");
  const ipcHandle = listedHandles.result.handles.find((handle) => handle.type === "ipc");
  assert.ok(logHandle, "missing log handle");
  assert.ok(ipcHandle, "missing ipc handle");

  const invalidTransfer = await invoke(runtime, outbound, {
    method: "kernel.ipc.send",
    payload: {
      from: app1.instanceId,
      to: app2.instanceId,
      message: "bad-transfer",
      transferHandles: [logHandle.handleId],
    },
  });
  assert.equal(invalidTransfer.ok, false);
  assert.equal(invalidTransfer.error.code, "E_HANDLE_TRANSFER");

  const validTransfer = await invoke(runtime, outbound, {
    method: "kernel.ipc.send",
    payload: {
      from: app1.instanceId,
      to: app2.instanceId,
      message: "good-transfer",
      transferHandles: [ipcHandle.handleId],
    },
  });
  assert.equal(validTransfer.ok, true);
  assert.equal(validTransfer.result.transferredHandleCount, 1);

  const recvOnApp2 = await invoke(runtime, outbound, {
    method: "kernel.ipc.recv",
    payload: { endpointId: app2.instanceId },
  });
  assert.equal(recvOnApp2.ok, true);
  assert.equal(recvOnApp2.result.message.payload, "good-transfer");
  assert.equal(recvOnApp2.result.message.handles.length, 1);
  assert.equal(recvOnApp2.result.message.handles[0].handleId, ipcHandle.handleId);
  assert.equal(recvOnApp2.result.message.handles[0].ownerId, app2.instanceId);

  const duplicateTransfer = await invoke(runtime, outbound, {
    from: app2.instanceId,
    method: "kernel.ipc.send",
    payload: {
      from: app2.instanceId,
      to: "shell",
      message: "duplicate-transfer",
      transferHandles: [ipcHandle.handleId, ipcHandle.handleId],
    },
  });
  assert.equal(duplicateTransfer.ok, false);
  assert.equal(duplicateTransfer.error.code, "E_HANDLE_TRANSFER");

  const pingWithoutIpc = await invoke(runtime, outbound, {
    method: "kernel.app.ping",
    payload: { instanceId: app1.instanceId, message: "can-you-hear-me" },
  });
  assert.equal(pingWithoutIpc.ok, false);
  assert.equal(pingWithoutIpc.error.code, "E_CAPABILITY");
});

test("phase1: proc capability grants userland terminal inspection, fs access, and package publish", async () => {
  const { runtime, outbound } = createRuntime();

  await boot(runtime, outbound);
  const terminal = await spawn(runtime, outbound, "user.terminal");
  assert.deepEqual(terminal.capabilities, ["log", "ipc", "proc"]);

  const listedHandles = await invoke(runtime, outbound, {
    method: "kernel.handles.list",
    payload: {
      instanceId: terminal.instanceId,
    },
  });
  assert.equal(listedHandles.ok, true);
  const procHandle = listedHandles.result.handles.find((handle) => handle.type === "proc");
  assert.ok(procHandle, "missing proc handle on terminal app");
  assert.deepEqual(procHandle.rights, ["inspect", "list", "proxy", "spawn", "stop"]);

  const listFromTerminal = await invoke(runtime, outbound, {
    from: terminal.instanceId,
    method: "kernel.instances.list",
    payload: {},
  });
  assert.equal(listFromTerminal.ok, true);
  assert.ok(
    listFromTerminal.result.instances.some((instance) => instance.instanceId === terminal.instanceId),
    "terminal principal cannot inspect runtime instances",
  );

  const writeFromTerminal = await invoke(runtime, outbound, {
    from: terminal.instanceId,
    method: "kernel.fs.write",
    payload: {
      path: "/data/terminal/probe.txt",
      data: "hello-terminal",
      encoding: "utf8",
    },
  });
  assert.equal(writeFromTerminal.ok, true);

  const readFromTerminal = await invoke(runtime, outbound, {
    from: terminal.instanceId,
    method: "kernel.fs.read",
    payload: {
      path: "/data/terminal/probe.txt",
      encoding: "utf8",
    },
  });
  assert.equal(readFromTerminal.ok, true);
  assert.equal(readFromTerminal.result.data, "hello-terminal");

  const publishFromTerminal = await invoke(runtime, outbound, {
    from: terminal.instanceId,
    method: "kernel.package.publish",
    payload: {
      channel: "user",
      appId: "user.phase1-terminal",
      manifest: {
        id: "user.phase1-terminal",
        name: "Phase1 Terminal Publish",
        version: "0.1.0",
        entry: "module.wasm",
        requiredCapabilities: ["log", "ipc"],
      },
      module: "AGFzbQEAAAA=",
      moduleEncoding: "base64",
    },
  });
  assert.equal(publishFromTerminal.ok, true);
  assert.equal(publishFromTerminal.result.packageRef.appId, "user.phase1-terminal");

  const spawnFromTerminal = await invoke(runtime, outbound, {
    from: terminal.instanceId,
    method: "kernel.spawn",
    payload: {
      packageRef: publishFromTerminal.result.packageRef,
    },
  });
  assert.equal(spawnFromTerminal.ok, true);
  assert.equal(spawnFromTerminal.result.appId, "user.phase1-terminal");
});

test("phase1: userland editor package can read and write files via proc rights", async () => {
  const { runtime, outbound } = createRuntime();

  await boot(runtime, outbound);
  const editor = await spawn(runtime, outbound, "user.editor");
  assert.deepEqual(editor.capabilities, ["log", "ipc", "proc"]);

  const writeFromEditor = await invoke(runtime, outbound, {
    from: editor.instanceId,
    method: "kernel.fs.write",
    payload: {
      path: "/data/editor/probe.txt",
      data: "editor-write-ok",
      encoding: "utf8",
    },
  });
  assert.equal(writeFromEditor.ok, true);

  const readFromEditor = await invoke(runtime, outbound, {
    from: editor.instanceId,
    method: "kernel.fs.read",
    payload: {
      path: "/data/editor/probe.txt",
      encoding: "utf8",
    },
  });
  assert.equal(readFromEditor.ok, true);
  assert.equal(readFromEditor.result.data, "editor-write-ok");
});

test("phase1: quotas for memory pages, ipc queue depth, and message size", async () => {
  const { runtime, outbound } = createRuntime({
    maxMemoryPages: 1,
    maxIpcQueueDepth: 1,
    maxMessageBytes: 8192,
  });

  await boot(runtime, outbound);
  const app1 = await spawn(runtime, outbound, "demo.ping-logger", { memoryPages: 1 });

  const secondSpawn = await invoke(runtime, outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: (await installPackage(runtime, outbound)).packageRef,
      memoryPages: 1,
    },
  });
  assert.equal(secondSpawn.ok, false);
  assert.equal(secondSpawn.error.code, "E_QUOTA_MEMORY");

  const firstSend = await invoke(runtime, outbound, {
    method: "kernel.ipc.send",
    payload: {
      from: "shell",
      to: app1.instanceId,
      message: "queued-1",
      transferHandles: [],
    },
  });
  assert.equal(firstSend.ok, true);

  const secondSend = await invoke(runtime, outbound, {
    method: "kernel.ipc.send",
    payload: {
      from: "shell",
      to: app1.instanceId,
      message: "queued-2",
      transferHandles: [],
    },
  });
  assert.equal(secondSend.ok, false);
  assert.equal(secondSend.error.code, "E_QUEUE_FULL");

  const drained = await invoke(runtime, outbound, {
    method: "kernel.ipc.recv",
    payload: { endpointId: app1.instanceId },
  });
  assert.equal(drained.ok, true);
  assert.equal(drained.result.message.payload, "queued-1");

  const oversizedSend = await invoke(runtime, outbound, {
    method: "kernel.ipc.send",
    payload: {
      from: "shell",
      to: app1.instanceId,
      message: "x".repeat(20000),
      transferHandles: [],
    },
  });
  assert.equal(oversizedSend.ok, false);
  assert.equal(oversizedSend.error.code, "E_QUOTA_MSG_SIZE");
});

test("phase1: request queue depth limit returns deterministic failure", async () => {
  const { runtime, outbound } = createRuntime({
    maxQueueDepth: 1,
  });

  await boot(runtime, outbound);

  const originalDispatch = runtime.dispatchRequest.bind(runtime);
  runtime.dispatchRequest = async (requestEnvelope) => {
    if (requestEnvelope.method === "kernel.instances.list") {
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    return originalDispatch(requestEnvelope);
  };

  const envelope1 = createEnvelope({
    from: "shell",
    to: "kernel",
    method: "kernel.instances.list",
    requestId: "queue-1",
    payload: {},
  });
  const envelope2 = createEnvelope({
    from: "shell",
    to: "kernel",
    method: "kernel.instances.list",
    requestId: "queue-2",
    payload: {},
  });
  const envelope3 = createEnvelope({
    from: "shell",
    to: "kernel",
    method: "kernel.instances.list",
    requestId: "queue-3",
    payload: {},
  });

  const p1 = runtime.handleEnvelope(envelope1);
  const p2 = runtime.handleEnvelope(envelope2);
  const p3 = runtime.handleEnvelope(envelope3);
  await Promise.all([p1, p2, p3]);

  const response1 = takeResponse(outbound, "queue-1");
  const response2 = takeResponse(outbound, "queue-2");
  const response3 = takeResponse(outbound, "queue-3");
  assert.equal(response1.ok, true);
  assert.equal(response2.ok, true);
  assert.equal(response3.ok, false);
  assert.equal(response3.error.code, "E_QUEUE_FULL");
});
