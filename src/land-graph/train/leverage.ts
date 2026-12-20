import { loadPipelineCheckPolicy, PIPELINE_CHECK_POLICY } from '../../kit/pipeline-check/index.js';
import { ownerContract, readPipelineReading } from '../../kit/pipeline-check/owner-contract.js';
import { readRoster, rosterRank } from '../../kit/work-pull/index.js';
import { activeBoardVersion } from '../../ops-dashboard/current-version.js';
import { cellRefs } from '../cell-link.js';
import { isPriority } from '../lane-order.js';
import type { PrInfo } from '../land-graph.js';
import type { Car, LandDecidePolicy } from './plan.js';

// One snapshot per resolution window. An unavailable source contributes no bonus.
export function leverageFacts(root: string, now: number, version = activeBoardVersion) {
  const red: { stage: string; owner: string }[] = [];
  let ranks: Map<string, number> | undefined;
  try {
    const policy = loadPipelineCheckPolicy(PIPELINE_CHECK_POLICY, doc => doc);
    const { reading } = readPipelineReading(root, policy);
    for (const { owner, stage } of policy.stages) {
      if (ownerContract(policy, reading, owner, now)?.rows.some(r => r.stage === stage && r.breached)) red.push({ stage, owner });
    }
  } catch { /* policy unavailable */ }
  try {
    const roster = readRoster(root);
    if (roster) ranks = rosterRank(roster, version());
  } catch { /* board unavailable */ }
  return { red, ranks };
}

export function scoreLeverage(pr: PrInfo, lines: number, conflict: boolean, facts: ReturnType<typeof leverageFacts>,
  w: NonNullable<LandDecidePolicy['leverage']>, pattern: RegExp): NonNullable<Car['leverage']> {
  const refs = cellRefs(pr, Array.from(facts.ranks?.keys() ?? [], id => ({ id })));
  const rank = Math.min(...refs.found.map(r => facts.ranks!.get(r.id)! + 1));
  const declarations = [...(pr.title.match(/\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\b/gu) ?? []), ...refs.unknown, ...refs.found.map(r => r.id),
    ...(pr.body ?? '').split('\n').filter(line => /^\s*(?:[-*]\s*)?(?:owner|stage|칸|cell)\s*:/iu.test(line))].join(' ');
  const tokens = declarations.toUpperCase().split(/[^A-Z0-9-]+/u);
  const breach = facts.red.find(({ stage, owner }) => [stage, owner].some(name =>
    tokens.some(t => t === name.toUpperCase() || t.startsWith(name.toUpperCase() + '-'))));
  const terms: [string, number][] = [];
  if (breach) terms.push([`unblock ${breach.owner}/${breach.stage}`, w.unblock]);
  if (pr.files.some(path => w.capacityPath.test(path))) terms.push(['capacity', w.capacity]);
  if (Number.isFinite(rank)) terms.push([`MUST #${rank}`, w.must / rank]);
  if (w.heteroCell.test(declarations)) terms.push(['hetero-union', w.hetero]);
  if (Number.isSafeInteger(lines) && lines > 0) terms.push(['inverse size', w.small / lines]);
  if (conflict) terms.push(['stale conflict', -w.staleConflict]);
  terms.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  return { p0: isPriority(pr, pattern), score: terms.reduce((sum, [, value]) => sum + value, 0),
    reasons: terms.filter(([, value]) => value).map(([name]) => name) };
}
