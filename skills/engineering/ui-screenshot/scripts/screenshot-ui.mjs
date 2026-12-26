#!/usr/bin/env node

import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const COMMON_WEB_PORTS = [3000, 5173, 4321, 8080, 4173, 4200, 8000];
const FALLBACK_WEB_PORT = 3000;

function findProjectRoot(startDir) {
  let dir = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(startDir);
    dir = parent;
  }
}

const PROJECT_DIR = findProjectRoot(process.cwd());
const DEFAULT_OUT_DIR = path.join(PROJECT_DIR, "screenshots");
const DEFAULT_SERVE_PORT = Number(process.env.SCREENSHOT_SERVE_PORT ?? 8790);

function parseArgs(argv) {
  const args = {
    url: process.env.SCREENSHOT_URL ?? "",
    name: "",
    fullPage: true,
    width: 1280,
    height: 800,
    waitMs: 500,
    serve: true,
    outDir: process.env.SCREENSHOT_OUT_DIR ?? DEFAULT_OUT_DIR,
    webPort: process.env.SCREENSHOT_WEB_PORT ? Number(process.env.SCREENSHOT_WEB_PORT) : null,
    webCommand: process.env.SCREENSHOT_WEB_COMMAND ?? "",
    apiPort: process.env.SCREENSHOT_API_PORT ? Number(process.env.SCREENSHOT_API_PORT) : null,
    apiCommand: process.env.SCREENSHOT_API_COMMAND ?? "",
    startServers: process.env.SCREENSHOT_NO_START !== "1",
    emulator: process.env.SCREENSHOT_EMULATOR === "1",
    serial: process.env.SCREENSHOT_ANDROID_SERIAL ?? "",
    avd: process.env.SCREENSHOT_AVD ?? "",
    fromFile: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--url") args.url = argv[++i];
    else if (a === "--name") args.name = argv[++i];
    else if (a === "--full-page") args.fullPage = true;
    else if (a === "--no-full-page") args.fullPage = false;
    else if (a === "--width") args.width = Number(argv[++i]);
    else if (a === "--height") args.height = Number(argv[++i]);
    else if (a === "--wait-ms") args.waitMs = Number(argv[++i]);
    else if (a === "--no-serve") args.serve = false;
    else if (a === "--out-dir") args.outDir = argv[++i];
    else if (a === "--emulator" || a === "--from-emulator") args.emulator = true;
    else if (a === "--serial") args.serial = argv[++i];
    else if (a === "--avd") { args.avd = argv[++i]; args.emulator = true; }
    else if (a === "--from-file") args.fromFile = argv[++i];
    else if (a === "--web-port") args.webPort = Number(argv[++i]);
    else if (a === "--web-command") args.webCommand = argv[++i];
    else if (a === "--api-port") args.apiPort = Number(argv[++i]);
    else if (a === "--api-command") args.apiCommand = argv[++i];
    else if (a === "--no-start" || a === "--no-dev-server") args.startServers = false;
    else if (a === "--help" || a === "-h") {
      console.log(`Usage: node screenshot-ui.mjs [options]
  --url <url|path>       Page URL or path (default: http://localhost:<web-port>/)
  --name <name>          Output name without extension (default: slug from path + timestamp)
  --full-page            Capture full page (default)
  --no-full-page         Capture viewport only
  --width <px>           Viewport width (default: 1280)
  --height <px>          Viewport height (default: 800)
  --wait-ms <ms>         Extra wait after load (default: 500)
  --web-port <port>      Web dev server port (default: auto-detect open common port or ${FALLBACK_WEB_PORT})
  --web-command <cmd>    Command to start web dev server if port is down (default: project's "dev" script)
  --api-port <port>      Optional API port to check (only used with --api-command or to pre-check)
  --api-command <cmd>    Optional API server start command (never started unless specified)
  --no-start             Do not start dev servers; only capture an already-running server
  --no-serve             Do not start a static server for the screenshots
  --out-dir <dir>        Output directory (default: ${DEFAULT_OUT_DIR})
  --emulator             Capture Android emulator/device via adb instead of web
  --serial <id>          Target specific adb device serial (e.g. emulator-5554)
  --avd <name>           Boot this AVD if no adb device is connected (implies --emulator)
  --from-file <path>     Share an existing PNG without re-capturing

Environment overrides:
  SCREENSHOT_URL, SCREENSHOT_WEB_PORT, SCREENSHOT_WEB_COMMAND, SCREENSHOT_API_PORT,
  SCREENSHOT_API_COMMAND, SCREENSHOT_NO_START=1, SCREENSHOT_OUT_DIR, SCREENSHOT_SERVE_PORT,
  SCREENSHOT_CHROMIUM_PATH, SCREENSHOT_EMULATOR=1, SCREENSHOT_ANDROID_SERIAL, SCREENSHOT_AVD`);
      process.exit(0);
    } else if (!a.startsWith("-") && !args._positional) {
      args._positional = a;
      if (a.startsWith("http") || a.startsWith("/") || a.includes(":")) args.url = a;
      else args.name = a;
    } else if (!a.startsWith("-") && args._positional) {
      args.name = a;
    } else {
      console.error(`Unknown arg: ${a}`);
      process.exit(2);
    }
  }
  return args;
}

