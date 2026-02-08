import assert from "node:assert/strict";
import test from "node:test";

import { createEnvelope } from "../src/shared/ipc.js";
import { KernelRuntime } from "../src/worker/runtime.js";
import { createLocalFetch, TEST_RUNTIME_URL } from "./test-utils.mjs";

let requestCounter = 0;
let namespaceCounter = 0;

function nextNamespace(prefix = "phase4") {
  namespaceCounter += 1;
  return `${prefix}-${namespaceCounter}`;
}

function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function makeResponse(status, body = new Uint8Array(), headers = {}) {
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
  const headerEntries = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), String(value)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      forEach(callback) {
        for (const [key, value] of headerEntries.entries()) {
          callback(value, key);
        }
      },
    },
    async arrayBuffer() {
      return toArrayBuffer(bytes);
    },
  };
}

async function waitWithSignal(ms, signal) {
  if (ms <= 0) {
    return;
  }

  await new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);

    function onAbort() {
      clearTimeout(timeoutId);
      const error = new Error("aborted");
      error.name = "AbortError";
      reject(error);
    }

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function createNetworkFetch() {
  const localFetch = createLocalFetch(import.meta.url);

  return async (input, init = {}) => {
    const rawUrl = typeof input === "string" ? input : input?.url;
    const url = new URL(rawUrl, TEST_RUNTIME_URL);

    if (url.hostname === "api.test") {
      if (url.pathname === "/allowed/ok") {
        return makeResponse(200, new TextEncoder().encode("ok-from-api"), {
          "content-type": "text/plain",
        });
      }

      if (url.pathname === "/allowed/echo" && init.method === "POST") {
        const body = init.body instanceof Uint8Array ? init.body : new Uint8Array();
        return makeResponse(201, body, {
          "content-type": "application/octet-stream",
        });
      }

      if (url.pathname === "/allowed/slow") {
        await waitWithSignal(80, init.signal);
        return makeResponse(200, new TextEncoder().encode("late"));
      }

      if (url.pathname === "/allowed/large") {
        return makeResponse(200, new Uint8Array(5000).fill(65));
      }

      return makeResponse(404, new TextEncoder().encode("not-found"));
    }

    return localFetch(input, init);
  };
}

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  static scenarios = [];
  static instances = [];

  static reset() {
    this.scenarios = [];
    this.instances = [];
  }

  static enqueueScenario(scenario) {
    this.scenarios.push(scenario);
  }

  constructor(url, protocols) {
    this.url = url;
    this.protocol = "";
    this.readyState = FakeWebSocket.CONNECTING;
    this.binaryType = "blob";
    this.sent = [];
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;

    this._scenario = FakeWebSocket.scenarios.shift() ?? {};
    this._protocols = Array.isArray(protocols) ? protocols : protocols ? [protocols] : [];
    FakeWebSocket.instances.push(this);

    setTimeout(() => {
      if (this._scenario.connectFail) {
        this.readyState = FakeWebSocket.CLOSED;
        this.onerror?.({ message: "connect-failed" });
        this.onclose?.({ code: 1006, reason: "connect-failed", wasClean: false });
        return;
      }

      this.readyState = FakeWebSocket.OPEN;
      this.protocol = this._protocols[0] ?? "";
      this.onopen?.({ type: "open" });

      for (const message of this._scenario.initialMessages ?? []) {
        this.emitIncoming(message);
      }
    }, this._scenario.openDelayMs ?? 0);
  }

  send(data) {
    if (this.readyState !== FakeWebSocket.OPEN) {
      throw new Error("socket not open");
    }
    this.sent.push(data);

    if (this._scenario.echo) {
      setTimeout(() => {
        this.emitIncoming(data);
      }, 0);
    }
  }

  close(code = 1000, reason = "") {
    if (this.readyState === FakeWebSocket.CLOSED) {
      return;
    }

    this.readyState = FakeWebSocket.CLOSING;
    setTimeout(() => {
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.({ code, reason, wasClean: true });
    }, 0);
  }

  emitIncoming(data) {
    if (this.readyState !== FakeWebSocket.OPEN) {
      return;
    }
    this.onmessage?.({ data });
  }
}

