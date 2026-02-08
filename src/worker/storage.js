const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

const STORAGE_EXPORT_SCHEMA = "web-kernel.data.export";
const STORAGE_EXPORT_VERSION = 1;
const PACKAGE_INDEX_SCHEMA = "web-kernel.package-index";
const PACKAGE_INDEX_VERSION = 2;
const PACKAGE_INDEX_PATH = "/meta/install-index.json";
const ARTIFACT_KIND_TO_FILENAME = Object.freeze({
  manifest: "manifest.json",
  module: "module.wasm",
});
const SUPPORTED_TEXT_ENCODINGS = new Set(["utf8", "base64"]);
const MEMORY_NAMESPACE_STATE = new Map();

function createStorageError(code, message, details = null) {
  const error = new Error(message);
  error.name = "StorageError";
  error.code = code;
  error.details = details;
  return error;
}

function isNotFoundError(error) {
  return Boolean(error) && typeof error === "object" && error.name === "NotFoundError";
}

function ensureSupportedEncoding(encoding, fieldName) {
  if (!SUPPORTED_TEXT_ENCODINGS.has(encoding)) {
    throw createStorageError("E_FS_ENCODING", `${fieldName} must be one of: utf8, base64`);
  }
}

function cloneSnapshot(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function normalizeDetails(error) {
  if (error && typeof error === "object") {
    if (typeof error.code === "string" && typeof error.message === "string") {
      return {
        code: error.code,
        message: error.message,
        details: "details" in error ? error.details : null,
      };
    }
    if (typeof error.message === "string") {
      return {
        code: typeof error.name === "string" ? error.name : "E_STORAGE",
        message: error.message,
        details: null,
      };
    }
  }
  return {
    code: "E_STORAGE",
    message: String(error ?? "Unknown storage error"),
    details: null,
  };
}

function bytesToBase64(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw createStorageError("E_FS_ENCODING", "Expected Uint8Array data");
  }

  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }

  let binary = "";
  for (let index = 0; index < bytes.byteLength; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  if (typeof value !== "string") {
    throw createStorageError("E_FS_ENCODING", "Base64 data must be a string");
  }

  try {
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(value, "base64"));
    }

    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch (error) {
    throw createStorageError("E_FS_ENCODING", "Invalid base64 payload", normalizeDetails(error));
  }
}

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function splitSegments(pathValue) {
  if (pathValue === "/") {
    return [];
  }
  return pathValue.slice(1).split("/");
}

function pathJoin(basePath, entryName) {
  return basePath === "/" ? `/${entryName}` : `${basePath}/${entryName}`;
}

function ensureNonEmptyString(value, fieldName, code = "E_FS_PATH") {
  if (typeof value !== "string" || value.length === 0) {
    throw createStorageError(code, `${fieldName} must be a non-empty string`);
  }
  return value;
}

function ensureSha256DigestHex(value, fieldName, code = "E_PACKAGE") {
  const digest = ensureNonEmptyString(value, fieldName, code);
  const normalized = digest.startsWith("sha256:") ? digest.slice("sha256:".length) : digest;
  if (!/^[a-f0-9]{64}$/i.test(normalized)) {
    throw createStorageError(code, `${fieldName} must be a SHA-256 digest`);
  }
  return normalized.toLowerCase();
}

function ensureArtifactKind(value, fieldName, code = "E_PACKAGE") {
  const kind = ensureNonEmptyString(value, fieldName, code);
  if (!Object.prototype.hasOwnProperty.call(ARTIFACT_KIND_TO_FILENAME, kind)) {
    throw createStorageError(code, `${fieldName} must be 'manifest' or 'module'`);
  }
  return kind;
}

function normalizeSignatureAlgorithm(value) {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.toUpperCase();
  if (normalized === "HS256" || normalized === "HMAC-SHA256") {
    return "HS256";
  }
  return null;
}

function normalizeStoredSignature(value) {
  if (!isPlainObject(value)) {
    return null;
  }
  if (typeof value.sig !== "string" || value.sig.length === 0) {
    return null;
  }
  if (typeof value.keyId !== "string" || value.keyId.length === 0) {
    return null;
  }
  const alg = normalizeSignatureAlgorithm(value.alg);
  if (!alg) {
    return null;
  }
  return {
    sig: value.sig,
    keyId: value.keyId,
    alg,
  };
}

