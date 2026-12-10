// GOAL-ELAN-GAP-JUDGE-BUTLER-713B47757366176C-PROOF — replays the live 2x breach:
// "84분 동안 행동 0(acted-0)이고 관측 및 고를 수 있는 것이 비어 있어 review_waiting=13 등 완료 조건을 채운
// 노랑 칸 초록 서명과 주인 없는 HOLD 처리를 수행할 기관(행동)이 없음"
// Drives REAL lintAgentDir('judge-butler') + runListedElan + judgeButlerTickWith across 5 seeds × both engines.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ButlerPorts, ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { butlerHome, fileMemory } from '../../../judge-butler/memory.js';
import type { PrCellBinding } from '../../../land-graph/cell-link.js';
import { runListedElan, scaleOrganRun, writeScaleOrganFile } from '../../../kit/elan-resident/declared.js';
import type { ElanContractFile, ElanOrganDeps, MissingOrganRow } from '../../../kit/elan-resident/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const MINUTE_MS = 60_000; // test clock unit — one minute in ms
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const hexHead = (seed: number, pr: number): string => `${seed.toString(16).padStart(4, '0')}${pr.toString(16).padStart(4, '0')}`.repeat(5);
const declares = (id: string): PrCellBinding => ({ declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] });

function seedTickState(home: string, atIso: string, greensLastHour: number): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: atIso, kpi: { greensLastHour, judgeQueueMedianWaitMin: 22 } }));
  writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ at: atIso, successRatio: 0.9 }));
  writeScaleOrganFile(home, scaleOrganRun({ at: atIso, executed: 2, signed: 0, failed: 2, queued: 13, receipts: [], causesTop: 2 }));
}

