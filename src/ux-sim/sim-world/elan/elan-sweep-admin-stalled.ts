// ELAN-SWEEP-ADMIN-STALLED — pin the patrol's treatment of the intentionally off ADMIN.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emptySweepState, ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { recordSweep, sweepLive } from '../../elan-sim/sweep/sweep.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-ADMIN-STALLED',
  title: 'ADMIN off state and stale patrol reading',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = join(root, 'loop-agents', 'admin');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'cases.jsonl'), JSON.stringify({ at: '2026-12-09T00:14:00.000Z', kind: 'tick' }) + '\n');
    const now = new Date('2026-12-31T14:38:00.000Z');
    const policy = loadSweepPolicy();
    const live = sweepLive(policy, { stateRoot: root, repoRoot: repo, map: null, prev: emptySweepState(), now });
    if (live.status !== 'ok') return simWorldFailure(String(live.why), 'synthetic ADMIN reading must be measured');
    ctx.recorder.event('known_defect', { description: 'Before the fix an intentionally off ADMIN was reported as stalled', findings: live.findings });
    recordSweep([live], policy, { stateRoot: root, map: null, now, ports: { board: null, mail: null } });
    const again = sweepLive(policy, { stateRoot: root, repoRoot: repo, map: null, prev: emptySweepState(), now });
    if (again.status !== 'ok') return simWorldFailure(String(again.why), 'repeated ADMIN reading must be measured');
    recordSweep([again], policy, { stateRoot: root, map: null, now, ports: { board: null, mail: null } });
    const rows = readRows(ledgerPaths(root, policy).findings).filter(r => r.key === 'ADMIN|stalled');
    if (rows.length !== 0) return simWorldFailure(JSON.stringify(rows), 'ADMIN off must append no stalled row');
    writeFileSync(join(home, 'level.json'), JSON.stringify({ level: 'live', by: 'OP' }));
    const active = sweepLive(policy, { stateRoot: root, repoRoot: repo, map: null, prev: emptySweepState(), now });
    const stalled = active.findings.filter(f => f.elan === 'ADMIN' && f.shape === 'stalled');
    if (active.status !== 'ok' || stalled.length !== 1 || stalled[0]?.evidence !== 'admin: 마지막 틱 2026-12-09T00:14Z · 22.6일 ≥ 3일')
      return simWorldFailure(JSON.stringify(active), 'reactivated ADMIN must report the pinned stale tick');
    writeFileSync(join(home, 'level.json'), '{');
    const broken = sweepLive(policy, { stateRoot: root, repoRoot: repo, map: null, prev: emptySweepState(), now });
    if (broken.status !== 'partial' || !broken.why?.includes('agent level unreadable'))
      return simWorldFailure(JSON.stringify(broken), 'unreadable level must be partial');
    return { ok: true, summary: 'Off ADMIN stays quiet, reactivation detects the pinned stale tick, and unreadable levels stay partial.' };
  },
}];
