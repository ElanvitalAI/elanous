// ELAN-SWEEP-MACROPHAGE-TICK-NO-ACTION-C1 — MACROPHAGE healthy quiet ticks do not report tick-no-action
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBody } from '../../../loop-agent/bodies/macrophage.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import { emptySweepState, ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { recordSweep, sweepLive } from '../../elan-sim/sweep/sweep.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-SWEEP-MACROPHAGE-TICK-NO-ACTION-C1',
    title: 'MACROPHAGE healthy quiet ticks do not report tick-no-action',
    async run(ctx) {
      const root = ctx.universeRoot;
      const live = join(root, 'live');
      const now = new Date('2026-12-31T17:00:00.000Z');
      const policy = loadSweepPolicy();
      const card = readGraphBody('macrophage-agent').card;
      const memory = fileAgentMemory(live, card.id, card.supervisor);
      const body = createBody(
        { stateRoot: live, card },
        {
          hosts: () => ['local'],
          procs: () => [],
          registry: () => [],
          self: () => new Set<number>(),
          plan: () => [],
          recentReaps: () => new Set<string>(),
          kill: () => ({ killed: [], skipped: [] }),
          audit: () => {},
          lock: fn => fn(),
        },
      );
      const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, llm: null };
      const census = buildWorkerCensus({ hands: [], discovery: null, registry: [], policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now: now.getTime() });
      const unexpectedDoor = async () => { throw new Error('quiet census must not invoke a worker action'); };
      const workerWatch = { census: async () => census, doors: { restart: unexpectedDoor, stop: unexpectedDoor, card: unexpectedDoor } };

      // source: 내부 문서 `ELAN-SIM` §12a (ELAN-SWEEP-MACROPHAGE-TICK-NO-ACTION: 45 ticks in window, 0 actions on clean host)
      const quietTicks = 45;
      for (let i = 0; i < quietTicks; i++) {
        await graphBodyTick('macrophage-agent', { stateRoot: live, body, ports, now, workerWatch });
      }
      const cases = readFileSync(join(live, 'loop-agents', 'macrophage', 'cases.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as { kind: string; why?: string });
      const tickRows = cases.filter(row => row.kind === 'tick');
      if (tickRows.length !== 45) {
        return simWorldFailure('expected 45 quiet tick rows', `got ${tickRows.length}`);
      }

      const patrol = sweepLive(policy, { stateRoot: live, repoRoot: live, map: null, prev: emptySweepState(), now });
      recordSweep([patrol], policy, { stateRoot: live, map: null, now, ports: { board: null, mail: null } });
      const findings = readRows(ledgerPaths(live, policy).findings).filter(row => row.key === 'MACROPHAGE|tick-no-action');
      if (findings.length !== 0) {
        return simWorldFailure('patrol still records MACROPHAGE|tick-no-action', JSON.stringify(findings));
      }

      // Synthetic live reading with the exact MACROPHAGE quiet shape
      const synthetic = sweepLive(policy, {
        stateRoot: join(root, 'synthetic'),
        map: null,
        prev: emptySweepState(),
        now,
        readings: [
          {
            id: 'macrophage',
            address: 'MACROPHAGE',
            kind: 'loop',
            retired: false,
            lastTickAt: now.toISOString(),
            ticks: quietTicks,
            actions: 0,
            breachTicks: 0,
            breachZeroTicks: 0,
            rxActors: {},
            edges: [],
            files: [],
          },
        ],
      });
      if (synthetic.findings.some(f => f.elan === 'MACROPHAGE' && f.shape === 'tick-no-action')) {
        return simWorldFailure('synthetic quiet reading still reports MACROPHAGE|tick-no-action', JSON.stringify(synthetic.findings));
      }

      // Edge: an unread breach count must be reported as unread («?» / partial) and must not become silent
      const unread = sweepLive(policy, {
        stateRoot: join(root, 'unread'),
        map: null,
        prev: emptySweepState(),
        now,
        readings: [
          {
            id: 'unread-breach',
            address: 'UNREAD',
            kind: 'loop',
            retired: false,
            lastTickAt: now.toISOString(),
            ticks: quietTicks,
            actions: 0,
            breachTicks: null,
            breachZeroTicks: null,
            rxActors: {},
            edges: [],
            files: [],
          },
        ],
      });
      if (unread.status !== 'partial' || unread.seen.unknown !== 1 || !unread.why?.includes('unread-breach')) {
        return simWorldFailure('unread breach count must be reported as partial/unknown', JSON.stringify(unread));
      }

      // Edge: real unreasoned breach ticks with 0 actions must still be detected as tick-no-action
      const breachRoot = join(root, 'breach');
      const breachHome = join(breachRoot, 'loop-agents', 'macrophage');
      mkdirSync(breachHome, { recursive: true });
      const breachRows = Array.from({ length: policy.live.tickNoAction.minTicks }, () => ({
        at: now.toISOString(),
        kind: 'tick',
        why: 'orphans_over_2h 1 procs (목표 ≤ 0) 위반 · 대상 1 · 행동 0/0',
      }));
      writeFileSync(join(breachHome, 'cases.jsonl'), breachRows.map(r => JSON.stringify(r)).join('\n') + '\n');
      const breachPatrol = sweepLive(policy, { stateRoot: breachRoot, repoRoot: breachRoot, map: null, prev: emptySweepState(), now });
      recordSweep([breachPatrol], policy, { stateRoot: breachRoot, map: null, now, ports: { board: null, mail: null } });
      const breachFindings = readRows(ledgerPaths(breachRoot, policy).findings).filter(row => row.key === 'MACROPHAGE|tick-no-action');
      if (breachFindings.length !== 1) {
        return simWorldFailure('unreasoned breach ticks must still report MACROPHAGE|tick-no-action', JSON.stringify(breachFindings));
      }

      ctx.recorder.event('macrophage.patrol', {
        quietTicks: tickRows.length,
        quietFindings: findings.length,
        breachFindings: breachFindings.length,
      });
      return { ok: true };
    },
  },
  {
    id: 'ELAN-SWEEP-MACROPHAGE-TICK-NO-ACTION-C2',
    title: 'Repeated MACROPHAGE unreasoned breach windows are recognized',
    async run(ctx) {
      const prior = await simWorldScenarios[0]!.run(ctx);
      if (!prior.ok) return prior;
      const root = join(ctx.universeRoot, 'recurrence');
      const home = join(root, 'loop-agents', 'macrophage');
      mkdirSync(home, { recursive: true });
      const policy = loadSweepPolicy();
      const first = new Date('2026-12-31T17:00:00.000Z');
      // Separate the closed windows by more than their configured length.
      const second = new Date(first.getTime() + (policy.windowH + 1) * 3_600_000);
      const file = join(home, 'cases.jsonl');
      // source: 내부 문서 `ELAN-SIM` §12a — the observed shape is 45 ticks and zero action rows.
      const rows = (at: Date) => Array.from({ length: 45 }, () => JSON.stringify({
        at: at.toISOString(), kind: 'tick', why: 'orphans_over_2h 1 procs (목표 ≤ 0) 위반 · 대상 1 · 행동 0/0',
      })).join('\n') + '\n';
      writeFileSync(file, rows(first));
      const observe = (at: Date) => {
        const layer = sweepLive(policy, { stateRoot: root, repoRoot: root, map: null, prev: emptySweepState(), now: at });
        return recordSweep([layer], policy, { stateRoot: root, map: null, now: at, ports: { board: null, mail: null } }).rows
          .filter(row => row.key === 'MACROPHAGE|tick-no-action');
      };
      const initial = observe(first);
      if (initial.length !== 1 || initial[0]?.seen !== 1 || initial[0]?.fresh !== true || initial[0]?.evidence !== 'macrophage: 창 안 틱 45 · 행동 행 0') {
        return simWorldFailure('first window must record 45 ticks and zero action rows as a new finding', JSON.stringify(initial));
      }
      appendFileSync(file, rows(second));
      const repeat = observe(second);
      if (repeat.length !== 1 || repeat[0]?.seen !== 2 || repeat[0]?.fresh !== false || repeat[0]?.firstSeen !== first.toISOString() || repeat[0]?.evidence !== 'macrophage: 창 안 틱 45 · 행동 행 0') {
        return simWorldFailure('second window must record the same 45/0 shape as a recurrence', JSON.stringify(repeat));
      }
      ctx.recorder.event('macrophage.recurrence', { first: initial[0], repeat: repeat[0] });
      return { ok: true };
    },
  },
];
