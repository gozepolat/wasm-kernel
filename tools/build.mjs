import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = resolve(rootDir, "dist");
const appsDistDir = resolve(distDir, "apps");
const channelsDistDir = resolve(distDir, "channels");
const budgetsPath = resolve(rootDir, "config/budgets.json");

const CHANNEL_SCHEMA = "web-kernel.channel.v1";
const BUDGET_SCHEMA = "web-kernel.budgets.v1";
const SHA256_FIELD_PATTERN = /^sha256:([a-f0-9]{64})$/i;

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

  const limits = asObject(config.limits, "budgets config limits");
  const groups = asObject(config.groups, "budgets config groups");
  const failures = [];
  let fileLimitCount = 0;
  let groupLimitCount = 0;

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

  if (failures.length > 0) {
    throw new Error(`Bundle budget check failed:\n- ${failures.join("\n- ")}`);
  }

  return { fileLimitCount, groupLimitCount };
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

  console.log(
    `dist built: ${channelValidation.channelCount} channel pointer(s), ` +
      `${channelValidation.appCount} app pointer(s), ` +
      `${channelValidation.artifactCount} verified artifact reference(s)`,
  );
  console.log(
    `guardrails: ${budgetValidation.fileLimitCount} file budget(s), ` +
      `${budgetValidation.groupLimitCount} group budget(s)`,
  );
}

build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
