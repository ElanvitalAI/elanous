import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, runConductorNode, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

interface JudgementRow {
  readonly schema: number;
  readonly hour: string;
  readonly at: string;
  readonly run: string;
  readonly judge: string;
  readonly claudeUsed: boolean;
  readonly summary: { readonly met: number; readonly notMet: number; readonly notMeasured: number };
  readonly milestones: readonly {
    readonly id: string;
    readonly measured: number | null;
    readonly status: 'met' | 'not met' | 'not measured';
    readonly nextAction: string;
  }[];
}

function readJsonl<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

function makePorts(throughputFn: () => { lands: number | null; target: number | null }): ConductorPorts {
  return {
    boards: () => [],
    boardList: () => [],
    boardSet: () => false,
    throughput: throughputFn,
    brain: async () => null,
    hosts: () => [],
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => { throw new Error('unexpected launch'); },
    readBatch: () => null,
    pregateStart: () => ({ ok: false, detail: 'unused' }),
    pregatePoll: () => null,
    prView: () => null,
    prReady: () => false,
    mail: () => true,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({
    ok: false,
    reason,
    diff: JSON.stringify(data),
  });

  const root = join(ctx.universeRoot, 'fleet-milestone-judged');
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  const leadDir = join(root, 'loop-agents', 'fleet-lead');
  mkdirSync(dir, { recursive: true });
  mkdirSync(leadDir, { recursive: true });

  const policy = loadFleetConductorPolicy();
  const judgementsPath = join(dir, 'milestone-judgements.jsonl');
  const lastJudgementPath = join(dir, 'last-milestone-judgement.json');

  const seedHealthy = (now: Date) => {
    const t0 = new Date(now.getTime() - 10 * 60_000).toISOString();
    writeFileSync(join(dir, 'events.jsonl'), JSON.stringify({ ts: t0, kind: 'batch-harvested', batch: 'b1', envelopes: 4 }) + '\n');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      goals: {},
      batches: { b1: { id: 'b1', goals: ['G1', 'G2', 'G3', 'G4'] } },
      pregates: {
        p1: { at: t0, cell: 'G1', pr: 1, head: 'a'.repeat(40), status: 'pass' },
        p2: { at: t0, cell: 'G2', pr: 2, head: 'b'.repeat(40), status: 'pass' },
      },
    }));
    writeFileSync(join(leadDir, 'last-tick.json'), JSON.stringify({
      at: now.getTime(),
      fleet_goals_done_per_hour: 10,
      fleet_fail_ratio: 0.1,
    }));
  };

  // 1. Hour 10:05Z — all milestones met, recorded once without Claude.
  const h10 = new Date('2026-12-23T10:05:00.000Z');
  seedHealthy(h10);
  const d10: ConductorDeps = {
    dir,
    now: h10,
    runId: 'run-1005',
    policy,
    ports: makePorts(() => ({ lands: 55, target: 50 })),
  };
  await runConductorNode('report', d10);

  if (!existsSync(judgementsPath) || !existsSync(lastJudgementPath)) {
    return fail('missing-judgement-output', { judgementsPath: existsSync(judgementsPath), lastJudgementPath: existsSync(lastJudgementPath) });
  }
  const rows10 = readJsonl<JudgementRow>(judgementsPath);
  if (rows10.length !== 1) return fail('expected-1-row-for-h10', rows10);
  const j10 = rows10[0]!;
  if (j10.hour !== '2026-12-23T10' || j10.judge !== 'fleet-conductor' || j10.claudeUsed !== false) {
    return fail('invalid-judge-metadata', j10);
  }
  if (j10.summary.met !== j10.milestones.length || j10.summary.notMet !== 0 || j10.summary.notMeasured !== 0) {
    return fail('expected-all-met', j10);
  }
  if (j10.milestones.some((m) => m.status !== 'met' || !m.nextAction)) {
    return fail('milestone-item-not-met-or-missing-action', j10.milestones);
  }

  // 2. Same hour 10:37Z — must NOT record a second judgement for the same hour.
  const h10b = new Date('2026-12-23T10:37:00.000Z');
  await runConductorNode('report', { ...d10, now: h10b, runId: 'run-1037' });
  const rows10b = readJsonl<JudgementRow>(judgementsPath);
  if (rows10b.length !== 1) return fail('duplicate-judgement-same-hour', rows10b);

  // 3. Hour 11:05Z — concurrent calls in the same new hour produce exactly one new judgement.
  const h11 = new Date('2026-12-23T11:05:00.000Z');
  seedHealthy(h11);
  await Promise.all([
    runConductorNode('report', { ...d10, now: h11, runId: 'run-1105-a' }),
    runConductorNode('report', { ...d10, now: h11, runId: 'run-1105-b' }),
  ]);
  const rows11 = readJsonl<JudgementRow>(judgementsPath);
  if (rows11.length !== 2 || rows11[1]!.hour !== '2026-12-23T11') {
    return fail('concurrent-hour-dedup-failed', rows11);
  }

  // 4. Hour 12:37Z — measurements below target -> 'not met' with concrete nextAction.
  const h12 = new Date('2026-12-23T12:37:00.000Z');
  const t12 = new Date(h12.getTime() - 10 * 60_000).toISOString();
  writeFileSync(join(dir, 'events.jsonl'), JSON.stringify({ ts: t12, kind: 'batch-harvested', batch: 'b2', envelopes: 10 }) + '\n');
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  writeFileSync(join(leadDir, 'last-tick.json'), JSON.stringify({
    at: h12.getTime(),
    fleet_goals_done_per_hour: 1,
    fleet_fail_ratio: 0.8,
  }));
  await runConductorNode('report', {
    dir,
    now: h12,
    runId: 'run-1237',
    policy,
    ports: makePorts(() => ({ lands: 5, target: 50 })),
  });
  const rows12 = readJsonl<JudgementRow>(judgementsPath);
  const j12 = rows12.at(-1);
  if (rows12.length !== 3 || !j12 || j12.summary.notMet === 0) {
    return fail('expected-not-met', rows12);
  }
  // C1: each independently supplied below-target measurement must be recorded as not met.
  for (const [id, measured] of [
    ['goals_to_pr_ratio', 0],
    ['fleet_goals_done_per_hour', 1],
    ['fleet_fail_ratio', 0.8],
    ['lands_per_hour', 5],
  ] as const) {
    const matches = j12.milestones.filter((m) => m.id === id);
    const item = matches[0];
    if (matches.length !== 1 || item?.measured !== measured || item.status !== 'not met' || !item.nextAction) {
      const reason = `C1 ${id} expected one measurement ${measured} with status not met and a next action, observed ${JSON.stringify(matches)}.`;
      return { ok: false, reason, diff: reason };
    }
  }
  if (j12.milestones.some((m) => m.status === 'not met' && !m.nextAction)) {
    return fail('not-met-missing-next-action', j12.milestones);
  }

  // 5. Hour 13:37Z — unreadable / missing measurements -> 'not measured' (never 0 or 'met').
  const h13 = new Date('2026-12-23T13:37:00.000Z');
  rmSync(join(dir, 'events.jsonl'), { force: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  writeFileSync(join(leadDir, 'last-tick.json'), '{broken-json');
  await runConductorNode('report', {
    dir,
    now: h13,
    runId: 'run-1337',
    policy,
    ports: makePorts(() => { throw new Error('throughput read failed'); }),
  });
  const rows13 = readJsonl<JudgementRow>(judgementsPath);
  const j13 = rows13.at(-1);
  if (rows13.length !== 4 || !j13 || j13.summary.notMeasured !== j13.milestones.length) {
    return fail('expected-all-not-measured', rows13);
  }
  if (j13.milestones.some((m) => m.status !== 'not measured' || m.measured !== null || !m.nextAction)) {
    return fail('unreadable-became-number-or-met', j13.milestones);
  }
  // E1: an omitted unreadable measurement is not a recorded "not measured" verdict.
  for (const id of ['goals_to_pr_ratio', 'fleet_goals_done_per_hour', 'fleet_fail_ratio', 'lands_per_hour']) {
    const matches = j13.milestones.filter((m) => m.id === id);
    if (matches.length !== 1 || matches[0]?.measured !== null || matches[0]?.status !== 'not measured' || !matches[0]?.nextAction) {
      const reason = `E1 ${id} expected one unreadable measurement recorded as not measured with a next action, observed ${JSON.stringify(matches)}.`;
      return { ok: false, reason, diff: reason };
    }
  }

  // 6. Valid harvest events cannot make an unreadable ledger's PR count zero.
  const h14 = new Date('2026-12-23T14:05:00.000Z');
  seedHealthy(h14);
  writeFileSync(join(dir, 'ledger.json'), '{broken-json');
  await runConductorNode('report', { ...d10, now: h14, runId: 'run-1405' });
  const rows14 = readJsonl<JudgementRow>(judgementsPath);
  const j14 = rows14.at(-1);
  const yieldMilestone = j14?.milestones.find((m) => m.id === 'goals_to_pr_ratio');
  if (rows14.length !== 5 || !yieldMilestone || yieldMilestone.status !== 'not measured' || yieldMilestone.measured !== null) {
    return fail('corrupt-ledger-yield-must-be-unmeasured', j14);
  }
  if (j14!.milestones.filter((m) => m.id !== 'goals_to_pr_ratio').some((m) => m.status !== 'met')) {
    return fail('corrupt-ledger-must-not-hide-independent-measurements', j14);
  }
  const report14 = JSON.parse(readFileSync(join(dir, 'last.json'), 'utf8')) as Record<string, unknown>;
  if (report14.goals !== null || report14.batches !== null || report14.pregates !== null) {
    return fail('corrupt-ledger-report-counts-must-be-unknown', report14);
  }

  // 7. A missing ledger with surviving harvest events is also a failed read.
  const h15 = new Date('2026-12-23T15:05:00.000Z');
  seedHealthy(h15);
  rmSync(join(dir, 'ledger.json'), { force: true });
  await runConductorNode('report', { ...d10, now: h15, runId: 'run-1505' });
  const rows15 = readJsonl<JudgementRow>(judgementsPath);
  const j15 = rows15.at(-1);
  const lostYield = j15?.milestones.find((m) => m.id === 'goals_to_pr_ratio');
  if (rows15.length !== 6 || !lostYield || lostYield.status !== 'not measured' || lostYield.measured !== null) {
    return fail('missing-ledger-yield-must-be-unmeasured', j15);
  }

  ctx.recorder.event('fleet-milestone-judged', {
    hours: rows15.map((r) => r.hour),
    h10: j10.summary,
    h12: j12.summary,
    h13: j13.summary,
    h14: j14!.summary,
    h15: j15!.summary,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'FLEET-MILESTONE-JUDGED-BY-CONDUCTOR',
  title: 'Fleet conductor judges fleet milestones itself each hour without Claude',
  run,
}];
