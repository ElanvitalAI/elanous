// Pins the historical growth finding and the full-ledger boundary through the graph body and patrol.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBody } from '../../../../loop-agent/bodies/watchers-check.js';
import { fileAgentMemory } from '../../../../loop-agent/memory.js';
import { graphBodyTick, readGraphBody } from '../../../../loop-agent/v3/graph-body.js';
import { emptySweepState, ledgerPaths, readRows, readSweepState } from '../../sweep/findings.js';
import { loadSweepPolicy } from '../../sweep/policy.js';
import { recordSweep, sweepLive } from '../../sweep/sweep.js';
import { simWorldFailure, type SimWorldScenario } from '../../../sim-world/types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-WATCHERS-CHECK-LEDGER-BLOAT',
  title: 'Watchers check ledger stays within patrol limits',
  async run(ctx) {
    const policy = loadSweepPolicy();
    const now = new Date('2026-12-31T18:01:00.000Z');
    const historical = join(ctx.universeRoot, 'historical');
    const home = join(historical, 'loop-agents', 'watchers-check');
    mkdirSync(home, { recursive: true });
    const file = join(home, 'cases.jsonl');
    // source: cell ELAN-SWEEP-WATCHERS-CHECK-LEDGER-BLOAT: 5.6 MiB, 6 MiB/day.
    writeFileSync(file, JSON.stringify({ at: now.toISOString(), kind: 'tick', why: 'x'.repeat(Math.floor(5.6 * 1_048_576)) }) + '\n');
    const previous = { ...emptySweepState(), sizes: { [file]: { bytes: statSync(file).size - 5 * 1_048_576, at: '2026-12-30T22:01:00.000Z' } } };
    const old = sweepLive(policy, { stateRoot: historical, repoRoot: historical, map: null, prev: previous, now });
    recordSweep([old], policy, { stateRoot: historical, map: null, now, ports: { board: null, mail: null } });
    const oldRows = readRows(ledgerPaths(historical, policy).findings).filter(r => r.key === 'WATCHERS-CHECK|ledger-bloat');
    if (oldRows.length !== 1 || !oldRows[0]!.evidence.includes('+6.0MB/일')) return simWorldFailure('historical growth not detected', JSON.stringify(oldRows));

    const live = join(ctx.universeRoot, 'live');
    const card = readGraphBody('watchers-check-agent').card;
    // source: cell ELAN-SWEEP-WATCHERS-CHECK-LEDGER-BLOAT: 5.6 MiB and six MiB/day.
    const body = createBody({ stateRoot: live, card }, { beats: () => [], cardIds: () => Array.from({ length: 100 }, (_, i) => `missing-${i}`), triggerIds: () => new Set(), sourceHead: () => null });
    const ports = { memory: fileAgentMemory(live, card.id, card.supervisor), post: () => null, beat: () => {} };
    mkdirSync(ports.memory.root, { recursive: true });
    const cases = join(ports.memory.root, 'cases.jsonl');
    // source: cell ELAN-SWEEP-WATCHERS-CHECK-LEDGER-BLOAT: observed existing size.
    writeFileSync(cases, JSON.stringify({ at: now.toISOString(), kind: 'tick', why: 'x'.repeat(Math.floor(5.6 * 1_048_576)) }) + '\n');
    const paths = ledgerPaths(live, policy);
    let prev = emptySweepState();
    const before = sweepLive(policy, { stateRoot: live, repoRoot: live, map: null, prev, now });
    recordSweep([before], policy, { stateRoot: live, map: null, now, ports: { board: null, mail: null } });
    // source: graphs/triggers/watchers-check-agent.yaml max_wait_min: 5 minutes, one day's firings.
    for (let i = 1; i <= 288; i++) {
      const tickAt = new Date(now.getTime() + i * 5 * 60_000);
      await graphBodyTick('watchers-check-agent', { stateRoot: live, body, ports, now: tickAt });
      if (i % 12 === 0) {
        prev = readSweepState(paths.state);
        const patrol = sweepLive(policy, { stateRoot: live, repoRoot: live, map: null, prev, now: tickAt });
        if (patrol.status !== 'ok') return simWorldFailure(`patrol unmeasured: ${patrol.why}`);
        recordSweep([patrol], policy, { stateRoot: live, map: null, now: tickAt, ports: { board: null, mail: null } });
      }
    }
    const rows = readRows(paths.findings).filter(r => r.key === 'WATCHERS-CHECK|ledger-bloat');
    if (rows.length !== 0) return simWorldFailure(`patrol still records ledger-bloat: ${JSON.stringify(rows)}`, 'patrol still records ledger-bloat');
    const size = statSync(cases).size;
    if (size >= 40 * 1_048_576 || size - Math.floor(5.6 * 1_048_576) >= 5 * 1_048_576) return simWorldFailure(`ledger bounds exceeded: ${size}`);
    const ticks = readFileSync(cases, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.extra?.noActionReason);
    if (ticks.length !== 288 || !ticks.every(row => row.extra.noActionReason.includes('No eligible action planned') && row.extra.noActionReason.includes('[truncated]'))) return simWorldFailure('bounded reasons missing', String(ticks.length));
    const boundary = join(ctx.universeRoot, 'boundary');
    const boundaryPorts = { memory: fileAgentMemory(boundary, card.id, card.supervisor), post: () => null, beat: () => {} };
    mkdirSync(boundaryPorts.memory.root, { recursive: true });
    // source: graphs/policies/elan-sim-sweep.yaml live.ledger_bloat.size_mb.
    writeFileSync(join(boundaryPorts.memory.root, 'cases.jsonl'), JSON.stringify({ at: now.toISOString(), kind: 'tick', why: 'x'.repeat(40 * 1_048_576) }) + '\n');
    await graphBodyTick('watchers-check-agent', { stateRoot: boundary, body, ports: boundaryPorts, now });
    const archive = join(boundaryPorts.memory.root, 'cases-archive');
    const archives = existsSync(archive) ? readdirSync(archive) : [];
    if (archives.length !== 1 || statSync(join(archive, archives[0]!)).size <= 40 * 1_048_576) return simWorldFailure('original ledger not preserved');
    const boundaryPaths = ledgerPaths(boundary, policy);
    for (let i = 0; i < 2; i++) {
      const patrolAt = new Date(now.getTime() + i * 60 * 60_000);
      if (i) await graphBodyTick('watchers-check-agent', { stateRoot: boundary, body, ports: boundaryPorts, now: patrolAt });
      const boundaryPatrol = sweepLive(policy, { stateRoot: boundary, repoRoot: boundary, map: null, prev: readSweepState(boundaryPaths.state), now: patrolAt });
      if (boundaryPatrol.status !== 'ok') return simWorldFailure(`boundary patrol unmeasured: ${boundaryPatrol.why}`);
      recordSweep([boundaryPatrol], policy, { stateRoot: boundary, map: null, now: patrolAt, ports: { board: null, mail: null } });
    }
    const boundaryRows = readRows(boundaryPaths.findings).filter(r => r.key === 'WATCHERS-CHECK|ledger-bloat');
    if (boundaryRows.length) return simWorldFailure(`patrol still records ledger-bloat: ${JSON.stringify(boundaryRows)}`, 'patrol still records ledger-bloat');
    if (readdirSync(archive).length !== 1) return simWorldFailure('unnecessary repeated rotation');
    return { ok: true };
  },
}];
