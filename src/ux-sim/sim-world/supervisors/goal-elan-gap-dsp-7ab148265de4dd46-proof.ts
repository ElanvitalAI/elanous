// ELAN-GAP-DSP-7AB148265DE4DD46 (C1 · E1 · U1): replays «일 두고 쉬는 손 1(→DSP)·주인 불명 손 1·장기 막힌 손(HAND-100 54분)이
// 관측되나 unassign/release-unhealthy-lease 대상이 없어 회수·재배정할 수 없음» — verifies dsp offers recover-stopped-hand
// with the board-owned cell (CELL-STALLED@HAND-100) on its choice table, stops naming reclaim-stalled-assignment, reclaims &
// reassigns the cell, moves the breached KPI to 0, and pins E1 if a recurring breach lacks an actionable row.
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

const T0 = new Date('2026-12-23T03:00:00.000Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-GAP-DSP-7AB148265DE4DD46-PROOF',
    title: 'dsp offers recover-stopped-hand for long-blocked board-owned assignment (HAND-100 54m) and stops naming reclaim-stalled-assignment',
    async run(ctx) {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const card = loadCard('dsp');
      const lint = lintAgentDir(resolve(import.meta.dir, '../../../../graphs/loop-agents/dsp'));
      const spec = lint.compiled!.elan!;

      const idleSeat = 'HAND-01';
      const stalledSeat = 'HAND-100';
      const unknownSeat = 'HAND-101';
      const activePool = new Set<string>();
      const hinted: Record<string, { seat: string; until: string }> = {};
      const unclaimed: string[] = [];
      const woken: string[] = [];
      const missingLogged: Array<{ organ: string; source: string }> = [];
      const contractRows: Array<{ defects: number; kinds: string[] }> = [];
      const brainPrompts: Array<{ phase: string; tableRows: number; missing: string[] }> = [];

      const cells: Cell[] = [
        { id: 'CELL-STALLED', title: 'Long-stalled assignment 54m', status: 'yellow', priority: 'P0', owner: stalledSeat, paths: [] },
        { id: 'CELL-READY-1', title: 'Ready P1 cell', status: 'yellow', priority: 'P1', paths: [] },
      ];
      // Hand pool misses HAND-100's cell (only board.cells records owner: HAND-100); HAND-101 is unobserved.
      let hands: Hand[] = [
        { seat: idleSeat, state: 'idle', since: T0.getTime() - 25 * 60_000 },
        { seat: stalledSeat, state: 'working', since: T0.getTime() - 54 * 60_000 },
        { seat: unknownSeat, state: 'idle', unobserved: true },
      ];
      const profilePolicy = {
        brains: [{ match: 'sim-', family: 'sim', billing: 'subscription' as const, pacedBy: 'active-pool' as const }],
        unknownBrain: { billing: 'metered' as const, pacedBy: 'active-pool' as const },
        heartbeatStaleMin: 15,
        assignable: [{ body: 'hand' as const, familyPrefix: null }],
      };

      const deps: DspDeps = {
        readHands: () => hands,
        readCells: () => ({ version: '0.4.24', cells }),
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
        readStuck: () => !activePool.has(stalledSeat) ? {
          line: '✋ 막힌 손 1 · 주인 OP 1 · 최장 HAND-100 54분 · 미관측 1',
          fuel: [],
          tally: {
            count: 1,
            oldest: { seat: stalledSeat, owner: 'OP', ageMs: 54 * 60_000, sources: ['hand'], why: 'blocked 54m' },
            owners: [['OP', 1]],
            unobserved: [unknownSeat],
            hands: [{ seat: stalledSeat, owner: 'OP', ageMs: 54 * 60_000, sources: ['hand'], why: 'blocked 54m' }],
          },
        } : {
          line: '✋ 막힌 손 0',
          fuel: [],
          tally: { count: 0, oldest: null, owners: [], unobserved: [], hands: [] },
        },
        readCensus: () => buildWorkerCensus({
          hands: [
            {
              seat: idleSeat, home: 'OP',
              state: (hinted['CELL-READY-1']?.seat === idleSeat || hinted['CELL-STALLED']?.seat === idleSeat ? 'working' : 'idle') as 'idle' | 'working',
              ...(hinted['CELL-READY-1']?.seat === idleSeat ? { cell: 'CELL-READY-1' } : hinted['CELL-STALLED']?.seat === idleSeat ? { cell: 'CELL-STALLED' } : {}),
              model: 'sim-model',
            },
            {
              seat: stalledSeat, home: 'OP',
              state: (activePool.has(stalledSeat) ? 'idle' : 'working') as 'idle' | 'working',
              model: 'sim-model',
              stalled: !activePool.has(stalledSeat),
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
            const reclaimLine = tableSection.split('\n').find(l => l.startsWith('- recover-stopped-hand CELL-STALLED@HAND-100 '));
            const rows = tableSection.split('\n').filter(l => l.startsWith('- ')).length;
            if (reclaimLine) {
              const target = reclaimLine.slice('- recover-stopped-hand '.length).split(' — ')[0]!.trim();
              brainPrompts.push({ phase: 'reclaim-covered', tableRows: rows, missing: [] });
              return { model: 'fake', text: JSON.stringify({ picks: [{ action: 'recover-stopped-hand', target, why: 'reclaim stalled assignment CELL-STALLED@HAND-100 (54m)' }], missing: [] }) };
            }
            brainPrompts.push({ phase: 'missing-reclaim', tableRows: rows, missing: ['reclaim-stalled-assignment'] });
            return {
              model: 'fake',
              text: JSON.stringify({
                picks: [],
                missing: [{ organ: 'reclaim-stalled-assignment', why: '일 두고 쉬는 손 1(→DSP)·주인 불명 손 1·장기 막힌 손(HAND-100 54분)이 관측되나 unassign/release-unhealthy-lease 대상이 없어 회수·재배정할 수 없음' }],
              }),
            };
          },
        }),
      };

      const inner = createBody({ stateRoot: root, card }, deps);
      const wrapped = withElanOrgans(inner, spec, elanDeps);
      const memory = fileAgentMemory(root, card.id, card.supervisor);
      const state = emptyAgentState();
      const sinceIso = new Date(T0.getTime() - 20 * 60_000).toISOString();
      state.marks = { 'elan:since': sinceIso };
      const persisted = memory.readState();
      persisted.marks = { ...(persisted.marks ?? {}), 'elan:since': sinceIso };
      memory.writeState(persisted);
      const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };

      const obs1 = await withPolicies(card.policies, async () => wrapped.observe({ card, state, now: T0, recall: null, level: 'L1' })) as {
        kpi: number | null;
        elan?: {
          choices?: Array<{ action: string; target: string }>;
          organChoices?: Array<{ action: string; target: string }>;
        };
      };
      const table = [...(obs1.elan?.choices ?? []), ...(obs1.elan?.organChoices ?? [])];
      const offeredReclaim = table.filter(c => c.action === 'recover-stopped-hand' && c.target === 'CELL-STALLED@HAND-100');
      const unassignTargets = table.filter(c => c.action === 'unassign');
      const releaseLeaseTargets = table.filter(c => c.action === 'release-unhealthy-lease');

      // Tick 1: brain picks recover-stopped-hand CELL-STALLED@HAND-100 -> unclaims CELL-STALLED & wakes HAND-100; HAND-01 gets CELL-READY-1
      const t1 = await tickAgent(card, wrapped, ports, T0);
      // HAND-100 recovers to idle; HAND-01 claims CELL-READY-1
      const readyCell = cells.find(x => x.id === 'CELL-READY-1');
      if (readyCell && hinted['CELL-READY-1']) (readyCell as { owner?: string }).owner = hinted['CELL-READY-1'].seat;
      hands = [
        { seat: idleSeat, state: 'working', cell: 'CELL-READY-1' },
        { seat: stalledSeat, state: 'idle', since: T0.getTime() },
        { seat: unknownSeat, state: 'idle', unobserved: true },
      ];
      // Tick 2: freed CELL-STALLED is assigned to recovered HAND-100
      const t2 = await tickAgent(card, wrapped, ports, new Date(T0.getTime() + 60_000));
      const stalledCell = cells.find(x => x.id === 'CELL-STALLED');
      if (stalledCell && hinted['CELL-STALLED']) (stalledCell as { owner?: string }).owner = hinted['CELL-STALLED'].seat;
      hands = [
        { seat: idleSeat, state: 'working', cell: 'CELL-READY-1' },
        { seat: stalledSeat, state: 'working', cell: 'CELL-STALLED' },
        { seat: unknownSeat, state: 'idle', unobserved: true },
      ];
      const t3 = await tickAgent(card, wrapped, ports, new Date(T0.getTime() + 120_000));

      // Edge E1: recurring breach when table lacks any reclaim-stalled-assignment / recover-stopped-hand row pins a missing-organ record
      const pinned = evaluateContract(spec.contract!, {
        kpis: [{ name: 'idle_hands_with_ready_cells', dir: 'at_most', target: 0, reading: { kind: 'value', value: 1 } }],
        acts: [],
        available: new Set(Object.keys(inner.actions)),
        declined: {},
        brainMissing: [{ organ: 'reclaim-stalled-assignment', why: 'E1 recurring breach with empty table' }],
        excluded: {},
      });

      const metrics = {
        kpiBefore: obs1.kpi,
        unassignCount: unassignTargets.length,
        releaseLeaseCount: releaseLeaseTargets.length,
        offeredReclaimTarget: offeredReclaim.length > 0,
        brainMissingCount: missingLogged.filter(m => m.organ === 'reclaim-stalled-assignment').length,
        brainPrompts,
        tick1RecoverActs: t1.acted.filter(a => a.startsWith('recover-stopped-hand:CELL-STALLED@HAND-100')).length,
        unclaimed,
        wokenHand100: woken.includes(stalledSeat),
        tick2AssignStalled: t2.acted.some(a => a.startsWith('assign:CELL-STALLED@')),
        kpiAfter: t3.kpi,
        contractDefectsAfterTick1: contractRows[0]?.defects ?? -1,
        e1PinnedMissingOrgan: pinned.records.some(r => r.kind === 'missing-organ' && r.organ === 'reclaim-stalled-assignment'),
      };
      ctx.recorder.event('dsp.reclaim_stalled_assignment', metrics);
      const ok =
        metrics.kpiBefore === 1 &&
        metrics.unassignCount === 0 &&
        metrics.releaseLeaseCount === 0 &&
        metrics.offeredReclaimTarget &&
        metrics.brainMissingCount === 0 &&
        brainPrompts.length >= 1 &&
        brainPrompts.every(p => p.missing.length === 0) &&
        metrics.tick1RecoverActs === 1 &&
        JSON.stringify(metrics.unclaimed) === JSON.stringify(['CELL-STALLED@HAND-100']) &&
        metrics.wokenHand100 &&
        metrics.tick2AssignStalled &&
        metrics.kpiAfter === 0 &&
        metrics.contractDefectsAfterTick1 === 0 &&
        metrics.e1PinnedMissingOrgan;
      return ok ? { ok: true } : { ok: false, reason: 'reclaim-stalled-assignment contract mismatch', diff: JSON.stringify(metrics) };
    },
  },
];
