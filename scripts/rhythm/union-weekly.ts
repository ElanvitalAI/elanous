import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { lastJsonObject } from '../../src/graph-runner/runner-primitives.js';
import type { GraphRunState } from '../../src/graph-runner/runner-types.js';
import type { Landing, Section } from './daily.js';

/** Read the runner's durable evidence, never infer a pass from a visited node. */
export function unionWeeklyRow(root: string, from: Date, to: Date, landings: Section<Landing[]>): string {
  const policy = parse(readFileSync(new URL('../../graphs/policies/union-weekly.yaml', import.meta.url), 'utf8'));
  if (!/^[a-zA-Z0-9][\w.-]*$/.test(policy.graph_id) || !Array.isArray(policy.milestones) ||
      !policy.milestones.length || !policy.milestones.every((v: unknown) => typeof v === 'string' && v.length))
    throw new Error('Invalid union weekly policy');
  const directory = join(root, 'graph-runs', policy.graph_id);
  const runs: GraphRunState[] = [];
  for (const name of readdirSync(directory).filter(n => n.endsWith('.json') && !n.endsWith('.decision.json'))) {
    const run = JSON.parse(readFileSync(join(directory, name), 'utf8')) as GraphRunState;
    const validTime = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
    const evidenceNodes = new Set<string>([...policy.milestones, 'receipt']);
    if (run.graphId !== policy.graph_id || name !== `${run.runId}.json` || !Array.isArray(run.nodes) ||
        !validTime(run.startedAt) || !['running', 'paused', 'cancelled', 'done', 'failed', 'budget-exceeded', 'awaiting-approval'].includes(run.status) ||
        (run.status === 'done' && !validTime(run.finishedAt)) || (run.finishedAt !== undefined && (!validTime(run.finishedAt) ||
          (!run.dryRun && Date.parse(run.startedAt!) >= from.getTime() && Date.parse(run.startedAt!) < to.getTime() && Date.parse(run.finishedAt) < Date.parse(run.startedAt!)))) ||
        !run.nodes.every(n => n && typeof n.nodeId === 'string' && n.nodeId.trim() && typeof n.ok === 'boolean' && typeof n.executed === 'boolean' &&
          (!n.executed || validTime(n.endedAt)) &&
          (!n.executed || !n.ok || !evidenceNodes.has(n.nodeId) || typeof lastJsonObject(n.output)?.outcome === 'string')))
      throw new Error(`Invalid union run: ${name}`);
    const started = Date.parse(run.startedAt!);
    if (!run.dryRun && started >= from.getTime() && started < to.getTime()) runs.push(run);
  }
  const inWindow = (at?: string) => Number.isFinite(Date.parse(at ?? '')) && Date.parse(at!) >= from.getTime() && Date.parse(at!) < to.getTime();
  const passed = (run: GraphRunState, nodeId: string) => run.nodes.some(n => n.nodeId === nodeId && n.executed && n.ok &&
    !n.invalidatedByEvent && inWindow(n.endedAt) && ['done', 'PASS', 'ok'].includes(String(lastJsonObject(n.output)?.outcome)));
  const completed = runs.filter(r => r.status === 'done' && inWindow(r.finishedAt) &&
    Date.parse(r.finishedAt!) >= Date.parse(r.startedAt!));
  const durations = completed.map(r => (Date.parse(r.finishedAt!) - Date.parse(r.startedAt!)) / 60_000).sort((a, b) => a - b);
  const middle = Math.floor(durations.length / 2);
  const p50 = durations.length ? (durations[middle]! + durations[Math.floor((durations.length - 1) / 2)]!) / 2 : null;
  const runCells = runs.map(r => ((r.input as { context?: { cell?: unknown } })?.context)?.cell);
  const cells = new Set(runCells.filter((v): v is string => typeof v === 'string' && v.trim().length > 0));
  const landed = landings.status === 'ok' && runCells.every(v => typeof v === 'string' && v.trim().length > 0) ? new Set(landings.value.filter(l => inWindow(l.mergedAt) &&
    [...cells].some(cell => l.title.endsWith(`(${cell})`))).map(l => l.prNumber ?? `${l.title}\0${l.mergedAt}`)).size : 'unavailable';
  const milestones = runs.reduce((sum, run) => sum +
    [...new Set<string>(policy.milestones)].filter(node => passed(run, node)).length, 0);
  const green = completed.filter(r => passed(r, 'receipt')).length;
  return [
    '| Week start (KST) | Milestone passes | Completion | p50 minutes | Landings | Green |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    `| ${new Date(from.getTime() + 9 * 3_600_000).toISOString().slice(0, 10)} | ${milestones} | ${completed.length}/${runs.length} (${runs.length ? `${(100 * completed.length / runs.length).toFixed(1)}%` : 'n/a'}) | ${p50 === null ? 'n/a' : p50.toFixed(1)} | ${landed} | ${green} |`,
    `Cohort: ${policy.graph_id} runs started in [${from.toISOString()}, ${to.toISOString()}). Completion and milestone passes are measured before the cutoff; p50 covers completed runs. Landings match cohort cell IDs in PR titles. Green requires a successful receipt node.`,
  ].join('\n');
}
