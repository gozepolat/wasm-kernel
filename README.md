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

## UI debug flow (Phase 4)

In the served shell:

1. Wait for boot; the ping demo app is auto-installed and spawned.
2. Click `Spawn Net App` (default app id: `demo.net-debug`).
3. Use `Send HTTP Request` for capability-gated HTTP.
4. Use `Connect`, `Send`, `Recv`, and `Close` for WebSocket lifecycle checks (default endpoint: `wss://ws.postman-echo.com/raw`).
5. Use `List Net Handles` and `Inspect Net State` for policy/quota introspection.
