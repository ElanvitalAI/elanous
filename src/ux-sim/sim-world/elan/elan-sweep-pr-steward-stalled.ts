// Reproduce the stale PR steward home through the patrol reader and ledger writer.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptySweepState, ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { readLive } from '../../elan-sim/sweep/live.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { recordSweep, sweepLive } from '../../elan-sim/sweep/sweep.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-PR-STEWARD-STALLED',
  title: 'PR steward patrol does not add stalled rows',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const home = join(stateRoot, 'loop-agents/pr-steward');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'cases.jsonl'), JSON.stringify({ at: '2026-12-19T08:30:00Z', kind: 'tick' }) + '\n');
    const now = new Date('2027-01-01T01:18:00Z');
    const policy = loadSweepPolicy();
    const repoRoot = process.cwd();
    const readings = readLive(stateRoot, repoRoot, policy, now);
    const steward = readings.find(row => row.id === 'pr-steward');
    if (steward?.lastTickAt !== '2026-12-19T08:30:00.000Z' || steward.retired !== true)
      return simWorldFailure('historical steward tick must be read as absorbed', 'steward historical reading');
    const peer = join(stateRoot, 'loop-agents/other-agent');
    mkdirSync(peer, { recursive: true });
    writeFileSync(join(peer, 'cases.jsonl'), JSON.stringify({ at: '2026-12-19T08:30:00Z', kind: 'tick' }) + '\n');
    for (const _ of [1, 2]) {
      const live = sweepLive(policy, { stateRoot, repoRoot, map: null, prev: emptySweepState(), now });
      recordSweep([live], policy, { stateRoot, map: null, now, ports: { board: null, mail: null } });
    }
    const rows = readRows(ledgerPaths(stateRoot, policy).findings).filter(row => row.key === 'PR-STEWARD|stalled');
    ctx.recorder.event('elan:pr-steward-patrol', { rows });
    const peerRows = readRows(ledgerPaths(stateRoot, policy).findings).filter(row => row.key === 'OTHER-AGENT|stalled');
    if (peerRows.length !== 2) return simWorldFailure('active stale peer must still be reported twice', 'active stale peer');
    if (rows.length !== 0) return simWorldFailure(`expected 0 PR-STEWARD|stalled rows, got ${rows.length}`, 'PR steward stalled patrol');
    return { ok: true };
  },
}];