function signaturesEqual(left, right) {
  if (!left && !right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  return left.sig === right.sig && left.keyId === right.keyId && left.alg === right.alg;
}

function artifactFilename(kind) {
  return ARTIFACT_KIND_TO_FILENAME[kind];
}

function packageArtifactPath(kind, digest) {
  return `/sha256/${digest}/${artifactFilename(kind)}`;
}

function packageInstallKey(channel, appId) {
  return `${channel}:${appId}`;
}

function createEmptyPackageIndex(now) {
  const timestamp = typeof now === "function" ? now() : new Date().toISOString();
  return {
    schema: PACKAGE_INDEX_SCHEMA,
    version: PACKAGE_INDEX_VERSION,
    updatedAt: timestamp,
    artifacts: {},
    installs: {},
  };
}

function normalizePackageIndexSnapshot(raw, now) {
  const empty = createEmptyPackageIndex(now);
  if (!isPlainObject(raw)) {
    return empty;
  }
  const rawVersion = raw.version;
  if (raw.schema !== PACKAGE_INDEX_SCHEMA || (rawVersion !== 1 && rawVersion !== PACKAGE_INDEX_VERSION)) {
    return empty;
  }

  const artifacts = {};
  if (isPlainObject(raw.artifacts)) {
    for (const [rawKey, value] of Object.entries(raw.artifacts)) {
      if (!isPlainObject(value)) {
        continue;
      }
      const kind = value.kind === "module" ? "module" : value.kind === "manifest" ? "manifest" : null;
      if (!kind) {
        continue;
      }
      if (typeof value.digest !== "string" || !/^[a-f0-9]{64}$/i.test(value.digest)) {
        continue;
      }
      const digest = value.digest.toLowerCase();
      const artifactPath = packageArtifactPath(kind, digest);
      const key = `${kind}:${digest}`;
      if (rawKey !== key) {
        continue;
      }
      artifacts[key] = {
        key,
        kind,
        digest,
        path: artifactPath,
        size: Number.isInteger(value.size) && value.size >= 0 ? value.size : 0,
        installedAt:
          typeof value.installedAt === "string" && value.installedAt.length > 0
            ? value.installedAt
            : empty.updatedAt,
        sourceUrl: typeof value.sourceUrl === "string" && value.sourceUrl.length > 0 ? value.sourceUrl : null,
        signature: normalizeStoredSignature(value.signature),
      };
    }
  }

  const installs = {};
  if (isPlainObject(raw.installs)) {
    for (const [rawKey, value] of Object.entries(raw.installs)) {
      if (!isPlainObject(value)) {
        continue;
      }

      const channel = typeof value.channel === "string" && value.channel.length > 0 ? value.channel : null;
      const appId = typeof value.appId === "string" && value.appId.length > 0 ? value.appId : null;
      const manifestDigest =
        typeof value.manifestDigest === "string" && /^[a-f0-9]{64}$/i.test(value.manifestDigest)
          ? value.manifestDigest.toLowerCase()
          : null;
      const moduleDigest =
        typeof value.moduleDigest === "string" && /^[a-f0-9]{64}$/i.test(value.moduleDigest)
          ? value.moduleDigest.toLowerCase()
          : null;
      if (!channel || !appId || !manifestDigest || !moduleDigest) {
        continue;
      }
      const expectedKey = packageInstallKey(channel, appId);
      if (rawKey !== expectedKey) {
        continue;
      }

      installs[expectedKey] = {
        key: expectedKey,
        channel,
        appId,
        manifestDigest,
        moduleDigest,
        manifestPath: packageArtifactPath("manifest", manifestDigest),
        modulePath: packageArtifactPath("module", moduleDigest),
        pointerUrl: typeof value.pointerUrl === "string" && value.pointerUrl.length > 0 ? value.pointerUrl : null,
        manifestUrl:
          typeof value.manifestUrl === "string" && value.manifestUrl.length > 0 ? value.manifestUrl : null,
        moduleUrl: typeof value.moduleUrl === "string" && value.moduleUrl.length > 0 ? value.moduleUrl : null,
        manifestSignature: normalizeStoredSignature(value.manifestSignature),
        moduleSignature: normalizeStoredSignature(value.moduleSignature),
        installedAt:
          typeof value.installedAt === "string" && value.installedAt.length > 0
            ? value.installedAt
            : empty.updatedAt,
        totalSize: Number.isInteger(value.totalSize) && value.totalSize >= 0 ? value.totalSize : 0,
      };
    }
  }

  return {
    schema: PACKAGE_INDEX_SCHEMA,
    version: PACKAGE_INDEX_VERSION,
    updatedAt:
      typeof raw.updatedAt === "string" && raw.updatedAt.length > 0
        ? raw.updatedAt
        : typeof now === "function"
          ? now()
          : new Date().toISOString(),
    artifacts,
    installs,
  };
}

export function normalizeAbsolutePath(pathValue, fieldName = "path") {
  ensureNonEmptyString(pathValue, fieldName, "E_FS_PATH");

  if (!pathValue.startsWith("/")) {
    throw createStorageError("E_FS_PATH", `${fieldName} must be an absolute path`);
  }

  const normalizedSegments = [];
  const rawSegments = pathValue.split("/");
  for (const segment of rawSegments) {
    if (segment.length === 0 || segment === ".") {
      continue;
    }

    if (segment === "..") {
      if (normalizedSegments.length === 0) {
        throw createStorageError("E_FS_PATH", `${fieldName} cannot traverse above root`);
      }
      normalizedSegments.pop();
      continue;
    }

    normalizedSegments.push(segment);
  }

  if (normalizedSegments.length === 0) {
    return "/";
  }
  return `/${normalizedSegments.join("/")}`;
}

export function encodeStringData(data, encoding = "utf8") {
  ensureSupportedEncoding(encoding, "encoding");
  if (typeof data !== "string") {
    throw createStorageError("E_FS_ENCODING", "write data must be a string");
  }
  if (encoding === "base64") {
    return base64ToBytes(data);
  }
  return TEXT_ENCODER.encode(data);
}

export function decodeBytesData(bytes, encoding = "utf8") {
  ensureSupportedEncoding(encoding, "encoding");
  if (!(bytes instanceof Uint8Array)) {
    throw createStorageError("E_FS_ENCODING", "read payload must be Uint8Array");
  }
  if (encoding === "base64") {
    return bytesToBase64(bytes);
  }
  return TEXT_DECODER.decode(bytes);
}

function ensureUint8Array(value, fieldName) {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  throw createStorageError("E_FS_ENCODING", `${fieldName} must be binary data`);
}

function createDirectoryNode(timestamp) {
  return {
    type: "dir",
    ctime: timestamp,
    mtime: timestamp,
    entries: new Map(),
  };
}

function createFileNode(bytes, timestamp) {
  return {
    type: "file",
    ctime: timestamp,
    mtime: timestamp,
    bytes: new Uint8Array(bytes),
  };
}

class MemoryTreeFs {
  constructor(now) {
    this.now = now;
    const timestamp = this.now();
    this.root = createDirectoryNode(timestamp);
  }

  clone() {
    const next = new MemoryTreeFs(this.now);
    next.loadSnapshot(this.toSnapshot());
    return next;
  }

  loadSnapshot(snapshot) {
    if (snapshot === null || snapshot === undefined) {
      this.root = createDirectoryNode(this.now());
      return;
    }
    this.root = MemoryTreeFs.nodeFromSnapshot(snapshot);
  }

  static nodeFromSnapshot(snapshotNode) {
    if (!isPlainObject(snapshotNode) || typeof snapshotNode.type !== "string") {
      throw createStorageError("E_STORAGE_SNAPSHOT", "Invalid storage snapshot node");
    }

    const ctime = typeof snapshotNode.ctime === "string" ? snapshotNode.ctime : new Date(0).toISOString();
    const mtime = typeof snapshotNode.mtime === "string" ? snapshotNode.mtime : ctime;

    if (snapshotNode.type === "dir") {
      const node = createDirectoryNode(ctime);
      node.ctime = ctime;
      node.mtime = mtime;
      const entries = snapshotNode.entries;
      if (!isPlainObject(entries)) {
        throw createStorageError("E_STORAGE_SNAPSHOT", "Directory snapshot entries must be an object");
      }
      for (const [entryName, childSnapshot] of Object.entries(entries)) {
        if (entryName.length === 0 || entryName.includes("/")) {
          throw createStorageError("E_STORAGE_SNAPSHOT", "Invalid directory entry name in snapshot");
        }
        node.entries.set(entryName, MemoryTreeFs.nodeFromSnapshot(childSnapshot));
      }
      return node;
    }

    if (snapshotNode.type === "file") {
      const dataBase64 = typeof snapshotNode.dataBase64 === "string" ? snapshotNode.dataBase64 : "";
      const node = createFileNode(base64ToBytes(dataBase64), ctime);
      node.ctime = ctime;
      node.mtime = mtime;
      return node;
    }

    throw createStorageError("E_STORAGE_SNAPSHOT", `Unsupported snapshot node type: ${snapshotNode.type}`);
  }

  toSnapshot() {
    return MemoryTreeFs.snapshotFromNode(this.root);
  }

  static snapshotFromNode(node) {
    if (node.type === "dir") {
      const entries = {};
      for (const [entryName, childNode] of node.entries.entries()) {
        entries[entryName] = MemoryTreeFs.snapshotFromNode(childNode);
      }
      return {
        type: "dir",
        ctime: node.ctime,
        mtime: node.mtime,
        entries,
      };
    }

    return {
      type: "file",
      ctime: node.ctime,
      mtime: node.mtime,
      dataBase64: bytesToBase64(node.bytes),
    };
  }

  getNode(pathValue) {
    const normalizedPath = normalizeAbsolutePath(pathValue);
    if (normalizedPath === "/") {
      return this.root;
    }

    const segments = splitSegments(normalizedPath);
    let current = this.root;
    for (const segment of segments) {
      if (current.type !== "dir") {
        return null;
      }
      const next = current.entries.get(segment);
      if (!next) {
        return null;
      }
      current = next;
    }
    return current;
  }

  getParent(pathValue, createParents = false) {
    const normalizedPath = normalizeAbsolutePath(pathValue);
    if (normalizedPath === "/") {
      throw createStorageError("E_FS_PATH", "Root path does not have a parent directory");
    }

    const segments = splitSegments(normalizedPath);
    const entryName = segments.pop();
    if (!entryName) {
      throw createStorageError("E_FS_PATH", "Invalid path");
    }

    let current = this.root;
    for (const segment of segments) {
      const existing = current.entries.get(segment);
      if (!existing) {
        if (!createParents) {
          throw createStorageError("E_FS_NOT_FOUND", `Parent directory not found: /${segments.join("/")}`);
        }
        const timestamp = this.now();
        const created = createDirectoryNode(timestamp);
        current.entries.set(segment, created);
        current.mtime = timestamp;
        current = created;
        continue;
      }

      if (existing.type !== "dir") {
        throw createStorageError("E_FS_TYPE", `Parent path segment is not a directory: ${segment}`);
      }
      current = existing;
    }

    return {
      parent: current,
      entryName,
      normalizedPath,
    };
  }

  stat(pathValue) {
    const normalizedPath = normalizeAbsolutePath(pathValue);
    const node = this.getNode(normalizedPath);
    if (!node) {
      throw createStorageError("E_FS_NOT_FOUND", `Path not found: ${normalizedPath}`);
    }
    return this.describeNode(normalizedPath, node);
  }

  describeNode(pathValue, node) {
    const base = {
      path: pathValue,
      type: node.type,
      ctime: node.ctime,
      mtime: node.mtime,
    };
    if (node.type === "dir") {
      return {
        ...base,
        size: node.entries.size,
      };
    }
    return {
      ...base,
      size: node.bytes.byteLength,
    };
  }

  open(pathValue, { create = false, type = "file" } = {}) {
    const normalizedPath = normalizeAbsolutePath(pathValue);
    if (type !== "file" && type !== "dir") {
      throw createStorageError("E_FS_TYPE", "open type must be 'file' or 'dir'");
    }

    const existing = this.getNode(normalizedPath);
    if (existing) {
      if (existing.type !== type) {
        throw createStorageError(
          "E_FS_TYPE",
          `Path ${normalizedPath} exists as ${existing.type}, requested ${type}`,
        );
      }
      return {
        ...this.describeNode(normalizedPath, existing),
        created: false,
      };
    }

    if (!create) {
      throw createStorageError("E_FS_NOT_FOUND", `Path not found: ${normalizedPath}`);
    }

    const timestamp = this.now();
    const { parent, entryName } = this.getParent(normalizedPath, true);
    const node = type === "dir" ? createDirectoryNode(timestamp) : createFileNode(new Uint8Array(0), timestamp);
    parent.entries.set(entryName, node);
    parent.mtime = timestamp;
    return {
      ...this.describeNode(normalizedPath, node),
      created: true,
    };
  }

  read(pathValue) {
    const normalizedPath = normalizeAbsolutePath(pathValue);
    const node = this.getNode(normalizedPath);
    if (!node) {
      throw createStorageError("E_FS_NOT_FOUND", `Path not found: ${normalizedPath}`);
    }
    if (node.type !== "file") {
      throw createStorageError("E_FS_TYPE", `Path is not a file: ${normalizedPath}`);
    }
    return {
      ...this.describeNode(normalizedPath, node),
      bytes: new Uint8Array(node.bytes),
    };
  }

  write(pathValue, bytesValue, { createParents = true } = {}) {
    const normalizedPath = normalizeAbsolutePath(pathValue);
    if (normalizedPath === "/") {
      throw createStorageError("E_FS_PATH", "Cannot write to root path");
    }

    const bytes = ensureUint8Array(bytesValue, "write bytes");
    const timestamp = this.now();
    const { parent, entryName } = this.getParent(normalizedPath, createParents);
    const existing = parent.entries.get(entryName);
    if (existing && existing.type !== "file") {
      throw createStorageError("E_FS_TYPE", `Cannot write file over directory: ${normalizedPath}`);
    }

    let fileNode = existing;
    if (!fileNode) {
      fileNode = createFileNode(bytes, timestamp);
      parent.entries.set(entryName, fileNode);
    } else {
      fileNode.bytes = new Uint8Array(bytes);
      fileNode.mtime = timestamp;
    }
    parent.mtime = timestamp;
    return this.describeNode(normalizedPath, fileNode);
  }

  list(pathValue) {
    const normalizedPath = normalizeAbsolutePath(pathValue);
    const node = this.getNode(normalizedPath);
    if (!node) {
      throw createStorageError("E_FS_NOT_FOUND", `Path not found: ${normalizedPath}`);
    }
    if (node.type !== "dir") {
      throw createStorageError("E_FS_TYPE", `Path is not a directory: ${normalizedPath}`);
    }

    return Array.from(node.entries.entries())
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([entryName, child]) => this.describeNode(pathJoin(normalizedPath, entryName), child));
  }

  rename(fromPath, toPath) {
    const normalizedFrom = normalizeAbsolutePath(fromPath, "rename source");
    const normalizedTo = normalizeAbsolutePath(toPath, "rename destination");
    if (normalizedFrom === "/" || normalizedTo === "/") {
      throw createStorageError("E_FS_PATH", "Cannot rename root path");
    }
    if (normalizedFrom === normalizedTo) {
      return this.stat(normalizedTo);
    }
    if (normalizedTo.startsWith(`${normalizedFrom}/`)) {
      throw createStorageError("E_FS_PATH", "Cannot move a path inside itself");
    }

    const sourceParentInfo = this.getParent(normalizedFrom, false);
    const destinationParentInfo = this.getParent(normalizedTo, false);

    const sourceNode = sourceParentInfo.parent.entries.get(sourceParentInfo.entryName);
    if (!sourceNode) {
      throw createStorageError("E_FS_NOT_FOUND", `Path not found: ${normalizedFrom}`);
    }

    if (destinationParentInfo.parent.entries.has(destinationParentInfo.entryName)) {
      throw createStorageError("E_FS_EXISTS", `Destination already exists: ${normalizedTo}`);
    }

    const timestamp = this.now();
    sourceParentInfo.parent.entries.delete(sourceParentInfo.entryName);
    sourceParentInfo.parent.mtime = timestamp;

    sourceNode.mtime = timestamp;
    destinationParentInfo.parent.entries.set(destinationParentInfo.entryName, sourceNode);
    destinationParentInfo.parent.mtime = timestamp;

    return this.describeNode(normalizedTo, sourceNode);
  }

  delete(pathValue, { recursive = false } = {}) {
    const normalizedPath = normalizeAbsolutePath(pathValue);
    if (normalizedPath === "/") {
      if (!recursive) {
        throw createStorageError("E_FS_NOT_EMPTY", "Refusing to delete root without recursive=true");
      }
      this.root.entries.clear();
      this.root.mtime = this.now();
      return {
        path: "/",
        deleted: true,
      };
    }

    const parentInfo = this.getParent(normalizedPath, false);
    const node = parentInfo.parent.entries.get(parentInfo.entryName);
    if (!node) {
      throw createStorageError("E_FS_NOT_FOUND", `Path not found: ${normalizedPath}`);
    }
    if (node.type === "dir" && node.entries.size > 0 && !recursive) {
      throw createStorageError("E_FS_NOT_EMPTY", `Directory is not empty: ${normalizedPath}`);
    }

    parentInfo.parent.entries.delete(parentInfo.entryName);
    parentInfo.parent.mtime = this.now();
    return {
      path: normalizedPath,
      deleted: true,
    };
  }

  clear() {
    this.root.entries.clear();
    this.root.mtime = this.now();
  }

  exportFiles() {
    const files = [];
    const visit = (pathValue, node) => {
      if (node.type === "file") {
        files.push({
          path: pathValue,
          ctime: node.ctime,
          mtime: node.mtime,
          size: node.bytes.byteLength,
          dataBase64: bytesToBase64(node.bytes),
        });
        return;
      }
      for (const [entryName, child] of node.entries.entries()) {
        visit(pathJoin(pathValue, entryName), child);
      }
    };

    for (const [entryName, child] of this.root.entries.entries()) {
      visit(`/${entryName}`, child);
    }

    files.sort((left, right) => left.path.localeCompare(right.path));
    return files;
  }

  replaceWithFiles(fileEntries) {
    const nextTree = new MemoryTreeFs(this.now);
    for (const entry of fileEntries) {
      const normalizedPath = normalizeAbsolutePath(entry.path, "import file path");
      if (normalizedPath === "/") {
        throw createStorageError("E_STORAGE_IMPORT", "Import file path cannot be root");
      }
      const stat = nextTree.write(normalizedPath, entry.bytes, {
        createParents: true,
      });
      const node = nextTree.getNode(stat.path);
      if (node && node.type === "file") {
        if (typeof entry.ctime === "string") {
          node.ctime = entry.ctime;
        }
        if (typeof entry.mtime === "string") {
          node.mtime = entry.mtime;
        }
      }
    }
    this.root = nextTree.root;
  }
}

