import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = resolve(rootDir, "dist");
const appsDistDir = resolve(distDir, "apps");
const channelsDistDir = resolve(distDir, "channels");
const budgetsPath = resolve(rootDir, "config/budgets.json");
const browserMatrixPath = resolve(rootDir, "config/browser-matrix.json");
const releaseChecklistPath = resolve(rootDir, "config/release-checklist.json");
const signaturePolicyReleasePath = resolve(rootDir, "config/signature-policy.release.json");
const signaturePolicyDevPath = resolve(rootDir, "config/signature-policy.dev.json");

const CHANNEL_SCHEMA = "web-kernel.channel.v1";
const BUDGET_SCHEMA = "web-kernel.budgets.v1";
const BROWSER_MATRIX_SCHEMA = "web-kernel.browser-matrix.v1";
const RELEASE_CHECKLIST_SCHEMA = "web-kernel.release-checklist.v1";
const SHA256_FIELD_PATTERN = /^sha256:([a-f0-9]{64})$/i;
const SIGNATURE_POLICY_ALLOW_UNSIGNED = "allow-unsigned";
const SIGNATURE_POLICY_REQUIRE_TRUSTED = "require-trusted";
const SIGNATURE_POLICY_MODES = new Set([SIGNATURE_POLICY_ALLOW_UNSIGNED, SIGNATURE_POLICY_REQUIRE_TRUSTED]);
const SIGNATURE_POLICY_ALGORITHMS = new Set(["HS256", "HMAC-SHA256"]);

async function copyTree(source, target) {
  await cp(source, target, { recursive: true });
}

function asObject(value, fieldName) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${fieldName} must be an object`);
  }
  return value;
}

function parseSha256Field(value, fieldName) {
  if (typeof value !== "string") {
    throw new Error(`${fieldName} must be a string`);
  }
  const match = SHA256_FIELD_PATTERN.exec(value);
  if (!match) {
    throw new Error(`${fieldName} must be 'sha256:<64-hex>'`);
  }
  return match[1].toLowerCase();
}

function isPathInside(parentPath, childPath) {
  const rel = relative(parentPath, childPath);
  if (rel === "..") {
    return false;
  }
  if (rel.startsWith(`..${sep}`)) {
    return false;
  }
  return !isAbsolute(rel);
}

async function digestFileSha256Hex(filePath, digestCache) {
  if (digestCache.has(filePath)) {
    return digestCache.get(filePath);
  }
  const bytes = await readFile(filePath);
  const digest = createHash("sha256").update(bytes).digest("hex");
  digestCache.set(filePath, digest);
  return digest;
}

function parseArtifactDescriptor(descriptor, fieldName) {
  const record = asObject(descriptor, fieldName);
  const digest = parseSha256Field(record.digest, `${fieldName}.digest`);
  if (typeof record.url !== "string" || record.url.length === 0) {
    throw new Error(`${fieldName}.url must be a non-empty string`);
  }
  return {
    digest,
    rawUrl: record.url,
  };
}

async function validateChannelPointers() {
  const entries = await readdir(channelsDistDir, { withFileTypes: true });
  const digestCache = new Map();
  let channelCount = 0;
  let appCount = 0;
  let artifactCount = 0;

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) {
      continue;
    }

    channelCount += 1;
    const channelPath = resolve(channelsDistDir, entry.name);
    const channelFileName = entry.name.slice(0, -".json".length);
    const pointer = JSON.parse(await readFile(channelPath, "utf8"));
    const pointerRecord = asObject(pointer, `${entry.name} pointer`);

    if (pointerRecord.schema !== CHANNEL_SCHEMA) {
      throw new Error(`${entry.name} schema must be '${CHANNEL_SCHEMA}'`);
    }
    if (typeof pointerRecord.channel !== "string" || pointerRecord.channel.length === 0) {
      throw new Error(`${entry.name} channel must be a non-empty string`);
    }
    if (pointerRecord.channel !== channelFileName) {
      throw new Error(
        `${entry.name} channel mismatch: expected '${channelFileName}', found '${pointerRecord.channel}'`,
      );
    }

    const apps = asObject(pointerRecord.apps, `${entry.name}.apps`);
    const pointerFileUrl = pathToFileURL(channelPath);

    for (const [appId, appEntryRaw] of Object.entries(apps)) {
      appCount += 1;
      if (typeof appId !== "string" || appId.length === 0) {
        throw new Error(`${entry.name} contains an invalid app id`);
      }

      const appEntry = asObject(appEntryRaw, `${entry.name}.apps['${appId}']`);
      const manifest = parseArtifactDescriptor(appEntry.manifest, `${entry.name}.apps['${appId}'].manifest`);
      const module = parseArtifactDescriptor(appEntry.module, `${entry.name}.apps['${appId}'].module`);

      for (const descriptor of [
        { kind: "manifest", fileName: "manifest.json", ...manifest },
        { kind: "module", fileName: "module.wasm", ...module },
      ]) {
        artifactCount += 1;
        let artifactUrl;
        try {
          artifactUrl = new URL(descriptor.rawUrl, pointerFileUrl);
        } catch (error) {
          throw new Error(
            `${entry.name}.apps['${appId}'].${descriptor.kind}.url is not a valid URL: ${String(error.message)}`,
          );
        }

        if (artifactUrl.protocol !== "file:") {
          throw new Error(
            `${entry.name}.apps['${appId}'].${descriptor.kind}.url must resolve to local dist assets`,
          );
        }
        if (artifactUrl.search || artifactUrl.hash) {
          throw new Error(
            `${entry.name}.apps['${appId}'].${descriptor.kind}.url must not include query/hash for immutable assets`,
          );
        }

        const artifactPath = fileURLToPath(artifactUrl);
        if (!isPathInside(appsDistDir, artifactPath)) {
          throw new Error(
            `${entry.name}.apps['${appId}'].${descriptor.kind}.url escapes dist/apps: ${descriptor.rawUrl}`,
          );
        }

        const expectedPath = resolve(appsDistDir, "sha256", descriptor.digest, descriptor.fileName);
        if (artifactPath !== expectedPath) {
          const expectedRelative = relative(distDir, expectedPath);
          const actualRelative = relative(distDir, artifactPath);
          throw new Error(
            `${entry.name}.apps['${appId}'].${descriptor.kind}.url must target ${expectedRelative}; got ${actualRelative}`,
          );
        }

        await stat(artifactPath);
        const actualDigest = await digestFileSha256Hex(artifactPath, digestCache);
        if (actualDigest !== descriptor.digest) {
          throw new Error(
            `${entry.name}.apps['${appId}'].${descriptor.kind}.digest mismatch: expected sha256:${descriptor.digest}, actual sha256:${actualDigest}`,
          );
        }
      }
    }
  }

  if (channelCount === 0) {
    throw new Error("No channel pointers found in dist/channels");
  }

  return { channelCount, appCount, artifactCount };
}

function ensurePositiveInteger(value, fieldName) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${fieldName} must be a positive integer`);
  }
  return value;
}

