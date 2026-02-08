const META_READ_INDEX = 0;
const META_WRITE_INDEX = 1;
const META_SIGNAL_INDEX = 2;
const META_LENGTH = 3;
const FRAME_LENGTH_BYTES = 4;

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export const SHARED_IPC_SCHEMA = "web-kernel.shared-ipc.v1";
export const DEFAULT_SHARED_IPC_CAPACITY = 256 * 1024;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function ensureSharedArrayBuffer(value, fieldName) {
  if (typeof SharedArrayBuffer !== "function" || !(value instanceof SharedArrayBuffer)) {
    throw new TypeError(`${fieldName} must be a SharedArrayBuffer`);
  }
  return value;
}

function ensureCapacity(capacityBytes) {
  if (!Number.isInteger(capacityBytes) || capacityBytes < 1024) {
    throw new TypeError("capacityBytes must be an integer >= 1024");
  }
  return capacityBytes;
}

function readFrameLength(data, index) {
  const b0 = data[index];
  const b1 = data[(index + 1) % data.length];
  const b2 = data[(index + 2) % data.length];
  const b3 = data[(index + 3) % data.length];
  return b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
}

function writeFrameLength(data, index, value) {
  data[index] = value & 0xff;
  data[(index + 1) % data.length] = (value >>> 8) & 0xff;
  data[(index + 2) % data.length] = (value >>> 16) & 0xff;
  data[(index + 3) % data.length] = (value >>> 24) & 0xff;
}

function advanceIndex(index, delta, capacity) {
  return (index + delta) % capacity;
}

function hasBinaryLikeValue(value, seen = new Set()) {
  if (value === null || value === undefined) {
    return false;
  }
  if (value instanceof ArrayBuffer || value instanceof SharedArrayBuffer) {
    return true;
  }
  if (ArrayBuffer.isView(value)) {
    return true;
  }
  if (typeof Blob !== "undefined" && value instanceof Blob) {
    return true;
  }
  if (typeof MessagePort !== "undefined" && value instanceof MessagePort) {
    return true;
  }
  if (typeof value === "function") {
    return true;
  }
  if (typeof value !== "object") {
    return false;
  }
  if (seen.has(value)) {
    return true;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasBinaryLikeValue(item, seen)) {
        return true;
      }
    }
    seen.delete(value);
    return false;
  }

  for (const item of Object.values(value)) {
    if (hasBinaryLikeValue(item, seen)) {
      return true;
    }
  }
  seen.delete(value);
  return false;
}

export function isSharedEnvelopeSerializable(envelope) {
  if (hasBinaryLikeValue(envelope)) {
    return false;
  }
  try {
    JSON.stringify(envelope);
    return true;
  } catch {
    return false;
  }
}

export function encodeSharedEnvelope(envelope) {
  return TEXT_ENCODER.encode(JSON.stringify(envelope));
}

export function decodeSharedEnvelopeBytes(bytes) {
  return JSON.parse(TEXT_DECODER.decode(bytes));
}

export function createSharedIpcBootstrap({ capacityBytes = DEFAULT_SHARED_IPC_CAPACITY } = {}) {
  const capacity = ensureCapacity(capacityBytes);
  if (typeof SharedArrayBuffer !== "function" || typeof Atomics !== "object") {
    throw new Error("SharedArrayBuffer + Atomics support is required");
  }

  return {
    schema: SHARED_IPC_SCHEMA,
    capacityBytes: capacity,
    shellToWorkerMeta: new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * META_LENGTH),
    shellToWorkerData: new SharedArrayBuffer(capacity),
    workerToShellMeta: new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * META_LENGTH),
    workerToShellData: new SharedArrayBuffer(capacity),
  };
}

class SharedRingBuffer {
  constructor(metaBuffer, dataBuffer) {
    this.meta = new Int32Array(ensureSharedArrayBuffer(metaBuffer, "metaBuffer"));
    this.data = new Uint8Array(ensureSharedArrayBuffer(dataBuffer, "dataBuffer"));
    if (this.meta.length < META_LENGTH) {
      throw new TypeError("metaBuffer has insufficient capacity");
    }
  }

  get capacity() {
    return this.data.length;
  }

  getReadIndex() {
    return Atomics.load(this.meta, META_READ_INDEX);
  }

  getWriteIndex() {
    return Atomics.load(this.meta, META_WRITE_INDEX);
  }

