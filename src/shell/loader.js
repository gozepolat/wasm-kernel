import { assertEnvelope, createEnvelope, nextRequestId } from "../shared/ipc.js";
import {
  createSharedIpcBootstrap,
  createSharedIpcEndpoint,
  decodeSharedEnvelopeBytes,
  encodeSharedEnvelope,
  isSharedEnvelopeSerializable,
} from "../shared/shared-memory-ipc.js";
import { createDefaultLayout, parseStoredLayout, serializeLayout, WindowSessionModel } from "./windowing.js";

const statusNode = document.getElementById("status");
const workerCountNode = document.getElementById("worker-count");
const instanceNode = document.getElementById("instance-state");
const netInstanceNode = document.getElementById("net-instance-state");
const wsStateNode = document.getElementById("ws-state");
const artifactNode = document.getElementById("artifact-state");
const runtimeModeNode = document.getElementById("runtime-mode");
const ipcModeNode = document.getElementById("ipc-mode");

const pingButton = document.getElementById("ping-btn");
const spawnNetButton = document.getElementById("spawn-net-btn");
const handlesButton = document.getElementById("handles-btn");
const netStateButton = document.getElementById("net-state-btn");
const httpSendButton = document.getElementById("http-send-btn");
const wsConnectButton = document.getElementById("ws-connect-btn");
const wsSendButton = document.getElementById("ws-send-btn");
const wsRecvButton = document.getElementById("ws-recv-btn");
const wsCloseButton = document.getElementById("ws-close-btn");
const openPingWindowButton = document.getElementById("open-ping-window-btn");
const openNetWindowButton = document.getElementById("open-net-window-btn");
const resetLayoutButton = document.getElementById("reset-layout-btn");
const phaseRunAllButton = document.getElementById("phase-run-all-btn");
const phase0Button = document.getElementById("phase-0-btn");
const phase1Button = document.getElementById("phase-1-btn");
const phase2Button = document.getElementById("phase-2-btn");
const phase3Button = document.getElementById("phase-3-btn");
const phase4Button = document.getElementById("phase-4-btn");
const phase5Button = document.getElementById("phase-5-btn");
const terminalStatusNode = document.getElementById("terminal-status");
const terminalInstanceNode = document.getElementById("terminal-instance");
const terminalCommandInput = document.getElementById("terminal-command-input");
const terminalRunButton = document.getElementById("terminal-run-btn");
const terminalHelpButton = document.getElementById("terminal-help-btn");
const terminalOpenButton = document.getElementById("terminal-open-btn");
const terminalClearButton = document.getElementById("terminal-clear-btn");
const terminalOutputNode = document.getElementById("terminal-output");
const terminalEditorPanel = document.getElementById("terminal-editor");
const terminalEditorAppNode = document.getElementById("terminal-editor-app");
const terminalEditorInstanceNode = document.getElementById("terminal-editor-instance");
const terminalEditorFileNode = document.getElementById("terminal-editor-file");
const terminalEditorLanguageNode = document.getElementById("terminal-editor-language");
const terminalEditorDirtyNode = document.getElementById("terminal-editor-dirty");
const terminalEditorInput = document.getElementById("terminal-editor-input");
const terminalEditorPreviewNode = document.getElementById("terminal-editor-preview");
const terminalEditorSaveButton = document.getElementById("terminal-editor-save-btn");
const terminalEditorSaveCloseButton = document.getElementById("terminal-editor-save-close-btn");
const terminalEditorCloseButton = document.getElementById("terminal-editor-close-btn");
const screenAppNode = document.getElementById("screen-app-id");
const screenStatusNode = document.getElementById("screen-status");
const screenInstanceNode = document.getElementById("screen-instance");
const screenActiveNode = document.getElementById("screen-active");
const screenDimensionsNode = document.getElementById("screen-dimensions");
const screenCanvasNode = document.getElementById("screen-canvas");
const screenLogNode = document.getElementById("screen-log");

const netAppIdInput = document.getElementById("net-app-id");
const httpUrlInput = document.getElementById("http-url");
const httpMethodInput = document.getElementById("http-method");
const httpTimeoutInput = document.getElementById("http-timeout");
const httpHeaderNameInput = document.getElementById("http-header-name");
const httpHeaderValueInput = document.getElementById("http-header-value");
const httpBodyInput = document.getElementById("http-body");

const wsUrlInput = document.getElementById("ws-url");
const wsProtocolsInput = document.getElementById("ws-protocols");
const wsTimeoutInput = document.getElementById("ws-timeout");
const wsMessageInput = document.getElementById("ws-message");

const windowListNode = document.getElementById("window-list");
const windowFocusSummaryNode = document.getElementById("window-focus-summary");
const windowIpcOutputNode = document.getElementById("window-ipc-output");
const windowLogOutputNode = document.getElementById("window-log-output");

const consoleNode = document.getElementById("console");
const inspectOutputNode = document.getElementById("inspect-output");
const phaseSummaryNodes = Object.freeze({
  "0": document.getElementById("phase-0-summary"),
  "1": document.getElementById("phase-1-summary"),
  "2": document.getElementById("phase-2-summary"),
  "3": document.getElementById("phase-3-summary"),
  "4": document.getElementById("phase-4-summary"),
  "5": document.getElementById("phase-5-summary"),
});
const phaseOutputNodes = Object.freeze({
  "0": document.getElementById("phase-0-output"),
  "1": document.getElementById("phase-1-output"),
  "2": document.getElementById("phase-2-output"),
  "3": document.getElementById("phase-3-output"),
  "4": document.getElementById("phase-4-output"),
  "5": document.getElementById("phase-5-output"),
});
const phaseButtons = Object.freeze({
  "0": phase0Button,
  "1": phase1Button,
  "2": phase2Button,
  "3": phase3Button,
  "4": phase4Button,
  "5": phase5Button,
});

const DEFAULT_CHANNEL = "stable";
const DEFAULT_USER_CHANNEL = "user";
const DEFAULT_PING_APP_ID = "demo.ping-logger";
const DEFAULT_NET_DEBUG_APP_ID = "demo.net-debug";
const DEFAULT_TERMINAL_APP_ID = "user.terminal";
const DEFAULT_EDITOR_APP_ID = "user.editor";
const DEFAULT_COMPILER_APP_ID = "user.compiler";
const DEFAULT_SCREEN_APP_ID = "user.screen";
const TERMINAL_INITIAL_CWD = "/home/user_id";
const TERMINAL_HOME_PATH = "/home/user_id";
const TERMINAL_HOME_KERNEL_PATH = "/data/home/user_id";
const TERMINAL_APP_WORKSPACE_DIR = `${TERMINAL_HOME_PATH}/apps`;
const TERMINAL_EXAMPLE_WORKSPACE_DIR = `${TERMINAL_HOME_PATH}/example_apps`;
const TERMINAL_EXAMPLE_WORKSPACE_KERNEL_DIR = `${TERMINAL_HOME_KERNEL_PATH}/example_apps`;
const TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_DIR = `${TERMINAL_EXAMPLE_WORKSPACE_DIR}/assemblyscript`;
const TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_KERNEL_DIR = `${TERMINAL_EXAMPLE_WORKSPACE_KERNEL_DIR}/assemblyscript`;
const TERMINAL_EXAMPLE_README_PATH = `${TERMINAL_EXAMPLE_WORKSPACE_DIR}/README.md`;
const TERMINAL_EXAMPLE_README_KERNEL_PATH = `${TERMINAL_EXAMPLE_WORKSPACE_KERNEL_DIR}/README.md`;
const CIRCLE_PLOTTER_STALE_DECISION_LINE = "decision += 2 * (y - x + 1);";
const CIRCLE_PLOTTER_CANONICAL_DECISION_LINE = "decision += 2 * (y - x) + 1;";
const TERMINAL_ROOT_USER = "root";
const TERMINAL_ROOT_GROUP = "root";
const TERMINAL_USER = "user_id";
const TERMINAL_GROUP = "users";
const TERMINAL_APP_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const TERMINAL_CHANNEL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const TERMINAL_APP_TEMPLATE_WASM_BASE64 = "AGFzbQEAAAA=";
const TERMINAL_COMPILER_ALLOWED_CAPABILITIES = Object.freeze(["log", "ipc", "proc"]);
const ASSEMBLYSCRIPT_CDN_VERSION = "0.28.9";
const BINARYEN_CDN_VERSION = "123.0.0-nightly.20250530";
const LONG_CDN_VERSION = "5.2.4";
const ASSEMBLYSCRIPT_IMPORT_MAP = Object.freeze({
  imports: {
    assemblyscript: `https://cdn.jsdelivr.net/npm/assemblyscript@${ASSEMBLYSCRIPT_CDN_VERSION}/dist/assemblyscript.js`,
    "assemblyscript/asc": `https://cdn.jsdelivr.net/npm/assemblyscript@${ASSEMBLYSCRIPT_CDN_VERSION}/dist/asc.js`,
    binaryen: `https://cdn.jsdelivr.net/npm/binaryen@${BINARYEN_CDN_VERSION}/index.js`,
    long: `https://cdn.jsdelivr.net/npm/long@${LONG_CDN_VERSION}/index.js`,
  },
});
const TERMINAL_COMPILER_SCRIPT_TEMPLATE = Object.freeze([
  "# user.compiler script v1",
  'name "Compiled User App"',
  "version 0.1.0",
  'description "Compiled from script via user.compiler"',
  "cap log",
  "cap ipc",
  "return 7",
]);
const TERMINAL_COMPILER_ASSEMBLYSCRIPT_TEMPLATE = Object.freeze([
  "// kernel.name: Compiled AssemblyScript App",
  "// kernel.version: 0.1.0",
  "// kernel.description: Compiled from AssemblyScript source.",
  "// kernel.capabilities: log, ipc",
  "",
  "export function main(value: i32 = 7): i32 {",
  "  if (value > 10) {",
  "    return value * 2;",
  "  }",
  "  return value + 1;",
  "}",
]);
const TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_PROGRAMS = Object.freeze([
  Object.freeze({
    fileName: "hello_trace.ts",
    appId: "user.examples.hello",
    summary: "Basic trace output + deterministic return value",
    source: [
      "// kernel.name: Example Hello Trace",
      "// kernel.version: 0.1.0",
      "// kernel.description: Emits trace output and returns a deterministic sum.",
      "// kernel.capabilities: log, ipc",
      "",
      "export function main(): i32 {",
      "  const left: i32 = 19;",
      "  const right: i32 = 23;",
      "  const sum: i32 = left + right;",
      "",
      "  trace(\"hello.input\", 2, left, right);",
      "  trace(\"hello.sum\", 1, sum);",
      "",
      "  return sum;",
      "}",
    ].join("\n"),
  }),
  Object.freeze({
    fileName: "fibonacci_trace.ts",
    appId: "user.examples.fibonacci",
    summary: "Looping arithmetic + repeated trace output",
    source: [
      "// kernel.name: Example Fibonacci Trace",
      "// kernel.version: 0.1.0",
      "// kernel.description: Emits fibonacci terms to terminal stdout.",
      "// kernel.capabilities: log, ipc",
      "",
      "const TERMS: i32 = 12;",
      "",
      "export function main(): i32 {",
      "  let previous: i32 = 0;",
      "  let current: i32 = 1;",
      "",
      "  trace(\"fib.term\", 2, 0, previous);",
      "  for (let index: i32 = 1; index < TERMS; index += 1) {",
      "    trace(\"fib.term\", 2, index, current);",
      "    const next: i32 = previous + current;",
      "    previous = current;",
      "    current = next;",
      "  }",
      "",
      "  trace(\"fib.done\", 1, TERMS);",
      "  return current;",
      "}",
    ].join("\n"),
  }),
  Object.freeze({
    fileName: "prime_scan.ts",
    appId: "user.examples.primes",
    summary: "Branching + nested loops + custom helper functions",
    source: [
      "// kernel.name: Example Prime Scan",
      "// kernel.version: 0.1.0",
      "// kernel.description: Scans numbers and traces prime hits.",
      "// kernel.capabilities: log, ipc",
      "",
      "const LIMIT: i32 = 50;",
      "",
      "function isPrime(value: i32): bool {",
      "  if (value < 2) {",
      "    return false;",
      "  }",
      "  if (value === 2) {",
      "    return true;",
      "  }",
      "  if (value % 2 === 0) {",
      "    return false;",
      "  }",
      "  let divisor: i32 = 3;",
      "  while (divisor * divisor <= value) {",
      "    if (value % divisor === 0) {",
      "      return false;",
      "    }",
      "    divisor += 2;",
      "  }",
      "  return true;",
      "}",
      "",
      "export function main(): i32 {",
      "  let count: i32 = 0;",
      "  for (let value: i32 = 2; value <= LIMIT; value += 1) {",
      "    if (!isPrime(value)) {",
      "      continue;",
      "    }",
      "    count += 1;",
      "    trace(\"prime.value\", 1, value);",
      "  }",
      "  trace(\"prime.count\", 1, count);",
      "  return count;",
      "}",
    ].join("\n"),
  }),
  Object.freeze({
    fileName: "circle_plotter.ts",
    appId: "user.examples.circle",
    summary: "Midpoint circle coordinates for screen.pixel rendering",
    source: [
      "// kernel.name: AssemblyScript Circle Plotter",
      "// kernel.version: 0.1.0",
      "// kernel.description: Emits midpoint-circle coordinates for canvas rendering.",
      "// kernel.capabilities: log, ipc",
      "",
      "const CENTER_X: i32 = 160;",
      "const CENTER_Y: i32 = 120;",
      "const RADIUS: i32 = 72;",
      "",
      "function emitCirclePoints(cx: i32, cy: i32, x: i32, y: i32): void {",
      "  trace(\"circle.pixel\", 2, cx + x, cy + y);",
      "  trace(\"circle.pixel\", 2, cx + y, cy + x);",
      "  trace(\"circle.pixel\", 2, cx - y, cy + x);",
      "  trace(\"circle.pixel\", 2, cx - x, cy + y);",
      "  trace(\"circle.pixel\", 2, cx - x, cy - y);",
      "  trace(\"circle.pixel\", 2, cx - y, cy - x);",
      "  trace(\"circle.pixel\", 2, cx + y, cy - x);",
      "  trace(\"circle.pixel\", 2, cx + x, cy - y);",
      "}",
      "",
      "export function main(): i32 {",
      "  let x = RADIUS;",
      "  let y = 0;",
      "  let decision = 1 - x;",
      "",
      "  trace(\"circle.ready\", 3, CENTER_X, CENTER_Y, RADIUS);",
      "",
      "  while (x >= y) {",
      "    emitCirclePoints(CENTER_X, CENTER_Y, x, y);",
      "    y += 1;",
      "    if (decision < 0) {",
      "      decision += 2 * y + 1;",
      "    } else {",
      "      x -= 1;",
      `      ${CIRCLE_PLOTTER_CANONICAL_DECISION_LINE}`,
      "    }",
      "  }",
      "",
      "  return 0;",
      "}",
    ].join("\n"),
  }),
]);
const TERMINAL_COMPILER_LANGUAGE_ALIASES = Object.freeze({
  as: "assemblyscript",
  asc: "assemblyscript",
  assemblyscript: "assemblyscript",
  wks: "wks",
  "web-kernel-script": "wks",
  auto: "auto",
});
const TERMINAL_COMPILER_ASSEMBLYSCRIPT_EXTENSIONS = Object.freeze([".ts", ".mts", ".cts"]);
const PERM_READ = 4;
const PERM_WRITE = 2;
const PERM_EXECUTE = 1;
const BOOT_CACHE_URLS = ["/", "/index.html", "/shell/loader.js", "/worker/kernel.worker.js", "/shared/ipc.js"];
const SHELL_LAYOUT_STORAGE_PATH = "/data/shell/layout.v1.json";
const LAYOUT_SAVE_DEBOUNCE_MS = 220;
const PHASE_IDS = Object.freeze(["0", "1", "2", "3", "4", "5"]);
const PHASE_LABELS = Object.freeze({
  "0": "One-binary demo",
  "1": "Kernel primitives",
  "2": "Storage durability",
  "3": "Packages + offline",
  "4": "Networking baseline",
  "5": "Optional features",
});
const STORAGE_PERSISTENCE_STATUSES = new Set(["granted", "denied", "unsupported", "error"]);
const TERMINAL_HISTORY_LIMIT = 120;
const TERMINAL_EDITOR_SAVE_SHORTCUTS = Object.freeze(["s", "S"]);
const TERMINAL_EDITOR_SAVE_AND_CLOSE_SHORTCUTS = Object.freeze(["q", "Q"]);
const TERMINAL_EDITOR_DISCARD_SHORTCUTS = Object.freeze(["x", "X"]);
const TERMINAL_STDIO_POLL_INTERVAL_MS = 120;
const TERMINAL_STDIO_READ_LIMIT = 32;
const SCREEN_DEFAULT_WIDTH = 640;
const SCREEN_DEFAULT_HEIGHT = 360;
const SCREEN_DEFAULT_BACKGROUND_COLOR = "#030712";
const SCREEN_LOG_LIMIT = 24;
const TERMINAL_AUTO_CANVAS_BATCH_SIZE = 256;
const TERMINAL_AUTO_CANVAS_DEFAULT_COLOR = "#38bdf8";
const TERMINAL_EDITOR_JS_KEYWORD_PATTERN =
  /\b(?:async|await|break|case|catch|class|const|continue|default|else|export|extends|false|finally|for|function|if|import|let|new|null|return|static|super|switch|this|throw|true|try|typeof|var|while)\b/g;
const TERMINAL_EDITOR_JSON_LITERAL_PATTERN = /\b(?:true|false|null)\b/g;
const TERMINAL_EDITOR_NUMBER_PATTERN = /\b-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g;
const TERMINAL_HELP_LINES = Object.freeze([
  "help",
  "pwd",
  "cd [path]",
  "whoami",
  "id",
  "ps",
  "run <appId> [channel]",
  "stdio.attach <instanceId>",
  "stdin <instanceId> <text>",
  "stdio.detach <instanceId>",
  "stdio.list",
  "screen.start [channel]",
  "screen.status",
  "screen.open [name] [width] [height]",
  "screen.list",
  "screen.use <screenId>",
  "screen.clear <screenId> [color]",
  "screen.rect <screenId> <x> <y> <width> <height> [color]",
  "screen.pixel <screenId> <x> <y> [color]",
  "screen.line <screenId> <x1> <y1> <x2> <y2> [color] [lineWidth]",
  "screen.text <screenId> <x> <y> <text>",
  "screen.close <screenId>",
  "screen.demo [screenId]",
  "app.create <appId> [channel]",
  "app.publish <appId> [channel]",
  "app.compile [--lang <wks|assemblyscript>] <scriptPath> <appId> [channel]",
  "ls /home/user_id/example_apps/assemblyscript",
  "kill <instanceId>",
  "ls [-laht] [path]",
  "stat <path>",
  "cat <path>",
  "nano <path> [channel]",
  "editor.save",
  "editor.close [--discard]",
  "editor.status",
  "touch <path>",
  "echo <text>",
  "echo <text> > <path>",
  "mkdir <path>",
  "rm [-r|--recursive] <path>",
  "chmod <mode> <path>",
  "resolve <appId> [channel]",
  "install <appId> [channel]",
  "packages",
  "netstat",
  "df",
  "clear",
]);

const urlParams = new URL(window.location.href).searchParams;
const requestedRuntimeMode = urlParams.get("mode") === "performance" ? "performance" : "baseline";

const state = {
  worker: null,
  kernelReady: false,
  pending: new Map(),
  pingCount: 0,
  serviceWorkerRegistration: null,
  layoutSaveTimer: null,
  isRestoringLayout: false,
  runtimeMode: {
    requested: requestedRuntimeMode,
    selected: "baseline",
    transport: "postMessage",
    crossOriginIsolated: Boolean(globalThis.crossOriginIsolated),
    reason: null,
  },
  sharedIpc: {
    enabled: false,
    endpoint: null,
  },
  phaseDebug: {
    running: false,
    currentPhase: null,
    results: {},
  },
  terminal: {
    channel: DEFAULT_CHANNEL,
    appId: DEFAULT_TERMINAL_APP_ID,
    instanceId: null,
    status: "uninitialized",
    cwd: TERMINAL_INITIAL_CWD,
    user: TERMINAL_USER,
    group: TERMINAL_GROUP,
    permissions: createInitialTerminalPermissions(),
    ownedInstances: new Set(),
    stdioSessions: new Map(),
    autoCanvas: createInitialTerminalAutoCanvasState(),
    editor: createInitialTerminalEditorState(),
    busy: false,
    history: [],
    historyIndex: 0,
    exampleWorkspaceSeededFor: null,
  },
  screen: createInitialScreenState(),
  windowModel: new WindowSessionModel({
    layout: createDefaultLayout({
      channel: DEFAULT_CHANNEL,
      pingAppId: DEFAULT_PING_APP_ID,
    }),
  }),
};

let assemblyScriptCompilerPromise = null;

function appendLog(source, message, level = "info") {
  const timestamp = new Date().toISOString();
  consoleNode.textContent += `[${timestamp}] [${source}] [${level}] ${message}\n`;
  consoleNode.scrollTop = consoleNode.scrollHeight;
}

function setStatus(nextState, text) {
  statusNode.dataset.state = nextState;
  statusNode.textContent = text;
}

function safeStringify(value) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function renderInspect(title, payload) {
  const at = new Date().toISOString();
  inspectOutputNode.textContent = `[${at}] ${title}\n${safeStringify(payload)}`;
  inspectOutputNode.scrollTop = 0;
}

function parseIntField(inputNode, fallbackValue) {
  const parsed = Number.parseInt(inputNode.value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallbackValue;
  }
  return parsed;
}