function ensureNonEmptyString(value, fieldName) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value;
}

async function resolveFileSizeBytes(relativePathFromRoot) {
  const absolutePath = resolve(rootDir, relativePathFromRoot);
  const stats = await stat(absolutePath);
  if (!stats.isFile()) {
    throw new Error(`${relativePathFromRoot} is not a file`);
  }
  return stats.size;
}

async function validateBudgets() {
  const raw = JSON.parse(await readFile(budgetsPath, "utf8"));
  const config = asObject(raw, "budgets config");
  if (config.schema !== BUDGET_SCHEMA) {
    throw new Error(`config/budgets.json schema must be '${BUDGET_SCHEMA}'`);
  }
  const version = ensureNonEmptyString(config.version, "budgets config version");

  const limits = asObject(config.limits, "budgets config limits");
  const groups = asObject(config.groups, "budgets config groups");
  const policy = asObject(config.policy, "budgets config policy");
  const allowedReasonCodesRaw = Array.isArray(policy.allowedReasonCodes) ? policy.allowedReasonCodes : null;
  if (!allowedReasonCodesRaw || allowedReasonCodesRaw.length === 0) {
    throw new Error("budgets config policy.allowedReasonCodes must be a non-empty string array");
  }
  const allowedReasonCodes = new Set(
    allowedReasonCodesRaw.map((code, index) => ensureNonEmptyString(code, `policy.allowedReasonCodes[${index}]`)),
  );
  const changes = Array.isArray(config.changes) ? config.changes : null;
  if (!changes || changes.length === 0) {
    throw new Error("budgets config changes must be a non-empty array");
  }
  const failures = [];
  let fileLimitCount = 0;
  let groupLimitCount = 0;
  let hasCurrentVersionChange = false;

  for (const [relativePathFromRoot, maxBytesRaw] of Object.entries(limits)) {
    fileLimitCount += 1;
    const maxBytes = ensurePositiveInteger(maxBytesRaw, `limits['${relativePathFromRoot}']`);
    const size = await resolveFileSizeBytes(relativePathFromRoot);
    if (size > maxBytes) {
      failures.push(
        `file ${relativePathFromRoot}: ${size} bytes exceeds budget ${maxBytes} bytes (+${size - maxBytes})`,
      );
    }
  }

  for (const [groupName, groupRaw] of Object.entries(groups)) {
    groupLimitCount += 1;
    const group = asObject(groupRaw, `groups['${groupName}']`);
    const fileList = Array.isArray(group.files) ? group.files : null;
    if (!fileList || fileList.length === 0 || fileList.some((filePath) => typeof filePath !== "string")) {
      throw new Error(`groups['${groupName}'].files must be a non-empty string array`);
    }
    const maxBytes = ensurePositiveInteger(group.maxBytes, `groups['${groupName}'].maxBytes`);
    let totalBytes = 0;
    for (const filePath of fileList) {
      totalBytes += await resolveFileSizeBytes(filePath);
    }
    if (totalBytes > maxBytes) {
      failures.push(
        `group ${groupName}: ${totalBytes} bytes exceeds budget ${maxBytes} bytes (+${totalBytes - maxBytes})`,
      );
    }
  }

  for (const [index, changeRaw] of changes.entries()) {
    const change = asObject(changeRaw, `changes[${index}]`);
    const changeVersion = ensureNonEmptyString(change.version, `changes[${index}].version`);
    const reasonCode = ensureNonEmptyString(change.reasonCode, `changes[${index}].reasonCode`);
    if (!allowedReasonCodes.has(reasonCode)) {
      throw new Error(
        `changes[${index}].reasonCode '${reasonCode}' must be one of: ${Array.from(allowedReasonCodes).join(", ")}`,
      );
    }
    ensureNonEmptyString(change.summary, `changes[${index}].summary`);
    if (changeVersion === version) {
      hasCurrentVersionChange = true;
    }
  }

  if (!hasCurrentVersionChange) {
    throw new Error(`budgets config changes must include an entry for current version '${version}'`);
  }

  if (failures.length > 0) {
    throw new Error(`Bundle budget check failed:\n- ${failures.join("\n- ")}`);
  }

  return { fileLimitCount, groupLimitCount, changeCount: changes.length };
}

