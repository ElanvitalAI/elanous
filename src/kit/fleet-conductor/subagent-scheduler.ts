// Observe tag/level cohorts; explain placement and retry; hand floor proposals to council only.
import { nothingToDo } from './harvest-outcomes.js';
import { failureHead } from '../../worker/last-answer.js';
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { parse } from 'yaml';
import { contractIsGuarded, isolationLedgerReader, isolationTags, resolveCapsuleIsolation, subagentCeilingAllows, type IsolationLevel } from '../../worker/capsule-isolation.js';
import { batchSlots, loadFleetBatchPolicy, subagentBatchPolicy } from '../../worker/fleet-batch-capacity.js';
import { loadFleetPoolPolicy } from '../../worker/fleet-pool.js';
import { brainKey } from './account-pin.js';
import { opsNumber } from '../ops-values/reader.js';
import type { ConductorDeps, GoalRow, Ledger } from './graph-nodes.js';

export interface SchedulerInput { isolationTags?: readonly string[]; verb?: string; expectedMinutes?: number;
  /** Most memory a run of this goal was seen to hold without its type checks (MB). */ expectedRamMb?: number; isolationLevel?: IsolationLevel;
  /** HARD-GOAL-SHARE: the cell's body carries a line `Difficulty: hard` */ difficulty?: 'hard' }
export interface PlacementReceipt { hard?: true; level: IsolationLevel; tags: string[]; memoryMb: number | null; hours?: number; escalated?: boolean }
export interface SchedulerUsage { diskGb: number; usedL3: boolean; adopted?: string }
const policy = parse(readFileSync(new URL('../../../graphs/policies/capsule-isolation.yaml', import.meta.url), 'utf8'));
const structure = policy.scheduler;
// Overlay promotion is not available: both writable levels use one L2 worktree reservation.
const levels: IsolationLevel[] = structure.levels;
const rank = (level: IsolationLevel) => levels.indexOf(level === 'L2a' ? 'L2b' : level);
const root = (d: ConductorDeps) => dirname(dirname(d.dir));
function value(d: ConductorDeps, key: string): number | null {
  try { return opsNumber(`capsule-isolation.yaml#scheduler.${key}`, root(d)); } catch { return null; }
}
/** One deterministic draw per goal, so a goal keeps its body from tick to tick. `share` 0 = none, 1 = all. */
export function inSubagentShare(id: string, share: number): boolean {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return h / 2 ** 32 < share;
}
/** What the goal itself names, before the kind's fixed steps: the files to change and the tests that show the end. */
function named(g: GoalRow): { file: boolean; test: boolean } {
  const brief = [(g.goal ?? '').split('\n1. ')[0], JSON.stringify(g.contract ?? {})].join(' ');
  // Any relative path with an extension, in whatever folder. The lookbehind keeps web addresses out.
  const paths = [...(g.files ?? []), ...(brief.match(/(?<![\w:/.@-])\.?[\w@-][\w.@-]*(?:\/[\w.@-]+)+\.\w+/g) ?? [])], isTest = (p: string) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(p);
  return { file: paths.some(p => !isTest(p)), test: paths.some(isTest) };
}
/** SUBAGENT-BRIEF-NAMES-FILES: a kind whose rule asks for a file or a test that this goal does not name is a diagnosis, not small code work. */
export const vagueBrief = (g: GoalRow): boolean => { const has = named(g);
  return ((structure.brief?.[g.kind] ?? []) as ('file' | 'test')[]).some(need => !has[need]); };
/** The contract names a class that needs care (money · secret · delete · permission · customer); `unknown` names none. */
export const guardedGoal = (g: Pick<GoalRow, 'contract'>): boolean => (g.contract?.core ?? []).some(c => c.security4 !== 'none' && c.security4 !== 'unknown');
/** SUBAGENT-CODE-COUNT-CAP · SUBAGENT-SPREAD: the code subagents that are out now, per host and per subscription. */
export function codeSubagentLoad(l: Ledger): { total: number; hosts: Map<string, number>; brains: Map<string, number> } {
  const hosts = new Map<string, number>(), brains = new Map<string, number>(); let total = 0;
  for (const b of Object.values(l.batches)) {
    if (b.executionPath !== 'subagent' || b.state !== 'placed' || b.finishedAt) continue;
    const n = b.goals.filter(id => b.scheduler?.[id]?.level === 'L2b').length;
    if (!n) continue;
    total += n; hosts.set(b.host, (hosts.get(b.host) ?? 0) + n);
    if (b.brain) { const k = brainKey(b.brain.payer, b.brain.account); brains.set(k, (brains.get(k) ?? 0) + n); }
  }
  return { total, hosts, brains };
}
export const codeSubagentsOut = (l: Ledger): number => codeSubagentLoad(l).total;
/** Repairs of a pull request that run in a child harness now (yield.heavy_repair_max bounds them on servers without a login). */
export const heavyRepairsOut = (l: Ledger, isRepair: (id: string) => boolean): number =>
  Object.values(l.batches).reduce((n, b) => b.executionPath === 'capsule' && b.state === 'placed' && !b.finishedAt ? n + b.goals.filter(isRepair).length : n, 0);
