// ORGAN-GOAL-BRIEF live reads (./goal-brief.ts). A read never throws: an unreadable ledger or policy is «목표 모름» with its reason.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { standingThroughputTarget, TARGET_REF_RE } from '../../loop-agent/v3/agent-yaml.js';
import { dutyLine, goalBriefText, goalInForce, parseGoalPolicy, type GoalPolicy, type GoalReading } from './goal-brief.js';
import { phasePolicyPath, readRows, repoRoot } from './live.js';

export const liveGoalPolicy = (path = phasePolicyPath()): GoalPolicy => parseGoalPolicy(parse(readFileSync(path, 'utf8')));
export function liveGoal(stateRoot: string, now: number): GoalReading {
  try { return goalInForce(readRows(stateRoot), now); } catch (e) { return { unknown: `원장을 못 읽었다 (${String(e).slice(0, 80)})` }; }
}
export function liveGoalBrief(stateRoot: string, now: Date): string {
  let writers: readonly string[] = [];
  try { writers = liveGoalPolicy().writers; } catch { /* the reading still says why it is unknown */ }
  return goalBriefText(liveGoal(stateRoot, now.getTime()), writers);
}

/** The main goal in one phrase, for an organ that keeps a one-line goal string (the CEO organ's topGoals). */
export function mainGoalWords(stateRoot: string, now: number): string {
  const g = liveGoal(stateRoot, now);
  return 'goal' in g ? `main=${g.goal.release} ${g.goal.main}` : 'main=unknown';
}
/** One organ's duty from its shipped card (address or agent id) · null = no such card. */
export function liveDuty(actor: string, root = repoRoot()): string | null {
  const dir = join(root, 'graphs', 'loop-agents');
  for (const d of readdirSync(dir)) {
    const p = join(dir, d, 'agent.yaml');
    if (!existsSync(p)) continue;
    const y = parse(readFileSync(p, 'utf8')) as { identity?: { id?: string; address?: string }; goal?: string; policies?: Record<string, unknown>; kpis?: { name?: string; at_least?: unknown; at_most?: unknown }[] };
    const address = (y.identity?.address ?? y.identity?.id ?? d).toUpperCase();
    if (address !== actor.toUpperCase() && y.identity?.id !== actor) continue;
    const k = y.kpis?.[0]; const raw = k?.at_least ?? k?.at_most;
    const named = typeof raw === 'string' && raw.startsWith('$policies.') ? y.policies?.[raw.slice('$policies.'.length)] ?? raw : raw;
    const ref = typeof named === 'string' ? TARGET_REF_RE.exec(named)?.[1] : undefined;
    const target = ref ? standingThroughputTarget(ref) ?? '모름' : named;
    return dutyLine({ address, goal: y.goal ?? '(목표 없음)', kpi: k?.name ? `${k.name} ${k.at_least === undefined ? '≤' : '≥'} ${String(target)}` : '없음' });
  }
  return null;
}
