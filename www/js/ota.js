/**
 * OTA update check against a GitHub-hosted manifest.
 *
 * Flow (Capgo manual mode, self-hosted — no Capgo Cloud account):
 *   1. GET OTA_MANIFEST_URL -> { version, url, sha256, notes }
 *      Hosted as a GitHub Release asset or GitHub Pages file in the
 *      user's own repo. Produced by ota/make-bundle.mjs.
 *   2. If version != current bundle version, CapacitorUpdater.download()
 *      fetches the zip; the plugin verifies and stages it.
 *   3. CapacitorUpdater.set() applies it on next launch (or immediately
 *      with reload). If the new bundle fails to call notifyAppReady()
 *      within the plugin's timeout, it rolls back automatically.
 *
 * Docs: https://capgo.app/docs/plugins/updater/  (manual mode)
 * TODO(verify): confirm download() option names against the installed
 * @capgo/capacitor-updater major version before first real build.
 */

// Builder rewrites this per project, e.g.
// https://github.com/<user>/<repo>/releases/download/ota/manifest.json
// or https://<user>.github.io/<repo>/ota/manifest.json
export const OTA_MANIFEST_URL = 'https://example.invalid/ota/manifest.json';

async function updater() {
  // Dynamic import so the page also runs in a plain browser preview,
  // where the Capacitor bridge does not exist.
  try {
    const mod = await import('@capgo/capacitor-updater');
    return mod.CapacitorUpdater;
  } catch {
    return null; // web preview: OTA is a no-op
  }
}

/** Must be called once the app has booted successfully. Rollback guard. */
export async function notifyReady() {
  const u = await updater();
  if (u) await u.notifyAppReady();
}

export async function currentVersion() {
  const u = await updater();
  if (!u) return 'web-preview';
  const { bundle } = await u.current();
  return bundle?.version ?? 'builtin';
}

/**
 * Check manifest; download + stage a newer bundle.
 * Returns {status: 'up-to-date'|'staged'|'unavailable'|'error', ...}
 */
export async function checkForUpdate(onStatus = () => {}) {
  const u = await updater();
  if (!u) return { status: 'unavailable', reason: 'no native bridge' };
  try {
    onStatus('Checking for updates…');
    const res = await fetch(OTA_MANIFEST_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
    const manifest = await res.json();
    const mine = await currentVersion();
    if (manifest.version === mine) {
      onStatus(`Up to date (${mine})`);
      return { status: 'up-to-date', version: mine };
    }
    onStatus(`Downloading update ${manifest.version}…`);
    const bundle = await u.download({
      url: manifest.url,
      version: manifest.version,
      // checksum: manifest.sha256, // TODO(verify): enable if plugin build supports it
    });
    await u.set(bundle); // applied on next launch; rollback if it never calls notifyAppReady
    onStatus(`Update ${manifest.version} ready — reopen the app to apply.`);
    return { status: 'staged', version: manifest.version };
  } catch (err) {
    onStatus(`Update check failed: ${err.message}`);
    return { status: 'error', error: String(err) };
  }
}
