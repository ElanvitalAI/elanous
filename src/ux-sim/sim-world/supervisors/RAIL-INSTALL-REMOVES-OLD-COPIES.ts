import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const fixture = join(import.meta.dir, 'rail-install-removes-old-copies-fixture.ts');
const rows = [
  { id: 'RAIL-INSTALL-REMOVES-OLD-COPIES', mode: 'regular', want: { exitCode: 0, removed: ['old-a', 'old-b'], remaining: ['current', 'held', 'previous', 'young'] } },
  { id: 'RAIL-INSTALL-REMOVES-OLD-COPIES-BLIND', mode: 'blind', want: { exitCode: 0, removed: [], remaining: ['current', 'held', 'old-a', 'old-b', 'previous', 'young'] } },
  { id: 'RAIL-INSTALL-REMOVES-OLD-COPIES-ROLLBACK', mode: 'rollback', want: { exitCode: 1, removed: [], remaining: ['current', 'held', 'old-a', 'old-b', 'previous', 'young'] } },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = rows.map(({ id, mode, want }) => ({
  id,
  title: `Release install cleanup: ${mode}`,
  async run(ctx) {
    const result = spawnSync(process.execPath, [fixture, join(ctx.universeRoot, mode), mode], { encoding: 'utf8', timeout: 30_000 });
    if (result.error || result.status !== 0) return simWorldFailure(`fixture failed: ${result.error ?? result.stderr}`, 'fixture failed');
    let observed: unknown;
    try { observed = JSON.parse(result.stdout.trim()); } catch { return simWorldFailure(`invalid fixture output: ${result.stdout}`, 'fixture output invalid'); }
    ctx.recorder.event('install.cleanup', { mode, observed });
    return JSON.stringify(observed) === JSON.stringify(want) ? { ok: true } : simWorldFailure(JSON.stringify({ observed, want }), 'install cleanup mismatch');
  },
}));