function normalizeSignaturePolicyRule(ruleRaw, fieldName, trustedKeyIds) {
  const rule = asObject(ruleRaw, fieldName);
  const mode = ensureNonEmptyString(rule.mode ?? SIGNATURE_POLICY_ALLOW_UNSIGNED, `${fieldName}.mode`);
  if (!SIGNATURE_POLICY_MODES.has(mode)) {
    throw new Error(`${fieldName}.mode must be one of: ${Array.from(SIGNATURE_POLICY_MODES).join(", ")}`);
  }

  let allowedKeyIds = null;
  if (rule.allowedKeyIds !== undefined && rule.allowedKeyIds !== null) {
    if (!Array.isArray(rule.allowedKeyIds) || rule.allowedKeyIds.length === 0) {
      throw new Error(`${fieldName}.allowedKeyIds must be a non-empty string array when provided`);
    }
    allowedKeyIds = rule.allowedKeyIds.map((value, index) =>
      ensureNonEmptyString(value, `${fieldName}.allowedKeyIds[${index}]`),
    );
    for (const keyId of allowedKeyIds) {
      if (!trustedKeyIds.has(keyId)) {
        throw new Error(`${fieldName}.allowedKeyIds references unknown trusted key '${keyId}'`);
      }
    }
  }

  if (mode === SIGNATURE_POLICY_REQUIRE_TRUSTED) {
    const hasTrustedKeys = trustedKeyIds.size > 0;
    const hasAllowedKeys = Array.isArray(allowedKeyIds) && allowedKeyIds.length > 0;
    if (!hasTrustedKeys && !hasAllowedKeys) {
      throw new Error(`${fieldName} requires trusted signatures but no trusted keys are configured`);
    }
  }

  return {
    mode,
    allowedKeyIds,
  };
}

