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

function encodeUnsignedLeb128(value, fieldName) {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${fieldName} must be a non-negative integer`);
  }
  const bytes = [];
  let remaining = value;
  do {
    let byte = remaining & 0x7f;
    remaining = Math.floor(remaining / 128);
    if (remaining !== 0) {
      byte |= 0x80;
    }
    bytes.push(byte);
  } while (remaining !== 0);
  return bytes;
}

function encodeWasmSection(sectionId, payloadBytes) {
  return [sectionId, ...encodeUnsignedLeb128(payloadBytes.length, "section length"), ...payloadBytes];
}

function encodeWasmName(name) {
  const bytes = Array.from(new TextEncoder().encode(name));
  return [...encodeUnsignedLeb128(bytes.length, "name length"), ...bytes];
}

function writeU32LE(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function createWasiStdioProbeModuleBase64({
  stdoutText = "stdout from wasm\n",
  stderrText = "stderr from wasm\n",
} = {}) {
  const stdoutBytes = new TextEncoder().encode(stdoutText);
  const stderrBytes = new TextEncoder().encode(stderrText);
  const stdoutOffset = 32;
  const stderrOffset = stdoutOffset + stdoutBytes.length;
  const memoryImage = new Uint8Array(stderrOffset + stderrBytes.length);
  writeU32LE(memoryImage, 0, stdoutOffset);
  writeU32LE(memoryImage, 4, stdoutBytes.length);
  writeU32LE(memoryImage, 16, stderrOffset);
  writeU32LE(memoryImage, 20, stderrBytes.length);
  memoryImage.set(stdoutBytes, stdoutOffset);
  memoryImage.set(stderrBytes, stderrOffset);

  const typeSectionPayload = [
    ...encodeUnsignedLeb128(2, "type count"),
    0x60,
    ...encodeUnsignedLeb128(4, "fd_write param count"),
    0x7f,
    0x7f,
    0x7f,
    0x7f,
    ...encodeUnsignedLeb128(1, "fd_write result count"),
    0x7f,
    0x60,
    ...encodeUnsignedLeb128(0, "main param count"),
    ...encodeUnsignedLeb128(0, "main result count"),
  ];

  const importSectionPayload = [
    ...encodeUnsignedLeb128(1, "import count"),
    ...encodeWasmName("wasi_snapshot_preview1"),
    ...encodeWasmName("fd_write"),
    0x00,
    ...encodeUnsignedLeb128(0, "fd_write type index"),
  ];

  const functionSectionPayload = [
    ...encodeUnsignedLeb128(1, "function count"),
    ...encodeUnsignedLeb128(1, "main type index"),
  ];

  const memorySectionPayload = [
    ...encodeUnsignedLeb128(1, "memory count"),
    0x00,
    ...encodeUnsignedLeb128(1, "memory initial pages"),
  ];

  const exportSectionPayload = [
    ...encodeUnsignedLeb128(2, "export count"),
    ...encodeWasmName("main"),
    0x00,
    ...encodeUnsignedLeb128(1, "main function index"),
    ...encodeWasmName("memory"),
    0x02,
    ...encodeUnsignedLeb128(0, "memory index"),
  ];

  const functionBody = [
    0x00,
    0x41,
    ...encodeUnsignedLeb128(1, "stdout fd"),
    0x41,
    ...encodeUnsignedLeb128(0, "stdout iovs pointer"),
    0x41,
    ...encodeUnsignedLeb128(1, "stdout iovs len"),
    0x41,
    ...encodeUnsignedLeb128(8, "stdout nwritten pointer"),
    0x10,
    ...encodeUnsignedLeb128(0, "fd_write function index"),
    0x1a,
    0x41,
    ...encodeUnsignedLeb128(2, "stderr fd"),
    0x41,
    ...encodeUnsignedLeb128(16, "stderr iovs pointer"),
    0x41,
    ...encodeUnsignedLeb128(1, "stderr iovs len"),
    0x41,
    ...encodeUnsignedLeb128(24, "stderr nwritten pointer"),
    0x10,
    ...encodeUnsignedLeb128(0, "fd_write function index"),
    0x1a,
    0x0b,
  ];

  const codeSectionPayload = [
    ...encodeUnsignedLeb128(1, "code body count"),
    ...encodeUnsignedLeb128(functionBody.length, "code body length"),
    ...functionBody,
  ];

  const dataSectionPayload = [
    ...encodeUnsignedLeb128(1, "data segment count"),
    0x00,
    0x41,
    ...encodeUnsignedLeb128(0, "data offset"),
    0x0b,
    ...encodeUnsignedLeb128(memoryImage.length, "data length"),
    ...Array.from(memoryImage),
  ];

  const moduleBytes = [
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    ...encodeWasmSection(1, typeSectionPayload),
    ...encodeWasmSection(2, importSectionPayload),
    ...encodeWasmSection(3, functionSectionPayload),
    ...encodeWasmSection(5, memorySectionPayload),
    ...encodeWasmSection(7, exportSectionPayload),
    ...encodeWasmSection(10, codeSectionPayload),
    ...encodeWasmSection(11, dataSectionPayload),
  ];

  return Buffer.from(Uint8Array.from(moduleBytes)).toString("base64");
}

function createWasiEchoProbeModuleBase64() {
  const bufferOffset = 64;
  const bufferLength = 32;
  const memoryImage = new Uint8Array(bufferOffset + bufferLength);

  // fd_read iovec descriptor at [0..7]
  writeU32LE(memoryImage, 0, bufferOffset);
  writeU32LE(memoryImage, 4, bufferLength);
  // fd_write iovec descriptor at [16..23]; len is patched at runtime from nread.
  writeU32LE(memoryImage, 16, bufferOffset);
  writeU32LE(memoryImage, 20, 0);

  const typeSectionPayload = [
    ...encodeUnsignedLeb128(2, "type count"),
    0x60,
    ...encodeUnsignedLeb128(4, "fd io param count"),
    0x7f,
    0x7f,
    0x7f,
    0x7f,
    ...encodeUnsignedLeb128(1, "fd io result count"),
    0x7f,
    0x60,
    ...encodeUnsignedLeb128(0, "main param count"),
    ...encodeUnsignedLeb128(0, "main result count"),
  ];

  const importSectionPayload = [
    ...encodeUnsignedLeb128(2, "import count"),
    ...encodeWasmName("wasi_snapshot_preview1"),
    ...encodeWasmName("fd_read"),
    0x00,
    ...encodeUnsignedLeb128(0, "fd_read type index"),
    ...encodeWasmName("wasi_snapshot_preview1"),
    ...encodeWasmName("fd_write"),
    0x00,
    ...encodeUnsignedLeb128(0, "fd_write type index"),
  ];

  const functionSectionPayload = [
    ...encodeUnsignedLeb128(1, "function count"),
    ...encodeUnsignedLeb128(1, "main type index"),
  ];

  const memorySectionPayload = [
    ...encodeUnsignedLeb128(1, "memory count"),
    0x00,
    ...encodeUnsignedLeb128(1, "memory initial pages"),
  ];

  const exportSectionPayload = [
    ...encodeUnsignedLeb128(2, "export count"),
    ...encodeWasmName("main"),
    0x00,
    ...encodeUnsignedLeb128(2, "main function index"),
    ...encodeWasmName("memory"),
    0x02,
    ...encodeUnsignedLeb128(0, "memory index"),
  ];

  const functionBody = [
    0x00,
    // fd_read(0, 0, 1, 8)
    0x41,
    ...encodeUnsignedLeb128(0, "stdin fd"),
    0x41,
    ...encodeUnsignedLeb128(0, "stdin iovs pointer"),
    0x41,
    ...encodeUnsignedLeb128(1, "stdin iovs len"),
    0x41,
    ...encodeUnsignedLeb128(8, "stdin nread pointer"),
    0x10,
    ...encodeUnsignedLeb128(0, "fd_read import index"),
    0x1a,
    // store nread into stdout iovec len field (offset 20)
    0x41,
    ...encodeUnsignedLeb128(20, "stdout iov len ptr"),
    0x41,
    ...encodeUnsignedLeb128(8, "stdin nread ptr"),
    0x28,
    0x02,
    0x00,
    0x36,
    0x02,
    0x00,
    // fd_write(1, 16, 1, 24)
    0x41,
    ...encodeUnsignedLeb128(1, "stdout fd"),
    0x41,
    ...encodeUnsignedLeb128(16, "stdout iovs pointer"),
    0x41,
    ...encodeUnsignedLeb128(1, "stdout iovs len"),
    0x41,
    ...encodeUnsignedLeb128(24, "stdout nwritten pointer"),
    0x10,
    ...encodeUnsignedLeb128(1, "fd_write import index"),
    0x1a,
    0x0b,
  ];

  const codeSectionPayload = [
    ...encodeUnsignedLeb128(1, "code body count"),
    ...encodeUnsignedLeb128(functionBody.length, "code body length"),
    ...functionBody,
  ];

  const dataSectionPayload = [
    ...encodeUnsignedLeb128(1, "data segment count"),
    0x00,
    0x41,
    ...encodeUnsignedLeb128(0, "data offset"),
    0x0b,
    ...encodeUnsignedLeb128(memoryImage.length, "data length"),
    ...Array.from(memoryImage),
  ];

  const moduleBytes = [
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    ...encodeWasmSection(1, typeSectionPayload),
    ...encodeWasmSection(2, importSectionPayload),
    ...encodeWasmSection(3, functionSectionPayload),
    ...encodeWasmSection(5, memorySectionPayload),
    ...encodeWasmSection(7, exportSectionPayload),
    ...encodeWasmSection(10, codeSectionPayload),
    ...encodeWasmSection(11, dataSectionPayload),
  ];

  return Buffer.from(Uint8Array.from(moduleBytes)).toString("base64");
}

function createTraceProbeModuleBase64({
  message = "hello from AssemblyScript",
  value = 8,
  taggedPointer = false,
} = {}) {
  const text = String(message);
  const msgPtr = 32;
  const charCodes = Array.from(text, (char) => char.charCodeAt(0));
  const byteLength = charCodes.length * 2;
  const memoryImage = new Uint8Array(msgPtr + byteLength);
  writeU32LE(memoryImage, msgPtr - 4, byteLength);
  for (let index = 0; index < charCodes.length; index += 1) {
    const code = charCodes[index];
    const byteOffset = msgPtr + index * 2;
    memoryImage[byteOffset] = code & 0xff;
    memoryImage[byteOffset + 1] = (code >>> 8) & 0xff;
  }

  const typeSectionPayload = [
    ...encodeUnsignedLeb128(2, "type count"),
    0x60,
    ...encodeUnsignedLeb128(5, "trace param count"),
    0x7f,
    0x7f,
    0x7f,
    0x7f,
    0x7f,
    ...encodeUnsignedLeb128(0, "trace result count"),
    0x60,
    ...encodeUnsignedLeb128(0, "main param count"),
    ...encodeUnsignedLeb128(0, "main result count"),
  ];

  const importSectionPayload = [
    ...encodeUnsignedLeb128(1, "import count"),
    ...encodeWasmName("env"),
    ...encodeWasmName("trace"),
    0x00,
    ...encodeUnsignedLeb128(0, "trace type index"),
  ];

  const functionSectionPayload = [
    ...encodeUnsignedLeb128(1, "function count"),
    ...encodeUnsignedLeb128(1, "main type index"),
  ];

  const memorySectionPayload = [
    ...encodeUnsignedLeb128(1, "memory count"),
    0x00,
    ...encodeUnsignedLeb128(1, "memory initial pages"),
  ];

  const exportSectionPayload = [
    ...encodeUnsignedLeb128(2, "export count"),
    ...encodeWasmName("main"),
    0x00,
    ...encodeUnsignedLeb128(1, "main function index"),
    ...encodeWasmName("memory"),
    0x02,
    ...encodeUnsignedLeb128(0, "memory index"),
  ];

  const callPointer = taggedPointer ? msgPtr + 1 : msgPtr;

  const functionBody = [
    0x00,
    0x41,
    ...encodeUnsignedLeb128(callPointer, "message pointer"),
    0x41,
    ...encodeUnsignedLeb128(1, "argument count"),
    0x41,
    ...encodeUnsignedLeb128(value, "argument value"),
    0x41,
    ...encodeUnsignedLeb128(0, "arg2"),
    0x41,
    ...encodeUnsignedLeb128(0, "arg3"),
    0x10,
    ...encodeUnsignedLeb128(0, "trace import index"),
    0x0b,
  ];

  const codeSectionPayload = [
    ...encodeUnsignedLeb128(1, "code body count"),
    ...encodeUnsignedLeb128(functionBody.length, "code body length"),
    ...functionBody,
  ];

  const dataSectionPayload = [
    ...encodeUnsignedLeb128(1, "data segment count"),
    0x00,
    0x41,
    ...encodeUnsignedLeb128(0, "data offset"),
    0x0b,
    ...encodeUnsignedLeb128(memoryImage.length, "data length"),
    ...Array.from(memoryImage),
  ];

  const moduleBytes = [
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    ...encodeWasmSection(1, typeSectionPayload),
    ...encodeWasmSection(2, importSectionPayload),
    ...encodeWasmSection(3, functionSectionPayload),
    ...encodeWasmSection(5, memorySectionPayload),
    ...encodeWasmSection(7, exportSectionPayload),
    ...encodeWasmSection(10, codeSectionPayload),
    ...encodeWasmSection(11, dataSectionPayload),
  ];

  return Buffer.from(Uint8Array.from(moduleBytes)).toString("base64");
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

test("phase1: userland compiler package can read scripts and publish compiled app artifacts", async () => {
  const { runtime, outbound } = createRuntime();

  await boot(runtime, outbound);
  const compiler = await spawn(runtime, outbound, "user.compiler");
  assert.deepEqual(compiler.capabilities, ["log", "ipc", "proc"]);

  const writeScript = await invoke(runtime, outbound, {
    from: compiler.instanceId,
    method: "kernel.fs.write",
    payload: {
      path: "/data/compiler/hello.wks",
      data: "name \"Hello Compiled\"\nreturn 7\n",
      encoding: "utf8",
    },
  });
  assert.equal(writeScript.ok, true);

  const readScript = await invoke(runtime, outbound, {
    from: compiler.instanceId,
    method: "kernel.fs.read",
    payload: {
      path: "/data/compiler/hello.wks",
      encoding: "utf8",
    },
  });
  assert.equal(readScript.ok, true);
  assert.equal(readScript.result.data.includes("return 7"), true);

  const publishFromCompiler = await invoke(runtime, outbound, {
    from: compiler.instanceId,
    method: "kernel.package.publish",
    payload: {
      channel: "user",
      appId: "user.phase1-compiler",
      manifest: {
        id: "user.phase1-compiler",
        name: "Phase1 Compiler Publish",
        version: "0.1.0",
        entry: "module.wasm",
        requiredCapabilities: ["log", "ipc"],
      },
      module: "AGFzbQEAAAA=",
      moduleEncoding: "base64",
      manifestSource: "/data/compiler/manifest.json",
      moduleSource: "/data/compiler/module.wasm",
    },
  });
  assert.equal(publishFromCompiler.ok, true);
  assert.equal(publishFromCompiler.result.packageRef.appId, "user.phase1-compiler");
});

test("phase1: userland screen package can open, draw, inspect, and close canvas surfaces", async () => {
  const { runtime, outbound } = createRuntime();

  await boot(runtime, outbound);
  const screenApp = await spawn(runtime, outbound, "user.screen");
  assert.deepEqual(screenApp.capabilities, ["log", "ipc", "proc"]);

  const opened = await invoke(runtime, outbound, {
    from: screenApp.instanceId,
    method: "kernel.screen.open",
    payload: {
      name: "phase1-screen",
      width: 96,
      height: 64,
      backgroundColor: "#0f172a",
    },
  });
  assert.equal(opened.ok, true);
  const screenId = opened.result.screen.screenId;
  assert.equal(typeof screenId, "string");
  assert.equal(opened.result.screen.width, 96);
  assert.equal(opened.result.screen.height, 64);

  const drawn = await invoke(runtime, outbound, {
    from: screenApp.instanceId,
    method: "kernel.screen.draw",
    payload: {
      screenId,
      operations: [
        {
          kind: "rect",
          x: 4,
          y: 6,
          width: 24,
          height: 12,
          color: "#2563eb",
        },
        {
          kind: "text",
          x: 8,
          y: 10,
          text: "ok",
          color: "#e2e8f0",
        },
      ],
    },
  });
  assert.equal(drawn.ok, true);
  assert.equal(drawn.result.appliedOperationCount, 2);

  const listed = await invoke(runtime, outbound, {
    from: screenApp.instanceId,
    method: "kernel.screen.list",
    payload: {
      includeOperations: true,
    },
  });
  assert.equal(listed.ok, true);
  const listedScreen = listed.result.screens.find((screen) => screen.screenId === screenId);
  assert.ok(listedScreen, "screen was not listed");
  assert.equal(listedScreen.width, 96);
  assert.equal(listedScreen.height, 64);
  assert.ok(Array.isArray(listedScreen.operations));
  assert.ok(listedScreen.operations.some((operation) => operation.kind === "rect"));
  assert.equal(listed.result.activeScreenId, screenId);

  const focused = await invoke(runtime, outbound, {
    from: screenApp.instanceId,
    method: "kernel.screen.focus",
    payload: {
      screenId,
    },
  });
  assert.equal(focused.ok, true);
  assert.equal(focused.result.activeScreenId, screenId);

  const closed = await invoke(runtime, outbound, {
    from: screenApp.instanceId,
    method: "kernel.screen.close",
    payload: {
      screenId,
    },
  });
  assert.equal(closed.ok, true);
  assert.equal(closed.result.closed, true);
  assert.equal(closed.result.screenId, screenId);

  const appWithoutProc = await spawn(runtime, outbound, "demo.ping-logger");
  const deniedOpen = await invoke(runtime, outbound, {
    from: appWithoutProc.instanceId,
    method: "kernel.screen.open",
    payload: {},
  });
  assert.equal(deniedOpen.ok, false);
  assert.equal(deniedOpen.error.code, "E_CAPABILITY");
});

test("phase1: screen draw batches accept 256 operations and reject 257", async () => {
  const { runtime, outbound } = createRuntime();

  await boot(runtime, outbound);
  const screenApp = await spawn(runtime, outbound, "user.screen");

  const opened = await invoke(runtime, outbound, {
    from: screenApp.instanceId,
    method: "kernel.screen.open",
    payload: {
      name: "phase1-screen-batch",
      width: 96,
      height: 64,
    },
  });
  assert.equal(opened.ok, true);
  const screenId = opened.result.screen.screenId;

  const allowedOperations = Array.from({ length: 256 }, (_value, index) => ({
    kind: "pixel",
    x: index % 32,
    y: Math.floor(index / 32),
    color: "#38bdf8",
  }));
  const allowed = await invoke(runtime, outbound, {
    from: screenApp.instanceId,
    method: "kernel.screen.draw",
    payload: {
      screenId,
      operations: allowedOperations,
    },
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.result.appliedOperationCount, 256);

  const rejectedOperations = Array.from({ length: 257 }, (_value, index) => ({
    kind: "pixel",
    x: index % 32,
    y: Math.floor(index / 32),
    color: "#38bdf8",
  }));
  const rejected = await invoke(runtime, outbound, {
    from: screenApp.instanceId,
    method: "kernel.screen.draw",
    payload: {
      screenId,
      operations: rejectedOperations,
    },
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.code, "E_SCREEN_REQUEST");
});

test("phase1: spawn executes wasm entrypoint and captures stdout/stderr", async () => {
  const { runtime, outbound } = createRuntime();

  await boot(runtime, outbound);

  const appId = "user.phase1-stdio";
  const moduleBase64 = createWasiStdioProbeModuleBase64({
    stdoutText: "hello from stdout\n",
    stderrText: "hello from stderr\n",
  });

  const publish = await invoke(runtime, outbound, {
    method: "kernel.package.publish",
    payload: {
      channel: "user",
      appId,
      manifest: {
        id: appId,
        name: "Phase1 Stdio Probe",
        version: "0.1.0",
        entry: "module.wasm",
        requiredCapabilities: ["log", "ipc"],
      },
      module: moduleBase64,
      moduleEncoding: "base64",
    },
  });
  assert.equal(publish.ok, true);

  const spawned = await invoke(runtime, outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: publish.result.packageRef,
    },
  });
  assert.equal(spawned.ok, true);
  assert.equal(spawned.result.execution.status, "ok");
  assert.equal(spawned.result.execution.entrypoint, "main");
  assert.equal(spawned.result.execution.returnValue, null);
  assert.equal(spawned.result.execution.stdout, "hello from stdout\n");
  assert.equal(spawned.result.execution.stderr, "hello from stderr\n");

  const stdioHandles = spawned.result.handles.filter((handle) =>
    ["stdin", "stdout", "stderr"].includes(handle.type),
  );
  assert.equal(stdioHandles.length, 3);

  const stdoutPipe = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.open",
    payload: {
      instanceId: spawned.result.instanceId,
      stream: "stdout",
    },
  });
  assert.equal(stdoutPipe.ok, true);

  const stderrPipe = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.open",
    payload: {
      instanceId: spawned.result.instanceId,
      stream: "stderr",
    },
  });
  assert.equal(stderrPipe.ok, true);

  const stdoutRead = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.read",
    payload: {
      pipeId: stdoutPipe.result.pipe.pipeId,
    },
  });
  assert.equal(stdoutRead.ok, true);
  assert.equal(stdoutRead.result.readCount, 1);
  assert.equal(stdoutRead.result.chunks[0].data, "hello from stdout\n");

  const stderrRead = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.read",
    payload: {
      pipeId: stderrPipe.result.pipe.pipeId,
    },
  });
  assert.equal(stderrRead.ok, true);
  assert.equal(stderrRead.result.readCount, 1);
  assert.equal(stderrRead.result.chunks[0].data, "hello from stderr\n");
});

test("phase1: trace import decodes AssemblyScript message text on stdout", async () => {
  const { runtime, outbound } = createRuntime();
  await boot(runtime, outbound);

  const appId = "user.phase1-trace";
  const moduleBase64 = createTraceProbeModuleBase64({
    message: "hello from AssemblyScript",
    value: 8,
  });

  const publish = await invoke(runtime, outbound, {
    method: "kernel.package.publish",
    payload: {
      channel: "user",
      appId,
      manifest: {
        id: appId,
        name: "Phase1 Trace Probe",
        version: "0.1.0",
        entry: "module.wasm",
        requiredCapabilities: ["log", "ipc"],
      },
      module: moduleBase64,
      moduleEncoding: "base64",
    },
  });
  assert.equal(publish.ok, true);

  const spawned = await invoke(runtime, outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: publish.result.packageRef,
    },
  });
  assert.equal(spawned.ok, true);
  assert.equal(spawned.result.execution.status, "ok");
  assert.equal(spawned.result.execution.stdout, "hello from AssemblyScript 8\n");
});

test("phase1: trace import tolerates tagged message pointers", async () => {
  const { runtime, outbound } = createRuntime();
  await boot(runtime, outbound);

  const appId = "user.phase1-trace-tagged";
  const moduleBase64 = createTraceProbeModuleBase64({
    message: "hello from tagged pointer",
    value: 8,
    taggedPointer: true,
  });

  const publish = await invoke(runtime, outbound, {
    method: "kernel.package.publish",
    payload: {
      channel: "user",
      appId,
      manifest: {
        id: appId,
        name: "Phase1 Trace Tagged Probe",
        version: "0.1.0",
        entry: "module.wasm",
        requiredCapabilities: ["log", "ipc"],
      },
      module: moduleBase64,
      moduleEncoding: "base64",
    },
  });
  assert.equal(publish.ok, true);

  const spawned = await invoke(runtime, outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: publish.result.packageRef,
    },
  });
  assert.equal(spawned.ok, true);
  assert.equal(spawned.result.execution.status, "ok");
  assert.equal(spawned.result.execution.stdout, "hello from tagged pointer 8\n");
});

test("phase1: spawn stdin seed is consumed through fd_read and surfaced on stdout", async () => {
  const { runtime, outbound } = createRuntime();
  await boot(runtime, outbound);

  const appId = "user.phase1-stdio-echo";
  const moduleBase64 = createWasiEchoProbeModuleBase64();

  const publish = await invoke(runtime, outbound, {
    method: "kernel.package.publish",
    payload: {
      channel: "user",
      appId,
      manifest: {
        id: appId,
        name: "Phase1 Stdio Echo Probe",
        version: "0.1.0",
        entry: "module.wasm",
        requiredCapabilities: ["log", "ipc"],
      },
      module: moduleBase64,
      moduleEncoding: "base64",
    },
  });
  assert.equal(publish.ok, true);

  const stdinText = "echo-from-stdin\n";
  const spawned = await invoke(runtime, outbound, {
    method: "kernel.spawn",
    payload: {
      packageRef: publish.result.packageRef,
      stdio: {
        stdin: stdinText,
        stdinEncoding: "utf8",
      },
    },
  });
  assert.equal(spawned.ok, true);
  assert.equal(spawned.result.execution.status, "ok");
  assert.equal(spawned.result.execution.stdout, stdinText);

  const stdoutPipe = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.open",
    payload: {
      instanceId: spawned.result.instanceId,
      stream: "stdout",
    },
  });
  assert.equal(stdoutPipe.ok, true);

  const stdoutRead = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.read",
    payload: {
      pipeId: stdoutPipe.result.pipe.pipeId,
      limit: 4,
    },
  });
  assert.equal(stdoutRead.ok, true);
  assert.equal(stdoutRead.result.readCount, 1);
  assert.equal(stdoutRead.result.chunks[0].data, stdinText);
});

test("phase1: stdio pipe open/close and queue backpressure are deterministic", async () => {
  const { runtime, outbound } = createRuntime({
    maxStdioPipeQueueDepth: 2,
    maxStdioPipeChunkBytes: 4,
  });
  await boot(runtime, outbound);

  const spawned = await spawn(runtime, outbound);
  const instanceId = spawned.instanceId;

  const stdinOpen = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.open",
    payload: {
      instanceId,
      stream: "stdin",
    },
  });
  assert.equal(stdinOpen.ok, true);
  const stdinPipeId = stdinOpen.result.pipe.pipeId;

  const duplicateOpen = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.open",
    payload: {
      instanceId,
      stream: "stdin",
    },
  });
  assert.equal(duplicateOpen.ok, false);
  assert.equal(duplicateOpen.error.code, "E_STATE");

  const write1 = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.write",
    payload: {
      pipeId: stdinPipeId,
      data: "abcd",
      encoding: "utf8",
    },
  });
  assert.equal(write1.ok, true);
  assert.equal(write1.result.wroteChunks, 1);

  const write2 = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.write",
    payload: {
      pipeId: stdinPipeId,
      data: "efgh",
      encoding: "utf8",
    },
  });
  assert.equal(write2.ok, true);
  assert.equal(write2.result.wroteChunks, 1);

  const write3 = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.write",
    payload: {
      pipeId: stdinPipeId,
      data: "ijkl",
      encoding: "utf8",
    },
  });
  assert.equal(write3.ok, false);
  assert.equal(write3.error.code, "E_QUEUE_FULL");

  const closed = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.close",
    payload: {
      pipeId: stdinPipeId,
    },
  });
  assert.equal(closed.ok, true);

  const writeAfterClose = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.write",
    payload: {
      pipeId: stdinPipeId,
      data: "after-close",
      encoding: "utf8",
    },
  });
  assert.equal(writeAfterClose.ok, false);
  assert.equal(writeAfterClose.error.code, "E_STDIO");

  const reopened = await invoke(runtime, outbound, {
    method: "kernel.stdio.pipe.open",
    payload: {
      instanceId,
      stream: "stdin",
    },
  });
  assert.equal(reopened.ok, true);
});

test("phase1: default stdout queue preserves burst trace output before pipes are attached", async () => {
  const { runtime } = createRuntime();
  const instance = {
    stdio: runtime.createInstanceStdioState("app-burst"),
  };
  const stdoutStream = instance.stdio.streams.stdout;
  const burstLineCount = 420;

  for (let index = 0; index < burstLineCount; index += 1) {
    runtime.appendInstanceStdioOutput(instance, "stdout", `circle.pixel ${index} ${index}\n`, "env.trace");
  }

  assert.equal(stdoutStream.droppedChunks, 0);
  assert.equal(stdoutStream.queue.length, burstLineCount);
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
