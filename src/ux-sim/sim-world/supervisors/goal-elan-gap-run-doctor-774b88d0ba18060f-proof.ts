// GOAL-ELAN-GAP-RUN-DOCTOR-774B88D0BA18060F-PROOF — replays:
// "선택 표에 diagnose 행동이 없어 RED pregate 22건·중단 런 3건(재성공 74/213, 0.5 미만)에 대한 진단 카드를 쓸 수 없음"
// Drives REAL loadCard('run-doctor') + createBody + withElanOrgans + supervisorTick/tickAgent:
//   1) 22 RED pregates (>1h old, <0.5 re_success_ratio) + 3 failed runs expose `diagnose` in `elan.choices`
//   2) Elan brain prompt sees `- diagnose red:...` in `## 고를 수 있는 것` and stops naming `diagnose` missing
//   3) Diagnosis cards + run visits write cleanly, and recovery in `greens` moves KPI `re_success_ratio >= 0.5`
//   4) Edge E1: When the breach recurs (including with already-diagnosed REDs), `diagnose` stays in choice/organ table
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ElanObservation, ElanOrganDeps } from '../../../kit/elan-resident/index.js';
import { withElanOrgans } from '../../../kit/elan-resident/index.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { readScreenSignatures } from '../../../kit/tab-health/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { tickAgent, type AgentPorts, type BodyCtx } from '../../../loop-agent/runtime.js';
import {
  createBody,
  type DiagnosisRow,
  type FailedRun,
  type RedGate,
  type RetryRow,
  type RunDoctorDeps,
} from '../../../loop-agent/bodies/run-doctor.js';
import { supervisorDef, supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function makeReds(startPr: number, count: number, atMs: number): RedGate[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `rg-${startPr + i}`,
    pr: startPr + i,
    head: `deadbeef${String(i).padStart(4, '0')}`,
    host: 'synth-host',
    at: atMs,
    stage: 'changed-tsc',
    exit: 1,
    failure: null,
    mode: null,
    focused: [],
  }));
}