function slug(s) {
  return (
    s
      .toLowerCase()
      .replace(/https?:\/\//g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "screenshot"
  );
}

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function isPortOpen(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.setTimeout(1000, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function isPortOpenAny(port) {
  if (!port || Number.isNaN(port)) return false;
  if (await isPortOpen(port, "127.0.0.1")) return true;
  if (await isPortOpen(port, "::1")) return true;
  return false;
}

async function waitForPort(port, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await isPortOpenAny(port)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function detectPackageManager() {
  if (existsSync(path.join(PROJECT_DIR, "pnpm-lock.yaml"))) return ["pnpm", ["run", "dev"]];
  if (existsSync(path.join(PROJECT_DIR, "bun.lock")) || existsSync(path.join(PROJECT_DIR, "bun.lockb"))) {
    return ["bun", ["run", "dev"]];
  }
  if (existsSync(path.join(PROJECT_DIR, "yarn.lock"))) return ["yarn", ["dev"]];
  return ["npm", ["run", "dev"]];
}

function defaultWebCommand() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(PROJECT_DIR, "package.json"), "utf8"));
    if (pkg.scripts?.dev) return detectPackageManager();
  } catch {
    // fall through
  }
  return null;
}

function startBackground(command, args, name) {
  const child = spawn(command, args, {
    cwd: PROJECT_DIR,
    detached: true,
    stdio: "ignore",
    shell: typeof command === "string" && args.length === 0,
    env: { ...process.env },
  });
  child.unref();
  console.error(`[screenshot-ui] started ${name} (pid ${child.pid})`);
  return child.pid;
}

async function ensureServerUp({ port, command, label, startServers }) {
  if (await isPortOpenAny(port)) {
    console.error(`[screenshot-ui] ${label} already running on :${port}`);
    return true;
  }
  if (!startServers) {
    throw new Error(
      `${label} is not running on port ${port} (--no-start set). Start it first or pass a running --url.`,
    );
  }
  if (!command) {
    return false;
  }
  console.error(
    `[screenshot-ui] ${label} not detected on :${port}, starting: ${Array.isArray(command) ? command.join(" ") : command}`,
  );
  if (typeof command === "string") startBackground(command, [], label);
  else startBackground(command[0], command[1], label);
  const ok = await waitForPort(port, 90000);
  if (!ok) throw new Error(`${label} did not become ready on port ${port} after starting "${command}"`);
  return true;
}

function parseTarget(url) {
  if (!url) return { url: "", port: null, isFullUrl: false };
  try {
    const u = new URL(url);
    return { url, port: u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80, isFullUrl: true };
  } catch {
    return { url, port: null, isFullUrl: false };
  }
}

function detectConfiguredWebPort() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(PROJECT_DIR, "package.json"), "utf8"));
    const scripts = `${pkg.scripts?.dev ?? ""} ${pkg.scripts?.start ?? ""}`;
    const m = scripts.match(/(?:--port|-p)(?:=|\s+)(\d{2,5})/);
    if (m) return Number(m[1]);
  } catch {
    // ignore
  }
  const configNames = [
    "vite.config.ts", "vite.config.js", "vite.config.mjs", "vite.config.mts",
    "astro.config.mjs", "astro.config.ts", "astro.config.js",
    "next.config.js", "next.config.mjs", "next.config.ts",
  ];
  for (const name of configNames) {
    try {
      const p = path.join(PROJECT_DIR, name);
      if (!existsSync(p)) continue;
      const content = readFileSync(p, "utf8");
      const m = content.match(/\bport\s*:\s*(\d{2,5})\b/);
      if (m) return Number(m[1]);
    } catch {
      // ignore
    }
  }
  return null;
}

