import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { KernelRuntime } from "../src/worker/runtime.js";

const MODE_ALLOW_UNSIGNED = "allow-unsigned";
const MODE_REQUIRE_TRUSTED = "require-trusted";
const POLICY_PROFILES = new Set(["release", "dev", "custom"]);

function usage() {
  console.error("Usage: node tools/validate-signature-policy.mjs <policy-json> [release|dev|custom]");
}

function inferProfile(policyPathArg) {
  if (policyPathArg.endsWith("signature-policy.release.json")) {
    return "release";
  }
  if (policyPathArg.endsWith("signature-policy.dev.json")) {
    return "dev";
  }
  return "custom";
}

function countRequireTrustedRules(policy, summary) {
  let total = summary.defaultMode === MODE_REQUIRE_TRUSTED ? 1 : 0;
  const channels = policy.channels && typeof policy.channels === "object" ? Object.values(policy.channels) : [];
  const apps = policy.apps && typeof policy.apps === "object" ? Object.values(policy.apps) : [];
  for (const rule of [...channels, ...apps]) {
    if (rule && typeof rule === "object" && rule.mode === MODE_REQUIRE_TRUSTED) {
      total += 1;
    }
  }
  return total;
}

function validateProfileSemantics(policy, summary, requestedProfile) {
  const declaredProfile = typeof policy.profile === "string" && policy.profile.length > 0 ? policy.profile : "custom";
  if (requestedProfile !== "custom" && declaredProfile !== requestedProfile) {
    throw new Error(
      `[signature-policy] expected profile='${requestedProfile}', got profile='${declaredProfile}' in policy file`,
    );
  }

  const requireTrustedRuleCount = countRequireTrustedRules(policy, summary);
  if (requestedProfile === "release") {
    if (summary.trustedKeyIds.length === 0) {
      throw new Error("[signature-policy] release profile requires at least one trusted key");
    }
    if (requireTrustedRuleCount === 0) {
      throw new Error(
        "[signature-policy] release profile must require trusted signatures via defaultMode or channel/app rules",
      );
    }
  }

  if (requestedProfile === "dev" && summary.defaultMode !== MODE_ALLOW_UNSIGNED) {
    throw new Error("[signature-policy] dev profile must keep defaultMode=allow-unsigned");
  }

  return {
    requestedProfile,
    declaredProfile,
    requireTrustedRuleCount,
  };
}

async function main() {
  const policyPathArg = process.argv[2];
  if (!policyPathArg) {
    usage();
    process.exitCode = 1;
    return;
  }
  const requestedProfile = process.argv[3] ?? inferProfile(policyPathArg);
  if (!POLICY_PROFILES.has(requestedProfile)) {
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
  let profileSummary;
  try {
    profileSummary = validateProfileSemantics(policy, summary, requestedProfile);
  } catch (error) {
    console.error(`[signature-policy] profile validation failed for ${policyPathArg}`);
    console.error(error);
    process.exitCode = 1;
    return;
  }

  console.log(`[signature-policy] validated ${policyPathArg}`);
  console.log(`[signature-policy] profile=${profileSummary.requestedProfile} (declared=${profileSummary.declaredProfile})`);
  console.log(`[signature-policy] defaultMode=${summary.defaultMode}`);
  console.log(`[signature-policy] trustedKeyIds=${summary.trustedKeyIds.join(",") || "(none)"}`);
  console.log(`[signature-policy] channelRules=${summary.channelRules.join(",") || "(none)"}`);
  console.log(`[signature-policy] appRules=${summary.appRules.join(",") || "(none)"}`);
  console.log(`[signature-policy] requireTrustedRuleCount=${profileSummary.requireTrustedRuleCount}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
