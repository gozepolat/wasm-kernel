import { assertEnvelope } from "../shared/ipc.js";
import { KernelRuntime } from "./runtime.js";

const params = new URL(self.location.href).searchParams;
const runtime = new KernelRuntime({
  postMessage: (envelope) => self.postMessage(envelope),
  failBoot: params.get("failBoot") === "1",
  requestedRuntimeMode: params.get("mode") === "performance" ? "performance" : "baseline",
  crossOriginIsolated: Boolean(self.crossOriginIsolated),
});

runtime.start();

self.onmessage = async (event) => {
  const data = event.data;
  if (data && typeof data === "object" && data.type === "IPC_SHARED_NOTIFY") {
    try {
      await runtime.handleSharedIpcNotify();
    } catch (error) {
      runtime.reportProtocolError(error);
    }
    return;
  }

  try {
    const envelope = assertEnvelope(data);
    await runtime.handleEnvelope(envelope);
  } catch (error) {
    runtime.reportProtocolError(error);
  }
};