/** HARD-GOAL-SHARE: whether the next code subagent should take a hard cell, and which one. Easy cells alone would only show that easy cells
 *  work. The count is read from the batches themselves, so it survives a restart: `every - 1` ordinary code subagents since the last hard one. */
export function hardTurn(l: Ledger, every: number, max: number, queue: readonly GoalRow[]): { due: boolean; goal?: GoalRow; why?: string } {
  if (every <= 0 || max <= 0) return { due: false };
  const code = Object.values(l.batches).filter(b => b.executionPath === 'subagent' && b.state !== 'refused' && b.state !== 'lost')
    .sort((a, b) => a.at.localeCompare(b.at)).flatMap(b => b.goals.filter(id => b.scheduler?.[id]?.level === 'L2b').map(id => ({ id, b })));
  const isHard = (x: (typeof code)[number]) => x.b.scheduler?.[x.id]?.hard === true;
  let lastHard = -1;
  for (let i = code.length - 1; i >= 0; i--) if (isHard(code[i]!)) { lastHard = i; break; }
  if (code.length - 1 - lastHard < every - 1) return { due: false };
  if (code.filter(x => isHard(x) && x.b.state === 'placed' && !x.b.finishedAt).length >= max) return { due: true, why: `${max} hard cells are already out` };
  const goal = queue.find(g => g.difficulty === 'hard' && g.status === 'verified');
  return goal ? { due: true, goal } : { due: true, why: 'no cell marked hard is ready' };
}
export function scheduled(d: ConductorDeps, g: GoalRow): PlacementReceipt {
  const read = isolationLedgerReader(root(d));
  // A placement writes the tags it used on the row. A read-only verb kept from an older table is not the goal's own word: that is `verb`.
  // Only that tag gives way to the kind's; any other tag on the row (a risk, a path) still counts.
  const byKind: string[] = structure.kinds[g.kind] ?? [];
  const stale = !g.verb && !!g.isolationLevel && byKind.includes('kind:code') && g.isolationTags?.includes('verb:verify');
  const kept = stale ? [...byKind, ...g.isolationTags!.filter(t => t !== 'verb:verify')] : g.isolationTags;
  const tags = isolationTags({ isolationTags: kept ?? (g.verb ? [`verb:${g.verb}`] : byKind), files: g.files,
    expectedMinutes: g.expectedMinutes, security4: contractIsGuarded(g.contract) ? 'guarded' : undefined }, read);
  // A person who names a goal for a subagent has judged its size; what guards it (security, paths, host needs) still counts.
  const asked = d.subagentAsked?.(g.id) === true;
  let level = resolveCapsuleIsolation(asked ? tags.filter(t => t !== 'size:large') : tags, read).level;
  if (level === 'L2a') level = 'L2b';
  // Heavy exploration relaxes size only; path, security and host requirements remain hard floors.
  if (!asked && !g.isolationLevel && tags.includes('verb:make') && tags.includes('size:large')) {
    const eligible = resolveCapsuleIsolation(tags.filter(t => t !== 'size:large'), read).level;
    const history = schedulerHistory(d);
    const trials = Object.values(history.samples).filter(s => s.tags.includes('size:large') && s.body === 'subagent');
    const initial = value(d, 'heavy_share') ?? 0;
    const share = (trials.filter(s => s.usable).length + initial) / (trials.length + 1);
    const ordinal = [...g.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
    if (Math.floor((ordinal + 1) * share) > Math.floor(ordinal * share)) level = eligible === 'L2a' ? 'L2b' : eligible;
  }
  // yield.subagent_share is the whole share of writing work given to subagents; heavy_share only relaxes size inside it. Reading and
  // deciding verbs own no writable folder and are not drawn. A goal that already failed in a subagent moves up one body.
  const repairs = d.lightRepair?.(g.id) === true;   // read and found fit this tick: its pull request, not a draw, decides
  if (tags.includes('verb:make') && (!(asked || repairs || d.hardGoal === g.id || (g.difficulty !== 'hard' && inSubagentShare(g.id, d.subagentFirst ? 1 : d.policy.yield.subagentShare)))
    || (!repairs && g.attempts > 0 && g.isolationLevel === 'L2b'))) level = 'L3';
  if (level === 'L2b' && tags.includes('verb:make') && !asked && !repairs && vagueBrief(g)) level = 'L3';
  // A repair works on an open pull request: only one that this tick has read and found fit may start in a lighter body.
  if (g.askRunId || g.missionAgent || g.triage || (d.policy?.board.kinds.some(k => k.kind === g.kind && k.repairsPr) && !repairs)) level = 'L3';
  if (g.isolationLevel && rank(g.isolationLevel) > rank(level)) level = g.isolationLevel;
  if (d.childOnly?.(g.id)) level = 'L3';
  // The driver refuses a level above the ceiling; choosing the child harness here saves that launch and its escalation.
  if (!subagentCeilingAllows(level, read)) level = 'L3';
  // Every code subagent the count cap allows is already running: this goal takes a heavier body instead of waiting.
  if (level === 'L2b' && !asked && d.codeSubagentRoom && d.codeSubagentRoom() <= 0) level = 'L3';
  return { level, tags: [...new Set(tags)].sort(), memoryMb: null, ...(level === 'L2b' && g.difficulty === 'hard' ? { hard: true as const } : {}) };
}
/** May a code goal run as a subagent at all (the operating ceiling)? */
export const subagentMayWrite = (d: ConductorDeps): boolean => subagentCeilingAllows('L2b', isolationLedgerReader(root(d)));
export function schedulerRank(d: ConductorDeps, g: GoalRow): number { return rank(scheduled(d, g).level); }
export function schedulerCapacity(d: ConductorDeps, host: string, level: IsolationLevel) {
  const facts = d.ports.batchHost?.(host);
  if (!facts) return { slots: 0, memoryMb: null, cpu: 0 };
  const base = loadFleetBatchPolicy();
  const policy = level === 'L3' ? base : subagentBatchPolicy(base, level === 'L2a' || level === 'L2b', loadFleetPoolPolicy());
  const slots = batchSlots(facts, policy);
  return { slots: Math.max(0, slots.slots - (d.ports.testReservedSlots?.(host) ?? 0)), memoryMb: slots.perCapsuleMb, cpu: policy.cpuPerCapsule };
}
export const contentFailure = (summary: string) => new RegExp(structure.content, 'i').test(failureHead(summary));
export function escalation(d: ConductorDeps, g: GoalRow): IsolationLevel | null {
  const summary = failureHead(g.summary ?? '');
  if (contentFailure(summary) || !new RegExp(structure.insufficient, 'i').test(summary)) return null;
  if ((g.infraRequeues ?? 0) >= structure.max_escalations) return null;
  const level = g.isolationLevel;
  return level && rank(level) < levels.length - 1 ? levels[rank(level) + 1]! : null;
}
/** What stopped the lighter body, kept on the goal for the body that continues it. */
export const promotionOf = (g: GoalRow, from: string, to: string): NonNullable<GoalRow['promotion']> =>
  ({ from, to, reason: (g.summary ?? '').slice(0, structure.promotion.reason_chars) });
export const promotedText = (g: Pick<GoalRow, 'promotion'>, text: string): string => !g.promotion ? text
  : `${structure.promotion.preface.trim().replaceAll('{from}', g.promotion.from)}\n${g.promotion.reason}\n\n${text}`;
type Sample = PlacementReceipt & { body: string; brain: string; hours: number; usable: string | null; /** the pull request it opened, landed or not */ pr?: string | null; nothingToDo?: boolean; diskGbHours: number | null; usedL3: boolean | null };
type History = { samples: Record<string, Sample>; proposals: string[] };
function schedulerHistory(d: ConductorDeps): History {
  const path = join(d.dir, 'scheduler-ledger.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { samples: {}, proposals: [] };
}
/** Rebuild cohorts from immutable launch receipts; transport supplies missing disk/capability/adoption facts. */
export function schedulerKpi(d: ConductorDeps, l: Ledger) {
  const history = schedulerHistory(d);
  for (const b of Object.values(l.batches)) for (const [id, receipt] of Object.entries(b.scheduler ?? {})) {
    if (!b.finishedAt) continue;
    const usage = d.ports.schedulerUsage?.(b.id, id);
    const g = l.goals[id];
    const pr = /^pr:(\d+)$/.exec(b.produced?.[id] ?? '');
    const usable = history.samples[`${b.id}/${id}`]?.usable ?? (pr && d.ports.mergedOnMain?.(Number(pr[1])) ? pr[0]
      : g?.batch === b.id && g.greenReceipt ? `green:${g.greenReceipt}` : usage?.adopted ?? null);
    const hours = receipt.hours ?? Math.max(0, Date.parse(b.finishedAt) - Date.parse(b.at)) / 3_600_000;
    history.samples[`${b.id}/${id}`] = { ...receipt, body: b.executionPath ?? 'capsule', brain: JSON.stringify(b.brain ?? 'unknown'),
      hours, usable, pr: pr?.[0] ?? null, nothingToDo: nothingToDo(b.outcomes?.find(o => o.goal === id)), diskGbHours: usage ? usage.diskGb * hours : null, usedL3: usage?.usedL3 ?? null };
  }
  // A pull request may land after its batch left the ledger (ended-batches.ts): the sample itself names it.
  for (const [key, s] of Object.entries(history.samples)) {
    const [batch, id] = [key.slice(0, key.indexOf('/')), key.slice(key.indexOf('/') + 1)], g = l.goals[id];
    if (s.usable || Object.hasOwn(l.batches, batch)) continue;
    if (s.pr && d.ports.mergedOnMain?.(Number(s.pr.slice('pr:'.length)))) s.usable = s.pr;
    else if (g?.batch === batch && g.greenReceipt) s.usable = `green:${g.greenReceipt}`;
  }
  const rows: Record<string, { items: number; success: number; /** opened a pull request · it is on main · ended with nothing to do */ toPr: number; landed: number; nothingToDo: number; escalations: number; over: number; measuredL3: number; hours: number; memory: number; disk: number; missingDisk: number; missingMemory: number; lostMinutes: number }> = {};
  const brains: Record<string, { success: number; lostMinutes: number }> = {};
  const seen = new Set<string>(); let subagentItems = 0; let subagentHours = 0; let hours = 0;
  for (const s of Object.values(history.samples)) {
    const r = rows[JSON.stringify([s.tags, s.level])] ??= { items: 0, success: 0, toPr: 0, landed: 0, nothingToDo: 0, escalations: 0, over: 0, measuredL3: 0, hours: 0, memory: 0, disk: 0, missingDisk: 0, missingMemory: 0, lostMinutes: 0 };
    const success = !!s.usable && !seen.has(s.usable); if (s.usable) seen.add(s.usable);
    r.items++; r.success += Number(success); r.toPr += Number(!!s.pr || !!s.usable?.startsWith('pr:')); r.landed += Number(!!s.usable?.startsWith('pr:')); r.nothingToDo += Number(!!s.nothingToDo || !!s.usable?.startsWith('green:')); r.escalations += Number(!!s.escalated); r.hours += s.hours;
    r.missingMemory += Number(s.memoryMb === null); r.memory += (s.memoryMb ?? 0) / 1024 * s.hours;
    r.disk += s.diskGbHours ?? 0; r.missingDisk += Number(s.diskGbHours === null);
    r.measuredL3 += Number(s.level === 'L3' && s.usedL3 !== null); r.over += Number(s.level === 'L3' && s.usedL3 === false);
    r.lostMinutes += success ? 0 : s.hours * 60;
    const brain = brains[`${s.body}/${s.brain}`] ??= { success: 0, lostMinutes: 0 };
    brain.success += Number(success); brain.lostMinutes += success ? 0 : s.hours * 60;
    if (s.body === 'subagent') { subagentItems++; subagentHours += s.hours; } hours += s.hours;
  }
  const proposals: { kind: string; cohort: string; action: string; keys: string[]; level: IsolationLevel; applyVia: string }[] = [];
  const cohorts = Object.entries(rows).map(([cohort, r]) => {
    const escalationRate = r.escalations / r.items; const overIsolationRate = r.measuredL3 ? r.over / r.measuredL3 : null;
    const min = value(d, 'min_samples'); const raise = value(d, 'raise_rate'); const lower = value(d, 'lower_rate');
    const action = min !== null && r.items >= min ? raise !== null && escalationRate > raise ? 'raise-floor'
      : lower !== null && overIsolationRate !== null && overIsolationRate > lower ? 'lower-floor' : null : null;
    if (action && !history.proposals.includes(`${cohort}/${action}`)) {
      const [tags, level] = JSON.parse(cohort) as [string[], IsolationLevel];
      const next = levels[Math.max(0, Math.min(levels.length - 1, rank(level) + (action === 'raise-floor' ? 1 : -1)))]!;
      history.proposals.push(`${cohort}/${action}`); proposals.push({ kind: 'PROPOSAL', cohort, action, level: next,
        keys: tags.flatMap(t => policy.tags[t] ? [`capsule-isolation.yaml#${policy.tags[t].key}`] : []), applyVia: 'flow-council/levers' });
    }
    return { cohort, ...r, escalationRate, overIsolationRate, usablePerMemoryGbHour: !r.missingMemory && r.memory ? r.success / r.memory : null,
      usablePerDiskGbHour: !r.missingDisk && r.disk ? r.success / r.disk : null };
  });
  mkdirSync(d.dir, { recursive: true });
  const path = join(d.dir, 'scheduler-ledger.json'); const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...history, cohorts, brains })); renameSync(tmp, path);
  return { kind: 'scheduler-kpi', cohorts, brains, proposals, subagentItemShare: Object.keys(history.samples).length ? subagentItems / Object.keys(history.samples).length : null,
    subagentHourShare: hours ? subagentHours / hours : null };
}