class SnapshotMount {
  constructor({
    mountName,
    mountPoint,
    backend,
    immutable = false,
    ephemeral = false,
    now,
    store = null,
  }) {
    this.mountName = mountName;
    this.mountPoint = mountPoint;
    this.backend = backend;
    this.immutable = immutable;
    this.ephemeral = ephemeral;
    this.now = now;
    this.store = store;
    this.tree = new MemoryTreeFs(now);
    this.initialized = false;
    this.lastError = null;
    this.lastWriteAt = null;
  }

  async init() {
    if (this.initialized) {
      return;
    }

    if (!this.store) {
      this.initialized = true;
      return;
    }

    try {
      const snapshot = await this.store.load();
      if (snapshot) {
        this.tree.loadSnapshot(snapshot);
      }
      this.initialized = true;
      this.lastError = null;
    } catch (error) {
      this.lastError = normalizeDetails(error);
      throw createStorageError(
        "E_STORAGE_BACKEND",
        `Failed to initialize ${this.mountPoint} storage`,
        this.lastError,
      );
    }
  }

  describe() {
    return {
      mount: this.mountPoint,
      backend: this.backend,
      immutable: this.immutable,
      ephemeral: this.ephemeral,
      status: this.lastError ? "degraded" : "healthy",
      error: this.lastError,
      lastWriteAt: this.lastWriteAt,
    };
  }

