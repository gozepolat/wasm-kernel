import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createEnvelope } from "../src/shared/ipc.js";
import { KernelRuntime } from "../src/worker/runtime.js";
import { createLocalFetch, TEST_RUNTIME_URL } from "./test-utils.mjs";

let requestCounter = 0;
let namespaceCounter = 0;

function nextNamespace(prefix = "phase6") {
  namespaceCounter += 1;
  return `${prefix}-${namespaceCounter}`;
}

function takeResponse(outbound, requestId) {
  const response = outbound.find((message) => message.method === "ipc.response" && message.requestId === requestId);
  assert.ok(response, `missing response for ${requestId}`);
  return response.payload;
}

async function invoke(runtime, outbound, { method, payload = {}, from = "shell" }) {
  requestCounter += 1;
  const requestId = `phase6-${requestCounter}`;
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

function createHarness(runtimeOptions = {}) {
  const outbound = [];
  const runtime = new KernelRuntime({
    postMessage: (message) => outbound.push(structuredClone(message)),
    fetchImpl: createLocalFetch(import.meta.url),
    runtimeUrl: TEST_RUNTIME_URL,
    storageNamespace: nextNamespace("phase6-runtime"),
    ...runtimeOptions,
  });
  return { runtime, outbound };
}

async function boot(runtime, outbound) {
  runtime.start();
  assert.equal(outbound[0]?.method, "worker.ready");
  const ack = await invoke(runtime, outbound, {
    method: "worker.ack",
    payload: { shell: "phase6-shell" },
  });
  assert.equal(ack.ok, true);
}

test("phase6: baseline defaults hold and performance mode cleanly falls back without isolation", async () => {
  const baselineHarness = createHarness({
    requestedRuntimeMode: "baseline",
    crossOriginIsolated: false,
  });
  baselineHarness.runtime.start();
  const baselineReady = baselineHarness.outbound[0];
  assert.equal(baselineReady.method, "worker.ready");
  assert.equal(baselineReady.payload.runtimeMode.requested, "baseline");
  assert.equal(baselineReady.payload.runtimeMode.selected, "baseline");
  assert.equal(baselineReady.payload.runtimeMode.transport, "postMessage");
  assert.equal(baselineReady.payload.runtimeMode.reason, null);
  await invoke(baselineHarness.runtime, baselineHarness.outbound, {
    method: "worker.ack",
    payload: { shell: "phase6-shell" },
  });

  const perfFallbackHarness = createHarness({
    requestedRuntimeMode: "performance",
    crossOriginIsolated: false,
  });
  perfFallbackHarness.runtime.start();
  const fallbackReady = perfFallbackHarness.outbound[0];
  assert.equal(fallbackReady.method, "worker.ready");
  assert.equal(fallbackReady.payload.runtimeMode.requested, "performance");
  assert.equal(fallbackReady.payload.runtimeMode.selected, "baseline");
  assert.equal(fallbackReady.payload.runtimeMode.transport, "postMessage");
  assert.equal(fallbackReady.payload.runtimeMode.reason, "crossOriginIsolated=false");
  await invoke(perfFallbackHarness.runtime, perfFallbackHarness.outbound, {
    method: "worker.ack",
    payload: { shell: "phase6-shell" },
  });
});

test("phase6: default signature policy keeps unsigned stable installs working", async () => {
  const { runtime, outbound } = createHarness();
  await boot(runtime, outbound);

  const install = await invoke(runtime, outbound, {
    method: "kernel.package.install",
    payload: {
      channel: "stable",
      appId: "demo.ping-logger",
    },
  });
  assert.equal(install.ok, true);
  assert.equal(install.result.packageRef.channel, "stable");
  assert.equal(install.result.packageRef.appId, "demo.ping-logger");
});

test("phase6: stable channel keeps immutable digest-addressed artifact URLs", async () => {
  const pointer = JSON.parse(await readFile(new URL("../src/channels/stable.json", import.meta.url), "utf8"));
  assert.equal(pointer.schema, "web-kernel.channel.v1");
  assert.equal(pointer.channel, "stable");
  assert.equal(typeof pointer.updatedAt, "string");
  assert.ok(pointer.updatedAt.length > 0);
  assert.ok(pointer.apps && typeof pointer.apps === "object");

  for (const [appId, appEntry] of Object.entries(pointer.apps)) {
    assert.equal(typeof appId, "string");
    assert.ok(appId.length > 0);
    assert.ok(appEntry && typeof appEntry === "object");

    for (const [kind, fileName] of [
      ["manifest", "manifest.json"],
      ["module", "module.wasm"],
    ]) {
      const descriptor = appEntry[kind];
      assert.ok(descriptor && typeof descriptor === "object", `missing ${kind} descriptor on ${appId}`);
      assert.match(descriptor.digest, /^sha256:([a-f0-9]{64})$/i, `${appId} ${kind} digest is invalid`);
      const digestHex = descriptor.digest.slice("sha256:".length).toLowerCase();
      assert.equal(typeof descriptor.url, "string", `${appId} ${kind} url must be string`);
      assert.equal(descriptor.url.includes("?"), false, `${appId} ${kind} url must not include query`);
      assert.equal(descriptor.url.includes("#"), false, `${appId} ${kind} url must not include hash`);
      assert.equal(
        descriptor.url,
        `../apps/sha256/${digestHex}/${fileName}`,
        `${appId} ${kind} url must be digest-addressed`,
      );
    }
  }
});

test("phase6: versioned bundle budgets cover critical loader and worker artifacts", async () => {
  const config = JSON.parse(await readFile(new URL("../config/budgets.json", import.meta.url), "utf8"));
  assert.equal(config.schema, "web-kernel.budgets.v1");
  assert.equal(typeof config.version, "string");
  assert.ok(config.version.length > 0);
  assert.ok(config.policy && typeof config.policy === "object");
  assert.ok(Array.isArray(config.policy.allowedReasonCodes));
  assert.ok(config.policy.allowedReasonCodes.length > 0);
  assert.ok(Array.isArray(config.changes));
  assert.ok(config.changes.length > 0);
  assert.ok(config.limits && typeof config.limits === "object");
  assert.ok(config.groups && typeof config.groups === "object");

  for (const filePath of [
    "dist/shell/loader.js",
    "dist/worker/kernel.worker.js",
    "dist/worker/runtime.js",
    "dist/worker/storage.js",
  ]) {
    assert.equal(Number.isInteger(config.limits[filePath]), true, `${filePath} budget must be an integer`);
    assert.ok(config.limits[filePath] > 0, `${filePath} budget must be > 0`);
  }

  assert.ok(config.groups["worker-critical-path"], "missing worker-critical-path group budget");
  assert.ok(config.groups["shell-critical-path"], "missing shell-critical-path group budget");

  const currentChange = config.changes.find((entry) => entry?.version === config.version);
  assert.ok(currentChange, "missing budget change entry for current version");
  assert.equal(typeof currentChange.reasonCode, "string");
  assert.ok(config.policy.allowedReasonCodes.includes(currentChange.reasonCode));
  assert.equal(typeof currentChange.summary, "string");
  assert.ok(currentChange.summary.length > 0);
});
