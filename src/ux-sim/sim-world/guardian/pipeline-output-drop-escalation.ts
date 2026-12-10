// PIPELINE-OUTPUT-DROP-ESCALATION — pipeline output drops or supervising loop tick stalls trigger
// guardian/COS suspicion within 10 min, verify >=3 hypotheses, record COS+GUARDIAN joint capacity
// execution in capacity/joint.jsonl, recover lands/h, and record read/write failure paths.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  dueOutcomes,
  hypothesesFor,
  parseWorldRowsPolicy,
  runSuspect,
  worldRows,
  type HostView,
  type WorldInput,
  type WorldRowsPolicy,
} from '../../../kit/res-organs/world-rows.js';
import {
  appendAct,
  capacityJointPath,
  judgeActs,
  liveWorldInput,
  readActs,
  worldActionsPath,
  worldRowsPolicyPath,
} from '../../../kit/res-organs/world-rows-live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function baselineWorld(nowMs: number, agoMin = 2): WorldInput {
  const ago = (m: number): string => new Date(nowMs - m * 60_000).toISOString();
  const later = (m: number): string => new Date(nowMs + m * 60_000).toISOString();
  const h = (host: string, patch: Partial<HostView> = {}): HostView => ({
    host,
    spot: false,
    hq: false,
    state: 'active',
    health: 'ready',
    lastSeenAt: ago(1),
    probed: true,
    leaseState: null,
    load1: 2,
    ncpu: 8,
    onboard: null,
    ...patch,
  });
  return {
    desk: { at: ago(agoMin), lanes: [{ lane: 'test-run', queued: 1, room: 4, running: 1 }], asks: [] },
    spotGraph: { lastAt: ago(5), deferred: null },
    hosts: [
      h('hq-1', { hq: true, load1: 4, ncpu: 10 }),
      h('gate-1'),
      h('spot-a', { spot: true, onboard: { at: ago(30), ok: true, failed: [] } }),
    ],
    accounts: {
      usageAt: ago(2),
      usage: [{ provider: 'codex', account: 'acct-b', usedPct: 22 }],
      leases: [{ host: 'gate-1', provider: 'codex', account: 'acct-b', expiresAt: later(600) }],
    },
    clamps: [],
    registryDrift: 0,
    nowMs,
    pipeline: { at: ago(10), measures: { lands_60m: 28, pregate_greens_30m: 9, review_results_30m: 4 } },
    ticks: [
      { graph: 'train-manager-agent', lastDoneAt: ago(3), lastStatus: 'done', lastError: null },
      { graph: 'judge-butler', lastDoneAt: ago(4), lastStatus: 'done', lastError: null },
      { graph: 'pipeline-check', lastDoneAt: ago(5), lastStatus: 'done', lastError: null },
      { graph: 'guardian-spot-workers', lastDoneAt: ago(4), lastStatus: 'done', lastError: null },
      { graph: 'dsp-agent', lastDoneAt: ago(4), lastStatus: 'done', lastError: null },
    ],
    bodies: { sweptAt: ago(10), kinds: { run: { live: 4, zombie: 0, unregistered: 0, noOwner: 0 } } },
    worktrees: { total: 40, byRoot: { 'seats/synth': 10 } },
  };
}

