// Contract candidate: a state-root symlink to a private directory is allowed; the key itself is never a link.
// A candidate, not an operational decision: the cell owner must ratify the single contract.
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadAppBuildRunAuthorityKey } from '../../../nexus/apps/app-build-run-authority.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

function load(path: string): string {
  try { loadAppBuildRunAuthorityKey(path); return 'accepted'; }
  catch (error) { return error instanceof Error ? error.message : String(error); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STATE-ROOT-REALPATH-CONTRACT',
  title: 'State root authority, nexus startup and migration handback share one path contract',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const root = ctx.universeRoot;
    const state = join(root, 'private-state');
    mkdirSync(join(state, 'nexus'), { recursive: true, mode: 0o700 });
    const key = join(state, 'nexus', 'app-build-authority.key');
    const alias = join(root, '.elanous');
    symlinkSync(state, alias, 'dir');
    const direct = load(key);
    const linkedRoot = load(join(alias, 'nexus', 'app-build-authority.key'));
    const linkedKey = join(state, 'nexus', 'linked.key');
    symlinkSync(key, linkedKey);
    const keyLink = load(linkedKey);
    const insecure = join(state, 'nexus', 'insecure.key');
    writeFileSync(insecure, 'x'.repeat(32), { mode: 0o600 });
    chmodSync(insecure, 0o644);
    const insecureKey = load(insecure);
    ctx.recorder.event('state-root.authority', { direct, linkedRoot, keyLink, insecureKey });
    const checks: Array<{ reason: string; actual: string; expected: string }> = [
      { reason: 'real directory authority must be accepted', actual: direct, expected: 'accepted' },
      { reason: 'private state-root symlink is refused by authority', actual: linkedRoot, expected: 'accepted' },
      { reason: 'key symlink must be refused', actual: keyLink, expected: 'BUILD_RUN_AUTHORITY_REFUSED' },
      { reason: 'insecure key must be refused', actual: insecureKey, expected: 'BUILD_RUN_AUTHORITY_REFUSED' },
    ];
    for (const check of checks) {
      ctx.recorder.step(check.reason);
      if (check.actual !== check.expected) return { ok: false, reason: check.reason, diff: `${check.reason}: expected ${check.expected}, observed ${check.actual}` };
    }
    // Do not turn green merely because authority changed: startup, migration and handback
    // still need real executable checks. Searching scripts for a word is not that evidence.
    return { ok: false, reason: 'startup and handback not yet exercised', diff: 'startup and handback not yet exercised: add real isolated integration checks' };
  },
}];