function takeResponse(outbound, requestId) {
  const response = outbound.find((message) => message.method === "ipc.response" && message.requestId === requestId);
  assert.ok(response, `missing response for ${requestId}`);
  return response.payload;
}

async function invoke(runtime, outbound, { method, payload = {}, from = "shell" }) {
  requestCounter += 1;
  const requestId = `phase4-${requestCounter}`;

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
    payload: { shell: "phase4-test-shell" },
  });
  assert.equal(ack.ok, true);
}

async function createBootedRuntime({ fetchImpl = createNetworkFetch(), webSocketImpl = null } = {}) {
  const outbound = [];
  const runtime = new KernelRuntime({
    postMessage: (message) => outbound.push(structuredClone(message)),
    fetchImpl,
    webSocketImpl,
    runtimeUrl: TEST_RUNTIME_URL,
    storageNamespace: nextNamespace(),
    maxWsQueueDepth: 1,
  });
  await boot(runtime, outbound);
  return { runtime, outbound };
}

async function installApp(runtime, outbound, appId) {
  const installed = await invoke(runtime, outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId,
    },
  });
  assert.equal(installed.ok, true, `install failed for ${appId}`);
  return installed.result.packageRef;
}

async function spawnApp(runtime, outbound, appId) {
  const packageRef = await installApp(runtime, outbound, appId);
  const spawned = await invoke(runtime, outbound, {
    method: "kernel.spawn",
    payload: { packageRef },
  });
  assert.equal(spawned.ok, true, `spawn failed for ${appId}`);
  return spawned.result;
}

function nextTick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("phase4: network capabilities are granted by manifest and exposed in handle inspection", async () => {
  const { runtime, outbound } = await createBootedRuntime();

  const netApp = await spawnApp(runtime, outbound, "demo.net-client");
  assert.deepEqual(netApp.capabilities, ["log", "ipc", "net:http", "net:ws"]);

  const netHandles = await invoke(runtime, outbound, {
    method: "kernel.handles.list",
    payload: { instanceId: netApp.instanceId },
  });
  assert.equal(netHandles.ok, true);

  const httpHandle = netHandles.result.handles.find((handle) => handle.type === "net:http");
  const wsHandle = netHandles.result.handles.find((handle) => handle.type === "net:ws");
  assert.ok(httpHandle, "missing net:http handle");
  assert.ok(wsHandle, "missing net:ws handle");
  assert.deepEqual(httpHandle.rights, ["request"]);
  assert.deepEqual(wsHandle.rights, ["close", "connect", "recv", "send"]);
  assert.deepEqual(httpHandle.policy.allowedOrigins, ["https://api.test"]);
  assert.deepEqual(wsHandle.policy.allowedOrigins, ["wss://ws.test"]);

  const pingApp = await spawnApp(runtime, outbound, "demo.ping-logger");
  const pingHandles = await invoke(runtime, outbound, {
    method: "kernel.handles.list",
    payload: { instanceId: pingApp.instanceId },
  });
  assert.equal(pingHandles.ok, true);
  assert.equal(
    pingHandles.result.handles.some((handle) => handle.type.startsWith("net:")),
    false,
    "legacy app unexpectedly received network handles",
  );
});

