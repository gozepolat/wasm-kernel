import {
  assertEnvelope,
  createEnvelope,
  isRequestEnvelope,
  makeFailurePayload,
  makeSuccessPayload,
  normalizeError,
} from "../shared/ipc.js";
import {
  SHARED_IPC_SCHEMA,
  createSharedIpcEndpoint,
  decodeSharedEnvelopeBytes,
  encodeSharedEnvelope,
  isSharedEnvelopeSerializable,
} from "../shared/shared-memory-ipc.js";
import { StorageController, decodeBytesData, encodeStringData } from "./storage.js";

const SUPPORTED_CAPABILITIES = Object.freeze(["log", "ipc", "net:http", "net:ws", "proc"]);
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

const DEFAULT_MAX_MESSAGE_BYTES = 64 * 1024;
const DEFAULT_MAX_IPC_QUEUE_DEPTH = 64;
const DEFAULT_MAX_MEMORY_PAGES = 256;
const DEFAULT_MAX_HTTP_INFLIGHT_REQUESTS = 8;
const DEFAULT_MAX_HTTP_REQUEST_BYTES = 32 * 1024;
const DEFAULT_MAX_HTTP_RESPONSE_BYTES = 32 * 1024;
const DEFAULT_MAX_HTTP_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_WS_CONNECTIONS = 8;
const DEFAULT_MAX_WS_QUEUE_DEPTH = 32;
const DEFAULT_MAX_WS_MESSAGE_BYTES = 32 * 1024;
const DEFAULT_WS_CONNECT_TIMEOUT_MS = 5_000;
const APP_STDIO_CAPTURE_MAX_CHARS = 64 * 1024;
const DEFAULT_STDIO_PIPE_QUEUE_DEPTH = 512;
const DEFAULT_STDIO_PIPE_CHUNK_BYTES = 1024;
const DEFAULT_STDIO_PIPE_READ_LIMIT = 32;
const DEFAULT_SCREEN_WIDTH = 640;
const DEFAULT_SCREEN_HEIGHT = 360;
const MAX_SCREEN_DIMENSION = 4096;
const DEFAULT_SCREEN_MAX_OPERATIONS = 1024;
const MAX_SCREEN_DRAW_OPERATIONS_PER_REQUEST = 256;
const DEFAULT_SCREEN_BACKGROUND = "#030712";
const DEFAULT_SCREEN_DRAW_COLOR = "#dbeafe";
const DEFAULT_SCREEN_LINE_WIDTH = 1;
const MAX_SCREEN_TEXT_LENGTH = 512;
const MAX_SCREEN_COLOR_LENGTH = 64;
const MAX_SCREEN_FONT_LENGTH = 80;
const MAX_SCREEN_NAME_LENGTH = 80;
const CHANNEL_POINTER_SCHEMA = "web-kernel.channel.v1";
const DEFAULT_CHANNEL = "stable";
const DEFAULT_LOCAL_CHANNEL = "user";
const DEFAULT_APP_ID = "demo.ping-logger";
const SHA256_PREFIX = "sha256:";
const PACKAGE_URL_PROTOCOLS = Object.freeze(["http:", "https:"]);
const IMMUTABLE_ARTIFACT_FILENAME_BY_KIND = Object.freeze({
  manifest: "manifest.json",
  module: "module.wasm",
});
const RUNTIME_MODE_BASELINE = "baseline";
const RUNTIME_MODE_PERFORMANCE = "performance";
const SIGNATURE_POLICY_ALLOW_UNSIGNED = "allow-unsigned";
const SIGNATURE_POLICY_REQUIRE_TRUSTED = "require-trusted";
const SIGNATURE_ALGORITHM_HS256 = "HS256";
const SHARED_NOTIFY_MESSAGE = Object.freeze({ type: "IPC_SHARED_NOTIFY" });

const HANDLE_RIGHTS = Object.freeze({
  proc: Object.freeze(["spawn", "stop", "list", "inspect", "proxy"]),
  ipc: Object.freeze(["send", "recv", "transfer"]),
  log: Object.freeze(["emit"]),
  "net:http": Object.freeze(["request"]),
  "net:ws": Object.freeze(["connect", "send", "recv", "close"]),
  stdin: Object.freeze(["write", "pipe"]),
  stdout: Object.freeze(["read", "pipe"]),
  stderr: Object.freeze(["read", "pipe"]),
});

const STDIO_STREAM_MODES = Object.freeze({
  stdin: "write",
  stdout: "read",
  stderr: "read",
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function estimateValueBytes(value, seen = new Set()) {
  if (value === null || value === undefined) {
    return 0;
  }

  if (typeof value === "string") {
    return TEXT_ENCODER.encode(value).byteLength;
  }

  if (typeof value === "number" || typeof value === "bigint") {
    return 8;
  }

  if (typeof value === "boolean") {
    return 1;
  }

  if (value instanceof ArrayBuffer) {
    return value.byteLength;
  }

  if (ArrayBuffer.isView(value)) {
    return value.byteLength;
  }

  if (value instanceof Date) {
    return TEXT_ENCODER.encode(value.toISOString()).byteLength;
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new KernelError("E_IPC_SIZE", "Circular arrays are not allowed in IPC payloads");
    }
    seen.add(value);
    let total = 2;
    for (const item of value) {
      total += estimateValueBytes(item, seen);
    }
    seen.delete(value);
    return total;
  }

  if (isPlainObject(value)) {
    if (seen.has(value)) {
      throw new KernelError("E_IPC_SIZE", "Circular objects are not allowed in IPC payloads");
    }
    seen.add(value);
    let total = 2;
    for (const [key, item] of Object.entries(value)) {
      total += TEXT_ENCODER.encode(key).byteLength;
      total += estimateValueBytes(item, seen);
    }
    seen.delete(value);
    return total;
  }

  throw new KernelError("E_IPC_SIZE", `Unsupported IPC payload value type: ${typeof value}`);
}

function ensurePayloadObject(payload, methodName) {
  if (!isPlainObject(payload)) {
    throw new KernelError("E_IPC", `${methodName} payload must be an object`);
  }

  return payload;
}

function ensureNonEmptyString(value, fieldName, code = "E_IPC") {
  if (typeof value !== "string" || value.length === 0) {
    throw new KernelError(code, `${fieldName} must be a non-empty string`);
  }
  return value;
}

function ensureNonNegativeInteger(value, fieldName, code = "E_QUOTA") {
  if (!Number.isInteger(value) || value < 0) {
    throw new KernelError(code, `${fieldName} must be a non-negative integer`);
  }
  return value;
}

function ensurePositiveInteger(value, fieldName, code = "E_QUOTA") {
  if (!Number.isInteger(value) || value <= 0) {
    throw new KernelError(code, `${fieldName} must be a positive integer`);
  }
  return value;
}

function uniqueStrings(values, fieldName, code = "E_IPC") {
  if (!Array.isArray(values)) {
    throw new KernelError(code, `${fieldName} must be an array`);
  }

  const deduped = [];
  const seen = new Set();
  for (const value of values) {
    ensureNonEmptyString(value, `${fieldName} item`, code);
    if (!seen.has(value)) {
      seen.add(value);
      deduped.push(value);
    }
  }
  return deduped;
}

function cloneSerializable(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function ensureHttpMethod(value, fieldName, code = "E_NET_REQUEST") {
  const method = ensureNonEmptyString(value, fieldName, code).toUpperCase();
  if (!/^[A-Z]+$/.test(method)) {
    throw new KernelError(code, `${fieldName} must be an uppercase HTTP token`);
  }
  return method;
}

function ensureHeaderName(value, fieldName, code = "E_NET_REQUEST") {
  const name = ensureNonEmptyString(value, fieldName, code).toLowerCase();
  if (!/^[a-z0-9-]+$/.test(name)) {
    throw new KernelError(code, `${fieldName} contains invalid header characters`);
  }
  return name;
}

function ensureWebSocketProtocol(value, fieldName, code = "E_NET_REQUEST") {
  const protocol = ensureNonEmptyString(value, fieldName, code);
  if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(protocol)) {
    throw new KernelError(code, `${fieldName} contains invalid WebSocket protocol characters`);
  }
  return protocol.toLowerCase();
}

function normalizeOriginValue(rawOrigin, fieldName, allowedProtocols, code = "E_NET_POLICY") {
  const raw = ensureNonEmptyString(rawOrigin, fieldName, code);
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (error) {
    throw new KernelError(code, `${fieldName} must be a valid origin URL`, normalizeKernelError(error));
  }
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new KernelError(code, `${fieldName} has unsupported protocol`, {
      protocol: parsed.protocol,
      allowedProtocols,
    });
  }
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new KernelError(code, `${fieldName} must not include path, query, or hash`);
  }
  return parsed.origin;
}

function normalizeOriginList(raw, fieldName, allowedProtocols, code = "E_NET_POLICY") {
  const origins = uniqueStrings(raw, fieldName, code);
  if (origins.length === 0) {
    throw new KernelError(code, `${fieldName} must include at least one origin`);
  }
  return origins.map((origin, index) =>
    normalizeOriginValue(origin, `${fieldName}[${index}]`, allowedProtocols, code),
  );
}

function normalizePathPrefixes(raw, fieldName, code = "E_NET_POLICY") {
  if (raw === undefined || raw === null) {
    return ["/"];
  }

  const prefixes = uniqueStrings(raw, fieldName, code).map((prefix, index) => {
    if (!prefix.startsWith("/")) {
      throw new KernelError(code, `${fieldName}[${index}] must start with '/'`);
    }
    return prefix;
  });

  if (prefixes.length === 0) {
    return ["/"];
  }
  return prefixes;
}

function normalizeOptionalHeaderList(raw, fieldName, code = "E_NET_POLICY") {
  if (raw === undefined || raw === null) {
    return [];
  }
  return uniqueStrings(raw, fieldName, code).map((header, index) =>
    ensureHeaderName(header, `${fieldName}[${index}]`, code),
  );
}

function normalizeOptionalMethodList(raw, fieldName, code = "E_NET_POLICY") {
  if (raw === undefined || raw === null) {
    return ["GET"];
  }
  return uniqueStrings(raw, fieldName, code).map((method, index) =>
    ensureHttpMethod(method, `${fieldName}[${index}]`, code),
  );
}

function normalizeOptionalWsProtocols(raw, fieldName, code = "E_NET_POLICY") {
  if (raw === undefined || raw === null) {
    return [];
  }
  return uniqueStrings(raw, fieldName, code).map((protocol, index) =>
    ensureWebSocketProtocol(protocol, `${fieldName}[${index}]`, code),
  );
}

function normalizeManifestHttpPolicy(rawPolicy, fieldName) {
  if (!isPlainObject(rawPolicy)) {
    throw new KernelError("E_MANIFEST", `${fieldName} must be an object`);
  }

  return {
    allowedOrigins: normalizeOriginList(rawPolicy.allowedOrigins, `${fieldName}.allowedOrigins`, ["http:", "https:"], "E_MANIFEST"),
    allowedMethods: normalizeOptionalMethodList(rawPolicy.allowedMethods, `${fieldName}.allowedMethods`, "E_MANIFEST"),
    allowedPathPrefixes: normalizePathPrefixes(rawPolicy.allowedPathPrefixes, `${fieldName}.allowedPathPrefixes`, "E_MANIFEST"),
    allowedHeaders: normalizeOptionalHeaderList(rawPolicy.allowedHeaders, `${fieldName}.allowedHeaders`, "E_MANIFEST"),
    maxRequestBytes:
      rawPolicy.maxRequestBytes === undefined
        ? null
        : ensureNonNegativeInteger(rawPolicy.maxRequestBytes, `${fieldName}.maxRequestBytes`, "E_MANIFEST"),
    maxResponseBytes:
      rawPolicy.maxResponseBytes === undefined
        ? null
        : ensureNonNegativeInteger(rawPolicy.maxResponseBytes, `${fieldName}.maxResponseBytes`, "E_MANIFEST"),
    maxTimeoutMs:
      rawPolicy.maxTimeoutMs === undefined
        ? null
        : ensurePositiveInteger(rawPolicy.maxTimeoutMs, `${fieldName}.maxTimeoutMs`, "E_MANIFEST"),
  };
}

function normalizeManifestWsPolicy(rawPolicy, fieldName) {
  if (!isPlainObject(rawPolicy)) {
    throw new KernelError("E_MANIFEST", `${fieldName} must be an object`);
  }

  return {
    allowedOrigins: normalizeOriginList(rawPolicy.allowedOrigins, `${fieldName}.allowedOrigins`, ["ws:", "wss:"], "E_MANIFEST"),
    allowedPathPrefixes: normalizePathPrefixes(rawPolicy.allowedPathPrefixes, `${fieldName}.allowedPathPrefixes`, "E_MANIFEST"),
    allowedProtocols: normalizeOptionalWsProtocols(rawPolicy.allowedProtocols, `${fieldName}.allowedProtocols`, "E_MANIFEST"),
    maxQueueDepth:
      rawPolicy.maxQueueDepth === undefined
        ? null
        : ensurePositiveInteger(rawPolicy.maxQueueDepth, `${fieldName}.maxQueueDepth`, "E_MANIFEST"),
    maxMessageBytes:
      rawPolicy.maxMessageBytes === undefined
        ? null
        : ensurePositiveInteger(rawPolicy.maxMessageBytes, `${fieldName}.maxMessageBytes`, "E_MANIFEST"),
    connectTimeoutMs:
      rawPolicy.connectTimeoutMs === undefined
        ? null
        : ensurePositiveInteger(rawPolicy.connectTimeoutMs, `${fieldName}.connectTimeoutMs`, "E_MANIFEST"),
  };
}

function normalizeManifestCapabilityPolicies(manifest, requiredCapabilities) {
  const rawPolicies = manifest.capabilityPolicies;
  if (rawPolicies !== undefined && !isPlainObject(rawPolicies)) {
    throw new KernelError("E_MANIFEST", "Manifest capabilityPolicies must be an object");
  }

  const capabilityPolicies = {};
  if (requiredCapabilities.includes("net:http")) {
    const rawHttpPolicy = rawPolicies?.["net:http"];
    if (!isPlainObject(rawHttpPolicy)) {
      throw new KernelError(
        "E_MANIFEST",
        "Manifest requesting net:http must include capabilityPolicies['net:http']",
      );
    }
    capabilityPolicies["net:http"] = normalizeManifestHttpPolicy(rawHttpPolicy, "capabilityPolicies.net:http");
  }

  if (requiredCapabilities.includes("net:ws")) {
    const rawWsPolicy = rawPolicies?.["net:ws"];
    if (!isPlainObject(rawWsPolicy)) {
      throw new KernelError("E_MANIFEST", "Manifest requesting net:ws must include capabilityPolicies['net:ws']");
    }
    capabilityPolicies["net:ws"] = normalizeManifestWsPolicy(rawWsPolicy, "capabilityPolicies.net:ws");
  }

  return capabilityPolicies;
}

function ensureSha256Digest(value, fieldName, code = "E_PACKAGE_POINTER") {
  const digest = ensureNonEmptyString(value, fieldName, code);
  const normalized = digest.startsWith(SHA256_PREFIX) ? digest.slice(SHA256_PREFIX.length) : digest;
  if (!/^[a-f0-9]{64}$/i.test(normalized)) {
    throw new KernelError(code, `${fieldName} must be a SHA-256 digest`);
  }
  return normalized.toLowerCase();
}

function ensureUrlString(value, fieldName, code = "E_PACKAGE_POINTER") {
  return ensureNonEmptyString(value, fieldName, code);
}

function assertAllowedUrlProtocol(urlValue, fieldName, allowedProtocols, code = "E_PACKAGE_POINTER") {
  if (!(urlValue instanceof URL)) {
    throw new KernelError(code, `${fieldName} must be a URL`);
  }
  if (!allowedProtocols.includes(urlValue.protocol)) {
    throw new KernelError(code, `${fieldName} protocol must be one of ${allowedProtocols.join(", ")}`, {
      protocol: urlValue.protocol,
    });
  }
}

function assertImmutableArtifactUrl(urlValue, { digest, kind, fieldName, code = "E_PACKAGE_POINTER" }) {
  if (!(urlValue instanceof URL)) {
    throw new KernelError(code, `${fieldName} must be a URL`);
  }
  if (!Object.prototype.hasOwnProperty.call(IMMUTABLE_ARTIFACT_FILENAME_BY_KIND, kind)) {
    throw new KernelError(code, `${fieldName} has unknown artifact kind '${kind}'`);
  }
  if (urlValue.search || urlValue.hash) {
    throw new KernelError(code, `${fieldName} must not include query or hash for immutable artifacts`);
  }

  const expectedSuffix = `/sha256/${digest.toLowerCase()}/${IMMUTABLE_ARTIFACT_FILENAME_BY_KIND[kind]}`;
  const normalizedPath = urlValue.pathname.toLowerCase();
  if (!normalizedPath.endsWith(expectedSuffix)) {
    throw new KernelError(
      code,
      `${fieldName} must target immutable digest path ending with '${expectedSuffix}'`,
      {
        pathname: urlValue.pathname,
      },
    );
  }
}

function ensureChannelName(value, fieldName, code = "E_PACKAGE_POINTER") {
  const channel = ensureNonEmptyString(value, fieldName, code);
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(channel)) {
    throw new KernelError(code, `${fieldName} contains invalid characters`);
  }
  return channel;
}

function arrayBufferToHex(buffer) {
  const bytes = new Uint8Array(buffer);
  return Array.from(bytes)
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256DigestHex(bytes) {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi || !cryptoApi.subtle) {
    throw new KernelError("E_VERIFY", "crypto.subtle is required for SHA-256 verification");
  }
  const digestBuffer = await cryptoApi.subtle.digest("SHA-256", bytes);
  return arrayBufferToHex(digestBuffer);
}

function decodeBase64ToBytes(value, fieldName, code = "E_SIGNATURE_POLICY") {
  const encoded = ensureNonEmptyString(value, fieldName, code);
  try {
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(encoded, "base64"));
    }
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch (error) {
    throw new KernelError(code, `${fieldName} must be valid base64`, normalizeKernelError(error));
  }
}

function normalizeSignatureAlgorithm(value, fieldName, code = "E_SIGNATURE_POLICY") {
  const raw = ensureNonEmptyString(value, fieldName, code).toUpperCase();
  if (raw === "HS256" || raw === "HMAC-SHA256") {
    return SIGNATURE_ALGORITHM_HS256;
  }
  throw new KernelError(code, `${fieldName} must be HS256 or HMAC-SHA256`);
}

function normalizeOptionalSignatureMetadata(rawValue, fieldName, code = "E_SIGNATURE") {
  if (!isPlainObject(rawValue)) {
    return null;
  }

  const hasSig = Object.prototype.hasOwnProperty.call(rawValue, "sig");
  const hasKeyId = Object.prototype.hasOwnProperty.call(rawValue, "keyId");
  const hasAlg = Object.prototype.hasOwnProperty.call(rawValue, "alg");
  if (!hasSig && !hasKeyId && !hasAlg) {
    return null;
  }

  const sig = ensureNonEmptyString(rawValue.sig, `${fieldName}.sig`, code);
  const keyId = ensureNonEmptyString(rawValue.keyId, `${fieldName}.keyId`, code);
  const alg = normalizeSignatureAlgorithm(rawValue.alg, `${fieldName}.alg`, code);
  decodeBase64ToBytes(sig, `${fieldName}.sig`, code);
  return {
    sig,
    keyId,
    alg,
  };
}

function normalizeOptionalKeyIdList(rawValue, fieldName, code = "E_SIGNATURE_POLICY") {
  if (rawValue === undefined || rawValue === null) {
    return null;
  }
  const list = uniqueStrings(rawValue, fieldName, code);
  if (list.length === 0) {
    return null;
  }
  return list;
}

function normalizeSignaturePolicyMode(rawValue, fieldName, code = "E_SIGNATURE_POLICY") {
  const value = ensureNonEmptyString(rawValue, fieldName, code).toLowerCase();
  if (value === SIGNATURE_POLICY_ALLOW_UNSIGNED || value === SIGNATURE_POLICY_REQUIRE_TRUSTED) {
    return value;
  }
  throw new KernelError(
    code,
    `${fieldName} must be '${SIGNATURE_POLICY_ALLOW_UNSIGNED}' or '${SIGNATURE_POLICY_REQUIRE_TRUSTED}'`,
  );
}

function normalizeSignaturePolicyRule(rawRule, fieldName) {
  if (!isPlainObject(rawRule)) {
    throw new KernelError("E_SIGNATURE_POLICY", `${fieldName} must be an object`);
  }
  const mode = normalizeSignaturePolicyMode(rawRule.mode ?? SIGNATURE_POLICY_ALLOW_UNSIGNED, `${fieldName}.mode`);
  const allowedKeyIds = normalizeOptionalKeyIdList(rawRule.allowedKeyIds, `${fieldName}.allowedKeyIds`);
  return {
    mode,
    allowedKeyIds,
  };
}

function normalizeTrustedKeyStore(rawValue) {
  const trustedKeys = new Map();
  if (rawValue === undefined || rawValue === null) {
    return trustedKeys;
  }
  if (!isPlainObject(rawValue)) {
    throw new KernelError("E_SIGNATURE_POLICY", "signaturePolicy.trustedKeys must be an object");
  }

  for (const [keyId, descriptor] of Object.entries(rawValue)) {
    ensureNonEmptyString(keyId, "signaturePolicy.trustedKeys keyId", "E_SIGNATURE_POLICY");
    if (!isPlainObject(descriptor)) {
      throw new KernelError("E_SIGNATURE_POLICY", `signaturePolicy.trustedKeys['${keyId}'] must be an object`);
    }
    const alg = normalizeSignatureAlgorithm(
      descriptor.alg ?? SIGNATURE_ALGORITHM_HS256,
      `signaturePolicy.trustedKeys['${keyId}'].alg`,
      "E_SIGNATURE_POLICY",
    );
    const keyBase64 = ensureNonEmptyString(
      descriptor.keyBase64 ?? descriptor.key,
      `signaturePolicy.trustedKeys['${keyId}'].keyBase64`,
      "E_SIGNATURE_POLICY",
    );
    const keyBytes = decodeBase64ToBytes(
      keyBase64,
      `signaturePolicy.trustedKeys['${keyId}'].keyBase64`,
      "E_SIGNATURE_POLICY",
    );

    trustedKeys.set(keyId, {
      keyId,
      alg,
      keyBase64,
      keyBytes,
      importPromise: null,
    });
  }
  return trustedKeys;
}