function parseProtocols(value) {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function parseCommandTokens(input) {
  const source = typeof input === "string" ? input : "";
  const tokens = [];
  let current = "";
  let quote = null;
  let escaping = false;

  for (const char of source) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }

    if (char === "\\") {
      escaping = true;
      continue;
    }

    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }

    if (/\s/.test(char)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }

    current += char;
  }

  if (escaping) {
    current += "\\";
  }
  if (quote) {
    throw new Error("Unclosed quoted token");
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function appendTerminalOutput(line) {
  const text = typeof line === "string" ? line : String(line ?? "");
  if (terminalOutputNode.textContent === "Terminal idle. Use `help` after boot.") {
    terminalOutputNode.textContent = "";
  }
  terminalOutputNode.textContent += `${text}\n`;
  terminalOutputNode.scrollTop = terminalOutputNode.scrollHeight;
}

function appendTerminalSpawnExecution(spawnResult) {
  if (!spawnResult || typeof spawnResult !== "object") {
    return;
  }
  const execution = spawnResult.execution;
  if (!execution || typeof execution !== "object") {
    return;
  }

  const instanceId = typeof spawnResult.instanceId === "string" ? spawnResult.instanceId : "app";
  const status = typeof execution.status === "string" && execution.status.length > 0 ? execution.status : "unknown";
  const entrypoint =
    typeof execution.entrypoint === "string" && execution.entrypoint.length > 0 ? execution.entrypoint : "none";
  appendTerminalOutput(`# ${instanceId} execution: ${status} (entrypoint=${entrypoint})`);

  if (execution.returnValue !== undefined && execution.returnValue !== null) {
    appendTerminalOutput(`# return: ${String(execution.returnValue)}`);
  }

  const stdout = typeof execution.stdout === "string" ? execution.stdout : "";
  if (stdout.length > 0) {
    appendTerminalOutput("# stdout:");
    for (const line of stdout.replace(/\r\n/g, "\n").split("\n")) {
      if (line.length === 0) {
        continue;
      }
      appendTerminalOutput(`stdout | ${line}`);
      queueTerminalAutoCanvasLine(line);
    }
  }

  const stderr = typeof execution.stderr === "string" ? execution.stderr : "";
  if (stderr.length > 0) {
    appendTerminalOutput("# stderr:");
    for (const line of stderr.replace(/\r\n/g, "\n").split("\n")) {
      if (line.length === 0) {
        continue;
      }
      appendTerminalOutput(`stderr | ${line}`);
    }
  }

  if (execution.error && typeof execution.error === "object" && typeof execution.error.message === "string") {
    appendTerminalOutput(`# execution error: ${execution.error.message}`);
    return;
  }

  if (typeof execution.warning === "string" && execution.warning.length > 0) {
    appendTerminalOutput(`# execution warning: ${execution.warning}`);
  }
}

function canManageTerminalInstance(instanceId) {
  if (typeof instanceId !== "string" || instanceId.length === 0) {
    return false;
  }
  return instanceId === state.terminal.instanceId || state.terminal.ownedInstances.has(instanceId);
}

function createInitialTerminalAutoCanvasState() {
  return {
    queuedOperations: [],
    flushing: false,
    warnedMissingScreen: false,
  };
}

function parseAutoCanvasStdoutLine(line) {
  const text = typeof line === "string" ? line.trim() : "";
  if (text.length === 0) {
    return null;
  }

  const circleMatch = /^circle\.pixel\s+(-?\d+)\s+(-?\d+)$/u.exec(text);
  if (circleMatch) {
    return {
      kind: "pixel",
      x: Number.parseInt(circleMatch[1], 10),
      y: Number.parseInt(circleMatch[2], 10),
      color: TERMINAL_AUTO_CANVAS_DEFAULT_COLOR,
    };
  }

  const screenMatch = /^screen\.pixel\s+(-?\d+)\s+(-?\d+)(?:\s+(\S+))?$/u.exec(text);
  if (screenMatch) {
    return {
      kind: "pixel",
      x: Number.parseInt(screenMatch[1], 10),
      y: Number.parseInt(screenMatch[2], 10),
      color: screenMatch[3] ?? TERMINAL_AUTO_CANVAS_DEFAULT_COLOR,
    };
  }

  return null;
}

function getActiveScreenDrawContext() {
  if (typeof state.screen.instanceId !== "string" || state.screen.instanceId.length === 0) {
    return null;
  }
  if (typeof state.screen.activeScreenId !== "string" || state.screen.activeScreenId.length === 0) {
    return null;
  }
  return {
    instanceId: state.screen.instanceId,
    screenId: state.screen.activeScreenId,
  };
}

async function flushTerminalAutoCanvasQueue() {
  const autoCanvas = state.terminal.autoCanvas;
  if (!autoCanvas || autoCanvas.flushing) {
    return;
  }
  autoCanvas.flushing = true;

  try {
    while (autoCanvas.queuedOperations.length > 0) {
      const drawContext = getActiveScreenDrawContext();
      if (!drawContext) {
        autoCanvas.queuedOperations = [];
        break;
      }
      const operations = autoCanvas.queuedOperations.splice(0, TERMINAL_AUTO_CANVAS_BATCH_SIZE);
      await sendRequest(
        "kernel.screen.draw",
        {
          screenId: drawContext.screenId,
          operations,
        },
        [],
        8000,
        {
          fromPrincipal: drawContext.instanceId,
        },
      );
    }
  } catch (error) {
    appendLog("screen", `auto-canvas draw failed: ${error.message}`, "warn");
  } finally {
    autoCanvas.flushing = false;
  }
}

function queueTerminalAutoCanvasLine(line) {
  const operation = parseAutoCanvasStdoutLine(line);
  if (!operation) {
    return;
  }

  const drawContext = getActiveScreenDrawContext();
  if (!drawContext) {
    if (!state.terminal.autoCanvas.warnedMissingScreen) {
      state.terminal.autoCanvas.warnedMissingScreen = true;
      appendTerminalOutput("# auto-canvas: no active screen; run `screen.start user` then `screen.open asm 320 240`");
    }
    return;
  }

  state.terminal.autoCanvas.warnedMissingScreen = false;
  state.terminal.autoCanvas.queuedOperations.push(operation);
  void flushTerminalAutoCanvasQueue();
}

function describeTerminalStdioSession(session) {
  return {
    instanceId: session.instanceId,
    stdinPipeId: session.pipes.stdin,
    stdoutPipeId: session.pipes.stdout,
    stderrPipeId: session.pipes.stderr,
    attachedAt: session.attachedAt,
    queue: {
      stdoutRemainder: session.stdoutRemainder.length,
      stderrRemainder: session.stderrRemainder.length,
    },
  };
}

function appendTerminalStdioChunk(session, stream, chunkText) {
  const text = typeof chunkText === "string" ? chunkText : String(chunkText ?? "");
  if (text.length === 0) {
    return;
  }

  const normalized = text.replace(/\r\n/g, "\n");
  const remainderKey = stream === "stderr" ? "stderrRemainder" : "stdoutRemainder";
  const prefix = stream === "stderr" ? "stderr" : "stdout";
  const combined = `${session[remainderKey]}${normalized}`;
  const lines = combined.split("\n");
  session[remainderKey] = lines.pop() ?? "";

  for (const line of lines) {
    if (line.length === 0) {
      continue;
    }
    appendTerminalOutput(`${prefix} | ${line}`);
    if (stream === "stdout") {
      queueTerminalAutoCanvasLine(line);
    }
  }
}

function flushTerminalStdioRemainder(session, stream) {
  const remainderKey = stream === "stderr" ? "stderrRemainder" : "stdoutRemainder";
  const prefix = stream === "stderr" ? "stderr" : "stdout";
  const remainder = session[remainderKey];
  if (typeof remainder === "string" && remainder.length > 0) {
    appendTerminalOutput(`${prefix} | ${remainder}`);
    if (stream === "stdout") {
      queueTerminalAutoCanvasLine(remainder);
    }
    session[remainderKey] = "";
  }
}

function resetTerminalStdioSessions({ flushRemainders = false } = {}) {
  for (const session of state.terminal.stdioSessions.values()) {
    if (session.pollTimer) {
      clearTimeout(session.pollTimer);
    }
    session.pollTimer = null;
    session.pumping = false;
    if (flushRemainders) {
      flushTerminalStdioRemainder(session, "stdout");
      flushTerminalStdioRemainder(session, "stderr");
    }
  }
  state.terminal.stdioSessions = new Map();
}

function scheduleTerminalStdioPump(instanceId, delayMs = TERMINAL_STDIO_POLL_INTERVAL_MS) {
  const session = state.terminal.stdioSessions.get(instanceId);
  if (!session) {
    return;
  }
  if (session.pollTimer) {
    clearTimeout(session.pollTimer);
  }
  session.pollTimer = setTimeout(() => {
    session.pollTimer = null;
    void pumpTerminalStdioSession(instanceId);
  }, delayMs);
}

async function closeTerminalStdioSession(instanceId, { quiet = false } = {}) {
  const session = state.terminal.stdioSessions.get(instanceId);
  if (!session) {
    return {
      closed: false,
      reason: "not-attached",
      instanceId,
    };
  }

  state.terminal.stdioSessions.delete(instanceId);
  if (session.pollTimer) {
    clearTimeout(session.pollTimer);
  }
  session.pollTimer = null;
  session.pumping = false;
  flushTerminalStdioRemainder(session, "stdout");
  flushTerminalStdioRemainder(session, "stderr");

  const closeResults = [];
  const fromPrincipal =
    typeof state.terminal.instanceId === "string" && state.terminal.instanceId.length > 0 ? state.terminal.instanceId : null;
  if (fromPrincipal) {
    for (const pipeId of [session.pipes.stdin, session.pipes.stdout, session.pipes.stderr]) {
      if (!pipeId) {
        continue;
      }
      try {
        const closed = await sendRequest(
          "kernel.stdio.pipe.close",
          {
            pipeId,
          },
          [],
          8000,
          {
            fromPrincipal,
          },
        );
        closeResults.push(closed?.pipe?.pipeId ?? pipeId);
      } catch (_error) {
        // Runtime-side cleanup (kernel.stop / owner-stop) can already close pipes.
      }
    }
  }

  if (!quiet) {
    appendTerminalOutput(`# stdio detached: ${instanceId}`);
  }

  return {
    closed: true,
    instanceId,
    closedPipeIds: closeResults,
  };
}

async function pumpTerminalStdioSession(instanceId) {
  const session = state.terminal.stdioSessions.get(instanceId);
  if (!session || session.pumping) {
    return;
  }

  session.pumping = true;
  let shouldContinue = true;
  let totalChunks = 0;
  let instanceStatus = "running";

  try {
    for (const stream of ["stdout", "stderr"]) {
      const pipeId = session.pipes[stream];
      if (!pipeId) {
        continue;
      }

      const readResult = await sendTerminalRequest("kernel.stdio.pipe.read", {
        pipeId,
        limit: TERMINAL_STDIO_READ_LIMIT,
      });
      instanceStatus = typeof readResult.instanceStatus === "string" ? readResult.instanceStatus : instanceStatus;
      const chunks = Array.isArray(readResult.chunks) ? readResult.chunks : [];
      totalChunks += chunks.length;
      for (const chunk of chunks) {
        appendTerminalStdioChunk(session, stream, chunk?.data ?? "");
      }
    }
  } catch (error) {
    const code = getKernelErrorCode(error);
    if (code === "E_STDIO" || code === "E_NO_INSTANCE" || code === "E_STATE" || code === "E_AUTH") {
      shouldContinue = false;
      await closeTerminalStdioSession(instanceId, {
        quiet: true,
      });
    } else {
      appendLog("terminal", `stdio pump failed for ${instanceId}: ${error.message}`, "warn");
      shouldContinue = false;
    }
  } finally {
    const latest = state.terminal.stdioSessions.get(instanceId);
    if (latest) {
      latest.pumping = false;
    }
  }

  if (!shouldContinue) {
    return;
  }
  if (!state.terminal.stdioSessions.has(instanceId)) {
    return;
  }
  if (instanceStatus !== "running" && totalChunks === 0) {
    await closeTerminalStdioSession(instanceId, {
      quiet: true,
    });
    return;
  }
  scheduleTerminalStdioPump(instanceId);
}

async function attachTerminalStdioSession(instanceId, { announce = true } = {}) {
  if (!canManageTerminalInstance(instanceId)) {
    throw new Error(`EPERM: operation not permitted: stdio.attach ${instanceId}`);
  }

  const existing = state.terminal.stdioSessions.get(instanceId);
  if (existing) {
    if (announce) {
      appendTerminalOutput(`# stdio already attached: ${instanceId}`);
    }
    return {
      attached: true,
      reused: true,
      session: describeTerminalStdioSession(existing),
    };
  }

  const openedPipeIds = [];
  try {
    const stdinOpen = await sendTerminalRequest("kernel.stdio.pipe.open", {
      instanceId,
      stream: "stdin",
    });
    openedPipeIds.push(stdinOpen?.pipe?.pipeId ?? null);

    const stdoutOpen = await sendTerminalRequest("kernel.stdio.pipe.open", {
      instanceId,
      stream: "stdout",
    });
    openedPipeIds.push(stdoutOpen?.pipe?.pipeId ?? null);

    const stderrOpen = await sendTerminalRequest("kernel.stdio.pipe.open", {
      instanceId,
      stream: "stderr",
    });
    openedPipeIds.push(stderrOpen?.pipe?.pipeId ?? null);

    const session = {
      instanceId,
      pipes: {
        stdin: stdinOpen?.pipe?.pipeId ?? null,
        stdout: stdoutOpen?.pipe?.pipeId ?? null,
        stderr: stderrOpen?.pipe?.pipeId ?? null,
      },
      stdoutRemainder: "",
      stderrRemainder: "",
      pumping: false,
      pollTimer: null,
      attachedAt: new Date().toISOString(),
    };
    state.terminal.stdioSessions.set(instanceId, session);
    scheduleTerminalStdioPump(instanceId, 0);

    if (announce) {
      appendTerminalOutput(`# stdio attached: ${instanceId} (stdin/stdout/stderr)`);
    }
    return {
      attached: true,
      reused: false,
      session: describeTerminalStdioSession(session),
    };
  } catch (error) {
    const fromPrincipal = state.terminal.instanceId;
    if (typeof fromPrincipal === "string" && fromPrincipal.length > 0) {
      for (const pipeId of openedPipeIds) {
        if (!pipeId) {
          continue;
        }
        try {
          await sendRequest(
            "kernel.stdio.pipe.close",
            {
              pipeId,
            },
            [],
            8000,
            {
              fromPrincipal,
            },
          );
        } catch (_closeError) {
          // Best-effort cleanup for partially attached sessions.
        }
      }
    }
    throw error;
  }
}

async function writeTerminalStdin(instanceId, data) {
  if (!canManageTerminalInstance(instanceId)) {
    throw new Error(`EPERM: operation not permitted: stdin ${instanceId}`);
  }
  const text = typeof data === "string" ? data : String(data ?? "");
  const sessionResult = await attachTerminalStdioSession(instanceId, {
    announce: false,
  });
  const session = state.terminal.stdioSessions.get(instanceId);
  if (!session || !session.pipes.stdin) {
    throw new Error(`stdin pipe unavailable for ${instanceId}`);
  }
  const writeResult = await sendTerminalRequest("kernel.stdio.pipe.write", {
    pipeId: session.pipes.stdin,
    encoding: "utf8",
    data: text,
  });
  return {
    instanceId,
    wroteBytes: writeResult.wroteBytes ?? 0,
    wroteChunks: writeResult.wroteChunks ?? 0,
    session: sessionResult.session ?? describeTerminalStdioSession(session),
  };
}

function createInitialTerminalEditorState() {
  return {
    appId: DEFAULT_EDITOR_APP_ID,
    channel: DEFAULT_CHANNEL,
    instanceId: null,
    filePath: null,
    kernelPath: null,
    language: "text",
    buffer: "",
    savedBuffer: "",
    dirty: false,
  };
}

function createInitialScreenState() {
  return {
    appId: DEFAULT_SCREEN_APP_ID,
    channel: DEFAULT_CHANNEL,
    instanceId: null,
    status: "idle",
    activeScreenId: null,
    screens: new Map(),
    events: [],
    busy: false,
    canvasContext: null,
    renderedScreenId: null,
    renderedOperationCount: 0,
    renderedDroppedOperations: 0,
  };
}

function escapeHtmlForEditor(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function createHighlightPlaceholder(placeholders, className, value) {
  const token = `__EDITOR_HL_${"x".repeat(placeholders.length + 1)}__`;
  placeholders.push({
    token,
    value: `<span class="${className}">${value}</span>`,
  });
  return token;
}

function applyHighlightTokenPlaceholders(source, pattern, className, placeholders) {
  return source.replace(pattern, (value) => createHighlightPlaceholder(placeholders, className, value));
}

function restoreHighlightTokenPlaceholders(source, placeholders) {
  let output = source;
  for (const placeholder of placeholders) {
    output = output.split(placeholder.token).join(placeholder.value);
  }
  return output;
}

function highlightEditorText(source, language) {
  const escaped = escapeHtmlForEditor(source);
  const placeholders = [];
  let highlighted = escaped;

  switch (language) {
    case "json":
      highlighted = applyHighlightTokenPlaceholders(
        highlighted,
        /"(?:\\.|[^"\\])*"(?=\s*:)/g,
        "editor-token-key",
        placeholders,
      );
      highlighted = applyHighlightTokenPlaceholders(
        highlighted,
        /"(?:\\.|[^"\\])*"/g,
        "editor-token-string",
        placeholders,
      );
      highlighted = highlighted.replace(
        TERMINAL_EDITOR_JSON_LITERAL_PATTERN,
        '<span class="editor-token-keyword">$&</span>',
      );
      highlighted = highlighted.replace(
        TERMINAL_EDITOR_NUMBER_PATTERN,
        '<span class="editor-token-number">$&</span>',
      );
      break;
    case "javascript":
      highlighted = applyHighlightTokenPlaceholders(
        highlighted,
        /\/\*[\s\S]*?\*\//g,
        "editor-token-comment",
        placeholders,
      );
      highlighted = applyHighlightTokenPlaceholders(
        highlighted,
        /\/\/[^\n]*/g,
        "editor-token-comment",
        placeholders,
      );
      highlighted = applyHighlightTokenPlaceholders(
        highlighted,
        /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
        "editor-token-string",
        placeholders,
      );
      highlighted = highlighted.replace(
        TERMINAL_EDITOR_JS_KEYWORD_PATTERN,
        '<span class="editor-token-keyword">$&</span>',
      );
      highlighted = highlighted.replace(
        TERMINAL_EDITOR_NUMBER_PATTERN,
        '<span class="editor-token-number">$&</span>',
      );
      break;
    case "markdown":
      highlighted = applyHighlightTokenPlaceholders(
        highlighted,
        /^\s*#{1,6}\s.+$/gm,
        "editor-token-keyword",
        placeholders,
      );
      highlighted = applyHighlightTokenPlaceholders(
        highlighted,
        /^\s*[-*+]\s.+$/gm,
        "editor-token-comment",
        placeholders,
      );
      highlighted = applyHighlightTokenPlaceholders(
        highlighted,
        /`[^`\n]+`/g,
        "editor-token-string",
        placeholders,
      );
      highlighted = highlighted.replace(
        /\[[^\]]+\]\([^)]+\)/g,
        '<span class="editor-token-number">$&</span>',
      );
      break;
    default:
      break;
  }

  return restoreHighlightTokenPlaceholders(highlighted, placeholders);
}

function detectEditorLanguage(pathValue) {
  const lower = String(pathValue ?? "").toLowerCase();
  if (
    lower.endsWith(".js") ||
    lower.endsWith(".mjs") ||
    lower.endsWith(".cjs") ||
    lower.endsWith(".ts") ||
    lower.endsWith(".jsx") ||
    lower.endsWith(".tsx")
  ) {
    return "javascript";
  }
  if (lower.endsWith(".json")) {
    return "json";
  }
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
    return "markdown";
  }
  return "text";
}

function renderTerminalEditorPreview() {
  if (!terminalEditorInput || !terminalEditorPreviewNode) {
    return;
  }
  const source = terminalEditorInput.value ?? "";
  const language = state.terminal.editor.language;
  if (source.length === 0) {
    terminalEditorPreviewNode.textContent = "";
    return;
  }
  terminalEditorPreviewNode.innerHTML = highlightEditorText(source, language);
}

function describeTerminalEditorState() {
  return {
    appId: state.terminal.editor.appId,
    channel: state.terminal.editor.channel,
    instanceId: state.terminal.editor.instanceId,
    filePath: state.terminal.editor.filePath,
    language: state.terminal.editor.language,
    dirty: state.terminal.editor.dirty,
  };
}

function resetTerminalEditorState() {
  state.terminal.editor = createInitialTerminalEditorState();
  if (terminalEditorInput) {
    terminalEditorInput.value = "";
  }
  if (terminalEditorPreviewNode) {
    terminalEditorPreviewNode.textContent = "";
  }
}

function renderTerminalEditorState() {
  const active =
    typeof state.terminal.editor.instanceId === "string" && state.terminal.editor.instanceId.length > 0;
  if (terminalEditorPanel) {
    terminalEditorPanel.hidden = !active;
  }

  if (terminalEditorAppNode) {
    terminalEditorAppNode.textContent = state.terminal.editor.appId;
  }
  if (terminalEditorInstanceNode) {
    terminalEditorInstanceNode.textContent = active ? state.terminal.editor.instanceId : "none";
  }
  if (terminalEditorFileNode) {
    terminalEditorFileNode.textContent = state.terminal.editor.filePath ?? "none";
  }
  if (terminalEditorLanguageNode) {
    terminalEditorLanguageNode.textContent = state.terminal.editor.language;
  }
  if (terminalEditorDirtyNode) {
    terminalEditorDirtyNode.textContent = state.terminal.editor.dirty ? "unsaved" : "clean";
  }

  const controlsDisabled = !active || state.terminal.busy;
  if (terminalEditorInput) {
    terminalEditorInput.disabled = controlsDisabled;
  }
  if (terminalEditorSaveButton) {
    terminalEditorSaveButton.disabled = controlsDisabled || !state.terminal.editor.dirty;
  }
  if (terminalEditorSaveCloseButton) {
    terminalEditorSaveCloseButton.disabled = controlsDisabled;
  }
  if (terminalEditorCloseButton) {
    terminalEditorCloseButton.disabled = controlsDisabled;
  }
}

function openTerminalEditorSession({
  appId = DEFAULT_EDITOR_APP_ID,
  channel = DEFAULT_CHANNEL,
  instanceId,
  filePath,
  kernelPath,
  buffer = "",
}) {
  const normalizedBuffer = typeof buffer === "string" ? buffer : String(buffer ?? "");
  state.terminal.editor = {
    appId,
    channel,
    instanceId,
    filePath,
    kernelPath,
    language: detectEditorLanguage(filePath),
    buffer: normalizedBuffer,
    savedBuffer: normalizedBuffer,
    dirty: false,
  };
  if (terminalEditorInput) {
    terminalEditorInput.value = normalizedBuffer;
  }
  renderTerminalEditorPreview();
  renderTerminalEditorState();
  terminalEditorInput?.focus();
}

async function ensureTerminalEditorSessionRunning() {
  const editorInstanceId = state.terminal.editor.instanceId;
  if (typeof editorInstanceId !== "string" || editorInstanceId.length === 0) {
    throw new Error("editor is not active; run nano <path>");
  }

  const listed = await sendTerminalRequest("kernel.instances.list", {});
  const instances = Array.isArray(listed.instances) ? listed.instances : [];
  const matching = instances.find((entry) => entry.instanceId === editorInstanceId);
  if (!matching || matching.status !== "running") {
    throw new Error(`editor instance ${editorInstanceId} is not running; reopen with nano <path>`);
  }
  return editorInstanceId;
}

async function saveTerminalEditorSession({ closeAfterSave = false } = {}) {
  const editorInstanceId = await ensureTerminalEditorSessionRunning();
  const filePath = state.terminal.editor.filePath;
  const kernelPath = state.terminal.editor.kernelPath;
  if (typeof filePath !== "string" || typeof kernelPath !== "string") {
    throw new Error("editor target file is not set");
  }

  const existing = getTerminalPermissionEntry(filePath, {
    create: false,
  });
  if (existing) {
    if (existing.type === "dir") {
      throw new Error(`EISDIR: cannot save directory: ${filePath}`);
    }
    assertTerminalWriteAccess(filePath, "editor.save", "file");
  } else {
    assertTerminalParentWritePermission(filePath, "editor.save");
  }

  const nextBuffer = terminalEditorInput?.value ?? "";
  const writeResult = await sendRequest(
    "kernel.fs.write",
    {
      path: kernelPath,
      encoding: "utf8",
      data: nextBuffer,
    },
    [],
    8000,
    {
      fromPrincipal: editorInstanceId,
    },
  );
  registerTerminalPath(filePath, "file");
  state.terminal.editor.buffer = nextBuffer;
  state.terminal.editor.savedBuffer = nextBuffer;
  state.terminal.editor.dirty = false;
  renderTerminalEditorPreview();
  renderTerminalEditorState();

  const result = {
    appId: state.terminal.editor.appId,
    channel: state.terminal.editor.channel,
    instanceId: editorInstanceId,
    filePath,
    dirty: state.terminal.editor.dirty,
    write: writeResult,
  };

  if (closeAfterSave) {
    const closeResult = await closeTerminalEditorSession({
      discardUnsaved: false,
    });
    return {
      ...result,
      close: closeResult,
    };
  }
  return result;
}

async function closeTerminalEditorSession({ discardUnsaved = false } = {}) {
  const editorInstanceId = state.terminal.editor.instanceId;
  if (typeof editorInstanceId !== "string" || editorInstanceId.length === 0) {
    return {
      closed: false,
      reason: "editor-not-active",
    };
  }

  if (state.terminal.editor.dirty && !discardUnsaved) {
    throw new Error(
      "editor has unsaved changes; run editor.save, use Ctrl/Cmd+S, or editor.close --discard",
    );
  }

  try {
    await sendTerminalRequest("kernel.stop", {
      instanceId: editorInstanceId,
    });
  } catch (error) {
    appendLog("editor", `close stop failed: ${error.message}`, "warn");
  }

  state.terminal.ownedInstances.delete(editorInstanceId);
  const filePath = state.terminal.editor.filePath;
  resetTerminalEditorState();
  renderTerminalEditorState();
  return {
    closed: true,
    discarded: discardUnsaved,
    instanceId: editorInstanceId,
    filePath,
  };
}

function normalizeTerminalPath(rawPath, basePath = state.terminal.cwd ?? TERMINAL_INITIAL_CWD) {
  const pathInput = typeof rawPath === "string" && rawPath.trim().length > 0 ? rawPath.trim() : ".";
  const normalizedBase =
    typeof basePath === "string" && basePath.startsWith("/") ? basePath : TERMINAL_INITIAL_CWD;
  const candidate = pathInput.startsWith("/") ? pathInput : `${normalizedBase.replace(/\/+$/u, "")}/${pathInput}`;

  const segments = [];
  for (const segment of candidate.split("/")) {
    if (!segment || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (segments.length > 0) {
        segments.pop();
      }
      continue;
    }
    segments.push(segment);
  }

  return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

function terminalPathToKernelPath(terminalPath) {
  const normalized = normalizeTerminalPath(terminalPath);
  if (normalized === TERMINAL_HOME_PATH) {
    return TERMINAL_HOME_KERNEL_PATH;
  }
  if (normalized.startsWith(`${TERMINAL_HOME_PATH}/`)) {
    return `${TERMINAL_HOME_KERNEL_PATH}${normalized.slice(TERMINAL_HOME_PATH.length)}`;
  }
  return normalized;
}

function kernelPathToTerminalPath(kernelPath) {
  if (typeof kernelPath !== "string" || kernelPath.length === 0) {
    return kernelPath;
  }
  if (kernelPath === TERMINAL_HOME_KERNEL_PATH) {
    return TERMINAL_HOME_PATH;
  }
  if (kernelPath.startsWith(`${TERMINAL_HOME_KERNEL_PATH}/`)) {
    return `${TERMINAL_HOME_PATH}${kernelPath.slice(TERMINAL_HOME_KERNEL_PATH.length)}`;
  }
  return kernelPath;
}

function resolveTerminalInputPath(rawPath, { fallbackToCwd = false } = {}) {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    if (fallbackToCwd) {
      return state.terminal.cwd;
    }
    throw new Error("Missing argument: path");
  }
  const trimmed = rawPath.trim();
  const expanded =
    trimmed === "~" ? TERMINAL_HOME_PATH : trimmed.startsWith("~/") ? `${TERMINAL_HOME_PATH}/${trimmed.slice(2)}` : trimmed;
  return normalizeTerminalPath(expanded, state.terminal.cwd);
}

function createInitialTerminalPermissions() {
  return {
    "/": {
      type: "dir",
      owner: TERMINAL_ROOT_USER,
      group: TERMINAL_ROOT_GROUP,
      mode: 0o755,
    },
    "/home": {
      type: "dir",
      owner: TERMINAL_ROOT_USER,
      group: TERMINAL_ROOT_GROUP,
      mode: 0o755,
    },
    [TERMINAL_HOME_PATH]: {
      type: "dir",
      owner: TERMINAL_USER,
      group: TERMINAL_GROUP,
      mode: 0o750,
    },
    "/tmp": {
      type: "dir",
      owner: TERMINAL_ROOT_USER,
      group: TERMINAL_ROOT_GROUP,
      mode: 0o777,
    },
    "/data": {
      type: "dir",
      owner: TERMINAL_ROOT_USER,
      group: TERMINAL_ROOT_GROUP,
      mode: 0o755,
    },
    "/pkg": {
      type: "dir",
      owner: TERMINAL_ROOT_USER,
      group: TERMINAL_ROOT_GROUP,
      mode: 0o555,
    },
  };
}

function resetTerminalGuardrails() {
  resetTerminalStdioSessions();
  state.terminal.cwd = TERMINAL_INITIAL_CWD;
  state.terminal.permissions = createInitialTerminalPermissions();
  state.terminal.ownedInstances = new Set();
  state.terminal.autoCanvas = createInitialTerminalAutoCanvasState();
  state.terminal.exampleWorkspaceSeededFor = null;
  if (typeof state.screen.instanceId === "string" && state.screen.instanceId.length > 0) {
    state.terminal.ownedInstances.add(state.screen.instanceId);
  }
  resetTerminalEditorState();
}

function appendScreenEventLog(line) {
  const text = typeof line === "string" ? line : String(line ?? "");
  const timestamp = new Date().toISOString();
  state.screen.events.push(`[${timestamp}] ${text}`);
  if (state.screen.events.length > SCREEN_LOG_LIMIT) {
    state.screen.events.splice(0, state.screen.events.length - SCREEN_LOG_LIMIT);
  }
  if (screenLogNode) {
    screenLogNode.textContent = state.screen.events.join("\n");
    screenLogNode.scrollTop = screenLogNode.scrollHeight;
  }
}

function normalizeScreenOperationRecord(rawOperation) {
  if (!rawOperation || typeof rawOperation !== "object") {
    return null;
  }
  const kind = typeof rawOperation.kind === "string" ? rawOperation.kind : "";
  if (!kind) {
    return null;
  }
  const normalized = {
    kind,
  };
  for (const [key, value] of Object.entries(rawOperation)) {
    if (key === "kind") {
      continue;
    }
    normalized[key] = value;
  }
  return normalized;
}

function normalizeScreenRecord(rawScreen) {
  if (!rawScreen || typeof rawScreen !== "object") {
    return null;
  }
  const screenId = typeof rawScreen.screenId === "string" ? rawScreen.screenId : null;
  if (!screenId) {
    return null;
  }
  const operationsRaw = Array.isArray(rawScreen.operations) ? rawScreen.operations : [];
  const operations = operationsRaw
    .map((operation) => normalizeScreenOperationRecord(operation))
    .filter((operation) => operation !== null);
  return {
    screenId,
    ownerId: typeof rawScreen.ownerId === "string" ? rawScreen.ownerId : "unknown",
    name: typeof rawScreen.name === "string" ? rawScreen.name : screenId,
    width: Number.isInteger(rawScreen.width) && rawScreen.width > 0 ? rawScreen.width : SCREEN_DEFAULT_WIDTH,
    height: Number.isInteger(rawScreen.height) && rawScreen.height > 0 ? rawScreen.height : SCREEN_DEFAULT_HEIGHT,
    backgroundColor: typeof rawScreen.backgroundColor === "string" ? rawScreen.backgroundColor : "#030712",
    operationCount: Number.isInteger(rawScreen.operationCount) ? rawScreen.operationCount : operations.length,
    droppedOperations: Number.isInteger(rawScreen.droppedOperations) ? rawScreen.droppedOperations : 0,
    createdAt: typeof rawScreen.createdAt === "string" ? rawScreen.createdAt : null,
    updatedAt: typeof rawScreen.updatedAt === "string" ? rawScreen.updatedAt : null,
    operations,
  };
}

function drawScreenOperation(context, operation) {
  if (!operation || typeof operation !== "object") {
    return;
  }
  const color = typeof operation.color === "string" && operation.color.length > 0 ? operation.color : "#dbeafe";
  switch (operation.kind) {
    case "clear":
      context.fillStyle = color;
      context.fillRect(0, 0, context.canvas.width, context.canvas.height);
      return;
    case "pixel":
      if (Number.isInteger(operation.x) && Number.isInteger(operation.y)) {
        context.fillStyle = color;
        context.fillRect(operation.x, operation.y, 1, 1);
      }
      return;
    case "rect":
      if (
        Number.isInteger(operation.x) &&
        Number.isInteger(operation.y) &&
        Number.isInteger(operation.width) &&
        Number.isInteger(operation.height)
      ) {
        context.fillStyle = color;
        context.fillRect(operation.x, operation.y, operation.width, operation.height);
      }
      return;
    case "line":
      if (
        Number.isInteger(operation.x1) &&
        Number.isInteger(operation.y1) &&
        Number.isInteger(operation.x2) &&
        Number.isInteger(operation.y2)
      ) {
        context.strokeStyle = color;
        context.lineWidth = Number.isFinite(operation.lineWidth) && operation.lineWidth > 0 ? operation.lineWidth : 1;
        context.beginPath();
        context.moveTo(operation.x1, operation.y1);
        context.lineTo(operation.x2, operation.y2);
        context.stroke();
      }
      return;
    case "text":
      if (Number.isInteger(operation.x) && Number.isInteger(operation.y) && typeof operation.text === "string") {
        context.fillStyle = color;
        context.font =
          typeof operation.font === "string" && operation.font.length > 0
            ? operation.font
            : "16px 'IBM Plex Mono', monospace";
        context.textBaseline = "top";
        context.fillText(operation.text, operation.x, operation.y);
      }
      return;
    default:
      return;
  }
}

function resetScreenRenderCache() {
  state.screen.renderedScreenId = null;
  state.screen.renderedOperationCount = 0;
  state.screen.renderedDroppedOperations = 0;
}

function getScreenCanvasContext() {
  if (!screenCanvasNode) {
    return null;
  }
  if (state.screen.canvasContext) {
    return state.screen.canvasContext;
  }
  const context = screenCanvasNode.getContext("2d");
  if (!context) {
    return null;
  }
  state.screen.canvasContext = context;
  return context;
}

function renderScreenCanvas() {
  if (!screenCanvasNode) {
    return;
  }
  const context = getScreenCanvasContext();
  if (!context) {
    return;
  }
  const activeScreen =
    typeof state.screen.activeScreenId === "string" ? state.screen.screens.get(state.screen.activeScreenId) : null;
  const width = activeScreen?.width ?? SCREEN_DEFAULT_WIDTH;
  const height = activeScreen?.height ?? SCREEN_DEFAULT_HEIGHT;
  const resized = screenCanvasNode.width !== width || screenCanvasNode.height !== height;
  if (screenCanvasNode.width !== width) {
    screenCanvasNode.width = width;
  }
  if (screenCanvasNode.height !== height) {
    screenCanvasNode.height = height;
  }

  if (!activeScreen) {
    resetScreenRenderCache();
    context.fillStyle = "#030712";
    context.fillRect(0, 0, screenCanvasNode.width, screenCanvasNode.height);
    context.fillStyle = "#9ca3af";
    context.font = "14px 'IBM Plex Mono', monospace";
    context.fillText("no active screen", 12, 12);
    return;
  }

  const droppedOperations =
    Number.isInteger(activeScreen.droppedOperations) && activeScreen.droppedOperations >= 0
      ? activeScreen.droppedOperations
      : 0;
  const canIncrementallyRender =
    !resized &&
    state.screen.renderedScreenId === activeScreen.screenId &&
    state.screen.renderedDroppedOperations === droppedOperations &&
    state.screen.renderedOperationCount >= 0 &&
    state.screen.renderedOperationCount <= activeScreen.operations.length;

  if (!canIncrementallyRender) {
    context.fillStyle = activeScreen.backgroundColor ?? "#030712";
    context.fillRect(0, 0, screenCanvasNode.width, screenCanvasNode.height);
    for (const operation of activeScreen.operations) {
      drawScreenOperation(context, operation);
    }
    state.screen.renderedScreenId = activeScreen.screenId;
    state.screen.renderedOperationCount = activeScreen.operations.length;
    state.screen.renderedDroppedOperations = droppedOperations;
    return;
  }

  for (let index = state.screen.renderedOperationCount; index < activeScreen.operations.length; index += 1) {
    drawScreenOperation(context, activeScreen.operations[index]);
  }
  state.screen.renderedScreenId = activeScreen.screenId;
  state.screen.renderedOperationCount = activeScreen.operations.length;
  state.screen.renderedDroppedOperations = droppedOperations;
}

function renderScreenState() {
  const activeScreen =
    typeof state.screen.activeScreenId === "string" ? state.screen.screens.get(state.screen.activeScreenId) : null;
  if (screenAppNode) {
    screenAppNode.textContent = state.screen.appId;
  }
  if (screenStatusNode) {
    screenStatusNode.textContent = state.screen.status;
  }
  if (screenInstanceNode) {
    screenInstanceNode.textContent =
      typeof state.screen.instanceId === "string" && state.screen.instanceId.length > 0 ? state.screen.instanceId : "none";
  }
  if (screenActiveNode) {
    screenActiveNode.textContent = activeScreen ? activeScreen.screenId : "none";
  }
  if (screenDimensionsNode) {
    screenDimensionsNode.textContent = activeScreen ? `${activeScreen.width}x${activeScreen.height}` : "640x360";
  }
  renderScreenCanvas();
}

function applyScreenListSnapshot(snapshot, { replace = true } = {}) {
  const listed = Array.isArray(snapshot?.screens) ? snapshot.screens : [];
  if (replace) {
    state.screen.screens = new Map();
  }
  for (const rawScreen of listed) {
    const normalized = normalizeScreenRecord(rawScreen);
    if (!normalized) {
      continue;
    }
    state.screen.screens.set(normalized.screenId, normalized);
  }

  const requestedActive = typeof snapshot?.activeScreenId === "string" ? snapshot.activeScreenId : null;
  if (requestedActive && state.screen.screens.has(requestedActive)) {
    state.screen.activeScreenId = requestedActive;
  } else if (!state.screen.screens.has(state.screen.activeScreenId)) {
    state.screen.activeScreenId = state.screen.screens.keys().next().value ?? null;
  }
  resetScreenRenderCache();
  renderScreenState();
}

function applyRuntimeScreenEvent(payload) {
  if (!payload || typeof payload !== "object" || payload.event !== "screen.draw") {
    return false;
  }
  const screenId = typeof payload.screenId === "string" ? payload.screenId : null;
  if (!screenId) {
    return false;
  }
  const screen = state.screen.screens.get(screenId);
  if (!screen) {
    return false;
  }

  const operations = (Array.isArray(payload.operations) ? payload.operations : [])
    .map((operation) => normalizeScreenOperationRecord(operation))
    .filter((operation) => operation !== null);
  if (operations.length === 0) {
    return false;
  }
  for (const operation of operations) {
    screen.operations.push(operation);
  }

  const operationCount =
    Number.isInteger(payload.operationCount) && payload.operationCount >= 0
      ? payload.operationCount
      : screen.operations.length;
  if (screen.operations.length > operationCount) {
    screen.operations.splice(0, screen.operations.length - operationCount);
  }
  screen.operationCount = operationCount;

  if (Number.isInteger(payload.droppedOperations) && payload.droppedOperations >= 0) {
    screen.droppedOperations = payload.droppedOperations;
  }
  if (typeof payload.timestamp === "string" && payload.timestamp.length > 0) {
    screen.updatedAt = payload.timestamp;
  }
  if (typeof payload.activeScreenId === "string" && state.screen.screens.has(payload.activeScreenId)) {
    state.screen.activeScreenId = payload.activeScreenId;
  }

  renderScreenState();
  return true;
}

async function refreshScreenStateFromKernel({ quiet = false } = {}) {
  if (!state.kernelReady) {
    return null;
  }
  try {
    const listed = await sendRequest("kernel.screen.list", {
      includeOperations: true,
    });
    applyScreenListSnapshot(listed, {
      replace: true,
    });
    if (!quiet) {
      appendScreenEventLog(`screen sync: ${listed.screenCount ?? state.screen.screens.size} screen(s)`);
    }
    return listed;
  } catch (error) {
    if (!quiet) {
      appendScreenEventLog(`screen sync failed: ${error.message}`);
    }
    throw error;
  }
}

function describeScreenState() {
  return {
    appId: state.screen.appId,
    channel: state.screen.channel,
    instanceId: state.screen.instanceId,
    status: state.screen.status,
    activeScreenId: state.screen.activeScreenId,
    screenCount: state.screen.screens.size,
    screens: Array.from(state.screen.screens.values()).map((screen) => ({
      screenId: screen.screenId,
      name: screen.name,
      width: screen.width,
      height: screen.height,
      ownerId: screen.ownerId,
      operationCount: screen.operationCount ?? screen.operations.length,
      droppedOperations: screen.droppedOperations ?? 0,
    })),
  };
}

function getTerminalDirname(pathValue) {
  const normalized = normalizeTerminalPath(pathValue);
  if (normalized === "/") {
    return "/";
  }
  const index = normalized.lastIndexOf("/");
  if (index <= 0) {
    return "/";
  }
  return normalized.slice(0, index);
}

function getTerminalBasename(pathValue) {
  const normalized = normalizeTerminalPath(pathValue);
  if (normalized === "/") {
    return "/";
  }
  const index = normalized.lastIndexOf("/");
  if (index < 0) {
    return normalized;
  }
  return normalized.slice(index + 1) || "/";
}

function getTerminalPathSegments(pathValue) {
  const normalized = normalizeTerminalPath(pathValue);
  if (normalized === "/") {
    return [];
  }
  return normalized.slice(1).split("/");
}

function getTerminalAncestorPaths(pathValue) {
  const segments = getTerminalPathSegments(pathValue);
  const ancestors = ["/"];
  let current = "";
  for (const segment of segments) {
    current += `/${segment}`;
    ancestors.push(current);
  }
  return ancestors;
}

function inferPermissionDefaults(pathValue, typeHint = "file") {
  const normalized = normalizeTerminalPath(pathValue);
  const inHome = normalized === TERMINAL_HOME_PATH || normalized.startsWith(`${TERMINAL_HOME_PATH}/`);
  const inTmp = normalized === "/tmp" || normalized.startsWith("/tmp/");

  if (inHome || inTmp) {
    return {
      type: typeHint,
      owner: TERMINAL_USER,
      group: TERMINAL_GROUP,
      mode: typeHint === "dir" ? 0o750 : 0o640,
    };
  }

  return {
    type: typeHint,
    owner: TERMINAL_ROOT_USER,
    group: TERMINAL_ROOT_GROUP,
    mode: typeHint === "dir" ? 0o755 : 0o644,
  };
}

function getTerminalPermissionEntry(pathValue, { typeHint = "file", create = true } = {}) {
  const normalized = normalizeTerminalPath(pathValue);
  const existing = state.terminal.permissions[normalized];
  if (existing) {
    if (!existing.type && (typeHint === "dir" || typeHint === "file")) {
      existing.type = typeHint;
    }
    return existing;
  }
  if (!create) {
    return null;
  }

  const created = inferPermissionDefaults(normalized, typeHint);
  state.terminal.permissions[normalized] = created;
  return created;
}

function getPermissionClassBits(entry) {
  if (state.terminal.user === TERMINAL_ROOT_USER) {
    return 0o7;
  }
  if (state.terminal.user === entry.owner) {
    return (entry.mode >> 6) & 0o7;
  }
  if (state.terminal.group === entry.group) {
    return (entry.mode >> 3) & 0o7;
  }
  return entry.mode & 0o7;
}

function hasTerminalPermission(pathValue, requiredBits, { typeHint = "file", create = true } = {}) {
  const entry = getTerminalPermissionEntry(pathValue, { typeHint, create });
  if (!entry) {
    return false;
  }
  const effectiveBits = getPermissionClassBits(entry);
  return (effectiveBits & requiredBits) === requiredBits;
}

function assertTerminalPermission(pathValue, requiredBits, operationName, { typeHint = "file", create = true } = {}) {
  const normalized = normalizeTerminalPath(pathValue);
  if (!hasTerminalPermission(normalized, requiredBits, { typeHint, create })) {
    throw new Error(`EACCES: permission denied: ${operationName}, ${normalized}`);
  }
}

function assertTerminalTraversePermission(pathValue, operationName) {
  const ancestors = getTerminalAncestorPaths(pathValue);
  for (const ancestor of ancestors.slice(0, -1)) {
    assertTerminalPermission(ancestor, PERM_EXECUTE, operationName, {
      typeHint: "dir",
      create: true,
    });
  }
}

function assertTerminalParentWritePermission(pathValue, operationName) {
  const parent = getTerminalDirname(pathValue);
  assertTerminalTraversePermission(pathValue, operationName);
  assertTerminalPermission(parent, PERM_EXECUTE | PERM_WRITE, operationName, {
    typeHint: "dir",
    create: true,
  });
}

function registerTerminalPath(pathValue, type) {
  const normalized = normalizeTerminalPath(pathValue);
  const defaults = inferPermissionDefaults(normalized, type);
  state.terminal.permissions[normalized] = {
    type,
    owner: defaults.owner,
    group: defaults.group,
    mode: defaults.mode,
  };
  return state.terminal.permissions[normalized];
}

function removeTerminalPathPermissions(pathValue, { recursive = false } = {}) {
  const normalized = normalizeTerminalPath(pathValue);
  delete state.terminal.permissions[normalized];
  if (!recursive) {
    return;
  }
  const prefix = normalized === "/" ? "/" : `${normalized}/`;
  for (const knownPath of Object.keys(state.terminal.permissions)) {
    if (knownPath.startsWith(prefix)) {
      delete state.terminal.permissions[knownPath];
    }
  }
}

function toModeSymbol(type, modeValue) {
  const kind = type === "dir" ? "d" : "-";
  const bits = [6, 3, 0].map((shift) => (modeValue >> shift) & 0o7);
  const symbol = bits
    .map((value) => `${value & 0o4 ? "r" : "-"}${value & 0o2 ? "w" : "-"}${value & 0o1 ? "x" : "-"}`)
    .join("");
  return `${kind}${symbol}`;
}

function parseModeValue(rawMode) {
  if (typeof rawMode !== "string" || !/^[0-7]{3,4}$/.test(rawMode)) {
    throw new Error(`EINVAL: invalid mode '${rawMode}'`);
  }
  const parsed = Number.parseInt(rawMode, 8);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0o777) {
    throw new Error(`EINVAL: invalid mode '${rawMode}'`);
  }
  return parsed;
}

function getKernelErrorCode(error) {
  if (!error || typeof error.message !== "string") {
    return null;
  }
  const index = error.message.indexOf(":");
  if (index <= 0) {
    return null;
  }
  return error.message.slice(0, index).trim();
}

function getActiveNetAppId() {
  const appId = netAppIdInput.value.trim();
  if (appId.length > 0) {
    return appId;
  }
  return DEFAULT_NET_DEBUG_APP_ID;
}

function updateRuntimeModeNodes() {
  if (state.runtimeMode.selected !== state.runtimeMode.requested) {
    runtimeModeNode.textContent = `${state.runtimeMode.selected} (requested ${state.runtimeMode.requested})`;
  } else {
    runtimeModeNode.textContent = state.runtimeMode.selected;
  }
  ipcModeNode.textContent = state.runtimeMode.transport;
}

function summarizeNetEvent(payload) {
  const eventName = payload?.event ?? "event";
  const code = payload?.code ? ` (${payload.code})` : "";
  const conn = payload?.connectionId ? ` [${payload.connectionId}]` : "";
  return `${eventName}${code}${conn}`;
}

function formatSessionLogLine(entry) {
  const at = typeof entry?.timestamp === "string" ? entry.timestamp : new Date().toISOString();
  const source = typeof entry?.source === "string" ? entry.source : "session";
  const level = typeof entry?.level === "string" ? entry.level : "info";
  const message = typeof entry?.message === "string" ? entry.message : "";
  return `[${at}] [${source}] [${level}] ${message}`;
}

function makeProbeCheck(name, ok, details = "") {
  return {
    name,
    ok: Boolean(ok),
    details: typeof details === "string" ? details : safeStringify(details),
  };
}

function summarizeProbeError(error) {
  const code = getKernelErrorCode(error);
  if (code) {
    return `${code}: ${error.message.slice(code.length + 2)}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error ?? "unknown error");
}

