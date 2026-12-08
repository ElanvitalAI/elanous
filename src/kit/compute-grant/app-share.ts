// kit/compute-grant — kind: app. One code door (COMPUTE-GRANT · ELN-XXXX-XXXX · link · QR · expiry · revoke) carries an app:
// `eln app publish <folder>` reads <folder>/elanous-app.json (the Apps manifest contract · src/maturity/desktop-apps.ts),
// mints a code on this machine's grant store, and prints code · link · QR. People paste the code/link in Apps › «Redeem
// code or link» (or scan the QR); their daemon asks this machine's relay (`eln grant serve`) and the app lands in
// «Shared with you». No key, no money, no space: person to person (대표 12-06 20:0x). 🔗 DESKTOP-SHELL-REDESIGN §5h ⑥.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseAppManifest, type AppManifest, type DesktopAppsPolicy } from '../../maturity/desktop-apps.js';
import type { AppShareRow, GrantStore } from './store.js';

export const APP_MANIFEST_FILE = 'elanous-app.json';

export type PublishOutcome =
  | { ok: true; share: AppShareRow; manifest: AppManifest; link: string; deepLink: string }
  | { ok: false; error: string };

/** Reads the folder's manifest, checks it, mints the code. `base` = the relay address people reach (no trailing slash). */
export function publishAppFolder(folder: string, opts: {
  store: GrantStore; policy: DesktopAppsPolicy; base: string; from?: string; seats?: number | null; expiresAt?: string | null;
  readFile?: (path: string) => string;
}): PublishOutcome {
  const path = join(resolve(folder), APP_MANIFEST_FILE);
  let raw: unknown;
  try { raw = JSON.parse((opts.readFile ?? ((p) => readFileSync(p, 'utf8')))(path)); } catch (error) {
    return { ok: false, error: `No readable ${APP_MANIFEST_FILE} in ${resolve(folder)} (${error instanceof Error ? error.message : String(error)}).` };
  }
  const checked = parseAppManifest(raw, opts.policy);
  if (!checked.ok) return { ok: false, error: `${APP_MANIFEST_FILE}: ${checked.error}` };
  const seats = opts.seats ?? null;
  if (seats !== null && (!Number.isInteger(seats) || seats < 1 || seats > 10_000)) return { ok: false, error: '--seats must be 1..10000' };
  const share = opts.store.shareApp({
    appId: checked.manifest.id, label: (opts.from ?? checked.manifest.publisher).trim().slice(0, 60) || checked.manifest.publisher,
    manifestJson: JSON.stringify(checked.manifest), seats, expiresAt: opts.expiresAt ?? null,
  });
  const base = opts.base.replace(/\/+$/, '');
  return { ok: true, share, manifest: checked.manifest, link: `${base}/g/${share.code}`, deepLink: `elanous://grant/${share.code}?relay=${encodeURIComponent(base)}` };
}