function normalizeSignaturePolicyRules(rawValue, fieldName) {
  const rules = new Map();
  if (rawValue === undefined || rawValue === null) {
    return rules;
  }
  if (!isPlainObject(rawValue)) {
    throw new KernelError("E_SIGNATURE_POLICY", `${fieldName} must be an object`);
  }

  for (const [ruleName, rule] of Object.entries(rawValue)) {
    ensureNonEmptyString(ruleName, `${fieldName} key`, "E_SIGNATURE_POLICY");
    rules.set(ruleName, normalizeSignaturePolicyRule(rule, `${fieldName}['${ruleName}']`));
  }
  return rules;
}

function normalizeSignaturePolicy(rawPolicy) {
  if (rawPolicy === undefined || rawPolicy === null) {
    return {
      defaultMode: SIGNATURE_POLICY_ALLOW_UNSIGNED,
      trustedKeys: new Map(),
      channels: new Map(),
      apps: new Map(),
    };
  }

  if (!isPlainObject(rawPolicy)) {
    throw new KernelError("E_SIGNATURE_POLICY", "signaturePolicy must be an object");
  }

  const defaultMode = normalizeSignaturePolicyMode(
    rawPolicy.defaultMode ?? SIGNATURE_POLICY_ALLOW_UNSIGNED,
    "signaturePolicy.defaultMode",
    "E_SIGNATURE_POLICY",
  );
  const trustedKeys = normalizeTrustedKeyStore(rawPolicy.trustedKeys);
  const channels = normalizeSignaturePolicyRules(rawPolicy.channels, "signaturePolicy.channels");
  const apps = normalizeSignaturePolicyRules(rawPolicy.apps, "signaturePolicy.apps");

  const allRuleMaps = [channels, apps];
  for (const ruleMap of allRuleMaps) {
    for (const [ruleName, rule] of ruleMap.entries()) {
      if (!Array.isArray(rule.allowedKeyIds)) {
        continue;
      }
      for (const keyId of rule.allowedKeyIds) {
        if (!trustedKeys.has(keyId)) {
          throw new KernelError(
            "E_SIGNATURE_POLICY",
            `signaturePolicy rule '${ruleName}' references unknown trusted key '${keyId}'`,
          );
        }
      }
    }
  }

  return {
    defaultMode,
    trustedKeys,
    channels,
    apps,
  };
}

function normalizeRuntimeMode(value) {
  return value === RUNTIME_MODE_PERFORMANCE ? RUNTIME_MODE_PERFORMANCE : RUNTIME_MODE_BASELINE;
}

export class KernelError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "KernelError";
    this.code = code;
    this.details = details;
  }
}

class RequestQueue {
  constructor(handler, maxDepth = 64) {
    this.handler = handler;
    this.maxDepth = maxDepth;
    this.items = [];
    this.running = false;
  }

  async push(item) {
    if (this.items.length >= this.maxDepth) {
      throw new KernelError("E_QUEUE_FULL", "Kernel IPC queue depth exceeded", {
        maxDepth: this.maxDepth,
      });
    }

    return new Promise((resolve, reject) => {
      this.items.push({ item, resolve, reject });
      void this.drain();
    });
  }

  async drain() {
    if (this.running) {
      return;
    }

    this.running = true;
    while (this.items.length > 0) {
      const next = this.items.shift();
      if (!next) {
        break;
      }

      try {
        const result = await this.handler(next.item);
        next.resolve(result);
      } catch (error) {
        next.reject(error);
      }
    }
    this.running = false;
  }
}

class HandleTable {
  constructor() {
    this.nextHandleId = 1;
    this.entries = new Map();
    this.ownerIndex = new Map();
  }

  create({ ownerId, type, rights, transferable = true, policy = null }) {
    ensureNonEmptyString(ownerId, "ownerId", "E_HANDLE");
    ensureNonEmptyString(type, "type", "E_HANDLE");
    const dedupedRights = uniqueStrings(rights, "rights", "E_HANDLE");
    if (dedupedRights.length === 0) {
      throw new KernelError("E_HANDLE", "Handle rights cannot be empty");
    }

    const handleId = `h-${this.nextHandleId}`;
    this.nextHandleId += 1;

    const entry = {
      handleId,
      ownerId,
      type,
      rights: new Set(dedupedRights),
      transferable,
      policy: cloneSerializable(policy),
    };
    this.entries.set(handleId, entry);
    this.addOwnerHandle(ownerId, handleId);
    return entry;
  }

  addOwnerHandle(ownerId, handleId) {
    const ownedHandles = this.ownerIndex.get(ownerId) ?? new Set();
    ownedHandles.add(handleId);
    this.ownerIndex.set(ownerId, ownedHandles);
  }

  removeOwnerHandle(ownerId, handleId) {
    const ownedHandles = this.ownerIndex.get(ownerId);
    if (!ownedHandles) {
      return;
    }

    ownedHandles.delete(handleId);
    if (ownedHandles.size === 0) {
      this.ownerIndex.delete(ownerId);
    }
  }

  get(handleId) {
    return this.entries.get(handleId) ?? null;
  }

  hasRight(ownerId, type, right) {
    return this.findForOwner(ownerId, { type, right }).length > 0;
  }

  findForOwner(ownerId, { type = null, right = null } = {}) {
    const handleIds = Array.from(this.ownerIndex.get(ownerId) ?? []);
    handleIds.sort((a, b) => a.localeCompare(b));

    const entries = [];
    for (const handleId of handleIds) {
      const entry = this.entries.get(handleId);
      if (!entry) {
        continue;
      }
      if (type !== null && entry.type !== type) {
        continue;
      }
      if (right !== null && !entry.rights.has(right)) {
        continue;
      }
      entries.push(entry);
    }
    return entries;
  }

  transfer(handleId, fromOwnerId, toOwnerId) {
    const entry = this.get(handleId);
    if (!entry) {
      throw new KernelError("E_HANDLE", `Unknown handle id: ${handleId}`);
    }

    if (entry.ownerId !== fromOwnerId) {
      throw new KernelError("E_HANDLE_TRANSFER", `Handle ${handleId} is not owned by ${fromOwnerId}`);
    }

    if (!entry.transferable || !entry.rights.has("transfer")) {
      throw new KernelError("E_HANDLE_TRANSFER", `Handle ${handleId} cannot be transferred`);
    }

    this.removeOwnerHandle(fromOwnerId, handleId);
    this.addOwnerHandle(toOwnerId, handleId);
    entry.ownerId = toOwnerId;
    return entry;
  }

  listForOwner(ownerId) {
    const handleIds = Array.from(this.ownerIndex.get(ownerId) ?? []);
    handleIds.sort((a, b) => a.localeCompare(b));
    return handleIds
      .map((handleId) => this.describe(handleId))
      .filter((entry) => entry !== null);
  }

  revokeOwner(ownerId) {
    const ownedHandles = Array.from(this.ownerIndex.get(ownerId) ?? []);
    this.ownerIndex.delete(ownerId);
    const revoked = [];
    for (const handleId of ownedHandles) {
      const entry = this.entries.get(handleId);
      if (!entry) {
        continue;
      }
      this.entries.delete(handleId);
      revoked.push(this.toPublicEntry(entry));
    }
    return revoked;
  }

  describe(handleId) {
    const entry = this.entries.get(handleId);
    if (!entry) {
      return null;
    }
    return this.toPublicEntry(entry);
  }

  toPublicEntry(entry) {
    return {
      handleId: entry.handleId,
      ownerId: entry.ownerId,
      type: entry.type,
      rights: Array.from(entry.rights).sort(),
      transferable: entry.transferable,
      policy: cloneSerializable(entry.policy),
    };
  }
}

function toArrayBuffer(value) {
  if (value instanceof ArrayBuffer) {
    return value;
  }

  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }

  throw new KernelError("E_ARTIFACT", "Expected Wasm bytes to be an ArrayBuffer");
}

function ensureManifest(manifest) {
  if (!isPlainObject(manifest)) {
    throw new KernelError("E_MANIFEST", "Manifest must be an object");
  }

  if (typeof manifest.id !== "string" || manifest.id.length === 0) {
    throw new KernelError("E_MANIFEST", "Manifest requires non-empty 'id'");
  }

  if (!Array.isArray(manifest.requiredCapabilities)) {
    throw new KernelError("E_MANIFEST", "Manifest requires 'requiredCapabilities' array");
  }

  const requiredCapabilities = uniqueStrings(manifest.requiredCapabilities, "requiredCapabilities", "E_MANIFEST");
  for (const capability of requiredCapabilities) {
    if (!SUPPORTED_CAPABILITIES.includes(capability)) {
      throw new KernelError("E_CAPABILITY", `Unsupported capability requested: ${capability}`);
    }
  }
  const capabilityPolicies = normalizeManifestCapabilityPolicies(manifest, requiredCapabilities);
  const signature = normalizeOptionalSignatureMetadata(manifest, "manifest", "E_MANIFEST");

  return {
    ...manifest,
    requiredCapabilities,
    capabilityPolicies,
    signature,
  };
}

function ensurePackageRef(payload, methodName = "kernel.spawn") {
  const request = ensurePayloadObject(payload, methodName);
  if (!isPlainObject(request.packageRef)) {
    throw new KernelError("E_SPAWN_SOURCE", `${methodName} requires payload.packageRef`);
  }

  const packageRef = request.packageRef;
  const channel = ensureNonEmptyString(packageRef.channel, `${methodName} packageRef.channel`, "E_SPAWN_SOURCE");
  const appId = ensureNonEmptyString(packageRef.appId, `${methodName} packageRef.appId`, "E_SPAWN_SOURCE");
  const manifestDigest = ensureSha256Digest(
    packageRef.manifestDigest,
    `${methodName} packageRef.manifestDigest`,
    "E_SPAWN_SOURCE",
  );
  const moduleDigest = ensureSha256Digest(
    packageRef.moduleDigest,
    `${methodName} packageRef.moduleDigest`,
    "E_SPAWN_SOURCE",
  );

  return {
    channel,
    appId,
    manifestDigest,
    moduleDigest,
  };
}

function resolveRequestedMemoryPages(payload, manifest) {
  if ("memoryPages" in payload) {
    return ensureNonNegativeInteger(payload.memoryPages, "kernel.spawn memoryPages", "E_SPAWN");
  }

  if ("memoryPages" in manifest) {
    return ensureNonNegativeInteger(manifest.memoryPages, "manifest memoryPages", "E_MANIFEST");
  }

  return 0;
}

function ensureStdioStream(value, fieldName, code = "E_STDIO") {
  const stream = ensureNonEmptyString(value, fieldName, code);
  if (!Object.prototype.hasOwnProperty.call(STDIO_STREAM_MODES, stream)) {
    throw new KernelError(code, `${fieldName} must be one of stdin, stdout, stderr`);
  }
  return stream;
}

function ensureStdioMode(rawValue, stream, fieldName, code = "E_STDIO") {
  const expected = STDIO_STREAM_MODES[stream];
  const mode = rawValue === undefined || rawValue === null ? expected : ensureNonEmptyString(rawValue, fieldName, code);
  if (mode !== expected) {
    throw new KernelError(code, `${fieldName} for ${stream} must be '${expected}'`);
  }
  return mode;
}

function ensureOptionalPayloadObject(payload, methodName) {
  if (payload === undefined || payload === null) {
    return {};
  }
  return ensurePayloadObject(payload, methodName);
}

function ensureBoundedInteger(value, fieldName, { min = -8192, max = 8192, code = "E_SCREEN_REQUEST" } = {}) {
  if (!Number.isInteger(value)) {
    throw new KernelError(code, `${fieldName} must be an integer`);
  }
  if (value < min || value > max) {
    throw new KernelError(code, `${fieldName} must be in range [${min}, ${max}]`);
  }
  return value;
}

function ensureScreenColor(rawValue, fieldName, fallbackValue = DEFAULT_SCREEN_DRAW_COLOR) {
  if (rawValue === undefined || rawValue === null) {
    return fallbackValue;
  }
  const value = ensureNonEmptyString(rawValue, fieldName, "E_SCREEN_REQUEST").trim();
  if (value.length === 0 || value.length > MAX_SCREEN_COLOR_LENGTH) {
    throw new KernelError(
      "E_SCREEN_REQUEST",
      `${fieldName} must be between 1 and ${MAX_SCREEN_COLOR_LENGTH} characters`,
    );
  }
  if (/[\r\n\t]/u.test(value)) {
    throw new KernelError("E_SCREEN_REQUEST", `${fieldName} must not include control whitespace`);
  }
  return value;
}

function ensureScreenFont(rawValue, fieldName) {
  if (rawValue === undefined || rawValue === null) {
    return null;
  }
  const value = ensureNonEmptyString(rawValue, fieldName, "E_SCREEN_REQUEST").trim();
  if (value.length === 0 || value.length > MAX_SCREEN_FONT_LENGTH) {
    throw new KernelError(
      "E_SCREEN_REQUEST",
      `${fieldName} must be between 1 and ${MAX_SCREEN_FONT_LENGTH} characters`,
    );
  }
  if (/[\r\n\t]/u.test(value)) {
    throw new KernelError("E_SCREEN_REQUEST", `${fieldName} must not include control whitespace`);
  }
  return value;
}

function normalizeKernelError(error) {
  const normalized = normalizeError(error);
  return {
    code: normalized.code,
    message: normalized.message,
    details: normalized.details,
  };
}

function normalizeWasmExecutionReturn(value) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "number") {
    if (Number.isFinite(value)) {
      return value;
    }
    return String(value);
  }
  if (typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  return String(value);
}

export class KernelRuntime {
  constructor({
    postMessage,
    failBoot = false,
    maxQueueDepth = 64,
    maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES,
    maxIpcQueueDepth = DEFAULT_MAX_IPC_QUEUE_DEPTH,
    maxMemoryPages = DEFAULT_MAX_MEMORY_PAGES,
    maxHttpInflightRequests = DEFAULT_MAX_HTTP_INFLIGHT_REQUESTS,
    maxHttpRequestBytes = DEFAULT_MAX_HTTP_REQUEST_BYTES,
    maxHttpResponseBytes = DEFAULT_MAX_HTTP_RESPONSE_BYTES,
    maxHttpTimeoutMs = DEFAULT_MAX_HTTP_TIMEOUT_MS,
    maxWsConnections = DEFAULT_MAX_WS_CONNECTIONS,
    maxWsQueueDepth = DEFAULT_MAX_WS_QUEUE_DEPTH,
    maxWsMessageBytes = DEFAULT_MAX_WS_MESSAGE_BYTES,
    maxWsConnectTimeoutMs = DEFAULT_WS_CONNECT_TIMEOUT_MS,
    maxStdioPipeQueueDepth = DEFAULT_STDIO_PIPE_QUEUE_DEPTH,
    maxStdioPipeChunkBytes = DEFAULT_STDIO_PIPE_CHUNK_BYTES,
    fetchImpl = globalThis.fetch,
    webSocketImpl = globalThis.WebSocket,
    runtimeUrl = null,
    storageHost = globalThis,
    storageNamespace = "web-kernel-storage",
    storageBackendFactories = null,
    requestedRuntimeMode = RUNTIME_MODE_BASELINE,
    crossOriginIsolated = Boolean(globalThis.crossOriginIsolated),
    signaturePolicy = null,
  } = {}) {
    if (typeof postMessage !== "function") {
      throw new TypeError("KernelRuntime requires a postMessage function");
    }

    this.maxMessageBytes = ensureNonNegativeInteger(maxMessageBytes, "maxMessageBytes", "E_QUOTA");
    this.maxIpcQueueDepth = ensureNonNegativeInteger(maxIpcQueueDepth, "maxIpcQueueDepth", "E_QUOTA");
    this.maxMemoryPages = ensureNonNegativeInteger(maxMemoryPages, "maxMemoryPages", "E_QUOTA");
    this.maxRequestQueueDepth = ensureNonNegativeInteger(maxQueueDepth, "maxQueueDepth", "E_QUOTA");
    this.maxHttpInflightRequests = ensurePositiveInteger(
      maxHttpInflightRequests,
      "maxHttpInflightRequests",
      "E_QUOTA",
    );
    this.maxHttpRequestBytes = ensurePositiveInteger(maxHttpRequestBytes, "maxHttpRequestBytes", "E_QUOTA");
    this.maxHttpResponseBytes = ensurePositiveInteger(maxHttpResponseBytes, "maxHttpResponseBytes", "E_QUOTA");
    this.maxHttpTimeoutMs = ensurePositiveInteger(maxHttpTimeoutMs, "maxHttpTimeoutMs", "E_QUOTA");
    this.maxWsConnections = ensurePositiveInteger(maxWsConnections, "maxWsConnections", "E_QUOTA");
    this.maxWsQueueDepth = ensurePositiveInteger(maxWsQueueDepth, "maxWsQueueDepth", "E_QUOTA");
    this.maxWsMessageBytes = ensurePositiveInteger(maxWsMessageBytes, "maxWsMessageBytes", "E_QUOTA");
    this.maxWsConnectTimeoutMs = ensurePositiveInteger(maxWsConnectTimeoutMs, "maxWsConnectTimeoutMs", "E_QUOTA");
    this.maxStdioPipeQueueDepth = ensurePositiveInteger(maxStdioPipeQueueDepth, "maxStdioPipeQueueDepth", "E_QUOTA");
    this.maxStdioPipeChunkBytes = ensurePositiveInteger(maxStdioPipeChunkBytes, "maxStdioPipeChunkBytes", "E_QUOTA");

    this.postMessage = postMessage;
    this.failBoot = failBoot;
    this.bootSessionId = `boot-${Date.now()}`;
    this.fetchImpl = typeof fetchImpl === "function" ? fetchImpl : null;
    this.webSocketImpl = typeof webSocketImpl === "function" ? webSocketImpl : null;
    this.runtimeUrl =
      typeof runtimeUrl === "string" && runtimeUrl.length > 0
        ? runtimeUrl
        : typeof globalThis?.location?.href === "string"
          ? globalThis.location.href
          : "https://kernel.invalid/worker/kernel.worker.js";
    this.signaturePolicy = normalizeSignaturePolicy(signaturePolicy);
    this.runtimeMode = this.resolveRuntimeMode({
      requestedMode: requestedRuntimeMode,
      crossOriginIsolated,
    });
    this.sharedIpc = {
      enabled: false,
      endpoint: null,
    };
    this.bootAcknowledged = false;
    this.started = false;
    this.instanceCounter = 1;
    this.messageCounter = 1;
    this.instances = new Map();
    this.shellState = {
      id: "shell",
      status: "running",
      mailbox: [],
    };
    this.handleTable = new HandleTable();
    this.handleTable.create({
      ownerId: "shell",
      type: "proc",
      rights: HANDLE_RIGHTS.proc,
      transferable: false,
    });
    this.handleTable.create({
      ownerId: "shell",
      type: "ipc",
      rights: HANDLE_RIGHTS.ipc,
      transferable: false,
    });
    this.requestQueue = new RequestQueue(
      (requestEnvelope) => this.processRequest(requestEnvelope),
      this.maxRequestQueueDepth,
    );
    this.httpInflightByInstance = new Map();
    this.activeHttpRequests = 0;
    this.wsConnectionCounter = 1;
    this.wsConnections = new Map();
    this.wsConnectionsByInstance = new Map();
    this.stdioPipeCounter = 1;
    this.stdioPipes = new Map();
    this.screenCounter = 1;
    this.maxScreenOperations = ensurePositiveInteger(
      DEFAULT_SCREEN_MAX_OPERATIONS,
      "DEFAULT_SCREEN_MAX_OPERATIONS",
      "E_SCREEN_REQUEST",
    );
    this.screens = new Map();
    this.activeScreenId = null;
    this.netCounters = {
      httpStarted: 0,
      httpSucceeded: 0,
      httpFailed: 0,
      wsConnectStarted: 0,
      wsConnectSucceeded: 0,
      wsConnectFailed: 0,
      wsMessagesSent: 0,
      wsMessagesReceived: 0,
      bytesHttpSent: 0,
      bytesHttpReceived: 0,
      bytesWsSent: 0,
      bytesWsReceived: 0,
      policyRejected: 0,
      quotaRejected: 0,
      capabilityRejected: 0,
    };

    this.storage = new StorageController({
      host: storageHost,
      namespace: storageNamespace,
      backendFactories: storageBackendFactories,
      onLog: (eventPayload) => {
        this.emitEvent("runtime.storage", eventPayload);
      },
    });
    this.storageInitPromise = null;
    this.persistenceInitPromise = null;
  }

  resolveRuntimeMode({ requestedMode, crossOriginIsolated }) {
    const requested = normalizeRuntimeMode(requestedMode);
    const isolated = Boolean(crossOriginIsolated);
    const sharedMemorySupported =
      typeof SharedArrayBuffer === "function" &&
      typeof Atomics === "object" &&
      typeof Atomics.load === "function" &&
      typeof Atomics.store === "function";

    if (requested === RUNTIME_MODE_PERFORMANCE && isolated && sharedMemorySupported) {
      return {
        requested,
        selected: RUNTIME_MODE_PERFORMANCE,
        transport: "postMessage",
        crossOriginIsolated: isolated,
        sharedMemorySupported,
        reason: null,
      };
    }

    let reason = null;
    if (requested === RUNTIME_MODE_PERFORMANCE && !isolated) {
      reason = "crossOriginIsolated=false";
    } else if (requested === RUNTIME_MODE_PERFORMANCE && !sharedMemorySupported) {
      reason = "shared-memory-unavailable";
    }

    return {
      requested,
      selected: RUNTIME_MODE_BASELINE,
      transport: "postMessage",
      crossOriginIsolated: isolated,
      sharedMemorySupported,
      reason,
    };
  }