function setPhaseProbeResult(phaseId, result) {
  const summaryNode = phaseSummaryNodes[phaseId];
  const outputNode = phaseOutputNodes[phaseId];
  if (!summaryNode || !outputNode) {
    return;
  }

  const checks = Array.isArray(result?.checks) ? result.checks : [];
  const passCount = checks.filter((check) => check.ok).length;
  const totalCount = checks.length;
  const status = totalCount > 0 && passCount === totalCount ? "pass" : "fail";

  summaryNode.dataset.state = status;
  summaryNode.textContent = `${passCount}/${totalCount} passed`;

  const header = `Phase ${phaseId} · ${PHASE_LABELS[phaseId] ?? "probe"}`;
  const timeRange =
    typeof result?.startedAt === "string" && typeof result?.finishedAt === "string"
      ? `${result.startedAt} -> ${result.finishedAt}`
      : new Date().toISOString();
  const lines = [header, `Time: ${timeRange}`];
  for (const check of checks) {
    const marker = check.ok ? "[PASS]" : "[FAIL]";
    lines.push(`${marker} ${check.name}${check.details ? ` :: ${check.details}` : ""}`);
  }
  outputNode.textContent = lines.join("\n");
  state.phaseDebug.results[phaseId] = {
    status,
    checks,
    startedAt: result?.startedAt ?? null,
    finishedAt: result?.finishedAt ?? null,
  };
}

function setPhaseProbeRunning(phaseId) {
  const summaryNode = phaseSummaryNodes[phaseId];
  const outputNode = phaseOutputNodes[phaseId];
  if (!summaryNode || !outputNode) {
    return;
  }
  summaryNode.dataset.state = "running";
  summaryNode.textContent = "Running";
  outputNode.textContent = `Running probe for phase ${phaseId}...`;
}

function refreshDerivedSessionState() {
  const sessions = state.windowModel.listSessions();
  const pingSession = sessions.find(
    (session) =>
      session.role === "ping" &&
      typeof session.instanceId === "string" &&
      session.instanceId.length > 0 &&
      session.status === "running",
  );

  const focusedSession = state.windowModel.getActiveSession();
  const focusedNetSession =
    focusedSession &&
    focusedSession.supportsNet &&
    typeof focusedSession.instanceId === "string" &&
    focusedSession.instanceId.length > 0 &&
    focusedSession.status === "running"
      ? focusedSession
      : null;

  instanceNode.textContent = pingSession ? `${pingSession.instanceId} (${pingSession.status})` : "none";
  netInstanceNode.textContent = focusedNetSession ? focusedNetSession.instanceId : "none";
  wsStateNode.textContent = focusedNetSession?.wsConnectionId ?? "disconnected";

  const hasKernel = state.kernelReady;
  const hasFocusedNet = Boolean(focusedNetSession);
  const hasFocusedWs = hasFocusedNet && typeof focusedNetSession.wsConnectionId === "string";
  const hasTerminalInstance = typeof state.terminal.instanceId === "string" && state.terminal.instanceId.length > 0;

  pingButton.disabled = !hasKernel || !pingSession;
  spawnNetButton.disabled = !hasKernel;
  handlesButton.disabled = !hasFocusedNet;
  netStateButton.disabled = !hasKernel;
  httpSendButton.disabled = !hasFocusedNet;
  wsConnectButton.disabled = !hasFocusedNet;
  wsSendButton.disabled = !hasFocusedWs;
  wsRecvButton.disabled = !hasFocusedWs;
  wsCloseButton.disabled = !hasFocusedWs;

  openPingWindowButton.disabled = !hasKernel;
  openNetWindowButton.disabled = !hasKernel;
  resetLayoutButton.disabled = !hasKernel;
  const phaseActionsDisabled = !hasKernel || state.phaseDebug.running;
  phaseRunAllButton.disabled = phaseActionsDisabled;
  for (const phaseButton of Object.values(phaseButtons)) {
    phaseButton.disabled = phaseActionsDisabled;
  }
  if (state.phaseDebug.running && state.phaseDebug.currentPhase === "all") {
    phaseRunAllButton.textContent = "Running All...";
  } else {
    phaseRunAllButton.textContent = "Run All Phases";
  }

  terminalStatusNode.textContent = state.terminal.status;
  terminalInstanceNode.textContent = hasTerminalInstance ? state.terminal.instanceId : "none";
  terminalCommandInput.disabled = !hasKernel || state.terminal.busy;
  terminalRunButton.disabled = !hasKernel || state.terminal.busy;
  terminalHelpButton.disabled = !hasKernel || state.terminal.busy;
  terminalOpenButton.disabled = !hasKernel || state.terminal.busy;
  terminalOpenButton.textContent = hasTerminalInstance ? "Restart Terminal" : "Start Terminal";
  renderTerminalEditorState();
  renderScreenState();

  const focused = state.windowModel.getActiveSession();
  artifactNode.textContent = focused ? `${focused.appId}@${focused.channel}` : "unloaded";
}

function renderFocusedSessionPanes() {
  const focused = state.windowModel.getActiveSession();
  if (!focused) {
    windowFocusSummaryNode.textContent = "No session selected.";
    windowIpcOutputNode.textContent = "No IPC data.";
    windowLogOutputNode.textContent = "No session logs.";
    return;
  }

  windowFocusSummaryNode.textContent = `${focused.title} (${focused.appId}) · ${focused.status}${
    focused.instanceId ? ` · ${focused.instanceId}` : ""
  }`;

  windowIpcOutputNode.textContent = safeStringify({
    sessionId: focused.sessionId,
    instanceId: focused.instanceId,
    status: focused.status,
    capabilities: focused.capabilities,
    wsConnectionId: focused.wsConnectionId,
    ipc: focused.ipc,
  });

  if (focused.logEntries.length === 0) {
    windowLogOutputNode.textContent = "No session logs.";
    return;
  }

  windowLogOutputNode.textContent = focused.logEntries.map((entry) => formatSessionLogLine(entry)).join("\n");
  windowLogOutputNode.scrollTop = windowLogOutputNode.scrollHeight;
}

function renderWindowList() {
  windowListNode.textContent = "";
  const sessions = state.windowModel.listSessions();
  if (sessions.length === 0) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "No windows. Open a ping or net session.";
    windowListNode.appendChild(empty);
    return;
  }

  for (const session of sessions) {
    const card = document.createElement("article");
    card.className = "window-card";
    card.dataset.active = String(state.windowModel.activeSessionId === session.sessionId);

    const title = document.createElement("h3");
    title.textContent = `${session.title} (${session.role})`;
    card.appendChild(title);

    const summary = document.createElement("p");
    summary.textContent = `${session.appId} · ${session.status}${
      session.instanceId ? ` · ${session.instanceId}` : ""
    }`;
    card.appendChild(summary);

    const ipc = document.createElement("p");
    const lastEvent = session.ipc.lastEvent ?? session.ipc.lastAction ?? "none";
    ipc.textContent = `IPC: ${lastEvent}${session.ipc.lastError ? ` · ${session.ipc.lastError}` : ""}`;
    card.appendChild(ipc);

    const actions = document.createElement("div");
    actions.className = "actions";

    const focusButton = document.createElement("button");
    focusButton.type = "button";
    focusButton.textContent = "Focus";
    focusButton.disabled = state.windowModel.activeSessionId === session.sessionId;
    focusButton.addEventListener("click", () => {
      state.windowModel.focusSession(session.sessionId);
      renderWindowState();
      scheduleLayoutPersist("focus");
    });
    actions.appendChild(focusButton);

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "warn";
    closeButton.textContent = "Close";
    closeButton.addEventListener("click", () => {
      void closeWindowSession(session.sessionId);
    });
    actions.appendChild(closeButton);

    card.appendChild(actions);
    windowListNode.appendChild(card);
  }
}

function renderWindowState() {
  renderWindowList();
  renderFocusedSessionPanes();
  refreshDerivedSessionState();
}

function showBootError(code, message) {
  setStatus("error", `Boot failed (${code}): ${message}`);
  appendLog("shell", `boot error ${code}: ${message}`, "error");

  state.kernelReady = false;
  state.phaseDebug.running = false;
  state.phaseDebug.currentPhase = null;
  state.sharedIpc.enabled = false;
  state.sharedIpc.endpoint = null;
  state.runtimeMode.transport = "postMessage";
  state.terminal.instanceId = null;
  state.terminal.status = "error";
  state.terminal.busy = false;
  resetTerminalGuardrails();
  updateRuntimeModeNodes();
  renderWindowState();
}

function settlePendingResponse(envelope) {
  const pending = state.pending.get(envelope.requestId);
  if (!pending) {
    return false;
  }

  clearTimeout(pending.timeoutId);
  state.pending.delete(envelope.requestId);

  const payload = envelope.payload ?? {};
  if (payload.ok) {
    pending.resolve(payload.result);
  } else {
    const error = payload.error ?? {
      code: "E_RESPONSE",
      message: "Kernel returned an unknown error response",
    };
    const rejectError = new Error(`${error.code}: ${error.message}`);
    rejectError.details = error.details ?? null;
    pending.reject(rejectError);
  }
  return true;
}

function trySendEnvelopeViaShared(envelope) {
  if (!state.sharedIpc.enabled || !state.sharedIpc.endpoint) {
    return false;
  }
  if (!isSharedEnvelopeSerializable(envelope)) {
    return false;
  }

  let bytes;
  try {
    bytes = encodeSharedEnvelope(envelope);
  } catch {
    return false;
  }

  const wrote = state.sharedIpc.endpoint.outbound.tryWrite(bytes);
  if (!wrote) {
    return false;
  }

  state.worker?.postMessage({ type: "IPC_SHARED_NOTIFY" });
  return true;
}

function drainSharedInboundEnvelopes() {
  if (!state.sharedIpc.enabled || !state.sharedIpc.endpoint) {
    return;
  }

  const frames = state.sharedIpc.endpoint.inbound.drainFrames();
  for (const frame of frames) {
    try {
      const envelope = assertEnvelope(decodeSharedEnvelopeBytes(frame));
      if (typeof envelope.requestId === "string" && settlePendingResponse(envelope)) {
        continue;
      }
      handleKernelEvent(envelope);
    } catch (error) {
      showBootError("E_PROTOCOL", error.message);
      return;
    }
  }
}

function sendRequest(method, payload, transfer = [], timeoutMs = 8000, options = {}) {
  if (!state.worker) {
    return Promise.reject(new Error("Kernel worker is not initialized"));
  }

  const requestId = nextRequestId("shell");
  const fromPrincipal =
    typeof options.fromPrincipal === "string" && options.fromPrincipal.length > 0 ? options.fromPrincipal : "shell";
  const envelope = createEnvelope({
    from: fromPrincipal,
    to: "kernel",
    method,
    requestId,
    payload,
  });

  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      state.pending.delete(requestId);
      reject(new Error(`Timeout waiting for kernel response to ${method}`));
    }, timeoutMs);

    state.pending.set(requestId, {
      resolve,
      reject,
      timeoutId,
    });

    const forcePostMessage = options.forcePostMessage === true;
    if (!forcePostMessage && transfer.length === 0 && trySendEnvelopeViaShared(envelope)) {
      return;
    }
    state.worker.postMessage(envelope, transfer);
  });
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    appendLog("shell", "service worker unavailable; continuing without offline cache");
    return null;
  }

  try {
    const swUrl = new URL("../service-worker.js", import.meta.url);
    const registration = await navigator.serviceWorker.register(swUrl, { scope: "/" });
    state.serviceWorkerRegistration = registration;
    appendLog("shell", "service worker registered");

    registration.addEventListener("updatefound", () => {
      appendLog("shell", "service worker update found; activating", "info");
      if (registration.waiting) {
        registration.waiting.postMessage({ type: "SKIP_WAITING" });
      }
    });

    if (registration.waiting) {
      registration.waiting.postMessage({ type: "SKIP_WAITING" });
    }

    void registration.update().catch(() => {
      appendLog("shell", "service worker update check failed", "warn");
    });

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      appendLog("shell", "service worker controller updated");
    });

    return registration;
  } catch (error) {
    appendLog("shell", `service worker registration failed: ${error.message}`, "warn");
    return null;
  }
}

async function warmServiceWorkerCache(cachePlan) {
  if (!("serviceWorker" in navigator)) {
    return;
  }

  const immutableUrls = Array.isArray(cachePlan?.immutableUrls) ? cachePlan.immutableUrls : [];
  const mutableUrls = Array.isArray(cachePlan?.mutableUrls) ? cachePlan.mutableUrls : [];
  const bootUrls = BOOT_CACHE_URLS.map((value) => new URL(value, window.location.origin).toString());

  const registration = state.serviceWorkerRegistration ?? (await navigator.serviceWorker.ready);
  const target = navigator.serviceWorker.controller ?? registration.active ?? registration.waiting;
  if (!target) {
    appendLog("shell", "service worker ready but no active controller for cache warm", "warn");
    return;
  }

  target.postMessage({
    type: "WARM_PACKAGE_CACHE",
    immutableUrls,
    mutableUrls,
    bootUrls,
  });
  appendLog("shell", `requested cache warm (${immutableUrls.length} immutable assets)`);
}

function markSessionIpc(session, patch) {
  if (!session || typeof session.instanceId !== "string" || session.instanceId.length === 0) {
    return;
  }
  state.windowModel.recordIpcByInstance(session.instanceId, patch);
}

async function installPackage(channel, appId) {
  appendLog("shell", `installing ${appId} from ${channel}`);
  const installResult = await sendRequest("kernel.package.install", { channel, appId });

  const packageRef = installResult.packageRef;
  const manifestShort = packageRef.manifestDigest.slice(0, 12);
  const moduleShort = packageRef.moduleDigest.slice(0, 12);
  appendLog(
    "kernel",
    `installed ${installResult.appId}@${installResult.channel} [${manifestShort} / ${moduleShort}]${
      installResult.reusedAll ? " (reused)" : ""
    }`,
  );

  try {
    await warmServiceWorkerCache(installResult.cachePlan);
  } catch (error) {
    appendLog("shell", `cache warm failed: ${error.message}`, "warn");
  }

  return installResult;
}