async function resolveWebPort(opts) {
  if (opts.webPort) return opts.webPort;
  const parsed = parseTarget(opts.url);
  if (parsed.isFullUrl) return parsed.port;
  const configured = detectConfiguredWebPort();
  if (configured) return configured;
  for (const p of COMMON_WEB_PORTS) {
    if (await isPortOpenAny(p)) {
      console.error(`[screenshot-ui] auto-detected running dev server on :${p}`);
      return p;
    }
  }
  return FALLBACK_WEB_PORT;
}

function normalizeUrl(url, webPort) {
  if (!url) return `http://localhost:${webPort}/`;
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  if (url.startsWith("/")) return `http://localhost:${webPort}${url}`;
  return `http://localhost:${webPort}/${url}`;
}

const MARKER_FILE = ".screenshot-serve-id";

function ensureMarker(dir) {
  const markerPath = path.join(dir, MARKER_FILE);
  try {
    if (existsSync(markerPath)) {
      const existing = readFileSync(markerPath, "utf8").trim();
      if (existing) return existing;
    }
  } catch {
    // regenerate below
  }
  const id = crypto.randomUUID();
  writeFileSync(markerPath, id + "\n", "utf8");
  return id;
}

async function serverServesDir(port, expectedId) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(`http://127.0.0.1:${port}/${MARKER_FILE}`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return false;
    const text = (await res.text()).trim();
    return text === expectedId;
  } catch {
    return false;
  }
}

async function startStaticServer(port, dir) {
  const pyCmd = process.platform === "win32" ? "python" : "python3";
  const py = spawn(
    pyCmd,
    ["-m", "http.server", String(port), "--bind", "0.0.0.0", "--directory", dir],
    {
      cwd: PROJECT_DIR,
      detached: true,
      stdio: "ignore",
    },
  );
  py.on("error", () => {
    if (pyCmd !== "python") {
      const py2 = spawn(
        "python",
        ["-m", "http.server", String(port), "--bind", "0.0.0.0", "--directory", dir],
        {
          cwd: PROJECT_DIR,
          detached: true,
          stdio: "ignore",
        },
      );
      py2.unref();
    }
  });
  py.unref();
  return waitForPort(port, 5000);
}

async function ensureScreenshotsServer(outDir) {
  mkdirSync(outDir, { recursive: true });
  const markerId = ensureMarker(outDir);

  for (let port = DEFAULT_SERVE_PORT; port < DEFAULT_SERVE_PORT + 20; port++) {
    if (await isPortOpenAny(port)) {
      // Already a server on this port — reuse ONLY if it serves this outDir, otherwise try next port.
      if (await serverServesDir(port, markerId)) {
        console.error(`[screenshot-ui] reusing screenshots server on :${port} for ${outDir}`);
        return port;
      }
      continue;
    }
    const ok = await startStaticServer(port, outDir);
    if (ok) {
      console.error(`[screenshot-ui] started screenshots server on :${port} for ${outDir}`);
      return port;
    }
  }
  throw new Error(`Could not find a free port to serve screenshots starting at ${DEFAULT_SERVE_PORT}`);
}