  getRuntimeModeState() {
    return {
      requested: this.runtimeMode.requested,
      selected: this.runtimeMode.selected,
      transport: this.runtimeMode.transport,
      crossOriginIsolated: this.runtimeMode.crossOriginIsolated,
      sharedMemorySupported: this.runtimeMode.sharedMemorySupported,
      reason: this.runtimeMode.reason,
      sharedIpcReady: this.sharedIpc.enabled,
    };
  }

  describeSignaturePolicy() {
    return {
      defaultMode: this.signaturePolicy.defaultMode,
      trustedKeyIds: Array.from(this.signaturePolicy.trustedKeys.keys()).sort(),
      channelRules: Array.from(this.signaturePolicy.channels.keys()).sort(),
      appRules: Array.from(this.signaturePolicy.apps.keys()).sort(),
    };
  }

  resolveSignaturePolicyRule(channel, appId) {
    const result = {
      mode: this.signaturePolicy.defaultMode,
      allowedKeyIds: null,
    };

    const channelRule = this.signaturePolicy.channels.get(channel);
    if (channelRule) {
      result.mode = channelRule.mode;
      if (Array.isArray(channelRule.allowedKeyIds)) {
        result.allowedKeyIds = [...channelRule.allowedKeyIds];
      }
    }

    const compositeKey = `${channel}:${appId}`;
    const appRule = this.signaturePolicy.apps.get(compositeKey) ?? this.signaturePolicy.apps.get(appId);
    if (appRule) {
      result.mode = appRule.mode;
      if (Array.isArray(appRule.allowedKeyIds)) {
        result.allowedKeyIds = [...appRule.allowedKeyIds];
      }
    }

    return result;
  }

  async importTrustedSignatureKey(trustedKey) {
    if (!trustedKey) {
      throw new KernelError("E_SIGNATURE_UNKNOWN_KEY", "Signature key is not configured");
    }
    if (trustedKey.importPromise) {
      return trustedKey.importPromise;
    }

    const cryptoApi = globalThis.crypto;
    if (!cryptoApi || !cryptoApi.subtle) {
      throw new KernelError("E_SIGNATURE_VERIFY", "crypto.subtle is required for signature verification");
    }

    if (trustedKey.alg !== SIGNATURE_ALGORITHM_HS256) {
      throw new KernelError("E_SIGNATURE_POLICY", `Unsupported signature key algorithm: ${trustedKey.alg}`);
    }

    trustedKey.importPromise = cryptoApi.subtle.importKey(
      "raw",
      trustedKey.keyBytes,
      {
        name: "HMAC",
        hash: "SHA-256",
      },
      false,
      ["verify"],
    );
    return trustedKey.importPromise;
  }

  async verifyArtifactSignature({ artifact, bytes, signature, channel, appId, stage }) {
    const policyRule = this.resolveSignaturePolicyRule(channel, appId);
    const requiresTrusted = policyRule.mode === SIGNATURE_POLICY_REQUIRE_TRUSTED;
    const allowedKeyIds = Array.isArray(policyRule.allowedKeyIds) ? policyRule.allowedKeyIds : null;

    if (!signature) {
      if (requiresTrusted) {
        const details = {
          channel,
          appId,
          artifact,
          stage,
          mode: policyRule.mode,
        };
        this.emitPackageEvent("package.signature.failed", {
          ...details,
          code: "E_SIGNATURE_REQUIRED",
          reason: "required-signature-missing",
        });
        throw new KernelError("E_SIGNATURE_REQUIRED", `${artifact} signature is required by policy`, details);
      }

      this.emitPackageEvent("package.signature.skipped", {
        channel,
        appId,
        artifact,
        stage,
        mode: policyRule.mode,
      });
      return {
        verified: false,
        reason: "unsigned-allowed",
      };
    }

    const trustedKey = this.signaturePolicy.trustedKeys.get(signature.keyId);
    if (!trustedKey) {
      const details = {
        channel,
        appId,
        artifact,
        stage,
        keyId: signature.keyId,
      };
      this.emitPackageEvent("package.signature.failed", {
        ...details,
        code: "E_SIGNATURE_UNKNOWN_KEY",
        reason: "unknown-key",
      });
      throw new KernelError("E_SIGNATURE_UNKNOWN_KEY", `${artifact} signature key is unknown`, details);
    }

    if (allowedKeyIds && !allowedKeyIds.includes(signature.keyId)) {
      const details = {
        channel,
        appId,
        artifact,
        stage,
        keyId: signature.keyId,
        allowedKeyIds,
      };
      this.emitPackageEvent("package.signature.failed", {
        ...details,
        code: "E_SIGNATURE_UNKNOWN_KEY",
        reason: "key-not-allowed",
      });
      throw new KernelError("E_SIGNATURE_UNKNOWN_KEY", `${artifact} signature key is not allowed`, details);
    }

    if (trustedKey.alg !== signature.alg) {
      const details = {
        channel,
        appId,
        artifact,
        stage,
        keyId: signature.keyId,
        expectedAlg: trustedKey.alg,
        actualAlg: signature.alg,
      };
      this.emitPackageEvent("package.signature.failed", {
        ...details,
        code: "E_SIGNATURE_UNKNOWN_KEY",
        reason: "algorithm-mismatch",
      });
      throw new KernelError("E_SIGNATURE_UNKNOWN_KEY", `${artifact} signature algorithm mismatch`, details);
    }

    const cryptoApi = globalThis.crypto;
    if (!cryptoApi || !cryptoApi.subtle) {
      throw new KernelError("E_SIGNATURE_VERIFY", "crypto.subtle is required for signature verification");
    }

    const cryptoKey = await this.importTrustedSignatureKey(trustedKey);
    const signatureBytes = decodeBase64ToBytes(signature.sig, `${artifact} signature`, "E_SIGNATURE_INVALID");

    let verified = false;
    try {
      verified = await cryptoApi.subtle.verify(
        {
          name: "HMAC",
        },
        cryptoKey,
        signatureBytes,
        bytes,
      );
    } catch (error) {
      throw new KernelError("E_SIGNATURE_INVALID", `${artifact} signature verification failed`, normalizeKernelError(error));
    }

    if (!verified) {
      const details = {
        channel,
        appId,
        artifact,
        stage,
        keyId: signature.keyId,
      };
      this.emitPackageEvent("package.signature.failed", {
        ...details,
        code: "E_SIGNATURE_INVALID",
        reason: "invalid-signature",
      });
      throw new KernelError("E_SIGNATURE_INVALID", `${artifact} signature is invalid`, details);
    }

    this.emitPackageEvent("package.signature.verified", {
      channel,
      appId,
      artifact,
      stage,
      keyId: signature.keyId,
      alg: signature.alg,
    });

    return {
      verified: true,
      keyId: signature.keyId,
      alg: signature.alg,
    };
  }

  async handleSharedIpcInit(payload, from) {
    if (from !== "shell") {
      throw new KernelError("E_AUTH", "worker.ipc.shared.init is only accepted from shell principal");
    }

    if (this.runtimeMode.selected !== RUNTIME_MODE_PERFORMANCE) {
      return {
        enabled: false,
        schema: SHARED_IPC_SCHEMA,
        runtimeMode: this.getRuntimeModeState(),
      };
    }

    if (this.sharedIpc.enabled) {
      return {
        enabled: true,
        schema: SHARED_IPC_SCHEMA,
        runtimeMode: this.getRuntimeModeState(),
      };
    }

    const request = ensurePayloadObject(payload, "worker.ipc.shared.init");
    const bootstrap = isPlainObject(request.bootstrap) ? request.bootstrap : request;

    try {
      this.sharedIpc.endpoint = createSharedIpcEndpoint(bootstrap, "worker");
      this.sharedIpc.enabled = true;
      this.runtimeMode.transport = "shared-memory";
      this.emitEvent("runtime.ipc", {
        event: "shared.init",
        schema: SHARED_IPC_SCHEMA,
        capacityBytes: this.sharedIpc.endpoint.capacityBytes,
        runtimeMode: this.getRuntimeModeState(),
      });
      return {
        enabled: true,
        schema: SHARED_IPC_SCHEMA,
        capacityBytes: this.sharedIpc.endpoint.capacityBytes,
        runtimeMode: this.getRuntimeModeState(),
      };
    } catch (error) {
      throw new KernelError("E_IPC_SHARED", "worker.ipc.shared.init failed", normalizeKernelError(error));
    }
  }

  async handleSharedIpcNotify() {
    if (!this.sharedIpc.enabled || !this.sharedIpc.endpoint) {
      return 0;
    }
    const frames = this.sharedIpc.endpoint.inbound.drainFrames();
    for (const frame of frames) {
      const parsed = decodeSharedEnvelopeBytes(frame);
      const envelope = assertEnvelope(parsed);
      if (!isRequestEnvelope(envelope)) {
        continue;
      }
      await this.handleEnvelope(envelope);
    }
    return frames.length;
  }

  start() {
    if (this.started) {
      return;
    }

    this.started = true;
    try {
      if (this.failBoot) {
        throw new KernelError("E_BOOT", "Boot failed due to failBoot flag");
      }

      void this.ensureStorageInitialized().catch((error) => {
        this.emitWorkerError(normalizeKernelError(error));
      });
      void this.ensurePersistenceAttempted().catch((error) => {
        this.emitWorkerError(normalizeKernelError(error));
      });
      this.emitEvent("worker.ready", {
        protocol: "phase0.v1",
        bootSessionId: this.bootSessionId,
        runtimeMode: this.getRuntimeModeState(),
        signaturePolicy: this.describeSignaturePolicy(),
      });
    } catch (error) {
      this.emitWorkerError(normalizeKernelError(error));
    }
  }

  async ensureStorageInitialized() {
    if (!this.storageInitPromise) {
      this.storageInitPromise = this.storage.initialize().catch((error) => {
        throw new KernelError("E_STORAGE", "Storage initialization failed", normalizeKernelError(error));
      });
    }
    return this.storageInitPromise;
  }

  async ensurePersistenceAttempted() {
    if (!this.persistenceInitPromise) {
      this.persistenceInitPromise = (async () => {
        await this.ensureStorageInitialized();
        return this.storage.requestPersistentStorage();
      })();
    }
    return this.persistenceInitPromise;
  }

  resolveRuntimeUrl(rawUrl, fieldName = "url", code = "E_PACKAGE_POINTER") {
    const value = ensureUrlString(rawUrl, fieldName, code);
    try {
      const url = new URL(value, this.runtimeUrl);
      assertAllowedUrlProtocol(url, fieldName, PACKAGE_URL_PROTOCOLS, code);
      return url.toString();
    } catch (error) {
      if (error instanceof KernelError) {
        throw error;
      }
      throw new KernelError(code, `${fieldName} is not a valid URL`, normalizeKernelError(error));
    }
  }

  defaultChannelPointerUrl(channel) {
    return this.resolveRuntimeUrl(`../channels/${channel}.json`, "channel pointer URL", "E_PACKAGE_POINTER");
  }

  ensureFetchAvailable() {
    if (!this.fetchImpl) {
      throw new KernelError("E_PACKAGE_FETCH", "Fetch API is unavailable in this runtime");
    }
    return this.fetchImpl;
  }

  ensureWebSocketAvailable() {
    if (!this.webSocketImpl) {
      throw new KernelError("E_NET_UNAVAILABLE", "WebSocket API is unavailable in this runtime");
    }
    return this.webSocketImpl;
  }

