import { cp, mkdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = resolve(rootDir, "dist");

async function copyTree(source, target) {
  await cp(source, target, { recursive: true });
}

async function build() {
  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });
  await mkdir(resolve(distDir, "shell"), { recursive: true });

  await cp(resolve(rootDir, "src/shell/loader.js"), resolve(distDir, "shell/loader.js"));
  await copyTree(resolve(rootDir, "src/shared"), resolve(distDir, "shared"));
  await copyTree(resolve(rootDir, "src/worker"), resolve(distDir, "worker"));
  await copyTree(resolve(rootDir, "src/apps"), resolve(distDir, "apps"));
  await cp(resolve(rootDir, "src/shell/index.html"), resolve(distDir, "index.html"));

  const manifestPath = resolve(distDir, "apps/demo-app.manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const wasmPath = resolve(distDir, `apps/${manifest.entry}`);
  await stat(wasmPath);

  const workerPath = resolve(distDir, "worker/kernel.worker.js");
  await stat(workerPath);

  console.log(`dist built: 1 worker entry, 1 app artifact (${manifest.entry})`);
}

build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
