// ELAN-GAP-DSP-DA7ED0B044989470 (C1 · E1 · U1): replays «멈춤 6개와 막힌 손 1개(최장 HAND-06 62분) 때문에 놀고 있는 손이 0이지만,
// 멈추거나 막힌 손을 직접 복구·회수할 기관이 없다.» — verifies dsp offers recover-stopped-hand on its choice table, stops naming it,
// moves idle_hands_with_ready_cells to 0, and pins E1 if a recurring breach lacks an actionable row.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { evaluateContract } from '../../../kit/elan-resident/contract.js';
import { withElanOrgans, type ElanOrganDeps } from '../../../kit/elan-resident/index.js';
import { createBody, type Cell, type DspDeps, type Hand } from '../../../loop-agent/bodies/hand-steward.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { emptyAgentState, fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { loadCard } from '../../../loop-agent/card.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { buildWorkerCensus } from '../../../worker/census.js';
import type { SimWorldScenario } from '../types.js';

const T0 = new Date('2026-12-09T09:12:23.691Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-GAP-DSP-DA7ED0B044989470-PROOF',
    title: 'dsp offers recover-stopped-hand on stalled/blocked idle-0 breach and moves idle_hands_with_ready_cells',
    async run(ctx) {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const card = loadCard('dsp');
      const lint = lintAgentDir(resolve(import.meta.dir, '../../../../graphs/loop-agents/dsp'));
      const spec = lint.compiled!.elan!;
      const stalledSeats = ['HAND-01', 'HAND-02', 'HAND-03', 'HAND-04', 'HAND-05', 'HAND-07'];
      const stuckSeat = 'HAND-06';
      const activePool = new Set<string>();
      const hinted: Record<string, { seat: string; until: string }> = {};
      const unclaimed: string[] = [];
      const woken: string[] = [];
      const missingLogged: Array<{ organ: string; source: string }> = [];
      const contractRows: Array<{ defects: number; kinds: string[] }> = [];
      const brainPrompts: Array<{ phase: string; tableRows: number; missing: string[] }> = [];

      const cells: Cell[] = [
        { id: 'CELL-BLOCKED', title: 'Blocked 62m cell', status: 'yellow', priority: 'P0', owner: stuckSeat, paths: [] },
        { id: 'CELL-READY-1', title: 'Ready P0 cell 1', status: 'yellow', priority: 'P0', paths: [] },
        { id: 'CELL-READY-2', title: 'Ready P1 cell 2', status: 'yellow', priority: 'P1', paths: [] },
      ];
      let hands: Hand[] = [
        ...stalledSeats.map(seat => ({ seat, state: 'working' as const })),
        { seat: stuckSeat, state: 'working' as const, cell: 'CELL-BLOCKED' },
      ];
      const profilePolicy = {
        brains: [{ match: 'sim-', family: 'sim', billing: 'subscription' as const, pacedBy: 'active-pool' as const }],
        unknownBrain: { billing: 'metered' as const, pacedBy: 'active-pool' as const },
        heartbeatStaleMin: 15,
        assignable: [{ body: 'hand' as const, familyPrefix: null }],
      };
      const deps: DspDeps = {
        readHands: () => hands,
        readCells: () => ({ version: '0.4.10', cells }),
        readHints: () => ({ ...hinted }),
        hint: (cell, seat, _by, now) => { hinted[cell] = { seat, until: new Date(now.getTime() + 45 * 60_000).toISOString() }; },
        unhint: cell => { const had = !!hinted[cell]; delete hinted[cell]; return had; },
        modelFor: () => ({ line: 'model: sim-tier', tier: 'standard' }),
        post: () => 1,
        wake: seat => {
          const s = seat.toUpperCase();
          activePool.add(s);
          woken.push(s);
          return 'wake typed';
        },
        unclaim: (cell, seat) => {
          const c = cells.find(x => x.id === cell && x.owner?.toUpperCase() === seat.toUpperCase());
          if (!c) return false;
          delete (c as { owner?: string }).owner;
          unclaimed.push(`${cell}@${seat.toUpperCase()}`);
          return true;
        },
        readStuck: () => !activePool.has(stuckSeat) ? {
          line: '막힌 손 1개(최장 HAND-06 62분)',
          fuel: [],
          tally: {
            count: 1,
            oldest: { seat: stuckSeat, owner: 'OP', ageMs: 62 * 60_000, sources: ['hand'], why: 'blocked 62m' },
            owners: [['OP', 1]],
            unobserved: [],
            hands: [{ seat: stuckSeat, owner: 'OP', ageMs: 62 * 60_000, sources: ['hand'], why: 'blocked 62m' }],
          },
        } : {
          line: '막힌 손 0', fuel: [],
          tally: { count: 0, oldest: null, owners: [], unobserved: [], hands: [] },
        },
        readCensus: () => buildWorkerCensus({
          hands: [
            ...stalledSeats.map(seat => ({
              seat, home: 'OP',
              state: (activePool.has(seat) ? 'idle' : 'working') as 'idle' | 'working',
              model: 'sim-model',
              stalled: !activePool.has(seat),
            })),
            {
              seat: stuckSeat, home: 'OP',
              state: (activePool.has(stuckSeat) ? 'idle' : 'working') as 'idle' | 'working',
              ...(!activePool.has(stuckSeat) ? { cell: 'CELL-BLOCKED' } : {}),
              model: 'sim-model',
              stalled: !activePool.has(stuckSeat),
            },
          ],
          discovery: null, registry: [], policy: profilePolicy, census: null, now: T0.getTime(),
        }),
      };

      const elanDeps: ElanOrganDeps = {
        agentId: card.id,
        existence: card.role,
        contract: {
          write: f => contractRows.push({
            defects: f.kpi.defects,
            kinds: f.records.map(r => `${r.kind}:${r.kpi}:${'organ' in r ? r.organ : '-'}`),
          }),
          missing: row => missingLogged.push({ organ: row.organ, source: row.source }),
        },
        brain: () => ({
          async complete(_sys, user) {
            const tableSection = user.split('## 고를 수 있는 것\n')[1]?.split('\n\n')[0] ?? '';
            const recoverLine = tableSection.split('\n').find(l => l.startsWith('- recover-stopped-hand '));
            const rows = tableSection.split('\n').filter(l => l.startsWith('- ')).length;
            if (recoverLine) {
              const target = recoverLine.slice('- recover-stopped-hand '.length).split(' — ')[0]!.trim();
              brainPrompts.push({ phase: 'recovered-table', tableRows: rows, missing: [] });
              return { model: 'fake', text: JSON.stringify({ picks: [{ action: 'recover-stopped-hand', target, why: 'recover stopped/blocked hand' }], missing: [] }) };
            }
            brainPrompts.push({ phase: 'empty-table', tableRows: rows, missing: ['recover-stopped-hand'] });
            return {
              model: 'fake',
              text: JSON.stringify({
                picks: [],
                missing: [{ organ: 'recover-stopped-hand', why: '멈춤 6개와 막힌 손 1개(최장 HAND-06 62분) 때문에 놀고 있는 손이 0이지만, 멈추거나 막힌 손을 직접 복구·회수할 기관이 없다.' }],
              }),
            };
          },
        }),
      };

      const inner = createBody({ stateRoot: root, card }, deps);
      const wrapped = withElanOrgans(inner, spec, elanDeps);
      const memory = fileAgentMemory(root, card.id, card.supervisor);
      const state = emptyAgentState();
      // Start with breach old enough (>= self_check_after_min) so Elan brain runs on tick 1
      const sinceIso = new Date(T0.getTime() - 20 * 60_000).toISOString();
      state.marks = { 'elan:since': sinceIso };
      const persisted = memory.readState();
      persisted.marks = { ...(persisted.marks ?? {}), 'elan:since': sinceIso };
      memory.writeState(persisted);
      const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };

      const obs1 = await withPolicies(card.policies, async () => wrapped.observe({ card, state, now: T0, recall: null, level: 'L1' })) as {
        kpi: number | null;
        elan?: { organChoices?: Array<{ action: string; target: string }> };
      };
      const offered = (obs1.elan?.organChoices ?? []).filter(c => c.action === 'recover-stopped-hand');

      // Run tick 1..3 via tickAgent(wrapped) -> brain pick -> recover-stopped-hand -> idle hands assign -> breach clears
      const t1 = await tickAgent(card, wrapped, ports, T0);
      hands = [...stalledSeats, stuckSeat].map(seat => ({ seat, state: 'idle' as const, since: T0.getTime() }));
      // Next tick with restored idle hands assigns ready cells
      const t2 = await tickAgent(card, wrapped, ports, new Date(T0.getTime() + 60_000));
      // Once hinted hands pull or idle pool clears ready backlog, observe kpi reaches 0
      for (const id of Object.keys(hinted)) {
        const c = cells.find(x => x.id === id);
        if (c) (c as { owner?: string }).owner = hinted[id]!.seat;
        const h = hands.find(x => x.seat === hinted[id]!.seat);
        if (h) (h as { state: string; cell?: string }).state = 'working', (h as { cell?: string }).cell = id;
      }
      const t3 = await tickAgent(card, wrapped, ports, new Date(T0.getTime() + 120_000));

      // Edge E1: recurring breach when table lacks any recover-stopped-hand row pins a missing-organ record
      const pinned = evaluateContract(spec.contract!, {
        kpis: [{ name: 'idle_hands_with_ready_cells', dir: 'at_most', target: 0, reading: { kind: 'value', value: 2 } }],
        acts: [],
        available: new Set(Object.keys(inner.actions)),
        declined: {},
        brainMissing: [{ organ: 'recover-stopped-hand', why: 'E1 recurring breach with empty table' }],
        excluded: {},
      });

      const metrics = {
        kpiBefore: obs1.kpi,
        offeredCount: offered.length,
        offeredBlockedTarget: offered.some(c => c.target === 'CELL-BLOCKED@HAND-06'),
        brainMissingCount: missingLogged.filter(m => m.organ === 'recover-stopped-hand').length,
        brainPrompts,
        tick1RecoverActs: t1.acted.filter(a => a.startsWith('recover-stopped-hand:')).length,
        unclaimed,
        wokenCount: woken.length,
        tick2AssignActs: t2.acted.filter(a => a.startsWith('assign:')).length,
        kpiAfter: t3.kpi,
        contractDefectsAfterTick1: contractRows[0]?.defects ?? -1,
        e1PinnedMissingOrgan: pinned.records.some(r => r.kind === 'missing-organ' && r.organ === 'recover-stopped-hand'),
      };
      ctx.recorder.event('dsp.recover_stopped_hand', metrics);
      const ok =
        metrics.kpiBefore === 2 &&
        metrics.offeredCount === 7 &&
        metrics.offeredBlockedTarget &&
        metrics.brainMissingCount === 0 &&
        brainPrompts.length >= 1 &&
        brainPrompts.every(p => p.missing.length === 0) &&
        metrics.tick1RecoverActs === 7 &&
        JSON.stringify(metrics.unclaimed) === JSON.stringify(['CELL-BLOCKED@HAND-06']) &&
        metrics.tick2AssignActs >= 1 &&
        metrics.kpiAfter === 0 &&
        metrics.contractDefectsAfterTick1 === 0 &&
        metrics.e1PinnedMissingOrgan;
      return ok ? { ok: true } : { ok: false, reason: 'recover-stopped-hand contract mismatch', diff: JSON.stringify(metrics) };
    },
  },
];
