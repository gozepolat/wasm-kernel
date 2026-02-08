import { readFile } from "node:fs/promises";

export const TEST_RUNTIME_URL = "https://kernel.test/worker/kernel.worker.js";

function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function makeResponse(status, bytes = new Uint8Array(), jsonValue = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async arrayBuffer() {
      return toArrayBuffer(bytes);
    },
    async json() {
      if (jsonValue !== null) {
        return jsonValue;
      }
      return JSON.parse(new TextDecoder().decode(bytes));
    },
    async text() {
      return new TextDecoder().decode(bytes);
    },
  };
}

export function createLocalFetch(importMetaUrl) {
  return async (input) => {
    const rawUrl = typeof input === "string" ? input : input?.url;
    if (typeof rawUrl !== "string") {
      return makeResponse(400);
    }

    const url = new URL(rawUrl, TEST_RUNTIME_URL);
    const pathname = url.pathname;
    if (pathname.includes("..")) {
      return makeResponse(400);
    }

    if (!(pathname.startsWith("/apps/") || pathname.startsWith("/channels/"))) {
      return makeResponse(404);
    }

    const sourceUrl = new URL(`../src${pathname}`, importMetaUrl);
    try {
      const bytes = await readFile(sourceUrl);
      return makeResponse(200, bytes);
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        return makeResponse(404);
      }
      throw error;
    }
  };
}