test("phase4: HTTP requests enforce capability and policy with deterministic outcomes", async () => {
  const { runtime, outbound } = await createBootedRuntime();
  const netApp = await spawnApp(runtime, outbound, "demo.net-client");
  const pingApp = await spawnApp(runtime, outbound, "demo.ping-logger");

  const allowed = await invoke(runtime, outbound, {
    method: "kernel.net.http.request",
    payload: {
      instanceId: netApp.instanceId,
      url: "https://api.test/allowed/ok",
      method: "GET",
      headers: {
        "x-test": "1",
      },
      responseEncoding: "utf8",
      timeoutMs: 200,
    },
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.result.status, 200);
  assert.equal(allowed.result.body.data, "ok-from-api");

  const deniedCapability = await invoke(runtime, outbound, {
    method: "kernel.net.http.request",
    payload: {
      instanceId: pingApp.instanceId,
      url: "https://api.test/allowed/ok",
      method: "GET",
    },
  });
  assert.equal(deniedCapability.ok, false);
  assert.equal(deniedCapability.error.code, "E_CAPABILITY");

  const deniedOrigin = await invoke(runtime, outbound, {
    method: "kernel.net.http.request",
    payload: {
      instanceId: netApp.instanceId,
      url: "https://denied.test/allowed/ok",
      method: "GET",
    },
  });
  assert.equal(deniedOrigin.ok, false);
  assert.equal(deniedOrigin.error.code, "E_NET_POLICY");

  const deniedHeader = await invoke(runtime, outbound, {
    method: "kernel.net.http.request",
    payload: {
      instanceId: netApp.instanceId,
      url: "https://api.test/allowed/ok",
      method: "GET",
      headers: {
        authorization: "nope",
      },
    },
  });
  assert.equal(deniedHeader.ok, false);
  assert.equal(deniedHeader.error.code, "E_NET_POLICY");

  const timedOut = await invoke(runtime, outbound, {
    method: "kernel.net.http.request",
    payload: {
      instanceId: netApp.instanceId,
      url: "https://api.test/allowed/slow",
      method: "GET",
      timeoutMs: 20,
    },
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.error.code, "E_NET_TIMEOUT");

  const oversized = await invoke(runtime, outbound, {
    method: "kernel.net.http.request",
    payload: {
      instanceId: netApp.instanceId,
      url: "https://api.test/allowed/large",
      method: "GET",
      timeoutMs: 200,
    },
  });
  assert.equal(oversized.ok, false);
  assert.equal(oversized.error.code, "E_NET_QUOTA");

  const netState = await invoke(runtime, outbound, {
    method: "kernel.net.state",
    payload: {},
  });
  assert.equal(netState.ok, true);
  assert.equal(netState.result.usage.activeHttpRequests, 0);
  assert.ok(netState.result.counters.httpSucceeded >= 1);
  assert.ok(netState.result.counters.httpFailed >= 1);
  assert.ok(netState.result.counters.policyRejected >= 2);
  assert.ok(netState.result.counters.quotaRejected >= 1);

  const netErrorEvent = outbound.find(
    (message) => message.method === "runtime.net" && message.payload?.event === "http.request.error",
  );
  assert.ok(netErrorEvent, "expected runtime.net http.request.error event");
});

test("phase4: websocket lifecycle supports send/recv and stop-time cleanup", async () => {
  FakeWebSocket.reset();
  FakeWebSocket.enqueueScenario({ echo: true });

  const { runtime, outbound } = await createBootedRuntime({
    webSocketImpl: FakeWebSocket,
  });
  const netApp = await spawnApp(runtime, outbound, "demo.net-client");

  const connected = await invoke(runtime, outbound, {
    method: "kernel.net.ws.connect",
    payload: {
      instanceId: netApp.instanceId,
      url: "wss://ws.test/socket/echo",
      protocols: ["chat.v1"],
      timeoutMs: 250,
    },
  });
  assert.equal(connected.ok, true);
  const connectionId = connected.result.connectionId;

  const sentText = await invoke(runtime, outbound, {
    method: "kernel.net.ws.send",
    payload: {
      instanceId: netApp.instanceId,
      connectionId,
      data: "hello-ws",
      encoding: "utf8",
    },
  });
  assert.equal(sentText.ok, true);

  await nextTick();
  const recvText = await invoke(runtime, outbound, {
    method: "kernel.net.ws.recv",
    payload: {
      instanceId: netApp.instanceId,
      connectionId,
    },
  });
  assert.equal(recvText.ok, true);
  assert.equal(recvText.result.message.kind, "text");
  assert.equal(recvText.result.message.data, "hello-ws");

  const sentBinary = await invoke(runtime, outbound, {
    method: "kernel.net.ws.send",
    payload: {
      instanceId: netApp.instanceId,
      connectionId,
      data: new Uint8Array([1, 2, 3, 4]),
    },
  });
  assert.equal(sentBinary.ok, true);

  await nextTick();
  const recvBinary = await invoke(runtime, outbound, {
    method: "kernel.net.ws.recv",
    payload: {
      instanceId: netApp.instanceId,
      connectionId,
    },
  });
  assert.equal(recvBinary.ok, true);
  assert.equal(recvBinary.result.message.kind, "binary");
  const binaryData = Buffer.from(recvBinary.result.message.data, "base64");
  assert.deepEqual(Array.from(binaryData), [1, 2, 3, 4]);

  const stopped = await invoke(runtime, outbound, {
    method: "kernel.stop",
    payload: {
      instanceId: netApp.instanceId,
    },
  });
  assert.equal(stopped.ok, true);
  assert.ok(stopped.result.closedSocketCount >= 1);

  const netState = await invoke(runtime, outbound, {
    method: "kernel.net.state",
    payload: {},
  });
  assert.equal(netState.ok, true);
  assert.equal(netState.result.usage.activeSockets, 0);
});

test("phase4: websocket policy, proxy authorization, and queue overflow fail deterministically", async () => {
  FakeWebSocket.reset();
  FakeWebSocket.enqueueScenario({ echo: false });

  const { runtime, outbound } = await createBootedRuntime({
    webSocketImpl: FakeWebSocket,
  });
  const netApp = await spawnApp(runtime, outbound, "demo.net-client");
  const pingApp = await spawnApp(runtime, outbound, "demo.ping-logger");

  const deniedPath = await invoke(runtime, outbound, {
    method: "kernel.net.ws.connect",
    payload: {
      instanceId: netApp.instanceId,
      url: "wss://ws.test/denied/path",
      protocols: ["chat.v1"],
      timeoutMs: 200,
    },
  });
  assert.equal(deniedPath.ok, false);
  assert.equal(deniedPath.error.code, "E_NET_POLICY");

  const connected = await invoke(runtime, outbound, {
    method: "kernel.net.ws.connect",
    payload: {
      instanceId: netApp.instanceId,
      url: "wss://ws.test/socket/overflow",
      protocols: ["chat.v1"],
      timeoutMs: 200,
    },
  });
  assert.equal(connected.ok, true);
  const connectionId = connected.result.connectionId;

  const unauthorizedProxy = await invoke(runtime, outbound, {
    from: pingApp.instanceId,
    method: "kernel.net.ws.send",
    payload: {
      instanceId: netApp.instanceId,
      connectionId,
      data: "no-proxy-right",
    },
  });
  assert.equal(unauthorizedProxy.ok, false);
  assert.equal(unauthorizedProxy.error.code, "E_CAPABILITY");

  const wsInstance = FakeWebSocket.instances[0];
  wsInstance.emitIncoming("m1");
  wsInstance.emitIncoming("m2");
  await nextTick();

  const recvAfterOverflow = await invoke(runtime, outbound, {
    method: "kernel.net.ws.recv",
    payload: {
      instanceId: netApp.instanceId,
      connectionId,
    },
  });
  assert.equal(recvAfterOverflow.ok, false);
  assert.equal(recvAfterOverflow.error.code, "E_NET_STATE");

  const netState = await invoke(runtime, outbound, {
    method: "kernel.net.state",
    payload: {},
  });
  assert.equal(netState.ok, true);
  assert.ok(netState.result.counters.quotaRejected >= 1);

  const overflowEvent = outbound.find(
    (message) =>
      message.method === "runtime.net" &&
      message.payload?.event === "ws.message.dropped" &&
      message.payload?.reason === "queue-overflow",
  );
  assert.ok(overflowEvent, "expected queue-overflow runtime.net event");
});