function validateSignaturePolicyConfig(rawPolicy, { expectedProfile = null, requireReleaseHardening = false } = {}) {
  const policy = asObject(rawPolicy, "signature policy");
  const profile = ensureNonEmptyString(policy.profile ?? "custom", "signaturePolicy.profile");
  if (expectedProfile && profile !== expectedProfile) {
    throw new Error(`signaturePolicy.profile must be '${expectedProfile}', got '${profile}'`);
  }

  const defaultMode = ensureNonEmptyString(
    policy.defaultMode ?? SIGNATURE_POLICY_ALLOW_UNSIGNED,
    "signaturePolicy.defaultMode",
  );
  if (!SIGNATURE_POLICY_MODES.has(defaultMode)) {
    throw new Error(
      `signaturePolicy.defaultMode must be one of: ${Array.from(SIGNATURE_POLICY_MODES).join(", ")}`,
    );
  }

  const trustedKeysRaw = asObject(policy.trustedKeys ?? {}, "signaturePolicy.trustedKeys");
  const trustedKeyIds = new Set();
  for (const [keyId, descriptorRaw] of Object.entries(trustedKeysRaw)) {
    ensureNonEmptyString(keyId, "signaturePolicy.trustedKeys keyId");
    const descriptor = asObject(descriptorRaw, `signaturePolicy.trustedKeys['${keyId}']`);
    const alg = ensureNonEmptyString(
      descriptor.alg ?? "HS256",
      `signaturePolicy.trustedKeys['${keyId}'].alg`,
    ).toUpperCase();
    if (!SIGNATURE_POLICY_ALGORITHMS.has(alg)) {
      throw new Error(
        `signaturePolicy.trustedKeys['${keyId}'].alg must be one of: ${Array.from(
          SIGNATURE_POLICY_ALGORITHMS,
        ).join(", ")}`,
      );
    }
    ensureNonEmptyString(
      descriptor.keyBase64 ?? descriptor.key,
      `signaturePolicy.trustedKeys['${keyId}'].keyBase64`,
    );
    trustedKeyIds.add(keyId);
  }

  const channels = asObject(policy.channels ?? {}, "signaturePolicy.channels");
  let requireTrustedRuleCount = defaultMode === SIGNATURE_POLICY_REQUIRE_TRUSTED ? 1 : 0;
  for (const [channelName, rule] of Object.entries(channels)) {
    ensureNonEmptyString(channelName, "signaturePolicy.channels key");
    const normalizedRule = normalizeSignaturePolicyRule(
      rule,
      `signaturePolicy.channels['${channelName}']`,
      trustedKeyIds,
    );
    if (normalizedRule.mode === SIGNATURE_POLICY_REQUIRE_TRUSTED) {
      requireTrustedRuleCount += 1;
    }
  }

  const apps = asObject(policy.apps ?? {}, "signaturePolicy.apps");
  for (const [appRuleName, rule] of Object.entries(apps)) {
    ensureNonEmptyString(appRuleName, "signaturePolicy.apps key");
    const normalizedRule = normalizeSignaturePolicyRule(
      rule,
      `signaturePolicy.apps['${appRuleName}']`,
      trustedKeyIds,
    );
    if (normalizedRule.mode === SIGNATURE_POLICY_REQUIRE_TRUSTED) {
      requireTrustedRuleCount += 1;
    }
  }

  if (requireReleaseHardening) {
    if (trustedKeyIds.size === 0) {
      throw new Error("release signature policy must configure at least one trusted key");
    }
    if (requireTrustedRuleCount === 0) {
      throw new Error(
        "release signature policy must require trusted signatures via defaultMode or channel/app rules",
      );
    }
  }

  return {
    profile,
    trustedKeyCount: trustedKeyIds.size,
    channelRuleCount: Object.keys(channels).length,
    appRuleCount: Object.keys(apps).length,
    requireTrustedRuleCount,
  };
}

