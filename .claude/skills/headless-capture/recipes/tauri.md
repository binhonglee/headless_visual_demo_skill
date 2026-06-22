# Recipe: Tauri (own-binary)

Use the generic `templates/capture.mjs` — Tauri diverges from it only by
**values**, not structure. Copy the template to the project's scripts dir
(e.g. `scripts/capture.mjs`) and fill in the swap-ins below. The same shape
applies to Electron / GTK / Qt / any own-binary X11 app — only the values change.

## Detect

- `src-tauri/Cargo.toml`, `tauri.conf.json` present.

## Swap-ins for `templates/capture.mjs`

- **`APP_BINARY`** (env or `DEFAULT_BINARY`) → `src-tauri/target/{debug,release}/<name>`
  (lands here after build).
- **`APP_WINDOW_NAME`** (env or `DEFAULT_WINDOW_NAME`) → the app's window title
  (from `tauri.conf.json` → `windows[].title`).
- **`ensureBinary()` build step**:
  ```js
  spawnSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'inherit', shell: true });
  spawnSync('cargo',
    ['build', '--manifest-path', 'src-tauri/Cargo.toml'],
    { cwd: REPO_ROOT, stdio: 'inherit' });
  ```
- **WebKitGTK env hints** — already wired in `captureDesktopLinux` for
  `appType === 'tauri'`:
  ```js
  WEBKIT_DISABLE_COMPOSITING_MODE: '1',
  WEBKIT_DISABLE_DMABUF_RENDERER: '1',
  ```

## Resolution & framing (already in the template)

- Default `CAPTURE_SIZE` is `1920x1080` for marketing-grade media.
- Under Xvfb there's no window manager to maximize the window, so the template
  resizes it to fill the screen after launch, then **captures the window region
  only** (via `xdotool getwindowgeometry`) instead of the whole virtual screen —
  otherwise the screen background bleeds in as a black strip wherever the window
  is smaller than the screen. Falls back to root capture when `xdotool` is
  unavailable.

## Preset state (optional)

If the app reads a config dir, seed a throwaway one per run so the capture
opens to a known state — e.g. point an IDE/Git app at a specific repo:

```js
const configDir = await mkdtemp(join(tmpdir(), 'app-capture-'));
await writeFile(join(configDir, 'settings.json'), JSON.stringify({ defaultRepo: opts.repo }, null, 2));
// …then pass APP_CONFIG_DIR: configDir in the spawn env, and clean it up.
```

## Gotchas

- **Build deps**: if `cargo build` fails with `gdk-3.0 not found` or similar,
  install `libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev
  librsvg2-dev libcurl4-openssl-dev libssl-dev pkg-config`. The SessionStart
  hook intentionally omits these (heavy, only needed when building) — flag them
  in the project docs.
- **Tours**: `xdotool` clicks during a live `record` work on Xvfb when
  coordinates are calibrated. `mousemove --window` coords are relative to the
  **decorated** window — low Y hits the title-bar logo, not the webview.
  Calibrate from a screenshot first.
