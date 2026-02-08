import { assertEnvelope } from "../shared/ipc.js";
import { KernelRuntime } from "./runtime.js";

const params = new URL(self.location.href).searchParams;
const runtime = new KernelRuntime({
  postMessage: (envelope) => self.postMessage(envelope),
  failBoot: params.get("failBoot") === "1",
});

runtime.start();

self.onmessage = async (event) => {
  try {
    const envelope = assertEnvelope(event.data);
    await runtime.handleEnvelope(envelope);
  } catch (error) {
    runtime.reportProtocolError(error);
  }
};
