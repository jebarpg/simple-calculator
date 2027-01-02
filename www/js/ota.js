/**
 * Shell runtime injected by App Please into every generated app:
 * OTA updates (below) + Android back button/gesture handling.
 * The model never writes or edits this file.
 *
 * OTA update check against a GitHub-hosted manifest.
 *
 * Flow (Capgo manual mode, self-hosted — no Capgo Cloud account):
 *   1. GET OTA_MANIFEST_URL -> { version, url, sha256 }
 *      Published by App Please to ota/ in the bundle repo and served
 *      from raw.githubusercontent.com (CORS-enabled, unlike the
 *      github.com release-download redirect).
 *   2. If version != current bundle version, CapacitorUpdater.download()
 *      fetches the zip; the plugin verifies and stages it.
 *   3. CapacitorUpdater.set() switches to it and reloads immediately.
 *      If the new bundle never calls notifyAppReady(), it rolls back.
 *
 * WHEN it checks: on cold load AND every time the app returns to the
 * foreground (visibilitychange / focus / Capacitor resume), throttled.
 * Checking only on cold load was a real bug: going to the home screen
 * and reopening usually RESUMES the existing WebView without reloading
 * the page, so a freshly published update was never even looked for.
 *
 * NOTE: there is no bundler in generated apps, so the plugin is called
 * through the Capacitor bridge (Capacitor.Plugins / nativePromise) —
 * a bare `import '@capgo/capacitor-updater'` cannot resolve in the
 * WebView and silently killed OTA in earlier builds.
 *
 * The manifest/bundle URLs must be fetchable WITHOUT auth (the app
 * holds no GitHub token — embedding one would leak it to anyone with
 * the APK), so the repo SERVING the bundle must be public. By default
 * that is a separate bundle-only repo (<app>-ota: minified bundle +
 * manifest, no source), so the code repo itself stays private.
 *
 * Diagnostics: every check records its outcome to
 * localStorage 'ota:lastCheck' and window.__otaDiagnostics, so a
 * "published but didn't update" report can be debugged instead of
 * guessed at. Nothing is shown to end users.
 */

// Builder rewrites this per project:
// https://raw.githubusercontent.com/<user>/<repo>/main/ota/manifest.json
export const OTA_MANIFEST_URL = 'https://raw.githubusercontent.com/jebarpg/simple-calculator-ota/main/ota/manifest.json';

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

