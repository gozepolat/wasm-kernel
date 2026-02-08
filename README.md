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
