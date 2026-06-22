#!/usr/bin/env node
/**
 * Unified capture script for screenshots and recordings.
 * Supports web apps (Playwright) and desktop apps (platform-native tools).
 * Works on Linux, macOS, and Windows.
 *
 * Usage:
 *   node scripts/capture.mjs screenshot [options]
 *   node scripts/capture.mjs record [options]
 *
 * Options:
 *   --out PATH       Output file path (default: artifacts/captures/<mode>-<timestamp>.<ext>)
 *   --wait N         Seconds to wait for app/page to appear (default: 6)
 *   --settle N       Seconds to wait after app appears before capture (default: 3)
 *   --duration N     Recording duration in seconds (default: 8)
 *   --web            Force web app mode (uses Playwright)
 *   --desktop        Force desktop app mode (uses platform-native tools)
 *   --url URL        URL to capture (web mode, default: http://localhost:5173)
 *   --selector SEL   Wait for this CSS selector before capture (web mode)
 *   --viewport WxH   Viewport size (web mode, default: 1920x1080)
 *
 * Env vars:
 *   APP_TYPE         'web', 'tauri', 'electron', or 'native' (auto-detected if not set)
 *   APP_BINARY       Path to desktop app binary
 *   APP_WINDOW_NAME  Window title for xdotool detection
 *   WEB_URL          Dev server URL for web apps
 *   CAPTURE_DISPLAY  X display for Linux (default: :99)
 *   CAPTURE_SIZE     Screen/viewport size (default: 1920x1080). On Linux the app
 *                    window is resized to fill this and only the window is
 *                    captured — not the whole virtual screen.
 *   CAPTURE_FRAMERATE Recording FPS (default: 25)
 */
import { spawn, spawnSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

// ============================================================================
// Configuration — customize these for your project
// ============================================================================

// Default binary path for desktop apps (Tauri example)
const DEFAULT_BINARY = join(REPO_ROOT, 'src-tauri/target/debug/your-app');

// Window title for desktop app detection
const DEFAULT_WINDOW_NAME = 'Your App';

// Dev server URL for web apps
const DEFAULT_WEB_URL = 'http://localhost:5173';

// ============================================================================
// Environment and defaults
// ============================================================================

const PLATFORM = process.platform; // 'linux', 'darwin', 'win32'
const APP_BINARY = process.env.APP_BINARY ?? DEFAULT_BINARY;
const WINDOW_NAME = process.env.APP_WINDOW_NAME ?? DEFAULT_WINDOW_NAME;
const WEB_URL = process.env.WEB_URL ?? DEFAULT_WEB_URL;
const DISPLAY = process.env.CAPTURE_DISPLAY ?? ':99';
const SIZE = process.env.CAPTURE_SIZE ?? '1920x1080';
const FPS = process.env.CAPTURE_FRAMERATE ?? '25';

// ============================================================================
// Argument parsing
// ============================================================================

function parseArgs(argv) {
  const [mode, ...rest] = argv;
  if (!['screenshot', 'record'].includes(mode)) {
    console.error(`Usage: capture.mjs <screenshot|record> [options]

Options:
  --out PATH       Output file path
  --wait N         Seconds to wait for app (default: 6)
  --settle N       Seconds to settle before capture (default: 3)
  --duration N     Recording duration (default: 8)
  --web            Force web app mode (Playwright)
  --desktop        Force desktop app mode
  --url URL        URL for web capture (default: ${DEFAULT_WEB_URL})
  --selector SEL   CSS selector to wait for (web mode)
  --viewport WxH   Viewport size (default: 1920x1080)
`);
    process.exit(2);
  }

  const opts = {
    mode,
    out: null,
    wait: 6,
    settle: 3,
    duration: 8,
    web: false,
    desktop: false,
    url: WEB_URL,
    selector: null,
    viewport: SIZE,
  };

  for (let i = 0; i < rest.length; i++) {
    const k = rest[i];
    const v = rest[i + 1];
    switch (k) {
      case '--out': opts.out = v; i++; break;
      case '--wait': opts.wait = Number(v); i++; break;
      case '--settle': opts.settle = Number(v); i++; break;
      case '--duration': opts.duration = Number(v); i++; break;
      case '--web': opts.web = true; break;
      case '--desktop': opts.desktop = true; break;
      case '--url': opts.url = v; i++; break;
      case '--selector': opts.selector = v; i++; break;
      case '--viewport': opts.viewport = v; i++; break;
      default:
        console.error(`Unknown option: ${k}`);
        process.exit(2);
    }
  }

  if (!opts.out) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const ext = mode === 'screenshot' ? 'png' : 'mp4';
    opts.out = join(REPO_ROOT, 'artifacts', 'captures', `${mode}-${ts}.${ext}`);
  }

  return opts;
}

