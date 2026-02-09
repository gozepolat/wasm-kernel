# Wasm Kernel

Static-first, offline-first browser runtime for loading and running capability-gated Wasm apps.

## What This Repo Optimizes

- Simplicity: one-worker-first baseline, small ABI surface, local-first tooling.
- Efficiency: digest-addressed immutable assets, bounded queues, budget-enforced bundles.
- Hardening: deterministic verification, rollback rehearsal, browser/storage resilience drills.
- Cost effectiveness: static hosting baseline with zero required always-on backend.

## Quickstart

Run the default loop (build + tests in Docker):

```bash
./run.sh loop
```

Build distributable assets:

```bash
./run.sh build
```

Serve baseline runtime:

```bash
./run.sh serve
```

Serve with COOP/COEP headers (performance-mode checks):

```bash
./run.sh serve-performance
```

Run hardening drills:

```bash
./run.sh hardening
```

## Required Delivery Loop

For non-trivial changes:

1. Edit the smallest coherent unit.
2. Build: `./run.sh build`
3. Test: `./run.sh test`
4. If release/policy/storage/channel/signature touching, run: `./run.sh hardening`
5. Revise until all gates pass.

## Architecture Snapshot

- Shell (main thread): loader, UI panels, debugger, terminal, canvas surface.
- Kernel worker (default): lifecycle, handle rights, IPC, quotas, storage, package install/verify, networking wrappers.
- Optional lanes: performance-mode transport path and extra workers for heavy isolation use cases.

Core runtime interfaces:

- `proc`: spawn/stop/list/inspect/proxy/package publish
- `ipc`: send/recv + handle transfer rules
- `fs`: `/tmp`, `/pkg`, `/data` operations with capability checks
- `net`: HTTP and WebSocket baseline
- `log`: structured events/counters
- `screen` (optional lane): capability-gated canvas-surface operations

## Guardrails

Build-time guardrails (`tools/build.mjs`):

- Channel pointer schema validation.
- Digest-addressed immutable artifact path validation.
- Artifact re-hash verification.
- Budget enforcement from `config/budgets.json`.
- Release-hardening config validation for browser matrix, checklist, and signature policy.

Runtime guardrails:

- URL/protocol hardening for package pointers/artifacts.
- Deterministic capability and policy errors.
- Baseline invariant and hardening lane coverage in:
  - `tests/phase6.guardrails.test.mjs`
  - `tests/phase6.hardening-lanes.test.mjs`

## Hardening Drills

- Storage eviction drill: `scripts/storage_eviction_drill.sh`
- Rollback rehearsal: `scripts/rehearse_channel_rollback.sh`
- Signature policy validation: `scripts/validate_signature_policy.sh config/signature-policy.release.json release`

Use `./run.sh hardening` to run all drills.

## Userland Workflows

Terminal is provided by `user.terminal` and executes runtime requests as a userland principal.

Key command groups:

- Process/package: `run`, `kill`, `resolve`, `install`, `packages`, `ps`
- Filesystem: `pwd`, `cd`, `ls`, `cat`, `touch`, `mkdir`, `rm`, `chmod`
- Stdio routing: `stdio.attach`, `stdin`, `stdio.detach`, `stdio.list`
- App authoring: `app.create`, `app.publish`, `app.compile`
- Editor: `nano`, `editor.save`, `editor.close`, `editor.status`
- Screen: `screen.start`, `screen.open`, `screen.clear`, `screen.rect`, `screen.line`, `screen.pixel`, `screen.text`, `screen.list`, `screen.close`

Minimal local app flow:

```bash
app.create user.hello user
app.compile --lang assemblyscript /home/user_id/apps/user.hello/main.ts user.hello user
run user.hello user
```

For AssemblyScript output, use `trace(...)` (not `log()`).

## AssemblyScript Examples

The terminal now bootstraps a writable examples workspace at:

- `/home/user_id/example_apps/README.md`
- `/home/user_id/example_apps/assemblyscript/hello_trace.ts`
- `/home/user_id/example_apps/assemblyscript/fibonacci_trace.ts`
- `/home/user_id/example_apps/assemblyscript/prime_scan.ts`
- `/home/user_id/example_apps/assemblyscript/circle_plotter.ts`

For canvas output, open a screen first. The terminal auto-canvas bridge will render
`stdout | circle.pixel X Y` (and `stdout | screen.pixel X Y [color]`) onto the active screen.

Try one end-to-end:

```bash
app.compile --lang assemblyscript /home/user_id/example_apps/assemblyscript/hello_trace.ts user.examples.hello user
run user.examples.hello user
```

Circle plotter flow:

```bash
screen.start user
screen.open asm-circle 320 240
app.compile --lang assemblyscript /home/user_id/example_apps/assemblyscript/circle_plotter.ts user.examples.circle user
run user.examples.circle user
```

Then edit and rerun:

```bash
nano /home/user_id/example_apps/assemblyscript/hello_trace.ts
app.compile --lang assemblyscript /home/user_id/example_apps/assemblyscript/hello_trace.ts user.examples.hello user
run user.examples.hello user
```

## Documentation Map

- Design constraints and architecture: `DESIGN.md`
- Strategy and decision rules: `STRATEGY.md`
- Active and recurring backlog: `TODO.md`
- Detailed task specs: `TASK_DESCRIPTIONS.md`
- Release operator checklist: `RELEASE_CHECKLIST.md`

Historical phase completion detail belongs in git history and release artifacts, not active planning docs.
