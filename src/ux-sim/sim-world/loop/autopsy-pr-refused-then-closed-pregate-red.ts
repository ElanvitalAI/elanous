import { mkdirSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { createBody, classifyDeath, liveDeps, type AutopsyRow } from '../../../loop-agent/bodies/autopsy.js';
import type { LedgerRow } from '../../../land-graph/land-graph.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import { readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const card = readGraphBody('autopsy-agent').card;
  const now = new Date('2026-12-11T00:00:00Z');
  const head = String(ctx.seed).padStart(40, '0');
  const otherPr = Number(`${ctx.seed}2`);
  const oldRepairPr = Number(`${ctx.seed}3`);
  const lateRepairPr = Number(`${ctx.seed}4`);
  const refusal: LedgerRow = { at: now.toISOString(), pr: ctx.seed, head, mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: merge-main=1' };
  const state = join(ctx.universeRoot, 'state');
  const bin = join(ctx.universeRoot, 'bin');
  mkdirSync(join(state, 'land-graph'), { recursive: true });
  mkdirSync(join(state, 'run-ledger'), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(state, 'land-graph', 'ledger.jsonl'), [refusal, { ...refusal, pr: otherPr, why: 'pregate RED: changed-tsc=1' }, { ...refusal, pr: oldRepairPr }, { ...refusal, event: 'refused', pr: lateRepairPr, at: '2026-12-10T22:00:00Z' }].map(row => JSON.stringify(row)).join('\n') + '\n');
  writeFileSync(join(state, 'land-graph', 'repair-lane.jsonl'), [
    { at: now.toISOString(), pr: ctx.seed, head, result: 'repaired', why: 'fixture' },
    { at: '2026-12-10T00:00:00Z', pr: oldRepairPr, head, result: 'repaired', why: 'fixture' },
    { at: now.toISOString(), pr: lateRepairPr, head, result: 'repaired', why: 'fixture' },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  const closedPrs = [ctx.seed, otherPr, oldRepairPr, lateRepairPr].map(number => ({ number, closedAt: number === lateRepairPr ? '2026-12-10T23:00:00Z' : now.toISOString(), mergedAt: null, title: '', body: '', comments: [] }));
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bun\nprocess.stdout.write(${JSON.stringify(JSON.stringify(closedPrs))});\n`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  const oldRepo = process.env.GH_REPO;
  let deaths: ReturnType<ReturnType<typeof liveDeps>['deaths']>['deaths'];
  try {
    process.env.PATH = `${bin}${delimiter}${oldPath ?? ''}`;
    process.env.GH_REPO = 'simulation/test';
    deaths = await withPolicies(card.policies, async () => liveDeps(state).deaths(now).deaths);
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    if (oldRepo === undefined) delete process.env.GH_REPO; else process.env.GH_REPO = oldRepo;
  }
  const repairedDeath = deaths.find(d => d.id === `pr:${ctx.seed}`);
  const unresolvedDeath = deaths.find(d => d.id === `pr:${otherPr}`);
  const oldRepairDeath = deaths.find(d => d.id === `pr:${oldRepairPr}`);
  const lateRepairDeath = deaths.find(d => d.id === `pr:${lateRepairPr}`);
  if (!repairedDeath || !unresolvedDeath || !oldRepairDeath || !lateRepairDeath) return { ok: false, reason: 'closed PR events missing', diff: JSON.stringify(deaths) };
  const afterRepair = classifyDeath(repairedDeath);
  const withoutRepair = classifyDeath(unresolvedDeath);
  const beforeRefusal = classifyDeath(oldRepairDeath);
  const afterClosure = classifyDeath(lateRepairDeath);
  const target = 'pr:refused-then-closed:pregate-red';
  const other = 'pr:refused-then-closed:stale-head';
  const rows: AutopsyRow[] = [target, other].flatMap(cls =>
    Array.from({ length: card.policies!.cell_repeat! }, (_, i) => ({
      id: `${cls}:${i}`, kind: 'pr-closed' as const, ref: `pr:${ctx.seed}-${i}`,
      at: now.toISOString(), cls, basis: 'structured' as const,
    })));
  const opened: Array<{ title: string; body: string }> = [];
  const body = createBody({ stateRoot: ctx.universeRoot, card }, {
    deaths: () => ({ deaths: [], unknown: [] }), rows: () => rows, record: () => {}, cells: () => [],
    openCell: (_id, title, text) => { opened.push({ title, body: text }); return { ok: true, line: 'opened' }; },
    recordCell: () => {},
  });
  return withPolicies(card.policies, async () => {
    const context = { now, card } as BodyCtx;
    const obs = await body.observe(context);
    const action = body.actions['open-cell']!;
    const first = await action.run(`cls:${target}`, { ...context, obs, by: card.address });
    const second = await action.run(`cls:${other}`, { ...context, obs, by: card.address });
    const actual = opened[0]?.body ?? '';
    const control = opened[1]?.body ?? '';
    ctx.recorder.event('autopsy-pr-refused-then-closed-pregate-red', { first, second, actual, control, afterRepair, withoutRepair, beforeRefusal, afterClosure });
    if (afterRepair.cls !== 'unclassified' || afterRepair.basis !== 'none'
      || withoutRepair.cls !== 'pr:refused-then-closed:pregate-red' || withoutRepair.basis !== 'structured'
      || beforeRefusal.cls !== 'pr:refused-then-closed:pregate-red' || beforeRefusal.basis !== 'structured'
      || afterClosure.cls !== 'pr:refused-then-closed:pregate-red' || afterClosure.basis !== 'structured'
      || !first.ok || !second.ok || !actual.includes('pregate RED 영수증과 실패 단계')
      || !actual.includes('원인을 추측하지 말고') || !actual.includes('상류 원인을 수리')
      || control.includes('pregate RED 영수증과 실패 단계')
      || !control.endsWith('처방을 반복하지 말고 이 꼴이 생기는 구조를 고친다.')) {
      return { ok: false, reason: 'pregate investigation guidance mismatch', diff: JSON.stringify({ first, second, actual, control }) };
    }
    return { ok: true };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AUTOPSY-PR-REFUSED-THEN-CLOSED-PREGATE-RED',
  title: 'Repeated closed pregate refusals receive evidence-based investigation guidance',
  run,
}];