function recordDiagnostics(entry) {
  const diag = { at: new Date().toISOString(), manifestUrl: OTA_MANIFEST_URL, ...entry };
  try { localStorage.setItem('ota:lastCheck', JSON.stringify(diag)); } catch { /* private mode */ }
  window.__otaDiagnostics = diag;
  console.debug('[ota]', diag.status, diag.version || diag.reason || diag.error || '');
  return diag;
}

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
  if (!isNative()) return recordDiagnostics({ status: 'unavailable', reason: 'no native bridge' });
  if (OTA_MANIFEST_URL.includes('example.invalid')) {
    console.warn('[ota] manifest URL not configured');
    return recordDiagnostics({ status: 'unavailable', reason: 'manifest URL not configured' });
  }
  try {
    onStatus('Checking for updates…');
    // Cache-bust: raw.githubusercontent.com is CDN-cached (max-age=300),
    // so without this a just-published manifest can read as the old one.
    const res = await fetch(`${OTA_MANIFEST_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
    const manifest = await res.json();
    const mine = await currentVersion();
    if (!manifest.version || manifest.version === mine) {
      onStatus(`Up to date (${mine})`);
      return recordDiagnostics({ status: 'up-to-date', version: mine, manifestVersion: manifest.version ?? null });
    }
    onStatus(`Downloading update ${manifest.version}…`);
    const bundle = await updaterCall('download', {
      url: manifest.url,
      version: manifest.version,
      ...(manifest.sha256 ? { checksum: manifest.sha256 } : {}),
    });
    if (!bundle) throw new Error('updater plugin unavailable (download returned nothing)');
    onStatus(`Applying update ${manifest.version}…`);
    recordDiagnostics({ status: 'applying', version: manifest.version, fromVersion: mine });
    await updaterCall('set', bundle); // switches + reloads the app
    return { status: 'applied', version: manifest.version };
  } catch (err) {
    // Silent for end users: a private repo (manifest needs auth),
    // no OTA release yet, CDN still propagating, or offline all land
    // here. Console + diagnostics only; the resume check retries.
    console.warn('[ota] update check failed:', err);
    return recordDiagnostics({ status: 'error', error: String(err?.message ?? err) });
  }
}

/**
 * Android back button / back-swipe gesture — BAKED IN, always works.
 *
 * This file is the shell runtime App Please injects into every
 * generated app (the model never writes or edits it), so back
 * handling does not depend on the model remembering to add it.
 * Registering a Capacitor 'backButton' listener suppresses the
 * WebView default, so this handler must cover every case, in the
 * order Android users expect:
 *   1. App code gets first refusal: a cancelable 'appplease:back'
 *      event on window (preventDefault() = "I handled it, e.g.
 *      returned to my home screen"), or window.__appPleaseBackHandler
 *      returning true.
 *   2. A focused text field loses focus (dismisses the keyboard).
 *   3. The topmost open overlay closes: <dialog open>, or a visible
 *      modal/drawer/sheet/popup (open/show/active class,
 *      role="dialog", aria-modal, or data-back-close). Its close
 *      button is clicked if it has one, so app state stays in sync;
 *      otherwise the open classes are removed and it is hidden.
 *   4. WebView history goes back, if there is any (canGoBack).
 *   5. Otherwise the app minimizes (Android home-screen behaviour,
 *      state preserved), falling back to exitApp.
 */
const OVERLAY_SELECTOR = [
  'dialog[open]', '[data-back-close]', '[aria-modal="true"]',
  '[role="dialog"][aria-hidden="false"]',
  '.modal.open', '.modal.show', '.modal.active',
  '.drawer.open', '.drawer.show', '.drawer.active',
  '.sidebar.open', '.sidebar.show', '.sidebar.active',
  '.sheet.open', '.sheet.show', '.sheet.active',
  '.popup.open', '.popup.show', '.popup.active',
  '.overlay.open', '.overlay.show', '.overlay.active',
].join(', ');

function overlayVisible(el) {
  if (!el || el.hidden) return false;
  if (el.getAttribute?.('aria-hidden') === 'true') return false;
  try {
    const style = window.getComputedStyle?.(el);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  } catch { /* assume visible */ }
  return true;
}

/** Close the topmost open overlay. Returns true if one was closed. */
export function closeTopmostOverlay(doc = document) {
  const open = [...doc.querySelectorAll(OVERLAY_SELECTOR)].filter(overlayVisible);
  const el = open[open.length - 1]; // last in DOM = topmost / innermost
  if (!el) return false;
  if (el.tagName === 'DIALOG' && typeof el.close === 'function') { el.close(); return true; }
  const closeBtn = el.querySelector?.(
    '[data-close], [data-dismiss], .close, .close-btn, [aria-label="Close" i]');
  if (closeBtn) { closeBtn.click(); return true; }
  el.classList?.remove('open', 'show', 'active', 'visible');
  el.setAttribute?.('aria-hidden', 'true');
  el.hidden = true; // author CSS (.modal.open{display:flex}) still wins on reopen
  return true;
}

function appPluginCall(method) {
  const cap = window.Capacitor;
  if (typeof cap?.Plugins?.App?.[method] === 'function') {
    return cap.Plugins.App[method]();
  }
  if (typeof cap?.nativePromise === 'function') {
    return cap.nativePromise('App', method, {});
  }
  return Promise.reject(new Error(`App.${method} unavailable`));
}

/**
 * One Android back press. Returns what happened:
 * 'handled' | 'blur' | 'overlay' | 'history' | 'minimized' | 'exited'
 */
export async function handleAndroidBack({ canGoBack = false } = {}) {
  const event = new CustomEvent('appplease:back', {
    cancelable: true, detail: { canGoBack },
  });
  if (!window.dispatchEvent(event)) return 'handled'; // preventDefault()
  if (typeof window.__appPleaseBackHandler === 'function'
      && window.__appPleaseBackHandler({ canGoBack })) return 'handled';
  const active = document.activeElement;
  if (active && (active.isContentEditable
      || ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName))) {
    active.blur?.();
    return 'blur';
  }
  if (closeTopmostOverlay()) return 'overlay';
  if (canGoBack) { window.history.back(); return 'history'; }
  try { await appPluginCall('minimizeApp'); return 'minimized'; }
  catch { await appPluginCall('exitApp').catch(() => {}); return 'exited'; }
}

/** Register the back listener once. Safe to call repeatedly. */
export function installAndroidBackHandler() {
  if (typeof window === 'undefined' || window.__appPleaseBackStarted) return false;
  if (!isNative()) return false;
  const onBack = (info) => { handleAndroidBack(info ?? {}).catch(() => {}); };
  try {
    const cap = window.Capacitor;
    if (typeof cap?.Plugins?.App?.addListener === 'function') {
      cap.Plugins.App.addListener('backButton', onBack);
    } else if (typeof cap?.addListener === 'function') {
      cap.addListener('App', 'backButton', onBack);
    } else return false;
  } catch { return false; }
  window.__appPleaseBackStarted = true;
  return true;
}

// Auto-run when loaded by a generated app (builder injects
// <script type="module" src="js/ota.js"> into index.html):
// rollback guard first, then a silent update check on load and on
// every return to foreground. NOTHING is shown to end users by
// default - no version badge, no error text (a shipped app must never
// display "Update check failed"). All status/errors go to console +
// diagnostics for debugging.
if (typeof document !== 'undefined' && !window.__appPleaseOtaStarted) {
  window.__appPleaseOtaStarted = true;
  // Back handling first, before any update check: it must work from
  // the moment the app opens, even while an update is downloading.
  installAndroidBackHandler();
  let lastCheckAt = 0;
  let checking = false;
  const maybeCheck = async (force = false) => {
    if (!isNative() || checking) return;
    if (!force && Date.now() - lastCheckAt < 15000) return; // throttle resumes
    checking = true;
    lastCheckAt = Date.now();
    try { await checkForUpdate(); } finally { checking = false; }
  };
  const start = async () => {
    await notifyReady();
    await maybeCheck(true);
    // Return-to-foreground: home-screen reopen usually resumes the
    // WebView WITHOUT reloading, so without these listeners a new
    // update is never fetched until the app is force-closed.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) maybeCheck();
    });
    window.addEventListener('focus', () => maybeCheck());
    window.addEventListener('pageshow', () => maybeCheck());
    try {
      const cap = window.Capacitor;
      if (typeof cap?.Plugins?.App?.addListener === 'function') {
        cap.Plugins.App.addListener('appStateChange', ({ isActive }) => {
          if (isActive) maybeCheck();
        });
        cap.Plugins.App.addListener('resume', () => maybeCheck());
      } else if (typeof cap?.addListener === 'function') {
        cap.addListener('App', 'appStateChange', ({ isActive }) => {
          if (isActive) maybeCheck();
        });
      }
    } catch { /* visibility/focus listeners above still cover resume */ }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else { start(); }
}
