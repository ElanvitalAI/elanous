// Observation: workspace ledger + fleet event. Decision: max YAML tag floors / ledger values.
// Recovery: typed refusals hand L3 to child harness; absent snapshot port never exposes a mutable repo.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { parse } from 'yaml';
import { resolveOpsValues } from '../kit/ops-values/live.js';
import type { AgentSpawnOpts } from '../agent/types.js';
import { runSnapshotTool, snapshotToolSpecs } from './capsule-snapshot-tools.js';
export type IsolationLevel = 'L0' | 'L1' | 'L2a' | 'L2b' | 'L3';
export interface CapsuleWorkspace { readonly level: IsolationLevel; readonly tag: string }
type Bound = { key: string; min: number; max: number; glob?: string };
const policy = parse(readFileSync(new URL('../../graphs/policies/capsule-isolation.yaml', import.meta.url), 'utf8')) as {
  levels: IsolationLevel[]; tags: Record<string, Bound>; max_subagent: Bound; duration: Bound;
};
export type IsolationReader = (key: string) => unknown;
export const isolationLedgerReader = (stateRoot?: string): IsolationReader => {
  const rows = resolveOpsValues(stateRoot).rows;
  return key => rows.find(r => r.key === `capsule-isolation.yaml#${key}` && (!r.until || Date.parse(r.until) > Date.now()))?.value;
};
function bounded(rule: Bound, read: IsolationReader, missing = rule.min): number {
  const n = read(rule.key);
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(rule.min, Math.min(rule.max, Math.trunc(n))) : missing;
}
export function resolveCapsuleIsolation(tags: readonly string[], read = isolationLedgerReader()): CapsuleWorkspace {
  let result: CapsuleWorkspace = { level: 'L0', tag: tags[0] ?? 'missing-tags' };
  if (!tags.length) return { level: 'L3', tag: 'missing-tags' };
  for (const tag of tags) {
    const rule = policy.tags[tag];
    if (!rule) return { level: 'L3', tag: `unknown:${tag}` };
    const level = policy.levels[bounded(rule, read)]!;
    if (policy.levels.indexOf(level) > policy.levels.indexOf(result.level)) result = { level, tag };
  }
  return result;
}
export function isolationTags(params: Readonly<Record<string, unknown>>, read: IsolationReader): string[] {
  const tags = Array.isArray(params.isolationTags) ? params.isolationTags.map(String) : [];
  if (Array.isArray(params.files)) for (const path of params.files.map(String)) {
    if (posix.isAbsolute(path) || win32.isAbsolute(path) || path.startsWith('~/') || path.split('/').includes('..')) tags.unshift('risk:host-env');
    for (const [tag, rule] of Object.entries(policy.tags)) if (rule.glob && new Bun.Glob(rule.glob).match(path)) tags.push(tag);
  }
  if (params.security4 !== undefined && params.security4 !== 'none') tags.push('risk:security4');
  if (typeof params.expectedMinutes === 'number' && params.expectedMinutes > bounded(policy.duration, read)) tags.push('risk:long');
  return tags;
}
/** The conductor's question: may HQ hand this level to a subagent now? No ledger row is the closed answer (the lowest level), so dropping or
 *  expiring the value never opens code writing. A pad has no copy of the ledger: it obeys the level HQ chose, within subagentMayHold. */
export const subagentCeilingAllows = (level: IsolationLevel, read: IsolationReader): boolean => subagentMayHold(level, read)
  && policy.levels.indexOf(level) <= bounded(policy.max_subagent, read);
/** False when the operating ceiling (capsule.isolation.max_subagent_level) or L3 keeps this level away from subagents. */
export const subagentMayHold = (level: IsolationLevel, read: IsolationReader): boolean => policy.levels.includes(level) && level !== 'L3'
  && policy.levels.indexOf(level) <= bounded(policy.max_subagent, read, policy.max_subagent.max);
export function validateSubagentWorkspace(w: CapsuleWorkspace, read: IsolationReader): void {
  if (!subagentMayHold(w.level, read))
    throw new Error(JSON.stringify({ code: 'workspace-requires-child-harness', ...w }));
}
/** Pool boundary: immutable, git-free root pinned until release. On owner loss, retain while a workspace ledger row references its lower. */
export interface SnapshotLease { root: string; release(): void | Promise<void> }
export interface IsolationPorts {
  read?: IsolationReader;
  acquireSnapshot?: (repo: string, base: string, stateRoot: string) => Promise<SnapshotLease>;
  record?: (row: CapsuleWorkspace & { goal: string; root: string | null }) => void;
}
export function recordCapsuleWorkspace(stateRoot: string, row: CapsuleWorkspace & { goal: string; root: string | null }): void {
  mkdirSync(stateRoot, { recursive: true });
  appendFileSync(join(stateRoot, 'capsule-workspace.jsonl'), JSON.stringify(row) + '\n');
}
/** Catalog and dispatch are both restricted: an invented tool call also receives a typed refusal. */
export function isolationCatalog(base: Omit<AgentSpawnOpts, 'prompt' | 'label'>, w: CapsuleWorkspace, root: string): Omit<AgentSpawnOpts, 'prompt' | 'label'> {
  if (w.level === 'L2a' || w.level === 'L2b') return base;
  const tools = w.level === 'L1' ? [...snapshotToolSpecs] : [];
  return { ...base, tools, definition: { ...base.definition, tools: tools.map(t => t.name) }, async dispatchTool(name, args) {
    const refusal = { code: 'workspace-tool-refused', level: w.level, tool: name };
    if (w.level !== 'L1') return refusal;
    try { return runSnapshotTool(root, name, args) ?? refusal; } catch { return refusal; }
  } };
}