  assertWritable(operationName) {
    if (this.immutable) {
      throw createStorageError("E_FS_IMMUTABLE", `${operationName} denied: mount ${this.mountPoint} is immutable`);
    }
  }

  async persistIfNeeded(nextTree = this.tree) {
    if (!this.store) {
      this.lastWriteAt = this.now();
      return;
    }

    try {
      await this.store.save(nextTree.toSnapshot());
      this.lastError = null;
      this.lastWriteAt = this.now();
    } catch (error) {
      this.lastError = normalizeDetails(error);
      throw createStorageError(
        "E_STORAGE_BACKEND",
        `Failed to persist changes for mount ${this.mountPoint}`,
        this.lastError,
      );
    }
  }

  async open(relativePath, options = {}) {
    await this.init();
    if (Boolean(options.create)) {
      this.assertWritable("open(create)");
    }
    const result = this.tree.open(relativePath, options);
    if (result.created) {
      await this.persistIfNeeded();
    }
    return result;
  }

  async stat(relativePath) {
    await this.init();
    return this.tree.stat(relativePath);
  }

  async list(relativePath) {
    await this.init();
    return this.tree.list(relativePath);
  }

  async read(relativePath) {
    await this.init();
    return this.tree.read(relativePath);
  }

  async write(relativePath, bytes, options = {}) {
    await this.init();
    this.assertWritable("write");
    const result = this.tree.write(relativePath, bytes, options);
    await this.persistIfNeeded();
    return result;
  }

  async rename(fromRelativePath, toRelativePath) {
    await this.init();
    this.assertWritable("rename");
    const result = this.tree.rename(fromRelativePath, toRelativePath);
    await this.persistIfNeeded();
    return result;
  }

  async delete(relativePath, options = {}) {
    await this.init();
    this.assertWritable("delete");
    const result = this.tree.delete(relativePath, options);
    await this.persistIfNeeded();
    return result;
  }

  async exportFiles() {
    await this.init();
    return this.tree.exportFiles();
  }

  async replaceFiles(fileEntries) {
    await this.init();
    this.assertWritable("import");

    const nextTree = this.tree.clone();
    nextTree.clear();
    nextTree.replaceWithFiles(fileEntries);
    await this.persistIfNeeded(nextTree);
    this.tree = nextTree;
  }

  async clear() {
    await this.init();
    this.assertWritable("clear");

    const nextTree = this.tree.clone();
    nextTree.clear();
    await this.persistIfNeeded(nextTree);
    this.tree = nextTree;
  }
}

class InMemorySnapshotStore {
  constructor({ namespace, key }) {
    this.namespace = namespace;
    this.key = key;
  }

  namespaceMap() {
    let store = MEMORY_NAMESPACE_STATE.get(this.namespace);
    if (!store) {
      store = new Map();
      MEMORY_NAMESPACE_STATE.set(this.namespace, store);
    }
    return store;
  }

  async load() {
    const store = this.namespaceMap();
    const value = store.get(this.key);
    if (!value) {
      return null;
    }
    return cloneSnapshot(value);
  }

  async save(snapshot) {
    const store = this.namespaceMap();
    store.set(this.key, cloneSnapshot(snapshot));
  }
}

class OpfsSnapshotStore {
  constructor({ host, namespace, key }) {
    this.host = host;
    this.namespace = namespace;
    this.key = key;
  }

  static isSupported(host) {
    return Boolean(host?.navigator?.storage && typeof host.navigator.storage.getDirectory === "function");
  }

  async getNamespaceDirectory() {
    if (!OpfsSnapshotStore.isSupported(this.host)) {
      throw createStorageError("E_STORAGE_BACKEND", "OPFS API is not available in this environment");
    }

    const rootDirectory = await this.host.navigator.storage.getDirectory();
    return rootDirectory.getDirectoryHandle(this.namespace, { create: true });
  }

  async load() {
    try {
      const namespaceDirectory = await this.getNamespaceDirectory();
      const fileHandle = await namespaceDirectory.getFileHandle(`${this.key}.json`);
      const file = await fileHandle.getFile();
      const raw = await file.text();
      if (!raw) {
        return null;
      }
      return JSON.parse(raw);
    } catch (error) {
      if (isNotFoundError(error)) {
        return null;
      }
      throw createStorageError("E_STORAGE_BACKEND", "Failed to read OPFS snapshot", normalizeDetails(error));
    }
  }

