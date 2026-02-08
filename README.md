# Web kernel

A tiny, offline-first client runtime delivered as static web assets (JS + Wasm) that can load, verify, cache, and run Wasm apps with a small set of OS-like primitives.

## Phase 0 quickstart

Run isolated build + smoke test in Docker:

```bash
./run.sh loop
```

Build static artifacts into `dist/`:

```bash
./run.sh build
```

Serve the built shell from Docker on `http://localhost:8080`:

```bash
./run.sh serve
```

Serve with COOP/COEP headers for performance-mode testing:

```bash
./run.sh serve-performance
```

## UI debug flow (Phase 4)

In the served shell:

1. Wait for boot; the ping demo app is auto-installed and spawned.
2. Click `Spawn Net App` (default app id: `demo.net-debug`).
3. Use `Send HTTP Request` for capability-gated HTTP.
4. Use `Connect`, `Send`, `Recv`, and `Close` for WebSocket lifecycle checks (default endpoint: `wss://ws.postman-echo.com/raw`).
5. Use `List Net Handles` and `Inspect Net State` for policy/quota introspection.

## Optional features (Phase 5)

### Shell window/session model

- Use `Open Ping Window` / `Open Net Window` to create multiple shell-managed app sessions.
- Focus and close sessions from the `Window Sessions` panel.
- Layout/preferences are persisted in `/data/shell/layout.v1.json` with schema/version checks and automatic reset on corrupt state.

### Signature policy

- Channel pointer app artifacts now support optional signature metadata fields:
  - `sig`
  - `keyId`
  - `alg`
- Runtime trust policy is configurable via `KernelRuntime({ signaturePolicy })`.
- Supported HMAC algorithm aliases: `HS256` and `HMAC-SHA256`.

### Performance mode

- Request performance mode by loading the shell with `?mode=performance`.
- Shared-memory IPC fast path is enabled only when:
  - mode is requested,
  - runtime is `crossOriginIsolated`,
  - `SharedArrayBuffer`/`Atomics` are available.
- Baseline `postMessage` transport remains the fallback/default.
- Header templates for isolated deployment are included:
  - `templates/_headers.performance-mode`
  - `templates/nginx.performance-mode.conf`
