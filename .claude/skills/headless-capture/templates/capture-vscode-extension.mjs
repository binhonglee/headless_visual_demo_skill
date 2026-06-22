#!/usr/bin/env node
/**
 * TEMPLATE — customize and rename for your project (e.g. scripts/capture-vscode.mjs).
 *
 * Captures the UI of a *VS Code extension* by launching a real VS Code
 * (Electron) build in Extension Development Host mode under a virtual X
 * display (Xvfb), then screenshotting/recording it. Use this instead of the
 * generic templates/capture.mjs when the "app" is an extension hosted by an
 * editor you don't own, rather than your own binary.
 *
 * Why this is a separate template (vs capture.mjs): it adds lifecycle steps
 * the own-binary skeleton has no slot for —
 *   1. download + cache a real VS Code build,
 *   2. launch in Extension Development Host mode (--extensionDevelopmentPath),
 *   3. seed a throwaway --user-data-dir so your panel auto-opens on startup
 *      (VS Code has no flag to run a command at launch),
 *   4. --no-sandbox/--disable-gpu for Electron under Xvfb.
 *
 * Webview-only changes: if your change lives entirely inside the extension's
 * webview (not the editor chrome), driving the webview's HTML in Playwright —
 * or attaching Playwright over CDP to the running Electron instance — is faster
 * and more reliable than this full-editor capture. Use this template when you
 * need the editor chrome / integration shown, not just the webview DOM.
 *
 * Usage:
 *   node scripts/capture-vscode.mjs screenshot [--out PATH] [--wait N] [--settle N] [--repo PATH]
 *   node scripts/capture-vscode.mjs record     [--out PATH] [--duration N] [--wait N] [--settle N] [--repo PATH] [--tour]
 *   node scripts/capture-vscode.mjs check
 *
 * Env knobs:
 *   VSCODE_BINARY      path to a VS Code electron binary (default: downloaded under .vscode-test/)
 *   VSCODE_CHANNEL     download channel when fetching VS Code (default: stable)
 *   CAPTURE_DISPLAY    X display to use (default: :98 — keep distinct from other capture scripts)
 *   CAPTURE_SIZE       virtual screen size (default: 1920x1080). The VS Code
 *                      window is resized to fill it, since Electron opens at its
 *                      own default size and would otherwise leave a black border.
 *   CAPTURE_FRAMERATE  recording fps (default: 25)
 *   CAPTURE_SKIP_BUILD if "1", don't auto-compile the extension when missing
 *
 * Prereqs (the SessionStart hook installs these on Claude Code on the web):
 *   Xvfb, xdpyinfo (x11-utils), ffmpeg, imagemagick (`import`), xdotool
 *
 * Before first use, fill in every TODO below.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(new URL('..', import.meta.url).pathname);

// TODO: set these per project.
const EXTENSION_DEV_PATH = REPO_ROOT;                                  // --extensionDevelopmentPath
const EXTENSION_MAIN = join(REPO_ROOT, 'out', 'extension.js');         // package.json "main" output
const WINDOW_NAME = 'Visual Studio Code';                              // xdotool --name (substring/regex)
const BUILD_CMD = ['npm', ['run', 'compile']];                         // produces EXTENSION_MAIN
// TODO: a user setting (or activation) that opens your UI on startup, so the
// capture lands on your panel instead of an empty editor. If your extension
// has no such setting, fall back to an xdotool command-palette step in runTour.
const AUTO_OPEN_SETTINGS = {
  // 'your-extension.autoOpen': 'always',
  'workbench.startupEditor': 'none',
  'workbench.colorTheme': 'Default Dark Modern',
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'extensions.autoCheckUpdates': false,
  'security.workspace.trust.enabled': false,
  'editor.minimap.enabled': false,
};

const CHANNEL = process.env.VSCODE_CHANNEL ?? 'stable';
const DISPLAY = process.env.CAPTURE_DISPLAY ?? ':98';
const SIZE = process.env.CAPTURE_SIZE ?? '1920x1080';
const FPS = process.env.CAPTURE_FRAMERATE ?? '25';
const VSCODE_CACHE = join(REPO_ROOT, '.vscode-test', 'cache');        // gitignore this
const VSCODE_DIR = join(VSCODE_CACHE, 'VSCode-linux-x64');
const VSCODE_BINARY = process.env.VSCODE_BINARY ?? join(VSCODE_DIR, 'code');

const CAPTURE_TOOLS = [
  { bin: 'Xvfb', install: 'apt-get install -y xvfb' },
  { bin: 'xdpyinfo', install: 'apt-get install -y x11-utils' },
  { bin: 'import', install: 'apt-get install -y imagemagick' },
  { bin: 'ffmpeg', install: 'apt-get install -y ffmpeg' },
  { bin: 'xdotool', install: 'apt-get install -y xdotool' },
];

function parseArgs(argv) {
  const [mode, ...rest] = argv;
  if (!['screenshot', 'record', 'check'].includes(mode)) {
    console.error('Usage: capture-vscode.mjs <screenshot|record|check> [--out PATH] [--duration N] [--wait N] [--settle N] [--repo PATH] [--tour]');
    process.exit(2);
  }
  const opts = { mode, out: null, duration: 10, wait: 25, settle: 6, repo: null, tour: false };
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i];
    const v = rest[i + 1];
    if (k === '--out') { opts.out = v; i++; }
    else if (k === '--duration') { opts.duration = Number(v); i++; }
    else if (k === '--wait') { opts.wait = Number(v); i++; }
    else if (k === '--settle') { opts.settle = Number(v); i++; }
    else if (k === '--repo') { opts.repo = resolve(v); i++; }
    else if (k === '--tour') { opts.tour = true; }
    else { console.error(`Unknown arg: ${k}`); process.exit(2); }
  }
  if (!opts.repo) opts.repo = REPO_ROOT;   // a folder to open so the extension has content
  if (!opts.out) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const ext = mode === 'screenshot' ? 'png' : 'mp4';
    opts.out = join(REPO_ROOT, 'artifacts', 'captures', `vscode-${mode}-${ts}.${ext}`);
  }
  return opts;
}

function which(bin) { return spawnSync('which', [bin]).status === 0; }
function missingTools() { return CAPTURE_TOOLS.filter(t => !which(t.bin)).map(t => t.bin); }

function requireCaptureTools(mode) {
  const need = ['Xvfb', 'xdpyinfo', 'xdotool', mode === 'screenshot' ? 'import' : 'ffmpeg'];
  for (const bin of need) {
    if (!which(bin)) {
      const t = CAPTURE_TOOLS.find(x => x.bin === bin);
      console.error(`[capture-vscode] missing ${bin}; install with: ${t?.install ?? bin}`);
      process.exit(3);
    }
  }
}

async function ensureVscode() {
  if (existsSync(VSCODE_BINARY)) return;
  if (process.env.VSCODE_BINARY) {
    console.error(`[capture-vscode] VSCODE_BINARY does not exist: ${VSCODE_BINARY}`);
    process.exit(4);
  }
  console.log(`[capture-vscode] downloading VS Code (${CHANNEL}, linux-x64)...`);
  await mkdir(VSCODE_CACHE, { recursive: true });
  const tarball = join(VSCODE_CACHE, 'vscode.tar.gz');
  const url = `https://update.code.visualstudio.com/latest/linux-x64/${CHANNEL}`;
  if (spawnSync('curl', ['-sL', '--max-time', '600', url, '-o', tarball], { stdio: 'inherit' }).status !== 0) {
    console.error('[capture-vscode] VS Code download failed'); process.exit(4);
  }
  if (spawnSync('tar', ['-xzf', tarball, '-C', VSCODE_CACHE], { stdio: 'inherit' }).status !== 0) {
    console.error('[capture-vscode] VS Code extract failed'); process.exit(4);
  }
  if (!existsSync(VSCODE_BINARY)) {
    console.error(`[capture-vscode] VS Code binary missing after extract: ${VSCODE_BINARY}`); process.exit(4);
  }
}

function ensureExtensionBuilt() {
  if (existsSync(EXTENSION_MAIN)) return;
  if (process.env.CAPTURE_SKIP_BUILD === '1') {
    console.error(`[capture-vscode] extension not built: ${EXTENSION_MAIN}  (fix: ${BUILD_CMD[0]} ${BUILD_CMD[1].join(' ')})`);
    process.exit(4);
  }
  console.log('[capture-vscode] compiling extension (set CAPTURE_SKIP_BUILD=1 to skip)...');
  const r = spawnSync(BUILD_CMD[0], BUILD_CMD[1], { cwd: REPO_ROOT, stdio: 'inherit', shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function runCheck() {
  let ok = true;
  const missing = missingTools();
  if (missing.length) { console.error(`[capture-vscode] check: missing tools: ${missing.join(', ')}`); ok = false; }
  else console.log('[capture-vscode] check: capture tools OK');
  if (existsSync(VSCODE_BINARY)) console.log(`[capture-vscode] check: VS Code binary OK (${VSCODE_BINARY})`);
  else console.error(`[capture-vscode] check: VS Code binary missing (auto-downloads on capture)`);
  if (existsSync(EXTENSION_MAIN)) console.log(`[capture-vscode] check: extension build OK (${EXTENSION_MAIN})`);
  else { console.error(`[capture-vscode] check: extension not built: ${EXTENSION_MAIN}`); ok = false; }
  process.exit(ok ? 0 : 1);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitForX(display, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (spawnSync('xdpyinfo', ['-display', display], { stdio: 'ignore' }).status === 0) return;
    await sleep(100);
  }
  throw new Error(`Xvfb display ${display} never became ready`);
}

async function waitForWindow(display, name, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = spawnSync('xdotool', ['search', '--name', name], { env: { ...process.env, DISPLAY: display } });
    if (r.status === 0 && r.stdout.toString().trim()) return true;
    await sleep(250);
  }
  console.warn(`[capture-vscode] window "${name}" not seen; capturing root anyway`);
  return false;
}

// Resize the VS Code window to fill the virtual screen. Electron opens at its
// own default size (~1290x800), which leaves a black border once the screen is
// larger than the window — there's no window manager under Xvfb to maximize it.
function fillScreen(display, name, w, h) {
  const env = { ...process.env, DISPLAY: display };
  const sr = spawnSync('xdotool', ['search', '--name', name], { env });
  const wid = sr.stdout?.toString().trim().split('\n').filter(Boolean).pop();
  if (!wid) return;
  spawnSync('xdotool', ['windowmove', wid, '0', '0'], { env });
  spawnSync('xdotool', ['windowsize', wid, String(w), String(h)], { env });
}

// TODO: calibrate this tour to your extension's UI. The panel is already
// auto-opened via AUTO_OPEN_SETTINGS, so this just exercises it. Coords are
// fractions of CAPTURE_SIZE. IMPORTANT: if a click opens a *modal* overlay,
// do it LAST and `Escape` out — a modal absorbs every later click underneath.
async function runTour(display) {
  const env = { ...process.env, DISPLAY: display };
  const [w, h] = SIZE.split('x').map(Number);
  const px = (fx) => Math.round(w * fx);
  const py = (fy) => Math.round(h * fy);
  const move = (x, y) => spawnSync('xdotool', ['mousemove', String(x), String(y)], { env });
  const click = (x, y) => { move(x, y); spawnSync('xdotool', ['click', '1'], { env }); };
  const key = (k) => spawnSync('xdotool', ['key', '--clearmodifiers', k], { env });
  const scroll = (btn, n, gap) => { for (let i = 0; i < n; i++) spawnSync('xdotool', ['click', String(btn)], { env }); return sleep(gap); };

  await sleep(1000);
  // Example shape: toggle a control, scroll content, then open a modal overlay last.
  move(px(0.5), py(0.5));
  await scroll(5, 5, 1000);
  await scroll(4, 5, 1000);
  click(px(0.45), py(0.45));   // e.g. open a detail overlay
  await sleep(2500);
  key('Escape');
  await sleep(1000);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === 'check') { runCheck(); return; }

  requireCaptureTools(opts.mode);
  ensureExtensionBuilt();
  await ensureVscode();
  mkdirSync(resolve(opts.out, '..'), { recursive: true });

  const userDataDir = await mkdtemp(join(tmpdir(), 'vscode-capture-userdata-'));
  const extDir = await mkdtemp(join(tmpdir(), 'vscode-capture-ext-'));
  // Seed user settings so the capture shows your panel, not the welcome page.
  await mkdir(join(userDataDir, 'User'), { recursive: true });
  await writeFile(join(userDataDir, 'User', 'settings.json'), JSON.stringify(AUTO_OPEN_SETTINGS, null, 2), 'utf8');

  const [w, h] = SIZE.split('x');
  let xvfb, app;
  const cleanup = async () => {
    if (app && !app.killed) try { app.kill('SIGTERM'); } catch {}
    if (xvfb && !xvfb.killed) try { xvfb.kill('SIGTERM'); } catch {}
    await rm(userDataDir, { recursive: true, force: true });
    await rm(extDir, { recursive: true, force: true });
  };
  process.on('SIGINT', () => { cleanup().finally(() => process.exit(130)); });
  process.on('SIGTERM', () => { cleanup().finally(() => process.exit(143)); });

  try {
    xvfb = spawn('Xvfb', [DISPLAY, '-screen', '0', `${w}x${h}x24`, '-nolisten', 'tcp'],
                 { stdio: ['ignore', 'inherit', 'inherit'] });
    await waitForX(DISPLAY);

    const args = [
      opts.repo,
      `--extensionDevelopmentPath=${EXTENSION_DEV_PATH}`,
      `--user-data-dir=${userDataDir}`,
      `--extensions-dir=${extDir}`,
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-telemetry',
      '--no-sandbox',     // required for Electron as root / in containers
      '--disable-gpu',    // no GPU under Xvfb
      '--new-window',
    ];
    app = spawn(VSCODE_BINARY, args, {
      env: { ...process.env, DISPLAY, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
      stdio: ['ignore', 'inherit', 'inherit'],
    });

    await waitForWindow(DISPLAY, WINDOW_NAME, opts.wait * 1000);
    // Resize to fill the screen before settling so the workbench reflows in time.
    fillScreen(DISPLAY, WINDOW_NAME, w, h);
    // VS Code + your webview need time to paint the workbench and load the
    // bundle. Settle generously so we capture real UI, not a blank frame.
    if (opts.settle > 0) await sleep(opts.settle * 1000);

    // VS Code/Electron fills the Xvfb screen after the resize above, so root
    // capture is correct here — no window-geometry cropping needed.
    if (opts.mode === 'screenshot') {
      const r = spawnSync('import', ['-display', DISPLAY, '-window', 'root', opts.out], { stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`import exited ${r.status}`);
    } else {
      const ff = spawn('ffmpeg',
        ['-y', '-f', 'x11grab', '-framerate', FPS, '-video_size', SIZE,
         '-i', DISPLAY, '-t', String(opts.duration),
         '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', opts.out],
        { stdio: 'inherit' });
      if (opts.tour) await runTour(DISPLAY);
      await new Promise((res, rej) => {
        ff.on('exit', code => code === 0 ? res() : rej(new Error(`ffmpeg exited ${code}`)));
        ff.on('error', rej);
      });
    }

    console.log(`[capture-vscode] wrote ${opts.out}`);
  } finally {
    await cleanup();
  }
}

main().catch(err => { console.error('[capture-vscode]', err.message ?? err); process.exit(1); });
