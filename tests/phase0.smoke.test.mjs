import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createEnvelope } from "../src/shared/ipc.js";
import { KernelRuntime } from "../src/worker/runtime.js";
import { createLocalFetch, TEST_RUNTIME_URL } from "./test-utils.mjs";

function takeResponse(messages, requestId) {
  const response = messages.find((message) => message.requestId === requestId && message.method === "ipc.response");
  assert.ok(response, `missing response for ${requestId}`);
  return response;
}

test("phase0 smoke: boot -> install -> spawn -> IPC -> log", async () => {
  const loaderSource = await readFile(new URL("../src/shell/loader.js", import.meta.url), "utf8");
  const workerStartMatches = loaderSource.match(/\bnew Worker\s*\(/g) ?? [];
  assert.equal(workerStartMatches.length, 1, "expected exactly one worker bootstrap in loader");

  const channel = JSON.parse(await readFile(new URL("../src/channels/stable.json", import.meta.url), "utf8"));
  assert.equal(channel.schema, "web-kernel.channel.v1");
  assert.ok(channel.apps["demo.ping-logger"], "expected stable channel entry for demo app");
  assert.ok(channel.apps["user.terminal"], "expected stable channel entry for terminal package");
  assert.ok(channel.apps["user.editor"], "expected stable channel entry for editor package");
  assert.ok(channel.apps["user.compiler"], "expected stable channel entry for compiler package");
  assert.ok(channel.apps["user.screen"], "expected stable channel entry for screen package");
  assert.ok(
    loaderSource.includes("app.compile [--lang <wks|assemblyscript>] <scriptPath> <appId> [channel]"),
    "expected terminal help coverage for app.compile",
  );
  assert.ok(
    loaderSource.includes("ls /home/user_id/example_apps/assemblyscript"),
    "expected terminal help coverage for seeded example workspace",
  );
  assert.ok(
    loaderSource.includes("TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_PROGRAMS"),
    "expected seeded AssemblyScript example definitions in loader",
  );
  assert.ok(loaderSource.includes("queueTerminalAutoCanvasLine"), "expected auto-canvas parser for stdout draw commands");
  assert.ok(
    loaderSource.includes("screen.pixel X Y [color]"),
    "expected example guidance for auto-canvas screen.pixel protocol",
  );
  assert.ok(
    loaderSource.includes("decision += 2 * (y - x) + 1;"),
    "expected circle plotter midpoint decision update to use canonical step formula",
  );
  assert.ok(
    !loaderSource.includes("\"      decision += 2 * (y - x + 1);\","),
    "expected stale circle plotter midpoint source line to be removed",
  );
  for (const fileName of ["hello_trace.ts", "fibonacci_trace.ts", "prime_scan.ts", "circle_plotter.ts"]) {
    assert.ok(loaderSource.includes(fileName), `expected example source entry for ${fileName}`);
  }
  assert.ok(loaderSource.includes("screen.open [name] [width] [height]"), "expected terminal help coverage for screen.open");
  const shellHtml = await readFile(new URL("../src/shell/index.html", import.meta.url), "utf8");
  assert.ok(shellHtml.includes("\"assemblyscript/asc\""), "expected import map entry for assemblyscript/asc");

  const outbound = [];
  const runtime = new KernelRuntime({
    postMessage: (message) => {
      outbound.push(structuredClone(message));
    },
    fetchImpl: createLocalFetch(import.meta.url),
    runtimeUrl: TEST_RUNTIME_URL,
  });

  runtime.start();
  assert.equal(outbound[0].method, "worker.ready");

  await runtime.handleEnvelope(
    createEnvelope({
      from: "shell",
      to: "kernel",
      method: "worker.ack",
      requestId: "req-ack",
      payload: { shell: "test-shell" },
    }),
  );
  const ackResponse = takeResponse(outbound, "req-ack");
  assert.equal(ackResponse.payload.ok, true);
  assert.equal(ackResponse.payload.result.acknowledged, true);

  await runtime.handleEnvelope(
    createEnvelope({
      from: "shell",
      to: "kernel",
      method: "kernel.package.install",
      requestId: "req-install",
      payload: {
        channel: "stable",
        appId: "demo.ping-logger",
      },
    }),
  );
  const installResponse = takeResponse(outbound, "req-install");
  assert.equal(installResponse.payload.ok, true);

  const packageRef = installResponse.payload.result.packageRef;
  assert.equal(packageRef.channel, "stable");
  assert.equal(packageRef.appId, "demo.ping-logger");

  await runtime.handleEnvelope(
    createEnvelope({
      from: "shell",
      to: "kernel",
      method: "kernel.spawn",
      requestId: "req-spawn",
      payload: {
        packageRef,
      },
    }),
  );
  const spawnResponse = takeResponse(outbound, "req-spawn");
  assert.equal(spawnResponse.payload.ok, true);
  const instanceId = spawnResponse.payload.result.instanceId;
  assert.ok(instanceId.startsWith("app-"));
  assert.deepEqual(spawnResponse.payload.result.capabilities, ["log", "ipc"]);

  await runtime.handleEnvelope(
    createEnvelope({
      from: "shell",
      to: "kernel",
      method: "kernel.app.ping",
      requestId: "req-ping",
      payload: {
        instanceId,
        message: "ping-from-test",
      },
    }),
  );
  const pingResponse = takeResponse(outbound, "req-ping");
  assert.equal(pingResponse.payload.ok, true);
  assert.equal(pingResponse.payload.result.reply, "pong");
  assert.equal(pingResponse.payload.result.echo, "ping-from-test");

  await runtime.handleEnvelope(
    createEnvelope({
      from: "shell",
      to: "kernel",
      method: "kernel.app.net.request",
      requestId: "req-net",
      payload: {
        instanceId,
        url: "https://example.com",
      },
    }),
  );
  const deniedNetResponse = takeResponse(outbound, "req-net");
  assert.equal(deniedNetResponse.payload.ok, false);
  assert.equal(deniedNetResponse.payload.error.code, "E_CAPABILITY");

  const logEvent = outbound.find(
    (message) =>
      message.method === "log.event" &&
      message.payload &&
      message.payload.instanceId === instanceId &&
      message.payload.message === "ping received by demo app",
  );
  assert.ok(logEvent, "expected app log event in outbound stream");
});