async function detectUrls(port, filename) {
  const urls = [];
  try {
    const ts = execFileSync("tailscale", ["ip", "-4"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    for (const ip of ts) {
      urls.push({ label: "tailscale", url: `http://${ip}:${port}/${encodeURIComponent(filename)}` });
    }
  } catch {
    // tailscale not installed/running — fine
  }
  try {
    const out = execFileSync("ip", ["-4", "-o", "addr", "show", "scope", "global"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of out.split("\n")) {
      const m = line.match(/\sinet\s+(\d+\.\d+\.\d+\.\d+)\//);
      if (!m) continue;
      const ip = m[1];
      if (ip.startsWith("100.")) continue; // tailscale CGNAT range, already listed above
      urls.push({ label: "lan", url: `http://${ip}:${port}/${encodeURIComponent(filename)}` });
    }
  } catch {
    // `ip` missing (e.g. macOS) — fallback to os.networkInterfaces
    try {
      const { networkInterfaces } = await import("node:os");
      const nets = networkInterfaces();
      for (const list of Object.values(nets)) {
        for (const n of list ?? []) {
          if (n.family === "IPv4" && !n.internal && !n.address.startsWith("100.")) {
            urls.push({ label: "lan", url: `http://${n.address}:${port}/${encodeURIComponent(filename)}` });
          }
        }
      }
    } catch {
      // ignore
    }
  }
  urls.push({ label: "local", url: `http://localhost:${port}/${encodeURIComponent(filename)}` });
  const seen = new Set();
  return urls.filter((u) => (seen.has(u.url) ? false : (seen.add(u.url), true)));
}

function findChromiumPath() {
  if (process.env.SCREENSHOT_CHROMIUM_PATH) return process.env.SCREENSHOT_CHROMIUM_PATH;
  for (const p of ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

function loadPlaywright() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const requires = [
    createRequire(path.join(process.cwd(), "package.json")),
    createRequire(path.join(scriptDir, "noop.js")),
  ];
  try {
    const globalRoot = execFileSync("npm", ["root", "-g"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (globalRoot) requires.push(createRequire(path.join(globalRoot, "noop.js")));
  } catch {
    // ignore
  }
  for (const req of requires) {
    for (const pkg of ["playwright", "playwright-core", "@playwright/test"]) {
      try {
        const mod = req(pkg);
        if (mod?.chromium) return { chromium: mod.chromium, source: pkg };
      } catch {
        // try next
      }
    }
  }
  throw new Error(
    `Playwright is not installed in ${process.cwd()} (or globally). ` +
      `Install it with \`npm i -D playwright\` (or \`playwright-core\` with system Chromium via SCREENSHOT_CHROMIUM_PATH).`,
  );
}

async function takeScreenshot(opts) {
  const { chromium, source } = loadPlaywright();
  const executablePath = findChromiumPath();
  console.error(
    `[screenshot-ui] launching chromium via ${source}${executablePath ? ` (${executablePath})` : " (managed browser)"}`,
  );
  let browser;
  try {
    browser = await chromium.launch({ executablePath, headless: true });
  } catch (err) {
    throw new Error(
      `Failed to launch Chromium: ${err?.message ?? err}. ` +
        `Set SCREENSHOT_CHROMIUM_PATH to a browser binary or run \`npx playwright install chromium\`.`,
    );
  }
  try {
    const context = await browser.newContext({
      viewport: { width: opts.width, height: opts.height },
    });
    const page = await context.newPage();
    const target = opts.target;
    console.error(`[screenshot-ui] navigating to ${target}`);
    await page.goto(target, { waitUntil: "networkidle", timeout: 45000 });
    if (opts.waitMs > 0) await page.waitForTimeout(opts.waitMs);
    await page.screenshot({ path: opts.outPath, fullPage: opts.fullPage });
    await context.close();
  } finally {
    await browser.close();
  }
}

function findExecutableOnPath(name) {
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function findAdbPath() {
  const home = os.homedir();
  // ANDROID_HOME may be set to a stale/nonexistent directory — verify on disk.
  const candidates = [];
  for (const sdkHome of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]) {
    if (sdkHome) candidates.push(path.join(sdkHome, "platform-tools", "adb"));
  }
  candidates.push(path.join(home, "Android", "Sdk", "platform-tools", "adb"));
  candidates.push(path.join(home, ".android-sdk", "platform-tools", "adb"));
  const onPath = findExecutableOnPath("adb");
  if (onPath) candidates.push(onPath);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error(
    "adb not found (checked ANDROID_HOME, ANDROID_SDK_ROOT, ~/Android/Sdk, and PATH). Install Android SDK platform-tools or start Android Studio.",
  );
}

function findEmulatorBinary(adbPath) {
  const sdkTools = path.resolve(path.dirname(adbPath), "..");
  const candidates = [
    path.join(sdkTools, "emulator", process.platform === "win32" ? "emulator.exe" : "emulator"),
    findExecutableOnPath(process.platform === "win32" ? "emulator.exe" : "emulator"),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

function connectedDeviceSerials(adbPath) {
  const out = execFileSync(adbPath, ["devices"], { encoding: "utf8" });
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.endsWith("\tdevice"))
    .map((line) => line.split("\t")[0]);
}

function serialArgs(opts) {
  return opts.serial ? ["-s", opts.serial] : [];
}

async function ensureEmulatorReady(opts) {
  const adbPath = findAdbPath();
  let serials = connectedDeviceSerials(adbPath);
  if (opts.serial && serials.includes(opts.serial)) {
    return adbPath;
  }
  if (serials.length > 0 && !opts.serial) {
    opts.serial = serials[0];
    return adbPath;
  }
  if (serials.length > 0 && opts.serial) {
    return adbPath;
  }

  if (!opts.avd) {
    throw new Error(
      "No Android device/emulator connected via adb. Start one, or pass --avd <name> (or --serial <id>).",
    );
  }

  const emulatorBin = findEmulatorBinary(adbPath);
  if (!emulatorBin) {
    throw new Error(`Android emulator binary not found to boot AVD "${opts.avd}".`);
  }
  const javaHome = process.env.JAVA_HOME;
  const androidHome = path.resolve(path.dirname(adbPath), "..");
  console.error(`[screenshot-ui] booting AVD "${opts.avd}" (this can take 1-3 minutes)...`);
  startBackground(emulatorBin, ["-avd", opts.avd, "-no-window", "-no-audio", "-no-boot-anim", "-no-snapshot-save"], "android emulator");
  // Note: when --emulator boots here in a tracked background session, JAVA_HOME should point at a JDK.

  execFileSync(adbPath, ["start-server"], { stdio: "ignore" });
  execFileSync(adbPath, ["wait-for-device"], { stdio: "ignore", timeout: 180000 });
  serials = connectedDeviceSerials(adbPath);
  if (!opts.serial && serials.length > 0) opts.serial = serials[0];

  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    try {
      const boot = execFileSync(adbPath, [...serialArgs(opts), "shell", "getprop", "sys.boot_completed"], { encoding: "utf8" }).trim();
      if (boot === "1") return adbPath;
    } catch {
      // still booting
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Emulator did not finish booting within 3 minutes (SDK=${androidHome})`);
}

async function takeEmulatorScreenshot(opts) {
  const adbPath = await ensureEmulatorReady(opts);
  if (opts.waitMs > 0) {
    await new Promise((r) => setTimeout(r, opts.waitMs));
  }
  console.error(`[screenshot-ui] capturing via adb${opts.serial ? ` (${opts.serial})` : ""}`);
  const png = execFileSync(adbPath, [...serialArgs(opts), "exec-out", "screencap", "-p"], {
    maxBuffer: 64 * 1024 * 1024,
  });
  writeFileSync(opts.outPath, png);
}

function warnIfNotIgnored(projectDir, outDir) {
  try {
    const rel = path.relative(projectDir, outDir);
    if (rel.startsWith("..")) return; // outside project, e.g. /tmp
    const gitignorePath = path.join(projectDir, ".gitignore");
    const content = existsSync(gitignorePath) ? readFileSync(gitignorePath, "utf8") : "";
    const top = rel.split(path.sep)[0];
    const patterns = content.split("\n").map((l) => l.trim());
    const ignored = patterns.some(
      (l) => l && !l.startsWith("#") && (l.includes(top) || l.includes(rel)),
    );
    if (!ignored) {
      console.error(
        `[screenshot-ui] note: "${top}/" is not in .gitignore in ${projectDir} — add it so screenshots aren't committed.`,
      );
    }
  } catch {
    // non-fatal
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  opts.outDir = path.resolve(PROJECT_DIR, opts.outDir);

  // Non-web sources skip Playwright, web server checks, and web port detection.
  if (opts.emulator || opts.fromFile) {
    mkdirSync(opts.outDir, { recursive: true });
    warnIfNotIgnored(PROJECT_DIR, opts.outDir);
    const fallbackName = opts.fromFile
      ? slug(path.basename(opts.fromFile, ".png"))
      : `emulator-${timestamp()}`;
    const baseName = opts.name ? slug(opts.name) : fallbackName;
    const filename = baseName.endsWith(".png") ? baseName : `${baseName}.png`;
    opts.outPath = path.join(opts.outDir, filename);

    if (opts.fromFile) {
      const src = path.resolve(opts.fromFile);
      if (!existsSync(src)) throw new Error(`--from-file not found: ${src}`);
      copyFileSync(src, opts.outPath);
      console.error(`[screenshot-ui] copied existing image ${src} -> ${opts.outPath}`);
    } else {
      await takeEmulatorScreenshot(opts);
    }

    let servePort = null;
    if (opts.serve) servePort = await ensureScreenshotsServer(opts.outDir);

    const rel = path.relative(PROJECT_DIR, opts.outPath);
    console.log(`SCREENSHOT_PATH=${opts.outPath}`);
    console.log(`SCREENSHOT_REL=${rel}`);
    if (servePort) {
      const urls = await detectUrls(servePort, filename);
      for (const u of urls) {
        console.log(`SCREENSHOT_URL_${u.label.toUpperCase()}=${u.url}`);
      }
      console.log("");
      console.log("Open:");
      for (const u of urls) console.log(`  [${u.label}] ${u.url}`);
    }
    return;
  }

  const webPort = await resolveWebPort(opts);
  opts.target = normalizeUrl(opts.url, webPort);

  if (opts.startServers || !(await isPortOpenAny(new URL(opts.target).port || 80))) {
    // Only auto-start web server when we know which port the web app uses.
    // If --url points at a remote URL (non-localhost) and is unreachable, don't try to start a local dev server.
    const targetUrl = new URL(opts.target);
    const isLocalTarget =
      targetUrl.hostname === "localhost" || targetUrl.hostname === "127.0.0.1" || targetUrl.hostname === "::1";

    if (isLocalTarget) {
      const localPort = Number(targetUrl.port || (targetUrl.protocol === "https:" ? 443 : 80));
      const webCmd = opts.webCommand
        ? opts.webCommand
        : localPort === webPort
          ? defaultWebCommand()
          : null;

      if (!opts.webCommand && localPort !== webPort && !(await isPortOpenAny(localPort))) {
        throw new Error(
          `Nothing is listening on port ${localPort} (from --url ${opts.target}). ` +
            `Start the server yourself or pass --web-command "<cmd>" and/or --web-port ${localPort}.`,
        );
      }

      await ensureServerUp({
        port: localPort,
        command: webCmd,
        label: "web dev server",
        startServers: opts.startServers,
      });
    }
  }

  // Optional API server: ONLY touched if --api-command / SCREENSHOT_API_COMMAND was given.
  if (opts.apiCommand) {
    const apiPort = opts.apiPort ?? 8787;
    await ensureServerUp({
      port: apiPort,
      command: opts.apiCommand,
      label: "api dev server",
      startServers: opts.startServers,
    });
  } else if (opts.apiPort) {
    if (!(await isPortOpenAny(opts.apiPort)) && opts.startServers) {
      console.error(`[screenshot-ui] warning: API port ${opts.apiPort} is not open (no --api-command given)`);
    }
  }

  mkdirSync(opts.outDir, { recursive: true });
  warnIfNotIgnored(PROJECT_DIR, opts.outDir);

  const pathname = new URL(opts.target).pathname || "home";
  const baseName = opts.name ? slug(opts.name) : `${slug(pathname === "/" ? "home" : pathname)}-${timestamp()}`;
  const filename = baseName.endsWith(".png") ? baseName : `${baseName}.png`;
  const outPath = path.join(opts.outDir, filename);
  opts.outPath = outPath;

  await takeScreenshot(opts);

  let servePort = null;
  if (opts.serve) {
    servePort = await ensureScreenshotsServer(opts.outDir);
  }

  const rel = path.relative(PROJECT_DIR, outPath);
  console.log(`SCREENSHOT_PATH=${outPath}`);
  console.log(`SCREENSHOT_REL=${rel}`);
  console.log(`SCREENSHOT_TARGET_URL=${opts.target}`);
  if (servePort) {
    const urls = await detectUrls(servePort, filename);
    for (const u of urls) {
      console.log(`SCREENSHOT_URL_${u.label.toUpperCase()}=${u.url}`);
    }
    console.log("");
    console.log("Open:");
    for (const u of urls) console.log(`  [${u.label}] ${u.url}`);
  }
}

main().catch((err) => {
  console.error(`[screenshot-ui] error: ${err?.message ?? err}`);
  process.exit(1);
});
