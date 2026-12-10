// GOAL-ELAN-GAP-RUN-DOCTOR-1B065612BBADB36A-PROOF — replays:
// "HAND-AGY-1의 zombie-working(8분 무진행)을 점검할 행동이 규칙 계획에는 있으나 선택 표에는 없음"
// Drives REAL loadCard('run-doctor') + createBody + withElanOrgans + supervisorTick/tickAgent:
//   1) zombie-working (8m no progress) puts `probe-zombie` in the rule plan AND in `elan.choices`
//   2) Elan brain prompt sees `- probe-zombie stall:HAND-91` in `## 고를 수 있는 것` and stops naming `probe-zombie` as missing
//   3) Probe executes cleanly and when hand resumes progress, stalled KPI returns to 0
//   4) Edge E1: When zombie-working recurs, `probe-zombie` remains pinned in the choice table
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ElanObservation, ElanOrganDeps } from '../../../kit/elan-resident/index.js';
import { withElanOrgans } from '../../../kit/elan-resident/index.js';
import { readHandStallPolicy, type HandView } from '../../../kit/hand-stall/index.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { zombieSince } from '../../../kit/stall-elan/zombie.js';
import { readScreenSignatures } from '../../../kit/tab-health/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { tickAgent, type AgentPorts, type BodyCtx } from '../../../loop-agent/runtime.js';
import { createBody, type HandStallRow, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { supervisorDef, supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function runSeed(root: string, seed: number, engine: string): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  mkdirSync(root, { recursive: true });
  const t0 = Date.parse('2026-12-09T07:00:00Z') + seed * 60_000;
  const at = (min: number): number => t0 + min * 60_000;

  let views: HandView[] = [];
  const typed: Array<{ address: string; text: string }> = [];
  const cards: Array<{ key: string; to: string; body: string }> = [];
  const ledger: HandStallRow[] = [];
  const releases: string[] = [];
  const kpis: Array<{ over10: number | null; handsStalledMin?: number | null }> = [];
  const brainReceipts: Array<Record<string, unknown>> = [];
  const missingLogged: Array<{ organ: string; why: string }> = [];
  let brainSawProbeZombie = false;

  const deps: RunDoctorDeps = {
    redGates: () => [],
    greens: () => new Map(),
    failedRuns: () => [],
    hosts: () => ['synth-host'],
    inflight: () => false,
    diagnoses: () => [],
    writeDiagnosis: () => {},
    recordRunVisit: () => {},
    retries: () => [],
    retry: () => ({ ok: false, line: 'none' }),
    recordRetry: () => {},
    continueHand: async (address, text) => {
      typed.push({ address, text });
      return { ok: true, line: 'probe sent' };
    },
    handStall: {
      policy: () => readHandStallPolicy(),
      views: async () => views,
      recheck: async () => ({ ok: true, why: 'ok' }),
      approve: async (req) => ({ ok: true, line: `#${req.mailId}` }),
      post: (key, to, body) => {
        if (cards.some((c) => c.key === key)) return null;
        cards.push({ key, to, body });
        return 100 + cards.length;
      },
      record: (row) => { ledger.push(row); },
      recordKpi: (row) => {
        kpis.push(row as { over10: number | null; handsStalledMin?: number | null });
        return { ok: true, line: 'kpi' };
      },
    },
    elan: {
      unobserved: async () => [],
      signatures: () => readScreenSignatures(),
      restart: async () => ({ ok: true, line: 'restarted' }),
      release: (seat, cell) => { releases.push(`${seat}:${cell}`); return { ok: true, line: 'released' }; },
      quarantine: () => true,
      build: () => '1b065612bbadb36a',
      account: () => {},
    },
  };

  const card = loadCard('run-doctor');
  const def = supervisorDef(card);
  if (!def.elan) return fail('run-doctor missing elan spec', JSON.stringify(def));

  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const body = createBody({ stateRoot: root, card: def.card }, deps);
  const organDeps = (existence: string): ElanOrganDeps => ({
    agentId: 'run-doctor',
    existence,
    brain: () => ({
      model: 'synth-brain',
      async complete(_sys, user) {
        const tableSection = user.split('## 고를 수 있는 것')[1]?.split('\n## ')[0] ?? '';
        const match = /^- probe-zombie (stall:\S+)/mu.exec(tableSection);
        if (!match) {
          return {
            text: JSON.stringify({ picks: [], missing: [{ organ: 'probe-zombie', why: 'HAND-91의 zombie-working을 점검할 행동이 선택 표에는 없음' }] }),
            model: 'synth-brain',
          };
        }
        brainSawProbeZombie = true;
        return {
          text: JSON.stringify({ picks: [{ action: 'probe-zombie', target: match[1]!, why: '선택 표에서 probe-zombie 실행' }], missing: [] }),
          model: 'synth-brain',
        };
      },
    }),
    receipt: (row) => { brainReceipts.push(row); },
    contract: {
      missing: (row) => { missingLogged.push({ organ: row.organ, why: row.why }); },
    },
  });

  const makeZombieView = (nowMin: number, stallStartMin = -8, lastProgressMin = -8): HandView => {
    const policy = readHandStallPolicy().zombie;
    const zSince = zombieSince({
      now: at(nowMin),
      workingSince: at(stallStartMin),
      unackedSince: at(stallStartMin),
      lastProgress: at(lastProgressMin),
      claimed: true,
      unackedMin: policy.unackedMin,
      withoutCellMin: 15,
    });
    return {
      seat: 'HAND-91',
      address: 'synth-host:w1:p1',
      host: 'synth-host',
      status: { state: 'WORKING', since: at(stallStartMin) },
      lastOutputAtMs: at(lastProgressMin),
      ...(zSince !== undefined ? { zombieSince: zSince } : {}),
      ledger: { heldCells: ['WORK-1'] },
    };
  };

  // 1) Observe zombie-working (8m stalled) -> choice table contains probe-zombie.
  views = [makeZombieView(0)];
  const obs1 = (await withPolicies(def.policies ?? {}, async () =>
    await body.observe({ now: new Date(at(0)), card: def.card, state: memory.readState(), recall: null, level: 'L1' } as BodyCtx))) as ElanObservation;
  if (!obs1.elan?.choices.some((c) => c.action === 'probe-zombie' && c.target === 'stall:HAND-91')) {
    return fail('zombie-working 8m did not expose probe-zombie in elan.choices', JSON.stringify(obs1.elan));
  }

  // 2) Run periodic/breach brain ticks so Elan brain sees `## 고를 수 있는 것` with `probe-zombie` and names 0 missing organs.
  const wrappedBody = withElanOrgans(body, def.elan, organDeps(`${def.soul?.purpose ?? ''}\n목표: ${def.card.goal}`));
  const ports: AgentPorts = {
    memory,
    post: () => 1,
    beat: () => {},
    speak: () => {},
    llm: null,
    elanOrgans: (existence: string) => organDeps(existence),
    incidents: { stateRoot: root, policy: loadIncidentPolicy().policy! },
  };
  const runTickAt = async (min: number) => {
    if (engine === 'graph') return (await supervisorTick(card, body, ports, new Date(at(min)))).report;
    return await withPolicies(def.policies ?? {}, () =>
      tickAgent(def.card, wrappedBody, ports, new Date(at(min)), {
        ...(def.policies ? { policies: def.policies } : {}),
        ...(def.smart ? { smart: def.smart } : {}),
      }));
  };

  // Tick at m=0 (-11m stalled, over10=1 -> starts self-check clock): probe-zombie runs deterministically.
  views = [makeZombieView(0, -11, -11)];
  await runTickAt(0);
  if (!ledger.some((r) => r.seat === 'HAND-91' && r.action === 'probe-zombie' && r.ok)) {
    return fail('rule plan did not execute probe-zombie at m=0', JSON.stringify(ledger));
  }

  // Advance through ordered zombie ladder (m=5,10,15), then wait past selfCheck.afterMin with no further rule actions -> brain runs.
  for (const m of [5, 10, 15]) {
    views = [makeZombieView(m, -11, -11)];
    await runTickAt(m);
  }
  const brainMin = 15 + def.elan.selfCheck.afterMin + 2;
  views = [makeZombieView(brainMin, -11, -11)];
  await runTickAt(brainMin);
  if (!brainSawProbeZombie || missingLogged.some((m) => m.organ === 'probe-zombie') || brainReceipts.some((r) => Array.isArray(r.missing) && r.missing.length > 0)) {
    return fail('brain still named missing probe-zombie or did not see it in choices', JSON.stringify({ brainSawProbeZombie, missingLogged, brainReceipts }));
  }

  // 3) Hand responds and progresses -> KPI stalled_hands_over_10m returns to 0.
  views = [{
    seat: 'HAND-91',
    address: 'synth-host:w1:p1',
    host: 'synth-host',
    status: { state: 'WORKING', since: at(0) },
    lastOutputAtMs: at(brainMin + 1),
    ledger: { heldCells: ['WORK-1'] },
  }];
  await runTickAt(brainMin + 2);
  if (kpis[kpis.length - 1]?.handsStalledMin !== 0 || kpis[kpis.length - 1]?.over10 !== 0) {
    return fail('stalled KPI did not resolve after progress', JSON.stringify(kpis[kpis.length - 1]));
  }

  // 4) Edge E1: zombie-working recurs -> probe-zombie remains pinned in choice table.
  const recurMin = brainMin + 20;
  views = [makeZombieView(recurMin, recurMin - 8, recurMin - 8)];
  const obsRecur = (await withPolicies(def.policies ?? {}, async () =>
    await body.observe({ now: new Date(at(recurMin)), card: def.card, state: memory.readState(), recall: null, level: 'L1' } as BodyCtx))) as ElanObservation;
  if (!obsRecur.elan?.choices.some((c) => c.action === 'probe-zombie' && c.target === 'stall:HAND-91')) {
    return fail('edge E1 recurrence dropped probe-zombie from choice table', JSON.stringify(obsRecur.elan));
  }

  return {
    seed,
    engine,
    probeActions: ledger.filter((r) => r.action === 'probe-zombie').length,
    missingOrgans: missingLogged.filter((m) => m.organ === 'probe-zombie').length,
    brainSawProbeZombie,
    kpisFinalOver10: kpis[kpis.length - 1]?.over10 ?? null,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prevPhase = process.env.ELANOUS_PHASE_OFF;
  process.env.ELANOUS_PHASE_OFF = '1';
  const rows: Record<string, unknown>[] = [];
  try {
    for (let k = 0; k < 5; k++) {
      const seed = ctx.seed + k;
      const dir = join(ctx.universeRoot, `s${seed}-${ctx.engine}`);
      rmSync(dir, { recursive: true, force: true });
      const out = await runSeed(dir, seed, ctx.engine);
      if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
      rows.push(out as Record<string, unknown>);
    }
  } finally {
    if (prevPhase === undefined) delete process.env.ELANOUS_PHASE_OFF;
    else process.env.ELANOUS_PHASE_OFF = prevPhase;
  }
  ctx.recorder.event('goal-elan-gap-run-doctor-1b065612bbadb36a-proof', { engine: ctx.engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-GAP-RUN-DOCTOR-1B065612BBADB36A-PROOF',
    title: 'run-doctor exposes probe-zombie for zombie-working hands in choice table and stops naming it missing',
    run,
  },
];