// ============================================================================
// Utility functions
// ============================================================================

function which(bin) {
  try {
    if (PLATFORM === 'win32') {
      execSync(`where ${bin}`, { stdio: 'ignore' });
    } else {
      execSync(`which ${bin}`, { stdio: 'ignore' });
    }
    return true;
  } catch {
    return false;
  }
}

function requireTool(bin, installHint) {
  if (!which(bin)) {
    console.error(`[capture] missing '${bin}'. Install with: ${installHint}`);
    process.exit(3);
  }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ============================================================================
// App type detection
// ============================================================================

function detectAppType(opts) {
  // Explicit flags take precedence
  if (opts.web) return 'web';
  if (opts.desktop) return detectDesktopType();

  // Check env var
  const envType = process.env.APP_TYPE?.toLowerCase();
  if (envType) return envType;

  // Auto-detect from project structure
  return autoDetectAppType();
}

function detectDesktopType() {
  if (existsSync(join(REPO_ROOT, 'src-tauri/Cargo.toml'))) return 'tauri';
  if (hasElectronDep()) return 'electron';
  return 'native';
}

function autoDetectAppType() {
  // Check for Tauri
  if (existsSync(join(REPO_ROOT, 'src-tauri/Cargo.toml'))) {
    return 'tauri';
  }

  // Check package.json for framework hints
  const pkgPath = join(REPO_ROOT, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };

      // Electron app
      if (allDeps.electron) return 'electron';

      // Web app frameworks
      const webFrameworks = ['vite', 'next', 'nuxt', 'astro', 'remix', '@sveltejs/kit', 'gatsby', 'create-react-app'];
      if (webFrameworks.some(f => allDeps[f])) return 'web';
    } catch {}
  }

  // Default to desktop native if we can't determine
  console.warn('[capture] Could not auto-detect app type. Use --web or --desktop flag.');
  return 'native';
}

function hasElectronDep() {
  const pkgPath = join(REPO_ROOT, 'package.json');
  if (!existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    return !!(pkg.dependencies?.electron || pkg.devDependencies?.electron);
  } catch {
    return false;
  }
}

// ============================================================================
// Web capture (Playwright)
// ============================================================================

async function captureWeb(opts) {
  // Check for Playwright
  let playwright;
  try {
    playwright = await import('playwright');
  } catch {
    console.error('[capture] Playwright not installed. Run: npm install -D playwright && npx playwright install chromium');
    process.exit(3);
  }

  const [width, height] = opts.viewport.split('x').map(Number);

  console.log(`[capture] Launching browser for ${opts.url}`);
  const browser = await playwright.chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    // Navigate and wait
    await page.goto(opts.url, { waitUntil: 'networkidle', timeout: opts.wait * 1000 });

    // Wait for specific selector if provided
    if (opts.selector) {
      console.log(`[capture] Waiting for selector: ${opts.selector}`);
      await page.waitForSelector(opts.selector, { timeout: opts.wait * 1000 });
    }

    // Settle time for animations/rendering
    if (opts.settle > 0) {
      console.log(`[capture] Settling for ${opts.settle}s`);
      await sleep(opts.settle * 1000);
    }

    mkdirSync(dirname(opts.out), { recursive: true });

    if (opts.mode === 'screenshot') {
      await page.screenshot({ path: opts.out, fullPage: false });
      console.log(`[capture] Screenshot saved: ${opts.out}`);
    } else {
      // Recording with Playwright
      // Start a new context with video recording
      await context.close();

      const recordContext = await browser.newContext({
        viewport: { width, height },
        recordVideo: { dir: dirname(opts.out), size: { width, height } },
      });
      const recordPage = await recordContext.newPage();

      await recordPage.goto(opts.url, { waitUntil: 'networkidle', timeout: opts.wait * 1000 });
      if (opts.selector) {
        await recordPage.waitForSelector(opts.selector, { timeout: opts.wait * 1000 });
      }

      console.log(`[capture] Recording for ${opts.duration}s`);
      await sleep(opts.duration * 1000);

      await recordPage.close();
      await recordContext.close();

      // Playwright saves video with auto-generated name, we need to rename
      const video = recordPage.video();
      if (video) {
        const videoPath = await video.path();
        const { rename } = await import('node:fs/promises');
        await rename(videoPath, opts.out);
        console.log(`[capture] Recording saved: ${opts.out}`);
      }
    }
  } finally {
    await browser.close();
  }
}

