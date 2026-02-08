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
- Phase 6 hardening lane coverage in `tests/phase6.hardening-lanes.test.mjs` verifies:
  - Browser matrix + release checklist config integrity.
  - Storage eviction recovery (`/pkg` re-fetch + `/data` import restore).
  - Channel rollback rehearsal with immutable artifact reuse.
  - Signature key rotation/revocation stale-signature rejection behavior.

## Hardening drills

Operational drill and release-gate assets:

- Browser matrix definition: `config/browser-matrix.json`
- Release gate checklist: `config/release-checklist.json` and `RELEASE_CHECKLIST.md`
- Release signature policy baseline: `config/signature-policy.release.json`
- Trust-store/policy validator: `tools/validate-signature-policy.mjs`

Run drill commands:

```bash
./scripts/storage_eviction_drill.sh
./scripts/rehearse_channel_rollback.sh
./scripts/validate_signature_policy.sh config/signature-policy.release.json
```

Or run all Phase 6 hardening drills:

```bash
./run.sh hardening
```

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
- Phase 5: window layout persistence, runtime mode semantics, signature policy visibility, terminal app factory (`app.create`/`app.publish`/`app.compile`/`run`), terminal editor flow (`nano`/save/close), userland screen utilities (`screen.*`) + canvas rendering, and window model transitions

## Userland terminal CLI

The shell now includes a `Userland Terminal` panel backed by the `user.terminal` package in `channels/stable.json`.

- Terminal app manifest: `src/apps/terminal.manifest.json`
- Editor app manifest: `src/apps/editor.manifest.json`
- Compiler app manifest: `src/apps/compiler.manifest.json`
- Screen app manifest: `src/apps/screen.manifest.json`
- Required capabilities: `log`, `ipc`, `proc`
- CLI requests execute from the terminal app principal (not ambient shell authority)
- Supported commands include Linux-style process/package/fs/network control (`ps`, `run`, `kill`, `pwd`, `cd`, `ls`, `cat`, `touch`, `echo >`, `mkdir`, `rm`, `chmod`, `resolve`, `install`, `packages`, `netstat`, `df`), stdio routing controls (`stdio.attach`, `stdin`, `stdio.detach`, `stdio.list`), screen utilities (`screen.start`, `screen.open`, `screen.list`, `screen.use`, `screen.clear`, `screen.rect`, `screen.pixel`, `screen.line`, `screen.text`, `screen.close`, `screen.demo`), userland app authoring (`app.create`, `app.publish`, `app.compile`), and terminal editor controls (`nano`, `editor.save`, `editor.close`, `editor.status`); `ls` supports combined `-l/-a/-h/-t` flags (for example `ls -laht`)
- Linux-style permission guardrails are enforced for terminal fs operations (owner/group/mode checks with `EACCES`/`EPERM` semantics).
- `app.create <appId> [channel]` scaffolds `/home/user_id/apps/<appId>/` (`manifest.json`, `module.wasm`, `main.wks`, `main.ts`, `README.md`) and publishes the app through `kernel.package.publish`.
- `app.publish <appId> [channel]` republishes edited scaffold files (`manifest.json`, `module.wasm`) into digest-addressed `/pkg` artifacts.
- `app.compile [--lang <wks|assemblyscript>] <scriptPath> <appId> [channel]` installs/spawns `user.compiler`, compiles either Web Kernel Script (`.wks`) or AssemblyScript (`.ts`) into a valid Wasm module, writes compiled workspace artifacts, and publishes the resulting package.
- AssemblyScript path is loaded on-demand from jsdelivr import-map entries in `index.html`; baseline runtime remains functional without using `app.compile --lang assemblyscript`.
- `run <appId> [channel]` falls back to locally installed package refs if pointer fetch/resolve fails (useful for local/offline user apps), executes the spawned app's exported `_start`/`main` entrypoint (when present), auto-attaches stdio pipes (`stdin`/`stdout`/`stderr`), and streams output incrementally in terminal output (`stdout | ...`, `stderr | ...`) with spawn-time capture kept as fallback.
- `stdin <instanceId> <text>` writes terminal input into an attached app stdin pipe (newline is appended by default).
- `nano <path> [channel]` installs/spawns `user.editor`, opens an editor buffer, and allows save/close with keyboard shortcuts (`Ctrl/Cmd+S`, `Ctrl/Cmd+Q`, `Ctrl/Cmd+X`).
- The editor provides simple syntax-highlighted preview (`json`, `javascript`, `markdown`, fallback text) and saves files through capability-gated kernel fs APIs.
- `screen.start [channel]` installs/spawns `user.screen` and enables userland-issued `kernel.screen.*` requests.
- `screen.open`, `screen.rect`, `screen.line`, `screen.pixel`, `screen.text`, and `screen.clear` draw onto the shell canvas panel while keeping ownership and proxy checks in kernel.
- `screen.list` and `screen.status` expose active surfaces (id, dimensions, operation counts) and the currently focused screen.