function validateBrowserMatrixConfig(rawMatrix) {
  const matrix = asObject(rawMatrix, "browser matrix");
  if (matrix.schema !== BROWSER_MATRIX_SCHEMA) {
    throw new Error(`config/browser-matrix.json schema must be '${BROWSER_MATRIX_SCHEMA}'`);
  }
  ensureNonEmptyString(matrix.version, "browserMatrix.version");
  if (!Array.isArray(matrix.gates) || matrix.gates.length === 0) {
    throw new Error("browserMatrix.gates must be a non-empty array");
  }
  const gateIds = new Set();
  for (const [index, gateRaw] of matrix.gates.entries()) {
    const gate = asObject(gateRaw, `browserMatrix.gates[${index}]`);
    const gateId = ensureNonEmptyString(gate.id, `browserMatrix.gates[${index}].id`);
    ensureNonEmptyString(gate.description, `browserMatrix.gates[${index}].description`);
    gateIds.add(gateId);
  }

  const browsers = asObject(matrix.browsers, "browserMatrix.browsers");
  for (const browserName of ["chromium", "firefox", "safari"]) {
    const browser = asObject(browsers[browserName], `browserMatrix.browsers['${browserName}']`);
    ensureNonEmptyString(browser.channel, `browserMatrix.browsers['${browserName}'].channel`);
    ensureNonEmptyString(browser.minimumVersion, `browserMatrix.browsers['${browserName}'].minimumVersion`);
    if (!Array.isArray(browser.requiredGates) || browser.requiredGates.length === 0) {
      throw new Error(`browserMatrix.browsers['${browserName}'].requiredGates must be a non-empty array`);
    }
    for (const [gateIndex, gateIdRaw] of browser.requiredGates.entries()) {
      const gateId = ensureNonEmptyString(
        gateIdRaw,
        `browserMatrix.browsers['${browserName}'].requiredGates[${gateIndex}]`,
      );
      if (!gateIds.has(gateId)) {
        throw new Error(`browserMatrix.browsers['${browserName}'] references unknown gate '${gateId}'`);
      }
    }
  }

  const execution = asObject(matrix.execution, "browserMatrix.execution");
  ensureNonEmptyString(execution.baselineServeCommand, "browserMatrix.execution.baselineServeCommand");
  ensureNonEmptyString(execution.performanceServeCommand, "browserMatrix.execution.performanceServeCommand");
  ensureNonEmptyString(execution.probeWorkflow, "browserMatrix.execution.probeWorkflow");
  ensureNonEmptyString(execution.evidenceArtifact, "browserMatrix.execution.evidenceArtifact");
  ensureNonEmptyString(execution.cadence, "browserMatrix.execution.cadence");
  ensureNonEmptyString(execution.owner, "browserMatrix.execution.owner");
  ensurePositiveInteger(execution.evidenceRetentionDays, "browserMatrix.execution.evidenceRetentionDays");

  const triageTemplate = asObject(execution.triageTemplate, "browserMatrix.execution.triageTemplate");
  ensureNonEmptyString(triageTemplate.environment, "browserMatrix.execution.triageTemplate.environment");
  ensureNonEmptyString(triageTemplate.reproSteps, "browserMatrix.execution.triageTemplate.reproSteps");
  ensureNonEmptyString(triageTemplate.expectedResult, "browserMatrix.execution.triageTemplate.expectedResult");
  ensureNonEmptyString(triageTemplate.actualResult, "browserMatrix.execution.triageTemplate.actualResult");
  ensureNonEmptyString(triageTemplate.severity, "browserMatrix.execution.triageTemplate.severity");
  ensureNonEmptyString(triageTemplate.rollbackImpact, "browserMatrix.execution.triageTemplate.rollbackImpact");

  return {
    browserCount: Object.keys(browsers).length,
    gateCount: gateIds.size,
  };
}

function validateReleaseChecklistConfig(rawChecklist) {
  const checklist = asObject(rawChecklist, "release checklist");
  if (checklist.schema !== RELEASE_CHECKLIST_SCHEMA) {
    throw new Error(`config/release-checklist.json schema must be '${RELEASE_CHECKLIST_SCHEMA}'`);
  }
  ensureNonEmptyString(checklist.version, "releaseChecklist.version");
  if (!Array.isArray(checklist.gates) || checklist.gates.length === 0) {
    throw new Error("releaseChecklist.gates must be a non-empty array");
  }
  const gateIds = new Set();
  const gateCommands = new Map();
  for (const [index, gateRaw] of checklist.gates.entries()) {
    const gate = asObject(gateRaw, `releaseChecklist.gates[${index}]`);
    const gateId = ensureNonEmptyString(gate.id, `releaseChecklist.gates[${index}].id`);
    ensureNonEmptyString(gate.description, `releaseChecklist.gates[${index}].description`);
    const command = ensureNonEmptyString(gate.command, `releaseChecklist.gates[${index}].command`);
    if (typeof gate.required !== "boolean") {
      throw new Error(`releaseChecklist.gates[${index}].required must be boolean`);
    }
    gateIds.add(gateId);
    gateCommands.set(gateId, command);
  }

  const rollback = asObject(checklist.rollback, "releaseChecklist.rollback");
  ensureNonEmptyString(rollback.decisionGate, "releaseChecklist.rollback.decisionGate");
  if (!Array.isArray(rollback.path) || rollback.path.length === 0) {
    throw new Error("releaseChecklist.rollback.path must be a non-empty string array");
  }
  for (const [index, step] of rollback.path.entries()) {
    ensureNonEmptyString(step, `releaseChecklist.rollback.path[${index}]`);
  }

  for (const requiredGate of ["rollback.pointer-rehearsal", "signature.trust-store-validation"]) {
    if (!gateIds.has(requiredGate)) {
      throw new Error(`releaseChecklist missing required gate '${requiredGate}'`);
    }
  }

  const signatureCommand = gateCommands.get("signature.trust-store-validation");
  if (!signatureCommand.includes("config/signature-policy.release.json")) {
    throw new Error(
      "releaseChecklist signature.trust-store-validation command must validate config/signature-policy.release.json",
    );
  }
  if (!/\srelease(\s|$)/.test(signatureCommand)) {
    throw new Error(
      "releaseChecklist signature.trust-store-validation command must pass an explicit 'release' profile",
    );
  }

  return {
    gateCount: gateIds.size,
  };
}