async function spawnApp(channel, appId) {
  const installResult = await installPackage(channel, appId);
  const spawnResult = await sendRequest("kernel.spawn", { packageRef: installResult.packageRef });
  appendLog("kernel", `spawned ${spawnResult.instanceId} with [${spawnResult.capabilities.join(", ")}]`);
  return {
    install: installResult,
    spawn: spawnResult,
  };
}

function pushTerminalHistory(commandLine) {
  state.terminal.history.push(commandLine);
  if (state.terminal.history.length > TERMINAL_HISTORY_LIMIT) {
    state.terminal.history.shift();
  }
  state.terminal.historyIndex = state.terminal.history.length;
}

function moveTerminalHistory(direction) {
  if (!Number.isInteger(direction) || direction === 0) {
    return;
  }
  const history = state.terminal.history;
  if (history.length === 0) {
    return;
  }

  const nextIndex = Math.min(history.length, Math.max(0, state.terminal.historyIndex + direction));
  state.terminal.historyIndex = nextIndex;
  if (nextIndex >= history.length) {
    terminalCommandInput.value = "";
    return;
  }
  terminalCommandInput.value = history[nextIndex];
}

function setTerminalBusy(value) {
  state.terminal.busy = Boolean(value);
  renderWindowState();
}

function describeTerminalState() {
  return {
    channel: state.terminal.channel,
    appId: state.terminal.appId,
    instanceId: state.terminal.instanceId,
    status: state.terminal.status,
    cwd: state.terminal.cwd,
    busy: state.terminal.busy,
    stdioSessionCount: state.terminal.stdioSessions.size,
  };
}

function createTerminalExampleWorkspaceReadme() {
  const lines = [
    "# Web Kernel AssemblyScript Examples",
    "",
    `Seeded workspace: ${TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_DIR}`,
    "",
    "Compile + run flow:",
    "1. Pick an example file below.",
    "2. Compile to a new app id in the user channel.",
    "3. Run the compiled app.",
    "4. Edit the source with nano and compile again.",
    "",
    "Examples:",
  ];

  for (const program of TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_PROGRAMS) {
    const sourcePath = `${TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_DIR}/${program.fileName}`;
    lines.push(`- ${program.fileName}: ${program.summary}`);
    lines.push(`  app.compile --lang assemblyscript ${sourcePath} ${program.appId} user`);
    lines.push(`  run ${program.appId} user`);
    lines.push(`  nano ${sourcePath}`);
  }

  lines.push("");
  lines.push("Circle plotting tip:");
  lines.push("- Start a canvas surface with `screen.start user` and `screen.open asm-circle 320 240`.");
  lines.push("- Compile/run `circle_plotter.ts`; terminal auto-canvas will render `circle.pixel X Y` to the active screen.");
  lines.push("- You can also emit `screen.pixel X Y [color]` from your app trace output for direct plotting.");
  lines.push("");
  lines.push("Create your own app:");
  lines.push("- Copy an example into `/home/user_id/apps/<appId>/main.ts` using `nano`.");
  lines.push("- Compile with `app.compile --lang assemblyscript <path> <appId> user`.");
  lines.push("- Publish reruns automatically through the compile flow.");
  return `${lines.join("\n")}\n`;
}

async function ensureTerminalExampleWorkspace(terminalInstanceId) {
  const sendAsTerminal = (method, payload = {}, timeoutMs = 8000) =>
    sendRequest(method, payload, [], timeoutMs, {
      fromPrincipal: terminalInstanceId,
    });

  const ensureDirectory = async (terminalPath, kernelPath) => {
    assertTerminalParentWritePermission(terminalPath, "examples.bootstrap");
    const opened = await sendAsTerminal("kernel.fs.open", {
      path: kernelPath,
      type: "dir",
      create: true,
    });
    if (opened.type !== "dir") {
      throw new Error(`examples.bootstrap: expected directory at ${terminalPath}`);
    }
    registerTerminalPath(terminalPath, "dir");
  };

  const writeUtf8FileIfMissing = async (terminalPath, kernelPath, data) => {
    try {
      const stat = await sendAsTerminal("kernel.fs.stat", {
        path: kernelPath,
      });
      if (stat.type !== "file") {
        throw new Error(`examples.bootstrap: expected file at ${terminalPath}`);
      }
      registerTerminalPath(terminalPath, "file");
      return false;
    } catch (error) {
      const code = getKernelErrorCode(error);
      if (code !== "E_FS_NOT_FOUND") {
        throw error;
      }
    }

    assertTerminalParentWritePermission(terminalPath, "examples.bootstrap");
    await sendAsTerminal("kernel.fs.write", {
      path: kernelPath,
      encoding: "utf8",
      data,
    });
    registerTerminalPath(terminalPath, "file");
    return true;
  };

  const patchUtf8FileIfContains = async (terminalPath, kernelPath, staleText, canonicalText) => {
    let readResult;
    try {
      readResult = await sendAsTerminal("kernel.fs.read", {
        path: kernelPath,
        encoding: "utf8",
      });
    } catch (error) {
      const code = getKernelErrorCode(error);
      if (code === "E_FS_NOT_FOUND") {
        return false;
      }
      throw error;
    }
    const currentData = typeof readResult?.data === "string" ? readResult.data : "";
    if (!currentData.includes(staleText)) {
      return false;
    }
    const nextData = currentData.replace(staleText, canonicalText);
    if (nextData === currentData) {
      return false;
    }
    assertTerminalParentWritePermission(terminalPath, "examples.bootstrap");
    await sendAsTerminal("kernel.fs.write", {
      path: kernelPath,
      encoding: "utf8",
      data: nextData,
    });
    registerTerminalPath(terminalPath, "file");
    return true;
  };

  await ensureDirectory(TERMINAL_EXAMPLE_WORKSPACE_DIR, TERMINAL_EXAMPLE_WORKSPACE_KERNEL_DIR);
  await ensureDirectory(TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_DIR, TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_KERNEL_DIR);

  let createdCount = 0;
  let updatedCount = 0;
  const readmeCreated = await writeUtf8FileIfMissing(
    TERMINAL_EXAMPLE_README_PATH,
    TERMINAL_EXAMPLE_README_KERNEL_PATH,
    createTerminalExampleWorkspaceReadme(),
  );
  if (readmeCreated) {
    createdCount += 1;
  }

  for (const program of TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_PROGRAMS) {
    const terminalPath = `${TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_DIR}/${program.fileName}`;
    const kernelPath = `${TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_KERNEL_DIR}/${program.fileName}`;
    const created = await writeUtf8FileIfMissing(terminalPath, kernelPath, `${program.source}\n`);
    if (created) {
      createdCount += 1;
      continue;
    }

    if (program.fileName === "circle_plotter.ts") {
      const updated = await patchUtf8FileIfContains(
        terminalPath,
        kernelPath,
        CIRCLE_PLOTTER_STALE_DECISION_LINE,
        CIRCLE_PLOTTER_CANONICAL_DECISION_LINE,
      );
      if (updated) {
        updatedCount += 1;
      }
    }
  }

  return {
    workspacePath: TERMINAL_EXAMPLE_WORKSPACE_DIR,
    assemblyScriptPath: TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_DIR,
    createdCount,
    updatedCount,
    totalFiles: TERMINAL_EXAMPLE_ASSEMBLYSCRIPT_PROGRAMS.length + 1,
  };
}

async function ensureTerminalExampleWorkspaceBootstrapped() {
  const terminalInstanceId = state.terminal.instanceId;
  if (typeof terminalInstanceId !== "string" || terminalInstanceId.length === 0) {
    return;
  }
  if (state.terminal.exampleWorkspaceSeededFor === terminalInstanceId) {
    return;
  }

  const seeded = await ensureTerminalExampleWorkspace(terminalInstanceId);
  state.terminal.exampleWorkspaceSeededFor = terminalInstanceId;
  if (seeded.createdCount > 0 || seeded.updatedCount > 0) {
    appendTerminalOutput(
      `# example workspace ready: ${seeded.workspacePath} (${seeded.createdCount} created, ${seeded.updatedCount} updated)`,
    );
  } else {
    appendTerminalOutput(`# example workspace available: ${seeded.workspacePath}`);
  }
  appendLog(
    "terminal",
    `example workspace ready at ${seeded.assemblyScriptPath} (${seeded.createdCount} created, ${seeded.updatedCount} updated, ${seeded.totalFiles} tracked)`,
  );
}

async function ensureTerminalReady({ restart = false } = {}) {
  if (!state.kernelReady) {
    throw new Error("Kernel is not ready");
  }

  if (restart && state.terminal.instanceId) {
    if (state.terminal.editor.instanceId) {
      try {
        await closeTerminalEditorSession({
          discardUnsaved: true,
        });
      } catch (error) {
        appendLog("editor", `restart close failed: ${error.message}`, "warn");
      }
    }
    try {
      await sendRequest("kernel.stop", {
        instanceId: state.terminal.instanceId,
      });
    } catch (error) {
      appendLog("terminal", `restart stop failed: ${error.message}`, "warn");
    }
    state.terminal.instanceId = null;
    resetTerminalGuardrails();
  }

  if (state.terminal.instanceId) {
    try {
      const listed = await sendRequest("kernel.instances.list", {});
      const matching = Array.isArray(listed.instances)
        ? listed.instances.find((entry) => entry.instanceId === state.terminal.instanceId)
        : null;
      if (matching?.status === "running") {
        state.terminal.status = "ready";
        try {
          await ensureTerminalExampleWorkspaceBootstrapped();
        } catch (error) {
          appendLog("terminal", `example workspace bootstrap failed: ${error.message}`, "warn");
        }
        renderWindowState();
        return state.terminal.instanceId;
      }
      state.terminal.instanceId = null;
    } catch (_error) {
      state.terminal.instanceId = null;
    }
  }

  state.terminal.status = "starting";
  renderWindowState();

  const spawned = await spawnApp(state.terminal.channel, state.terminal.appId);
  state.terminal.instanceId = spawned.spawn.instanceId;
  resetTerminalGuardrails();
  state.terminal.instanceId = spawned.spawn.instanceId;
  state.terminal.ownedInstances.add(spawned.spawn.instanceId);
  registerTerminalPath(TERMINAL_HOME_PATH, "dir");
  try {
    await sendRequest(
      "kernel.fs.open",
      {
        path: TERMINAL_HOME_KERNEL_PATH,
        type: "dir",
        create: true,
      },
      [],
      8000,
      {
        fromPrincipal: state.terminal.instanceId,
      },
    );
  } catch (error) {
    appendLog("terminal", `home bootstrap failed: ${error.message}`, "warn");
  }
  try {
    await ensureTerminalExampleWorkspaceBootstrapped();
  } catch (error) {
    appendLog("terminal", `example workspace bootstrap failed: ${error.message}`, "warn");
  }
  state.terminal.status = "ready";
  appendTerminalOutput(`# terminal ready: ${state.terminal.instanceId} (${state.terminal.cwd})`);
  appendLog("terminal", `attached ${state.terminal.instanceId}`);
  renderWindowState();
  return state.terminal.instanceId;
}

async function sendTerminalRequest(method, payload = {}, timeoutMs = 8000) {
  const terminalInstanceId = await ensureTerminalReady();
  return sendRequest(method, payload, [], timeoutMs, {
    fromPrincipal: terminalInstanceId,
  });
}

function assertTerminalReadAccess(pathValue, operationName, typeHint = "file") {
  assertTerminalTraversePermission(pathValue, operationName);
  assertTerminalPermission(pathValue, PERM_READ, operationName, {
    typeHint,
    create: true,
  });
}

function assertTerminalWriteAccess(pathValue, operationName, typeHint = "file") {
  assertTerminalTraversePermission(pathValue, operationName);
  assertTerminalPermission(pathValue, PERM_WRITE, operationName, {
    typeHint,
    create: true,
  });
}

function assertTerminalExecuteAccess(pathValue, operationName, typeHint = "dir") {
  assertTerminalTraversePermission(pathValue, operationName);
  assertTerminalPermission(pathValue, PERM_EXECUTE, operationName, {
    typeHint,
    create: true,
  });
}

