// Read-only evidence of tracked class state on this side. Never reads or prints key values in its result.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brainStatePath } from '../kit/compute-grant/brain-setup.js';
import { codexClassStatePath, codexConfigPath, codexEnvPath, type CodexSetupDeps } from '../kit/compute-grant/codex-setup.js';

export type ClassSessionInspection = 'tracked' | 'clear' | 'unknown';

export const grantLinksPath = (home: string) => join(home, '.elanous', 'grant-links.json');
export const sessionKeychainManifestPath = (home: string) => join(home, '.elanous', 'session-keychain-items.json');
export const sessionCachesManifestPath = (home: string) => join(home, '.elanous', 'session-caches.json');
export const macOsSessionCacheDirs = (home: string) => [
  join(home, 'Library', 'Caches', 'elanous'),
  join(home, 'Library', 'Caches', 'Elanous'),
  join(home, '.cache', 'elanous'),
];

/** Only tracked grant/class artifacts are checked; this is not a complete session reset audit. */
export function inspectClassSession(
  deps: Pick<CodexSetupDeps, 'home' | 'env'> & { platform?: NodeJS.Platform },
  seatsPath: string,
  additionalSeatPaths: string[] = [],
): ClassSessionInspection {
  const read = (path: string): string | null => {
    try { return readFileSync(path, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  };
  try {
    const paths = [...new Set([seatsPath, ...additionalSeatPaths])];
    const stateText = read(codexClassStatePath(deps.home, deps.env));
    const config = read(codexConfigPath(deps.home, deps.env));
    const env = read(codexEnvPath(deps.home, deps.env));
    let tracked = false;
    for (const path of paths) {
      const seatsText = read(path);
      const brainText = read(brainStatePath(path));
      if (seatsText !== null) {
        const seats: unknown = JSON.parse(seatsText);
        if (!seats || typeof seats !== 'object' || !Array.isArray((seats as any).seats) || !Array.isArray((seats as any).pending)) return 'unknown';
        tracked ||= (seats as any).seats.length > 0 || (seats as any).pending.length > 0;
      }
      if (brainText !== null) {
        const brain: unknown = JSON.parse(brainText);
        if (!brain || typeof brain !== 'object' || !Array.isArray((brain as any).entries)) return 'unknown';
        tracked ||= (brain as any).entries.length > 0 || !!(brain as any).relay;
      }
    }
    if (stateText !== null) {
      const state: unknown = JSON.parse(stateText);
      if (!state || typeof state !== 'object' || (state as any).v !== 1) return 'unknown';
      tracked = true;
    }
    const grantLinksText = read(grantLinksPath(deps.home));
    if (grantLinksText !== null) {
      const parsed: unknown = JSON.parse(grantLinksText);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as any).links)) return 'unknown';
      tracked ||= (parsed as any).links.length > 0;
    }
    const keychainText = read(sessionKeychainManifestPath(deps.home));
    if (keychainText !== null) {
      const parsed: unknown = JSON.parse(keychainText);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as any).items)) return 'unknown';
      tracked ||= (parsed as any).items.length > 0;
    }
    const cachesText = read(sessionCachesManifestPath(deps.home));
    if (cachesText !== null) {
      const parsed: unknown = JSON.parse(cachesText);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as any).paths)) return 'unknown';
      tracked ||= (parsed as any).paths.length > 0;
    }
    if (deps.platform === 'darwin') {
      tracked ||= macOsSessionCacheDirs(deps.home).some((dir) => existsSync(dir));
    }
    tracked ||= !!config && (config.includes('# managed by elanous — class code credit') || config.includes('# end elanous class code section'));
    tracked ||= !!env && (env.includes('# managed by elanous — class code key') || env.includes('# end elanous class code key'));
    return tracked ? 'tracked' : 'clear';
  } catch { return 'unknown'; }
}