async function runSeed(root: string, seed: number, engine: string): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  const jb = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), {
    triggersDir: join(REPO, 'graphs', 'triggers'),
  });
  const compiled = jb.compiled;
  const spec = compiled?.elan;
  if (!jb.ok || !compiled || !spec?.contract) {
    return fail('judge-butler agent.yaml invalid', JSON.stringify(jb.errors));
  }
  const actionIds = compiled.actions.map(a => a.id);
  if (!actionIds.includes('yellow-green-sign') || !(spec.contract.organs.greens_per_hour ?? []).includes('yellow-green-sign')) {
    return fail('judge-butler missing yellow-green-sign declaration', JSON.stringify({ actionIds, organs: spec.contract.organs }));
  }

  const stateRoot = join(root, 'state');
  const home = join(stateRoot, 'loop-agents', 'judge-butler');
  const t0 = Date.parse('2026-12-09T12:00:00.000Z') + seed * MINUTE_MS;
  const at84 = new Date(t0 + 84 * MINUTE_MS);
  const at86 = new Date(t0 + 86 * MINUTE_MS);

  const contracts: ElanContractFile[] = [];
  const missingRows: MissingOrganRow[] = [];
  const brainPrompts: Array<{ sys: string; user: string; reply: string }> = [];
  const receipts: Array<Record<string, unknown>> = [];

  const deps: ElanOrganDeps = {
    agentId: 'judge-butler',
    existence: `${compiled.soul.purpose}\n목표: ${compiled.goal}`,
    brain: () => ({
      model: 'synth-brain',
      async complete(sys, user) {
        const obsEmpty = /## 관측\n\(없음\)|## 관측\n\s*\n## /u.test(user);
        const choice = /^- yellow-green-sign (\S+)/mu.exec(user);
        const reply = obsEmpty || !choice
          ? JSON.stringify({
            picks: [],
            missing: [{ organ: 'yellow-green-sign', why: '관측 또는 고를 수 있는 것 표가 비어 있어 yellow-green-sign 없음' }],
          })
          : JSON.stringify({
            picks: [{ action: 'yellow-green-sign', target: choice[1]!, why: '완료 조건을 채운 노랑 칸 초록 서명 및 주인 없는 HOLD 처리' }],
            missing: [],
          });
        brainPrompts.push({ sys, user, reply });
        return { text: reply, model: 'synth-brain' };
      },
    }),
    receipt: row => { receipts.push(row); },
    contract: {
      write: f => { contracts.push(f); },
      missing: row => { missingRows.push(row); },
    },
    build: () => null,
  };

  // Tick 1 (t0): initial greens_per_hour=2 (< 10), start acted-0 clock
  seedTickState(home, new Date(t0).toISOString(), 2);
  await runListedElan({
    agentId: 'judge-butler',
    address: 'JUDGE-BUTLER',
    supervisor: 'OP',
    stateRoot,
    home,
    now: new Date(t0),
    spec,
    kpis: compiled.kpis,
    actions: actionIds,
    ran: [{ node: 'tick', outcome: 'ok', text: 'judge-butler live · signed 0 · not signed 13 · queue butler 0·evidence 13' }],
    maxAgeMin: compiled.policies.elan_kpi_max_age_min ?? 60,
    deps,
  });

  // Tick 2 (t0 + 84m): replay exact 84-minute acted-0 breach + review_waiting=13 observation
  seedTickState(home, at84.toISOString(), 2);
  const res2 = await runListedElan({
    agentId: 'judge-butler',
    address: 'JUDGE-BUTLER',
    supervisor: 'OP',
    stateRoot,
    home,
    now: at84,
    spec,
    kpis: compiled.kpis,
    actions: actionIds,
    ran: [{ node: 'tick', outcome: 'ok', text: 'judge-butler live · review_waiting=13 · ownerless HOLD=1 · signed 0' }],
    maxAgeMin: compiled.policies.elan_kpi_max_age_min ?? 60,
    deps,
  });
  if (!res2 || !res2.picks.includes('yellow-green-sign self')) {
    return fail('brain did not pick yellow-green-sign on 84m breach', JSON.stringify({ res2, brainPrompts }));
  }
  if (missingRows.some(r => r.organ === 'yellow-green-sign') || receipts.some(r => Array.isArray(r.missing) && r.missing.length > 0)) {
    return fail('brain still named yellow-green-sign as missing', JSON.stringify({ missingRows, receipts }));
  }

  // Tick 3 (t0 + 86m): real judgeButlerTickWith consumes yellow-green-sign pick, signs waiting yellow cell, updates KPI
  const cellId = `JB-GAP-${seed}`;
  const pr = 46000 + seed;
  const head = hexHead(seed, pr);
  const cells = new Map<string, CellIn>([[
    cellId,
    {
      id: cellId,
      title: cellId,
      status: 'yellow',
      owner: 'HAND-AGY-10',
      evidence: `#${pr} merged`,
      doneCriterion: 'focused tests pass on the landed head',
      updatedAt: new Date(t0).toISOString(),
      updatedBy: 'HAND-AGY-10',
    },
  ]]);
  const prFacts = new Map<number, PrFacts>([[
    pr,
    {
      pr,
      merged: true,
      landedHead: head,
      files: ['src/f.ts', 'src/f.test.ts'],
      securityFindings: [],
      binding: declares(cellId),
      receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 5, fail: 0 }, grade: 'L2', focusedExit: 0 },
    },
  ]]);
  let clockMs = at86.getTime();
  let expiredCalled = 0;
  const ports: ButlerPorts = {
    memory: fileMemory(stateRoot),
    merged: new Set([pr]),
    clockMs: () => clockMs,
    sign(id: string, evidence: string, expected: { status: string }, attribution: { decidedBy: string }) {
      const c = cells.get(id)!;
      if (c.status !== expected.status) throw new Error('cell status moved');
      cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
    },
    readCell: (id: string) => cells.get(id) ?? null,
    freshFacts: () => new Map(prFacts),
    decomposeCriterion: async (_id: string, text: string) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' as const }] }),
    judgeCriterion: async (input: { requirements: ReadonlyArray<{ id: string }>; evidence: ReadonlyArray<{ id: string }> }) => ({
      trusted: true,
      policyVersion: 'sim',
      requirements: input.requirements.map((q: { id: string }) => ({
        id: q.id,
        classification: 'must' as const,
        fulfilled: true,
        evidenceIds: [input.evidence[0]!.id],
        reason: 'seeded green receipt',
      })),
    }),
    expireHolds: () => { expiredCalled++; return ['HOLD-OWNERLESS']; },
    post: () => null,
    answerHand: () => null,
    escalateHand: () => null,
  } as unknown as ButlerPorts;

  const tickIo: JudgeButlerTickIo = {
    nowMs: () => clockMs,
    processStartMs: () => clockMs,
    early: () => ({ ...compiled.policies, sign_every_min: 10 }), // intentionally deferred unless yellow-green-sign overrides
    compiled: () => compiled,
    lock: () => ({ held: false, release() {} }) as never,
    liveContext: () => {
      const view: ButlerView = { now: new Date(clockMs), version: '0.4.11', cells: [...cells.values()], prFacts, holds: [], blocks: [], hands: [], signDeadlineMs: null };
      return { view, ports, inbox: null, store: null, stateRoot, close() {} } as never;
    },
    cards: () => undefined as never,
    voiceLlm: () => null,
    phaseBegin: () => null,
    recovery: () => null,
    smart: async () => null,
    inboxPass: (async () => null) as never,
    beat: () => {},
    liveWaitCells: async () => 0,
    journalRollup: async () => {},
    l0: () => 'OP',
  };

  await judgeButlerTickWith(tickIo)({ stateRoot });
  const savedTick = JSON.parse(readFileSync(join(butlerHome(stateRoot), 'last-tick.json'), 'utf8')) as {
    signed: string[];
    kpi: { greensLastHour: number };
  };
  if (!savedTick.signed.includes(cellId) || expiredCalled === 0) {
    return fail('judgeButlerTickWith did not sign cell or handle holds', JSON.stringify({ savedTick, expiredCalled }));
  }

  // Record the executed yellow-green-sign act in runListedElan and check greens_per_hour moved above before (2 → >=3 or 12)
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: at86.toISOString(), kpi: { greensLastHour: 2 + savedTick.signed.length } }));
  await runListedElan({
    agentId: 'judge-butler',
    address: 'JUDGE-BUTLER',
    supervisor: 'OP',
    stateRoot,
    home,
    now: at86,
    spec,
    kpis: compiled.kpis,
    actions: actionIds,
    ran: [{ node: 'tick', outcome: 'ok', text: `signed ${savedTick.signed.length}` }],
    acted: { 'yellow-green-sign:self': at86.toISOString() },
    maxAgeMin: compiled.policies.elan_kpi_max_age_min ?? 60,
    deps,
  });
  const latest = contracts.at(-1)!;
  if (!latest.records.some(r => r.kind === 'action' && r.kpi === 'greens_per_hour' && r.organ === 'yellow-green-sign')) {
    return fail('runListedElan did not record yellow-green-sign action', JSON.stringify(latest));
  }

  // Edge E1: when the breach recurs and the table omits yellow-green-sign, contract/missing pins it loudly (never silent)
  const missingE1: MissingOrganRow[] = [];
  await runListedElan({
    agentId: 'judge-butler',
    address: 'JUDGE-BUTLER',
    supervisor: 'OP',
    stateRoot: join(root, 'edge-state'),
    home: join(root, 'edge-state', 'loop-agents', 'judge-butler'),
    now: new Date(t0),
    spec,
    kpis: compiled.kpis,
    actions: actionIds.filter(id => id !== 'yellow-green-sign'),
    ran: [{ node: 'tick', outcome: 'ok', text: 'review_waiting=13' }],
    maxAgeMin: compiled.policies.elan_kpi_max_age_min ?? 60,
    deps: {
      ...deps,
      contract: {
        write: f => { contracts.push(f); },
        missing: r => { missingE1.push(r); },
      },
    },
  });
  seedTickState(join(root, 'edge-state', 'loop-agents', 'judge-butler'), at84.toISOString(), 2);
  await runListedElan({
    agentId: 'judge-butler',
    address: 'JUDGE-BUTLER',
    supervisor: 'OP',
    stateRoot: join(root, 'edge-state'),
    home: join(root, 'edge-state', 'loop-agents', 'judge-butler'),
    now: at84,
    spec,
    kpis: compiled.kpis,
    actions: actionIds.filter(id => id !== 'yellow-green-sign'),
    ran: [{ node: 'tick', outcome: 'ok', text: 'review_waiting=13' }],
    maxAgeMin: compiled.policies.elan_kpi_max_age_min ?? 60,
    deps: {
      ...deps,
      contract: {
        write: f => { contracts.push(f); },
        missing: r => { missingE1.push(r); },
      },
    },
  });
  if (!missingE1.some(r => r.organ === 'yellow-green-sign')) {
    return fail('Edge E1 omitted yellow-green-sign was not pinned as missing', JSON.stringify(missingE1));
  }

  return {
    seed,
    engine,
    missingYellowSign: missingRows.filter(r => r.organ === 'yellow-green-sign').length,
    greensBefore: 2,
    greensAfter: 2 + savedTick.signed.length,
    signedCount: savedTick.signed.length,
    e1PinnedMissing: true,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Record<string, unknown>[] = [];
  for (let k = 0; k < 5; k++) {
    const seed = ctx.seed + k;
    const dir = join(ctx.universeRoot, `s${seed}-${ctx.engine}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const out = await runSeed(dir, seed, ctx.engine);
    if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
    rows.push(out as Record<string, unknown>);
  }
  ctx.recorder.event('goal-elan-gap-judge-butler-713b47757366176c-proof', { engine: ctx.engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ELAN-GAP-JUDGE-BUTLER-713B47757366176C-PROOF',
    title: 'judge-butler exposes yellow-green-sign in Elan choices during 84m acted-0 breach and moves greens_per_hour',
    run,
  },
];