Example flow (AssemblyScript circle on canvas):

```bash
screen.start user
screen.open asm-circle 320 240
app.create user.circle user
nano /home/user_id/apps/user.circle/main.ts
app.compile --lang assemblyscript /home/user_id/apps/user.circle/main.ts user.circle user
run user.circle user
```

Sample AssemblyScript file (`/home/user_id/apps/user.circle/main.ts`):

```ts
// kernel.name: AssemblyScript Circle Plotter
// kernel.version: 0.1.0
// kernel.description: Emits midpoint-circle coordinates for canvas rendering.
// kernel.capabilities: log, ipc

const CENTER_X: i32 = 160;
const CENTER_Y: i32 = 120;
const RADIUS: i32 = 72;

function emitCirclePoints(cx: i32, cy: i32, x: i32, y: i32): void {
  trace("circle.pixel", 2, cx + x, cy + y);
  trace("circle.pixel", 2, cx + y, cy + x);
  trace("circle.pixel", 2, cx - y, cy + x);
  trace("circle.pixel", 2, cx - x, cy + y);
  trace("circle.pixel", 2, cx - x, cy - y);
  trace("circle.pixel", 2, cx - y, cy - x);
  trace("circle.pixel", 2, cx + y, cy - x);
  trace("circle.pixel", 2, cx + x, cy - y);
}

export function main(): i32 {
  let x = RADIUS;
  let y = 0;
  let decision = 1 - x;

  trace("circle.ready", 3, CENTER_X, CENTER_Y, RADIUS);

  while (x >= y) {
    emitCirclePoints(CENTER_X, CENTER_Y, x, y);
    y += 1;
    if (decision < 0) {
      decision += 2 * y + 1;
    } else {
      x -= 1;
      decision += 2 * (y - x + 1);
    }
  }

  return 0;
}
```

Note: `log()` is not a built-in AssemblyScript function. Use `trace(...)` for stdout-style output. Circle drawing is done with `screen.pixel` commands (there is no direct circle primitive).

Compile + run + render to canvas:

```bash
app.compile --lang assemblyscript /home/user_id/apps/user.circle/main.ts user.circle user
run user.circle user
screen.list
screen.clear screen-1 #020617
# for each `stdout | circle.pixel X Y` line, run `screen.pixel <screenId> X Y #38bdf8`
screen.pixel screen-1 232 120 #38bdf8
screen.pixel screen-1 160 192 #38bdf8
screen.pixel screen-1 88 120 #38bdf8
screen.pixel screen-1 160 48 #38bdf8
screen.text screen-1 16 20 "AssemblyScript circle"
```

`run` now streams stdio pipe output in terminal and preserves captured streams in the spawn payload, for example:

```text
# app-7 execution: ok (entrypoint=main)
# stdout:
stdout | circle.ready 160 120 72
stdout | circle.pixel 232 120
stdout | circle.pixel 160 192
stdout | circle.pixel 88 120
stdout | circle.pixel 160 48
```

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
- Userland editor package (`user.editor`) is spawned from terminal `nano` for local text editing with simple syntax highlighting.
- Userland compiler package (`user.compiler`) is spawned from terminal `app.compile` for script-to-Wasm compilation and local package publication.
- Userland screen package (`user.screen`) is spawned from terminal `screen.start` to drive kernel-managed canvas surfaces via `screen.*`.
- Optional AssemblyScript compilation support is enabled through browser import-map entries and on-demand `assemblyscript/asc` loading.
- Local userland app publishing is available through `kernel.package.publish` (capability-gated by `proc:spawn`).
- Signature metadata fields supported in pointers/manifests: `sig`, `keyId`, `alg`.
- Performance mode requires cross-origin isolation; fallback transport remains `postMessage`.
- COOP/COEP deployment templates:
  - `templates/_headers.performance-mode`
  - `templates/nginx.performance-mode.conf`
