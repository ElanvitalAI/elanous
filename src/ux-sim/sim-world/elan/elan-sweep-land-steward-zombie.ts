// ELAN-SWEEP-LAND-STEWARD-ZOMBIE — replay the observed 24-hour patrol shape against the real reader and recorder.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { emptySweepState, ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { liaisonMapAt, recordSweep, sweepLive } from '../../elan-sim/sweep/sweep.js';
import { landGraphAgentTick } from '../../../loop-agent/v3/land-graph-kind.js';
import { fileMemory, loadCards, STEWARD_ID, STEWARD_SEAT, STEWARD_SUPERVISOR } from '../../../land-steward/memory.js';
import { deps, orgFile, world } from '../graph/loop-agent-v3.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-LAND-STEWARD-ZOMBIE',
  title: 'Retired land steward patrol does not report a zombie',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const repoRoot = join(ctx.universeRoot, 'repo');
    const retired = join(repoRoot, 'graphs/loop-agents/land-steward/RETIRED.yaml');
    const cases = join(stateRoot, 'loop-agents/land-steward/cases.jsonl');
    mkdirSync(dirname(retired), { recursive: true });
    mkdirSync(dirname(cases), { recursive: true });
    writeFileSync(retired, readFileSync(resolve(import.meta.dir, '../../../../graphs/loop-agents/land-steward/RETIRED.yaml')));
    const now = new Date('2026-12-12T10:27:00.000Z');
    // Observed incident: 233 ticks within the patrol window (cell ELAN-SWEEP-LAND-STEWARD-ZOMBIE).
    writeFileSync(cases, Array.from({ length: 233 }, () => JSON.stringify({ at: now.toISOString(), kind: 'tick' })).join('\n') + '\n');
    const before = readFileSync(cases, 'utf8');
    const mem = fileMemory(stateRoot);
    const report = await landGraphAgentTick(deps(stateRoot, world(ctx.seed), orgFile(ctx.universeRoot), [], now.getTime()),
      { memory: mem, channel: () => {}, runLandGit: () => ({ status: 0, stdout: '', stderr: '' }) },
      loadCards(), { id: STEWARD_ID, address: STEWARD_SEAT, l0Fallback: STEWARD_SUPERVISOR });
    const after = readFileSync(cases, 'utf8');
    const appended = after.slice(before.length).trim().split('\n').map(line => JSON.parse(line));
    if (!after.startsWith(before) || report.outcome !== 'completed' || appended.length !== 1 || appended[0]?.extra?.writer !== 'TRAIN-MANAGER' || mem.readState().ticks !== 1)
      return simWorldFailure('new body tick must retain old rows and record TRAIN-MANAGER as writer', 'body tick provenance');
    const p = loadSweepPolicy();
    const map = liaisonMapAt();
    if (!map) return simWorldFailure('liaison map unavailable', 'cannot run patrol');
    const live = sweepLive(p, { stateRoot, repoRoot, map, prev: emptySweepState(), now });
    recordSweep([live], p, { stateRoot, map, now, ports: { board: null, mail: null } });
    const rows = readRows(ledgerPaths(stateRoot, p).findings).filter(row => row.key === 'LAND-STEWARD|zombie');
    ctx.recorder.event('elan:land-steward-zombie', { status: live.status, rows });
    if (live.status !== 'partial' || !live.why?.includes('land-steward: 233')) return simWorldFailure('expected 233 ticks with unknown writer', String(live.why));
    if (rows.length !== 0) return simWorldFailure(`expected 0 LAND-STEWARD|zombie rows, got ${rows.length}`, 'retired steward zombie row');
    recordSweep([sweepLive(p, { stateRoot, repoRoot, map, prev: emptySweepState(), now })], p, { stateRoot, map, now, ports: { board: null, mail: null } });
    if (readRows(ledgerPaths(stateRoot, p).findings).some(row => row.key === 'LAND-STEWARD|zombie')) return simWorldFailure('repeat patrol wrote a zombie row', 'repeat retired steward patrol');
    for (let i = 0; i < p.live.zombie.minTicks; i++) mem.appendCase({ at: now.toISOString(), kind: 'tick', subject: 'retired writer', why: 'simulated', extra: { writer: 'LAND-STEWARD' } });
    const confirmed = sweepLive(p, { stateRoot, repoRoot, map, prev: emptySweepState(), now });
    if (!confirmed.findings.some(f => f.elan === 'LAND-STEWARD' && f.shape === 'zombie')) return simWorldFailure('confirmed retired writer must remain detectable', 'retired steward detection');
    return { ok: true };
  },
}];