  async fetchJson(url, { cache = "no-store", label = "resource" } = {}) {
    const fetchImpl = this.ensureFetchAvailable();
    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        cache,
      });
    } catch (error) {
      throw new KernelError(
        "E_PACKAGE_FETCH",
        `Failed to fetch ${label}: ${normalizeError(error).message}`,
        normalizeKernelError(error),
      );
    }

    if (!response.ok) {
      throw new KernelError("E_PACKAGE_FETCH", `Failed to fetch ${label}: HTTP ${response.status}`, {
        url,
        status: response.status,
      });
    }

    try {
      return await response.json();
    } catch (error) {
      throw new KernelError(
        "E_PACKAGE_POINTER",
        `${label} is not valid JSON: ${normalizeError(error).message}`,
        normalizeKernelError(error),
      );
    }
  }

  async fetchBytes(url, { cache = "no-store", label = "artifact" } = {}) {
    const fetchImpl = this.ensureFetchAvailable();
    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        cache,
      });
    } catch (error) {
      throw new KernelError(
        "E_PACKAGE_FETCH",
        `Failed to fetch ${label}: ${normalizeError(error).message}`,
        normalizeKernelError(error),
      );
    }

    if (!response.ok) {
      throw new KernelError("E_PACKAGE_FETCH", `Failed to fetch ${label}: HTTP ${response.status}`, {
        url,
        status: response.status,
      });
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes;
  }

  async verifyArtifactDigest({ bytes, expectedDigest, label, metadata = null }) {
    const actualDigest = await sha256DigestHex(bytes);
    if (actualDigest !== expectedDigest) {
      const details = {
        expectedDigest: `${SHA256_PREFIX}${expectedDigest}`,
        actualDigest: `${SHA256_PREFIX}${actualDigest}`,
        ...metadata,
      };
      this.emitPackageEvent("package.verify.failed", {
        artifact: label,
        ...details,
      });
      throw new KernelError("E_VERIFY", `${label} digest mismatch`, details);
    }
    return actualDigest;
  }

  resolvePackageRequest(payload, methodName) {
    const request = payload === undefined || payload === null ? {} : ensurePayloadObject(payload, methodName);
    const channel = ensureChannelName(request.channel ?? DEFAULT_CHANNEL, `${methodName} channel`, "E_PACKAGE_POINTER");
    const appId = ensureNonEmptyString(request.appId ?? DEFAULT_APP_ID, `${methodName} appId`, "E_PACKAGE_POINTER");
    const pointerUrl = this.resolveRuntimeUrl(
      request.pointerUrl ?? this.defaultChannelPointerUrl(channel),
      `${methodName} pointerUrl`,
      "E_PACKAGE_POINTER",
    );
    return {
      channel,
      appId,
      pointerUrl,
    };
  }

  resolvePackagePublishRequest(payload, methodName = "kernel.package.publish") {
    const request = ensurePayloadObject(payload, methodName);
    let manifestPayload;
    let manifestBytes;
    if (typeof request.manifest === "string") {
      manifestBytes = TEXT_ENCODER.encode(request.manifest);
      try {
        manifestPayload = JSON.parse(request.manifest);
      } catch (error) {
        throw new KernelError("E_MANIFEST", `${methodName} manifest must be valid JSON`, normalizeKernelError(error));
      }
    } else if (isPlainObject(request.manifest)) {
      manifestPayload = cloneSerializable(request.manifest);
      manifestBytes = TEXT_ENCODER.encode(JSON.stringify(manifestPayload, null, 2));
    } else {
      throw new KernelError("E_MANIFEST", `${methodName} manifest must be an object or JSON string`);
    }

    const manifest = ensureManifest(manifestPayload);
    const appId = ensureNonEmptyString(request.appId ?? manifest.id, `${methodName} appId`, "E_PACKAGE");
    if (manifest.id !== appId) {
      throw new KernelError("E_MANIFEST", `${methodName} appId must match manifest.id`, {
        appId,
        manifestId: manifest.id,
      });
    }

    if (!Object.prototype.hasOwnProperty.call(request, "module")) {
      throw new KernelError("E_ARTIFACT", `${methodName} requires payload.module`);
    }
    const moduleEncoding = this.resolveFsEncoding(request.moduleEncoding ?? "base64", `${methodName} moduleEncoding`);
    const moduleBytes = this.coerceFsWriteBytes(request.module, moduleEncoding, `${methodName} module`);
    const channel = ensureChannelName(request.channel ?? DEFAULT_LOCAL_CHANNEL, `${methodName} channel`, "E_PACKAGE");
    const manifestSource = typeof request.manifestSource === "string" && request.manifestSource.length > 0 ? request.manifestSource : null;
    const moduleSource = typeof request.moduleSource === "string" && request.moduleSource.length > 0 ? request.moduleSource : null;
    const moduleSignature = normalizeOptionalSignatureMetadata(
      request.moduleSignature,
      `${methodName} moduleSignature`,
      "E_PACKAGE",
    );

    return {
      channel,
      appId,
      manifest,
      manifestBytes,
      moduleBytes,
      manifestSignature: manifest.signature ?? null,
      moduleSignature,
      manifestSource,
      moduleSource,
    };
  }

  normalizeResolvedPackage(pointer, { channel, appId, pointerUrl }) {
    if (!isPlainObject(pointer)) {
      throw new KernelError("E_PACKAGE_POINTER", "Channel pointer must be a JSON object");
    }
    if (pointer.schema !== CHANNEL_POINTER_SCHEMA) {
      throw new KernelError("E_PACKAGE_POINTER", `Unsupported pointer schema: ${String(pointer.schema)}`);
    }

    const pointerChannel = ensureChannelName(pointer.channel, "pointer channel", "E_PACKAGE_POINTER");
    if (pointerChannel !== channel) {
      throw new KernelError("E_PACKAGE_POINTER", "Pointer channel does not match request", {
        expectedChannel: channel,
        actualChannel: pointerChannel,
      });
    }

    if (!isPlainObject(pointer.apps)) {
      throw new KernelError("E_PACKAGE_POINTER", "Pointer apps map must be an object");
    }

    const appEntry = pointer.apps[appId];
    if (!isPlainObject(appEntry)) {
      throw new KernelError("E_PACKAGE_POINTER", `Pointer does not contain app '${appId}'`);
    }

    if (!isPlainObject(appEntry.manifest)) {
      throw new KernelError("E_PACKAGE_POINTER", "Pointer app manifest descriptor is required");
    }
    if (!isPlainObject(appEntry.module)) {
      throw new KernelError("E_PACKAGE_POINTER", "Pointer app module descriptor is required");
    }

    const manifestDigest = ensureSha256Digest(
      appEntry.manifest.digest,
      "pointer app manifest digest",
      "E_PACKAGE_POINTER",
    );
    const moduleDigest = ensureSha256Digest(appEntry.module.digest, "pointer app module digest", "E_PACKAGE_POINTER");
    const manifestSignature = normalizeOptionalSignatureMetadata(
      appEntry.manifest,
      "pointer app manifest signature",
      "E_PACKAGE_POINTER",
    );
    const moduleSignature = normalizeOptionalSignatureMetadata(
      appEntry.module,
      "pointer app module signature",
      "E_PACKAGE_POINTER",
    );
    const manifestUrlRaw = ensureUrlString(appEntry.manifest.url, "pointer app manifest url", "E_PACKAGE_POINTER");
    const moduleUrlRaw = ensureUrlString(appEntry.module.url, "pointer app module url", "E_PACKAGE_POINTER");
    let manifestUrl;
    let moduleUrl;
    try {
      const manifestUrlValue = new URL(manifestUrlRaw, pointerUrl);
      const moduleUrlValue = new URL(moduleUrlRaw, pointerUrl);
      assertAllowedUrlProtocol(
        manifestUrlValue,
        "pointer app manifest url",
        PACKAGE_URL_PROTOCOLS,
        "E_PACKAGE_POINTER",
      );
      assertAllowedUrlProtocol(moduleUrlValue, "pointer app module url", PACKAGE_URL_PROTOCOLS, "E_PACKAGE_POINTER");
      assertImmutableArtifactUrl(manifestUrlValue, {
        digest: manifestDigest,
        kind: "manifest",
        fieldName: "pointer app manifest url",
        code: "E_PACKAGE_POINTER",
      });
      assertImmutableArtifactUrl(moduleUrlValue, {
        digest: moduleDigest,
        kind: "module",
        fieldName: "pointer app module url",
        code: "E_PACKAGE_POINTER",
      });
      manifestUrl = manifestUrlValue.toString();
      moduleUrl = moduleUrlValue.toString();
    } catch (error) {
      if (error instanceof KernelError) {
        throw error;
      }
      throw new KernelError("E_PACKAGE_POINTER", "Pointer artifact URL is invalid", normalizeKernelError(error));
    }

    return {
      channel,
      appId,
      pointerUrl,
      manifestDigest,
      moduleDigest,
      signatures: {
        manifest: manifestSignature,
        module: moduleSignature,
      },
      manifestUrl,
      moduleUrl,
      updatedAt: typeof pointer.updatedAt === "string" ? pointer.updatedAt : null,
    };
  }

  async resolvePackage(payload, methodName = "kernel.package.resolve") {
    const request = this.resolvePackageRequest(payload, methodName);
    const pointer = await this.fetchJson(request.pointerUrl, {
      cache: "no-store",
      label: "channel pointer",
    });
    return this.normalizeResolvedPackage(pointer, request);
  }

  async handleEnvelope(incomingEnvelope) {
    const envelope = assertEnvelope(incomingEnvelope);
    if (!isRequestEnvelope(envelope)) {
      return null;
    }

    try {
      this.assertMessageWithinQuota(envelope, "request envelope");
      return await this.requestQueue.push(envelope);
    } catch (error) {
      const normalized = normalizeKernelError(error);
      this.emitResponse(envelope, makeFailurePayload(normalized));
      return null;
    }
  }

  reportProtocolError(error) {
    this.emitWorkerError({
      code: "E_PROTOCOL",
      message: `Invalid envelope: ${normalizeError(error).message}`,
      details: null,
    });
  }

  async processRequest(requestEnvelope) {
    try {
      const result = await this.dispatchRequest(requestEnvelope);
      this.emitResponse(requestEnvelope, makeSuccessPayload(result));
      return result;
    } catch (error) {
      const normalized = normalizeKernelError(error);
      this.emitResponse(requestEnvelope, makeFailurePayload(normalized));
      return null;
    }
  }

  async dispatchRequest(requestEnvelope) {
    const { method, payload, from } = requestEnvelope;
    this.assertBootSequence(method);

    switch (method) {
      case "worker.ack":
        return this.handleWorkerAck(payload, from);
      case "worker.ipc.shared.init":
        return this.handleSharedIpcInit(payload, from);
      case "kernel.package.resolve":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handlePackageResolve(payload);
      case "kernel.package.publish":
        this.assertPrincipalRight(from, "proc", "spawn", method);
        return this.handlePackagePublish(payload);
      case "kernel.package.install":
        this.assertPrincipalRight(from, "proc", "spawn", method);
        return this.handlePackageInstall(payload);
      case "kernel.packages.list":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handlePackagesList();
      case "kernel.spawn":
        this.assertPrincipalRight(from, "proc", "spawn", method);
        return this.handleSpawn(payload);
      case "kernel.stop":
        this.assertPrincipalRight(from, "proc", "stop", method);
        return this.handleStop(payload);
      case "kernel.app.ping":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handlePing(payload);
      case "kernel.stdio.pipe.open":
        return this.handleStdioPipeOpen(payload, from);
      case "kernel.stdio.pipe.read":
        return this.handleStdioPipeRead(payload, from);
      case "kernel.stdio.pipe.write":
        return this.handleStdioPipeWrite(payload, from);
      case "kernel.stdio.pipe.close":
        return this.handleStdioPipeClose(payload, from);
      case "kernel.app.net.request":
        return this.handleLegacyNetRequest(payload, from);
      case "kernel.net.http.request":
        return this.handleNetHttpRequest(payload, from);
      case "kernel.net.ws.connect":
        return this.handleNetWsConnect(payload, from);
      case "kernel.net.ws.send":
        return this.handleNetWsSend(payload, from);
      case "kernel.net.ws.recv":
        return this.handleNetWsRecv(payload, from);
      case "kernel.net.ws.close":
        return this.handleNetWsClose(payload, from);
      case "kernel.net.state":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleNetState();
      case "kernel.screen.open":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleScreenOpen(payload, from);
      case "kernel.screen.list":
      case "kernel.screen.state":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleScreenList(payload);
      case "kernel.screen.focus":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleScreenFocus(payload, from);
      case "kernel.screen.read":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleScreenRead(payload);
      case "kernel.screen.draw":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleScreenDraw(payload, from);
      case "kernel.screen.close":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleScreenClose(payload, from);
      case "kernel.instances.list":
        this.assertPrincipalRight(from, "proc", "list", method);
        return this.handleListInstances();
      case "kernel.handles.list":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleListHandles(payload);
      case "kernel.ipc.send":
        return this.handleIpcSend(payload, from);
      case "kernel.ipc.recv":
        return this.handleIpcRecv(payload, from);
      case "kernel.fs.open":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleFsOpen(payload);
      case "kernel.fs.read":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleFsRead(payload);
      case "kernel.fs.write":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleFsWrite(payload);
      case "kernel.fs.list":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleFsList(payload);
      case "kernel.fs.rename":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleFsRename(payload);
      case "kernel.fs.stat":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleFsStat(payload);
      case "kernel.fs.delete":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleFsDelete(payload);
      case "kernel.storage.state":
      case "kernel.storage.persistence.status":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleStorageState();
      case "kernel.data.export":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleDataExport();
      case "kernel.data.import":
        this.assertPrincipalRight(from, "proc", "inspect", method);
        return this.handleDataImport(payload);
      default:
        throw new KernelError("E_METHOD", `Unsupported IPC method: ${method}`);
    }
  }

  handleWorkerAck(payload, from) {
    if (from !== "shell") {
      throw new KernelError("E_AUTH", "worker.ack is only accepted from shell principal");
    }

    this.bootAcknowledged = true;
    const shell = payload && typeof payload.shell === "string" ? payload.shell : "shell";
    return {
      acknowledged: true,
      bootSessionId: this.bootSessionId,
      shell,
    };
  }

  async handlePackageResolve(payload) {
    const resolved = await this.resolvePackage(payload, "kernel.package.resolve");
    return {
      ...resolved,
      packageRef: {
        channel: resolved.channel,
        appId: resolved.appId,
        manifestDigest: resolved.manifestDigest,
        moduleDigest: resolved.moduleDigest,
      },
      signatures: cloneSerializable(resolved.signatures),
      cachePlan: {
        immutableUrls: [resolved.manifestUrl, resolved.moduleUrl],
        mutableUrls: [resolved.pointerUrl],
      },
    };
  }

  async handlePackageInstall(payload) {
    let resolved = null;
    try {
      await this.ensureStorageInitialized();
      resolved = await this.resolvePackage(payload, "kernel.package.install");

      const manifestBytes = await this.fetchBytes(resolved.manifestUrl, {
        cache: "no-store",
        label: "package manifest",
      });
      const moduleBytes = await this.fetchBytes(resolved.moduleUrl, {
        cache: "no-store",
        label: "package module",
      });

      await this.verifyArtifactDigest({
        bytes: manifestBytes,
        expectedDigest: resolved.manifestDigest,
        label: "manifest",
        metadata: {
          appId: resolved.appId,
          channel: resolved.channel,
          sourceUrl: resolved.manifestUrl,
        },
      });
      await this.verifyArtifactDigest({
        bytes: moduleBytes,
        expectedDigest: resolved.moduleDigest,
        label: "module",
        metadata: {
          appId: resolved.appId,
          channel: resolved.channel,
          sourceUrl: resolved.moduleUrl,
        },
      });

      let manifest;
      try {
        manifest = JSON.parse(TEXT_DECODER.decode(manifestBytes));
      } catch (error) {
        throw new KernelError("E_MANIFEST", "Manifest payload is not valid JSON", normalizeKernelError(error));
      }
      const validatedManifest = ensureManifest(manifest);
      if (validatedManifest.id !== resolved.appId) {
        throw new KernelError("E_MANIFEST", "Manifest app id does not match pointer entry", {
          expectedAppId: resolved.appId,
          manifestAppId: validatedManifest.id,
        });
      }
      const manifestSignature = resolved.signatures?.manifest ?? validatedManifest.signature ?? null;
      const moduleSignature = resolved.signatures?.module ?? null;

      await this.verifyArtifactSignature({
        artifact: "manifest",
        bytes: manifestBytes,
        signature: manifestSignature,
        channel: resolved.channel,
        appId: resolved.appId,
        stage: "install",
      });
      await this.verifyArtifactSignature({
        artifact: "module",
        bytes: moduleBytes,
        signature: moduleSignature,
        channel: resolved.channel,
        appId: resolved.appId,
        stage: "install",
      });

      const installResult = await this.storage.installPackageArtifacts({
        channel: resolved.channel,
        appId: resolved.appId,
        pointerUrl: resolved.pointerUrl,
        manifestUrl: resolved.manifestUrl,
        moduleUrl: resolved.moduleUrl,
        artifacts: [
          {
            kind: "manifest",
            digest: resolved.manifestDigest,
            bytes: manifestBytes,
            sourceUrl: resolved.manifestUrl,
            signature: manifestSignature,
          },
          {
            kind: "module",
            digest: resolved.moduleDigest,
            bytes: moduleBytes,
            sourceUrl: resolved.moduleUrl,
            signature: moduleSignature,
          },
        ],
      });

      this.emitPackageEvent("package.install.complete", {
        appId: resolved.appId,
        channel: resolved.channel,
        manifestDigest: `${SHA256_PREFIX}${resolved.manifestDigest}`,
        moduleDigest: `${SHA256_PREFIX}${resolved.moduleDigest}`,
        reusedAll: installResult.reusedAll,
        persisted: installResult.persisted,
      });

      return {
        ...resolved,
        packageRef: {
          channel: resolved.channel,
          appId: resolved.appId,
          manifestDigest: resolved.manifestDigest,
          moduleDigest: resolved.moduleDigest,
        },
        signatures: {
          manifest: cloneSerializable(manifestSignature),
          module: cloneSerializable(moduleSignature),
        },
        install: installResult.install,
        artifacts: installResult.artifacts,
        reusedAll: installResult.reusedAll,
        persisted: installResult.persisted,
        cachePlan: {
          immutableUrls: [resolved.manifestUrl, resolved.moduleUrl],
          mutableUrls: [resolved.pointerUrl],
        },
      };
    } catch (error) {
      const normalized = normalizeKernelError(error);
      this.emitPackageEvent("package.install.failed", {
        appId: resolved?.appId ?? null,
        channel: resolved?.channel ?? null,
        code: normalized.code,
        message: normalized.message,
      });
      throw error;
    }
  }

  async handlePackagePublish(payload) {
    let published = null;
    try {
      await this.ensureStorageInitialized();
      published = this.resolvePackagePublishRequest(payload, "kernel.package.publish");
      const manifestDigest = await sha256DigestHex(published.manifestBytes);
      const moduleDigest = await sha256DigestHex(published.moduleBytes);

      try {
        await WebAssembly.compile(toArrayBuffer(published.moduleBytes));
      } catch (error) {
        throw new KernelError(
          "E_ARTIFACT",
          `kernel.package.publish module is not valid Wasm: ${normalizeError(error).message}`,
          normalizeKernelError(error),
        );
      }

      await this.verifyArtifactDigest({
        bytes: published.manifestBytes,
        expectedDigest: manifestDigest,
        label: "published manifest",
        metadata: {
          appId: published.appId,
          channel: published.channel,
        },
      });
      await this.verifyArtifactDigest({
        bytes: published.moduleBytes,
        expectedDigest: moduleDigest,
        label: "published module",
        metadata: {
          appId: published.appId,
          channel: published.channel,
        },
      });

      const installResult = await this.storage.installPackageArtifacts({
        channel: published.channel,
        appId: published.appId,
        pointerUrl: null,
        manifestUrl: published.manifestSource,
        moduleUrl: published.moduleSource,
        artifacts: [
          {
            kind: "manifest",
            digest: manifestDigest,
            bytes: published.manifestBytes,
            sourceUrl: published.manifestSource,
            signature: published.manifestSignature,
          },
          {
            kind: "module",
            digest: moduleDigest,
            bytes: published.moduleBytes,
            sourceUrl: published.moduleSource,
            signature: published.moduleSignature,
          },
        ],
      });

      this.emitPackageEvent("package.publish.complete", {
        appId: published.appId,
        channel: published.channel,
        manifestDigest: `${SHA256_PREFIX}${manifestDigest}`,
        moduleDigest: `${SHA256_PREFIX}${moduleDigest}`,
        reusedAll: installResult.reusedAll,
        persisted: installResult.persisted,
      });

      return {
        channel: published.channel,
        appId: published.appId,
        manifestDigest,
        moduleDigest,
        packageRef: {
          channel: published.channel,
          appId: published.appId,
          manifestDigest,
          moduleDigest,
        },
        signatures: {
          manifest: cloneSerializable(published.manifestSignature),
          module: cloneSerializable(published.moduleSignature),
        },
        install: installResult.install,
        artifacts: installResult.artifacts,
        reusedAll: installResult.reusedAll,
        persisted: installResult.persisted,
      };
    } catch (error) {
      const normalized = normalizeKernelError(error);
      this.emitPackageEvent("package.publish.failed", {
        appId: published?.appId ?? null,
        channel: published?.channel ?? null,
        code: normalized.code,
        message: normalized.message,
      });
      throw error;
    }
  }

  async handlePackagesList() {
    await this.ensureStorageInitialized();
    return this.storage.listPackageInstalls();
  }

  async loadInstalledPackage(packageRef, methodName = "kernel.spawn") {
    await this.ensureStorageInitialized();
    const installRecord = await this.storage.getInstalledPackage(packageRef.channel, packageRef.appId);
    if (!installRecord) {
      throw new KernelError("E_PACKAGE_NOT_INSTALLED", `${methodName} package is not installed`, {
        channel: packageRef.channel,
        appId: packageRef.appId,
      });
    }

    if (
      installRecord.manifestDigest !== packageRef.manifestDigest ||
      installRecord.moduleDigest !== packageRef.moduleDigest
    ) {
      throw new KernelError("E_PACKAGE_NOT_INSTALLED", `${methodName} package digest reference mismatch`, {
        channel: packageRef.channel,
        appId: packageRef.appId,
        expectedManifestDigest: `${SHA256_PREFIX}${installRecord.manifestDigest}`,
        expectedModuleDigest: `${SHA256_PREFIX}${installRecord.moduleDigest}`,
        requestedManifestDigest: `${SHA256_PREFIX}${packageRef.manifestDigest}`,
        requestedModuleDigest: `${SHA256_PREFIX}${packageRef.moduleDigest}`,
      });
    }

    const manifestArtifact = await this.storage.readPackageArtifact({
      kind: "manifest",
      digest: installRecord.manifestDigest,
    });
    const moduleArtifact = await this.storage.readPackageArtifact({
      kind: "module",
      digest: installRecord.moduleDigest,
    });

    await this.verifyArtifactDigest({
      bytes: manifestArtifact.bytes,
      expectedDigest: installRecord.manifestDigest,
      label: "installed manifest",
      metadata: {
        appId: packageRef.appId,
        channel: packageRef.channel,
      },
    });
    await this.verifyArtifactDigest({
      bytes: moduleArtifact.bytes,
      expectedDigest: installRecord.moduleDigest,
      label: "installed module",
      metadata: {
        appId: packageRef.appId,
        channel: packageRef.channel,
      },
    });

    let manifest;
    try {
      manifest = JSON.parse(TEXT_DECODER.decode(manifestArtifact.bytes));
    } catch (error) {
      throw new KernelError("E_MANIFEST", "Installed manifest is not valid JSON", normalizeKernelError(error));
    }

    const validatedManifest = ensureManifest(manifest);
    if (validatedManifest.id !== packageRef.appId) {
      throw new KernelError("E_MANIFEST", "Installed manifest id does not match packageRef appId", {
        expectedAppId: packageRef.appId,
        manifestAppId: validatedManifest.id,
      });
    }
    const manifestSignature = installRecord.manifestSignature ?? validatedManifest.signature ?? null;
    const moduleSignature = installRecord.moduleSignature ?? null;

    await this.verifyArtifactSignature({
      artifact: "manifest",
      bytes: manifestArtifact.bytes,
      signature: manifestSignature,
      channel: packageRef.channel,
      appId: packageRef.appId,
      stage: "spawn",
    });
    await this.verifyArtifactSignature({
      artifact: "module",
      bytes: moduleArtifact.bytes,
      signature: moduleSignature,
      channel: packageRef.channel,
      appId: packageRef.appId,
      stage: "spawn",
    });

    return {
      installRecord,
      manifest: validatedManifest,
      wasmBytes: toArrayBuffer(moduleArtifact.bytes),
      signatures: {
        manifest: cloneSerializable(manifestSignature),
        module: cloneSerializable(moduleSignature),
      },
    };
  }

  requireInstanceRecord(instanceId, methodName) {
    const instance = this.instances.get(instanceId);
    if (!instance) {
      throw new KernelError("E_NO_INSTANCE", `${methodName} unknown instance id: ${instanceId}`);
    }
    return instance;
  }

  createStdioStreamState(stream, mode) {
    return {
      stream,
      mode,
      queue: [],
      nextChunkId: 1,
      droppedChunks: 0,
      pipeId: null,
      closed: false,
    };
  }

  createInstanceStdioState(instanceId) {
    return {
      ownerId: instanceId,
      streams: {
        stdin: this.createStdioStreamState("stdin", "write"),
        stdout: this.createStdioStreamState("stdout", "read"),
        stderr: this.createStdioStreamState("stderr", "read"),
      },
      handles: {
        stdin: null,
        stdout: null,
        stderr: null,
      },
    };
  }

  requireInstanceStdioStream(instanceId, stream, methodName) {
    const instance = this.requireInstanceRecord(instanceId, methodName);
    const streamState = instance?.stdio?.streams?.[stream] ?? null;
    if (!streamState) {
      throw new KernelError("E_STDIO", `${methodName} missing stdio stream ${stream} for ${instanceId}`);
    }
    return {
      instance,
      streamState,
    };
  }

  splitStdioTextChunks(text) {
    if (text.length <= this.maxStdioPipeChunkBytes) {
      return [text];
    }
    const chunks = [];
    for (let offset = 0; offset < text.length; offset += this.maxStdioPipeChunkBytes) {
      chunks.push(text.slice(offset, offset + this.maxStdioPipeChunkBytes));
    }
    return chunks;
  }

  splitStdioByteChunks(bytes) {
    if (bytes.byteLength <= this.maxStdioPipeChunkBytes) {
      return [new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))];
    }
    const chunks = [];
    for (let offset = 0; offset < bytes.byteLength; offset += this.maxStdioPipeChunkBytes) {
      const end = Math.min(offset + this.maxStdioPipeChunkBytes, bytes.byteLength);
      chunks.push(new Uint8Array(bytes.buffer.slice(bytes.byteOffset + offset, bytes.byteOffset + end)));
    }
    return chunks;
  }

  pushStdioQueueEntry(streamState, entry, { methodName = "kernel.stdio", allowDrop = false } = {}) {
    if (streamState.queue.length >= this.maxStdioPipeQueueDepth) {
      if (!allowDrop) {
        throw new KernelError("E_QUEUE_FULL", `${methodName} queue depth exceeded`, {
          stream: streamState.stream,
          maxQueueDepth: this.maxStdioPipeQueueDepth,
          queueDepth: streamState.queue.length,
        });
      }
      streamState.queue.shift();
      streamState.droppedChunks += 1;
    }
    streamState.queue.push(entry);
  }

  appendInstanceStdioOutput(instance, stream, value, source = "app") {
    if (!instance || !instance.stdio || typeof value !== "string" || value.length === 0) {
      return;
    }
    const streamState = instance.stdio.streams?.[stream] ?? null;
    if (!streamState || streamState.mode !== "read") {
      return;
    }

    const chunks = this.splitStdioTextChunks(value);
    const timestamp = new Date().toISOString();
    for (const chunk of chunks) {
      this.pushStdioQueueEntry(
        streamState,
        {
          chunkId: streamState.nextChunkId,
          data: chunk,
          byteLength: TEXT_ENCODER.encode(chunk).byteLength,
          timestamp,
          source,
        },
        {
          methodName: "kernel.spawn",
          allowDrop: true,
        },
      );
      streamState.nextChunkId += 1;
    }
  }

  enqueueInstanceStdinBytes(instance, bytes, methodName = "kernel.stdio.pipe.write") {
    if (!instance?.stdio) {
      throw new KernelError("E_STDIO", `${methodName} instance does not expose stdin`);
    }
    const streamState = instance.stdio.streams?.stdin ?? null;
    if (!streamState || streamState.mode !== "write") {
      throw new KernelError("E_STDIO", `${methodName} stdin stream unavailable`);
    }
    if (streamState.closed) {
      throw new KernelError("E_STATE", `${methodName} stdin stream is closed`);
    }

    const chunks = this.splitStdioByteChunks(bytes);
    const availableSlots = this.maxStdioPipeQueueDepth - streamState.queue.length;
    if (chunks.length > availableSlots) {
      throw new KernelError("E_QUEUE_FULL", `${methodName} queue depth exceeded`, {
        stream: "stdin",
        requestedChunks: chunks.length,
        queueDepth: streamState.queue.length,
        maxQueueDepth: this.maxStdioPipeQueueDepth,
      });
    }

    const timestamp = new Date().toISOString();
    for (const chunk of chunks) {
      this.pushStdioQueueEntry(
        streamState,
        {
          chunkId: streamState.nextChunkId,
          bytes: chunk,
          byteLength: chunk.byteLength,
          offset: 0,
          timestamp,
          source: "pipe.write",
        },
        {
          methodName,
          allowDrop: false,
        },
      );
      streamState.nextChunkId += 1;
    }
    return chunks.length;
  }

  consumeInstanceStdinBytes(instance, maxBytes) {
    if (!instance?.stdio || maxBytes <= 0) {
      return new Uint8Array(0);
    }
    const streamState = instance.stdio.streams?.stdin ?? null;
    if (!streamState) {
      return new Uint8Array(0);
    }

    const output = new Uint8Array(maxBytes);
    let written = 0;
    while (written < maxBytes && streamState.queue.length > 0) {
      const head = streamState.queue[0];
      if (!(head?.bytes instanceof Uint8Array)) {
        streamState.queue.shift();
        continue;
      }

      const start = Number.isInteger(head.offset) && head.offset >= 0 ? head.offset : 0;
      if (start >= head.bytes.byteLength) {
        streamState.queue.shift();
        continue;
      }

      const remaining = head.bytes.byteLength - start;
      const toCopy = Math.min(remaining, maxBytes - written);
      output.set(head.bytes.subarray(start, start + toCopy), written);
      head.offset = start + toCopy;
      written += toCopy;
      if (head.offset >= head.bytes.byteLength) {
        streamState.queue.shift();
      }
    }
    return output.subarray(0, written);
  }

  describeStdioPipe(pipe, streamState) {
    return {
      pipeId: pipe.pipeId,
      ownerId: pipe.ownerId,
      instanceId: pipe.instanceId,
      stream: pipe.stream,
      mode: pipe.mode,
      queueDepth: streamState.queue.length,
      droppedChunks: streamState.droppedChunks,
      streamClosed: streamState.closed,
      createdAt: pipe.createdAt,
    };
  }

  requireStdioPipe(pipeId, callerId, methodName) {
    const pipe = this.stdioPipes.get(pipeId);
    if (!pipe) {
      throw new KernelError("E_STDIO", `${methodName} unknown pipe id: ${pipeId}`);
    }
    if (pipe.ownerId !== callerId) {
      throw new KernelError("E_AUTH", `${methodName} denied: ${callerId} does not own ${pipeId}`);
    }
    const streamStateInfo = this.requireInstanceStdioStream(pipe.instanceId, pipe.stream, methodName);
    return {
      pipe,
      ...streamStateInfo,
    };
  }

  handleStdioPipeOpen(payload, callerId) {
    const methodName = "kernel.stdio.pipe.open";
    const request = ensurePayloadObject(payload, methodName);
    const instanceId = ensureNonEmptyString(request.instanceId, `${methodName} instanceId`, "E_STDIO");
    const stream = ensureStdioStream(request.stream, `${methodName} stream`, "E_STDIO");
    const mode = ensureStdioMode(request.mode, stream, `${methodName} mode`, "E_STDIO");

    if (callerId !== instanceId) {
      this.assertPrincipalRight(callerId, "proc", "proxy", methodName);
    }

    const right = mode === "read" ? "read" : "write";
    this.assertPrincipalRight(instanceId, stream, right, methodName);

    const { instance, streamState } = this.requireInstanceStdioStream(instanceId, stream, methodName);
    if (streamState.pipeId) {
      throw new KernelError("E_STATE", `${methodName} ${instanceId}:${stream} already has an open pipe`, {
        pipeId: streamState.pipeId,
      });
    }
    if (streamState.closed && mode === "write") {
      throw new KernelError("E_STATE", `${methodName} stdin stream is closed`);
    }

    const pipeId = `pipe-${this.stdioPipeCounter}`;
    this.stdioPipeCounter += 1;
    const pipe = {
      pipeId,
      ownerId: callerId,
      instanceId,
      stream,
      mode,
      createdAt: new Date().toISOString(),
    };
    this.stdioPipes.set(pipeId, pipe);
    streamState.pipeId = pipeId;

    return {
      pipe: this.describeStdioPipe(pipe, streamState),
      instanceStatus: instance.status,
    };
  }

  handleStdioPipeRead(payload, callerId) {
    const methodName = "kernel.stdio.pipe.read";
    const request = ensurePayloadObject(payload, methodName);
    const pipeId = ensureNonEmptyString(request.pipeId, `${methodName} pipeId`, "E_STDIO");
    const limit =
      request.limit === undefined
        ? DEFAULT_STDIO_PIPE_READ_LIMIT
        : ensurePositiveInteger(request.limit, `${methodName} limit`, "E_STDIO");

    const { pipe, instance, streamState } = this.requireStdioPipe(pipeId, callerId, methodName);
    if (pipe.mode !== "read") {
      throw new KernelError("E_STATE", `${methodName} pipe ${pipeId} is not readable`, {
        mode: pipe.mode,
      });
    }

    const count = Math.min(limit, streamState.queue.length);
    const drained = streamState.queue.splice(0, count);
    const chunks = drained.map((entry) => ({
      chunkId: entry.chunkId,
      data:
        typeof entry.data === "string"
          ? entry.data
          : entry.bytes instanceof Uint8Array
            ? decodeBytesData(entry.bytes, "utf8")
            : "",
      byteLength: Number.isInteger(entry.byteLength) ? entry.byteLength : 0,
      timestamp: entry.timestamp ?? null,
      source: entry.source ?? null,
    }));

    return {
      pipe: this.describeStdioPipe(pipe, streamState),
      instanceStatus: instance.status,
      readCount: chunks.length,
      chunks,
    };
  }

  handleStdioPipeWrite(payload, callerId) {
    const methodName = "kernel.stdio.pipe.write";
    const request = ensurePayloadObject(payload, methodName);
    const pipeId = ensureNonEmptyString(request.pipeId, `${methodName} pipeId`, "E_STDIO");

    const { pipe, instance, streamState } = this.requireStdioPipe(pipeId, callerId, methodName);
    if (pipe.mode !== "write") {
      throw new KernelError("E_STATE", `${methodName} pipe ${pipeId} is not writable`, {
        mode: pipe.mode,
      });
    }
    if (instance.status !== "running") {
      throw new KernelError("E_STATE", `${methodName} requires a running instance`);
    }
    if (streamState.closed) {
      throw new KernelError("E_STATE", `${methodName} stdin stream is closed`);
    }

    const encoding = this.resolveFsEncoding(request.encoding ?? "utf8", `${methodName} encoding`);
    const bytes = this.coerceFsWriteBytes(request.data, encoding, methodName);
    if (bytes.byteLength === 0) {
      return {
        pipe: this.describeStdioPipe(pipe, streamState),
        wroteBytes: 0,
        wroteChunks: 0,
      };
    }

    const wroteChunks = this.enqueueInstanceStdinBytes(instance, bytes, methodName);
    return {
      pipe: this.describeStdioPipe(pipe, streamState),
      wroteBytes: bytes.byteLength,
      wroteChunks,
    };
  }

  handleStdioPipeClose(payload, callerId) {
    const methodName = "kernel.stdio.pipe.close";
    const request = ensurePayloadObject(payload, methodName);
    const pipeId = ensureNonEmptyString(request.pipeId, `${methodName} pipeId`, "E_STDIO");

    const { pipe, streamState } = this.requireStdioPipe(pipeId, callerId, methodName);
    this.stdioPipes.delete(pipeId);
    if (streamState.pipeId === pipeId) {
      streamState.pipeId = null;
    }

    return {
      pipe: {
        ...this.describeStdioPipe(pipe, streamState),
        closedAt: new Date().toISOString(),
      },
    };
  }

  closeInstanceStdioPipes(instanceId, reason = "kernel.stop") {
    const instance = this.instances.get(instanceId);
    if (!instance?.stdio) {
      return 0;
    }

    let closedPipeCount = 0;
    const streams = instance.stdio.streams ?? {};
    for (const stream of Object.keys(streams)) {
      const streamState = streams[stream];
      if (!streamState) {
        continue;
      }
      streamState.closed = true;
      if (!streamState.pipeId) {
        continue;
      }

      const pipe = this.stdioPipes.get(streamState.pipeId);
      if (pipe) {
        this.stdioPipes.delete(streamState.pipeId);
        closedPipeCount += 1;
      }
      streamState.pipeId = null;
    }

    this.emitEvent("runtime.stdio", {
      event: "pipe.closed",
      instanceId,
      reason,
      closedPipeCount,
      timestamp: new Date().toISOString(),
    });
    return closedPipeCount;
  }

  closeOwnedStdioPipes(ownerId, reason = "owner.stop") {
    let closedPipeCount = 0;
    for (const [pipeId, pipe] of this.stdioPipes.entries()) {
      if (pipe.ownerId !== ownerId) {
        continue;
      }
      const instance = this.instances.get(pipe.instanceId);
      const streamState = instance?.stdio?.streams?.[pipe.stream] ?? null;
      if (streamState?.pipeId === pipeId) {
        streamState.pipeId = null;
      }
      this.stdioPipes.delete(pipeId);
      closedPipeCount += 1;
    }

    if (closedPipeCount > 0) {
      this.emitEvent("runtime.stdio", {
        event: "pipe.owner-closed",
        ownerId,
        reason,
        closedPipeCount,
        timestamp: new Date().toISOString(),
      });
    }
    return closedPipeCount;
  }

  appendExecutionOutput(execution, stream, value) {
    if (stream !== "stdout" && stream !== "stderr") {
      return;
    }
    const text = typeof value === "string" ? value : String(value ?? "");
    if (text.length === 0) {
      return;
    }

    const key = stream;
    const current = execution[key];
    const remaining = APP_STDIO_CAPTURE_MAX_CHARS - current.length;

    if (remaining <= 0) {
      return;
    }

    if (text.length > remaining) {
      execution[key] = `${current}${text.slice(0, remaining)}`;
      return;
    }

    execution[key] = `${current}${text}`;
  }

  async executeSpawnEntrypoint({ compiledModule, instance = null }) {
    const execution = {
      attempted: true,
      status: "skipped",
      entrypoint: null,
      returnValue: null,
      stdout: "",
      stderr: "",
      error: null,
    };

    class WasmProcessExit extends Error {
      constructor(code) {
        super(`proc_exit(${code})`);
        this.name = "WasmProcessExit";
        this.code = code;
      }
    }

    let wasmInstance = null;
    const importedMemory = new WebAssembly.Memory({
      initial: 2,
      maximum: 256,
    });

    const coerceUnsigned = (value) => {
      if (typeof value === "bigint") {
        return Number(value & 0xffffffffn) >>> 0;
      }
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) {
        return 0;
      }
      return numeric >>> 0;
    };

    const getMemoryViews = () => {
      const memory =
        wasmInstance?.exports?.memory instanceof WebAssembly.Memory ? wasmInstance.exports.memory : importedMemory;
      return {
        bytes: new Uint8Array(memory.buffer),
        dataView: new DataView(memory.buffer),
      };
    };

    const decodeAssemblyScriptString = (pointer) => {
      const raw = Number(pointer);
      if (!Number.isFinite(raw)) {
        return "";
      }

      const { bytes, dataView } = getMemoryViews();
      const signed = raw | 0;
      const candidates = [];
      const addCandidate = (value) => {
        if (!Number.isInteger(value)) {
          return;
        }
        const pointerValue = (value >>> 0) & ~1;
        if (pointerValue >= 4 && pointerValue <= bytes.byteLength && !candidates.includes(pointerValue)) {
          candidates.push(pointerValue);
        }
      };

      addCandidate(signed);
      addCandidate(signed & 0x7fffffff);
      addCandidate(~signed);
      if (signed < 0) {
        addCandidate(-signed);
      }

      for (const ptr of candidates) {
        const lengthOffset = ptr - 4;
        if (lengthOffset + 4 > bytes.byteLength || ptr % 2 !== 0) {
          continue;
        }
        const byteLength = dataView.getUint32(lengthOffset, true);
        if (
          byteLength === 0 ||
          byteLength % 2 !== 0 ||
          byteLength > APP_STDIO_CAPTURE_MAX_CHARS * 8 ||
          ptr + byteLength > bytes.byteLength
        ) {
          continue;
        }

        let codeUnits;
        try {
          codeUnits = new Uint16Array(bytes.buffer, ptr, byteLength / 2);
        } catch {
          continue;
        }

        let decoded = "";
        for (let index = 0; index < codeUnits.length; index += 2048) {
          decoded += String.fromCharCode(...codeUnits.subarray(index, index + 2048));
        }
        if (decoded.length > 0) {
          return decoded;
        }
      }

      return "";
    };

    const writeU32 = (pointer, value) => {
      const { bytes, dataView } = getMemoryViews();
      const offset = coerceUnsigned(pointer);
      if (offset + 4 > bytes.byteLength) {
        return false;
      }
      dataView.setUint32(offset, coerceUnsigned(value), true);
      return true;
    };

    const recordExecutionStdio = (stream, text, source = "app") => {
      this.appendExecutionOutput(execution, stream, text);
      if (instance) {
        this.appendInstanceStdioOutput(instance, stream, text, source);
      }
    };

    const fdRead = (fdArg, iovsArg, iovsLenArg, nreadArg) => {
      const { bytes, dataView } = getMemoryViews();
      const fd = coerceUnsigned(fdArg);
      if (fd !== 0) {
        return 8;
      }

      const iovs = coerceUnsigned(iovsArg);
      const iovsLen = Number(iovsLenArg);
      if (!Number.isInteger(iovsLen) || iovsLen < 0) {
        return 28;
      }

      const descriptors = [];
      let maxReadableBytes = 0;
      for (let index = 0; index < iovsLen; index += 1) {
        const descriptorOffset = iovs + index * 8;
        if (descriptorOffset + 8 > bytes.byteLength) {
          return 21;
        }
        const chunkPtr = dataView.getUint32(descriptorOffset, true);
        const chunkLen = dataView.getUint32(descriptorOffset + 4, true);
        if (chunkPtr + chunkLen > bytes.byteLength) {
          return 21;
        }
        descriptors.push({
          chunkPtr,
          chunkLen,
        });
        maxReadableBytes += chunkLen;
      }

      const inputBytes = this.consumeInstanceStdinBytes(instance, maxReadableBytes);
      let copied = 0;
      for (const descriptor of descriptors) {
        if (copied >= inputBytes.byteLength) {
          break;
        }
        const remaining = inputBytes.byteLength - copied;
        const toCopy = Math.min(descriptor.chunkLen, remaining);
        if (toCopy > 0) {
          bytes.set(inputBytes.subarray(copied, copied + toCopy), descriptor.chunkPtr);
          copied += toCopy;
        }
      }

      if (!writeU32(coerceUnsigned(nreadArg), copied)) {
        return 21;
      }
      return 0;
    };

    const fdWrite = (fdArg, iovsArg, iovsLenArg, nwrittenArg) => {
      const { bytes, dataView } = getMemoryViews();
      const fd = coerceUnsigned(fdArg);
      const iovs = coerceUnsigned(iovsArg);
      const iovsLen = Number(iovsLenArg);
      if (!Number.isInteger(iovsLen) || iovsLen < 0) {
        return 28;
      }

      let totalBytes = 0;
      const parts = [];
      for (let index = 0; index < iovsLen; index += 1) {
        const descriptorOffset = iovs + index * 8;
        if (descriptorOffset + 8 > bytes.byteLength) {
          return 21;
        }
        const chunkPtr = dataView.getUint32(descriptorOffset, true);
        const chunkLen = dataView.getUint32(descriptorOffset + 4, true);
        if (chunkPtr + chunkLen > bytes.byteLength) {
          return 21;
        }
        parts.push(bytes.subarray(chunkPtr, chunkPtr + chunkLen));
        totalBytes += chunkLen;
      }
      if (!writeU32(coerceUnsigned(nwrittenArg), totalBytes)) {
        return 21;
      }

      if (totalBytes > 0) {
        const merged = new Uint8Array(totalBytes);
        let offset = 0;
        for (const part of parts) {
          merged.set(part, offset);
          offset += part.byteLength;
        }
        recordExecutionStdio(fd === 2 ? "stderr" : "stdout", TEXT_DECODER.decode(merged), "wasi.fd_write");
      }
      return 0;
    };

    const envBase = {
      abort: (messagePointer, _file, line, column) => {
        const message = decodeAssemblyScriptString(messagePointer);
        const summary = `abort at ${Number(line) || 0}:${Number(column) || 0}${message ? `: ${message}` : ""}`;
        recordExecutionStdio("stderr", `${summary}\n`, "env.abort");
        throw new Error(summary);
      },
      trace: (messagePointer, argumentCount, ...rawArguments) => {
        let message = decodeAssemblyScriptString(messagePointer);
        let args = rawArguments;
        if (!message && rawArguments.length > 0) {
          const fallbackMessage = decodeAssemblyScriptString(rawArguments[0]);
          if (fallbackMessage) {
            message = fallbackMessage;
            args = rawArguments.slice(1);
          }
        }
        const declaredCount = Number(argumentCount);
        const clampedCount = Number.isFinite(declaredCount)
          ? Math.max(0, Math.min(args.length, declaredCount | 0))
          : args.length;
        const values = args
          .slice(0, clampedCount)
          .map((value) => (typeof value === "bigint" ? value.toString() : String(value)));
        let line = message || "trace";
        if (values.length > 0) {
          line = `${line} ${values.join(" ")}`;
        }
        recordExecutionStdio("stdout", `${line}\n`, "env.trace");
      },
      seed: () => Date.now() >>> 0,
      memory: importedMemory,
    };

    const wasiBase = {
      fd_read: fdRead,
      fd_write: fdWrite,
      proc_exit: (codeArg) => {
        throw new WasmProcessExit(coerceUnsigned(codeArg));
      },
    };

    const noopImport = () => 0;
    const createNamespace = (base) =>
      new Proxy(base, {
        get(target, key) {
          if (typeof key !== "string") {
            return Reflect.get(target, key);
          }
          if (Object.prototype.hasOwnProperty.call(target, key)) {
            return target[key];
          }
          return noopImport;
        },
      });

    try {
      wasmInstance = await WebAssembly.instantiate(compiledModule, {
        env: createNamespace(envBase),
        wasi_snapshot_preview1: createNamespace(wasiBase),
        wasi_unstable: createNamespace(wasiBase),
      });
    } catch (error) {
      execution.status = "error";
      execution.error = {
        code: "E_APP_EXEC",
        message: `Wasm instantiate failed: ${normalizeError(error).message}`,
      };
      recordExecutionStdio("stderr", `${execution.error.message}\n`, "wasm.instantiate");
      return execution;
    }

    const exports = wasmInstance?.exports ?? {};
    execution.entrypoint = typeof exports._start === "function" ? "_start" : typeof exports.main === "function" ? "main" : null;
    if (!execution.entrypoint) {
      execution.status = "skipped";
      return execution;
    }

    try {
      execution.returnValue = normalizeWasmExecutionReturn(exports[execution.entrypoint]());
      execution.status = "ok";
    } catch (error) {
      if (error instanceof WasmProcessExit && error.code === 0) {
        execution.status = "ok";
      } else {
        execution.status = "error";
        execution.error = {
          code: "E_APP_EXEC",
          message:
            error instanceof WasmProcessExit
              ? `Wasm process exited with code ${error.code}`
              : `Wasm ${execution.entrypoint} failed: ${normalizeError(error).message}`,
        };
        recordExecutionStdio("stderr", `${execution.error.message}\n`, "wasm.entrypoint");
      }
    }

    return execution;
  }

  async handleSpawn(payload) {
    const packageRef = ensurePackageRef(payload, "kernel.spawn");
    const loadedPackage = await this.loadInstalledPackage(packageRef, "kernel.spawn");
    const manifest = loadedPackage.manifest;
    const wasmBytes = loadedPackage.wasmBytes;
    const memoryPages = resolveRequestedMemoryPages(payload, manifest);

    const usedMemoryPages = this.getUsedMemoryPages();
    if (usedMemoryPages + memoryPages > this.maxMemoryPages) {
      throw new KernelError("E_QUOTA_MEMORY", "kernel.spawn exceeds configured memory page quota", {
        requestedPages: memoryPages,
        usedPages: usedMemoryPages,
        maxMemoryPages: this.maxMemoryPages,
      });
    }

    let compiledModule;
    try {
      compiledModule = await WebAssembly.compile(wasmBytes);
    } catch (error) {
      throw new KernelError("E_ARTIFACT", `Invalid Wasm artifact: ${normalizeError(error).message}`);
    }

    const instanceId = `app-${this.instanceCounter}`;
    this.instanceCounter += 1;

    const grantedCapabilities = SUPPORTED_CAPABILITIES.filter((capability) =>
      manifest.requiredCapabilities.includes(capability),
    );

    const instance = {
      id: instanceId,
      appId: manifest.id,
      status: "running",
      capabilities: new Set(grantedCapabilities),
      memoryPages,
      mailbox: [],
      createdAt: new Date().toISOString(),
      stdio: this.createInstanceStdioState(instanceId),
    };
    this.instances.set(instanceId, instance);

    const stdinHandle = this.handleTable.create({
      ownerId: instanceId,
      type: "stdin",
      rights: HANDLE_RIGHTS.stdin,
      transferable: false,
    });
    const stdoutHandle = this.handleTable.create({
      ownerId: instanceId,
      type: "stdout",
      rights: HANDLE_RIGHTS.stdout,
      transferable: false,
    });
    const stderrHandle = this.handleTable.create({
      ownerId: instanceId,
      type: "stderr",
      rights: HANDLE_RIGHTS.stderr,
      transferable: false,
    });
    instance.stdio.handles.stdin = stdinHandle.handleId;
    instance.stdio.handles.stdout = stdoutHandle.handleId;
    instance.stdio.handles.stderr = stderrHandle.handleId;

    if (grantedCapabilities.includes("log")) {
      this.handleTable.create({
        ownerId: instanceId,
        type: "log",
        rights: HANDLE_RIGHTS.log,
        transferable: false,
      });
    }
    if (grantedCapabilities.includes("ipc")) {
      this.handleTable.create({
        ownerId: instanceId,
        type: "ipc",
        rights: HANDLE_RIGHTS.ipc,
        transferable: true,
      });
    }
    if (grantedCapabilities.includes("proc")) {
      this.handleTable.create({
        ownerId: instanceId,
        type: "proc",
        rights: HANDLE_RIGHTS.proc,
        transferable: false,
      });
    }
    if (grantedCapabilities.includes("net:http")) {
      this.handleTable.create({
        ownerId: instanceId,
        type: "net:http",
        rights: HANDLE_RIGHTS["net:http"],
        transferable: false,
        policy: manifest.capabilityPolicies["net:http"] ?? null,
      });
    }
    if (grantedCapabilities.includes("net:ws")) {
      this.handleTable.create({
        ownerId: instanceId,
        type: "net:ws",
        rights: HANDLE_RIGHTS["net:ws"],
        transferable: false,
        policy: manifest.capabilityPolicies["net:ws"] ?? null,
      });
    }

    const spawnStdio = isPlainObject(payload?.stdio) ? payload.stdio : null;
    if (spawnStdio && Object.prototype.hasOwnProperty.call(spawnStdio, "stdin")) {
      const stdinEncoding = this.resolveFsEncoding(
        spawnStdio.stdinEncoding ?? "utf8",
        "kernel.spawn stdio.stdinEncoding",
      );
      const stdinBytes = this.coerceFsWriteBytes(spawnStdio.stdin, stdinEncoding, "kernel.spawn stdio.stdin");
      if (stdinBytes.byteLength > 0) {
        this.enqueueInstanceStdinBytes(instance, stdinBytes, "kernel.spawn stdio.stdin");
      }
    }

    const execution = await this.executeSpawnEntrypoint({
      compiledModule,
      instance,
    });
    instance.lastExecution = {
      status: execution.status,
      entrypoint: execution.entrypoint,
      returnValue: execution.returnValue,
      stdoutBytes: execution.stdout.length,
      stderrBytes: execution.stderr.length,
      error: execution.error ? cloneSerializable(execution.error) : null,
    };

    this.emitLifecycle(instanceId, instance.status);
    this.emitLog(instanceId, "info", "demo app spawned", {
      appId: manifest.id,
      capabilities: grantedCapabilities,
      memoryPages,
      execution: cloneSerializable(instance.lastExecution),
      packageRef: {
        channel: packageRef.channel,
        appId: packageRef.appId,
        manifestDigest: `${SHA256_PREFIX}${packageRef.manifestDigest}`,
        moduleDigest: `${SHA256_PREFIX}${packageRef.moduleDigest}`,
      },
      signatures: cloneSerializable(loadedPackage.signatures),
    });

    return {
      instanceId,
      appId: manifest.id,
      status: instance.status,
      capabilities: grantedCapabilities,
      memoryPages,
      handles: this.handleTable.listForOwner(instanceId),
      packageRef: {
        channel: packageRef.channel,
        appId: packageRef.appId,
        manifestDigest: packageRef.manifestDigest,
        moduleDigest: packageRef.moduleDigest,
      },
      stdio: {
        streams: {
          stdin: {
            handleId: instance.stdio.handles.stdin,
            mode: "write",
          },
          stdout: {
            handleId: instance.stdio.handles.stdout,
            mode: "read",
          },
          stderr: {
            handleId: instance.stdio.handles.stderr,
            mode: "read",
          },
        },
        pipeLimits: {
          maxQueueDepth: this.maxStdioPipeQueueDepth,
          maxChunkBytes: this.maxStdioPipeChunkBytes,
        },
      },
      execution: cloneSerializable(execution),
      signatures: cloneSerializable(loadedPackage.signatures),
    };
  }

  handlePing(payload) {
    if (!isPlainObject(payload)) {
      throw new KernelError("E_IPC", "kernel.app.ping payload must be an object");
    }

    const instanceId = payload.instanceId;
    if (typeof instanceId !== "string" || instanceId.length === 0) {
      throw new KernelError("E_IPC", "kernel.app.ping requires a non-empty instanceId");
    }

    const instance = this.instances.get(instanceId);
    if (!instance) {
      throw new KernelError("E_NO_INSTANCE", `Unknown instance id: ${instanceId}`);
    }

    if (instance.status !== "running") {
      throw new KernelError("E_STATE", `Instance ${instanceId} is not running`);
    }

    this.assertPrincipalRight(instanceId, "ipc", "recv", "kernel.app.ping");
    this.assertPrincipalRight(instanceId, "ipc", "send", "kernel.app.ping");

    const message = typeof payload.message === "string" ? payload.message : "ping";
    if (this.hasPrincipalRight(instanceId, "log", "emit")) {
      this.emitLog(instanceId, "info", "ping received by demo app", { message });
    }

    return {
      instanceId,
      reply: "pong",
      echo: message,
    };
  }

  incrementNetCounter(counterKey, amount = 1) {
    this.netCounters[counterKey] = (this.netCounters[counterKey] ?? 0) + amount;
  }

  getEffectiveLimit(globalLimit, policyLimit) {
    if (policyLimit === null || policyLimit === undefined) {
      return globalLimit;
    }
    return Math.min(globalLimit, policyLimit);
  }

  getInstanceHttpInflight(instanceId) {
    return this.httpInflightByInstance.get(instanceId) ?? 0;
  }

  adjustInstanceHttpInflight(instanceId, delta) {
    const next = this.getInstanceHttpInflight(instanceId) + delta;
    if (next <= 0) {
      this.httpInflightByInstance.delete(instanceId);
      return 0;
    }
    this.httpInflightByInstance.set(instanceId, next);
    return next;
  }

  getInstanceSocketCount(instanceId) {
    return (this.wsConnectionsByInstance.get(instanceId) ?? new Set()).size;
  }

  normalizeRequestHeaders(rawHeaders, methodName) {
    if (rawHeaders === undefined || rawHeaders === null) {
      return {};
    }
    if (!isPlainObject(rawHeaders)) {
      throw new KernelError("E_NET_REQUEST", `${methodName} headers must be an object`);
    }

    const normalized = {};
    for (const [rawName, rawValue] of Object.entries(rawHeaders)) {
      const headerName = ensureHeaderName(rawName, `${methodName} headers name`, "E_NET_REQUEST");
      if (typeof rawValue !== "string") {
        throw new KernelError("E_NET_REQUEST", `${methodName} header '${headerName}' value must be a string`);
      }
      normalized[headerName] = rawValue;
    }
    return normalized;
  }

  normalizeNetBody(bodyValue, encoding, methodName) {
    if (bodyValue === undefined || bodyValue === null) {
      return null;
    }
    if (typeof bodyValue === "string") {
      try {
        return encodeStringData(bodyValue, encoding);
      } catch (error) {
        throw new KernelError("E_NET_REQUEST", `${methodName} body encoding is invalid`, normalizeKernelError(error));
      }
    }
    if (bodyValue instanceof ArrayBuffer) {
      return new Uint8Array(bodyValue);
    }
    if (ArrayBuffer.isView(bodyValue)) {
      return new Uint8Array(bodyValue.buffer.slice(bodyValue.byteOffset, bodyValue.byteOffset + bodyValue.byteLength));
    }
    throw new KernelError("E_NET_REQUEST", `${methodName} body must be string, ArrayBuffer, or TypedArray`);
  }

  parseNetUrl(rawUrl, methodName, protocols) {
    const value = ensureNonEmptyString(rawUrl, `${methodName} url`, "E_NET_REQUEST");
    let parsed;
    try {
      parsed = new URL(value);
    } catch (error) {
      throw new KernelError("E_NET_REQUEST", `${methodName} url must be valid`, normalizeKernelError(error));
    }
    if (!protocols.includes(parsed.protocol)) {
      throw new KernelError("E_NET_POLICY", `${methodName} protocol is denied`, {
        protocol: parsed.protocol,
        allowedProtocols: protocols,
      });
    }
    return parsed;
  }

  resolveNetCaller(payload, callerId, methodName) {
    const request = ensurePayloadObject(payload, methodName);
    const instanceId = ensureNonEmptyString(request.instanceId, `${methodName} instanceId`, "E_NET_REQUEST");
    if (callerId !== instanceId) {
      this.assertPrincipalRight(callerId, "proc", "proxy", methodName);
    }
    const instance = this.requirePrincipal(instanceId, methodName);
    this.assertPrincipalRunning(instance, methodName);
    return {
      request,
      instanceId,
      instance,
    };
  }

  requireCapabilityHandle(instanceId, type, right, methodName) {
    const entries = this.handleTable.findForOwner(instanceId, { type, right });
    if (entries.length === 0) {
      this.incrementNetCounter("capabilityRejected");
      throw new KernelError("E_CAPABILITY", `${methodName} denied: ${instanceId} lacks ${type}:${right}`);
    }
    return entries[0];
  }

  assertHttpPolicyAllowed(policy, request, methodName) {
    if (!isPlainObject(policy)) {
      throw new KernelError("E_NET_POLICY", `${methodName} denied: missing HTTP policy`);
    }

    const targetUrl = this.parseNetUrl(request.url, methodName, ["http:", "https:"]);
    if (!policy.allowedOrigins.includes(targetUrl.origin)) {
      this.incrementNetCounter("policyRejected");
      throw new KernelError("E_NET_POLICY", `${methodName} denied: origin is not allowed`, {
        origin: targetUrl.origin,
        allowedOrigins: policy.allowedOrigins,
      });
    }

    if (!policy.allowedMethods.includes(request.method)) {
      this.incrementNetCounter("policyRejected");
      throw new KernelError("E_NET_POLICY", `${methodName} denied: method is not allowed`, {
        method: request.method,
        allowedMethods: policy.allowedMethods,
      });
    }

    if (!policy.allowedPathPrefixes.some((prefix) => targetUrl.pathname.startsWith(prefix))) {
      this.incrementNetCounter("policyRejected");
      throw new KernelError("E_NET_POLICY", `${methodName} denied: path is not allowed`, {
        path: targetUrl.pathname,
        allowedPathPrefixes: policy.allowedPathPrefixes,
      });
    }

    for (const headerName of Object.keys(request.headers)) {
      if (!policy.allowedHeaders.includes(headerName)) {
        this.incrementNetCounter("policyRejected");
        throw new KernelError("E_NET_POLICY", `${methodName} denied: header '${headerName}' is not allowed`, {
          header: headerName,
          allowedHeaders: policy.allowedHeaders,
        });
      }
    }

    return targetUrl;
  }

  normalizeResponseHeaders(headersValue) {
    const normalized = {};
    if (!headersValue) {
      return normalized;
    }
    if (typeof headersValue.forEach === "function") {
      headersValue.forEach((value, key) => {
        normalized[String(key).toLowerCase()] = String(value);
      });
      return normalized;
    }
    if (isPlainObject(headersValue)) {
      for (const [key, value] of Object.entries(headersValue)) {
        normalized[String(key).toLowerCase()] = String(value);
      }
    }
    return normalized;
  }

  async handleLegacyNetRequest(payload, callerId) {
    const request = ensurePayloadObject(payload, "kernel.app.net.request");
    return this.handleNetHttpRequest(
      {
        ...request,
        method: request.method ?? "GET",
      },
      callerId,
      "kernel.app.net.request",
    );
  }

  async handleNetHttpRequest(payload, callerId, methodName = "kernel.net.http.request") {
    const caller = this.resolveNetCaller(payload, callerId, methodName);
    const request = caller.request;
    const instanceId = caller.instanceId;
    const handle = this.requireCapabilityHandle(instanceId, "net:http", "request", methodName);
    const policy = handle.policy;
    if (!isPlainObject(policy)) {
      throw new KernelError("E_NET_POLICY", `${methodName} denied: missing HTTP policy`);
    }

    const method = ensureHttpMethod(request.method ?? "GET", `${methodName} method`, "E_NET_REQUEST");
    const headers = this.normalizeRequestHeaders(request.headers, methodName);
    const bodyEncoding = this.resolveFsEncoding(request.bodyEncoding ?? "utf8", `${methodName} bodyEncoding`);
    const bodyBytes = this.normalizeNetBody(request.body, bodyEncoding, methodName);
    if ((method === "GET" || method === "HEAD") && bodyBytes && bodyBytes.byteLength > 0) {
      throw new KernelError("E_NET_REQUEST", `${methodName} ${method} requests cannot include a body`);
    }

    const requestTimeoutMs =
      request.timeoutMs === undefined || request.timeoutMs === null
        ? null
        : ensurePositiveInteger(request.timeoutMs, `${methodName} timeoutMs`, "E_NET_REQUEST");
    const responseEncoding = this.resolveFsEncoding(request.responseEncoding ?? "utf8", `${methodName} responseEncoding`);

    const requestShape = {
      instanceId,
      url: ensureNonEmptyString(request.url, `${methodName} url`, "E_NET_REQUEST"),
      method,
      headers,
      timeoutMs: requestTimeoutMs,
    };
    const targetUrl = this.assertHttpPolicyAllowed(policy, requestShape, methodName);

    const maxRequestBytes = this.getEffectiveLimit(this.maxHttpRequestBytes, policy.maxRequestBytes);
    const requestByteLength = bodyBytes?.byteLength ?? 0;
    if (requestByteLength > maxRequestBytes) {
      this.incrementNetCounter("quotaRejected");
      throw new KernelError("E_NET_QUOTA", `${methodName} request body exceeds limit`, {
        actualBytes: requestByteLength,
        maxRequestBytes,
      });
    }

    const maxResponseBytes = this.getEffectiveLimit(this.maxHttpResponseBytes, policy.maxResponseBytes);
    const maxTimeoutMs = this.getEffectiveLimit(this.maxHttpTimeoutMs, policy.maxTimeoutMs);
    if (requestTimeoutMs !== null && requestTimeoutMs > maxTimeoutMs) {
      this.incrementNetCounter("policyRejected");
      throw new KernelError("E_NET_POLICY", `${methodName} timeout exceeds policy limit`, {
        timeoutMs: requestTimeoutMs,
        maxTimeoutMs,
      });
    }
    const effectiveTimeoutMs = requestTimeoutMs ?? maxTimeoutMs;

    if (this.activeHttpRequests >= this.maxHttpInflightRequests) {
      this.incrementNetCounter("quotaRejected");
      throw new KernelError("E_NET_QUOTA", `${methodName} inflight HTTP request limit exceeded`, {
        maxHttpInflightRequests: this.maxHttpInflightRequests,
      });
    }

    const fetchImpl = this.ensureFetchAvailable();
    this.activeHttpRequests += 1;
    this.adjustInstanceHttpInflight(instanceId, 1);
    this.incrementNetCounter("httpStarted");
    this.incrementNetCounter("bytesHttpSent", requestByteLength);
    const startedAt = Date.now();
    this.emitNetEvent("http.request.start", {
      instanceId,
      method,
      url: targetUrl.toString(),
      timeoutMs: effectiveTimeoutMs,
      requestBytes: requestByteLength,
    });

    let timeoutId = null;
    let didTimeout = false;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    if (controller && effectiveTimeoutMs > 0) {
      timeoutId = setTimeout(() => {
        didTimeout = true;
        controller.abort();
      }, effectiveTimeoutMs);
    }

    try {
      let response;
      try {
        response = await fetchImpl(targetUrl.toString(), {
          method,
          headers,
          body: bodyBytes ?? undefined,
          signal: controller?.signal,
          cache: "no-store",
        });
      } catch (error) {
        const isAbortError =
          Boolean(error) &&
          typeof error === "object" &&
          (error.name === "AbortError" || error.code === "ABORT_ERR");
        if (didTimeout || isAbortError) {
          throw new KernelError("E_NET_TIMEOUT", `${methodName} request timed out`, {
            timeoutMs: effectiveTimeoutMs,
          });
        }
        throw new KernelError("E_NET_FETCH", `${methodName} fetch failed: ${normalizeError(error).message}`, normalizeKernelError(error));
      }

      const status = Number.isInteger(response.status) ? response.status : 0;
      const responseHeaders = this.normalizeResponseHeaders(response.headers);
      const responseBytes = new Uint8Array(await response.arrayBuffer());
      if (responseBytes.byteLength > maxResponseBytes) {
        this.incrementNetCounter("quotaRejected");
        throw new KernelError("E_NET_QUOTA", `${methodName} response exceeds limit`, {
          actualBytes: responseBytes.byteLength,
          maxResponseBytes,
        });
      }

      this.incrementNetCounter("httpSucceeded");
      this.incrementNetCounter("bytesHttpReceived", responseBytes.byteLength);
      this.emitNetEvent("http.request.success", {
        instanceId,
        method,
        url: targetUrl.toString(),
        status,
        durationMs: Date.now() - startedAt,
        responseBytes: responseBytes.byteLength,
      });

      return {
        instanceId,
        method,
        url: targetUrl.toString(),
        status,
        ok: Boolean(response.ok),
        headers: responseHeaders,
        body: {
          encoding: responseEncoding,
          data: decodeBytesData(responseBytes, responseEncoding),
          byteLength: responseBytes.byteLength,
        },
      };
    } catch (error) {
      this.incrementNetCounter("httpFailed");
      const normalized = normalizeKernelError(error);
      this.emitNetEvent("http.request.error", {
        instanceId,
        method,
        url: targetUrl.toString(),
        code: normalized.code,
        message: normalized.message,
        durationMs: Date.now() - startedAt,
      });
      throw error;
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      this.activeHttpRequests = Math.max(0, this.activeHttpRequests - 1);
      this.adjustInstanceHttpInflight(instanceId, -1);
    }
  }

  normalizeWsProtocols(rawProtocols, methodName) {
    if (rawProtocols === undefined || rawProtocols === null) {
      return [];
    }
    if (typeof rawProtocols === "string") {
      return [ensureWebSocketProtocol(rawProtocols, `${methodName} protocols`, "E_NET_REQUEST")];
    }
    if (!Array.isArray(rawProtocols)) {
      throw new KernelError("E_NET_REQUEST", `${methodName} protocols must be a string or array`);
    }
    return uniqueStrings(rawProtocols, `${methodName} protocols`, "E_NET_REQUEST").map((protocol, index) =>
      ensureWebSocketProtocol(protocol, `${methodName} protocols[${index}]`, "E_NET_REQUEST"),
    );
  }

  assertWsPolicyAllowed(policy, request, methodName) {
    if (!isPlainObject(policy)) {
      throw new KernelError("E_NET_POLICY", `${methodName} denied: missing WebSocket policy`);
    }
    const targetUrl = this.parseNetUrl(request.url, methodName, ["ws:", "wss:"]);
    if (!policy.allowedOrigins.includes(targetUrl.origin)) {
      this.incrementNetCounter("policyRejected");
      throw new KernelError("E_NET_POLICY", `${methodName} denied: origin is not allowed`, {
        origin: targetUrl.origin,
        allowedOrigins: policy.allowedOrigins,
      });
    }
    if (!policy.allowedPathPrefixes.some((prefix) => targetUrl.pathname.startsWith(prefix))) {
      this.incrementNetCounter("policyRejected");
      throw new KernelError("E_NET_POLICY", `${methodName} denied: path is not allowed`, {
        path: targetUrl.pathname,
        allowedPathPrefixes: policy.allowedPathPrefixes,
      });
    }
    if (policy.allowedProtocols.length > 0) {
      for (const protocol of request.protocols) {
        if (!policy.allowedProtocols.includes(protocol.toLowerCase())) {
          this.incrementNetCounter("policyRejected");
          throw new KernelError("E_NET_POLICY", `${methodName} denied: protocol '${protocol}' is not allowed`, {
            protocol,
            allowedProtocols: policy.allowedProtocols,
          });
        }
      }
    }
    return targetUrl;
  }

  getWsRecord(instanceId, connectionId, methodName) {
    const record = this.wsConnections.get(connectionId);
    if (!record || record.instanceId !== instanceId) {
      throw new KernelError("E_NET_STATE", `${methodName} unknown connection id`, {
        instanceId,
        connectionId,
      });
    }
    return record;
  }

  finalizeWsConnection(record, { code = 1000, reason = "", wasClean = true, source = "close" } = {}) {
    if (record.finalized) {
      return;
    }
    record.finalized = true;
    record.status = "closed";
    record.closedAt = new Date().toISOString();
    record.close = {
      code,
      reason,
      wasClean: Boolean(wasClean),
      source,
    };

    if (record.connectTimeoutId !== null) {
      clearTimeout(record.connectTimeoutId);
      record.connectTimeoutId = null;
    }

    if (record.connectReject) {
      const codeName = source === "timeout" ? "E_NET_TIMEOUT" : "E_NET_CONNECT";
      const closeSummary = reason && reason.length > 0 ? `${code} (${reason})` : String(code);
      const errorSuffix =
        record.lastError && typeof record.lastError.message === "string" && record.lastError.message.length > 0
          ? `; error=${record.lastError.message}`
          : "";
      record.connectReject(
        new KernelError(codeName, `kernel.net.ws.connect failed (${codeName}): close=${closeSummary}${errorSuffix}`, {
          connectionId: record.connectionId,
          url: record.url,
          lastError: record.lastError,
          close: record.close,
        }),
      );
      record.connectResolve = null;
      record.connectReject = null;
    }

    this.wsConnections.delete(record.connectionId);
    const ownedSet = this.wsConnectionsByInstance.get(record.instanceId);
    if (ownedSet) {
      ownedSet.delete(record.connectionId);
      if (ownedSet.size === 0) {
        this.wsConnectionsByInstance.delete(record.instanceId);
      }
    }

    this.emitNetEvent("ws.close", {
      instanceId: record.instanceId,
      connectionId: record.connectionId,
      code,
      reason,
      wasClean: Boolean(wasClean),
      source,
      queueDepth: record.inbox.length,
      url: record.url,
      lastError: record.lastError,
    });
  }

  forceCloseWsConnection(record, { code = 1000, reason = "", source = "close" } = {}) {
    try {
      if (record.socket && typeof record.socket.close === "function") {
        record.socket.close(code, reason);
      }
    } catch (_error) {
      // close can throw if socket state is already terminal; deterministic finalize still runs.
    }
    this.finalizeWsConnection(record, { code, reason, wasClean: true, source });
  }

  closeInstanceSockets(instanceId, reason = "kernel.stop") {
    const ids = Array.from(this.wsConnectionsByInstance.get(instanceId) ?? []);
    for (const connectionId of ids) {
      const record = this.wsConnections.get(connectionId);
      if (!record) {
        continue;
      }
      record.inbox = [];
      this.forceCloseWsConnection(record, {
        code: 1000,
        reason,
        source: reason,
      });
    }
    return ids.length;
  }

  async queueWsInboundMessage(record, data) {
    if (record.finalized) {
      return;
    }

    let message = null;
    if (typeof data === "string") {
      const bytes = TEXT_ENCODER.encode(data);
      message = {
        kind: "text",
        encoding: "utf8",
        data,
        byteLength: bytes.byteLength,
      };
    } else {
      let binaryBytes = null;
      if (data instanceof ArrayBuffer) {
        binaryBytes = new Uint8Array(data);
      } else if (ArrayBuffer.isView(data)) {
        binaryBytes = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
      } else if (typeof Blob !== "undefined" && data instanceof Blob) {
        binaryBytes = new Uint8Array(await data.arrayBuffer());
      } else {
        return;
      }

      message = {
        kind: "binary",
        encoding: "base64",
        data: decodeBytesData(binaryBytes, "base64"),
        byteLength: binaryBytes.byteLength,
      };
    }

    const maxMessageBytes = this.getEffectiveLimit(this.maxWsMessageBytes, record.policy.maxMessageBytes);
    if (message.byteLength > maxMessageBytes) {
      this.incrementNetCounter("quotaRejected");
      this.emitNetEvent("ws.message.dropped", {
        instanceId: record.instanceId,
        connectionId: record.connectionId,
        reason: "message-size",
        messageBytes: message.byteLength,
        maxMessageBytes,
      });
      this.forceCloseWsConnection(record, {
        code: 1009,
        reason: "message-too-large",
        source: "quota",
      });
      return;
    }

    const maxQueueDepth = this.getEffectiveLimit(this.maxWsQueueDepth, record.policy.maxQueueDepth);
    if (record.inbox.length >= maxQueueDepth) {
      this.incrementNetCounter("quotaRejected");
      this.emitNetEvent("ws.message.dropped", {
        instanceId: record.instanceId,
        connectionId: record.connectionId,
        reason: "queue-overflow",
        queueDepth: record.inbox.length,
        maxQueueDepth,
      });
      this.forceCloseWsConnection(record, {
        code: 1009,
        reason: "queue-overflow",
        source: "quota",
      });
      return;
    }

    record.inbox.push({
      ...message,
      timestamp: new Date().toISOString(),
    });
    this.incrementNetCounter("wsMessagesReceived");
    this.incrementNetCounter("bytesWsReceived", message.byteLength);
  }

  async handleNetWsConnect(payload, callerId) {
    const methodName = "kernel.net.ws.connect";
    const caller = this.resolveNetCaller(payload, callerId, methodName);
    const request = caller.request;
    const instanceId = caller.instanceId;
    const handle = this.requireCapabilityHandle(instanceId, "net:ws", "connect", methodName);
    const policy = handle.policy;
    const protocols = this.normalizeWsProtocols(request.protocols, methodName);
    const targetUrl = this.assertWsPolicyAllowed(
      policy,
      {
        url: ensureNonEmptyString(request.url, `${methodName} url`, "E_NET_REQUEST"),
        protocols,
      },
      methodName,
    );

    const requestedTimeout =
      request.timeoutMs === undefined || request.timeoutMs === null
        ? null
        : ensurePositiveInteger(request.timeoutMs, `${methodName} timeoutMs`, "E_NET_REQUEST");
    const maxTimeoutMs = this.getEffectiveLimit(this.maxWsConnectTimeoutMs, policy.connectTimeoutMs);
    if (requestedTimeout !== null && requestedTimeout > maxTimeoutMs) {
      this.incrementNetCounter("policyRejected");
      throw new KernelError("E_NET_POLICY", `${methodName} timeout exceeds policy limit`, {
        timeoutMs: requestedTimeout,
        maxTimeoutMs,
      });
    }
    const timeoutMs = requestedTimeout ?? maxTimeoutMs;

    if (this.wsConnections.size >= this.maxWsConnections) {
      this.incrementNetCounter("quotaRejected");
      throw new KernelError("E_NET_QUOTA", `${methodName} active socket limit exceeded`, {
        activeSockets: this.wsConnections.size,
        maxWsConnections: this.maxWsConnections,
      });
    }

    const WebSocketImpl = this.ensureWebSocketAvailable();
    const connectionId = `ws-${this.wsConnectionCounter}`;
    this.wsConnectionCounter += 1;

    let socket;
    try {
      socket = new WebSocketImpl(targetUrl.toString(), protocols.length > 0 ? protocols : undefined);
    } catch (error) {
      this.incrementNetCounter("wsConnectFailed");
      throw new KernelError("E_NET_CONNECT", `${methodName} failed to create socket`, normalizeKernelError(error));
    }

    if ("binaryType" in socket) {
      socket.binaryType = "arraybuffer";
    }

    const record = {
      connectionId,
      instanceId,
      url: targetUrl.toString(),
      protocols,
      policy,
      socket,
      inbox: [],
      status: "connecting",
      createdAt: new Date().toISOString(),
      openedAt: null,
      closedAt: null,
      close: null,
      finalized: false,
      connectTimeoutId: null,
      connectResolve: null,
      connectReject: null,
      lastError: null,
    };

    this.wsConnections.set(connectionId, record);
    const ownedSet = this.wsConnectionsByInstance.get(instanceId) ?? new Set();
    ownedSet.add(connectionId);
    this.wsConnectionsByInstance.set(instanceId, ownedSet);

    this.incrementNetCounter("wsConnectStarted");
    this.emitNetEvent("ws.connect.start", {
      instanceId,
      connectionId,
      url: record.url,
      protocols,
      timeoutMs,
    });

    const connectPromise = new Promise((resolve, reject) => {
      record.connectResolve = resolve;
      record.connectReject = reject;
      if (timeoutMs > 0) {
        record.connectTimeoutId = setTimeout(() => {
          this.forceCloseWsConnection(record, {
            code: 1000,
            reason: "connect-timeout",
            source: "timeout",
          });
        }, timeoutMs);
      }
    });

    socket.onopen = () => {
      if (record.finalized) {
        return;
      }
      record.status = "open";
      record.openedAt = new Date().toISOString();
      if (record.connectTimeoutId !== null) {
        clearTimeout(record.connectTimeoutId);
        record.connectTimeoutId = null;
      }
      if (record.connectResolve) {
        record.connectResolve();
        record.connectResolve = null;
        record.connectReject = null;
      }
      this.incrementNetCounter("wsConnectSucceeded");
      this.emitNetEvent("ws.connect.success", {
        instanceId,
        connectionId,
        url: record.url,
      });
    };

    socket.onerror = (event) => {
      if (record.finalized) {
        return;
      }
      const eventMessage =
        event && typeof event === "object" && typeof event.message === "string" && event.message.length > 0
          ? event.message
          : "WebSocket transport error";
      record.lastError = {
        code: "E_NET_CONNECT",
        message: eventMessage,
        eventType: typeof event?.type === "string" ? event.type : null,
      };
      this.emitNetEvent("ws.error", {
        instanceId,
        connectionId,
        code: "E_NET_CONNECT",
        message: eventMessage,
        url: record.url,
      });
    };

    socket.onclose = (event) => {
      const code = Number.isInteger(event?.code) ? event.code : 1006;
      const reason = typeof event?.reason === "string" ? event.reason : "";
      const wasClean = Boolean(event?.wasClean);
      const source = record.status === "connecting" ? "connect-failed" : "remote";
      this.finalizeWsConnection(record, { code, reason, wasClean, source });
    };

    socket.onmessage = (event) => {
      void this.queueWsInboundMessage(record, event?.data);
    };

    try {
      await connectPromise;
    } catch (error) {
      this.incrementNetCounter("wsConnectFailed");
      throw error;
    }

    return {
      instanceId,
      connectionId,
      status: record.status,
      url: record.url,
      protocols,
    };
  }

  normalizeWsOutboundData(rawData, encoding, methodName) {
    if (typeof rawData === "string") {
      if (encoding === "base64") {
        const bytes = encodeStringData(rawData, "base64");
        return {
          kind: "binary",
          data: bytes,
          byteLength: bytes.byteLength,
        };
      }
      return {
        kind: "text",
        data: rawData,
        byteLength: TEXT_ENCODER.encode(rawData).byteLength,
      };
    }
    if (rawData instanceof ArrayBuffer) {
      const bytes = new Uint8Array(rawData);
      return {
        kind: "binary",
        data: bytes,
        byteLength: bytes.byteLength,
      };
    }
    if (ArrayBuffer.isView(rawData)) {
      const bytes = new Uint8Array(rawData.buffer.slice(rawData.byteOffset, rawData.byteOffset + rawData.byteLength));
      return {
        kind: "binary",
        data: bytes,
        byteLength: bytes.byteLength,
      };
    }
    throw new KernelError("E_NET_REQUEST", `${methodName} data must be string or binary bytes`);
  }

  handleNetWsSend(payload, callerId) {
    const methodName = "kernel.net.ws.send";
    const caller = this.resolveNetCaller(payload, callerId, methodName);
    const request = caller.request;
    const instanceId = caller.instanceId;
    this.requireCapabilityHandle(instanceId, "net:ws", "send", methodName);
    const connectionId = ensureNonEmptyString(request.connectionId, `${methodName} connectionId`, "E_NET_REQUEST");
    const record = this.getWsRecord(instanceId, connectionId, methodName);
    if (record.status !== "open" || record.finalized) {
      throw new KernelError("E_NET_STATE", `${methodName} denied: socket is not open`, {
        connectionId,
        status: record.status,
      });
    }

    const encoding = this.resolveFsEncoding(request.encoding ?? "utf8", `${methodName} encoding`);
    const outbound = this.normalizeWsOutboundData(request.data, encoding, methodName);
    const maxMessageBytes = this.getEffectiveLimit(this.maxWsMessageBytes, record.policy.maxMessageBytes);
    if (outbound.byteLength > maxMessageBytes) {
      this.incrementNetCounter("quotaRejected");
      throw new KernelError("E_NET_QUOTA", `${methodName} message exceeds limit`, {
        actualBytes: outbound.byteLength,
        maxMessageBytes,
      });
    }

    try {
      record.socket.send(outbound.kind === "binary" ? outbound.data : outbound.data);
    } catch (error) {
      throw new KernelError("E_NET_STATE", `${methodName} send failed`, normalizeKernelError(error));
    }

    this.incrementNetCounter("wsMessagesSent");
    this.incrementNetCounter("bytesWsSent", outbound.byteLength);
    this.emitNetEvent("ws.send", {
      instanceId,
      connectionId,
      kind: outbound.kind,
      byteLength: outbound.byteLength,
    });

    return {
      instanceId,
      connectionId,
      status: record.status,
      sent: {
        kind: outbound.kind,
        byteLength: outbound.byteLength,
      },
    };
  }

  handleNetWsRecv(payload, callerId) {
    const methodName = "kernel.net.ws.recv";
    const caller = this.resolveNetCaller(payload, callerId, methodName);
    const request = caller.request;
    const instanceId = caller.instanceId;
    this.requireCapabilityHandle(instanceId, "net:ws", "recv", methodName);
    const connectionId = ensureNonEmptyString(request.connectionId, `${methodName} connectionId`, "E_NET_REQUEST");
    const record = this.getWsRecord(instanceId, connectionId, methodName);
    const message = record.inbox.shift() ?? null;

    return {
      instanceId,
      connectionId,
      status: record.status,
      queueDepth: record.inbox.length,
      message,
      closed: record.close,
    };
  }

  handleNetWsClose(payload, callerId) {
    const methodName = "kernel.net.ws.close";
    const caller = this.resolveNetCaller(payload, callerId, methodName);
    const request = caller.request;
    const instanceId = caller.instanceId;
    this.requireCapabilityHandle(instanceId, "net:ws", "close", methodName);
    const connectionId = ensureNonEmptyString(request.connectionId, `${methodName} connectionId`, "E_NET_REQUEST");
    const record = this.getWsRecord(instanceId, connectionId, methodName);
    const code = request.code === undefined ? 1000 : ensurePositiveInteger(request.code, `${methodName} code`, "E_NET_REQUEST");
    const reason =
      request.reason === undefined || request.reason === null
        ? ""
        : ensureNonEmptyString(request.reason, `${methodName} reason`, "E_NET_REQUEST");
    this.forceCloseWsConnection(record, {
      code,
      reason,
      source: "api",
    });
    return {
      instanceId,
      connectionId,
      status: "closed",
      close: {
        code,
        reason,
      },
    };
  }

  handleNetState() {
    const perInstance = Array.from(this.instances.values())
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((instance) => ({
        instanceId: instance.id,
        status: instance.status,
        inflightHttpRequests: this.getInstanceHttpInflight(instance.id),
        activeSockets: this.getInstanceSocketCount(instance.id),
      }));

    return {
      limits: {
        maxHttpInflightRequests: this.maxHttpInflightRequests,
        maxHttpRequestBytes: this.maxHttpRequestBytes,
        maxHttpResponseBytes: this.maxHttpResponseBytes,
        maxHttpTimeoutMs: this.maxHttpTimeoutMs,
        maxWsConnections: this.maxWsConnections,
        maxWsQueueDepth: this.maxWsQueueDepth,
        maxWsMessageBytes: this.maxWsMessageBytes,
        maxWsConnectTimeoutMs: this.maxWsConnectTimeoutMs,
      },
      usage: {
        activeHttpRequests: this.activeHttpRequests,
        activeSockets: this.wsConnections.size,
      },
      counters: { ...this.netCounters },
      instances: perInstance,
    };
  }

  describeScreen(screen, { includeOperations = false } = {}) {
    const base = {
      screenId: screen.screenId,
      ownerId: screen.ownerId,
      name: screen.name,
      width: screen.width,
      height: screen.height,
      backgroundColor: screen.backgroundColor,
      operationCount: screen.operations.length,
      droppedOperations: screen.droppedOperations,
      createdAt: screen.createdAt,
      updatedAt: screen.updatedAt,
      active: this.activeScreenId === screen.screenId,
    };
    if (!includeOperations) {
      return base;
    }
    return {
      ...base,
      operations: screen.operations.map((operation) => ({ ...operation })),
    };
  }

  ensureKnownScreen(screenId, methodName) {
    const screen = this.screens.get(screenId);
    if (!screen) {
      throw new KernelError("E_SCREEN_STATE", `${methodName} unknown screen id: ${screenId}`, {
        screenId,
      });
    }
    return screen;
  }

  assertScreenWriteAccess(screen, callerId, methodName) {
    if (callerId === screen.ownerId) {
      return;
    }
    this.assertPrincipalRight(callerId, "proc", "proxy", methodName);
  }

  normalizeScreenOpenRequest(payload, methodName = "kernel.screen.open") {
    const request = ensureOptionalPayloadObject(payload, methodName);
    const nameRaw = request.name === undefined || request.name === null ? "screen" : request.name;
    const name = ensureNonEmptyString(nameRaw, `${methodName} name`, "E_SCREEN_REQUEST").trim();
    if (name.length === 0) {
      throw new KernelError("E_SCREEN_REQUEST", `${methodName} name must not be empty`);
    }
    if (name.length > MAX_SCREEN_NAME_LENGTH) {
      throw new KernelError(
        "E_SCREEN_REQUEST",
        `${methodName} name must be <= ${MAX_SCREEN_NAME_LENGTH} characters`,
      );
    }
    const width = ensurePositiveInteger(
      request.width ?? DEFAULT_SCREEN_WIDTH,
      `${methodName} width`,
      "E_SCREEN_REQUEST",
    );
    const height = ensurePositiveInteger(
      request.height ?? DEFAULT_SCREEN_HEIGHT,
      `${methodName} height`,
      "E_SCREEN_REQUEST",
    );
    if (width > MAX_SCREEN_DIMENSION || height > MAX_SCREEN_DIMENSION) {
      throw new KernelError(
        "E_SCREEN_REQUEST",
        `${methodName} width/height must be <= ${MAX_SCREEN_DIMENSION}`,
      );
    }
    const backgroundColor = ensureScreenColor(
      request.backgroundColor,
      `${methodName} backgroundColor`,
      DEFAULT_SCREEN_BACKGROUND,
    );
    return {
      name,
      width,
      height,
      backgroundColor,
    };
  }

  normalizeScreenOperation(rawOperation, index, methodName = "kernel.screen.draw") {
    if (!isPlainObject(rawOperation)) {
      throw new KernelError("E_SCREEN_REQUEST", `${methodName} operations[${index}] must be an object`);
    }
    const kind = ensureNonEmptyString(rawOperation.kind, `${methodName} operations[${index}].kind`, "E_SCREEN_REQUEST")
      .trim()
      .toLowerCase();
    if (kind === "clear") {
      return {
        kind,
        color: ensureScreenColor(rawOperation.color, `${methodName} operations[${index}].color`),
      };
    }
    if (kind === "pixel") {
      return {
        kind,
        x: ensureBoundedInteger(rawOperation.x, `${methodName} operations[${index}].x`),
        y: ensureBoundedInteger(rawOperation.y, `${methodName} operations[${index}].y`),
        color: ensureScreenColor(rawOperation.color, `${methodName} operations[${index}].color`),
      };
    }
    if (kind === "line") {
      const lineWidth = ensurePositiveInteger(
        rawOperation.lineWidth ?? DEFAULT_SCREEN_LINE_WIDTH,
        `${methodName} operations[${index}].lineWidth`,
        "E_SCREEN_REQUEST",
      );
      if (lineWidth > 64) {
        throw new KernelError("E_SCREEN_REQUEST", `${methodName} operations[${index}].lineWidth must be <= 64`);
      }
      return {
        kind,
        x1: ensureBoundedInteger(rawOperation.x1, `${methodName} operations[${index}].x1`),
        y1: ensureBoundedInteger(rawOperation.y1, `${methodName} operations[${index}].y1`),
        x2: ensureBoundedInteger(rawOperation.x2, `${methodName} operations[${index}].x2`),
        y2: ensureBoundedInteger(rawOperation.y2, `${methodName} operations[${index}].y2`),
        lineWidth,
        color: ensureScreenColor(rawOperation.color, `${methodName} operations[${index}].color`),
      };
    }
    if (kind === "rect") {
      const width = ensurePositiveInteger(rawOperation.width, `${methodName} operations[${index}].width`, "E_SCREEN_REQUEST");
      const height = ensurePositiveInteger(
        rawOperation.height,
        `${methodName} operations[${index}].height`,
        "E_SCREEN_REQUEST",
      );
      if (width > MAX_SCREEN_DIMENSION || height > MAX_SCREEN_DIMENSION) {
        throw new KernelError(
          "E_SCREEN_REQUEST",
          `${methodName} operations[${index}] width/height must be <= ${MAX_SCREEN_DIMENSION}`,
        );
      }
      return {
        kind,
        x: ensureBoundedInteger(rawOperation.x, `${methodName} operations[${index}].x`),
        y: ensureBoundedInteger(rawOperation.y, `${methodName} operations[${index}].y`),
        width,
        height,
        color: ensureScreenColor(rawOperation.color, `${methodName} operations[${index}].color`),
      };
    }
    if (kind === "text") {
      const text = ensureNonEmptyString(rawOperation.text, `${methodName} operations[${index}].text`, "E_SCREEN_REQUEST");
      if (text.length > MAX_SCREEN_TEXT_LENGTH) {
        throw new KernelError(
          "E_SCREEN_REQUEST",
          `${methodName} operations[${index}].text must be <= ${MAX_SCREEN_TEXT_LENGTH} characters`,
        );
      }
      return {
        kind,
        x: ensureBoundedInteger(rawOperation.x, `${methodName} operations[${index}].x`),
        y: ensureBoundedInteger(rawOperation.y, `${methodName} operations[${index}].y`),
        text,
        color: ensureScreenColor(rawOperation.color, `${methodName} operations[${index}].color`),
        font: ensureScreenFont(rawOperation.font, `${methodName} operations[${index}].font`),
      };
    }

    throw new KernelError(
      "E_SCREEN_REQUEST",
      `${methodName} operations[${index}].kind '${kind}' is unsupported`,
    );
  }

  normalizeScreenDrawRequest(payload, methodName = "kernel.screen.draw") {
    const request = ensurePayloadObject(payload, methodName);
    const screenId = ensureNonEmptyString(request.screenId, `${methodName} screenId`, "E_SCREEN_REQUEST");
    if (!Array.isArray(request.operations) || request.operations.length === 0) {
      throw new KernelError("E_SCREEN_REQUEST", `${methodName} operations must be a non-empty array`);
    }
    if (request.operations.length > MAX_SCREEN_DRAW_OPERATIONS_PER_REQUEST) {
      throw new KernelError(
        "E_SCREEN_REQUEST",
        `${methodName} operations cannot exceed ${MAX_SCREEN_DRAW_OPERATIONS_PER_REQUEST} entries`,
      );
    }
    return {
      screenId,
      operations: request.operations.map((operation, index) =>
        this.normalizeScreenOperation(operation, index, methodName),
      ),
    };
  }

  appendScreenOperations(screen, operations) {
    let dropped = 0;
    for (const operation of operations) {
      screen.operations.push(operation);
    }
    while (screen.operations.length > this.maxScreenOperations) {
      screen.operations.shift();
      dropped += 1;
    }
    if (dropped > 0) {
      screen.droppedOperations += dropped;
    }
    return dropped;
  }

  pickActiveScreenIdFallback() {
    const next = Array.from(this.screens.keys()).sort()[0] ?? null;
    this.activeScreenId = next;
  }

  emitScreenEvent(event, payload = {}) {
    this.emitEvent("runtime.screen", {
      event,
      ...payload,
      timestamp: new Date().toISOString(),
    });
  }

  handleScreenOpen(payload, callerId) {
    const methodName = "kernel.screen.open";
    const request = this.normalizeScreenOpenRequest(payload, methodName);
    const now = new Date().toISOString();
    const screenId = `screen-${this.screenCounter}`;
    this.screenCounter += 1;
    const clearOperation = {
      kind: "clear",
      color: request.backgroundColor,
    };
    const screen = {
      screenId,
      ownerId: callerId,
      name: request.name,
      width: request.width,
      height: request.height,
      backgroundColor: request.backgroundColor,
      operations: [clearOperation],
      droppedOperations: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.screens.set(screenId, screen);
    this.activeScreenId = screenId;
    this.emitScreenEvent("screen.open", {
      screen: this.describeScreen(screen),
      initialOperations: [clearOperation],
      activeScreenId: this.activeScreenId,
    });
    return {
      screen: this.describeScreen(screen, {
        includeOperations: true,
      }),
      activeScreenId: this.activeScreenId,
    };
  }

  handleScreenList(payload) {
    const request = ensureOptionalPayloadObject(payload, "kernel.screen.list");
    const includeOperations = request.includeOperations === true;
    const screens = Array.from(this.screens.values())
      .sort((left, right) => left.screenId.localeCompare(right.screenId))
      .map((screen) =>
        this.describeScreen(screen, {
          includeOperations,
        }),
      );
    return {
      activeScreenId: this.activeScreenId,
      screenCount: screens.length,
      screens,
    };
  }

  handleScreenFocus(payload, callerId) {
    const methodName = "kernel.screen.focus";
    const request = ensurePayloadObject(payload, methodName);
    const screenId = ensureNonEmptyString(request.screenId, `${methodName} screenId`, "E_SCREEN_REQUEST");
    const screen = this.ensureKnownScreen(screenId, methodName);
    this.assertScreenWriteAccess(screen, callerId, methodName);
    screen.updatedAt = new Date().toISOString();
    this.activeScreenId = screenId;
    this.emitScreenEvent("screen.focus", {
      screenId,
      ownerId: screen.ownerId,
      activeScreenId: this.activeScreenId,
    });
    return {
      screen: this.describeScreen(screen),
      activeScreenId: this.activeScreenId,
    };
  }

  handleScreenRead(payload) {
    const methodName = "kernel.screen.read";
    const request = ensurePayloadObject(payload, methodName);
    const screenId = ensureNonEmptyString(request.screenId, `${methodName} screenId`, "E_SCREEN_REQUEST");
    const includeOperations = request.includeOperations !== false;
    const screen = this.ensureKnownScreen(screenId, methodName);
    return {
      activeScreenId: this.activeScreenId,
      screen: this.describeScreen(screen, {
        includeOperations,
      }),
    };
  }

  handleScreenDraw(payload, callerId) {
    const methodName = "kernel.screen.draw";
    const request = this.normalizeScreenDrawRequest(payload, methodName);
    const screen = this.ensureKnownScreen(request.screenId, methodName);
    this.assertScreenWriteAccess(screen, callerId, methodName);
    const dropped = this.appendScreenOperations(screen, request.operations);
    screen.updatedAt = new Date().toISOString();
    this.emitScreenEvent("screen.draw", {
      screenId: screen.screenId,
      ownerId: screen.ownerId,
      operations: request.operations.map((operation) => ({ ...operation })),
      operationCount: screen.operations.length,
      droppedOperations: screen.droppedOperations,
      activeScreenId: this.activeScreenId,
    });
    return {
      screen: this.describeScreen(screen),
      appliedOperationCount: request.operations.length,
      droppedOperationCount: dropped,
      activeScreenId: this.activeScreenId,
    };
  }

  handleScreenClose(payload, callerId) {
    const methodName = "kernel.screen.close";
    const request = ensurePayloadObject(payload, methodName);
    const screenId = ensureNonEmptyString(request.screenId, `${methodName} screenId`, "E_SCREEN_REQUEST");
    const screen = this.ensureKnownScreen(screenId, methodName);
    this.assertScreenWriteAccess(screen, callerId, methodName);
    this.screens.delete(screenId);
    if (this.activeScreenId === screenId) {
      this.pickActiveScreenIdFallback();
    }
    this.emitScreenEvent("screen.close", {
      screenId,
      ownerId: screen.ownerId,
      reason: "api",
      activeScreenId: this.activeScreenId,
      remainingScreenCount: this.screens.size,
    });
    return {
      screenId,
      ownerId: screen.ownerId,
      closed: true,
      activeScreenId: this.activeScreenId,
      remainingScreenCount: this.screens.size,
    };
  }

  closeOwnedScreens(ownerId, reason = "kernel.stop") {
    const closedScreenIds = [];
    for (const [screenId, screen] of this.screens.entries()) {
      if (screen.ownerId !== ownerId) {
        continue;
      }
      this.screens.delete(screenId);
      closedScreenIds.push(screenId);
    }

    if (closedScreenIds.length === 0) {
      return {
        closedScreenCount: 0,
        closedScreenIds,
        activeScreenId: this.activeScreenId,
      };
    }

    if (this.activeScreenId && !this.screens.has(this.activeScreenId)) {
      this.pickActiveScreenIdFallback();
    }

    for (const screenId of closedScreenIds) {
      this.emitScreenEvent("screen.close", {
        screenId,
        ownerId,
        reason,
        activeScreenId: this.activeScreenId,
        remainingScreenCount: this.screens.size,
      });
    }

    return {
      closedScreenCount: closedScreenIds.length,
      closedScreenIds,
      activeScreenId: this.activeScreenId,
    };
  }

  handleStop(payload) {
    if (!isPlainObject(payload)) {
      throw new KernelError("E_STOP", "kernel.stop payload must be an object");
    }

    const instanceId = ensureNonEmptyString(payload.instanceId, "kernel.stop instanceId", "E_STOP");
    const instance = this.instances.get(instanceId);
    if (!instance) {
      throw new KernelError("E_NO_INSTANCE", `Unknown instance id: ${instanceId}`);
    }

    if (instance.status !== "running") {
      throw new KernelError("E_STATE", `Instance ${instanceId} is already ${instance.status}`);
    }

    instance.status = "stopped";
    instance.stoppedAt = new Date().toISOString();
    instance.mailbox = [];
    this.activeHttpRequests = Math.max(0, this.activeHttpRequests - this.getInstanceHttpInflight(instanceId));
    this.httpInflightByInstance.delete(instanceId);
    const closedSocketCount = this.closeInstanceSockets(instanceId, "kernel.stop");
    const closedStdioPipeCount = this.closeInstanceStdioPipes(instanceId, "kernel.stop");
    const closedOwnedStdioPipeCount = this.closeOwnedStdioPipes(instanceId, "kernel.stop owner");
    const screenCleanup = this.closeOwnedScreens(instanceId, "kernel.stop owner");

    const revokedHandles = this.handleTable.revokeOwner(instanceId);
    this.emitLifecycle(instanceId, instance.status);

    return {
      instanceId,
      status: instance.status,
      revokedHandleCount: revokedHandles.length,
      closedSocketCount,
      closedStdioPipeCount,
      closedOwnedStdioPipeCount,
      closedScreenCount: screenCleanup.closedScreenCount,
      closedScreenIds: screenCleanup.closedScreenIds,
    };
  }

  async handleListInstances() {
    await this.ensureStorageInitialized();
    const instances = Array.from(this.instances.values())
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((instance) => ({
        instanceId: instance.id,
        appId: instance.appId,
        status: instance.status,
        capabilities: Array.from(instance.capabilities),
        memoryPages: instance.memoryPages,
        inboxDepth: instance.mailbox.length,
        handleCount: this.handleTable.listForOwner(instance.id).length,
        inflightHttpRequests: this.getInstanceHttpInflight(instance.id),
        activeSockets: this.getInstanceSocketCount(instance.id),
      }));

    return {
      instances,
      quotas: {
        maxRequestQueueDepth: this.maxRequestQueueDepth,
        maxMessageBytes: this.maxMessageBytes,
        maxIpcQueueDepth: this.maxIpcQueueDepth,
        maxMemoryPages: this.maxMemoryPages,
        maxHttpInflightRequests: this.maxHttpInflightRequests,
        maxHttpRequestBytes: this.maxHttpRequestBytes,
        maxHttpResponseBytes: this.maxHttpResponseBytes,
        maxHttpTimeoutMs: this.maxHttpTimeoutMs,
        maxWsConnections: this.maxWsConnections,
        maxWsQueueDepth: this.maxWsQueueDepth,
        maxWsMessageBytes: this.maxWsMessageBytes,
        maxStdioPipeQueueDepth: this.maxStdioPipeQueueDepth,
        maxStdioPipeChunkBytes: this.maxStdioPipeChunkBytes,
        maxScreenOperations: this.maxScreenOperations,
      },
      usage: {
        runningInstanceCount: instances.filter((instance) => instance.status === "running").length,
        usedMemoryPages: this.getUsedMemoryPages(),
        activeHttpRequests: this.activeHttpRequests,
        activeSockets: this.wsConnections.size,
        activeScreens: this.screens.size,
        activeScreenId: this.activeScreenId,
      },
      runtimeMode: this.getRuntimeModeState(),
      signaturePolicy: this.describeSignaturePolicy(),
      network: this.handleNetState(),
      storage: this.storage.getState(),
    };
  }

  handleListHandles(payload) {
    const target = payload?.instanceId ?? "shell";
    ensureNonEmptyString(target, "kernel.handles.list instanceId", "E_HANDLE");

    if (!this.getPrincipal(target)) {
      throw new KernelError("E_NO_PRINCIPAL", `Unknown principal: ${target}`);
    }

    return {
      ownerId: target,
      handles: this.handleTable.listForOwner(target),
    };
  }

  handleIpcSend(payload, callerId) {
    const request = ensurePayloadObject(payload, "kernel.ipc.send");
    const from = ensureNonEmptyString(request.from, "kernel.ipc.send from");
    const to = ensureNonEmptyString(request.to, "kernel.ipc.send to");

    if (callerId !== from) {
      this.assertPrincipalRight(callerId, "proc", "proxy", "kernel.ipc.send");
    }

    const sender = this.requirePrincipal(from, "kernel.ipc.send");
    const receiver = this.requirePrincipal(to, "kernel.ipc.send");
    this.assertPrincipalRunning(sender, "kernel.ipc.send");
    this.assertPrincipalRunning(receiver, "kernel.ipc.send");
    this.assertPrincipalRight(from, "ipc", "send", "kernel.ipc.send");
    this.assertPrincipalRight(to, "ipc", "recv", "kernel.ipc.send");

    if (receiver.mailbox.length >= this.maxIpcQueueDepth) {
      throw new KernelError("E_QUEUE_FULL", "Destination IPC queue depth exceeded", {
        destination: to,
        maxQueueDepth: this.maxIpcQueueDepth,
      });
    }

    const rawTransferHandles = request.transferHandles ?? [];
    if (!Array.isArray(rawTransferHandles)) {
      throw new KernelError("E_IPC", "kernel.ipc.send transferHandles must be an array");
    }
    const transferHandles = uniqueStrings(rawTransferHandles, "kernel.ipc.send transferHandles");
    if (transferHandles.length !== rawTransferHandles.length) {
      throw new KernelError("E_HANDLE_TRANSFER", "kernel.ipc.send transferHandles contains duplicates");
    }
    if (transferHandles.length > 0) {
      this.assertPrincipalRight(from, "ipc", "transfer", "kernel.ipc.send");
    }

    for (const handleId of transferHandles) {
      const entry = this.handleTable.get(handleId);
      if (!entry) {
        throw new KernelError("E_HANDLE_TRANSFER", `Unknown transfer handle id: ${handleId}`);
      }
      if (entry.ownerId !== from) {
        throw new KernelError("E_HANDLE_TRANSFER", `Transfer handle ${handleId} is not owned by ${from}`);
      }
      if (!entry.transferable || !entry.rights.has("transfer")) {
        throw new KernelError("E_HANDLE_TRANSFER", `Transfer handle ${handleId} is not transferable`);
      }
    }

    const messageId = `msg-${this.messageCounter}`;
    this.messageCounter += 1;

    const message = {
      messageId,
      from,
      to,
      payload: "message" in request ? request.message : null,
      transferHandles,
      timestamp: new Date().toISOString(),
    };

    this.assertMessageWithinQuota(message, "ipc message");

    for (const handleId of transferHandles) {
      this.handleTable.transfer(handleId, from, to);
    }

    receiver.mailbox.push(message);
    return {
      messageId,
      queueDepth: receiver.mailbox.length,
      transferredHandleCount: transferHandles.length,
    };
  }

  handleIpcRecv(payload, callerId) {
    const request = isPlainObject(payload) ? payload : {};
    const endpointId = ensureNonEmptyString(request.endpointId ?? callerId, "kernel.ipc.recv endpointId");

    if (callerId !== endpointId) {
      this.assertPrincipalRight(callerId, "proc", "proxy", "kernel.ipc.recv");
    }

    const receiver = this.requirePrincipal(endpointId, "kernel.ipc.recv");
    this.assertPrincipalRunning(receiver, "kernel.ipc.recv");
    this.assertPrincipalRight(endpointId, "ipc", "recv", "kernel.ipc.recv");

    const message = receiver.mailbox.shift();
    if (!message) {
      return {
        message: null,
        queueDepth: 0,
      };
    }

    const handles = message.transferHandles
      .map((handleId) => this.handleTable.describe(handleId))
      .filter((entry) => entry !== null);

    return {
      message: {
        messageId: message.messageId,
        from: message.from,
        to: message.to,
        payload: message.payload,
        handles,
        timestamp: message.timestamp,
      },
      queueDepth: receiver.mailbox.length,
    };
  }

  resolveFsEncoding(rawEncoding, methodName) {
    if (rawEncoding === undefined || rawEncoding === null) {
      return "utf8";
    }
    if (rawEncoding !== "utf8" && rawEncoding !== "base64") {
      throw new KernelError("E_FS_ENCODING", `${methodName} encoding must be 'utf8' or 'base64'`);
    }
    return rawEncoding;
  }

  coerceFsWriteBytes(dataValue, encoding, methodName) {
    if (typeof dataValue === "string") {
      return encodeStringData(dataValue, encoding);
    }

    if (dataValue instanceof ArrayBuffer) {
      return new Uint8Array(dataValue);
    }

    if (ArrayBuffer.isView(dataValue)) {
      return new Uint8Array(dataValue.buffer.slice(dataValue.byteOffset, dataValue.byteOffset + dataValue.byteLength));
    }

    throw new KernelError("E_FS_ENCODING", `${methodName} data must be a string or binary buffer`);
  }

  async handleFsOpen(payload) {
    const request = ensurePayloadObject(payload, "kernel.fs.open");
    const path = ensureNonEmptyString(request.path, "kernel.fs.open path", "E_FS_PATH");
    const type = request.type === "dir" ? "dir" : "file";

    await this.ensureStorageInitialized();
    return this.storage.fsOpen(path, {
      create: Boolean(request.create),
      type,
    });
  }

  async handleFsRead(payload) {
    const request = ensurePayloadObject(payload, "kernel.fs.read");
    const path = ensureNonEmptyString(request.path, "kernel.fs.read path", "E_FS_PATH");
    const encoding = this.resolveFsEncoding(request.encoding, "kernel.fs.read");

    await this.ensureStorageInitialized();
    const result = await this.storage.fsRead(path);
    return {
      path: result.path,
      mount: result.mount,
      backend: result.backend,
      immutable: result.immutable,
      size: result.size,
      ctime: result.ctime,
      mtime: result.mtime,
      encoding,
      data: decodeBytesData(result.bytes, encoding),
    };
  }

  async handleFsWrite(payload) {
    const request = ensurePayloadObject(payload, "kernel.fs.write");
    const path = ensureNonEmptyString(request.path, "kernel.fs.write path", "E_FS_PATH");
    if (!("data" in request)) {
      throw new KernelError("E_FS_ENCODING", "kernel.fs.write requires data");
    }

    const encoding = this.resolveFsEncoding(request.encoding, "kernel.fs.write");
    const bytes = this.coerceFsWriteBytes(request.data, encoding, "kernel.fs.write");
    await this.ensureStorageInitialized();
    return this.storage.fsWrite(path, bytes, {
      createParents: request.createParents !== false,
    });
  }

  async handleFsList(payload) {
    const request = ensurePayloadObject(payload, "kernel.fs.list");
    const path = ensureNonEmptyString(request.path ?? "/", "kernel.fs.list path", "E_FS_PATH");

    await this.ensureStorageInitialized();
    return this.storage.fsList(path);
  }

  async handleFsRename(payload) {
    const request = ensurePayloadObject(payload, "kernel.fs.rename");
    const fromPath = ensureNonEmptyString(request.from, "kernel.fs.rename from", "E_FS_PATH");
    const toPath = ensureNonEmptyString(request.to, "kernel.fs.rename to", "E_FS_PATH");

    await this.ensureStorageInitialized();
    return this.storage.fsRename(fromPath, toPath);
  }

  async handleFsStat(payload) {
    const request = ensurePayloadObject(payload, "kernel.fs.stat");
    const path = ensureNonEmptyString(request.path ?? "/", "kernel.fs.stat path", "E_FS_PATH");

    await this.ensureStorageInitialized();
    return this.storage.fsStat(path);
  }

  async handleFsDelete(payload) {
    const request = ensurePayloadObject(payload, "kernel.fs.delete");
    const path = ensureNonEmptyString(request.path, "kernel.fs.delete path", "E_FS_PATH");

    await this.ensureStorageInitialized();
    return this.storage.fsDelete(path, {
      recursive: Boolean(request.recursive),
    });
  }

  async handleStorageState() {
    await this.ensureStorageInitialized();
    await this.ensurePersistenceAttempted();
    return this.storage.getState();
  }

  async handleDataExport() {
    await this.ensureStorageInitialized();
    await this.ensurePersistenceAttempted();
    const bundle = await this.storage.exportDataBundle();
    return {
      bundle,
      byteLength: TEXT_ENCODER.encode(JSON.stringify(bundle)).byteLength,
    };
  }

  async handleDataImport(payload) {
    const request = ensurePayloadObject(payload, "kernel.data.import");
    const bundle = isPlainObject(request.bundle) ? request.bundle : request;

    await this.ensureStorageInitialized();
    await this.ensurePersistenceAttempted();
    return this.storage.importDataBundle(bundle);
  }

  getPrincipal(principalId) {
    if (principalId === "shell") {
      return this.shellState;
    }
    return this.instances.get(principalId) ?? null;
  }

  requirePrincipal(principalId, methodName) {
    const principal = this.getPrincipal(principalId);
    if (!principal) {
      throw new KernelError("E_NO_PRINCIPAL", `${methodName} target principal not found: ${principalId}`);
    }
    return principal;
  }

  assertPrincipalRunning(principal, methodName) {
    if (principal.id === "shell") {
      return;
    }
    if (principal.status !== "running") {
      throw new KernelError("E_STATE", `${methodName} requires a running principal`);
    }
  }

  hasPrincipalRight(principalId, type, right) {
    return this.handleTable.hasRight(principalId, type, right);
  }

  assertPrincipalRight(principalId, type, right, methodName) {
    if (!this.getPrincipal(principalId)) {
      throw new KernelError("E_AUTH", `${methodName} unknown caller principal: ${principalId}`);
    }
    if (!this.hasPrincipalRight(principalId, type, right)) {
      throw new KernelError("E_CAPABILITY", `${methodName} denied: ${principalId} lacks ${type}:${right}`);
    }
  }

  getUsedMemoryPages() {
    let total = 0;
    for (const instance of this.instances.values()) {
      if (instance.status === "running") {
        total += instance.memoryPages;
      }
    }
    return total;
  }

  assertMessageWithinQuota(value, label) {
    const bytes = estimateValueBytes(value);
    if (bytes > this.maxMessageBytes) {
      throw new KernelError("E_QUOTA_MSG_SIZE", `${label} exceeds max message size`, {
        actualBytes: bytes,
        maxMessageBytes: this.maxMessageBytes,
      });
    }
    return bytes;
  }

  emitResponse(requestEnvelope, payload) {
    let responseEnvelope = createEnvelope({
      from: "kernel",
      to: requestEnvelope.from,
      method: "ipc.response",
      requestId: requestEnvelope.requestId,
      payload,
    });

    try {
      this.assertMessageWithinQuota(responseEnvelope, "response envelope");
    } catch (error) {
      const fallbackPayload = makeFailurePayload(normalizeKernelError(error));
      responseEnvelope = createEnvelope({
        from: "kernel",
        to: requestEnvelope.from,
        method: "ipc.response",
        requestId: requestEnvelope.requestId,
        payload: fallbackPayload,
      });
      this.assertMessageWithinQuota(responseEnvelope, "response envelope fallback");
    }

    this.emitEnvelope(responseEnvelope);
  }

  emitLifecycle(instanceId, status) {
    this.emitEvent("app.lifecycle", {
      instanceId,
      status,
    });
  }

  emitLog(instanceId, level, message, fields = null) {
    this.emitEvent("log.event", {
      instanceId,
      level,
      message,
      fields,
      timestamp: new Date().toISOString(),
    });
  }

  emitPackageEvent(event, payload = {}) {
    this.emitEvent("runtime.package", {
      event,
      ...payload,
      timestamp: new Date().toISOString(),
    });
  }

  emitNetEvent(event, payload = {}) {
    this.emitEvent("runtime.net", {
      event,
      ...payload,
      timestamp: new Date().toISOString(),
    });
  }

  emitWorkerError(errorPayload) {
    this.emitEvent("worker.error", errorPayload);
  }

  emitEvent(method, payload) {
    const envelope = createEnvelope({
      from: "kernel",
      to: "shell",
      method,
      requestId: null,
      payload,
    });

    try {
      this.assertMessageWithinQuota(envelope, `event envelope ${method}`);
      this.emitEnvelope(envelope);
    } catch (error) {
      if (method === "worker.error") {
        return;
      }

      this.emitEnvelope(
        createEnvelope({
          from: "kernel",
          to: "shell",
          method: "worker.error",
          requestId: null,
          payload: {
            code: "E_QUOTA_MSG_SIZE",
            message: `Dropped oversized event: ${method}`,
            details: normalizeKernelError(error).details,
          },
        }),
      );
    }
  }

  tryEmitSharedEnvelope(envelope) {
    if (!this.sharedIpc.enabled || !this.sharedIpc.endpoint) {
      return false;
    }
    if (!isSharedEnvelopeSerializable(envelope)) {
      return false;
    }

    let bytes;
    try {
      bytes = encodeSharedEnvelope(envelope);
    } catch (_error) {
      return false;
    }

    const wrote = this.sharedIpc.endpoint.outbound.tryWrite(bytes);
    if (!wrote) {
      return false;
    }

    this.postMessage(SHARED_NOTIFY_MESSAGE);
    return true;
  }

  emitEnvelope(envelope) {
    if (this.tryEmitSharedEnvelope(envelope)) {
      return;
    }
    this.postMessage(envelope);
  }

  assertBootSequence(method) {
    if (method === "worker.ack" || method === "worker.ipc.shared.init") {
      return;
    }

    if (!this.bootAcknowledged) {
      throw new KernelError("E_BOOT_SEQUENCE", `Method '${method}' denied before worker.ack`);
    }
  }
}