function toSortableTimestamp(rawValue) {
  if (typeof rawValue !== "string" || rawValue.length === 0) {
    return Number.NEGATIVE_INFINITY;
  }
  const parsed = Date.parse(rawValue);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function formatHumanReadableSize(sizeValue) {
  const size = Number.isFinite(sizeValue) && sizeValue >= 0 ? sizeValue : 0;
  const units = ["B", "K", "M", "G", "T", "P", "E"];
  let value = size;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = value >= 10 || unitIndex === 0 ? Math.round(value) : Number(value.toFixed(1));
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(/\.0$/u, "");
  return `${text}${units[unitIndex]}`;
}

function formatLsSize(sizeValue, { humanReadable = false } = {}) {
  const size = Number.isFinite(sizeValue) && sizeValue >= 0 ? sizeValue : 0;
  const text = humanReadable ? formatHumanReadableSize(size) : String(size);
  return text.padStart(8, " ");
}

function formatLsLine(entry, { humanReadable = false } = {}) {
  const targetPath = typeof entry?.path === "string" && entry.path.length > 0 ? entry.path : "/";
  const targetType = entry?.type === "dir" ? "dir" : "file";
  const permissions = getTerminalPermissionEntry(targetPath, {
    typeHint: targetType,
    create: true,
  });
  const mode = toModeSymbol(permissions.type, permissions.mode);
  const owner = permissions.owner;
  const group = permissions.group;
  const size = formatLsSize(entry?.size, {
    humanReadable,
  });
  const name =
    typeof entry?.name === "string" && entry.name.length > 0 ? entry.name : getTerminalBasename(targetPath);
  return `${mode} ${owner} ${group} ${size} ${name}`;
}

function encodeUnsignedLeb128(value, fieldName = "value") {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${fieldName} must be a non-negative integer`);
  }

  const encoded = [];
  let remaining = value;
  do {
    let byte = remaining & 0x7f;
    remaining = Math.floor(remaining / 128);
    if (remaining !== 0) {
      byte |= 0x80;
    }
    encoded.push(byte);
  } while (remaining !== 0);

  return encoded;
}

function encodeSignedLeb128(value, fieldName = "value") {
  if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647) {
    throw new Error(`${fieldName} must be a signed 32-bit integer`);
  }

  const encoded = [];
  let remaining = value | 0;
  let hasMore = true;
  while (hasMore) {
    let byte = remaining & 0x7f;
    remaining >>= 7;
    const signBit = byte & 0x40;
    if ((remaining === 0 && signBit === 0) || (remaining === -1 && signBit !== 0)) {
      hasMore = false;
    } else {
      byte |= 0x80;
    }
    encoded.push(byte);
  }
  return encoded;
}

function encodeWasmSection(sectionId, payloadBytes) {
  return [sectionId, ...encodeUnsignedLeb128(payloadBytes.length, `section ${sectionId} length`), ...payloadBytes];
}

function createConstantReturnWasmModule(returnValue) {
  const typeSectionPayload = [...encodeUnsignedLeb128(1), 0x60, 0x00, 0x01, 0x7f];
  const functionSectionPayload = [...encodeUnsignedLeb128(1), ...encodeUnsignedLeb128(0)];

  const exportNameBytes = Array.from(new TextEncoder().encode("main"));
  const exportSectionPayload = [
    ...encodeUnsignedLeb128(1),
    ...encodeUnsignedLeb128(exportNameBytes.length, "export name length"),
    ...exportNameBytes,
    0x00,
    ...encodeUnsignedLeb128(0),
  ];

  const functionBody = [0x00, 0x41, ...encodeSignedLeb128(returnValue, "return value"), 0x0b];
  const codeSectionPayload = [
    ...encodeUnsignedLeb128(1),
    ...encodeUnsignedLeb128(functionBody.length, "function body length"),
    ...functionBody,
  ];

  // Build a minimal valid Wasm module with one exported `main` function.
  const moduleBytes = [
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    ...encodeWasmSection(1, typeSectionPayload),
    ...encodeWasmSection(3, functionSectionPayload),
    ...encodeWasmSection(7, exportSectionPayload),
    ...encodeWasmSection(10, codeSectionPayload),
  ];
  return Uint8Array.from(moduleBytes);
}

function encodeBytesToBase64(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error("Expected Uint8Array for base64 encoding");
  }

  if (typeof btoa === "function") {
    const chunkSize = 0x8000;
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
  }

  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }

  throw new Error("Base64 encoder is unavailable in this host");
}

function parseUserlandCompilerScript(scriptSource, { appId }) {
  if (!TERMINAL_APP_ID_PATTERN.test(appId)) {
    throw new Error(`appId must match ${TERMINAL_APP_ID_PATTERN.toString()}`);
  }
  if (typeof scriptSource !== "string") {
    throw new Error("compiler script must be utf8 text");
  }

  let name = `Compiled User App ${appId}`;
  let version = "0.1.0";
  let description = "Compiled from script via user.compiler.";
  let returnValue = 0;
  let directiveCount = 0;
  let sawCapabilityDirective = false;
  let capabilitySet = new Set(["log", "ipc"]);
  const lines = scriptSource.split(/\r?\n/u);

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const rawLine = lines[lineIndex];
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }

    let tokens;
    try {
      tokens = parseCommandTokens(trimmed);
    } catch (error) {
      throw new Error(`compiler script line ${lineIndex + 1}: ${error.message}`);
    }
    if (tokens.length === 0) {
      continue;
    }

    directiveCount += 1;
    const directive = tokens[0].toLowerCase();
    const args = tokens.slice(1);

    switch (directive) {
      case "id":
      case "app.id": {
        if (args.length !== 1) {
          throw new Error(`compiler script line ${lineIndex + 1}: ${directive} requires exactly one app id`);
        }
        const scriptAppId = args[0];
        if (!TERMINAL_APP_ID_PATTERN.test(scriptAppId)) {
          throw new Error(`compiler script line ${lineIndex + 1}: app id must match ${TERMINAL_APP_ID_PATTERN.toString()}`);
        }
        if (scriptAppId !== appId) {
          throw new Error(
            `compiler script line ${lineIndex + 1}: app id mismatch (expected ${appId}, got ${scriptAppId})`,
          );
        }
        break;
      }
      case "name": {
        if (args.length === 0) {
          throw new Error(`compiler script line ${lineIndex + 1}: name requires a value`);
        }
        name = args.join(" ");
        break;
      }
      case "version": {
        if (args.length !== 1) {
          throw new Error(`compiler script line ${lineIndex + 1}: version requires exactly one value`);
        }
        version = args[0];
        break;
      }
      case "description": {
        if (args.length === 0) {
          throw new Error(`compiler script line ${lineIndex + 1}: description requires a value`);
        }
        description = args.join(" ");
        break;
      }
      case "cap":
      case "capability": {
        if (args.length !== 1) {
          throw new Error(`compiler script line ${lineIndex + 1}: ${directive} requires exactly one capability`);
        }
        const capability = args[0];
        if (!TERMINAL_COMPILER_ALLOWED_CAPABILITIES.includes(capability)) {
          throw new Error(
            `compiler script line ${lineIndex + 1}: unsupported capability '${capability}' (allowed: ${TERMINAL_COMPILER_ALLOWED_CAPABILITIES.join(", ")})`,
          );
        }
        if (!sawCapabilityDirective) {
          capabilitySet = new Set();
          sawCapabilityDirective = true;
        }
        capabilitySet.add(capability);
        break;
      }
      case "return": {
        if (args.length !== 1) {
          throw new Error(`compiler script line ${lineIndex + 1}: return requires exactly one integer`);
        }
        if (!/^-?\d+$/u.test(args[0])) {
          throw new Error(`compiler script line ${lineIndex + 1}: return must be an integer`);
        }
        const parsed = Number.parseInt(args[0], 10);
        if (!Number.isInteger(parsed) || parsed < -2147483648 || parsed > 2147483647) {
          throw new Error(`compiler script line ${lineIndex + 1}: return must fit signed 32-bit range`);
        }
        returnValue = parsed;
        break;
      }
      default:
        throw new Error(`compiler script line ${lineIndex + 1}: unknown directive '${directive}'`);
    }
  }

  const requiredCapabilities = TERMINAL_COMPILER_ALLOWED_CAPABILITIES.filter((capability) =>
    capabilitySet.has(capability),
  );
  if (requiredCapabilities.length === 0) {
    throw new Error("compiler script must declare at least one capability");
  }

  return {
    manifest: {
      id: appId,
      name,
      version,
      entry: "module.wasm",
      requiredCapabilities,
      description,
    },
    returnValue,
    directiveCount,
    requiredCapabilities,
  };
}

function normalizeCompilerLanguage(rawLanguage, fieldName = "app.compile --lang") {
  const normalized = typeof rawLanguage === "string" ? rawLanguage.trim().toLowerCase() : "";
  const mapped = TERMINAL_COMPILER_LANGUAGE_ALIASES[normalized];
  if (!mapped) {
    const supported = Object.keys(TERMINAL_COMPILER_LANGUAGE_ALIASES)
      .sort()
      .join(", ");
    throw new Error(`${fieldName} must be one of: ${supported}`);
  }
  return mapped;
}

function resolveCompilerLanguage(rawLanguage, scriptPath) {
  const normalized = normalizeCompilerLanguage(rawLanguage ?? "auto", "app.compile --lang");
  if (normalized !== "auto") {
    return normalized;
  }
  const lowerPath = String(scriptPath ?? "").toLowerCase();
  if (TERMINAL_COMPILER_ASSEMBLYSCRIPT_EXTENSIONS.some((suffix) => lowerPath.endsWith(suffix))) {
    return "assemblyscript";
  }
  return "wks";
}

function createTerminalMemoryOutputStream() {
  const chunks = [];
  return {
    write(chunk) {
      if (typeof chunk === "string") {
        chunks.push(chunk);
        return;
      }
      if (chunk instanceof Uint8Array) {
        chunks.push(new TextDecoder().decode(chunk));
        return;
      }
      if (ArrayBuffer.isView(chunk)) {
        const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        chunks.push(new TextDecoder().decode(bytes));
        return;
      }
      if (chunk instanceof ArrayBuffer) {
        chunks.push(new TextDecoder().decode(new Uint8Array(chunk)));
      }
    },
    toString() {
      return chunks.join("");
    },
  };
}

function coerceAssemblyScriptBinary(value) {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value) && value.buffer instanceof ArrayBuffer) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function extractAssemblyScriptBinary(result, sourceFileName) {
  if (!result || typeof result !== "object") {
    return null;
  }

  const candidateKeys = [];
  if (typeof sourceFileName === "string" && sourceFileName.length > 0) {
    candidateKeys.push(sourceFileName.replace(/\.(?:[cm]?ts)$/i, ".wasm"));
  }
  candidateKeys.push("module.wasm", "binary", "out.wasm");
  for (const key of candidateKeys) {
    const nextBinary = coerceAssemblyScriptBinary(result[key]);
    if (nextBinary && nextBinary.byteLength > 0) {
      return nextBinary;
    }
  }

  for (const [key, value] of Object.entries(result)) {
    if (key !== "binary" && !key.toLowerCase().endsWith(".wasm")) {
      continue;
    }
    const nextBinary = coerceAssemblyScriptBinary(value);
    if (nextBinary && nextBinary.byteLength > 0) {
      return nextBinary;
    }
  }

  return null;
}

async function loadAssemblyScriptCompiler() {
  if (!assemblyScriptCompilerPromise) {
    assemblyScriptCompilerPromise = import("assemblyscript/asc")
      .then((module) => module?.default ?? module)
      .catch((error) => {
        assemblyScriptCompilerPromise = null;
        const compilerUrl = ASSEMBLYSCRIPT_IMPORT_MAP.imports["assemblyscript/asc"];
        throw new Error(
          `AssemblyScript compiler load failed: ${error.message}. Ensure import-map resolution for ${compilerUrl}.`,
        );
      });
  }
  return assemblyScriptCompilerPromise;
}

function parseAssemblyScriptManifestHints(scriptSource, { appId }) {
  const manifest = {
    id: appId,
    name: `AssemblyScript App ${appId}`,
    version: "0.1.0",
    entry: "module.wasm",
    requiredCapabilities: ["log", "ipc"],
    description: "Compiled from AssemblyScript source via user.compiler.",
  };
  let hintCount = 0;
  const lines = scriptSource.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = /^\s*\/\/\s*kernel\.(name|version|description|capabilities)\s*:\s*(.+?)\s*$/u.exec(line);
    if (!match) {
      continue;
    }

    hintCount += 1;
    const key = match[1];
    const value = match[2];
    if (key === "name") {
      manifest.name = value;
      continue;
    }
    if (key === "version") {
      manifest.version = value;
      continue;
    }
    if (key === "description") {
      manifest.description = value;
      continue;
    }
    if (key === "capabilities") {
      const nextCapabilities = value
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      if (nextCapabilities.length === 0) {
        throw new Error(`AssemblyScript metadata line ${index + 1}: capabilities list cannot be empty`);
      }
      for (const capability of nextCapabilities) {
        if (!TERMINAL_COMPILER_ALLOWED_CAPABILITIES.includes(capability)) {
          throw new Error(
            `AssemblyScript metadata line ${index + 1}: unsupported capability '${capability}' (allowed: ${TERMINAL_COMPILER_ALLOWED_CAPABILITIES.join(", ")})`,
          );
        }
      }
      manifest.requiredCapabilities = TERMINAL_COMPILER_ALLOWED_CAPABILITIES.filter((capability) =>
        nextCapabilities.includes(capability),
      );
    }
  }

  return {
    manifest,
    hintCount,
  };
}

async function compileAssemblyScriptSource(scriptSource, { appId, scriptPath }) {
  if (typeof scriptSource !== "string") {
    throw new Error("AssemblyScript source must be utf8 text");
  }

  const { manifest, hintCount } = parseAssemblyScriptManifestHints(scriptSource, {
    appId,
  });
  const sourceName = typeof scriptPath === "string" && scriptPath.length > 0 ? getTerminalBasename(scriptPath) : "main.ts";
  const sourceFileName = sourceName.endsWith(".ts") ? sourceName : `${sourceName}.ts`;
  const asc = await loadAssemblyScriptCompiler();
  const stdout = createTerminalMemoryOutputStream();
  const stderr = createTerminalMemoryOutputStream();

  let result;
  try {
    result = await asc.compileString(
      {
        [sourceFileName]: scriptSource,
      },
      {
        optimizeLevel: 2,
        shrinkLevel: 1,
        runtime: "stub",
        noAssert: true,
        noEmit: false,
      },
      {
        stdout,
        stderr,
      },
    );
  } catch (error) {
    throw new Error(`AssemblyScript compile failed: ${error.message}`);
  }

  const stdioLines = [stderr.toString(), stdout.toString(), result?.stderr?.toString?.() ?? "", result?.stdout?.toString?.() ?? ""]
    .join("\n")
    .trim();
  if (result?.error) {
    throw new Error(`AssemblyScript compile error: ${result.error.message}${stdioLines.length > 0 ? `\n${stdioLines}` : ""}`);
  }
  const emittedBinary = extractAssemblyScriptBinary(result, sourceFileName);
  if (!(emittedBinary instanceof Uint8Array) || emittedBinary.byteLength === 0) {
    const emittedOutputKeys =
      result && typeof result === "object"
        ? Object.keys(result).filter((key) => !["error", "stdout", "stderr", "stats"].includes(key))
        : [];
    const outputLines = emittedOutputKeys.length > 0 ? `\noutputs: ${emittedOutputKeys.join(", ")}` : "";
    throw new Error(`AssemblyScript compile did not emit wasm bytes${stdioLines.length > 0 ? `\n${stdioLines}` : ""}${outputLines}`);
  }

  return {
    manifest,
    moduleBytes: emittedBinary,
    hintCount,
  };
}

async function executeTerminalCommand(commandLine) {
  const tokens = parseCommandTokens(commandLine);
  if (tokens.length === 0) {
    return null;
  }

  const command = tokens[0].toLowerCase();
  const requireArg = (position, description) => {
    if (tokens.length <= position || tokens[position].length === 0) {
      throw new Error(`Missing argument: ${description}`);
    }
    return tokens[position];
  };
  const resolveFsTarget = (rawPath, options = {}) => {
    const terminalPath = resolveTerminalInputPath(rawPath, options);
    const kernelPath = terminalPathToKernelPath(terminalPath);
    return {
      terminalPath,
      kernelPath,
    };
  };
  const ensureTargetType = async (target) => {
    const stat = await sendTerminalRequest("kernel.fs.stat", {
      path: target.kernelPath,
    });
    registerTerminalPath(target.terminalPath, stat.type === "dir" ? "dir" : "file");
    return stat;
  };
  const ensureWritableFileTarget = async (target, operationName) => {
    const existing = getTerminalPermissionEntry(target.terminalPath, {
      create: false,
    });
    if (existing) {
      if (existing.type === "dir") {
        throw new Error(`EISDIR: cannot write to directory: ${target.terminalPath}`);
      }
      assertTerminalWriteAccess(target.terminalPath, operationName, "file");
      return;
    }
    assertTerminalParentWritePermission(target.terminalPath, operationName);
  };
  const normalizeTerminalAppId = (rawAppId, fieldName = "appId") => {
    const appId = typeof rawAppId === "string" ? rawAppId.trim() : "";
    if (!TERMINAL_APP_ID_PATTERN.test(appId)) {
      throw new Error(
        `${fieldName} must match ${TERMINAL_APP_ID_PATTERN.toString()} (for example user.hello-world)`,
      );
    }
    return appId;
  };
  const normalizeTerminalChannel = (rawChannel, fieldName = "channel") => {
    const channel = typeof rawChannel === "string" ? rawChannel.trim() : "";
    if (!TERMINAL_CHANNEL_PATTERN.test(channel)) {
      throw new Error(`${fieldName} must match ${TERMINAL_CHANNEL_PATTERN.toString()}`);
    }
    return channel;
  };
  const resolveUserlandAppTargets = (appId) => {
    const rootTarget = resolveFsTarget(`${TERMINAL_APP_WORKSPACE_DIR}/${appId}`);
    return {
      root: rootTarget,
      manifest: resolveFsTarget(`${rootTarget.terminalPath}/manifest.json`),
      module: resolveFsTarget(`${rootTarget.terminalPath}/module.wasm`),
      script: resolveFsTarget(`${rootTarget.terminalPath}/main.wks`),
      assemblyScript: resolveFsTarget(`${rootTarget.terminalPath}/main.ts`),
      readme: resolveFsTarget(`${rootTarget.terminalPath}/README.md`),
    };
  };
  const findInstalledPackageRef = async (channel, appId) => {
    const packages = await sendTerminalRequest("kernel.packages.list", {});
    const installs = Array.isArray(packages.installs) ? packages.installs : [];
    const match = installs.find((entry) => entry.channel === channel && entry.appId === appId);
    if (!match) {
      return null;
    }
    return {
      channel: match.channel,
      appId: match.appId,
      manifestDigest: match.manifestDigest,
      moduleDigest: match.moduleDigest,
    };
  };
  const installOrUseInstalledPackage = async (channel, appId) => {
    try {
      return await sendTerminalRequest("kernel.package.install", {
        channel,
        appId,
      });
    } catch (error) {
      const code = getKernelErrorCode(error);
      if (code !== "E_PACKAGE_FETCH" && code !== "E_PACKAGE_POINTER") {
        throw error;
      }
      const packageRef = await findInstalledPackageRef(channel, appId);
      if (!packageRef) {
        throw error;
      }
      appendLog(
        "terminal",
        `install fallback: using locally available package for ${appId}@${channel} (${code})`,
        "warn",
      );
      return {
        channel,
        appId,
        packageRef,
        reusedAll: true,
        localFallback: true,
      };
    }
  };
  const createUserlandManifestTemplate = (appId) => ({
    id: appId,
    name: `User App ${appId}`,
    version: "0.1.0",
    entry: "module.wasm",
    requiredCapabilities: ["log", "ipc"],
    description: "Userland app scaffold created from the terminal app.",
  });
  const publishUserlandApp = async ({ channel, appId, manifest, moduleBase64, manifestPath, modulePath }) =>
    sendTerminalRequest("kernel.package.publish", {
      channel,
      appId,
      manifest,
      module: moduleBase64,
      moduleEncoding: "base64",
      manifestSource: manifestPath,
      moduleSource: modulePath,
    });
  const sendRequestAsPrincipal = (fromPrincipal, method, payload = {}, timeoutMs = 8000) =>
    sendRequest(method, payload, [], timeoutMs, {
      fromPrincipal,
    });
  const createCompilerWorkspaceReadme = ({ appId, channel, scriptPath, language, compilerDetails }) =>
    [
      `# ${appId}`,
      "",
      "Compiled by `user.compiler`.",
      "",
      "Compiler source:",
      `- script: ${scriptPath}`,
      `- language: ${language}`,
      ...Object.entries(compilerDetails ?? {}).map(([key, value]) => `- ${key}: ${value}`),
      "",
      "Next steps:",
      `- run ${appId} ${channel}`,
      `- nano ${TERMINAL_APP_WORKSPACE_DIR}/${appId}/manifest.json`,
      `- app.publish ${appId} ${channel}`,
    ].join("\n");
  const parseAppCompileArguments = (commandTokens) => {
    const options = {
      language: "auto",
    };
    const positional = [];

    for (let index = 1; index < commandTokens.length; index += 1) {
      const token = commandTokens[index];
      if (token === "--lang") {
        if (index + 1 >= commandTokens.length) {
          throw new Error("app.compile: missing value for --lang");
        }
        options.language = commandTokens[index + 1];
        index += 1;
        continue;
      }
      if (token.startsWith("--lang=")) {
        options.language = token.slice("--lang=".length);
        continue;
      }
      if (token.startsWith("-")) {
        throw new Error(`app.compile: unsupported option ${token}`);
      }
      positional.push(token);
    }

    if (positional.length < 2) {
      throw new Error("app.compile usage: app.compile [--lang <wks|assemblyscript>] <scriptPath> <appId> [channel]");
    }
    if (positional.length > 3) {
      throw new Error("app.compile: too many positional arguments");
    }

    return {
      scriptPathRaw: positional[0],
      appIdRaw: positional[1],
      channelRaw: positional[2] ?? DEFAULT_USER_CHANNEL,
      languageRaw: options.language,
    };
  };
  const parseScreenInteger = (rawValue, fieldName, { min = -8192, max = 8192 } = {}) => {
    if (typeof rawValue !== "string" || rawValue.trim().length === 0) {
      throw new Error(`${fieldName} requires an integer value`);
    }
    const parsed = Number.parseInt(rawValue, 10);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
      throw new Error(`${fieldName} must be an integer in range [${min}, ${max}]`);
    }
    return parsed;
  };
  const requireScreenId = (rawScreenId, fieldName = "screenId") => {
    const screenId =
      typeof rawScreenId === "string" && rawScreenId.trim().length > 0
        ? rawScreenId.trim()
        : typeof state.screen.activeScreenId === "string" && state.screen.activeScreenId.length > 0
          ? state.screen.activeScreenId
          : null;
    if (!screenId) {
      throw new Error(`${fieldName} is required (use screen.open first)`);
    }
    return screenId;
  };
  const syncScreenStateAsUserland = async ({ quiet = true } = {}) => {
    if (!state.screen.instanceId) {
      return null;
    }
    const listed = await sendRequestAsPrincipal(state.screen.instanceId, "kernel.screen.list", {
      includeOperations: true,
    });
    applyScreenListSnapshot(listed, {
      replace: true,
    });
    if (!quiet) {
      appendScreenEventLog(`screen sync: ${listed.screenCount ?? state.screen.screens.size} screen(s)`);
    }
    return listed;
  };
  const ensureScreenRuntimeReady = async ({ restart = false, channel = state.screen.channel } = {}) => {
    if (!state.kernelReady) {
      throw new Error("Kernel is not ready");
    }
    const normalizedChannel = normalizeTerminalChannel(channel ?? state.screen.channel, "screen channel");
    state.screen.channel = normalizedChannel;
    if (restart && state.screen.instanceId) {
      try {
        await sendTerminalRequest("kernel.stop", {
          instanceId: state.screen.instanceId,
        });
      } catch (error) {
        appendLog("screen", `restart stop failed: ${error.message}`, "warn");
      }
      state.terminal.ownedInstances.delete(state.screen.instanceId);
      state.screen.instanceId = null;
      state.screen.activeScreenId = null;
      state.screen.screens = new Map();
    }
    if (state.screen.instanceId) {
      try {
        const listed = await sendTerminalRequest("kernel.instances.list", {});
        const instances = Array.isArray(listed.instances) ? listed.instances : [];
        const matching = instances.find((entry) => entry.instanceId === state.screen.instanceId);
        if (matching?.status === "running") {
          state.screen.status = "ready";
          await syncScreenStateAsUserland({
            quiet: true,
          });
          renderWindowState();
          return state.screen.instanceId;
        }
      } catch (_error) {
        // stale screen instance gets replaced below.
      }
      state.terminal.ownedInstances.delete(state.screen.instanceId);
      state.screen.instanceId = null;
      state.screen.activeScreenId = null;
      state.screen.screens = new Map();
    }
    state.screen.status = "starting";
    renderWindowState();
    try {
      const install = await installOrUseInstalledPackage(state.screen.channel, state.screen.appId);
      const spawn = await sendTerminalRequest("kernel.spawn", {
        packageRef: install.packageRef,
      });
      state.screen.instanceId = spawn.instanceId;
      state.screen.status = "ready";
      state.terminal.ownedInstances.add(spawn.instanceId);
      appendScreenEventLog(`screen app ready: ${spawn.instanceId} (${state.screen.channel})`);
      await syncScreenStateAsUserland({
        quiet: true,
      });
      renderWindowState();
      return spawn.instanceId;
    } catch (error) {
      state.screen.status = "error";
      renderWindowState();
      throw error;
    }
  };
  const sendScreenRequest = async (method, payload = {}, timeoutMs = 8000) => {
    const screenInstanceId = await ensureScreenRuntimeReady();
    return sendRequest(method, payload, [], timeoutMs, {
      fromPrincipal: screenInstanceId,
    });
  };

  switch (command) {
    case "help":
      return TERMINAL_HELP_LINES.join("\n");
    case "clear":
      terminalOutputNode.textContent = "";
      return null;
    case "terminal.status":
      return describeTerminalState();
    case "terminal.start":
      await ensureTerminalReady();
      return describeTerminalState();
    case "terminal.restart":
      await ensureTerminalReady({ restart: true });
      return describeTerminalState();
    case "editor.status":
    case "nano.status":
      return describeTerminalEditorState();
    case "editor.save":
    case "nano.save":
      return saveTerminalEditorSession({
        closeAfterSave: false,
      });
    case "editor.close":
    case "nano.close": {
      let discardUnsaved = false;
      for (const option of tokens.slice(1)) {
        if (option === "--discard") {
          discardUnsaved = true;
          continue;
        }
        throw new Error(`editor.close: unsupported option ${option}`);
      }
      return closeTerminalEditorSession({
        discardUnsaved,
      });
    }
    case "nano":
    case "edit": {
      const target = resolveFsTarget(requireArg(1, "path"));
      const channel = normalizeTerminalChannel(tokens[2] ?? DEFAULT_CHANNEL, "nano channel");
      const activeEditor = state.terminal.editor;
      if (activeEditor.instanceId) {
        const sameTarget = activeEditor.filePath === target.terminalPath;
        if (activeEditor.dirty && !sameTarget) {
          throw new Error(
            `editor has unsaved changes in ${activeEditor.filePath}; run editor.save or editor.close --discard first`,
          );
        }
        if (sameTarget) {
          terminalEditorInput?.focus();
          return describeTerminalEditorState();
        }
        await closeTerminalEditorSession({
          discardUnsaved: true,
        });
      }

      let openedExistingFile = true;
      try {
        const stat = await sendTerminalRequest("kernel.fs.stat", {
          path: target.kernelPath,
        });
        if (stat.type === "dir") {
          throw new Error(`EISDIR: cannot edit a directory: ${target.terminalPath}`);
        }
        assertTerminalReadAccess(target.terminalPath, "nano", "file");
        assertTerminalWriteAccess(target.terminalPath, "nano", "file");
        registerTerminalPath(target.terminalPath, "file");
      } catch (error) {
        const code = getKernelErrorCode(error);
        if (code !== "E_FS_NOT_FOUND") {
          throw error;
        }
        openedExistingFile = false;
        assertTerminalParentWritePermission(target.terminalPath, "nano");
      }

      const install = await installOrUseInstalledPackage(channel, DEFAULT_EDITOR_APP_ID);
      let editorInstanceId = null;
      try {
        const spawn = await sendTerminalRequest("kernel.spawn", {
          packageRef: install.packageRef,
        });
        editorInstanceId = spawn.instanceId;
        state.terminal.ownedInstances.add(editorInstanceId);
        let buffer = "";
        if (openedExistingFile) {
          const readResult = await sendRequest(
            "kernel.fs.read",
            {
              path: target.kernelPath,
              encoding: "utf8",
            },
            [],
            8000,
            {
              fromPrincipal: editorInstanceId,
            },
          );
          buffer = readResult.data;
        }
        openTerminalEditorSession({
          appId: install.appId,
          channel: install.channel,
          instanceId: editorInstanceId,
          filePath: target.terminalPath,
          kernelPath: target.kernelPath,
          buffer,
        });
      } catch (error) {
        if (typeof editorInstanceId === "string") {
          try {
            await sendTerminalRequest("kernel.stop", {
              instanceId: editorInstanceId,
            });
          } catch (_stopError) {
            // Editor spawn/read cleanup should not hide the original failure.
          }
          state.terminal.ownedInstances.delete(editorInstanceId);
        }
        throw error;
      }

      return {
        editor: describeTerminalEditorState(),
        openedExistingFile,
      };
    }
    case "whoami":
      return state.terminal.user;
    case "id":
      return `uid=1000(${state.terminal.user}) gid=1000(${state.terminal.group})`;
    case "pwd":
      return state.terminal.cwd;
    case "cd": {
      if (tokens.length > 2) {
        throw new Error("cd: too many arguments");
      }
      const target = resolveFsTarget(tokens[1] ?? TERMINAL_HOME_PATH);
      assertTerminalExecuteAccess(target.terminalPath, "cd", "dir");
      const stat = await ensureTargetType(target);
      if (stat.type !== "dir") {
        throw new Error(`ENOTDIR: not a directory: ${target.terminalPath}`);
      }
      state.terminal.cwd = target.terminalPath;
      return state.terminal.cwd;
    }
    case "ps":
      return sendTerminalRequest("kernel.instances.list", {});
    case "stdio.attach": {
      const instanceId = requireArg(1, "instanceId");
      return attachTerminalStdioSession(instanceId, {
        announce: true,
      });
    }
    case "stdin":
    case "stdio.send": {
      const instanceId = requireArg(1, "instanceId");
      const rawInput = tokens.slice(2).join(" ");
      if (rawInput.length === 0) {
        throw new Error("stdin usage: stdin <instanceId> <text>");
      }
      const payload = rawInput.endsWith("\n") ? rawInput : `${rawInput}\n`;
      return writeTerminalStdin(instanceId, payload);
    }
    case "stdio.detach": {
      const instanceId = requireArg(1, "instanceId");
      return closeTerminalStdioSession(instanceId, {
        quiet: false,
      });
    }
    case "stdio.list":
      return {
        sessions: Array.from(state.terminal.stdioSessions.values()).map((session) =>
          describeTerminalStdioSession(session),
        ),
      };
    case "screen.start": {
      if (tokens.length > 2) {
        throw new Error("screen.start usage: screen.start [channel]");
      }
      await ensureScreenRuntimeReady({
        channel: tokens[1] ?? state.screen.channel,
      });
      await syncScreenStateAsUserland({
        quiet: true,
      });
      return describeScreenState();
    }
    case "screen.restart": {
      if (tokens.length > 2) {
        throw new Error("screen.restart usage: screen.restart [channel]");
      }
      await ensureScreenRuntimeReady({
        restart: true,
        channel: tokens[1] ?? state.screen.channel,
      });
      await syncScreenStateAsUserland({
        quiet: true,
      });
      return describeScreenState();
    }
    case "screen.status":
      if (state.screen.instanceId) {
        await syncScreenStateAsUserland({
          quiet: true,
        });
      }
      return describeScreenState();
    case "screen.list": {
      await ensureScreenRuntimeReady();
      const listed = await syncScreenStateAsUserland({
        quiet: true,
      });
      return {
        ...describeScreenState(),
        kernel: listed,
      };
    }
    case "screen.open": {
      if (tokens.length > 4) {
        throw new Error("screen.open usage: screen.open [name] [width] [height]");
      }
      const name = tokens[1] ?? "screen";
      const width = tokens[2] === undefined ? SCREEN_DEFAULT_WIDTH : parseScreenInteger(tokens[2], "screen.open width", {
        min: 1,
        max: 4096,
      });
      const height =
        tokens[3] === undefined
          ? SCREEN_DEFAULT_HEIGHT
          : parseScreenInteger(tokens[3], "screen.open height", {
              min: 1,
              max: 4096,
            });
      const opened = await sendScreenRequest("kernel.screen.open", {
        name,
        width,
        height,
      });
      await syncScreenStateAsUserland({
        quiet: true,
      });
      appendScreenEventLog(`screen opened: ${opened?.screen?.screenId ?? "unknown"} (${width}x${height})`);
      return opened;
    }
    case "screen.use":
    case "screen.focus": {
      const screenId = requireScreenId(tokens[1], "screen.use screenId");
      const focused = await sendScreenRequest("kernel.screen.focus", {
        screenId,
      });
      await syncScreenStateAsUserland({
        quiet: true,
      });
      appendScreenEventLog(`screen focused: ${screenId}`);
      return focused;
    }
    case "screen.clear": {
      if (tokens.length > 3) {
        throw new Error("screen.clear usage: screen.clear <screenId> [color]");
      }
      const screenId = requireScreenId(tokens[1], "screen.clear screenId");
      const screenRecord = state.screen.screens.get(screenId);
      const color =
        tokens[2] ??
        (typeof screenRecord?.backgroundColor === "string"
          ? screenRecord.backgroundColor
          : SCREEN_DEFAULT_BACKGROUND_COLOR);
      const result = await sendScreenRequest("kernel.screen.draw", {
        screenId,
        operations: [
          {
            kind: "clear",
            color,
          },
        ],
      });
      await syncScreenStateAsUserland({
        quiet: true,
      });
      return result;
    }
    case "screen.rect": {
      if (tokens.length < 6 || tokens.length > 7) {
        throw new Error("screen.rect usage: screen.rect <screenId> <x> <y> <width> <height> [color]");
      }
      const screenId = requireScreenId(tokens[1], "screen.rect screenId");
      const x = parseScreenInteger(tokens[2], "screen.rect x");
      const y = parseScreenInteger(tokens[3], "screen.rect y");
      const width = parseScreenInteger(tokens[4], "screen.rect width", {
        min: 1,
        max: 4096,
      });
      const height = parseScreenInteger(tokens[5], "screen.rect height", {
        min: 1,
        max: 4096,
      });
      const color = tokens[6];
      const result = await sendScreenRequest("kernel.screen.draw", {
        screenId,
        operations: [
          {
            kind: "rect",
            x,
            y,
            width,
            height,
            color,
          },
        ],
      });
      await syncScreenStateAsUserland({
        quiet: true,
      });
      return result;
    }
    case "screen.pixel": {
      if (tokens.length < 4 || tokens.length > 5) {
        throw new Error("screen.pixel usage: screen.pixel <screenId> <x> <y> [color]");
      }
      const screenId = requireScreenId(tokens[1], "screen.pixel screenId");
      const x = parseScreenInteger(tokens[2], "screen.pixel x");
      const y = parseScreenInteger(tokens[3], "screen.pixel y");
      const color = tokens[4];
      const result = await sendScreenRequest("kernel.screen.draw", {
        screenId,
        operations: [
          {
            kind: "pixel",
            x,
            y,
            color,
          },
        ],
      });
      await syncScreenStateAsUserland({
        quiet: true,
      });
      return result;
    }
    case "screen.line": {
      if (tokens.length < 6 || tokens.length > 8) {
        throw new Error("screen.line usage: screen.line <screenId> <x1> <y1> <x2> <y2> [color] [lineWidth]");
      }
      const screenId = requireScreenId(tokens[1], "screen.line screenId");
      const x1 = parseScreenInteger(tokens[2], "screen.line x1");
      const y1 = parseScreenInteger(tokens[3], "screen.line y1");
      const x2 = parseScreenInteger(tokens[4], "screen.line x2");
      const y2 = parseScreenInteger(tokens[5], "screen.line y2");
      const color = tokens[6];
      const lineWidth =
        tokens[7] === undefined ? undefined : parseScreenInteger(tokens[7], "screen.line lineWidth", { min: 1, max: 64 });
      const result = await sendScreenRequest("kernel.screen.draw", {
        screenId,
        operations: [
          {
            kind: "line",
            x1,
            y1,
            x2,
            y2,
            color,
            lineWidth,
          },
        ],
      });
      await syncScreenStateAsUserland({
        quiet: true,
      });
      return result;
    }
    case "screen.text": {
      if (tokens.length < 5) {
        throw new Error("screen.text usage: screen.text <screenId> <x> <y> <text>");
      }
      const screenId = requireScreenId(tokens[1], "screen.text screenId");
      const x = parseScreenInteger(tokens[2], "screen.text x");
      const y = parseScreenInteger(tokens[3], "screen.text y");
      const text = tokens.slice(4).join(" ");
      const result = await sendScreenRequest("kernel.screen.draw", {
        screenId,
        operations: [
          {
            kind: "text",
            x,
            y,
            text,
          },
        ],
      });
      await syncScreenStateAsUserland({
        quiet: true,
      });
      return result;
    }
    case "screen.close": {
      if (tokens.length !== 2) {
        throw new Error("screen.close usage: screen.close <screenId>");
      }
      const screenId = requireScreenId(tokens[1], "screen.close screenId");
      const result = await sendScreenRequest("kernel.screen.close", {
        screenId,
      });
      await syncScreenStateAsUserland({
        quiet: true,
      });
      appendScreenEventLog(`screen closed: ${screenId}`);
      return result;
    }
    case "screen.demo": {
      if (tokens.length > 2) {
        throw new Error("screen.demo usage: screen.demo [screenId]");
      }
      await ensureScreenRuntimeReady();
      let screenId = tokens[1] ?? state.screen.activeScreenId;
      if (!screenId) {
        const opened = await sendScreenRequest("kernel.screen.open", {
          name: "demo",
          width: SCREEN_DEFAULT_WIDTH,
          height: SCREEN_DEFAULT_HEIGHT,
        });
        screenId = opened?.screen?.screenId ?? null;
      }
      screenId = requireScreenId(screenId, "screen.demo screenId");
      const demoResult = await sendScreenRequest("kernel.screen.draw", {
        screenId,
        operations: [
          {
            kind: "clear",
            color: "#0f172a",
          },
          {
            kind: "rect",
            x: 24,
            y: 24,
            width: 592,
            height: 312,
            color: "#111827",
          },
          {
            kind: "rect",
            x: 36,
            y: 52,
            width: 220,
            height: 120,
            color: "#2563eb",
          },
          {
            kind: "line",
            x1: 0,
            y1: 0,
            x2: 639,
            y2: 359,
            color: "#22c55e",
            lineWidth: 2,
          },
          {
            kind: "pixel",
            x: 320,
            y: 180,
            color: "#f97316",
          },
          {
            kind: "text",
            x: 48,
            y: 92,
            text: "web-kernel screen demo",
            color: "#e2e8f0",
            font: "18px 'IBM Plex Mono', monospace",
          },
        ],
      });
      await syncScreenStateAsUserland({
        quiet: true,
      });
      appendScreenEventLog(`screen demo rendered: ${screenId}`);
      return demoResult;
    }
    case "run":
    case "spawn": {
      const appId = normalizeTerminalAppId(requireArg(1, "appId"), "run appId");
      const channel = normalizeTerminalChannel(tokens[2] ?? DEFAULT_CHANNEL, "run channel");
      const install = await installOrUseInstalledPackage(channel, appId);
      const spawn = await sendTerminalRequest("kernel.spawn", {
        packageRef: install.packageRef,
      });
      state.terminal.ownedInstances.add(spawn.instanceId);
      let stdio = {
        attached: false,
        reason: "not-attached",
      };
      try {
        stdio = await attachTerminalStdioSession(spawn.instanceId, {
          announce: true,
        });
      } catch (error) {
        appendLog("terminal", `stdio attach failed for ${spawn.instanceId}: ${error.message}`, "warn");
      }
      return {
        install: {
          channel: install.channel,
          appId: install.appId,
          packageRef: install.packageRef,
          reusedAll: install.reusedAll,
          localFallback: install.localFallback === true,
        },
        spawn,
        stdio,
      };
    }
    case "app.create":
    case "app.init":
    case "mkapp": {
      const appId = normalizeTerminalAppId(requireArg(1, "appId"), "app.create appId");
      const channel = normalizeTerminalChannel(tokens[2] ?? DEFAULT_USER_CHANNEL, "app.create channel");
      const targets = resolveUserlandAppTargets(appId);
      const manifest = createUserlandManifestTemplate(appId);
      const readme = [
        `# ${appId}`,
        "",
        "Created by `user.terminal` scaffold.",
        "",
        "Default capabilities:",
        "- log",
        "- ipc",
        "",
        "Next steps:",
        `- nano ${targets.script.terminalPath}`,
        `- app.compile ${targets.script.terminalPath} ${appId} ${channel}`,
        `- nano ${targets.assemblyScript.terminalPath}`,
        `- app.compile --lang assemblyscript ${targets.assemblyScript.terminalPath} ${appId} ${channel}`,
        "- edit manifest.json to change metadata/capabilities",
        `- app.publish ${appId} ${channel}`,
        `- run ${appId} ${channel}`,
      ].join("\n");

      assertTerminalParentWritePermission(targets.root.terminalPath, "app.create");
      await sendTerminalRequest("kernel.fs.open", {
        path: targets.root.kernelPath,
        type: "dir",
        create: true,
      });
      registerTerminalPath(targets.root.terminalPath, "dir");

      await ensureWritableFileTarget(targets.manifest, "app.create");
      await sendTerminalRequest("kernel.fs.write", {
        path: targets.manifest.kernelPath,
        encoding: "utf8",
        data: JSON.stringify(manifest, null, 2),
      });
      registerTerminalPath(targets.manifest.terminalPath, "file");

      await ensureWritableFileTarget(targets.module, "app.create");
      await sendTerminalRequest("kernel.fs.write", {
        path: targets.module.kernelPath,
        encoding: "base64",
        data: TERMINAL_APP_TEMPLATE_WASM_BASE64,
      });
      registerTerminalPath(targets.module.terminalPath, "file");

      await ensureWritableFileTarget(targets.script, "app.create");
      await sendTerminalRequest("kernel.fs.write", {
        path: targets.script.kernelPath,
        encoding: "utf8",
        data: `${TERMINAL_COMPILER_SCRIPT_TEMPLATE.join("\n")}\n`,
      });
      registerTerminalPath(targets.script.terminalPath, "file");

      await ensureWritableFileTarget(targets.assemblyScript, "app.create");
      await sendTerminalRequest("kernel.fs.write", {
        path: targets.assemblyScript.kernelPath,
        encoding: "utf8",
        data: `${TERMINAL_COMPILER_ASSEMBLYSCRIPT_TEMPLATE.join("\n")}\n`,
      });
      registerTerminalPath(targets.assemblyScript.terminalPath, "file");

      await ensureWritableFileTarget(targets.readme, "app.create");
      await sendTerminalRequest("kernel.fs.write", {
        path: targets.readme.kernelPath,
        encoding: "utf8",
        data: readme,
      });
      registerTerminalPath(targets.readme.terminalPath, "file");

      const publish = await publishUserlandApp({
        channel,
        appId,
        manifest,
        moduleBase64: TERMINAL_APP_TEMPLATE_WASM_BASE64,
        manifestPath: targets.manifest.kernelPath,
        modulePath: targets.module.kernelPath,
      });
      return {
        appId,
        channel,
        workspace: {
          root: targets.root.terminalPath,
          manifest: targets.manifest.terminalPath,
          module: targets.module.terminalPath,
          script: targets.script.terminalPath,
          assemblyScript: targets.assemblyScript.terminalPath,
          readme: targets.readme.terminalPath,
        },
        publish,
      };
    }
    case "app.publish": {
      const appId = normalizeTerminalAppId(requireArg(1, "appId"), "app.publish appId");
      const channel = normalizeTerminalChannel(tokens[2] ?? DEFAULT_USER_CHANNEL, "app.publish channel");
      const targets = resolveUserlandAppTargets(appId);

      assertTerminalReadAccess(targets.manifest.terminalPath, "app.publish", "file");
      assertTerminalReadAccess(targets.module.terminalPath, "app.publish", "file");
      const manifestFile = await sendTerminalRequest("kernel.fs.read", {
        path: targets.manifest.kernelPath,
        encoding: "utf8",
      });
      const moduleFile = await sendTerminalRequest("kernel.fs.read", {
        path: targets.module.kernelPath,
        encoding: "base64",
      });
      registerTerminalPath(targets.manifest.terminalPath, "file");
      registerTerminalPath(targets.module.terminalPath, "file");

      let manifest;
      try {
        manifest = JSON.parse(manifestFile.data);
      } catch (error) {
        throw new Error(`app.publish: manifest parse failed: ${error.message}`);
      }

      const publish = await publishUserlandApp({
        channel,
        appId,
        manifest,
        moduleBase64: moduleFile.data,
        manifestPath: targets.manifest.kernelPath,
        modulePath: targets.module.kernelPath,
      });
      return {
        appId,
        channel,
        workspace: {
          manifest: targets.manifest.terminalPath,
          module: targets.module.terminalPath,
        },
        publish,
      };
    }
    case "app.compile": {
      const parsedArgs = parseAppCompileArguments(tokens);
      const scriptTarget = resolveFsTarget(parsedArgs.scriptPathRaw);
      const appId = normalizeTerminalAppId(parsedArgs.appIdRaw, "app.compile appId");
      const channel = normalizeTerminalChannel(parsedArgs.channelRaw, "app.compile channel");
      const language = resolveCompilerLanguage(parsedArgs.languageRaw, scriptTarget.terminalPath);
      const targets = resolveUserlandAppTargets(appId);

      assertTerminalReadAccess(scriptTarget.terminalPath, "app.compile", "file");
      registerTerminalPath(scriptTarget.terminalPath, "file");
      assertTerminalParentWritePermission(targets.root.terminalPath, "app.compile");
      await ensureWritableFileTarget(targets.manifest, "app.compile");
      await ensureWritableFileTarget(targets.module, "app.compile");
      await ensureWritableFileTarget(targets.readme, "app.compile");

      const compilerInstall = await installOrUseInstalledPackage(DEFAULT_CHANNEL, DEFAULT_COMPILER_APP_ID);
      let compilerInstanceId = null;
      try {
        const compilerSpawn = await sendTerminalRequest("kernel.spawn", {
          packageRef: compilerInstall.packageRef,
        });
        compilerInstanceId = compilerSpawn.instanceId;
        state.terminal.ownedInstances.add(compilerInstanceId);

        const scriptRead = await sendRequestAsPrincipal(compilerInstanceId, "kernel.fs.read", {
          path: scriptTarget.kernelPath,
          encoding: "utf8",
        });
        let compiledManifest;
        let moduleBytes;
        let compilerDetails = {};
        if (language === "wks") {
          const compiled = parseUserlandCompilerScript(scriptRead.data, {
            appId,
          });
          compiledManifest = compiled.manifest;
          moduleBytes = createConstantReturnWasmModule(compiled.returnValue);
          compilerDetails = {
            directives: compiled.directiveCount,
            returnValue: compiled.returnValue,
            capabilities: compiled.requiredCapabilities.join(", "),
          };
        } else if (language === "assemblyscript") {
          const compiled = await compileAssemblyScriptSource(scriptRead.data, {
            appId,
            scriptPath: scriptTarget.terminalPath,
          });
          compiledManifest = compiled.manifest;
          moduleBytes = compiled.moduleBytes;
          compilerDetails = {
            metadataHints: compiled.hintCount,
            capabilities: compiled.manifest.requiredCapabilities.join(", "),
            source: getTerminalBasename(scriptTarget.terminalPath),
          };
        } else {
          throw new Error(`app.compile: unsupported language '${language}'`);
        }

        const moduleBase64 = encodeBytesToBase64(moduleBytes);
        const manifestText = `${JSON.stringify(compiledManifest, null, 2)}\n`;
        const readme = createCompilerWorkspaceReadme({
          appId,
          channel,
          scriptPath: scriptTarget.terminalPath,
          language,
          compilerDetails,
        });

        await sendRequestAsPrincipal(compilerInstanceId, "kernel.fs.open", {
          path: targets.root.kernelPath,
          type: "dir",
          create: true,
        });
        registerTerminalPath(targets.root.terminalPath, "dir");

        await sendRequestAsPrincipal(compilerInstanceId, "kernel.fs.write", {
          path: targets.manifest.kernelPath,
          encoding: "utf8",
          data: manifestText,
        });
        registerTerminalPath(targets.manifest.terminalPath, "file");

        await sendRequestAsPrincipal(compilerInstanceId, "kernel.fs.write", {
          path: targets.module.kernelPath,
          encoding: "base64",
          data: moduleBase64,
        });
        registerTerminalPath(targets.module.terminalPath, "file");

        await sendRequestAsPrincipal(compilerInstanceId, "kernel.fs.write", {
          path: targets.readme.kernelPath,
          encoding: "utf8",
          data: readme,
        });
        registerTerminalPath(targets.readme.terminalPath, "file");

        const publish = await sendRequestAsPrincipal(compilerInstanceId, "kernel.package.publish", {
          channel,
          appId,
          manifest: compiledManifest,
          module: moduleBase64,
          moduleEncoding: "base64",
          manifestSource: targets.manifest.kernelPath,
          moduleSource: targets.module.kernelPath,
        });

        return {
          appId,
          channel,
          compiler: {
            appId: compilerInstall.appId,
            channel: compilerInstall.channel,
            instanceId: compilerInstanceId,
          },
          script: {
            path: scriptTarget.terminalPath,
            language,
            ...compilerDetails,
          },
          workspace: {
            root: targets.root.terminalPath,
            manifest: targets.manifest.terminalPath,
            module: targets.module.terminalPath,
            readme: targets.readme.terminalPath,
          },
          publish,
        };
      } finally {
        if (typeof compilerInstanceId === "string") {
          try {
            await sendTerminalRequest("kernel.stop", {
              instanceId: compilerInstanceId,
            });
          } catch (_error) {
            // Compiler cleanup should not hide compile/publish failures.
          }
          state.terminal.ownedInstances.delete(compilerInstanceId);
        }
      }
    }
    case "kill":
    case "stop": {
      const instanceId = requireArg(1, "instanceId");
      await ensureTerminalReady();
      if (instanceId !== state.terminal.instanceId && !state.terminal.ownedInstances.has(instanceId)) {
        throw new Error(`EPERM: operation not permitted: kill ${instanceId}`);
      }
      const stopped = await sendTerminalRequest("kernel.stop", {
        instanceId,
      });
      await closeTerminalStdioSession(instanceId, {
        quiet: true,
      });
      state.terminal.ownedInstances.delete(instanceId);
      if (instanceId === state.terminal.editor.instanceId) {
        resetTerminalEditorState();
      }
      if (instanceId === state.screen.instanceId) {
        state.screen.instanceId = null;
        state.screen.status = "stopped";
        state.screen.activeScreenId = null;
        state.screen.screens = new Map();
        appendScreenEventLog(`screen app stopped: ${instanceId}`);
      }
      if (instanceId === state.terminal.instanceId) {
        state.terminal.instanceId = null;
        state.terminal.status = "stopped";
      }
      return stopped;
    }
    case "handles":
      return sendTerminalRequest("kernel.handles.list", {
        instanceId: tokens[1] ?? "shell",
      });
    case "ping": {
      const instanceId = requireArg(1, "instanceId");
      const message = tokens.length > 2 ? tokens.slice(2).join(" ") : "ping-from-terminal";
      return sendTerminalRequest("kernel.app.ping", {
        instanceId,
        message,
      });
    }
    case "resolve":
    case "pkg.resolve":
      return sendTerminalRequest("kernel.package.resolve", {
        appId: requireArg(1, "appId"),
        channel: tokens[2] ?? DEFAULT_CHANNEL,
      });
    case "install":
    case "pkg.install":
      return sendTerminalRequest("kernel.package.install", {
        appId: requireArg(1, "appId"),
        channel: tokens[2] ?? DEFAULT_CHANNEL,
      });
    case "packages":
    case "pkg.list":
      return sendTerminalRequest("kernel.packages.list", {});
    case "ls": {
      const options = {
        longFormat: false,
        allEntries: false,
        humanReadable: false,
        sortByTime: false,
      };
      let rawPath = null;
      let stopOptionParsing = false;
      for (const token of tokens.slice(1)) {
        if (!stopOptionParsing && token === "--") {
          stopOptionParsing = true;
          continue;
        }
        if (!stopOptionParsing && token.startsWith("-") && token.length > 1) {
          if (token.startsWith("--")) {
            throw new Error(`ls: unsupported option ${token}`);
          }
          for (const flag of token.slice(1)) {
            if (flag === "l") {
              options.longFormat = true;
              continue;
            }
            if (flag === "a") {
              options.allEntries = true;
              continue;
            }
            if (flag === "h") {
              options.humanReadable = true;
              continue;
            }
            if (flag === "t") {
              options.sortByTime = true;
              continue;
            }
            throw new Error(`ls: unsupported option -${flag}`);
          }
          continue;
        }
        if (rawPath === null) {
          rawPath = token;
          continue;
        }
        throw new Error(`ls: unexpected argument ${token}`);
      }

      const target = resolveFsTarget(rawPath, { fallbackToCwd: true });
      assertTerminalReadAccess(target.terminalPath, "ls", "dir");
      assertTerminalExecuteAccess(target.terminalPath, "ls", "dir");
      registerTerminalPath(target.terminalPath, "dir");
      const listed = await sendTerminalRequest("kernel.fs.list", {
        path: target.kernelPath,
      });

      const listedEntries = Array.isArray(listed.entries)
        ? listed.entries.map((entry) => ({
            ...entry,
            path: kernelPathToTerminalPath(entry.path),
            name: getTerminalBasename(kernelPathToTerminalPath(entry.path)),
          }))
        : [];
      for (const entry of listedEntries) {
        registerTerminalPath(entry.path, entry.type === "dir" ? "dir" : "file");
      }
      let entries = listedEntries;
      if (!options.allEntries) {
        entries = entries.filter((entry) => !entry.name.startsWith("."));
      } else {
        const parentPath = getTerminalDirname(target.terminalPath);
        const syntheticEntries = [
          {
            name: ".",
            path: target.terminalPath,
            kernelPath: target.kernelPath,
            fallbackSize: listedEntries.length,
          },
          {
            name: "..",
            path: parentPath,
            kernelPath: terminalPathToKernelPath(parentPath),
            fallbackSize: 0,
          },
        ];
        for (const synthetic of syntheticEntries) {
          let type = "dir";
          let size = synthetic.fallbackSize;
          let mtime = null;
          try {
            const statResult = await sendTerminalRequest("kernel.fs.stat", {
              path: synthetic.kernelPath,
            });
            type = statResult.type === "dir" ? "dir" : "file";
            size = Number.isFinite(statResult.size) ? statResult.size : size;
            mtime = typeof statResult.mtime === "string" ? statResult.mtime : null;
          } catch (_error) {
            const known = getTerminalPermissionEntry(synthetic.path, {
              typeHint: "dir",
              create: true,
            });
            type = known.type === "file" ? "file" : "dir";
          }
          registerTerminalPath(synthetic.path, type);
          entries.push({
            name: synthetic.name,
            path: synthetic.path,
            type,
            size,
            mtime,
          });
        }
      }
      if (options.sortByTime) {
        entries.sort((left, right) => {
          const leftTime = toSortableTimestamp(left.mtime);
          const rightTime = toSortableTimestamp(right.mtime);
          if (leftTime !== rightTime) {
            return rightTime > leftTime ? 1 : -1;
          }
          return left.name.localeCompare(right.name);
        });
      } else {
        entries.sort((left, right) => left.name.localeCompare(right.name));
      }

      if (options.longFormat) {
        return entries
          .map((entry) =>
            formatLsLine(entry, {
              humanReadable: options.humanReadable,
            }),
          )
          .join("\n");
      }
      return entries.map((entry) => entry.name).join("\n");
    }
    case "stat": {
      const target = resolveFsTarget(requireArg(1, "path"));
      assertTerminalTraversePermission(target.terminalPath, "stat");
      const statResult = await ensureTargetType(target);
      if (statResult.type === "dir") {
        assertTerminalExecuteAccess(target.terminalPath, "stat", "dir");
      } else {
        assertTerminalReadAccess(target.terminalPath, "stat", "file");
      }
      const permEntry = getTerminalPermissionEntry(target.terminalPath, {
        typeHint: statResult.type === "dir" ? "dir" : "file",
        create: true,
      });
      return {
        ...statResult,
        path: target.terminalPath,
        kernelPath: target.kernelPath,
        owner: permEntry.owner,
        group: permEntry.group,
        mode: `0${permEntry.mode.toString(8)}`,
        modeSymbol: toModeSymbol(permEntry.type, permEntry.mode),
      };
    }
    case "cat": {
      const target = resolveFsTarget(requireArg(1, "path"));
      assertTerminalReadAccess(target.terminalPath, "cat", "file");
      const readResult = await sendTerminalRequest("kernel.fs.read", {
        path: target.kernelPath,
        encoding: "utf8",
      });
      registerTerminalPath(target.terminalPath, "file");
      return readResult.data;
    }
    case "touch": {
      const target = resolveFsTarget(requireArg(1, "path"));
      const existing = getTerminalPermissionEntry(target.terminalPath, {
        create: false,
      });
      if (existing) {
        if (existing.type === "dir") {
          throw new Error(`EISDIR: cannot touch directory: ${target.terminalPath}`);
        }
        assertTerminalWriteAccess(target.terminalPath, "touch", "file");
      } else {
        assertTerminalParentWritePermission(target.terminalPath, "touch");
      }
      await sendTerminalRequest("kernel.fs.open", {
        path: target.kernelPath,
        type: "file",
        create: true,
      });
      registerTerminalPath(target.terminalPath, "file");
      return target.terminalPath;
    }
    case "echo": {
      const redirectIndex = tokens.indexOf(">");
      if (redirectIndex === -1) {
        return tokens.slice(1).join(" ");
      }
      if (redirectIndex === tokens.length - 1) {
        throw new Error("echo: missing redirection target");
      }
      const target = resolveFsTarget(tokens[redirectIndex + 1]);
      const text = tokens.slice(1, redirectIndex).join(" ");
      await ensureWritableFileTarget(target, "echo");
      await sendTerminalRequest("kernel.fs.write", {
        path: target.kernelPath,
        encoding: "utf8",
        data: text,
      });
      registerTerminalPath(target.terminalPath, "file");
      return null;
    }
    case "write": {
      const target = resolveFsTarget(requireArg(1, "path"));
      const data = tokens.slice(2).join(" ");
      if (data.length === 0) {
        throw new Error("write requires a text payload");
      }
      await ensureWritableFileTarget(target, "write");
      const writeResult = await sendTerminalRequest("kernel.fs.write", {
        path: target.kernelPath,
        encoding: "utf8",
        data,
      });
      registerTerminalPath(target.terminalPath, "file");
      return {
        ...writeResult,
        path: target.terminalPath,
        kernelPath: target.kernelPath,
      };
    }
    case "mkdir": {
      const target = resolveFsTarget(requireArg(1, "path"));
      assertTerminalParentWritePermission(target.terminalPath, "mkdir");
      const openResult = await sendTerminalRequest("kernel.fs.open", {
        path: target.kernelPath,
        type: "dir",
        create: true,
      });
      registerTerminalPath(target.terminalPath, "dir");
      return {
        ...openResult,
        path: target.terminalPath,
        kernelPath: target.kernelPath,
      };
    }
    case "chmod": {
      const mode = parseModeValue(requireArg(1, "mode"));
      const target = resolveFsTarget(requireArg(2, "path"));
      const statResult = await ensureTargetType(target);
      const entry = getTerminalPermissionEntry(target.terminalPath, {
        typeHint: statResult.type === "dir" ? "dir" : "file",
        create: true,
      });
      if (state.terminal.user !== TERMINAL_ROOT_USER && entry.owner !== state.terminal.user) {
        throw new Error(`EPERM: operation not permitted: chmod ${target.terminalPath}`);
      }
      entry.mode = mode;
      return `${toModeSymbol(entry.type, entry.mode)} ${target.terminalPath}`;
    }
    case "rm": {
      let recursive = false;
      let rawPath = null;
      for (const token of tokens.slice(1)) {
        if (token === "--recursive" || token === "-r") {
          recursive = true;
          continue;
        }
        if (token.startsWith("-")) {
          throw new Error(`rm: unsupported option ${token}`);
        }
        if (rawPath === null) {
          rawPath = token;
          continue;
        }
        throw new Error(`Unexpected argument: ${token}`);
      }
      const target = resolveFsTarget(rawPath);
      assertTerminalParentWritePermission(target.terminalPath, "rm");
      const deleteResult = await sendTerminalRequest("kernel.fs.delete", {
        path: target.kernelPath,
        recursive,
      });
      removeTerminalPathPermissions(target.terminalPath, {
        recursive,
      });
      return {
        ...deleteResult,
        path: target.terminalPath,
        kernelPath: target.kernelPath,
      };
    }
    case "netstat":
    case "net.state":
      return sendTerminalRequest("kernel.net.state", {});
    case "df":
    case "storage.state":
      return sendTerminalRequest("kernel.storage.state", {});
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

async function runTerminalCommand(commandLine, { recordHistory = true } = {}) {
  const raw = typeof commandLine === "string" ? commandLine.trim() : "";
  if (raw.length === 0) {
    return;
  }
  const command = raw.split(/\s+/u, 1)[0]?.toLowerCase() ?? "";

  if (recordHistory) {
    pushTerminalHistory(raw);
  }
  appendTerminalOutput(`${state.terminal.user}@web-kernel:${state.terminal.cwd}$ ${raw}`);
  setTerminalBusy(true);

  try {
    const result = await executeTerminalCommand(raw);
    if (result !== null && result !== undefined) {
      const rendered = typeof result === "string" ? result : safeStringify(result);
      appendTerminalOutput(rendered);
      if (
        (command === "run" || command === "spawn") &&
        result &&
        typeof result === "object" &&
        result.spawn &&
        typeof result.spawn === "object" &&
        !(result.stdio && typeof result.stdio === "object" && result.stdio.attached === true)
      ) {
        appendTerminalSpawnExecution(result.spawn);
      }
      renderInspect(`Terminal: ${raw}`, result);
    }
  } catch (error) {
    appendTerminalOutput(`! ${error.message}`);
    appendLog("terminal", `command failed: ${error.message}`, "error");
  } finally {
    setTerminalBusy(false);
  }
}

async function persistLayoutNow(reason = "update") {
  if (!state.kernelReady || state.isRestoringLayout) {
    return;
  }

  const layoutDoc = state.windowModel.toLayoutDocument();
  try {
    await sendRequest("kernel.fs.write", {
      path: SHELL_LAYOUT_STORAGE_PATH,
      encoding: "utf8",
      data: serializeLayout(layoutDoc),
    });
    appendLog("shell", `layout persisted (${reason})`);
  } catch (error) {
    appendLog("shell", `layout persist failed (${reason}): ${error.message}`, "warn");
  }
}

function scheduleLayoutPersist(reason = "update") {
  if (!state.kernelReady || state.isRestoringLayout) {
    return;
  }
  clearTimeout(state.layoutSaveTimer);
  state.layoutSaveTimer = setTimeout(() => {
    void persistLayoutNow(reason);
  }, LAYOUT_SAVE_DEBOUNCE_MS);
}

async function loadPersistedLayout() {
  const fallbackLayout = createDefaultLayout({
    channel: DEFAULT_CHANNEL,
    pingAppId: DEFAULT_PING_APP_ID,
  });

  let loadedText = "";
  try {
    const readResult = await sendRequest("kernel.fs.read", {
      path: SHELL_LAYOUT_STORAGE_PATH,
      encoding: "utf8",
    });
    loadedText = readResult.data;
  } catch (error) {
    const code = getKernelErrorCode(error);
    if (code !== "E_FS_NOT_FOUND") {
      appendLog("shell", `layout read failed: ${error.message}`, "warn");
    }
  }

  const parsed = parseStoredLayout(loadedText, {
    fallbackLayout,
  });

  state.windowModel.loadLayout(parsed.layout);
  if (parsed.resetReason) {
    appendLog("shell", `layout reset due to corrupt state: ${parsed.resetReason}`, "warn");
    await persistLayoutNow("reset-corrupt");
  }
}

function makeIntentFromSession(session) {
  return {
    sessionId: session.sessionId,
    channel: session.channel,
    appId: session.appId,
    title: session.title,
    role: session.role,
    supportsNet: session.supportsNet,
    restore: session.restore,
  };
}

async function openWindowSession(intent, { sessionId = null, activate = true, persist = true } = {}) {
  if (!state.kernelReady) {
    throw new Error("Kernel is not ready");
  }

  const normalizedIntent = {
    channel: typeof intent.channel === "string" && intent.channel.length > 0 ? intent.channel : DEFAULT_CHANNEL,
    appId: intent.appId,
    title: intent.title ?? intent.appId,
    role: intent.role ?? "custom",
    supportsNet: intent.supportsNet === true,
    restore: intent.restore !== false,
  };

  const session = state.windowModel.openSession(normalizedIntent, {
    sessionId,
    activate,
  });
  renderWindowState();
  if (persist) {
    scheduleLayoutPersist("open");
  }

  try {
    const result = await spawnApp(normalizedIntent.channel, normalizedIntent.appId);
    state.windowModel.attachInstance(session.sessionId, result.spawn.instanceId, {
      capabilities: result.spawn.capabilities,
      status: result.spawn.status,
    });

    markSessionIpc(state.windowModel.getSession(session.sessionId), {
      lastAction: "spawn",
      lastEvent: "spawn.success",
      lastError: null,
      packageRef: result.install.packageRef,
    });

    appendLog("shell", `window opened ${session.sessionId} -> ${result.spawn.instanceId}`);
    renderWindowState();
    if (persist) {
      scheduleLayoutPersist("open-complete");
    }
    return state.windowModel.getSession(session.sessionId);
  } catch (error) {
    state.windowModel.markSessionError(session.sessionId, error.message);
    appendLog("shell", `window open failed (${session.sessionId}): ${error.message}`, "error");
    renderWindowState();
    if (persist) {
      scheduleLayoutPersist("open-error");
    }
    throw error;
  }
}

async function closeWindowSession(sessionId) {
  const session = state.windowModel.getSession(sessionId);
  if (!session) {
    return;
  }

  if (typeof session.instanceId === "string" && session.instanceId.length > 0 && state.kernelReady) {
    try {
      await sendRequest("kernel.stop", {
        instanceId: session.instanceId,
      });
      appendLog("shell", `stopped ${session.instanceId} for ${session.sessionId}`);
    } catch (error) {
      appendLog("shell", `stop failed for ${session.sessionId}: ${error.message}`, "warn");
    }
  }

  state.windowModel.closeSession(sessionId);
  renderWindowState();
  scheduleLayoutPersist("close");
}

async function restoreSessionsFromLayout() {
  state.isRestoringLayout = true;
  const snapshot = state.windowModel.toLayoutDocument();
  const intents = snapshot.sessions.map((session) => makeIntentFromSession(session));
  const preferredActiveSessionId = snapshot.activeSessionId;

  state.windowModel.clearSessions();
  renderWindowState();

  const queue = intents.length > 0 ? intents : createDefaultLayout({
    channel: DEFAULT_CHANNEL,
    pingAppId: DEFAULT_PING_APP_ID,
  }).sessions;

  for (const intent of queue) {
    try {
      await openWindowSession(intent, {
        sessionId: intent.sessionId,
        activate: false,
        persist: false,
      });
    } catch (error) {
      appendLog("shell", `session restore failed for ${intent.appId}: ${error.message}`, "warn");
    }
  }

  if (preferredActiveSessionId && state.windowModel.getSession(preferredActiveSessionId)) {
    state.windowModel.focusSession(preferredActiveSessionId);
  } else {
    const first = state.windowModel.listSessions()[0] ?? null;
    if (first) {
      state.windowModel.focusSession(first.sessionId);
    }
  }

  state.isRestoringLayout = false;
  renderWindowState();
  scheduleLayoutPersist("restore");
}

async function resetLayoutToDefault() {
  if (!state.kernelReady) {
    return;
  }

  state.isRestoringLayout = true;
  const existingSessions = state.windowModel.listSessions();
  for (const session of existingSessions) {
    if (!session.instanceId) {
      continue;
    }
    try {
      await sendRequest("kernel.stop", {
        instanceId: session.instanceId,
      });
    } catch (error) {
      appendLog("shell", `reset stop failed for ${session.instanceId}: ${error.message}`, "warn");
    }
  }

  state.windowModel.loadLayout(
    createDefaultLayout({
      channel: DEFAULT_CHANNEL,
      pingAppId: DEFAULT_PING_APP_ID,
    }),
  );
  state.isRestoringLayout = false;

  await restoreSessionsFromLayout();
  await persistLayoutNow("manual-reset");
  appendLog("shell", "layout reset to default");
}

function requireFocusedNetSession() {
  const focused = state.windowModel.getActiveSession();
  if (!focused) {
    throw new Error("Focus a session first");
  }
  if (!focused.supportsNet) {
    throw new Error("Focused session does not have network capabilities");
  }
  if (!focused.instanceId || focused.status !== "running") {
    throw new Error("Focused net session is not running");
  }
  return focused;
}

function requireFocusedNetConnectionSession() {
  const session = requireFocusedNetSession();
  if (!session.wsConnectionId) {
    throw new Error("Connect a WebSocket for the focused net session first");
  }
  return session;
}

function requirePingSession() {
  const focused = state.windowModel.getActiveSession();
  if (
    focused &&
    focused.role === "ping" &&
    typeof focused.instanceId === "string" &&
    focused.instanceId.length > 0 &&
    focused.status === "running"
  ) {
    return focused;
  }

  const fallback = state.windowModel
    .listSessions()
    .find(
      (session) =>
        session.role === "ping" &&
        typeof session.instanceId === "string" &&
        session.instanceId.length > 0 &&
        session.status === "running",
    );

  if (!fallback) {
    throw new Error("No running ping session is available");
  }
  return fallback;
}

async function spawnNetWindow() {
  if (!state.kernelReady) {
    return;
  }

  const appId = getActiveNetAppId();
  try {
    await openWindowSession({
      channel: DEFAULT_CHANNEL,
      appId,
      title: `Net ${appId}`,
      role: "net",
      supportsNet: true,
      restore: true,
    });
  } catch (error) {
    appendLog("shell", `net app spawn failed: ${error.message}`, "error");
  }
}

async function spawnPingWindow() {
  if (!state.kernelReady) {
    return;
  }
  try {
    await openWindowSession({
      channel: DEFAULT_CHANNEL,
      appId: DEFAULT_PING_APP_ID,
      title: "Ping Demo",
      role: "ping",
      supportsNet: false,
      restore: true,
    });
  } catch (error) {
    appendLog("shell", `ping app spawn failed: ${error.message}`, "error");
  }
}

async function expectKernelError(requestFn, expectedCode) {
  try {
    await requestFn();
    return {
      ok: false,
      detail: `expected ${expectedCode}, request succeeded`,
    };
  } catch (error) {
    const code = getKernelErrorCode(error);
    return {
      ok: code === expectedCode,
      detail: `code=${code ?? "unknown"} (expected ${expectedCode})`,
    };
  }
}

function isRunningSession(session) {
  return (
    session &&
    typeof session.instanceId === "string" &&
    session.instanceId.length > 0 &&
    session.status === "running"
  );
}

async function ensureRunningPingSessionForProbe() {
  const existing = state.windowModel
    .listSessions()
    .find((session) => session.role === "ping" && isRunningSession(session));
  if (existing) {
    return existing;
  }
  return openWindowSession({
    channel: DEFAULT_CHANNEL,
    appId: DEFAULT_PING_APP_ID,
    title: "Ping Demo",
    role: "ping",
    supportsNet: false,
    restore: true,
  });
}

async function ensureRunningNetSessionForProbe() {
  const focused = state.windowModel.getActiveSession();
  if (focused && focused.supportsNet && isRunningSession(focused)) {
    return focused;
  }

  const existing = state.windowModel
    .listSessions()
    .find((session) => session.supportsNet && isRunningSession(session));
  if (existing) {
    state.windowModel.focusSession(existing.sessionId);
    renderWindowState();
    scheduleLayoutPersist("probe-focus-net");
    return existing;
  }

  const appId = getActiveNetAppId();
  return openWindowSession({
    channel: DEFAULT_CHANNEL,
    appId,
    title: `Net ${appId}`,
    role: "net",
    supportsNet: true,
    restore: true,
  });
}

function buildHttpProbePayload(instanceId) {
  const method = httpMethodInput.value;
  const timeoutMs = parseIntField(httpTimeoutInput, 3500);
  const payload = {
    instanceId,
    url: httpUrlInput.value.trim(),
    method,
    headers: {},
    responseEncoding: "utf8",
    timeoutMs,
  };

  const headerName = httpHeaderNameInput.value.trim().toLowerCase();
  const headerValue = httpHeaderValueInput.value;
  if (headerName.length > 0) {
    payload.headers[headerName] = headerValue;
  }

  const bodyText = httpBodyInput.value;
  if (bodyText.length > 0 && method !== "GET") {
    payload.body = bodyText;
    payload.bodyEncoding = "utf8";
    if (!payload.headers["content-type"]) {
      payload.headers["content-type"] = "application/json";
    }
  }
  return payload;
}

async function probePhase0() {
  const checks = [];

  checks.push(
    makeProbeCheck("Single worker bootstrap", workerCountNode.textContent.trim() === "1", `workers=${workerCountNode.textContent.trim()}`),
  );
  checks.push(makeProbeCheck("Kernel ready state", state.kernelReady === true, `status=${statusNode.dataset.state}`));

  const envelope = createEnvelope({
    from: "shell",
    to: "kernel",
    method: "kernel.instances.list",
    requestId: "phase0-probe",
    payload: {},
  });
  const schemaOk =
    envelope.from === "shell" &&
    envelope.to === "kernel" &&
    envelope.method === "kernel.instances.list" &&
    typeof envelope.requestId === "string";
  checks.push(makeProbeCheck("IPC envelope schema available", schemaOk, safeStringify(envelope)));

  const runtimeSnapshot = await sendRequest("kernel.instances.list", {});
  checks.push(
    makeProbeCheck(
      "Runtime inspection endpoint",
      Array.isArray(runtimeSnapshot.instances),
      `instances=${runtimeSnapshot.instances.length}`,
    ),
  );

  const pingSession = await ensureRunningPingSessionForProbe();
  checks.push(
    makeProbeCheck(
      "Ping app spawned and running",
      isRunningSession(pingSession),
      `instanceId=${pingSession.instanceId ?? "none"}`,
    ),
  );

  const handleList = await sendRequest("kernel.handles.list", {
    instanceId: pingSession.instanceId,
  });
  const handleTypes = handleList.handles.map((handle) => handle.type).sort();
  const requiredHandleTypes = ["ipc", "log", "stdin", "stdout", "stderr"];
  const requiredPresent = requiredHandleTypes.every((type) => handleTypes.includes(type));
  const forbiddenPresent = handleTypes.some((type) => type === "proc" || type === "net:http" || type === "net:ws");
  const minimalCaps = requiredPresent && !forbiddenPresent;
  checks.push(makeProbeCheck("Ping app minimal capabilities", minimalCaps, `types=${handleTypes.join(", ")}`));

  const pingResult = await sendRequest("kernel.app.ping", {
    instanceId: pingSession.instanceId,
    message: "phase0-probe",
  });
  checks.push(makeProbeCheck("Ping/pong IPC path", pingResult.reply === "pong", `reply=${pingResult.reply}`));

  return checks;
}

async function probePhase1() {
  const checks = [];
  const pingSession = await ensureRunningPingSessionForProbe();

  const shellHandles = await sendRequest("kernel.handles.list", {
    instanceId: "shell",
  });
  const shellTypes = shellHandles.handles.map((handle) => handle.type).sort();
  checks.push(
    makeProbeCheck(
      "Shell proc/ipc handles present",
      shellTypes.includes("proc") && shellTypes.includes("ipc"),
      `types=${shellTypes.join(", ")}`,
    ),
  );

  const deniedList = await expectKernelError(
    () =>
      sendRequest(
        "kernel.instances.list",
        {},
        [],
        8000,
        {
          fromPrincipal: pingSession.instanceId,
        },
      ),
    "E_CAPABILITY",
  );
  checks.push(makeProbeCheck("Handle rights enforcement", deniedList.ok, deniedList.detail));

  const message = `phase1-probe-${Date.now()}`;
  const sent = await sendRequest("kernel.ipc.send", {
    from: "shell",
    to: pingSession.instanceId,
    message,
    transferHandles: [],
  });
  const recv = await sendRequest("kernel.ipc.recv", {
    endpointId: pingSession.instanceId,
  });
  const roundtripOk = recv.message?.messageId === sent.messageId && recv.message?.payload === message;
  checks.push(
    makeProbeCheck(
      "IPC send/recv path",
      roundtripOk,
      `messageId=${recv.message?.messageId ?? "none"}, queue=${recv.queueDepth}`,
    ),
  );

  const pingHandles = await sendRequest("kernel.handles.list", {
    instanceId: pingSession.instanceId,
  });
  const ipcHandle = pingHandles.handles.find((handle) => handle.type === "ipc");
  if (!ipcHandle) {
    checks.push(makeProbeCheck("Handle transfer rules", false, "ipc handle not found on ping app"));
  } else {
    const duplicateTransfer = await expectKernelError(
      () =>
        sendRequest(
          "kernel.ipc.send",
          {
            from: pingSession.instanceId,
            to: "shell",
            message: "phase1-duplicate-transfer",
            transferHandles: [ipcHandle.handleId, ipcHandle.handleId],
          },
          [],
          8000,
          {
            fromPrincipal: pingSession.instanceId,
          },
        ),
      "E_HANDLE_TRANSFER",
    );
    checks.push(makeProbeCheck("Duplicate transfer handle rejection", duplicateTransfer.ok, duplicateTransfer.detail));
  }

  const listResult = await sendRequest("kernel.instances.list", {});
  const quotaVisible =
    listResult.quotas &&
    Number.isInteger(listResult.quotas.maxMessageBytes) &&
    Number.isInteger(listResult.quotas.maxIpcQueueDepth) &&
    Number.isInteger(listResult.quotas.maxMemoryPages);
  checks.push(
    makeProbeCheck(
      "Quota metadata surfaced",
      quotaVisible,
      `maxMessageBytes=${listResult.quotas?.maxMessageBytes ?? "n/a"}`,
    ),
  );

  return checks;
}

async function probePhase2() {
  const checks = [];
  const storageState = await sendRequest("kernel.storage.state", {});

  const mounts = storageState.mounts ?? {};
  const mountCoverage = Boolean(mounts.tmp) && Boolean(mounts.pkg) && Boolean(mounts.data);
  checks.push(makeProbeCheck("Storage mounts (/tmp, /pkg, /data)", mountCoverage, safeStringify(Object.keys(mounts))));

  const persistenceStatus = storageState.persistence?.status ?? "unknown";
  checks.push(
    makeProbeCheck(
      "Persistence status recorded",
      STORAGE_PERSISTENCE_STATUSES.has(persistenceStatus),
      `status=${persistenceStatus}`,
    ),
  );

  const tmpPath = `/tmp/phase2-probe-${Date.now()}.txt`;
  await sendRequest("kernel.fs.write", {
    path: tmpPath,
    data: "phase2-tmp",
    encoding: "utf8",
  });
  const tmpRead = await sendRequest("kernel.fs.read", {
    path: tmpPath,
    encoding: "utf8",
  });
  checks.push(makeProbeCheck("tmp mount read/write", tmpRead.data === "phase2-tmp", `path=${tmpRead.path}`));

  const immutableWrite = await expectKernelError(
    () =>
      sendRequest("kernel.fs.write", {
        path: "/pkg/phase2-probe.txt",
        data: "immutable-check",
        encoding: "utf8",
      }),
    "E_FS_IMMUTABLE",
  );
  checks.push(makeProbeCheck("/pkg immutability guard", immutableWrite.ok, immutableWrite.detail));

  const markerPath = `/data/phase-debug/phase2-${Date.now()}.txt`;
  await sendRequest("kernel.fs.write", {
    path: markerPath,
    data: "phase2-data-marker",
    encoding: "utf8",
  });
  const exportResult = await sendRequest("kernel.data.export", {});
  const bundleOk =
    exportResult.bundle?.schema === "web-kernel.data.export" &&
    typeof exportResult.bundle?.checksum === "string" &&
    exportResult.bundle.checksum.startsWith("sha256:");
  checks.push(makeProbeCheck("Data export bundle", bundleOk, `bytes=${exportResult.byteLength}`));

  const importResult = await sendRequest("kernel.data.import", {
    bundle: exportResult.bundle,
  });
  checks.push(
    makeProbeCheck(
      "Data import checksum + atomic replace path",
      importResult.checksumVerified === true,
      `imported=${importResult.importedFileCount}`,
    ),
  );

  return checks;
}

async function probePhase3() {
  const checks = [];

  const resolved = await sendRequest("kernel.package.resolve", {
    channel: DEFAULT_CHANNEL,
    appId: DEFAULT_PING_APP_ID,
  });
  const digestPattern = /^[a-f0-9]{64}$/;
  checks.push(
    makeProbeCheck(
      "Channel pointer resolution",
      digestPattern.test(resolved.manifestDigest) && digestPattern.test(resolved.moduleDigest),
      `manifest=${resolved.manifestDigest.slice(0, 12)}, module=${resolved.moduleDigest.slice(0, 12)}`,
    ),
  );

  const installed = await sendRequest("kernel.package.install", {
    channel: DEFAULT_CHANNEL,
    appId: DEFAULT_PING_APP_ID,
  });
  const packageRef = installed.packageRef ?? {};
  const refMatches =
    packageRef.channel === DEFAULT_CHANNEL &&
    packageRef.appId === DEFAULT_PING_APP_ID &&
    packageRef.manifestDigest === resolved.manifestDigest &&
    packageRef.moduleDigest === resolved.moduleDigest;
  checks.push(makeProbeCheck("Digest-addressed install path", refMatches, safeStringify(packageRef)));

  const packages = await sendRequest("kernel.packages.list", {});
  const hasInstall = Array.isArray(packages.installs)
    ? packages.installs.some((entry) => entry.channel === DEFAULT_CHANNEL && entry.appId === DEFAULT_PING_APP_ID)
    : false;
  checks.push(makeProbeCheck("Installed package index visibility", hasInstall, `installCount=${packages.installCount}`));

  const legacySpawn = await expectKernelError(
    () =>
      sendRequest("kernel.spawn", {
        manifest: {
          id: "legacy-inline",
          requiredCapabilities: ["ipc"],
        },
        wasmBytes: new Uint8Array([0, 97, 115, 109]).buffer,
      }),
    "E_SPAWN_SOURCE",
  );
  checks.push(makeProbeCheck("Spawn restricted to packageRef", legacySpawn.ok, legacySpawn.detail));

  if (!("serviceWorker" in navigator)) {
    checks.push(makeProbeCheck("Service Worker optional fallback", true, "unsupported in this host"));
  } else {
    const registration =
      state.serviceWorkerRegistration ??
      (typeof navigator.serviceWorker.getRegistration === "function" ? await navigator.serviceWorker.getRegistration() : null);
    const hasController = Boolean(navigator.serviceWorker.controller);
    checks.push(
      makeProbeCheck(
        "Service Worker registration/update path",
        Boolean(registration || hasController),
        `registration=${Boolean(registration)}, controller=${hasController}`,
      ),
    );
  }

  return checks;
}

async function probePhase4() {
  const checks = [];
  const netSession = await ensureRunningNetSessionForProbe();

  const handles = await sendRequest("kernel.handles.list", {
    instanceId: netSession.instanceId,
  });
  const httpHandle = handles.handles.find((handle) => handle.type === "net:http");
  const wsHandle = handles.handles.find((handle) => handle.type === "net:ws");
  checks.push(
    makeProbeCheck(
      "Capability-gated net handles",
      Boolean(httpHandle) && Boolean(wsHandle),
      `http=${Boolean(httpHandle)}, ws=${Boolean(wsHandle)}`,
    ),
  );
  checks.push(
    makeProbeCheck(
      "Handle policy metadata present",
      Boolean(httpHandle?.policy) && Boolean(wsHandle?.policy),
      `httpPolicy=${Boolean(httpHandle?.policy)}, wsPolicy=${Boolean(wsHandle?.policy)}`,
    ),
  );

  const deniedHttp = await expectKernelError(
    () =>
      sendRequest("kernel.net.http.request", {
        instanceId: netSession.instanceId,
        url: "https://example.com/denied",
        method: "GET",
        responseEncoding: "utf8",
      }),
    "E_NET_POLICY",
  );
  checks.push(makeProbeCheck("HTTP policy enforcement", deniedHttp.ok, deniedHttp.detail));

  const deniedWs = await expectKernelError(
    () =>
      sendRequest("kernel.net.ws.connect", {
        instanceId: netSession.instanceId,
        url: "wss://example.com/socket",
        timeoutMs: 1000,
      }),
    "E_NET_POLICY",
  );
  checks.push(makeProbeCheck("WebSocket policy enforcement", deniedWs.ok, deniedWs.detail));

  try {
    const payload = buildHttpProbePayload(netSession.instanceId);
    const response = await sendRequest("kernel.net.http.request", payload, [], Math.max(8000, payload.timeoutMs + 2500));
    checks.push(
      makeProbeCheck(
        "HTTP execution path",
        Number.isInteger(response.status) && response.status >= 100,
        `status=${response.status}, bytes=${response.body?.byteLength ?? 0}`,
      ),
    );
  } catch (error) {
    const code = getKernelErrorCode(error);
    const deterministicFailureCodes = new Set([
      "E_NET_POLICY",
      "E_NET_FETCH",
      "E_NET_TIMEOUT",
      "E_NET_QUOTA",
      "E_CAPABILITY",
    ]);
    checks.push(
      makeProbeCheck(
        "HTTP execution path",
        deterministicFailureCodes.has(code),
        `code=${code ?? "unknown"} (${summarizeProbeError(error)})`,
      ),
    );
  }

  const netState = await sendRequest("kernel.net.state", {});
  const netStateVisible =
    Number.isInteger(netState.usage?.activeSockets) &&
    Number.isInteger(netState.usage?.activeHttpRequests) &&
    netState.counters &&
    typeof netState.counters === "object";
  checks.push(
    makeProbeCheck(
      "Network observability + quotas",
      netStateVisible,
      `activeSockets=${netState.usage?.activeSockets ?? "n/a"}, inFlight=${netState.usage?.activeHttpRequests ?? "n/a"}`,
    ),
  );

  return checks;
}

async function probePhase5() {
  const checks = [];

  await persistLayoutNow("phase5-probe");
  const layoutRead = await sendRequest("kernel.fs.read", {
    path: SHELL_LAYOUT_STORAGE_PATH,
    encoding: "utf8",
  });
  const parsedLayout = parseStoredLayout(layoutRead.data, {
    fallbackLayout: createDefaultLayout({
      channel: DEFAULT_CHANNEL,
      pingAppId: DEFAULT_PING_APP_ID,
    }),
  });
  checks.push(
    makeProbeCheck(
      "Window layout persistence + recovery",
      parsedLayout.resetReason === null && parsedLayout.layout.sessions.length > 0,
      `sessions=${parsedLayout.layout.sessions.length}`,
    ),
  );

  const snapshot = await sendRequest("kernel.instances.list", {});
  const runtimeMode = snapshot.runtimeMode ?? {};
  const runtimeModeVisible =
    (runtimeMode.selected === "baseline" || runtimeMode.selected === "performance") &&
    (runtimeMode.transport === "postMessage" || runtimeMode.transport === "shared-memory");
  checks.push(
    makeProbeCheck(
      "Runtime mode visibility (baseline/performance)",
      runtimeModeVisible,
      safeStringify({
        requested: runtimeMode.requested,
        selected: runtimeMode.selected,
        transport: runtimeMode.transport,
        reason: runtimeMode.reason,
      }),
    ),
  );

  const performanceFallbackValid =
    runtimeMode.requested !== "performance" ||
    runtimeMode.selected === "performance" ||
    (typeof runtimeMode.reason === "string" && runtimeMode.reason.length > 0);
  checks.push(makeProbeCheck("Performance fallback semantics", performanceFallbackValid, `reason=${runtimeMode.reason ?? "none"}`));

  const signaturePolicy = snapshot.signaturePolicy ?? {};
  const signaturePolicyVisible =
    typeof signaturePolicy.defaultMode === "string" &&
    Array.isArray(signaturePolicy.trustedKeyIds) &&
    Array.isArray(signaturePolicy.channelRules) &&
    Array.isArray(signaturePolicy.appRules);
  checks.push(
    makeProbeCheck(
      "Signature policy descriptor visibility",
      signaturePolicyVisible,
      safeStringify({
        defaultMode: signaturePolicy.defaultMode,
        trustedKeyIds: signaturePolicy.trustedKeyIds,
      }),
    ),
  );

  const probeAppId = `user.phase5-probe-${Date.now()}`;
  const probeChannel = DEFAULT_USER_CHANNEL;
  const probeEditorChannel = DEFAULT_CHANNEL;
  const probeWorkspaceRoot = `${TERMINAL_APP_WORKSPACE_DIR}/${probeAppId}`;
  const compiledProbeAppId = `${probeAppId}-compiled`;
  const compiledProbeWorkspaceRoot = `${TERMINAL_APP_WORKSPACE_DIR}/${compiledProbeAppId}`;
  const probeScriptTerminalPath = `${probeWorkspaceRoot}/main.wks`;
  const probeAssemblyScriptTerminalPath = `${probeWorkspaceRoot}/main.ts`;
  const probeManifestTerminalPath = `${probeWorkspaceRoot}/manifest.json`;
  const probeManifestKernelPath = terminalPathToKernelPath(`${probeWorkspaceRoot}/manifest.json`);
  const probeModuleKernelPath = terminalPathToKernelPath(`${probeWorkspaceRoot}/module.wasm`);
  const probeScriptKernelPath = terminalPathToKernelPath(`${probeWorkspaceRoot}/main.wks`);
  const probeAssemblyScriptKernelPath = terminalPathToKernelPath(`${probeWorkspaceRoot}/main.ts`);
  let spawnedProbeInstanceId = null;
  let spawnedCompiledProbeInstanceId = null;
  let probeScreenId = null;
  try {
    const createResult = await executeTerminalCommand(`app.create ${probeAppId} ${probeChannel}`);
    const createdPackageRef = createResult?.publish?.packageRef ?? null;
    const createOk =
      createdPackageRef?.channel === probeChannel &&
      createdPackageRef?.appId === probeAppId &&
      typeof createdPackageRef?.manifestDigest === "string" &&
      typeof createdPackageRef?.moduleDigest === "string";
    checks.push(
      makeProbeCheck(
        "Terminal app.create scaffold + publish",
        createOk,
        safeStringify({
          appId: probeAppId,
          channel: probeChannel,
          packageRef: createdPackageRef,
        }),
      ),
    );

    const manifestRead = await sendTerminalRequest("kernel.fs.read", {
      path: probeManifestKernelPath,
      encoding: "utf8",
    });
    const moduleRead = await sendTerminalRequest("kernel.fs.read", {
      path: probeModuleKernelPath,
      encoding: "base64",
    });
    const scriptRead = await sendTerminalRequest("kernel.fs.read", {
      path: probeScriptKernelPath,
      encoding: "utf8",
    });
    const assemblyScriptRead = await sendTerminalRequest("kernel.fs.read", {
      path: probeAssemblyScriptKernelPath,
      encoding: "utf8",
    });
    let parsedManifest = null;
    try {
      parsedManifest = JSON.parse(manifestRead.data);
    } catch (_error) {
      parsedManifest = null;
    }
    const workspaceFilesOk =
      parsedManifest?.id === probeAppId &&
      typeof moduleRead.data === "string" &&
      moduleRead.data.length > 0 &&
      typeof scriptRead.data === "string" &&
      scriptRead.data.length > 0 &&
      typeof assemblyScriptRead.data === "string" &&
      assemblyScriptRead.data.length > 0;
    checks.push(
      makeProbeCheck(
        "Terminal scaffold files persisted",
        workspaceFilesOk,
        `manifestId=${parsedManifest?.id ?? "invalid"}, moduleBase64Bytes=${moduleRead.data?.length ?? 0}, scriptBytes=${scriptRead.data?.length ?? 0}, asBytes=${assemblyScriptRead.data?.length ?? 0}`,
      ),
    );

    const nanoResult = await executeTerminalCommand(`nano ${probeManifestTerminalPath} ${probeEditorChannel}`);
    const nanoEditor = nanoResult?.editor ?? null;
    const nanoOpenOk =
      nanoEditor?.filePath === probeManifestTerminalPath &&
      nanoEditor?.language === "json" &&
      typeof nanoEditor?.instanceId === "string" &&
      nanoEditor.instanceId.length > 0;
    checks.push(
      makeProbeCheck(
        "Terminal nano editor open",
        nanoOpenOk,
        safeStringify(nanoEditor),
      ),
    );

    let nanoSaveResult = null;
    let nanoCloseResult = null;
    let nanoPersistedOk = false;
    if (nanoOpenOk) {
      let editedManifest = null;
      try {
        editedManifest = JSON.parse(terminalEditorInput?.value ?? "");
      } catch (_error) {
        editedManifest = null;
      }
      const editedManifestValid = Boolean(editedManifest && typeof editedManifest === "object");
      checks.push(
        makeProbeCheck(
          "Terminal nano buffer parse/edit",
          editedManifestValid,
          `editableJson=${editedManifestValid}`,
        ),
      );

      if (editedManifestValid) {
        editedManifest.description = `Updated by phase5 nano probe (${probeAppId}).`;
        const editedBuffer = `${JSON.stringify(editedManifest, null, 2)}\n`;
        if (terminalEditorInput) {
          terminalEditorInput.value = editedBuffer;
          terminalEditorInput.dispatchEvent(new Event("input", {
            bubbles: true,
          }));
        }
        const dirtyStateOk = state.terminal.editor.dirty === true;
        checks.push(
          makeProbeCheck(
            "Terminal nano dirty state",
            dirtyStateOk,
            `dirty=${state.terminal.editor.dirty}`,
          ),
        );

        nanoSaveResult = await executeTerminalCommand("editor.save");
        const saveOk = nanoSaveResult?.filePath === probeManifestTerminalPath && nanoSaveResult?.dirty === false;
        checks.push(
          makeProbeCheck(
            "Terminal nano save",
            saveOk,
            safeStringify({
              filePath: nanoSaveResult?.filePath,
              dirty: nanoSaveResult?.dirty,
              instanceId: nanoSaveResult?.instanceId,
            }),
          ),
        );

        const manifestAfterNanoSave = await sendTerminalRequest("kernel.fs.read", {
          path: probeManifestKernelPath,
          encoding: "utf8",
        });
        let parsedAfterNanoSave = null;
        try {
          parsedAfterNanoSave = JSON.parse(manifestAfterNanoSave.data);
        } catch (_error) {
          parsedAfterNanoSave = null;
        }
        nanoPersistedOk =
          parsedAfterNanoSave?.description === editedManifest.description &&
          parsedAfterNanoSave?.id === probeAppId;
        checks.push(
          makeProbeCheck(
            "Terminal nano persisted file update",
            nanoPersistedOk,
            `description=${parsedAfterNanoSave?.description ?? "invalid"}`,
          ),
        );

        nanoCloseResult = await executeTerminalCommand("editor.close");
        const closeOk = nanoCloseResult?.closed === true && state.terminal.editor.instanceId === null;
        checks.push(
          makeProbeCheck(
            "Terminal nano close",
            closeOk,
            safeStringify(nanoCloseResult),
          ),
        );
      }
    }

    const runResult = await executeTerminalCommand(`run ${probeAppId} ${probeChannel}`);
    spawnedProbeInstanceId = runResult?.spawn?.instanceId ?? null;
    const runOk =
      typeof spawnedProbeInstanceId === "string" &&
      runResult?.spawn?.appId === probeAppId &&
      runResult?.install?.channel === probeChannel;
    checks.push(
      makeProbeCheck(
        "Terminal run for published app",
        runOk,
        safeStringify(runResult?.spawn ?? null),
      ),
    );

    const compileResult = await executeTerminalCommand(
      `app.compile ${probeScriptTerminalPath} ${compiledProbeAppId} ${probeChannel}`,
    );
    const compiledPackageRef = compileResult?.publish?.packageRef ?? null;
    const compileOk =
      compileResult?.appId === compiledProbeAppId &&
      compileResult?.channel === probeChannel &&
      compiledPackageRef?.appId === compiledProbeAppId &&
      compiledPackageRef?.channel === probeChannel &&
      typeof compiledPackageRef?.manifestDigest === "string" &&
      typeof compiledPackageRef?.moduleDigest === "string";
    checks.push(
      makeProbeCheck(
        "Terminal app.compile script -> wasm publish",
        compileOk,
        safeStringify({
          compiler: compileResult?.compiler ?? null,
          script: compileResult?.script ?? null,
          packageRef: compiledPackageRef,
        }),
      ),
    );

    const compiledRunResult = await executeTerminalCommand(`run ${compiledProbeAppId} ${probeChannel}`);
    spawnedCompiledProbeInstanceId = compiledRunResult?.spawn?.instanceId ?? null;
    const compiledRunOk =
      typeof spawnedCompiledProbeInstanceId === "string" &&
      compiledRunResult?.spawn?.appId === compiledProbeAppId &&
      compiledRunResult?.install?.channel === probeChannel;
    checks.push(
      makeProbeCheck(
        "Terminal run for compiled app",
        compiledRunOk,
        safeStringify(compiledRunResult?.spawn ?? null),
      ),
    );

    const packageState = await sendTerminalRequest("kernel.packages.list", {});
    const publishedIndexed = Array.isArray(packageState.installs)
      ? packageState.installs.some((entry) => entry.channel === probeChannel && entry.appId === probeAppId)
      : false;
    checks.push(
      makeProbeCheck(
        "Published app visible in package index",
        publishedIndexed,
        `appId=${probeAppId}`,
      ),
    );
    const compiledIndexed = Array.isArray(packageState.installs)
      ? packageState.installs.some((entry) => entry.channel === probeChannel && entry.appId === compiledProbeAppId)
      : false;
    checks.push(
      makeProbeCheck(
        "Compiled app visible in package index",
        compiledIndexed,
        `appId=${compiledProbeAppId}`,
      ),
    );

    const screenStartResult = await executeTerminalCommand("screen.start");
    const screenStartOk =
      typeof screenStartResult?.instanceId === "string" &&
      screenStartResult.instanceId.length > 0 &&
      screenStartResult.status === "ready";
    checks.push(
      makeProbeCheck(
        "Userland screen app bootstrap",
        screenStartOk,
        safeStringify({
          instanceId: screenStartResult?.instanceId,
          status: screenStartResult?.status,
          screenCount: screenStartResult?.screenCount,
        }),
      ),
    );

    const screenOpenResult = await executeTerminalCommand(`screen.open ${probeAppId} 320 180`);
    probeScreenId = screenOpenResult?.screen?.screenId ?? null;
    const screenOpenOk =
      typeof probeScreenId === "string" &&
      screenOpenResult?.screen?.width === 320 &&
      screenOpenResult?.screen?.height === 180;
    checks.push(
      makeProbeCheck(
        "Userland screen surface open",
        screenOpenOk,
        safeStringify(screenOpenResult?.screen ?? null),
      ),
    );

    if (screenOpenOk) {
      const screenDemoResult = await executeTerminalCommand(`screen.demo ${probeScreenId}`);
      const screenDemoOk =
        screenDemoResult?.screen?.screenId === probeScreenId &&
        screenDemoResult?.appliedOperationCount >= 1;
      checks.push(
        makeProbeCheck(
          "Userland screen draw pipeline",
          screenDemoOk,
          safeStringify({
            screenId: probeScreenId,
            appliedOperationCount: screenDemoResult?.appliedOperationCount,
            droppedOperationCount: screenDemoResult?.droppedOperationCount,
          }),
        ),
      );

      const screenListResult = await executeTerminalCommand("screen.list");
      const screenListed =
        Array.isArray(screenListResult?.screens) &&
        screenListResult.screens.some((screen) => screen.screenId === probeScreenId);
      const canvasStateVisible =
        state.screen.activeScreenId === probeScreenId &&
        state.screen.screens.has(probeScreenId) &&
        state.screen.screens.get(probeScreenId)?.operations?.length > 0;
      checks.push(
        makeProbeCheck(
          "Screen state visibility in terminal + canvas",
          screenListed && canvasStateVisible,
          safeStringify({
            listed: screenListed,
            activeScreenId: state.screen.activeScreenId,
            operationCount: state.screen.screens.get(probeScreenId)?.operations?.length ?? 0,
          }),
        ),
      );
    }
  } catch (error) {
    checks.push(
      makeProbeCheck(
        "Terminal app factory flow",
        false,
        summarizeProbeError(error),
      ),
    );
  } finally {
    if (typeof spawnedCompiledProbeInstanceId === "string") {
      try {
        await sendTerminalRequest("kernel.stop", {
          instanceId: spawnedCompiledProbeInstanceId,
        });
      } catch (_error) {
        // Probe cleanup should not fail the phase by itself.
      }
      state.terminal.ownedInstances.delete(spawnedCompiledProbeInstanceId);
    }

    if (typeof spawnedProbeInstanceId === "string") {
      try {
        await sendTerminalRequest("kernel.stop", {
          instanceId: spawnedProbeInstanceId,
        });
      } catch (_error) {
        // Probe cleanup should not fail the phase by itself.
      }
      state.terminal.ownedInstances.delete(spawnedProbeInstanceId);
    }

    if (typeof probeScreenId === "string") {
      try {
        await executeTerminalCommand(`screen.close ${probeScreenId}`);
      } catch (_error) {
        // Probe cleanup should not fail the phase by itself.
      }
    }

    if (
      typeof state.terminal.editor.instanceId === "string" &&
      state.terminal.editor.filePath === probeManifestTerminalPath
    ) {
      try {
        await closeTerminalEditorSession({
          discardUnsaved: true,
        });
      } catch (_error) {
        // Probe cleanup should not fail the phase by itself.
      }
    }

    try {
      await executeTerminalCommand(`rm -r ${probeWorkspaceRoot}`);
    } catch (_error) {
      // Probe cleanup should not fail the phase by itself.
    }
    try {
      await executeTerminalCommand(`rm -r ${compiledProbeWorkspaceRoot}`);
    } catch (_error) {
      // Probe cleanup should not fail the phase by itself.
    }
  }

  const sessionCountBefore = state.windowModel.listSessions().length;
  let probeSessionRoundtrip = false;
  try {
    const probeSession = state.windowModel.openSession(
      {
        channel: DEFAULT_CHANNEL,
        appId: DEFAULT_PING_APP_ID,
        title: "Probe Session",
        role: "custom",
        supportsNet: false,
        restore: false,
      },
      {
        activate: false,
      },
    );
    state.windowModel.closeSession(probeSession.sessionId);
    probeSessionRoundtrip = state.windowModel.listSessions().length === sessionCountBefore;
  } catch (_error) {
    probeSessionRoundtrip = false;
  }
  checks.push(
    makeProbeCheck(
      "Shell window model open/close transitions",
      probeSessionRoundtrip,
      `sessionCount=${state.windowModel.listSessions().length}`,
    ),
  );
  renderWindowState();

  return checks;
}

const PHASE_PROBE_RUNNERS = Object.freeze({
  "0": probePhase0,
  "1": probePhase1,
  "2": probePhase2,
  "3": probePhase3,
  "4": probePhase4,
  "5": probePhase5,
});

async function executePhaseProbe(phaseId) {
  const runner = PHASE_PROBE_RUNNERS[phaseId];
  if (typeof runner !== "function") {
    return [makeProbeCheck("Probe runner present", false, `missing runner for phase ${phaseId}`)];
  }
  return runner();
}

async function runPhaseProbe(phaseId) {
  if (!state.kernelReady || state.phaseDebug.running) {
    return;
  }

  state.phaseDebug.running = true;
  state.phaseDebug.currentPhase = phaseId;
  renderWindowState();
  setPhaseProbeRunning(phaseId);

  const startedAt = new Date().toISOString();
  try {
    const checks = await executePhaseProbe(phaseId);
    const finishedAt = new Date().toISOString();
    setPhaseProbeResult(phaseId, {
      checks,
      startedAt,
      finishedAt,
    });
    const passCount = checks.filter((check) => check.ok).length;
    appendLog("phase", `phase ${phaseId} probe complete (${passCount}/${checks.length} checks passed)`);
  } catch (error) {
    const finishedAt = new Date().toISOString();
    setPhaseProbeResult(phaseId, {
      checks: [makeProbeCheck("Probe execution", false, summarizeProbeError(error))],
      startedAt,
      finishedAt,
    });
    appendLog("phase", `phase ${phaseId} probe failed: ${summarizeProbeError(error)}`, "error");
  } finally {
    state.phaseDebug.running = false;
    state.phaseDebug.currentPhase = null;
    renderWindowState();
  }
}

async function runAllPhaseProbes() {
  if (!state.kernelReady || state.phaseDebug.running) {
    return;
  }

  state.phaseDebug.running = true;
  state.phaseDebug.currentPhase = "all";
  renderWindowState();
  appendLog("phase", "starting full phase probe run");

  try {
    for (const phaseId of PHASE_IDS) {
      setPhaseProbeRunning(phaseId);
      const startedAt = new Date().toISOString();
      try {
        const checks = await executePhaseProbe(phaseId);
        const finishedAt = new Date().toISOString();
        setPhaseProbeResult(phaseId, {
          checks,
          startedAt,
          finishedAt,
        });
        const passCount = checks.filter((check) => check.ok).length;
        appendLog("phase", `phase ${phaseId} probe complete (${passCount}/${checks.length} checks passed)`);
      } catch (error) {
        const finishedAt = new Date().toISOString();
        setPhaseProbeResult(phaseId, {
          checks: [makeProbeCheck("Probe execution", false, summarizeProbeError(error))],
          startedAt,
          finishedAt,
        });
        appendLog("phase", `phase ${phaseId} probe failed: ${summarizeProbeError(error)}`, "error");
      }
    }
  } finally {
    state.phaseDebug.running = false;
    state.phaseDebug.currentPhase = null;
    renderWindowState();
  }
}

function applyRuntimeModeFromReady(payload) {
  if (!payload || typeof payload !== "object") {
    updateRuntimeModeNodes();
    return;
  }

  const runtimeMode = payload.runtimeMode;
  if (!runtimeMode || typeof runtimeMode !== "object") {
    updateRuntimeModeNodes();
    return;
  }

  if (runtimeMode.requested === "performance" || runtimeMode.requested === "baseline") {
    state.runtimeMode.requested = runtimeMode.requested;
  }
  if (runtimeMode.selected === "performance" || runtimeMode.selected === "baseline") {
    state.runtimeMode.selected = runtimeMode.selected;
  }
  if (runtimeMode.transport === "shared-memory" || runtimeMode.transport === "postMessage") {
    state.runtimeMode.transport = runtimeMode.transport;
  }
  if (typeof runtimeMode.reason === "string") {
    state.runtimeMode.reason = runtimeMode.reason;
  }
  if (typeof runtimeMode.crossOriginIsolated === "boolean") {
    state.runtimeMode.crossOriginIsolated = runtimeMode.crossOriginIsolated;
  }

  updateRuntimeModeNodes();
}

async function maybeEnableSharedIpcTransport() {
  if (state.runtimeMode.selected !== "performance") {
    return false;
  }
  if (state.sharedIpc.enabled) {
    return true;
  }
  if (!state.runtimeMode.crossOriginIsolated) {
    appendLog("shell", "performance mode requested but crossOriginIsolated is false; using postMessage fallback", "warn");
    return false;
  }

  let bootstrap;
  let endpoint;
  try {
    bootstrap = createSharedIpcBootstrap();
    endpoint = createSharedIpcEndpoint(bootstrap, "shell");
  } catch (error) {
    appendLog("shell", `shared IPC bootstrap unavailable: ${error.message}`, "warn");
    return false;
  }

  try {
    const result = await sendRequest(
      "worker.ipc.shared.init",
      {
        bootstrap,
      },
      [],
      8000,
      {
        forcePostMessage: true,
      },
    );

    if (!result?.enabled) {
      appendLog("shell", "shared IPC init declined by worker; using postMessage fallback", "warn");
      return false;
    }

    state.sharedIpc.endpoint = endpoint;
    state.sharedIpc.enabled = true;
    state.runtimeMode.transport = "shared-memory";
    applyRuntimeModeFromReady({
      runtimeMode: result.runtimeMode,
    });
    updateRuntimeModeNodes();
    appendLog("shell", "shared-memory IPC fast path enabled");
    drainSharedInboundEnvelopes();
    return true;
  } catch (error) {
    appendLog("shell", `shared IPC init failed: ${error.message}`, "warn");
    return false;
  }
}

async function handleWorkerReady(payload) {
  appendLog("kernel", `worker.ready (${payload.bootSessionId})`);
  applyRuntimeModeFromReady(payload);

  await sendRequest("worker.ack", { shell: "shell-ui" });
  appendLog("shell", "worker acked");
  await maybeEnableSharedIpcTransport();

  state.kernelReady = true;
  state.terminal.status = "initializing";
  renderWindowState();

  setStatus("ready", "Kernel ready. Restoring shell layout...");
  artifactNode.textContent = "restoring";

  await loadPersistedLayout();
  await restoreSessionsFromLayout();

  try {
    await ensureTerminalReady();
  } catch (error) {
    state.terminal.status = "error";
    appendLog("terminal", `bootstrap failed: ${error.message}`, "warn");
    appendTerminalOutput(`# terminal bootstrap failed: ${error.message}`);
    renderWindowState();
  }

  try {
    await refreshScreenStateFromKernel({
      quiet: true,
    });
  } catch (error) {
    appendLog("screen", `initial sync failed: ${error.message}`, "warn");
  }

  const active = state.windowModel.getActiveSession();
  if (active) {
    setStatus("ready", `Kernel ready. Active: ${active.title}`);
  } else {
    setStatus("ready", "Kernel ready. No active sessions.");
  }

  renderInspect("Kernel Boot", {
    runtimeMode: state.runtimeMode,
    sessions: state.windowModel.toLayoutDocument().sessions,
  });
}

function handleKernelEvent(envelope) {
  switch (envelope.method) {
    case "worker.ready":
      handleWorkerReady(envelope.payload).catch((error) => {
        showBootError("E_BOOT_SEQUENCE", error.message);
      });
      break;
    case "worker.error":
      showBootError(envelope.payload?.code ?? "E_BOOT", envelope.payload?.message ?? "Unknown boot error");
      break;
    case "app.lifecycle": {
      const instanceId = envelope.payload?.instanceId;
      const status = envelope.payload?.status;
      if (typeof instanceId === "string" && typeof status === "string") {
        state.windowModel.markStatusByInstance(instanceId, status);
        if (state.terminal.instanceId === instanceId) {
          if (status === "running") {
            state.terminal.status = "ready";
          } else {
            state.terminal.status = status;
            state.terminal.instanceId = null;
          }
        }
        if (state.terminal.editor.instanceId === instanceId && status !== "running") {
          appendTerminalOutput(`# editor session ended: ${instanceId} (${status})`);
          state.terminal.ownedInstances.delete(instanceId);
          resetTerminalEditorState();
        }
        if (status !== "running" && state.terminal.stdioSessions.has(instanceId)) {
          void closeTerminalStdioSession(instanceId, {
            quiet: true,
          });
        }
        if (state.screen.instanceId === instanceId) {
          if (status === "running") {
            state.screen.status = "ready";
          } else {
            state.screen.status = status;
            state.terminal.ownedInstances.delete(instanceId);
            state.screen.instanceId = null;
            state.screen.activeScreenId = null;
            state.screen.screens = new Map();
            appendScreenEventLog(`screen app lifecycle: ${instanceId} -> ${status}`);
          }
        }
      }
      renderWindowState();
      appendLog("kernel", `lifecycle ${instanceId} -> ${status}`);
      break;
    }
    case "log.event": {
      const payload = envelope.payload ?? {};
      appendLog(payload.instanceId ?? "app", payload.message ?? "log event", payload.level ?? "info");
      if (typeof payload.instanceId === "string") {
        state.windowModel.recordLogByInstance(payload.instanceId, {
          timestamp: payload.timestamp,
          source: payload.instanceId,
          level: payload.level,
          message: payload.message,
        });
      }
      renderWindowState();
      break;
    }
    case "runtime.package":
      appendLog(
        "package",
        `${envelope.payload?.event ?? "event"}${envelope.payload?.code ? ` (${envelope.payload.code})` : ""}`,
        envelope.payload?.code ? "warn" : "info",
      );
      break;
    case "runtime.net": {
      const payload = envelope.payload ?? {};
      appendLog("net", summarizeNetEvent(payload), payload.code ? "warn" : "info");

      if (typeof payload.instanceId === "string") {
        state.windowModel.recordIpcByInstance(payload.instanceId, {
          lastAction: payload.event,
          lastEvent: payload.event,
          lastError: payload.code ? `${payload.code}: ${payload.message ?? "network error"}` : null,
          lastConnectionId: payload.connectionId ?? null,
          lastQueueDepth: payload.queueDepth ?? null,
        });

        if (payload.event === "ws.close" && typeof payload.connectionId === "string") {
          const session = state.windowModel.getSessionByInstance(payload.instanceId);
          if (session && session.wsConnectionId === payload.connectionId) {
            state.windowModel.setSessionWsConnection(session.sessionId, null);
          }
        }
      }

      renderWindowState();
      break;
    }
    case "runtime.stdio": {
      const payload = envelope.payload ?? {};
      const reason = payload.reason ? ` (${payload.reason})` : "";
      const subject = payload.instanceId ?? payload.ownerId ?? "unknown";
      appendLog("stdio", `${payload.event ?? "event"} ${subject}${reason}`);
      break;
    }
    case "runtime.screen": {
      const payload = envelope.payload ?? {};
      appendLog("screen", `${payload.event ?? "event"} (${payload.screenId ?? payload.activeScreenId ?? "n/a"})`);
      appendScreenEventLog(
        `${payload.event ?? "event"}${payload.screenId ? ` ${payload.screenId}` : ""}${
          payload.reason ? ` (${payload.reason})` : ""
        }`,
      );
      const handled = applyRuntimeScreenEvent(payload);
      if (!handled) {
        void refreshScreenStateFromKernel({
          quiet: true,
        }).catch((error) => {
          appendLog("screen", `event sync failed: ${error.message}`, "warn");
        });
      }
      break;
    }
    default:
      appendLog("kernel", `event ${envelope.method}`);
      break;
  }
}

function initializeWorker() {
  const previousScreenAppId = state.screen.appId;
  const previousScreenChannel = state.screen.channel;
  state.sharedIpc.enabled = false;
  state.sharedIpc.endpoint = null;
  state.runtimeMode.transport = "postMessage";
  state.terminal.instanceId = null;
  state.terminal.status = "booting";
  state.terminal.busy = false;
  state.screen = createInitialScreenState();
  state.screen.appId = previousScreenAppId;
  state.screen.channel = previousScreenChannel;
  if (screenLogNode) {
    screenLogNode.textContent = "No screen events yet. Use `screen.start` and `screen.open` in terminal.";
  }
  resetTerminalGuardrails();
  updateRuntimeModeNodes();

  const workerUrl = new URL("../worker/kernel.worker.js", import.meta.url);
  const currentParams = new URL(window.location.href).searchParams;
  if (currentParams.get("failBoot") === "1") {
    workerUrl.searchParams.set("failBoot", "1");
  }
  if (state.runtimeMode.requested === "performance") {
    workerUrl.searchParams.set("mode", "performance");
  }

  state.worker = new Worker(workerUrl, { type: "module" });
  workerCountNode.textContent = "1";

  state.worker.onmessage = (event) => {
    if (event.data && typeof event.data === "object" && event.data.type === "IPC_SHARED_NOTIFY") {
      drainSharedInboundEnvelopes();
      return;
    }

    try {
      const envelope = assertEnvelope(event.data);
      if (typeof envelope.requestId === "string" && settlePendingResponse(envelope)) {
        return;
      }
      handleKernelEvent(envelope);
    } catch (error) {
      showBootError("E_PROTOCOL", error.message);
    }
  };

  state.worker.onmessageerror = () => {
    showBootError("E_MESSAGE", "Failed to deserialize worker message");
  };

  state.worker.onerror = (event) => {
    showBootError("E_WORKER", event.message || "Uncaught worker error");
  };
}

pingButton.addEventListener("click", async () => {
  if (!state.kernelReady) {
    return;
  }

  let session;
  try {
    session = requirePingSession();
  } catch (error) {
    appendLog("shell", error.message, "warn");
    return;
  }

  state.pingCount += 1;
  const message = `ping-${state.pingCount}`;
  try {
    const response = await sendRequest("kernel.app.ping", {
      instanceId: session.instanceId,
      message,
    });

    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ping",
      lastEvent: "pong",
      lastError: null,
      lastMessage: response.reply,
      pingCount: (session.ipc.pingCount ?? 0) + 1,
    });

    appendLog("shell", `${message} -> ${response.reply}`);
    renderInspect("Ping Result", response);
    renderWindowState();
  } catch (error) {
    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ping",
      lastError: error.message,
    });
    appendLog("shell", `ping failed: ${error.message}`, "error");
    renderWindowState();
  }
});