async function runSeed(root: string, seed: number, engine: string): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  mkdirSync(root, { recursive: true });
  const t0 = Date.parse('2026-12-09T09:00:00Z') + seed * 60_000;
  const at = (min: number): number => t0 + min * 60_000;

  // Replay breach: 22 RED pregates (>= 1h settled, 7 greens -> 7/22 = 0.32 < 0.5) + 3 failed runs
  let reds: RedGate[] = makeReds(56001, 22, at(-90));
  const greens = new Map<number, number>();
  for (let pr = 56001; pr <= 56007; pr++) greens.set(pr, at(-80));
  const runs: FailedRun[] = [1, 2, 3].map((n) => ({
    runId: `run-fail-${n}`,
    graphId: `synth-graph-${n}`,
    at: new Date(at(-45 + n)).toISOString(),
    cls: 'step-timeout',
    stage: 'verify',
  }));
  const diagnoses: DiagnosisRow[] = [];
  const runVisits: string[] = [];
  const retries: RetryRow[] = [];
  const brainReceipts: Array<Record<string, unknown>> = [];
  const missingLogged: Array<{ organ: string; why: string }> = [];
  let brainSawDiagnose = false;

  const deps: RunDoctorDeps = {
    redGates: () => reds,
    greens: () => greens,
    failedRuns: () => runs,
    hosts: () => ['synth-host', 'synth-host-2'],
    inflight: () => false,
    diagnoses: () => diagnoses,
    writeDiagnosis: (row) => {
      if (!diagnoses.some((d) => d.id === row.id)) diagnoses.push(row);
    },
    recordRunVisit: (run, d) => { runVisits.push(`${run.runId}:${d.cls}`); },
    retries: () => retries,
    retry: (_g, host) => ({ ok: true, line: `restarted on ${host}` }),
    recordRetry: (r) => { retries.push(r); },
    handStall: {
      policy: () => readHandStallPolicy(),
      views: async () => [],
      recheck: async () => ({ ok: true, why: 'ok' }),
      approve: async (req) => ({ ok: true, line: `#${req.mailId}` }),
      post: () => 1,
      record: () => {},
      recordKpi: () => ({ ok: true, line: 'kpi' }),
    },
    elan: {
      unobserved: async () => [],
      signatures: () => readScreenSignatures(),
      restart: async () => ({ ok: true, line: 'restarted' }),
      release: () => ({ ok: true, line: 'released' }),
      quarantine: () => true,
      build: () => '774b88d0ba18060f',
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
        const match = /^- diagnose ((?:red|run):\S+)/mu.exec(tableSection);
        if (!match) {
          return {
            text: JSON.stringify({ picks: [], missing: [{ organ: 'diagnose', why: '선택 표에 diagnose 행동이 없어 진단 카드를 쓸 수 없음' }] }),
            model: 'synth-brain',
          };
        }
        brainSawDiagnose = true;
        return {
          text: JSON.stringify({ picks: [{ action: 'diagnose', target: match[1]!, why: '선택 표의 diagnose 로 RED/런 진단 카드 기록' }], missing: [] }),
          model: 'synth-brain',
        };
      },
    }),
    receipt: (row) => { brainReceipts.push(row); },
    contract: {
      missing: (row) => { missingLogged.push({ organ: row.organ, why: row.why }); },
    },
  });

  // 1) Initial breach observation (re_success_ratio 7/22 = 0.32 < 0.5): `diagnose` must appear in choice table.
  const obs1 = (await withPolicies(def.policies ?? {}, async () =>
    await body.observe({ now: new Date(at(0)), card: def.card, state: memory.readState(), recall: null, level: 'L1' } as BodyCtx))) as ElanObservation;
  if (obs1.kpi === null || obs1.kpi >= 0.5) {
    return fail('seeded breach did not move re_success_ratio below 0.5', JSON.stringify({ kpi: obs1.kpi }));
  }
  const initialChoices = [...(obs1.elan?.choices ?? []), ...(obs1.elan?.organChoices ?? [])];
  if (!initialChoices.some((c) => c.action === 'diagnose')) {
    return fail('re_success_ratio breach did not expose diagnose in choice table', JSON.stringify(obs1.elan));
  }

  // 2) Drive ticks through self-check window so Elan brain evaluates the breach and stops naming diagnose missing.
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

  // Run ticks m=0..4 (budgeted per tick) so all active REDs and 3 failed runs get diagnosed.
  for (let m = 0; m < 5; m++) await runTickAt(m);
  if (diagnoses.length < 18 || runVisits.length !== 3) {
    return fail('diagnose action did not write diagnosis cards and run visits', JSON.stringify({ diagnoses: diagnoses.length, runVisits }));
  }

  // Advance past selfCheck.afterMin with persistent <0.5 re_success_ratio -> brain runs on organChoices.
  const brainMin = 4 + def.elan.selfCheck.afterMin + 2;
  await runTickAt(brainMin);
  if (!brainSawDiagnose || missingLogged.some((m) => m.organ === 'diagnose') || brainReceipts.some((r) => Array.isArray(r.missing) && r.missing.length > 0)) {
    return fail('brain still named missing diagnose or did not see it in choices', JSON.stringify({ brainSawDiagnose, missingLogged, brainReceipts }));
  }

  // 3) Remaining PRs land GREEN -> KPI re_success_ratio recovers above 0.5.
  for (let pr = 56008; pr <= 56019; pr++) greens.set(pr, at(brainMin + 1));
  const recoveredReport = await runTickAt(brainMin + 2);
  if (recoveredReport.kpi === null || recoveredReport.kpi < 0.5) {
    return fail('re_success_ratio KPI did not recover after greens', JSON.stringify({ kpi: recoveredReport.kpi }));
  }

  // 4) Edge E1: Breach recurs later (all recurring REDs already diagnosed once) -> `diagnose` stays pinned in table.
  const recurMin = brainMin + 20;
  const recurRed = makeReds(56101, 6, at(recurMin - 90));
  for (const g of recurRed) {
    diagnoses.push({ id: `red:${g.id}`, at: new Date(at(recurMin - 5)).toISOString(), subject: `red:${g.id}`, cls: 'tsc-error', kind: 'content', rx: 'repair' });
  }
  reds = [...reds, ...recurRed];
  const obsRecur = (await withPolicies(def.policies ?? {}, async () =>
    await body.observe({ now: new Date(at(recurMin)), card: def.card, state: memory.readState(), recall: null, level: 'L1' } as BodyCtx))) as ElanObservation;
  const recurTable = [...(obsRecur.elan?.choices ?? []), ...(obsRecur.elan?.organChoices ?? [])];
  if (!recurTable.some((c) => c.action === 'diagnose')) {
    return fail('edge E1 recurrence dropped diagnose from choice table', JSON.stringify(obsRecur.elan));
  }

  // 5) Failure path · config/read error injected -> failure recorded, KPI never marked true
  const readErrRoot = join(root, 'read-err');
  mkdirSync(readErrRoot, { recursive: true });
  const readErrMem = fileAgentMemory(readErrRoot, card.id, card.supervisor);
  const readErrBody = createBody({ stateRoot: readErrRoot, card: def.card }, {
    ...deps,
    redGates: () => { throw new Error('simulated config/evidence read error'); },
  });
  const obsReadErr = await withPolicies(def.policies ?? {}, async () =>
    await readErrBody.observe({ now: new Date(at(recurMin + 1)), card: def.card, state: readErrMem.readState(), recall: null, level: 'L1' } as BodyCtx));
  if (obsReadErr.kpi !== null || !obsReadErr.unreadable || !obsReadErr.facts.some((f) => f.includes('읽기 실패'))) {
    return fail('read failure injection did not record unreadable failure', JSON.stringify(obsReadErr));
  }

  // 6) Failure path · diagnosis card write failure injected -> failed action recorded, zero partial diagnosis row
  const writeErrRoot = join(root, 'write-err');
  mkdirSync(writeErrRoot, { recursive: true });
  const writeErrMem = fileAgentMemory(writeErrRoot, card.id, card.supervisor);
  const writeErrDiags: DiagnosisRow[] = [];
  const writeErrBody = createBody({ stateRoot: writeErrRoot, card: def.card }, {
    ...deps,
    redGates: () => makeReds(56200, 1, at(recurMin - 90)),
    greens: () => new Map(),
    failedRuns: () => [],
    diagnoses: () => writeErrDiags,
    writeDiagnosis: () => { throw new Error('simulated diagnosis card write failure'); },
  });
  const writeErrReport = await withPolicies(def.policies ?? {}, () =>
    tickAgent(def.card, writeErrBody, { ...ports, memory: writeErrMem }, new Date(at(recurMin + 2)), {
      ...(def.policies ? { policies: def.policies } : {}),
    }));
  if (writeErrDiags.length !== 0 || writeErrReport.acted.some((a) => a.startsWith('diagnose:')) || !writeErrReport.failed.some((f) => f.startsWith('diagnose:'))) {
    return fail('diagnosis write failure did not record failed action without phantom diagnosis', JSON.stringify({ writeErrReport, writeErrDiags }));
  }

  // 7) Edge path · empty KPI input (0 reds/runs & null evidence) -> clean execution result recorded
  const emptyRoot = join(root, 'empty-kpi');
  mkdirSync(emptyRoot, { recursive: true });
  const emptyMem = fileAgentMemory(emptyRoot, card.id, card.supervisor);
  const emptyBody = createBody({ stateRoot: emptyRoot, card: def.card }, {
    ...deps,
    redGates: () => [],
    greens: () => new Map(),
    failedRuns: () => [],
  });
  const emptyReport = await withPolicies(def.policies ?? {}, () =>
    tickAgent(def.card, emptyBody, { ...ports, memory: emptyMem }, new Date(at(recurMin + 3)), {
      ...(def.policies ? { policies: def.policies } : {}),
    }));
  if (emptyReport.kpi !== 1 || emptyReport.kpiOk !== true) {
    return fail('empty KPI input did not record clean execution result', JSON.stringify(emptyReport));
  }

  return {
    seed,
    engine,
    initialKpi: obs1.kpi,
    recoveredKpi: recoveredReport.kpi,
    diagnosesWritten: diagnoses.length,
    runVisits: runVisits.length,
    missingOrgans: missingLogged.filter((m) => m.organ === 'diagnose').length,
    brainSawDiagnose,
    readErrRecorded: true,
    writeErrRecorded: true,
    emptyKpiRecorded: true,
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
  ctx.recorder.event('goal-elan-gap-run-doctor-774b88d0ba18060f-proof', { engine: ctx.engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-GAP-RUN-DOCTOR-774B88D0BA18060F-PROOF',
    title: 'run-doctor exposes diagnose in choice table during re_success_ratio breach and stops naming it missing',
    run,
  },
];