async function validateOperationalConfigs() {
  const browserMatrix = validateBrowserMatrixConfig(JSON.parse(await readFile(browserMatrixPath, "utf8")));
  const releaseChecklist = validateReleaseChecklistConfig(
    JSON.parse(await readFile(releaseChecklistPath, "utf8")),
  );
  const signaturePolicyRelease = validateSignaturePolicyConfig(
    JSON.parse(await readFile(signaturePolicyReleasePath, "utf8")),
    {
      expectedProfile: "release",
      requireReleaseHardening: true,
    },
  );
  const signaturePolicyDev = validateSignaturePolicyConfig(
    JSON.parse(await readFile(signaturePolicyDevPath, "utf8")),
    {
      expectedProfile: "dev",
      requireReleaseHardening: false,
    },
  );

  return {
    browserMatrix,
    releaseChecklist,
    signaturePolicies: {
      release: signaturePolicyRelease,
      dev: signaturePolicyDev,
    },
  };
}

async function build() {
  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });
  await mkdir(resolve(distDir, "shell"), { recursive: true });

  await cp(resolve(rootDir, "src/shell/loader.js"), resolve(distDir, "shell/loader.js"));
  await cp(resolve(rootDir, "src/shell/windowing.js"), resolve(distDir, "shell/windowing.js"));
  await cp(resolve(rootDir, "src/shell/service-worker.js"), resolve(distDir, "service-worker.js"));
  await copyTree(resolve(rootDir, "src/shared"), resolve(distDir, "shared"));
  await copyTree(resolve(rootDir, "src/worker"), resolve(distDir, "worker"));
  await copyTree(resolve(rootDir, "src/apps"), resolve(distDir, "apps"));
  await copyTree(resolve(rootDir, "src/channels"), resolve(distDir, "channels"));
  await cp(resolve(rootDir, "src/shell/index.html"), resolve(distDir, "index.html"));

  const workerPath = resolve(distDir, "worker/kernel.worker.js");
  await stat(workerPath);
  await stat(resolve(distDir, "channels/stable.json"));
  await stat(resolve(distDir, "service-worker.js"));

  const channelValidation = await validateChannelPointers();
  const budgetValidation = await validateBudgets();
  const configValidation = await validateOperationalConfigs();

  console.log(
    `dist built: ${channelValidation.channelCount} channel pointer(s), ` +
      `${channelValidation.appCount} app pointer(s), ` +
      `${channelValidation.artifactCount} verified artifact reference(s)`,
  );
  console.log(
    `guardrails: ${budgetValidation.fileLimitCount} file budget(s), ` +
      `${budgetValidation.groupLimitCount} group budget(s), ` +
      `${budgetValidation.changeCount} budget change note(s)`,
  );
  console.log(
    `release-hardening: browserMatrix(${configValidation.browserMatrix.browserCount} browsers, ` +
      `${configValidation.browserMatrix.gateCount} gates), ` +
      `releaseChecklist(${configValidation.releaseChecklist.gateCount} gates), ` +
      `signaturePolicy.release(${configValidation.signaturePolicies.release.trustedKeyCount} trusted keys, ` +
      `${configValidation.signaturePolicies.release.requireTrustedRuleCount} require-trusted rule(s)), ` +
      `signaturePolicy.dev(${configValidation.signaturePolicies.dev.trustedKeyCount} trusted keys)`,
  );
}

build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
