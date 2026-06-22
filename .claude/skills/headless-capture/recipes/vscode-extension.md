# Recipe: VS Code extension

Use the specialized **`templates/capture-vscode-extension.mjs`**, not the generic
`capture.mjs`. The "app" here isn't your binary — it's a real VS Code (Electron)
editor hosting your extension, which adds lifecycle steps the own-binary skeleton
has no slot for. Copy the template to e.g. `scripts/capture-vscode.mjs` and fill
in the TODOs.

## Detect

- A `package.json` with `engines.vscode` and `contributes` / `activationEvents`.

## The four things that make this different

1. **Get a real VS Code.** Download a stable build once and cache it (the
   template fetches `https://update.code.visualstudio.com/latest/linux-x64/stable`
   into `.vscode-test/cache/`, ~255 MB). **Gitignore `.vscode-test`** — never
   commit it. The downloaded version just needs to satisfy your
   `engines.vscode`.
2. **Build the extension first.** The template runs your compile command so
   `package.json`'s `main` output exists (`out/extension.js` or similar), then
   launches with `--extensionDevelopmentPath=<repo>` (Extension Development Host
   mode). Auto-compiles unless `CAPTURE_SKIP_BUILD=1`.
3. **Open your UI on launch — the key trick.** VS Code has **no flag to run a
   command at startup**, and it opens to an empty editor, so a naive capture
   shows nothing useful. Instead, seed a throwaway `--user-data-dir` with a
   `User/settings.json` that makes your extension open its panel itself. If your
   extension exposes an "auto-open" setting (e.g. `your-extension.autoOpen:
   always`), set it in `AUTO_OPEN_SETTINGS`. If it doesn't, either add a
   capture-only activation branch (gated on an env var your extension reads), or
   fall back to an `xdotool` command-palette step (`ctrl+shift+p` → command name
   → `Return`) in `runTour` — more fragile, so prefer a setting/activation.
4. **Electron under Xvfb** needs `--no-sandbox --disable-gpu`. The `dbus` and SSL
   handshake errors in the log are harmless container noise — ignore them.

## Launch args (already in the template)

```
<folder-to-open>
--extensionDevelopmentPath=<repo>
--user-data-dir=<tmp>   --extensions-dir=<tmp>
--disable-workspace-trust --skip-welcome --skip-release-notes --disable-telemetry
--no-sandbox --disable-gpu --new-window
```

Open a folder with real content (default: the repo itself) so the extension has
something to show.

## Calibration notes

- **Window name** for `xdotool`/settle is `Visual Studio Code` (matches as a
  substring even in `[Extension Development Host]` titles).
- **Display**: default `:98`, distinct from the own-binary script (`:99`)
  so both can run in parallel.
- **Resize to fill**: Electron opens at its own default size (~1290x800), which
  leaves a black border once the Xvfb screen is larger. The template resizes the
  window to fill the screen after launch (there's no window manager to maximize
  it), so root capture is correct — no per-window cropping needed.
- **Settle generously** (~6–12s): the workbench *and* your webview bundle must
  paint before the grab.
- **Tour ordering**: if clicking opens a **modal overlay** (e.g. a detail
  panel), do it **last** and `Escape` out — a modal absorbs every later click
  underneath it. Toggles / scrolling / "load more" go first while the surface is
  interactive. Coords are fractions of `CAPTURE_SIZE`.

## Webview-only changes → prefer Playwright

If the change lives **entirely inside the extension's webview** (not the editor
chrome), this full-editor capture is overkill. Two faster, more reliable options
grab just the **webview DOM**:

- Render the webview's HTML standalone in Playwright (reuse your webview e2e test
  harness), or
- Attach Playwright over CDP to the running Electron instance.

Reach for this template when you need the **editor chrome / integration** shown
(activity bar, sidebar, your panel in context) — not just the webview content.

## Knobs

`VSCODE_BINARY`, `VSCODE_CHANNEL`, `CAPTURE_DISPLAY`, `CAPTURE_SIZE`
(default `1920x1080`), `CAPTURE_FRAMERATE`, `CAPTURE_SKIP_BUILD=1`, plus `--repo`
(folder to open).