function runSeed(root: string, seed: number, engine: string, policy: WorldRowsPolicy): Record<string, unknown> | SimWorldScenarioOutcome {
  mkdirSync(root, { recursive: true });
  const t0 = Date.parse('2026-12-09T06:00:00Z') + seed * 60_000;
  const detectDelayMin = 1 + (seed % 5); // <= 5 min (well under 10 min SLA)
  const ago = (m: number): string => new Date(t0 - m * 60_000).toISOString();

  // 1) Calm world baseline has 0 suspicion choices and 0 incidents.
  const calm = worldRows(baselineWorld(t0), policy);
  if (calm.choices.length !== 0 || calm.incidents.length !== 0) {
    return fail('calm world not clean', JSON.stringify({ seed, engine, calm }));
  }

  // 2) Inject train-manager tick stall (71m) -> within <=10m guardian raises suspect tick:train-manager-agent.
  const tDetect = t0 + detectDelayMin * 60_000;
  const detectBase = baselineWorld(tDetect);
  const stalledTicks = Array.isArray(detectBase.ticks)
    ? detectBase.ticks.map((t) =>
      t.graph === 'train-manager-agent'
        ? { graph: 'train-manager-agent', lastDoneAt: ago(71 - detectDelayMin), lastStatus: 'retry-wait', lastError: 'deferred: run_concurrency.hq_max=12 reached' }
        : t)
    : [];
  const stalledInput: WorldInput = {
    ...detectBase,
    ticks: stalledTicks,
  };
  const stalledTable = worldRows(stalledInput, policy);
  const tickChoice = stalledTable.choices.find((c) => c.action === 'suspect' && c.target === 'tick:train-manager-agent');
  if (!tickChoice) {
    return fail('train-manager tick stall missed suspicion choice', JSON.stringify({ seed, engine, choices: stalledTable.choices }));
  }

  // Verify >= 3 hypotheses, execute remediation via COS/RUN-DOCTOR, record joint capacity ledger.
  const hyps = hypothesesFor(policy, 'tick:train-manager-agent');
  if (!hyps || hyps.hypotheses.length < 3) {
    return fail('tick suspicion missing >=3 hypotheses', JSON.stringify({ seed, engine, hyps }));
  }
  const executedCalls: string[] = [];
  const suspectOut = runSuspect(
    hyps.hypotheses,
    { target: 'tick:train-manager-agent', graph: 'train-manager-agent', owner: hyps.owner },
    policy.forbidArgv,
    (argv) => {
      executedCalls.push(argv.join(' '));
      return { status: 0, out: '{"error":"deferred: run_concurrency.hq_max=12 reached","status":"running"}' };
    },
    policy.pipeline.verifyTimeoutSec,
    policy.pipeline.unconfirmed,
  );
  if (suspectOut.confirmed.length < 2 || !executedCalls.some((c) => c.includes('--to COS'))) {
    return fail('suspect failed to confirm hypotheses and notify COS', JSON.stringify({ seed, engine, suspectOut, executedCalls }));
  }

  const stateOk = join(root, 'state-ok');
  mkdirSync(stateOk, { recursive: true });
  const actAt = new Date(tDetect).toISOString();
  const actRes = appendAct(stateOk, {
    at: actAt,
    action: 'suspect',
    target: 'tick:train-manager-agent',
    ok: true,
    line: `${suspectOut.line} (elapsed ${detectDelayMin}m)`,
    via: engine === 'graph' ? 'auto' : 'brain',
  });
  if (!actRes.jointOk) return fail('joint capacity ledger append failed unexpectedly', JSON.stringify(actRes));

  // 3) Stage output drop (9/h), zero output (0/h), and simultaneous stall + drop -> each stage flagged.
  const dropTable = worldRows({ ...baselineWorld(tDetect), pipeline: { at: ago(5), measures: { lands_60m: 9, pregate_greens_30m: 9, review_results_30m: 4 } } }, policy);
  if (!dropTable.choices.some((c) => c.action === 'suspect' && c.target === 'pipeline:lands_60m')) {
    return fail('lands_60m drop not suspected', JSON.stringify(dropTable.choices));
  }
  const zeroAndStall = worldRows({
    ...stalledInput,
    pipeline: { at: ago(5), measures: { lands_60m: 0, pregate_greens_30m: 0, review_results_30m: 0 } },
  }, policy);
  const targets = new Set(zeroAndStall.choices.filter((c) => c.action === 'suspect').map((c) => c.target));
  for (const expectedTarget of ['pipeline:lands_60m', 'pipeline:pregate_greens_30m', 'pipeline:review_results_30m', 'tick:train-manager-agent']) {
    if (!targets.has(expectedTarget)) {
      return fail('simultaneous drops missed target suspicion', JSON.stringify({ expectedTarget, targets: [...targets] }));
    }
  }

  // 4) Recovery: restarted tick is fresh & lands_60m recovers >= 25/h -> judgeActs logs healed in joint.jsonl.
  const tHeal = tDetect + policy.outcomeAfterMin * 60_000;
  const healedTable = worldRows({
    ...baselineWorld(tHeal),
    pipeline: { at: new Date(tHeal - 2 * 60_000).toISOString(), measures: { lands_60m: 26, pregate_greens_30m: 10, review_results_30m: 4 } },
  }, policy);
  if (healedTable.choices.some((c) => c.action === 'suspect')) {
    return fail('healed world still offering suspect choices', JSON.stringify(healedTable.choices));
  }
  const stillOffered = (action: string, target: string) =>
    healedTable.choices.some((c) => c.action === action && c.target === target);
  const outcomes = judgeActs(stateOk, stillOffered, tHeal, policy.outcomeAfterMin);
  if (outcomes.length !== 1 || outcomes[0]!.outcome !== 'healed') {
    return fail('judgeActs did not record healed outcome', JSON.stringify(outcomes));
  }
  const jointLines = readFileSync(capacityJointPath(stateOk), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { outcome?: string; role?: string; by?: string });
  if (jointLines.length !== 2 || jointLines[0]!.by !== 'GUARDIAN' || jointLines[0]!.role !== 'supply' || jointLines[1]!.outcome !== 'healed') {
    return fail('COS+GUARDIAN joint ledger missing supply/healed rows', JSON.stringify(jointLines));
  }

  // 5) Failure path A: observation read failure (missing/corrupt pipeline-check/last.json) -> unobservable incident recorded.
  const failReadRoot = join(root, 'state-read-fail');
  mkdirSync(join(failReadRoot, 'pipeline-check'), { recursive: true });
  writeFileSync(join(failReadRoot, 'pipeline-check', 'last.json'), '{not-json');
  const readFailInput = liveWorldInput({
    stateRoot: failReadRoot,
    resRoot: null,
    nowMs: tDetect,
    hostLoadMax: policy.hqLoadPerCpuMax,
    registryDrift: 0,
    tickGraphs: [],
    hosts: { probes: [], leases: [] },
    usage: null,
  });
  const readFailTable = worldRows({
    ...baselineWorld(tDetect),
    pipeline: readFailInput.pipeline,
  }, policy);
  if (!readFailTable.incidents.some((inc) => inc.startsWith('pipeline-unobservable:'))) {
    return fail('pipeline observation read failure did not record incident', JSON.stringify(readFailTable.incidents));
  }

  // 6) Failure path B: joint ledger write failure injected -> appendAct records jointError in world-actions.jsonl.
  const failWriteRoot = join(root, 'state-write-fail');
  mkdirSync(failWriteRoot, { recursive: true });
  writeFileSync(join(failWriteRoot, 'capacity'), 'blocking-file');
  const writeFailRes = appendAct(failWriteRoot, {
    at: actAt,
    action: 'suspect',
    target: 'pipeline:lands_60m',
    ok: true,
    line: 'joint write failure probe',
    via: 'auto',
  });
  const storedActions = readActs(failWriteRoot).acts;
  const recordedRaw = readFileSync(worldActionsPath(failWriteRoot), 'utf8');
  if (writeFailRes.jointOk !== false || !writeFailRes.jointError || storedActions.length !== 1 || !recordedRaw.includes('"jointOk":false')) {
    return fail('joint ledger write failure not recorded', JSON.stringify({ writeFailRes, storedActions, recordedRaw }));
  }

  // Verify dueOutcomes stays deterministic as well.
  const dueCheck = dueOutcomes([{ at: actAt, action: 'suspect', target: 'tick:train-manager-agent', ok: true, line: '', via: 'auto' }], new Set(), stillOffered, tHeal, policy.outcomeAfterMin);
  if (dueCheck[0]?.outcome !== 'healed') {
    return fail('dueOutcomes check failed', JSON.stringify(dueCheck));
  }

  return {
    seed,
    engine,
    detectDelayMin,
    confirmed: suspectOut.confirmed.length,
    simultaneousTargets: targets.size,
    jointRows: jointLines.length,
    readFailIncident: 'pipeline-unobservable',
    writeFailRecorded: true,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const parsed = parseWorldRowsPolicy(readFileSync(worldRowsPolicyPath(), 'utf8'), { hq: ctx.universeRoot });
  if (!parsed.policy) {
    return fail('failed to parse shipped guardian-world-rows.yaml', parsed.errors.join(' | '));
  }
  const rows: Record<string, unknown>[] = [];
  for (let k = 0; k < 5; k++) {
    const seed = ctx.seed + k;
    const dir = join(ctx.universeRoot, `s${seed}-${ctx.engine}`);
    rmSync(dir, { recursive: true, force: true });
    const out = runSeed(dir, seed, ctx.engine, parsed.policy);
    if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
    rows.push(out as Record<string, unknown>);
  }
  ctx.recorder.event('pipeline-output-drop-escalation', { engine: ctx.engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PIPELINE-OUTPUT-DROP-ESCALATION',
    title: 'pipeline output drop triggers guardian/COS suspicion, hypothesis verification, joint capacity act, and recovery within 10m',
    run,
  },
];
