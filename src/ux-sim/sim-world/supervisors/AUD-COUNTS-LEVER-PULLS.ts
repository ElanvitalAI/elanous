// SIM-WORLD supervisors · AUD-COUNTS-LEVER-PULLS (대표 12-18 «슈퍼 조율자는 서브 일까지 끝까지» · 0.4.19).
// 12-18 01:20:14Z TRAIN-MANAGER pulled land-stack-rebind through its own-breach door (<state>/elan/self-breach/TRAIN-MANAGER.jsonl)
// and the 01:22Z supervisor audit read «행동 0/0/0 · 보기만 함» — the audit counted the agent journal only. Real path: the agent home
// written as the runtime does (seedAgent) ⊕ the two lever door logs as the doors write them ⊕ the real reader (readFleetReading) ⊕
// the real verdict (judgeFleet) under the real auditor card policies. LLM 0 · network 0.
//   S1 journal 0 · one self-breach `pulled` in the window → acted 1 · not «보기만 함»
//   S2 one rx-lever `failed` ⊕ one self-breach `refused` in the window → failed 1 · refused 1 · still «보기만 함» (no act)
//   S4 (#47832 r1 must 1) only a super's cover rows on the sub's rx-levers log (by = OP · rx cover:OP:… · pulled ⊕ failed) → 0 · «보기만 함»
//   S3 a `pulled` outside the window · `intent` / `escalated` / `handed-up` rows in the window → nothing counted · «보기만 함»
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { withPolicies, pn } from '../../../loop-agent/policy-context.js';
import { fleetPolicy, judgeFleet, readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { leverLogPath, selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { seedAgent } from './fleet-audit.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const id = 'AUD-COUNTS-LEVER-PULLS';
const T0 = Date.parse('2026-12-18T01:22:06Z');
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit)
const iso = (agoMin: number) => new Date(T0 - agoMin * MIN).toISOString();
const AGENT = 'train-manager';

function log(path: string, rows: readonly Record<string, unknown>[]): void {
  mkdirSync(dirname(path), { recursive: true });
  for (const r of rows) appendFileSync(path, JSON.stringify(r) + '\n');
}

async function judge(ctx: SimWorldScenarioContext, name: string, self: readonly Record<string, unknown>[], rx: readonly Record<string, unknown>[]) {
  const stateRoot = join(ctx.universeRoot, name); mkdirSync(stateRoot, { recursive: true });
  // KPI breach 20h42m (12-17 04:40Z) · journal empty in the window — the 12-18 01:22Z reading
  seedAgent(stateRoot, { id: AGENT, l0: 'OP', tickAgoMin: 2, kpiOk: false, breachAgoMin: 20 * 60 + 42 }, T0);
  log(selfBreachLogPath(stateRoot, AGENT), self);
  log(leverLogPath(stateRoot, AGENT), rx);
  const card = readGraphBody('supervisor-auditor-agent').card;
  return withPolicies(card.policies, async () => {
    const p = fleetPolicy(pn);
    const m: FleetMember = { id: AGENT, l0: 'OP', trigger: null, cadenceMin: 15 };
    const r = readFleetReading(stateRoot, m, new Date(T0), p.windowMin);
    if (!r) throw new Error('reading null');
    const v = judgeFleet([r], { ...p, acct: null }, new Date(T0))[0]!;
    ctx.recorder.event('aud.reading', { scene: name, acted: v.acted, failed: v.failed, refused: v.refused, flags: v.flags });
    return { v, windowMin: p.windowMin };
  });
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const failures: string[] = [];
  const pulled = { at: iso(2), actor: 'TRAIN-MANAGER', kpi: 'lands_per_hour', result: 'pulled', lever: 'land-stack-rebind', value: 18, target: 50, why: 'rebound 1: #47080' };
  // S1
  const s1 = await judge(ctx, 's1', [{ ...pulled, result: 'intent' }, pulled], []);
  if (s1.v.acted !== 1 || s1.v.flags.includes('watch-only')) failures.push(`S1 acted ${s1.v.acted} flags ${s1.v.flags.join(',')}`);
  // S2
  const s2 = await judge(ctx, 's2', [{ ...pulled, result: 'refused', lever: 'land-repair-lane' }], [{ at: iso(10), rx: 'tc:subcoord:idle:TRAIN-MANAGER', lever: 'land-repair-lane', result: 'failed', why: 'nothing for the repair lane' }]);
  if (s2.v.acted !== 0 || s2.v.failed !== 1 || s2.v.refused !== 1 || !s2.v.flags.includes('watch-only')) failures.push(`S2 ${s2.v.acted}/${s2.v.failed}/${s2.v.refused} flags ${s2.v.flags.join(',')}`);
  // S3
  const s3 = await judge(ctx, 's3', [{ ...pulled, at: iso(s1.windowMin + 5) }, { ...pulled, result: 'intent' }, { ...pulled, result: 'escalated' }],
    [{ at: iso(3), rx: 'tc:subcoord:idle:TRAIN-MANAGER', result: 'handed-up', to: 'TC', why: 'lever failed' }]);
  if (s3.v.acted + s3.v.failed + s3.v.refused !== 0 || !s3.v.flags.includes('watch-only')) failures.push(`S3 ${s3.v.acted}/${s3.v.failed}/${s3.v.refused} flags ${s3.v.flags.join(',')}`);
  // S4
  const s4 = await judge(ctx, 's4', [], [{ at: iso(4), rx: 'cover:OP:train-manager:lands', lever: 'land-stack-rebind', result: 'pulled', why: 'super cover reserve', by: 'OP' },
    { at: iso(4), rx: 'cover:OP:train-manager:lands', lever: 'land-repair-lane', result: 'failed', why: 'super cover failed', by: 'OP' }]);
  if (s4.v.acted + s4.v.failed + s4.v.refused !== 0 || !s4.v.flags.includes('watch-only')) failures.push(`S4 ${s4.v.acted}/${s4.v.failed}/${s4.v.refused} flags ${s4.v.flags.join(',')}`);
  return failures.length ? { ok: false, reason: 'lever pulls not counted as the audit window acts', diff: failures.join(' · ') } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'AUD counts lever door pulls as acts (self-breach ⊕ rx-levers · window · intent excluded)', run }];
