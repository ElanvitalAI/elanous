// Guardian HQ memory organ: real patrol, shared ledger, resident binder and host-baseline against fake machines.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runResPatrolWith, type PatrolRunDeps } from '../../../res-policy/patrol-run.js';
import { readResourceLedger, recordResDecision, recordResourceObservations } from '../../../resource-ledger/resource-ledger.js';
import type { HqMemoryObservation } from '../../../resource-ledger/resource-observation.js';
import { compactPolicyPath, parseCompactPolicy, planCompaction } from '../../../resource-ledger/compact.js';
import { bindGuardian } from '../../elan-sim/bind-guardian.js';
import { runStateConverge, type ConvergeSpec, type ConvergeReport } from '../../../loop-agent/v3/state-converge.js';
import type { ProcRow } from '../../../tui/restart-chain.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-13T03:00:00.000Z');
const fail = (diff: string, reason: string) => simWorldFailure(diff, reason);

function machine(root: string, initialSwap: number, host = 'mshq') {
  const ledger = join(root, 'resource-ledger', 'events.jsonl');
  let swapUsedMb = initialSwap;
  const killed: number[] = [];
  const processes: ProcRow[] = [
    { pid: 101, ppid: 1, pgid: 101, stat: 'S', tty: '?', rssKb: 1_200_000, elapsedSec: 604800,
      command: 'bun /opt/elanous/versions/0.4.8/node_modules/elanous/src/els/holder-main.ts --state-root /tmp/els-probe-101' },
    ...Array.from({ length: 6 }, (_, i) => ({ pid: 202 + i, ppid: 1, pgid: 202 + i, stat: 'S', tty: '?',
      rssKb: 400000 - i * 1000, elapsedSec: 172800, command: 'bun /opt/elanous/versions/0.4.8/node_modules/elanous/bin/elanous.mjs serve' })),
    { pid: 303, ppid: 1, pgid: 303, stat: 'S', tty: '?', rssKb: 90000, elapsedSec: 600, command: 'bun elanous 0.4.28' },
  ];
  const deps: PatrolRunDeps = {
    now: () => NOW, config: () => ({ mode: 'live' }), ledger: () => readResourceLedger(ledger), processTable: () => [...processes],
    localMemory: () => ({ swapUsedMb, swapTotalMb: 10000, memoryAvailablePercent: 87 }), localHost: () => host,
    inflightDir: () => join(root, 'inflight'), alive: () => false, cloud: async () => [], credentials: async () => [],
    statePath: () => join(root, 'loops', 'res-patrol', 'state.json'), applyReap: async () => ({ ok: true, detail: 'none' }),
    runVmCommand: () => ({ status: 1, output: 'disabled' }), recordDecision: (row, at) => recordResDecision(row, at, ledger),
    recordObservations: events => { recordResourceObservations(events, ledger); }, postCard: () => {}, longLivedSeats: () => [],
    killPid: pid => {
      const i = processes.findIndex(p => p.pid === pid);
      if (i < 0 || killed.includes(pid)) return { ok: false, detail: 'already exited' };
      killed.push(pid); processes.splice(i, 1); swapUsedMb = 1000;
      return { ok: true, detail: 'reclaimed' };
    },
    migrateSeat: async () => ({ ok: false, detail: 'no seat' }), currentVersion: '0.4.28', staleProcessAgeSec: 3600,
  };
  return { deps, killed, read: () => readResourceLedger(ledger).filter((event): event is HqMemoryObservation => event.event === 'hq-memory-observed') };
}

