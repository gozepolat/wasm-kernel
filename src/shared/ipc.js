const ENVELOPE_KEYS = ["from", "to", "method", "requestId", "payload"];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function assertEnvelope(value) {
  if (!isPlainObject(value)) {
    throw new TypeError("IPC envelope must be a plain object");
  }

  for (const key of ENVELOPE_KEYS) {
    if (!(key in value)) {
      throw new TypeError(`IPC envelope missing required key: ${key}`);
    }
  }

  if (typeof value.from !== "string" || value.from.length === 0) {
    throw new TypeError("IPC envelope 'from' must be a non-empty string");
  }

  if (typeof value.to !== "string" || value.to.length === 0) {
    throw new TypeError("IPC envelope 'to' must be a non-empty string");
  }

  if (typeof value.method !== "string" || value.method.length === 0) {
    throw new TypeError("IPC envelope 'method' must be a non-empty string");
  }

  if (value.requestId !== null && typeof value.requestId !== "string") {
    throw new TypeError("IPC envelope 'requestId' must be null or a string");
  }

  return value;
}

export function createEnvelope({ from, to, method, requestId = null, payload = null }) {
  const envelope = { from, to, method, requestId, payload };
  return assertEnvelope(envelope);
}

export function isRequestEnvelope(envelope) {
  return typeof envelope.requestId === "string" && envelope.requestId.length > 0;
}

let requestCounter = 0;

export function nextRequestId(prefix = "req") {
  requestCounter += 1;
  return `${prefix}-${requestCounter}`;
}

export function normalizeError(error) {
  if (isPlainObject(error) && typeof error.code === "string" && typeof error.message === "string") {
    return {
      code: error.code,
      message: error.message,
      details: "details" in error ? error.details : null,
    };
  }

  if (error instanceof Error) {
    return {
      code: typeof error.code === "string" ? error.code : "E_RUNTIME",
      message: error.message || "Unhandled runtime error",
      details: null,
    };
  }

  return {
    code: "E_RUNTIME",
    message: String(error ?? "Unknown error"),
    details: null,
  };
}

export function makeSuccessPayload(result) {
  return { ok: true, result };
}

export function makeFailurePayload(error) {
  return { ok: false, error: normalizeError(error) };
}