  async save(snapshot) {
    try {
      const namespaceDirectory = await this.getNamespaceDirectory();
      const fileHandle = await namespaceDirectory.getFileHandle(`${this.key}.json`, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(JSON.stringify(snapshot));
      await writable.close();
    } catch (error) {
      throw createStorageError("E_STORAGE_BACKEND", "Failed to write OPFS snapshot", normalizeDetails(error));
    }
  }
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? createStorageError("E_STORAGE_BACKEND", "IndexedDB request failed"));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? createStorageError("E_STORAGE_BACKEND", "IndexedDB transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? createStorageError("E_STORAGE_BACKEND", "IndexedDB transaction aborted"));
  });
}

class IndexedDbSnapshotStore {
  constructor({ host, databaseName, storeName, key }) {
    this.host = host;
    this.databaseName = databaseName;
    this.storeName = storeName;
    this.key = key;
    this.databasePromise = null;
  }

  static isSupported(host) {
    return Boolean(host?.indexedDB && typeof host.indexedDB.open === "function");
  }

  async openDatabase() {
    if (this.databasePromise) {
      return this.databasePromise;
    }

    if (!IndexedDbSnapshotStore.isSupported(this.host)) {
      throw createStorageError("E_STORAGE_BACKEND", "IndexedDB API is not available in this environment");
    }

    this.databasePromise = new Promise((resolve, reject) => {
      const request = this.host.indexedDB.open(this.databaseName, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(this.storeName)) {
          database.createObjectStore(this.storeName, { keyPath: "key" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? createStorageError("E_STORAGE_BACKEND", "Unable to open IndexedDB database"));
    });

    return this.databasePromise;
  }

  async load() {
    try {
      const database = await this.openDatabase();
      const transaction = database.transaction(this.storeName, "readonly");
      const store = transaction.objectStore(this.storeName);
      const request = store.get(this.key);
      const record = await requestToPromise(request);
      await transactionDone(transaction);
      if (!record) {
        return null;
      }
      return cloneSnapshot(record.snapshot);
    } catch (error) {
      throw createStorageError("E_STORAGE_BACKEND", "Failed to read IndexedDB snapshot", normalizeDetails(error));
    }
  }

  async save(snapshot) {
    try {
      const database = await this.openDatabase();
      const transaction = database.transaction(this.storeName, "readwrite");
      const store = transaction.objectStore(this.storeName);
      store.put({
        key: this.key,
        snapshot: cloneSnapshot(snapshot),
      });
      await transactionDone(transaction);
    } catch (error) {
      throw createStorageError("E_STORAGE_BACKEND", "Failed to write IndexedDB snapshot", normalizeDetails(error));
    }
  }
}

function createDefaultBackendFactories(host, namespace) {
  return {
    opfs: {
      name: "opfs",
      supported: () => OpfsSnapshotStore.isSupported(host),
      createStore: async (mountName) =>
        new OpfsSnapshotStore({
          host,
          namespace,
          key: mountName,
        }),
    },
    idb: {
      name: "idb",
      supported: () => IndexedDbSnapshotStore.isSupported(host),
      createStore: async (mountName) =>
        new IndexedDbSnapshotStore({
          host,
          databaseName: `${namespace}-idb`,
          storeName: "snapshots",
          key: mountName,
        }),
    },
    memory: {
      name: "memory",
      supported: () => true,
      createStore: async (mountName) =>
        new InMemorySnapshotStore({
          namespace: `${namespace}-memory`,
          key: mountName,
        }),
    },
  };
}

async function sha256Hex(textValue) {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi || !cryptoApi.subtle) {
    throw createStorageError("E_STORAGE_EXPORT", "crypto.subtle is required for export/import checksums");
  }

  const bytes = TEXT_ENCODER.encode(textValue);
  const digestBuffer = await cryptoApi.subtle.digest("SHA-256", bytes);
  const digestBytes = new Uint8Array(digestBuffer);
  return Array.from(digestBytes)
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

export class StorageController {
  constructor({
    host = globalThis,
    now = () => new Date().toISOString(),
    namespace = "web-kernel-storage",
    onLog = null,
    backendFactories = null,
  } = {}) {
    this.host = host;
    this.now = now;
    this.namespace = namespace;
    this.onLog = typeof onLog === "function" ? onLog : () => {};

    const factories = backendFactories ?? createDefaultBackendFactories(this.host, this.namespace);
    this.opfsBackend = factories.opfs ?? null;
    this.idbBackend = factories.idb ?? null;
    this.memoryBackend = factories.memory;

    this.initPromise = null;
    this.initialized = false;
    this.selectedBackend = "memory";
    this.backendFallback = null;
    this.mounts = new Map();
    this.packageIndex = createEmptyPackageIndex(this.now);

    this.persistenceAttempted = false;
    this.persistenceStatus = {
      status: "pending",
      timestamp: null,
      details: null,
    };
  }

  async initialize() {
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = this.initializeInternal();
    return this.initPromise;
  }

  async initializeInternal() {
    const tmpMount = new SnapshotMount({
      mountName: "tmp",
      mountPoint: "/tmp",
      backend: "memfs",
      immutable: false,
      ephemeral: true,
      now: this.now,
      store: null,
    });
    await tmpMount.init();

    const attemptErrors = [];
    let selected = null;
    for (const candidate of [this.opfsBackend, this.idbBackend]) {
      if (!candidate || typeof candidate.supported !== "function" || !candidate.supported()) {
        continue;
      }

      try {
        const pkgStore = await candidate.createStore("pkg");
        const dataStore = await candidate.createStore("data");
        selected = {
          backend: candidate.name,
          pkgStore,
          dataStore,
        };
        break;
      } catch (error) {
        attemptErrors.push({
          backend: candidate.name,
          error: normalizeDetails(error),
        });
      }
    }

    if (!selected) {
      selected = {
        backend: this.memoryBackend.name,
        pkgStore: await this.memoryBackend.createStore("pkg"),
        dataStore: await this.memoryBackend.createStore("data"),
      };
    }

    this.selectedBackend = selected.backend;
    this.backendFallback = attemptErrors.length > 0 ? attemptErrors : null;

    const pkgMount = new SnapshotMount({
      mountName: "pkg",
      mountPoint: "/pkg",
      backend: this.selectedBackend,
      immutable: true,
      ephemeral: false,
      now: this.now,
      store: selected.pkgStore,
    });
    const dataMount = new SnapshotMount({
      mountName: "data",
      mountPoint: "/data",
      backend: this.selectedBackend,
      immutable: false,
      ephemeral: false,
      now: this.now,
      store: selected.dataStore,
    });

    await pkgMount.init();
    await dataMount.init();

    this.packageIndex = await this.loadPackageIndex(pkgMount);

    this.mounts.set("tmp", tmpMount);
    this.mounts.set("pkg", pkgMount);
    this.mounts.set("data", dataMount);
    this.initialized = true;

    const state = this.getState();
    this.onLog({
      event: "storage.mounts.ready",
      state,
    });
    return state;
  }

  async loadPackageIndex(pkgMount) {
    const emptyIndex = createEmptyPackageIndex(this.now);
    try {
      const result = await pkgMount.read(PACKAGE_INDEX_PATH);
      const raw = decodeBytesData(result.bytes, "utf8");
      const parsed = JSON.parse(raw);
      return normalizePackageIndexSnapshot(parsed, this.now);
    } catch (error) {
      const code = typeof error?.code === "string" ? error.code : null;
      if (code !== "E_FS_NOT_FOUND") {
        this.onLog({
          event: "storage.packages.index.load.error",
          error: normalizeDetails(error),
        });
      }
      return emptyIndex;
    }
  }

  describePackageState() {
    const artifacts = Object.values(this.packageIndex.artifacts ?? {})
      .sort((left, right) => left.key.localeCompare(right.key))
      .map((artifact) => ({
        ...artifact,
        path: artifact.path.startsWith("/pkg") ? artifact.path : `/pkg${artifact.path}`,
      }));
    const installs = Object.values(this.packageIndex.installs ?? {})
      .sort((left, right) => left.key.localeCompare(right.key))
      .map((install) => ({
        ...install,
        manifestPath: install.manifestPath.startsWith("/pkg") ? install.manifestPath : `/pkg${install.manifestPath}`,
        modulePath: install.modulePath.startsWith("/pkg") ? install.modulePath : `/pkg${install.modulePath}`,
      }));
    return {
      schema: PACKAGE_INDEX_SCHEMA,
      version: PACKAGE_INDEX_VERSION,
      updatedAt: this.packageIndex.updatedAt,
      artifactCount: artifacts.length,
      installCount: installs.length,
      artifacts,
      installs,
    };
  }

  getState() {
    const mounts = {};
    for (const [mountName, mount] of this.mounts.entries()) {
      mounts[mountName] = mount.describe();
    }

    return {
      backend: this.selectedBackend,
      fallback: this.backendFallback,
      mounts,
      packages: this.describePackageState(),
      persistence: {
        ...this.persistenceStatus,
      },
    };
  }

  async ensureReady() {
    await this.initialize();
  }

  resolveMount(pathValue, fieldName = "path") {
    const absolutePath = normalizeAbsolutePath(pathValue, fieldName);
    if (absolutePath === "/") {
      return {
        absolutePath: "/",
        mountName: null,
        relativePath: "/",
      };
    }

    const table = [
      ["tmp", "/tmp"],
      ["pkg", "/pkg"],
      ["data", "/data"],
    ];

    for (const [mountName, mountPoint] of table) {
      if (absolutePath === mountPoint || absolutePath.startsWith(`${mountPoint}/`)) {
        const suffix = absolutePath.slice(mountPoint.length);
        const relativePath = suffix.length === 0 ? "/" : suffix;
        return {
          absolutePath,
          mountName,
          mountPoint,
          relativePath,
        };
      }
    }

    throw createStorageError("E_FS_PATH", `Unsupported mount path: ${absolutePath}`);
  }

  ensureMount(pathValue, fieldName = "path") {
    const resolved = this.resolveMount(pathValue, fieldName);
    if (!resolved.mountName) {
      throw createStorageError("E_FS_PATH", `${fieldName} must reference /tmp, /pkg, or /data`);
    }
    const mount = this.mounts.get(resolved.mountName);
    if (!mount) {
      throw createStorageError("E_STORAGE", `Mount is not initialized: ${resolved.mountName}`);
    }
    return { resolved, mount };
  }

  describeRoot() {
    const entries = Array.from(this.mounts.entries())
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, mount]) => ({
        name,
        path: mount.mountPoint,
        type: "dir",
        backend: mount.backend,
        immutable: mount.immutable,
        ephemeral: mount.ephemeral,
      }));