spawnNetButton.addEventListener("click", () => {
  void spawnNetWindow();
});

openPingWindowButton.addEventListener("click", () => {
  void spawnPingWindow();
});

openNetWindowButton.addEventListener("click", () => {
  void spawnNetWindow();
});

resetLayoutButton.addEventListener("click", () => {
  void resetLayoutToDefault();
});

phaseRunAllButton.addEventListener("click", () => {
  void runAllPhaseProbes();
});

phase0Button.addEventListener("click", () => {
  void runPhaseProbe("0");
});

phase1Button.addEventListener("click", () => {
  void runPhaseProbe("1");
});

phase2Button.addEventListener("click", () => {
  void runPhaseProbe("2");
});

phase3Button.addEventListener("click", () => {
  void runPhaseProbe("3");
});

phase4Button.addEventListener("click", () => {
  void runPhaseProbe("4");
});

phase5Button.addEventListener("click", () => {
  void runPhaseProbe("5");
});

handlesButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetSession();
    const handles = await sendRequest("kernel.handles.list", {
      instanceId: session.instanceId,
    });
    renderInspect("Net Handles", handles);
    appendLog("shell", `listed ${handles.handles.length} handles for ${handles.ownerId}`);
  } catch (error) {
    if (session && session.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "handles.list",
        lastError: error.message,
      });
    }
    appendLog("shell", `handles list failed: ${error.message}`, "error");
  }
  renderWindowState();
});