// ============================================================================
// Desktop capture - Linux (Xvfb)
// ============================================================================

async function captureDesktopLinux(opts, appType) {
  requireTool('Xvfb', 'apt-get install -y xvfb');
  requireTool('xdpyinfo', 'apt-get install -y x11-utils');
  if (opts.mode === 'screenshot') {
    requireTool('import', 'apt-get install -y imagemagick');
  } else {
    requireTool('ffmpeg', 'apt-get install -y ffmpeg');
  }

  ensureBinary(appType);
  mkdirSync(dirname(opts.out), { recursive: true });

  const [w, h] = SIZE.split('x');
  let xvfb, app;

  const cleanup = async () => {
    if (app && !app.killed) try { app.kill('SIGTERM'); } catch {}
    if (xvfb && !xvfb.killed) try { xvfb.kill('SIGTERM'); } catch {}
  };

  process.on('SIGINT', () => cleanup().finally(() => process.exit(130)));
  process.on('SIGTERM', () => cleanup().finally(() => process.exit(143)));

  try {
    // Start Xvfb
    xvfb = spawn('Xvfb', [DISPLAY, '-screen', '0', `${w}x${h}x24`, '-nolisten', 'tcp'], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    await waitForX(DISPLAY);
    console.log(`[capture] Xvfb started on ${DISPLAY}`);

    // Build app environment
    const appEnv = { ...process.env, DISPLAY };

    // App-specific env hints
    if (appType === 'tauri') {
      appEnv.WEBKIT_DISABLE_COMPOSITING_MODE = '1';
      appEnv.WEBKIT_DISABLE_DMABUF_RENDERER = '1';
    }

    // Launch app
    const appArgs = appType === 'electron' ? ['--no-sandbox', '--disable-gpu'] : [];
    app = spawn(APP_BINARY, appArgs, {
      env: appEnv,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    console.log(`[capture] Launched ${APP_BINARY}`);

    // Wait for window
    await waitForWindow(DISPLAY, WINDOW_NAME, opts.wait * 1000);

    // There's no window manager under Xvfb to maximize the window, so the app
    // opens at its default size (smaller than the virtual screen). Resize it to
    // fill the screen so captures use the full configured resolution instead of
    // leaving a margin. Done before the settle so the UI reflows in time.
    if (which('xdotool')) {
      const sr = spawnSync('xdotool', ['search', '--name', WINDOW_NAME], {
        env: { ...process.env, DISPLAY },
      });
      const wid = sr.stdout?.toString().trim().split('\n').filter(Boolean).pop();
      if (wid) {
        spawnSync('xdotool', ['windowmove', wid, '0', '0'], { env: { ...process.env, DISPLAY } });
        spawnSync('xdotool', ['windowsize', wid, String(w), String(h)], { env: { ...process.env, DISPLAY } });
      }
    }

    if (opts.settle > 0) {
      console.log(`[capture] Settling for ${opts.settle}s`);
      await sleep(opts.settle * 1000);
    }

    // Capture just the app window so the Xvfb root background doesn't bleed in
    // as a black strip wherever the window is smaller than the screen. Falls
    // back to the root display when xdotool can't resolve the window.
    const geom = getWindowGeometry(DISPLAY, WINDOW_NAME);
    if (!geom) {
      console.warn('[capture] Window geometry unavailable; capturing full screen (may include background)');
    }

    if (opts.mode === 'screenshot') {
      const target = geom ? ['-window', geom.id] : ['-window', 'root'];
      const r = spawnSync('import', ['-display', DISPLAY, ...target, opts.out], { stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`import exited ${r.status}`);
      console.log(`[capture] Screenshot saved: ${opts.out}`);
    } else {
      const videoSize = geom ? `${geom.w}x${geom.h}` : SIZE;
      const input = geom ? `${DISPLAY}+${geom.x},${geom.y}` : DISPLAY;
      const r = spawnSync('ffmpeg', [
        '-y', '-f', 'x11grab', '-framerate', FPS, '-video_size', videoSize,
        '-i', input, '-t', String(opts.duration),
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', opts.out
      ], { stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`ffmpeg exited ${r.status}`);
      console.log(`[capture] Recording saved: ${opts.out}`);
    }
  } finally {
    await cleanup();
  }
}

async function waitForX(display, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (spawnSync('xdpyinfo', ['-display', display], { stdio: 'ignore' }).status === 0) return;
    await sleep(100);
  }
  throw new Error(`Xvfb display ${display} never became ready`);
}

async function waitForWindow(display, name, timeoutMs) {
  if (!which('xdotool')) {
    await sleep(timeoutMs);
    return;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = spawnSync('xdotool', ['search', '--name', name], {
      env: { ...process.env, DISPLAY: display },
    });
    if (r.status === 0 && r.stdout.toString().trim()) return;
    await sleep(200);
  }
  console.warn(`[capture] Window "${name}" not found; capturing root display`);
}

/**
 * Resolve the app window's id + geometry (x, y, w, h) so we can capture exactly
 * the window instead of the whole virtual screen. Without this, the Xvfb root
 * background shows up as a black strip wherever the window is smaller than the
 * screen. Returns null when xdotool is unavailable or the window can't be
 * found, so callers fall back to grabbing the root.
 */
function getWindowGeometry(display, name) {
  if (!which('xdotool')) return null;
  const search = spawnSync('xdotool', ['search', '--name', name], {
    env: { ...process.env, DISPLAY: display },
  });
  const id = search.stdout?.toString().trim().split('\n').filter(Boolean).pop();
  if (!id) return null;
  const geo = spawnSync('xdotool', ['getwindowgeometry', '--shell', id], {
    env: { ...process.env, DISPLAY: display },
  });
  if (geo.status !== 0) return null;
  const vars = {};
  for (const line of geo.stdout.toString().split('\n')) {
    const m = line.match(/^(\w+)=(.*)$/);
    if (m) vars[m[1]] = m[2];
  }
  const x = parseInt(vars.X, 10);
  const y = parseInt(vars.Y, 10);
  let w = parseInt(vars.WIDTH, 10);
  let h = parseInt(vars.HEIGHT, 10);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  // libx264 + yuv420p requires even dimensions.
  w -= w % 2;
  h -= h % 2;
  return { id, x, y, w, h };
}

// ============================================================================
// Desktop capture - macOS
// ============================================================================

async function captureDesktopMacOS(opts, appType) {
  requireTool('screencapture', 'Built into macOS');
  if (opts.mode === 'record') {
    requireTool('ffmpeg', 'brew install ffmpeg');
  }

  ensureBinary(appType);
  mkdirSync(dirname(opts.out), { recursive: true });

  let app;
  const cleanup = () => {
    if (app && !app.killed) try { app.kill('SIGTERM'); } catch {}
  };

  process.on('SIGINT', () => { cleanup(); process.exit(130); });
  process.on('SIGTERM', () => { cleanup(); process.exit(143); });

  try {
    // Launch app
    app = spawn('open', ['-a', APP_BINARY, '--wait-apps'], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    // Alternative: spawn the binary directly
    // app = spawn(APP_BINARY, [], { stdio: ['ignore', 'inherit', 'inherit'] });

    console.log(`[capture] Launched ${APP_BINARY}`);
    console.log(`[capture] Waiting ${opts.wait}s for app to start`);
    await sleep(opts.wait * 1000);

    if (opts.settle > 0) {
      console.log(`[capture] Settling for ${opts.settle}s`);
      await sleep(opts.settle * 1000);
    }

    if (opts.mode === 'screenshot') {
      // -x: no sound, capture screen silently
      const r = spawnSync('screencapture', ['-x', opts.out], { stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`screencapture exited ${r.status}`);
      console.log(`[capture] Screenshot saved: ${opts.out}`);
    } else {
      // Use screencapture -v for video (macOS 10.14+) or ffmpeg
      // screencapture -v records until you stop it, so we use ffmpeg instead
      const [w, h] = SIZE.split('x');

      // List capture devices to find screen index
      // ffmpeg -f avfoundation -list_devices true -i ""
      // Usually "Capture screen 0" is index 1 or 2

      const r = spawnSync('ffmpeg', [
        '-y',
        '-f', 'avfoundation',
        '-framerate', FPS,
        '-i', '1:none',  // Screen index 1, no audio
        '-t', String(opts.duration),
        '-vf', `scale=${w}:${h}`,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        opts.out
      ], { stdio: 'inherit' });

      if (r.status !== 0) throw new Error(`ffmpeg exited ${r.status}`);
      console.log(`[capture] Recording saved: ${opts.out}`);
    }
  } finally {
    cleanup();
  }
}

// ============================================================================
// Desktop capture - Windows
// ============================================================================

async function captureDesktopWindows(opts, appType) {
  if (opts.mode === 'record') {
    requireTool('ffmpeg', 'choco install ffmpeg OR winget install ffmpeg');
  }

  ensureBinary(appType);
  mkdirSync(dirname(opts.out), { recursive: true });

  let app;
  const cleanup = () => {
    if (app && !app.killed) try { app.kill('SIGTERM'); } catch {}
  };

  process.on('SIGINT', () => { cleanup(); process.exit(130); });
  process.on('SIGTERM', () => { cleanup(); process.exit(143); });

  try {
    // Launch app
    app = spawn(APP_BINARY, [], {
      stdio: ['ignore', 'inherit', 'inherit'],
      shell: true,
    });

    console.log(`[capture] Launched ${APP_BINARY}`);
    console.log(`[capture] Waiting ${opts.wait}s for app to start`);
    await sleep(opts.wait * 1000);

    if (opts.settle > 0) {
      console.log(`[capture] Settling for ${opts.settle}s`);
      await sleep(opts.settle * 1000);
    }

    if (opts.mode === 'screenshot') {
      // PowerShell screenshot
      const psScript = `
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.Screen]::PrimaryScreen | ForEach-Object {
          $bitmap = New-Object System.Drawing.Bitmap($_.Bounds.Width, $_.Bounds.Height)
          $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
          $graphics.CopyFromScreen($_.Bounds.Location, [System.Drawing.Point]::Empty, $_.Bounds.Size)
          $bitmap.Save('${opts.out.replace(/\\/g, '\\\\')}')
        }
      `;
      const r = spawnSync('powershell', ['-Command', psScript], { stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`PowerShell screenshot failed`);
      console.log(`[capture] Screenshot saved: ${opts.out}`);
    } else {
      // ffmpeg gdigrab for recording
      const r = spawnSync('ffmpeg', [
        '-y',
        '-f', 'gdigrab',
        '-framerate', FPS,
        '-i', 'desktop',
        '-t', String(opts.duration),
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        opts.out
      ], { stdio: 'inherit' });

      if (r.status !== 0) throw new Error(`ffmpeg exited ${r.status}`);
      console.log(`[capture] Recording saved: ${opts.out}`);
    }
  } finally {
    cleanup();
  }
}

// ============================================================================
// Binary management
// ============================================================================

function ensureBinary(appType) {
  if (existsSync(APP_BINARY)) return;

  if (process.env.CAPTURE_SKIP_BUILD === '1') {
    console.error(`[capture] Binary not found: ${APP_BINARY}`);
    console.error('Set APP_BINARY env var or build the app first.');
    process.exit(4);
  }

  // TODO: Add your project's build command here
  // Example for Tauri:
  // if (appType === 'tauri') {
  //   console.log('[capture] Building Tauri app...');
  //   const r = spawnSync('cargo', ['build', '--manifest-path', 'src-tauri/Cargo.toml'], {
  //     cwd: REPO_ROOT,
  //     stdio: 'inherit',
  //   });
  //   if (r.status !== 0) process.exit(r.status ?? 1);
  //   return;
  // }

  console.error(`[capture] Binary not found: ${APP_BINARY}`);
  console.error('Add a build step in ensureBinary() or build manually.');
  process.exit(4);
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const appType = detectAppType(opts);

  console.log(`[capture] Platform: ${PLATFORM}, App type: ${appType}, Mode: ${opts.mode}`);

  if (appType === 'web') {
    await captureWeb(opts);
  } else {
    switch (PLATFORM) {
      case 'linux':
        await captureDesktopLinux(opts, appType);
        break;
      case 'darwin':
        await captureDesktopMacOS(opts, appType);
        break;
      case 'win32':
        await captureDesktopWindows(opts, appType);
        break;
      default:
        console.error(`[capture] Unsupported platform: ${PLATFORM}`);
        process.exit(5);
    }
  }
}

main().catch(err => {
  console.error('[capture]', err.message ?? err);
  process.exit(1);
});
