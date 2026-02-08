import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { KernelRuntime } from "../src/worker/runtime.js";

function usage() {
  console.error("Usage: node tools/validate-signature-policy.mjs <policy-json>");
}

async function main() {
  const policyPathArg = process.argv[2];
  if (!policyPathArg) {
    usage();
    process.exitCode = 1;
    return;
  }

  const policyPath = resolve(process.cwd(), policyPathArg);
  const rawPolicy = await readFile(policyPath, "utf8");
  let policy;
  try {
    policy = JSON.parse(rawPolicy);
  } catch (error) {
    console.error(`[signature-policy] invalid JSON in ${policyPathArg}`);
    console.error(error);
    process.exitCode = 1;
    return;
  }

  let runtime;
  try {
    runtime = new KernelRuntime({
      postMessage: () => {},
      signaturePolicy: policy,
    });
  } catch (error) {
    console.error(`[signature-policy] validation failed for ${policyPathArg}`);
    console.error(error);
    process.exitCode = 1;
    return;
  }

  const summary = runtime.describeSignaturePolicy();
  console.log(`[signature-policy] validated ${policyPathArg}`);
  console.log(`[signature-policy] defaultMode=${summary.defaultMode}`);
  console.log(`[signature-policy] trustedKeyIds=${summary.trustedKeyIds.join(",") || "(none)"}`);
  console.log(`[signature-policy] channelRules=${summary.channelRules.join(",") || "(none)"}`);
  console.log(`[signature-policy] appRules=${summary.appRules.join(",") || "(none)"}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