netStateButton.addEventListener("click", async () => {
  try {
    const netState = await sendRequest("kernel.net.state", {});
    renderInspect("Network State", netState);
    appendLog(
      "shell",
      `network usage: sockets=${netState.usage.activeSockets}, httpInFlight=${netState.usage.activeHttpRequests}`,
    );
  } catch (error) {
    appendLog("shell", `network state failed: ${error.message}`, "error");
  }
});

httpSendButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetSession();
    const method = httpMethodInput.value;
    const timeoutMs = parseIntField(httpTimeoutInput, 3500);
    const payload = {
      instanceId: session.instanceId,
      url: httpUrlInput.value.trim(),
      method,
      headers: {},
      responseEncoding: "utf8",
      timeoutMs,
    };

    const headerName = httpHeaderNameInput.value.trim().toLowerCase();
    const headerValue = httpHeaderValueInput.value;
    if (headerName.length > 0) {
      payload.headers[headerName] = headerValue;
    }

    const bodyText = httpBodyInput.value;
    if (bodyText.length > 0 && method !== "GET") {
      payload.body = bodyText;
      payload.bodyEncoding = "utf8";
      if (!payload.headers["content-type"]) {
        payload.headers["content-type"] = "application/json";
      }
    }

    const localTimeout = Math.max(8000, timeoutMs + 2500);
    const response = await sendRequest("kernel.net.http.request", payload, [], localTimeout);

    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "http.request",
      lastEvent: `http.${response.status}`,
      lastError: null,
      lastHttpStatus: response.status,
      lastHttpBytes: response.body?.byteLength ?? 0,
    });

    renderInspect("HTTP Response", response);
    appendLog("shell", `http ${response.status} (${response.body?.byteLength ?? 0} bytes)`);
  } catch (error) {
    if (session?.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "http.request",
        lastError: error.message,
      });
    }
    appendLog("shell", `http request failed: ${error.message}`, "error");
  }
  renderWindowState();
});

wsConnectButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetSession();
    const timeoutMs = parseIntField(wsTimeoutInput, 3500);
    const protocols = parseProtocols(wsProtocolsInput.value);

    const payload = {
      instanceId: session.instanceId,
      url: wsUrlInput.value.trim(),
      timeoutMs,
    };
    if (protocols.length > 0) {
      payload.protocols = protocols;
    }

    const response = await sendRequest("kernel.net.ws.connect", payload, [], Math.max(8000, timeoutMs + 2500));
    state.windowModel.setSessionWsConnection(session.sessionId, response.connectionId);
    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ws.connect",
      lastEvent: "ws.connect.success",
      lastError: null,
      lastConnectionId: response.connectionId,
    });

    renderInspect("WS Connect", response);
    appendLog("shell", `ws connected: ${response.connectionId}`);
  } catch (error) {
    if (session?.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "ws.connect",
        lastError: error.message,
      });
    }
    appendLog("shell", `ws connect failed: ${error.message}`, "error");
    if (error && typeof error === "object" && error.details) {
      renderInspect("WS Connect Error", {
        message: error.message,
        details: error.details,
      });
    }
  }
  renderWindowState();
});

wsSendButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetConnectionSession();
    const payload = {
      instanceId: session.instanceId,
      connectionId: session.wsConnectionId,
      data: wsMessageInput.value,
      encoding: "utf8",
    };

    const response = await sendRequest("kernel.net.ws.send", payload);
    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ws.send",
      lastEvent: "ws.send",
      lastError: null,
      lastSentBytes: response.sent.byteLength,
    });

    renderInspect("WS Send", response);
    appendLog("shell", `ws send bytes=${response.sent.byteLength}`);
  } catch (error) {
    if (session?.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "ws.send",
        lastError: error.message,
      });
    }
    appendLog("shell", `ws send failed: ${error.message}`, "error");
  }
  renderWindowState();
});

wsRecvButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetConnectionSession();
    const payload = {
      instanceId: session.instanceId,
      connectionId: session.wsConnectionId,
    };

    const response = await sendRequest("kernel.net.ws.recv", payload);
    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ws.recv",
      lastEvent: response.message ? `ws.recv.${response.message.kind}` : "ws.recv.empty",
      lastError: null,
      lastQueueDepth: response.queueDepth,
    });

    renderInspect("WS Recv", response);

    if (!response.message) {
      appendLog("shell", `ws recv: no message (queue=${response.queueDepth})`);
      renderWindowState();
      return;
    }

    if (response.message.kind === "text") {
      appendLog("shell", `ws recv text: ${response.message.data}`);
    } else {
      appendLog("shell", `ws recv binary: ${response.message.byteLength} bytes`);
    }
  } catch (error) {
    if (session?.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "ws.recv",
        lastError: error.message,
      });
    }
    appendLog("shell", `ws recv failed: ${error.message}`, "error");
  }
  renderWindowState();
});

wsCloseButton.addEventListener("click", async () => {
  let session;
  try {
    session = requireFocusedNetConnectionSession();
    const payload = {
      instanceId: session.instanceId,
      connectionId: session.wsConnectionId,
      code: 1000,
      reason: "shell-close",
    };

    const response = await sendRequest("kernel.net.ws.close", payload);
    state.windowModel.setSessionWsConnection(session.sessionId, null);
    state.windowModel.recordIpcByInstance(session.instanceId, {
      lastAction: "ws.close",
      lastEvent: "ws.close",
      lastError: null,
    });

    renderInspect("WS Close", response);
    appendLog("shell", "ws closed");
  } catch (error) {
    if (session?.instanceId) {
      state.windowModel.recordIpcByInstance(session.instanceId, {
        lastAction: "ws.close",
        lastError: error.message,
      });
    }
    appendLog("shell", `ws close failed: ${error.message}`, "error");
  }
  renderWindowState();
});

function runTerminalFromInput() {
  const value = terminalCommandInput.value;
  terminalCommandInput.value = "";
  void runTerminalCommand(value);
}

terminalRunButton.addEventListener("click", () => {
  runTerminalFromInput();
});

terminalHelpButton.addEventListener("click", () => {
  terminalCommandInput.value = "help";
  runTerminalFromInput();
});

terminalOpenButton.addEventListener("click", () => {
  void (async () => {
    setTerminalBusy(true);
    try {
      await ensureTerminalReady({
        restart: typeof state.terminal.instanceId === "string" && state.terminal.instanceId.length > 0,
      });
      renderInspect("Terminal Status", describeTerminalState());
    } catch (error) {
      state.terminal.status = "error";
      appendTerminalOutput(`! ${error.message}`);
      appendLog("terminal", `start failed: ${error.message}`, "error");
    } finally {
      setTerminalBusy(false);
    }
  })();
});

terminalClearButton.addEventListener("click", () => {
  terminalOutputNode.textContent = "";
});

terminalCommandInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    runTerminalFromInput();
    return;
  }

  if (event.key === "ArrowUp") {
    event.preventDefault();
    moveTerminalHistory(-1);
    return;
  }

  if (event.key === "ArrowDown") {
    event.preventDefault();
    moveTerminalHistory(1);
  }
});

async function runTerminalEditorAction(title, action) {
  setTerminalBusy(true);
  try {
    const result = await action();
    appendTerminalOutput(`# ${title}`);
    appendTerminalOutput(safeStringify(result));
    renderInspect(`Terminal: ${title}`, result);
  } catch (error) {
    appendTerminalOutput(`! ${error.message}`);
    appendLog("editor", `${title} failed: ${error.message}`, "error");
  } finally {
    setTerminalBusy(false);
  }
}

terminalEditorInput?.addEventListener("input", () => {
  if (!state.terminal.editor.instanceId) {
    return;
  }
  const nextBuffer = terminalEditorInput.value ?? "";
  state.terminal.editor.buffer = nextBuffer;
  state.terminal.editor.dirty = nextBuffer !== state.terminal.editor.savedBuffer;
  renderTerminalEditorPreview();
  renderTerminalEditorState();
});

terminalEditorInput?.addEventListener("keydown", (event) => {
  if (!state.terminal.editor.instanceId) {
    return;
  }

  const modifier = event.ctrlKey || event.metaKey;
  if (!modifier) {
    return;
  }

  if (TERMINAL_EDITOR_SAVE_SHORTCUTS.includes(event.key)) {
    event.preventDefault();
    void runTerminalEditorAction("editor.save", () =>
      saveTerminalEditorSession({
        closeAfterSave: false,
      }),
    );
    return;
  }

  if (TERMINAL_EDITOR_SAVE_AND_CLOSE_SHORTCUTS.includes(event.key)) {
    event.preventDefault();
    void runTerminalEditorAction("editor.save+close", () =>
      saveTerminalEditorSession({
        closeAfterSave: true,
      }),
    );
    return;
  }

  if (TERMINAL_EDITOR_DISCARD_SHORTCUTS.includes(event.key)) {
    event.preventDefault();
    void runTerminalEditorAction("editor.close --discard", () =>
      closeTerminalEditorSession({
        discardUnsaved: true,
      }),
    );
  }
});

terminalEditorSaveButton?.addEventListener("click", () => {
  void runTerminalEditorAction("editor.save", () =>
    saveTerminalEditorSession({
      closeAfterSave: false,
    }),
  );
});

terminalEditorSaveCloseButton?.addEventListener("click", () => {
  void runTerminalEditorAction("editor.save+close", () =>
    saveTerminalEditorSession({
      closeAfterSave: true,
    }),
  );
});

terminalEditorCloseButton?.addEventListener("click", () => {
  void runTerminalEditorAction("editor.close --discard", () =>
    closeTerminalEditorSession({
      discardUnsaved: true,
    }),
  );
});

setStatus("booting", "Booting kernel worker...");
appendLog("shell", "starting boot");
netAppIdInput.value = DEFAULT_NET_DEBUG_APP_ID;
state.terminal.status = "booting";
terminalCommandInput.value = "help";
updateRuntimeModeNodes();
renderWindowState();

void registerServiceWorker();
initializeWorker();