  availableRead() {
    const read = this.getReadIndex();
    const write = this.getWriteIndex();
    if (write >= read) {
      return write - read;
    }
    return this.capacity - (read - write);
  }

  availableWrite() {
    return this.capacity - this.availableRead() - 1;
  }

  tryWrite(bytes) {
    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError("bytes must be Uint8Array");
    }

    const required = FRAME_LENGTH_BYTES + bytes.byteLength;
    if (required >= this.capacity) {
      return false;
    }
    if (this.availableWrite() < required) {
      return false;
    }

    let write = this.getWriteIndex();
    writeFrameLength(this.data, write, bytes.byteLength);
    write = advanceIndex(write, FRAME_LENGTH_BYTES, this.capacity);

    for (let index = 0; index < bytes.byteLength; index += 1) {
      this.data[write] = bytes[index];
      write = advanceIndex(write, 1, this.capacity);
    }

    Atomics.store(this.meta, META_WRITE_INDEX, write);
    Atomics.add(this.meta, META_SIGNAL_INDEX, 1);
    return true;
  }

  drainFrames(maxFrames = 512) {
    const frames = [];
    let read = this.getReadIndex();
    let remaining = this.availableRead();
    let processed = 0;

    while (remaining >= FRAME_LENGTH_BYTES && processed < maxFrames) {
      const frameLength = readFrameLength(this.data, read);
      if (frameLength < 0 || frameLength > this.capacity - FRAME_LENGTH_BYTES - 1) {
        const write = this.getWriteIndex();
        Atomics.store(this.meta, META_READ_INDEX, write);
        return frames;
      }

      const required = FRAME_LENGTH_BYTES + frameLength;
      if (remaining < required) {
        break;
      }

      read = advanceIndex(read, FRAME_LENGTH_BYTES, this.capacity);
      const payload = new Uint8Array(frameLength);
      for (let index = 0; index < frameLength; index += 1) {
        payload[index] = this.data[read];
        read = advanceIndex(read, 1, this.capacity);
      }

      frames.push(payload);
      remaining -= required;
      processed += 1;
    }

    Atomics.store(this.meta, META_READ_INDEX, read);
    return frames;
  }
}

function normalizeBootstrap(bootstrap) {
  if (!isPlainObject(bootstrap)) {
    throw new TypeError("shared IPC bootstrap payload must be an object");
  }
  if (bootstrap.schema !== SHARED_IPC_SCHEMA) {
    throw new TypeError(`unsupported shared IPC schema: ${String(bootstrap.schema)}`);
  }

  const capacity = ensureCapacity(bootstrap.capacityBytes);
  return {
    schema: SHARED_IPC_SCHEMA,
    capacityBytes: capacity,
    shellToWorkerMeta: ensureSharedArrayBuffer(bootstrap.shellToWorkerMeta, "shellToWorkerMeta"),
    shellToWorkerData: ensureSharedArrayBuffer(bootstrap.shellToWorkerData, "shellToWorkerData"),
    workerToShellMeta: ensureSharedArrayBuffer(bootstrap.workerToShellMeta, "workerToShellMeta"),
    workerToShellData: ensureSharedArrayBuffer(bootstrap.workerToShellData, "workerToShellData"),
  };
}

export function createSharedIpcEndpoint(bootstrapPayload, side) {
  const bootstrap = normalizeBootstrap(bootstrapPayload);
  if (side !== "shell" && side !== "worker") {
    throw new TypeError("side must be 'shell' or 'worker'");
  }

  if (side === "shell") {
    return {
      side,
      schema: SHARED_IPC_SCHEMA,
      capacityBytes: bootstrap.capacityBytes,
      outbound: new SharedRingBuffer(bootstrap.shellToWorkerMeta, bootstrap.shellToWorkerData),
      inbound: new SharedRingBuffer(bootstrap.workerToShellMeta, bootstrap.workerToShellData),
    };
  }

  return {
    side,
    schema: SHARED_IPC_SCHEMA,
    capacityBytes: bootstrap.capacityBytes,
    outbound: new SharedRingBuffer(bootstrap.workerToShellMeta, bootstrap.workerToShellData),
    inbound: new SharedRingBuffer(bootstrap.shellToWorkerMeta, bootstrap.shellToWorkerData),
  };
}
