// Read-only evidence of tracked class state on this side. Never reads or prints key values in its result.
import { readFileSync } from 'node:fs';
import { brainStatePath } from '../kit/compute-grant/brain-setup.js';
import { codexClassStatePath, codexConfigPath, codexEnvPath, type CodexSetupDeps } from '../kit/compute-grant/codex-setup.js';

export type ClassSessionInspection = 'tracked' | 'clear' | 'unknown';

/** Only tracked grant/class artifacts are checked; this is not a complete session reset audit. */
export function inspectClassSession(deps: Pick<CodexSetupDeps, 'home' | 'env'>, seatsPath: string, additionalSeatPaths: string[] = []): ClassSessionInspection {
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
    tracked ||= !!config && (config.includes('# managed by elanous — class code credit') || config.includes('# end elanous class code section'));
    tracked ||= !!env && (env.includes('# managed by elanous — class code key') || env.includes('# end elanous class code key'));
    return tracked ? 'tracked' : 'clear';
  } catch { return 'unknown'; }
}
