# Web kernel

Static-first, offline-first browser runtime (shell + one kernel worker) for loading, verifying, caching, and running Wasm apps with capability-gated OS-like primitives.

## Quickstart

Run build + tests in Docker:

```bash
./run.sh loop
```

Build static assets into `dist/`:

```bash
./run.sh build
```

Serve runtime:

```bash
./run.sh serve
```

Serve with COOP/COEP headers (performance-mode checks):

```bash
./run.sh serve-performance
```

## Phase 6 guardrails

Baseline guardrails are now enforced in the default build/test loop:

- Build-time channel integrity checks in `tools/build.mjs`:
  - Every channel pointer in `dist/channels/*.json` must follow `web-kernel.channel.v1`.
  - Every manifest/module entry must resolve to immutable digest paths under `dist/apps/sha256/<digest>/...`.
  - Artifact bytes are re-hashed during build and must match pointer digests.
- Versioned bundle budgets are enforced from `config/budgets.json`.
  - File-level limits and grouped critical-path budgets fail the build on regression.
- Runtime package URL hardening in `src/worker/runtime.js`:
  - Package pointer and artifact URLs must resolve to `http`/`https`.
  - Immutable artifact URLs must not carry query/hash and must match declared digest paths.
- Phase 6 test coverage in `tests/phase6.guardrails.test.mjs` verifies:
  - Baseline-default runtime behavior and performance-mode fallback.
  - Default unsigned install policy in baseline mode.
  - Stable channel digest-addressed URL invariants.
  - Versioned budget configuration presence for critical assets.

## Phase debugger UI

The shell now includes a `Phase Debugger` panel with:

- `Run All Phases`
- `Phase 0` ... `Phase 5` single-phase probes
- Per-phase pass/fail summary and component-level output

Phase probe coverage:

- Phase 0: boot handshake, worker count, envelope schema, spawn, ping/log path, minimal capabilities
- Phase 1: handle rights, IPC send/recv, transfer rule rejection, quota visibility
- Phase 2: storage mounts, persistence status, `/tmp` behavior, `/pkg` immutability, export/import path
- Phase 3: channel resolution, digest install/index, spawn source restriction, service worker path
- Phase 4: net handles/policies, HTTP/WS policy enforcement, live HTTP path, net observability
- Phase 5: window layout persistence, runtime mode semantics, signature policy visibility, window model transitions

## Userland terminal CLI

The shell now includes a `Userland Terminal` panel backed by the `user.terminal` package in `channels/stable.json`.

- Terminal app manifest: `src/apps/terminal.manifest.json`
- Required capabilities: `log`, `ipc`, `proc`
- CLI requests execute from the terminal app principal (not ambient shell authority)
- Supported commands include Linux-style process/package/fs/network control (`ps`, `run`, `kill`, `pwd`, `cd`, `ls`, `cat`, `touch`, `echo >`, `mkdir`, `rm`, `chmod`, `resolve`, `install`, `packages`, `netstat`, `df`); `ls` supports combined `-l/-a/-h/-t` flags (for example `ls -laht`)
- Linux-style permission guardrails are enforced for terminal fs operations (owner/group/mode checks with `EACCES`/`EPERM` semantics).

## State diagrams

### Runtime lifecycle

```mermaid
stateDiagram-v2
    [*] --> ShellLoaded
    ShellLoaded --> WorkerBooting: loader starts kernel.worker
    WorkerBooting --> WorkerReady: worker.ready
    WorkerReady --> HandshakeComplete: worker.ack
    HandshakeComplete --> RuntimeReady
    RuntimeReady --> PackageInstall: kernel.package.install
    PackageInstall --> RuntimeReady
    RuntimeReady --> AppSpawned: kernel.spawn
    AppSpawned --> RuntimeReady: kernel.stop
    RuntimeReady --> RuntimeError: worker.error / protocol failure
    RuntimeError --> [*]
```

### Package + verification pipeline

```mermaid
stateDiagram-v2
    [*] --> ResolvePointer
    ResolvePointer --> FetchArtifacts
    FetchArtifacts --> VerifyDigest
    VerifyDigest --> VerifySignature
    VerifySignature --> PersistPkg
    PersistPkg --> UpdateInstallIndex
    UpdateInstallIndex --> SpawnReady
    VerifyDigest --> InstallFailed: digest mismatch
    VerifySignature --> InstallFailed: signature policy fail
    PersistPkg --> InstallFailed: storage/write error
    InstallFailed --> [*]
    SpawnReady --> [*]
```

### Networking + socket lifecycle

```mermaid
stateDiagram-v2
    [*] --> NoSocket
    NoSocket --> Connecting: kernel.net.ws.connect
    Connecting --> Open: onopen
    Connecting --> Closed: timeout/connect failure
    Open --> Open: ws.send / ws.recv
    Open --> Closing: kernel.net.ws.close or kernel.stop
    Closing --> Closed
    Closed --> NoSocket
```

### Runtime mode selection

```mermaid
stateDiagram-v2
    [*] --> Baseline
    Baseline --> PerformanceRequested: ?mode=performance
    PerformanceRequested --> PerformanceActive: crossOriginIsolated + SAB + Atomics
    PerformanceRequested --> BaselineFallback: missing requirements
    BaselineFallback --> Baseline
    PerformanceActive --> Baseline: reload without performance mode
```

## Optional feature notes (Phase 5)

- Shell window/session model persists layout in `/data/shell/layout.v1.json`.
- Userland terminal package (`user.terminal`) provides a command line bridge for runtime/package/fs operations.
- Signature metadata fields supported in pointers/manifests: `sig`, `keyId`, `alg`.
- Performance mode requires cross-origin isolation; fallback transport remains `postMessage`.
- COOP/COEP deployment templates:
  - `templates/_headers.performance-mode`
  - `templates/nginx.performance-mode.conf`