function baselineAnswers(root: string, host: string): ConvergeReport {
  const spec: ConvergeSpec = {
    action: 'host-baseline', cardAction: 'baseline-card', cardTo: 'OP',
    targets: { self: 'mshq', ledger: null, hosts: [] },
    ledger: '{stateRoot}/loop-agents/guardian/host-baseline/LEDGER.jsonl',
    probeTimeoutSec: 20, selfItemTimeoutSec: 60, retryMin: 30, cardEveryH: 6,
    items: [
      { id: 'colorterm', on: 'self', why: 'terminal color', sense: { kind: 'file-env', file: '~/.zshenv', var: 'COLORTERM' }, expect: { equals: 'truecolor' }, fix: null, gate: null, when: null, applies: 'now', restart: null, notify: null },
      { id: 'slow-item', on: 'self', why: 'a slow reading must not hide the host', sense: { kind: 'run', argv: ['slow-probe'], read: 'stdout' }, expect: { equals: 'ready' }, fix: null, gate: null, when: null, applies: 'now', restart: null, notify: null },
    ],
    rights: { allows: [], deny: [], decider: { money: 'OP', security: 'OP', irreversible: 'OP' } },
  };
  const report = runStateConverge(spec, {
    at: NOW.toISOString(), nowMs: NOW.getTime(), stateRoot: root,
    sent: {}, mark: () => {}, post: () => 1,
    exec: (target, program) => {
      if (target.id !== 'mshq') return null;
      const raw = program.match(/ARGS = '([^']+)'/)?.[1] ?? '';
      const args = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as { op?: string; senses?: unknown[] };
      if (args.op === 'senses') return null;
      if (args.op === 'sense') {
        const sense = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as { sense?: { argv?: string[] } };
        if (sense.sense?.argv?.includes('slow-probe')) return null;
        return JSON.stringify({ value: 'truecolor' });
      }
      return JSON.stringify({ value: null });
    },
    ledgerHosts: () => [host], selfHost: () => host,
  });
  return report;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-HQ-MEMORY-SWAP-ORGAN',
  title: 'Guardian records per-host swap, top RSS, process versions and ages, with a real pressure action',
  async run(ctx) {
    const root = ctx.universeRoot;
    const high = machine(join(root, 'high'), 9400);
    const result = await runResPatrolWith(high.deps);
    if (result.outcome !== 'ok') return fail('patrol', JSON.stringify(result.unmeasured));
    const mshq = high.read()[0];
    if (!mshq || mshq.host !== 'mshq' || mshq.swapUsedPercent !== 94 || mshq.swapThresholdPercent !== 80) return fail('swap-percent', JSON.stringify(mshq));
    if (mshq.topRss.length !== 5 || mshq.topRss[0]?.pid !== 101 || mshq.topRss[0]?.rssKb !== 1200000 || mshq.topRss[0]?.ageSec !== 604800) return fail('top-rss-age', JSON.stringify(mshq.topRss));
    if (JSON.stringify(mshq.staleProcesses.map(p => p.pid)) !== '[101,202,203,204,205,206,207]' || mshq.staleProcesses.some(p => p.version !== '0.4.8')) return fail('stale-list', JSON.stringify(mshq.staleProcesses));
    if (mshq.action !== 'reclaim' || mshq.actionRef !== 'pid=101' || JSON.stringify(high.killed) !== '[101]') return fail('reclaim-action', JSON.stringify({ mshq, killed: high.killed }));
    await runResPatrolWith(high.deps);
    if (high.read().length !== 2 || high.read()[1]?.action !== 'none' || JSON.stringify(high.killed) !== '[101]') return fail('repeat', JSON.stringify(high.read()));

    const under = machine(join(root, 'under'), 1000);
    await runResPatrolWith(under.deps);
    if (under.read()[0]?.swapUsedPercent !== 10 || under.read()[0]?.action !== 'none' || under.killed.length !== 0) return fail('under-threshold', JSON.stringify(under.read()));
    const zero = machine(join(root, 'zero'), 0);
    await runResPatrolWith(zero.deps);
    if (zero.read()[0]?.swapUsedPercent !== 0 || zero.read()[0]?.action !== 'none' || zero.killed.length !== 0) return fail('zero', JSON.stringify(zero.read()));
    const other = machine(join(root, 'other'), 9500, 'worker-b');
    await runResPatrolWith(other.deps);
    if (other.read()[0]?.host !== 'worker-b' || other.read()[0]?.swapUsedPercent !== 95 || other.read()[0]?.action !== 'reclaim') return fail('other-host', JSON.stringify(other.read()));

    const overlap = machine(join(root, 'overlap'), 9400);
    await Promise.all([runResPatrolWith(overlap.deps), runResPatrolWith(overlap.deps)]);
    if (JSON.stringify(overlap.killed) !== '[101]' || overlap.read().length !== 2 || overlap.read().filter(r => r.action === 'reclaim').length !== 1) return fail('overlap', JSON.stringify(overlap.read()));
    const interrupted = machine(join(root, 'interrupted'), 9400);
    let cut = true;
    await runResPatrolWith({ ...interrupted.deps, recordObservations: events => { if (cut) { cut = false; throw new Error('cut before append'); } interrupted.deps.recordObservations!(events); } });
    await runResPatrolWith(interrupted.deps);
    if (JSON.stringify(interrupted.killed) !== '[101]' || interrupted.read().length !== 1 || !readResourceLedger(join(root, 'interrupted/resource-ledger/events.jsonl')).some(e => e.event === 'res-decision' && e.row.action === 'reclaim-orphan-holder')) return fail('resume', JSON.stringify(interrupted.read()));

    const baseline = baselineAnswers(root, 'mshq');
    if (baseline.unreachable.length !== 0 || baseline.results.length !== 2 || baseline.results.find(r => r.item === 'slow-item')?.status !== 'not-measured' || baseline.results.find(r => r.item === 'colorterm')?.status !== 'ok') return fail('baseline-hidden', JSON.stringify(baseline));
    if (JSON.stringify(baselineAnswers(root, 'not-mshq').unreachable) !== '["not-mshq"]') return fail('unreachable', 'unreachable host must not become measured');

    const boundRoot = join(root, 'bound');
    const cards: string[] = [];
    const tick = bindGuardian(boundRoot, resolve(import.meta.dir, '../../../../graphs/loop-agents/guardian'), {
      measures: { swapUsedMb: 9400, swapTotalMb: 10000, memoryAvailablePercent: 87 }, boards: null, tabs: {}, context: { host: 'mshq' }, situation: '', brain: [], brainCalls: 0,
      inbox: [{ id: 1, from: 'GUARDIAN', kind: 'event', body: 'HQ swap usage is 94 percent' }],
    }, event => { if (event.kind === 'card') cards.push(event.detail); });
    await tick(NOW);
    const bound = readResourceLedger(join(boundRoot, 'resource-ledger/events.jsonl')).find((event): event is HqMemoryObservation => event.event === 'hq-memory-observed');
    if (!bound || bound.action !== 'reclaim' || bound.swapUsedPercent !== 94 || bound.staleProcesses.length !== 7) return fail('bound-observe', JSON.stringify(bound));
    if (cards.length !== 1 || !cards[0]!.includes('memory-low') || !cards[0]!.includes('94%')) return fail('bound-card', JSON.stringify(cards));
    const compact = parseCompactPolicy(ctx.readProduct('graphs/policies/resource-ledger-compact.yaml'));
    if (compact.retainHours['hq-memory-observed'] !== 2 || parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8')).retainHours['hq-memory-observed'] !== 2) return fail('compact-retain', 'expected 2 hours');
    const fresh = JSON.stringify(bound);
    const stale = JSON.stringify({ ...bound, at: '2026-12-13T00:00:00.000Z' });
    if (JSON.stringify(planCompaction([fresh, stale], NOW.getTime(), compact).moved) !== '[false,true]') return fail('compact-window', 'fresh retained, stale archived');
    for (const path of ['src/res-policy/patrol-run.ts', 'src/res-policy/patrol.ts', 'src/resource-ledger/resource-observation.ts']) ctx.readProduct(path);
    ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, hints: 0, calls: 0, costUsd: 0, timeMs: 1 });
    return { ok: true };
  },
}];
