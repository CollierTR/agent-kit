---
name: ui-screenshot
description: Capture and share UI screenshots during remote development — web pages via Playwright or mobile apps on a running Android emulator/device via adb. Use when the user asks for a screenshot/picture of the UI, wants to see what a page or app screen looks like, or is reviewing UI remotely and needs visual feedback.
---

# UI Screenshot (remote dev)

Use this whenever the user asks for a screenshot/picture of the UI, or wants to see what a screen looks like while developing remotely (for example on an Arch Linux dev machine accessed over **Tailscale** or **LAN**).

Supports two capture sources, both using the **same sharing flow** (static file server on port 8790+ bound to `0.0.0.0` and `SCREENSHOT_URL_*` links):

1. **Web (default)** — Playwright + system Chromium against a dev server URL.
2. **Android emulator / device** — `adb exec-out screencap -p` (no Playwright or Chromium needed). Use this for Expo / React Native / native Android projects, or whenever the user asks to see the app on an emulator.

The capture script is **bundled with this skill**, not in the project repo:
`scripts/screenshot-ui.mjs` (relative to this skill's `Base directory for this skill`, shown below).

Below, `SCRIPT` means the absolute path `<skill base directory>/scripts/screenshot-ui.mjs`. Always run it with `node "$SCRIPT"` (or the full path directly) so it works from **any** project directory.

---

## Choose the source

- **User asks for a web page / URL / website UI** (or project is a web app): use **Web mode** below.
- **User asks for a mobile app screen, emulator screenshot, React Native / Expo UI, or mentions Android Studio / emulator**: use **Android Emulator mode** below (do NOT capture the web build instead when they asked for mobile/emulator).

---

## Web mode (Playwright + Chromium)

1. **Figure out the target URL and dev server in THIS project.**
   - Don't assume ports: check running dev servers (`ss -ltnp`) and the project's `package.json` / framework config.
   - **Prefer passing a full URL with port** (e.g. `--url http://localhost:5173/about`) — unambiguous even when other projects' dev servers are running on the same machine.
   - If the user already has a dev server running (e.g. on `:3000`, `:5173`, `:4321`), pass its URL — the script will NOT restart it.
   - If `--url` is a **path** like `/about` (not a full URL), the script uses `--web-port` / `SCREENSHOT_WEB_PORT`, else the project's configured dev port (`package.json` `--port`, vite/astro/next config), else an open common port (`3000`, `5173`, `4321`, `8080`, `4173`, `4200`, `8000`), else `3000`.

2. **Capture** (run from the project directory):
   ```sh
   node <skill-dir>/scripts/screenshot-ui.mjs --url http://localhost:5173/about --name about
   ```
   - If the local dev server port is down, the script tries to start the web server via `--web-command` (or `package.json` `"dev"` script). Pass `--no-start` to only capture an already-running server.
   - It **never** auto-starts an API server unless `--api-command "<cmd>" --api-port <port>` is passed.
   - Playwright is resolved from the project's `node_modules` or global npm (`playwright`, `playwright-core`, `@playwright/test`) and uses `/usr/bin/chromium` (override with `SCREENSHOT_CHROMIUM_PATH`).

3. Go to **Share the screenshot**.

### Web examples

```sh
SCRIPT="<skill base directory>/scripts/screenshot-ui.mjs"

node "$SCRIPT" --url /about --name about --web-port 5173
node "$SCRIPT" --url http://localhost:5173/dashboard --name dashboard --no-start
node "$SCRIPT" --url / --web-port 8080 --web-command "python3 -m http.server 8080" --name static-home
node "$SCRIPT" --url /admin --web-port 4321 --api-port 8787 --api-command "npm run dev:api" --name admin
```

---

## Android Emulator / device mode (`adb`)

Emulator capture runs **adb directly** — it works even when Playwright is not installed and on `-no-window` (headless) emulators. Output is the exact emulator screen resolution (e.g. `720x1280`).

### 1. Make sure an emulator/device is connected

```sh
adb devices   # should show e.g. emulator-5554	device
```

If nothing is connected:
- **Boot via harness `shell` `background: true` with a long `timeout` (e.g. `3600000`)** — do NOT use `nohup ... &` inside a one-shot shell: the harness kills the process group when that shell exits, killing your emulator.
- Find `emulator` under the SDK (verify paths with `ls` — `ANDROID_HOME` can point to a nonexistent directory!):
  ```sh
  export ANDROID_HOME="$HOME/Android/Sdk" ANDROID_SDK_ROOT="$HOME/Android/Sdk"
  export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
  emulator -list-avds
  exec emulator -avd <AVD_NAME> -no-window -no-audio -no-boot-anim -no-snapshot-save
  ```
  (`-no-window` keeps the emulator off the user's desktop; screenshots still work.)
- Wait for boot before capturing: `adb wait-for-device` and `adb shell getprop sys.boot_completed` → `1`.
- If no emulator exists yet and Android Studio is installed, AVDs live under `~/.android/avd` and SDK at `~/Android/Sdk` (or set `ANDROID_HOME` before running).
- Or let the script boot an AVD for you with `--avd <name>` (it uses `detached` spawn which survives the script process, and waits for `sys.boot_completed=1`).

### 2. Get the app on screen (Expo / React Native tips from real testing)

- **Fastest without native build: Expo Go.** Check Expo Go is installed (`adb shell pm list packages | grep host.exp.exponent`). If missing, download the exact SDK-matching APK from `https://api.expo.dev/v2/versions` (`sdkVersions["<major>.0.0"].androidClientUrl`) and `adb install -r` it. (`expo-sqlite` is bundled in Expo Go.)
- Start Metro for Expo Go (`npx expo start --go --port 8081`) in a tracked background task (`timeout: 3600000`):
  - **Do NOT pass `CI=1`** (or run `--no-cache` and restart after edits): `CI=1` disables Metro file watching, so Metro serves **stale cached bundles** after you edit source files and reload.
  - `adb reverse tcp:8081 tcp:8081` so emulator `127.0.0.1:8081` reaches host Metro.
- Open the project on emulator:
  - Deep link via the package (don't hardcode `-n` explicit activity if `resolve-activity` differs — verify with `cmd package resolve-activity --brief -a android.intent.action.VIEW -d "exp://127.0.0.1:8081"`):
    ```sh
    adb shell am force-stop host.exp.exponent
    adb shell am start -a android.intent.action.VIEW -d "exp://127.0.0.1:8081" host.exp.exponent
    ```
  - If Expo Go opens its home/sign-in screen instead of the app, `adb shell pm clear host.exp.exponent` and retry the deep link, then handle first-run onboarding:
    - Tap `"Continue"` on the developer-menu onboarding card, then press **Back** (`adb shell input keyevent 4`) once to close the dev menu sheet that opens next.
  - Or use a dev build (`npx expo run:android` / `cd android && ./gradlew installDebug`) and open it directly.
- **Driving screens before capture** (tap cards, type text, switch tabs):
  - React Native `testID` maps to Android `resource-id` in UIAutomator (find with `adb shell uiautomator dump /sdcard/ui.xml` + `adb pull`), except bottom tab buttons which you can tap by their bottom label text (filter `y > 1050` so you don't tap the header).
  - `uiautomator dump` is slow on cold emulators (~2s) and modals slide in asynchronously — **poll for the element up to ~15s** instead of fixed 1s sleeps.
  - `adb shell input text` spaces must be `%s` (`text.replace(/ /g, "%s")`).
  - **Never send `KEYCODE_ESCAPE` (`111`) or `BACK` (`4`) just to hide the keyboard in a modal** — both dismiss the RN `Modal` (`onRequestClose`). Tap the modal's button directly or tap an input first.
  - Use **Maestro** if installed (drives by `id`/`text` with built-in retry and works on dev builds via `npm run test:e2e`).
- If Java is needed for Maestro or Gradle and `java` isn't on `PATH`, Android Studio's bundled JDK is at `/opt/android-studio/jbr` (`export JAVA_HOME=/opt/android-studio/jbr` and add `$JAVA_HOME/bin` to `PATH`). On 7.5 GiB RAM machines, run Gradle with `--max-workers=2 -Dorg.gradle.jvmargs="-Xmx1536m"` and never run Jest concurrently with Gradle.

### 3. Capture with the script

```sh
# Auto-pick the connected emulator/device:
node <skill-dir>/scripts/screenshot-ui.mjs --emulator --name focus-screen

# Target a specific serial or boot an AVD if none is running:
node <skill-dir>/scripts/screenshot-ui.mjs --emulator --serial emulator-5554 --name settings
node <skill-dir>/scripts/screenshot-ui.mjs --avd Small_Phone --name home

# Share a PNG you already captured (e.g. several shots from one emulator session):
node <skill-dir>/scripts/screenshot-ui.mjs --from-file /tmp/shot.png --name modal-open
```

- Saves to `<project>/screenshots/<name>.png` by default (`--out-dir` overrides). Pass `--out-dir /tmp/opencode/screenshots` to avoid writing into the project.
- **`adb` path gotcha:** scripts must not blindly trust `process.env.ANDROID_HOME` — on some machines it is set to a nonexistent folder (e.g. `~/.android-sdk` when the real SDK is `~/Android/Sdk`). The bundled script checks `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `~/Android/Sdk`, and `PATH`, verifying each with `existsSync`.

---

## Share the screenshot (both modes)

1. The script starts a static file server for the output directory (bound to `0.0.0.0`, starting at port **8790**) and prints `SCREENSHOT_PATH`, `SCREENSHOT_URL_TAILSCALE`, `SCREENSHOT_URL_LAN`, and `SCREENSHOT_URL_LOCAL`. **Always use the URLs the script prints.**
   - If port 8790 is serving a *different* directory, the script uses the next free port (8791, etc.) without killing the other server. Multiple captures in one session reuse the same server — you can copy additional emulator screenshots into that same served directory and share their URLs immediately.
2. **Verify reachability yourself** (`curl -sI <url>` returns `200`) for each URL you share.
3. Reply with:
   - the **Tailscale URL** first (works from any device on the tailnet — e.g. user's phone/laptop over Tailscale)
   - the **LAN URL** second (same local network)
   - the saved file path (`screenshots/<name>.png`)
4. **Leave dev servers and the screenshot static server running** after capture (useful for follow-ups). Do not kill them unless asked.
5. **Do not commit screenshots.** The script warns if `screenshots/` isn't in the project's `.gitignore`; suggest adding `screenshots/` or use `--out-dir /tmp/opencode/screenshots`.

## Options summary

- Common: `--name`, `--out-dir`, `--no-serve`, `--no-start`, `--wait-ms` (default `500`), `--help`.
- Web: `--url <url|path>`, `--full-page` / `--no-full-page`, `--width`, `--height`, `--web-port`, `--web-command`, `--api-port`, `--api-command`, `--no-start`.
- Emulator / file: `--emulator` (alias `--from-emulator`), `--serial <adb serial>`, `--avd <AVD name>` (boots if needed, implies `--emulator`), `--from-file <png>`.
- Env: `SCREENSHOT_URL`, `SCREENSHOT_WEB_PORT`, `SCREENSHOT_WEB_COMMAND`, `SCREENSHOT_API_PORT`, `SCREENSHOT_API_COMMAND`, `SCREENSHOT_NO_START=1`, `SCREENSHOT_OUT_DIR`, `SCREENSHOT_SERVE_PORT`, `SCREENSHOT_CHROMIUM_PATH`, `SCREENSHOT_EMULATOR=1`, `SCREENSHOT_ANDROID_SERIAL`, `SCREENSHOT_AVD`.

## Troubleshooting

- **User can't load the screenshot URL:**
  - **Wrong network:** use the Tailscale URL when remote (`tailscale status`, `tailscale ip -4` — verify `100.x` IP); LAN URL only on the same LAN; `localhost` only on the dev machine itself.
  - **Wrong port / serving another folder:** Don't assume port 8790. Use the exact `SCREENSHOT_URL_*` printed, and confirm with `curl -sI http://127.0.0.1:<port>/<file>.png`.
  - **Firewall blocking the port:** only if the user asks, allow temporarily (`sudo firewall-cmd --add-port=<port>/tcp` or `sudo ufw allow <port>/tcp`).
- **`adb not found` or `adb` fails:** `ANDROID_HOME` may point to a stale path. Locate SDK via `ls -d ~/Android/Sdk /opt/android-sdk ~/.android-sdk` and `ls` its `platform-tools/adb`. Ensure `adb devices` shows `device` (not `offline` — run `adb kill-server && adb start-server` if offline, or `pm clear` Expo Go only as last resort).
- **Screenshot shows Expo Go home / sign-in / onboarding instead of app:** dismiss `"Continue"` + Back (dev menu), or run `adb shell pm clear host.exp.exponent` and launch the `exp://` deep link fresh.
- **Code edits not appearing in screenshots on Expo Go:** Metro was started with `CI=1` (watch mode off). Restart Metro without `CI=1` (or `--clear`), then reload the app on emulator.
- **Web: Playwright not found:** `npm i -D playwright` (or `playwright-core` with system Chromium). Emulator mode does not need Playwright.
- **Web: Chromium launch failed:** set `SCREENSHOT_CHROMIUM_PATH` to an installed Chrome/Chromium binary, or run `npx playwright install chromium`.
- **Web: page blank / still loading:** rerun with `--wait-ms 1500` (or more) and ensure backend is running.