    return {
      path: "/",
      type: "dir",
      size: entries.length,
      entries,
    };
  }

  async fsOpen(pathValue, options = {}) {
    await this.ensureReady();
    const { resolved, mount } = this.ensureMount(pathValue, "kernel.fs.open path");
    const type = options.type === "dir" ? "dir" : "file";
    const result = await mount.open(resolved.relativePath, {
      create: Boolean(options.create),
      type,
    });
    return {
      ...result,
      path: resolved.absolutePath,
      mount: resolved.mountName,
      backend: mount.backend,
      immutable: mount.immutable,
    };
  }

  async fsRead(pathValue) {
    await this.ensureReady();
    const { resolved, mount } = this.ensureMount(pathValue, "kernel.fs.read path");
    const result = await mount.read(resolved.relativePath);
    return {
      ...result,
      path: resolved.absolutePath,
      mount: resolved.mountName,
      backend: mount.backend,
      immutable: mount.immutable,
    };
  }

  async fsWrite(pathValue, bytes, options = {}) {
    await this.ensureReady();
    const { resolved, mount } = this.ensureMount(pathValue, "kernel.fs.write path");
    const result = await mount.write(resolved.relativePath, bytes, options);
    return {
      ...result,
      path: resolved.absolutePath,
      mount: resolved.mountName,
      backend: mount.backend,
      immutable: mount.immutable,
    };
  }

  async fsList(pathValue) {
    await this.ensureReady();
    const resolved = this.resolveMount(pathValue, "kernel.fs.list path");
    if (!resolved.mountName) {
      return this.describeRoot();
    }

    const mount = this.mounts.get(resolved.mountName);
    if (!mount) {
      throw createStorageError("E_STORAGE", `Mount is not initialized: ${resolved.mountName}`);
    }

    const entries = await mount.list(resolved.relativePath);
    return {
      path: resolved.absolutePath,
      mount: resolved.mountName,
      backend: mount.backend,
      immutable: mount.immutable,
      entries: entries.map((entry) => {
        const suffix = entry.path === "/" ? "" : entry.path;
        return {
          ...entry,
          path: resolved.mountPoint + suffix,
        };
      }),
    };
  }

  async fsRename(fromPath, toPath) {
    await this.ensureReady();
    const fromResolved = this.resolveMount(fromPath, "kernel.fs.rename from");
    const toResolved = this.resolveMount(toPath, "kernel.fs.rename to");
    if (!fromResolved.mountName || !toResolved.mountName) {
      throw createStorageError("E_FS_PATH", "kernel.fs.rename requires mount-scoped paths");
    }
    if (fromResolved.mountName !== toResolved.mountName) {
      throw createStorageError("E_FS_CROSS_MOUNT", "kernel.fs.rename cannot move paths across mounts");
    }

    const mount = this.mounts.get(fromResolved.mountName);
    if (!mount) {
      throw createStorageError("E_STORAGE", `Mount is not initialized: ${fromResolved.mountName}`);
    }

    const result = await mount.rename(fromResolved.relativePath, toResolved.relativePath);
    return {
      ...result,
      from: fromResolved.absolutePath,
      to: toResolved.absolutePath,
      mount: fromResolved.mountName,
      backend: mount.backend,
      immutable: mount.immutable,
    };
  }

  async fsStat(pathValue) {
    await this.ensureReady();
    const resolved = this.resolveMount(pathValue, "kernel.fs.stat path");
    if (!resolved.mountName) {
      return this.describeRoot();
    }

    const mount = this.mounts.get(resolved.mountName);
    if (!mount) {
      throw createStorageError("E_STORAGE", `Mount is not initialized: ${resolved.mountName}`);
    }

    const result = await mount.stat(resolved.relativePath);
    return {
      ...result,
      path: resolved.absolutePath,
      mount: resolved.mountName,
      backend: mount.backend,
      immutable: mount.immutable,
    };
  }

  async fsDelete(pathValue, options = {}) {
    await this.ensureReady();
    const { resolved, mount } = this.ensureMount(pathValue, "kernel.fs.delete path");
    const recursive = Boolean(options.recursive);
    const result = await mount.delete(resolved.relativePath, { recursive });
    return {
      ...result,
      path: resolved.absolutePath,
      mount: resolved.mountName,
      backend: mount.backend,
      immutable: mount.immutable,
    };
  }

  async listPackageInstalls() {
    await this.ensureReady();
    return this.describePackageState();
  }

  async getInstalledPackage(channelValue, appIdValue) {
    await this.ensureReady();
    const channel = ensureNonEmptyString(channelValue, "channel", "E_PACKAGE");
    const appId = ensureNonEmptyString(appIdValue, "appId", "E_PACKAGE");
    const key = packageInstallKey(channel, appId);
    const record = this.packageIndex.installs[key];
    return record ? cloneSnapshot(record) : null;
  }

  async readPackageArtifact({ kind: kindValue, digest: digestValue }) {
    await this.ensureReady();
    const kind = ensureArtifactKind(kindValue, "artifact kind", "E_PACKAGE");
    const digest = ensureSha256DigestHex(digestValue, "artifact digest", "E_PACKAGE");
    const path = packageArtifactPath(kind, digest);
    const pkgMount = this.mounts.get("pkg");
    if (!pkgMount) {
      throw createStorageError("E_STORAGE", "Package mount is unavailable");
    }
    const result = await pkgMount.read(path);
    return {
      kind,
      digest,
      path: `/pkg${path}`,
      size: result.size,
      ctime: result.ctime,
      mtime: result.mtime,
      bytes: result.bytes,
    };
  }

  async installPackageArtifacts(payload) {
    await this.ensureReady();
    if (!isPlainObject(payload)) {
      throw createStorageError("E_PACKAGE", "Package install payload must be an object");
    }

    const channel = ensureNonEmptyString(payload.channel, "channel", "E_PACKAGE");
    const appId = ensureNonEmptyString(payload.appId, "appId", "E_PACKAGE");
    const pointerUrl = payload.pointerUrl === null ? null : payload.pointerUrl;
    const manifestUrl = payload.manifestUrl === null ? null : payload.manifestUrl;
    const moduleUrl = payload.moduleUrl === null ? null : payload.moduleUrl;
    const artifactsRaw = payload.artifacts;
    if (!Array.isArray(artifactsRaw) || artifactsRaw.length === 0) {
      throw createStorageError("E_PACKAGE", "Package install artifacts must be a non-empty array");
    }

    const artifacts = [];
    const seenArtifactKeys = new Set();
    for (const artifact of artifactsRaw) {
      if (!isPlainObject(artifact)) {
        throw createStorageError("E_PACKAGE", "Package artifact entries must be objects");
      }
      const kind = ensureArtifactKind(artifact.kind, "artifact kind", "E_PACKAGE");
      const digest = ensureSha256DigestHex(artifact.digest, "artifact digest", "E_PACKAGE");
      const artifactKey = `${kind}:${digest}`;
      if (seenArtifactKeys.has(artifactKey)) {
        throw createStorageError("E_PACKAGE", `Duplicate package artifact entry: ${artifactKey}`);
      }
      seenArtifactKeys.add(artifactKey);
      const bytes = ensureUint8Array(artifact.bytes, "artifact bytes");
      let signature = null;
      if (artifact.signature !== undefined && artifact.signature !== null) {
        signature = normalizeStoredSignature(artifact.signature);
        if (!signature) {
          throw createStorageError("E_PACKAGE", `Package artifact signature is invalid: ${artifactKey}`);
        }
      }
      artifacts.push({
        kind,
        digest,
        bytes,
        path: packageArtifactPath(kind, digest),
        sourceUrl:
          typeof artifact.sourceUrl === "string" && artifact.sourceUrl.length > 0 ? artifact.sourceUrl : null,
        signature,
      });
    }

    const manifestArtifact = artifacts.find((artifact) => artifact.kind === "manifest");
    const moduleArtifact = artifacts.find((artifact) => artifact.kind === "module");
    if (!manifestArtifact || !moduleArtifact) {
      throw createStorageError("E_PACKAGE", "Package install requires both manifest and module artifacts");
    }

    const installKey = packageInstallKey(channel, appId);
    const existingInstall = this.packageIndex.installs[installKey] ?? null;
    const existingSignaturesMatch =
      signaturesEqual(existingInstall?.manifestSignature ?? null, manifestArtifact.signature ?? null) &&
      signaturesEqual(existingInstall?.moduleSignature ?? null, moduleArtifact.signature ?? null);
    const installHasRequiredDigests =
      existingInstall &&
      existingInstall.manifestDigest === manifestArtifact.digest &&
      existingInstall.moduleDigest === moduleArtifact.digest &&
      existingSignaturesMatch;
    if (installHasRequiredDigests) {
      const pkgMount = this.mounts.get("pkg");
      if (!pkgMount) {
        throw createStorageError("E_STORAGE", "Package mount is unavailable");
      }
      const hasAllArtifacts = artifacts.every((artifact) => {
        const node = pkgMount.tree.getNode(artifact.path);
        return Boolean(node) && node.type === "file";
      });
      if (hasAllArtifacts) {
        return {
          install: cloneSnapshot(existingInstall),
          artifacts: artifacts.map((artifact) => ({
            kind: artifact.kind,
            digest: artifact.digest,
            path: `/pkg${artifact.path}`,
            size: artifact.bytes.byteLength,
            reused: true,
            sourceUrl: artifact.sourceUrl,
            signature: cloneSnapshot(artifact.signature),
          })),
          reusedAll: true,
          persisted: false,
        };
      }
    }

    const pkgMount = this.mounts.get("pkg");
    if (!pkgMount) {
      throw createStorageError("E_STORAGE", "Package mount is unavailable");
    }
    await pkgMount.init();

    const nextTree = pkgMount.tree.clone();
    const nextIndex = normalizePackageIndexSnapshot(this.packageIndex, this.now);
    const timestamp = this.now();
    const artifactResults = [];
    let totalSize = 0;
    let changed = false;

    for (const artifact of artifacts) {
      totalSize += artifact.bytes.byteLength;
      const existingNode = nextTree.getNode(artifact.path);
      let reused = false;
      if (existingNode) {
        if (existingNode.type !== "file") {
          throw createStorageError("E_PACKAGE", `Package artifact path is not a file: /pkg${artifact.path}`);
        }
        reused = true;
      } else {
        nextTree.write(artifact.path, artifact.bytes, {
          createParents: true,
        });
        changed = true;
      }

      const indexKey = `${artifact.kind}:${artifact.digest}`;
      const existingArtifactEntry = nextIndex.artifacts[indexKey];
      if (!existingArtifactEntry) {
        nextIndex.artifacts[indexKey] = {
          key: indexKey,
          kind: artifact.kind,
          digest: artifact.digest,
          path: artifact.path,
          size: artifact.bytes.byteLength,
          installedAt: timestamp,
          sourceUrl: artifact.sourceUrl,
          signature: cloneSnapshot(artifact.signature),
        };
        changed = true;
      } else if (
        existingArtifactEntry.size !== artifact.bytes.byteLength ||
        existingArtifactEntry.sourceUrl !== artifact.sourceUrl ||
        !signaturesEqual(existingArtifactEntry.signature, artifact.signature)
      ) {
        nextIndex.artifacts[indexKey] = {
          ...existingArtifactEntry,
          size: artifact.bytes.byteLength,
          sourceUrl: artifact.sourceUrl,
          signature: cloneSnapshot(artifact.signature),
        };
        changed = true;
      }

      artifactResults.push({
        kind: artifact.kind,
        digest: artifact.digest,
        path: `/pkg${artifact.path}`,
        size: artifact.bytes.byteLength,
        reused,
        sourceUrl: artifact.sourceUrl,
        signature: cloneSnapshot(artifact.signature),
      });
    }

    const previousInstall = nextIndex.installs[installKey] ?? null;
    const nextInstall = {
      key: installKey,
      channel,
      appId,
      manifestDigest: manifestArtifact.digest,
      moduleDigest: moduleArtifact.digest,
      manifestPath: packageArtifactPath("manifest", manifestArtifact.digest),
      modulePath: packageArtifactPath("module", moduleArtifact.digest),
      pointerUrl: typeof pointerUrl === "string" && pointerUrl.length > 0 ? pointerUrl : null,
      manifestUrl: typeof manifestUrl === "string" && manifestUrl.length > 0 ? manifestUrl : null,
      moduleUrl: typeof moduleUrl === "string" && moduleUrl.length > 0 ? moduleUrl : null,
      manifestSignature: cloneSnapshot(manifestArtifact.signature),
      moduleSignature: cloneSnapshot(moduleArtifact.signature),
      installedAt: previousInstall?.installedAt ?? timestamp,
      totalSize,
    };

    const installChanged =
      !previousInstall ||
      previousInstall.manifestDigest !== nextInstall.manifestDigest ||
      previousInstall.moduleDigest !== nextInstall.moduleDigest ||
      previousInstall.pointerUrl !== nextInstall.pointerUrl ||
      previousInstall.manifestUrl !== nextInstall.manifestUrl ||
      previousInstall.moduleUrl !== nextInstall.moduleUrl ||
      !signaturesEqual(previousInstall.manifestSignature, nextInstall.manifestSignature) ||
      !signaturesEqual(previousInstall.moduleSignature, nextInstall.moduleSignature) ||
      previousInstall.totalSize !== nextInstall.totalSize;
    if (installChanged) {
      nextInstall.installedAt = timestamp;
      nextIndex.installs[installKey] = nextInstall;
      changed = true;
    }

    if (changed) {
      nextIndex.updatedAt = timestamp;
      nextTree.write(PACKAGE_INDEX_PATH, encodeStringData(JSON.stringify(nextIndex, null, 2), "utf8"), {
        createParents: true,
      });
      await pkgMount.persistIfNeeded(nextTree);
      pkgMount.tree = nextTree;
      this.packageIndex = nextIndex;
    }

    const installRecord = installChanged ? nextInstall : previousInstall ?? nextInstall;
    return {
      install: cloneSnapshot(installRecord),
      artifacts: artifactResults,
      reusedAll: artifactResults.every((artifact) => artifact.reused),
      persisted: changed,
    };
  }

  async requestPersistentStorage() {
    if (this.persistenceAttempted) {
      return this.persistenceStatus;
    }

    this.persistenceAttempted = true;
    const timestamp = this.now();
    const persistMethod = this.host?.navigator?.storage?.persist;
    if (typeof persistMethod !== "function") {
      this.persistenceStatus = {
        status: "unsupported",
        timestamp,
        details: "navigator.storage.persist is unavailable",
      };
      this.onLog({
        event: "storage.persistence",
        persistence: this.persistenceStatus,
      });
      return this.persistenceStatus;
    }

    try {
      const granted = await persistMethod.call(this.host.navigator.storage);
      this.persistenceStatus = {
        status: granted ? "granted" : "denied",
        timestamp,
        details: null,
      };
    } catch (error) {
      this.persistenceStatus = {
        status: "error",
        timestamp,
        details: normalizeDetails(error),
      };
    }

    this.onLog({
      event: "storage.persistence",
      persistence: this.persistenceStatus,
    });
    return this.persistenceStatus;
  }

  async exportDataBundle() {
    await this.ensureReady();
    const dataMount = this.mounts.get("data");
    if (!dataMount) {
      throw createStorageError("E_STORAGE_EXPORT", "Data mount is unavailable");
    }

    const files = await dataMount.exportFiles();
    const baseBundle = {
      schema: STORAGE_EXPORT_SCHEMA,
      version: STORAGE_EXPORT_VERSION,
      createdAt: this.now(),
      metadata: {
        backend: this.selectedBackend,
        persistence: { ...this.persistenceStatus },
      },
      data: {
        files,
      },
    };
    const checksum = await sha256Hex(JSON.stringify(baseBundle));
    return {
      ...baseBundle,
      checksum: `sha256:${checksum}`,
    };
  }

  async importDataBundle(bundleValue) {
    await this.ensureReady();
    const bundle = isPlainObject(bundleValue) ? bundleValue : null;
    if (!bundle) {
      throw createStorageError("E_STORAGE_IMPORT", "Import bundle must be an object");
    }
    if (bundle.schema !== STORAGE_EXPORT_SCHEMA) {
      throw createStorageError("E_STORAGE_IMPORT", `Unsupported bundle schema: ${String(bundle.schema)}`);
    }
    if (bundle.version !== STORAGE_EXPORT_VERSION) {
      throw createStorageError("E_STORAGE_IMPORT", `Unsupported bundle version: ${String(bundle.version)}`);
    }

    const checksum = bundle.checksum;
    if (typeof checksum !== "string" || !checksum.startsWith("sha256:")) {
      throw createStorageError("E_STORAGE_IMPORT", "Import bundle checksum is missing or invalid");
    }

    const expected = checksum.slice("sha256:".length);
    const clone = cloneSnapshot(bundle);
    delete clone.checksum;
    const actual = await sha256Hex(JSON.stringify(clone));
    if (expected !== actual) {
      throw createStorageError("E_STORAGE_IMPORT", "Import checksum mismatch");
    }

    const fileList = bundle.data?.files;
    if (!Array.isArray(fileList)) {
      throw createStorageError("E_STORAGE_IMPORT", "Import bundle data.files must be an array");
    }

    const seenPaths = new Set();
    const normalizedEntries = [];
    for (const item of fileList) {
      if (!isPlainObject(item)) {
        throw createStorageError("E_STORAGE_IMPORT", "Import file entries must be objects");
      }
      const pathValue = normalizeAbsolutePath(item.path, "import file path");
      if (pathValue === "/") {
        throw createStorageError("E_STORAGE_IMPORT", "Import file path cannot be root");
      }
      if (seenPaths.has(pathValue)) {
        throw createStorageError("E_STORAGE_IMPORT", `Duplicate import file path: ${pathValue}`);
      }
      seenPaths.add(pathValue);

      const dataBase64 = ensureNonEmptyString(item.dataBase64, "import file dataBase64", "E_STORAGE_IMPORT");
      normalizedEntries.push({
        path: pathValue,
        bytes: base64ToBytes(dataBase64),
        ctime: typeof item.ctime === "string" ? item.ctime : null,
        mtime: typeof item.mtime === "string" ? item.mtime : null,
      });
    }

    const dataMount = this.mounts.get("data");
    if (!dataMount) {
      throw createStorageError("E_STORAGE_IMPORT", "Data mount is unavailable");
    }
    await dataMount.replaceFiles(normalizedEntries);

    const importedAt = this.now();
    this.onLog({
      event: "storage.data.import",
      importedFileCount: normalizedEntries.length,
      importedAt,
    });

    return {
      importedFileCount: normalizedEntries.length,
      checksumVerified: true,
      importedAt,
    };
  }
}
