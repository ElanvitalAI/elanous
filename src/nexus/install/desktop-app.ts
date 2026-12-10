// MAC-BACKGROUND-ITEM-ELANOUS-NAME — find the installed Elanous desktop app so the launchd plist can name it.
//
// macOS 13+ lists every LaunchAgent under System Settings › General › Login Items › «Allow in the Background»
// and posts «Software from "<name>" can run in the background» when one is registered. Without help the name
// comes from the signing certificate of ProgramArguments[0] — for our daemon that is the bun runtime, so a
// person sees the bun author's name. The plist key `AssociatedBundleIdentifiers` ties the item to an app bundle
// so the app's name and icon are shown instead (Apple: «Updating helper executables from earlier versions of
// macOS»). Apple's conditions: Launch Services must know the app, and the Team ID of the executable must match
// the app's — so the key is a necessary step, not by itself sufficient while the executable is signed by
// another team.
//
// The bundle id is not a literal here: it is read from the installed app's own Info.plist (CFBundleIdentifier,
// stamped by electron-builder from apps/desktop/electron-builder.config.cjs `appId`). No app installed
// (CLI-only) → no id → the plist carries no AssociatedBundleIdentifiers key.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** electron-builder `productName` + `.app` — the bundle folder the DMG drops into Applications. */
export const ELANOUS_DESKTOP_APP_BUNDLE = 'Elanous.app';

/** Where a person installs a macOS app: the system Applications folder, then their own. */
export function desktopAppCandidates(home: string = homedir()): string[] {
  return [join('/Applications', ELANOUS_DESKTOP_APP_BUNDLE), join(home, 'Applications', ELANOUS_DESKTOP_APP_BUNDLE)];
}

const BUNDLE_ID_RE = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** CFBundleIdentifier of an Info.plist — XML read directly, binary plists through `plutil`. Undefined when unreadable. */
export function readBundleIdentifier(infoPlistPath: string): string | undefined {
  let raw: Buffer;
  try { raw = readFileSync(infoPlistPath); } catch { return undefined; }
  let id: string | undefined;
  if (raw.subarray(0, 6).toString('latin1') === 'bplist') {
    try {
      id = execFileSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', infoPlistPath], { encoding: 'utf8', timeout: 5_000 }).trim();
    } catch { return undefined; }
  } else {
    id = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(raw.toString('utf8'))?.[1]?.trim();
  }
  return id && BUNDLE_ID_RE.test(id) ? id : undefined;
}

/** Bundle ids of the installed Elanous desktop app(s), first found first, deduplicated. Empty on a CLI-only install. */
export function installedDesktopBundleIds(
  candidates: readonly string[] = desktopAppCandidates(),
  exists: (p: string) => boolean = existsSync,
): string[] {
  const ids: string[] = [];
  for (const app of candidates) {
    const info = join(app, 'Contents', 'Info.plist');
    if (!exists(info)) continue;
    const id = readBundleIdentifier(info);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}
