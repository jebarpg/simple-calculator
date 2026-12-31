/**
 * OTA update check against a GitHub-hosted manifest.
 *
 * Flow (Capgo manual mode, self-hosted — no Capgo Cloud account):
 *   1. GET OTA_MANIFEST_URL -> { version, url, sha256 }
 *      Published by App Please to the "ota" GitHub Release in this
 *      app's repo (bundle.zip + manifest.json assets).
 *   2. If version != current bundle version, CapacitorUpdater.download()
 *      fetches the zip; the plugin verifies and stages it.
 *   3. CapacitorUpdater.set() switches to it and reloads immediately.
 *      If the new bundle never calls notifyAppReady(), it rolls back.
 *
 * NOTE: there is no bundler in generated apps, so the plugin is called
 * through the Capacitor bridge (Capacitor.Plugins / nativePromise) —
 * a bare `import '@capgo/capacitor-updater'` cannot resolve in the
 * WebView and silently killed OTA in earlier builds.
 *
 * The manifest/bundle URLs must be fetchable WITHOUT auth (the app
 * holds no GitHub token — embedding one would leak it to anyone with
 * the APK), so OTA requires the app repo to be public. App Please
 * explains this and asks before making a repo public.
 */

// Builder rewrites this per project:
// https://github.com/<user>/<repo>/releases/download/ota/manifest.json
export const OTA_MANIFEST_URL = 'https://github.com/jebarpg/simple-calculator/releases/download/ota/manifest.json';

function updaterCall(method, options) {
  const cap = window.Capacitor;
  if (!cap?.isNativePlatform?.()) return Promise.resolve(null);
  if (typeof cap.Plugins?.CapacitorUpdater?.[method] === 'function') {
    return cap.Plugins.CapacitorUpdater[method](options);
  }
  if (typeof cap.nativePromise === 'function') {
    return cap.nativePromise('CapacitorUpdater', method, options);
  }
  return Promise.resolve(null);
}
const isNative = () => Boolean(window.Capacitor?.isNativePlatform?.());

/** Must be called once the app has booted successfully. Rollback guard. */
export async function notifyReady() {
  if (isNative()) await updaterCall('notifyAppReady').catch(() => {});
}

export async function currentVersion() {
  if (!isNative()) return 'web-preview';
  try {
    const { bundle } = await updaterCall('current');
    return bundle?.version ?? 'builtin';
  } catch { return 'builtin'; }
}

/**
 * Check manifest; download + apply a newer bundle (set() reloads).
 * Returns {status: 'up-to-date'|'applied'|'unavailable'|'error', ...}
 */
export async function checkForUpdate(onStatus = () => {}) {
  if (!isNative()) return { status: 'unavailable', reason: 'no native bridge' };
  if (OTA_MANIFEST_URL.includes('example.invalid')) {
    onStatus('Updates not set up for this build yet.');
    return { status: 'unavailable', reason: 'manifest URL not configured' };
  }
  try {
    onStatus('Checking for updates…');
    const res = await fetch(OTA_MANIFEST_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
    const manifest = await res.json();
    const mine = await currentVersion();
    if (!manifest.version || manifest.version === mine) {
      onStatus(`Up to date (${mine})`);
      return { status: 'up-to-date', version: mine };
    }
    onStatus(`Downloading update ${manifest.version}…`);
    const bundle = await updaterCall('download', {
      url: manifest.url,
      version: manifest.version,
      ...(manifest.sha256 ? { checksum: manifest.sha256 } : {}),
    });
    onStatus(`Applying update ${manifest.version}…`);
    await updaterCall('set', bundle); // switches + reloads the app
    return { status: 'applied', version: manifest.version };
  } catch (err) {
    onStatus(`Update check failed: ${err.message}`);
    return { status: 'error', error: String(err) };
  }
}

// Auto-run when loaded by a generated app (builder injects
// <script type="module" src="js/ota.js"> into index.html):
// rollback guard first, then a small version/status badge so the user
// can see which bundle is running and whether an update landed.
if (typeof document !== 'undefined' && !window.__appPleaseOtaStarted) {
  window.__appPleaseOtaStarted = true;
  const start = async () => {
    await notifyReady();
    const badge = document.createElement('div');
    badge.id = 'appplease-ota-badge';
    badge.style.cssText = 'position:fixed;right:8px;bottom:calc(8px + env(safe-area-inset-bottom,0px));'
      + 'z-index:99999;font:11px system-ui,sans-serif;padding:3px 8px;border-radius:999px;'
      + 'background:rgba(0,0,0,.55);color:#fff;pointer-events:none;opacity:.85';
    badge.textContent = `Version ${await currentVersion()}`;
    document.body.appendChild(badge);
    if (isNative()) {
      const result = await checkForUpdate((msg) => { badge.textContent = msg; });
      if (result.status === 'up-to-date') {
        badge.textContent = `Version ${result.version} · up to date`;
      }
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else { start(); }
}
