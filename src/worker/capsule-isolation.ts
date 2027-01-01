// Observation: workspace ledger + fleet event. Decision: max YAML tag floors / ledger values.
// Recovery: typed refusals hand L3 to child harness; absent snapshot port never exposes a mutable repo.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { parse } from 'yaml';
import { resolveOpsValues } from '../kit/ops-values/live.js';
import type { AgentSpawnOpts } from '../agent/types.js';
import { readsOnly } from './capsule-tools.js';
import { runSnapshotTool, snapshotToolSpecs } from './capsule-snapshot-tools.js';
export type IsolationLevel = 'L0' | 'L1' | 'L2a' | 'L2b' | 'L3';
export interface CapsuleWorkspace { readonly level: IsolationLevel; readonly tag: string }
export type CopyOnWriteBackend = 'clonefile' | 'overlay' | 'fuse-overlayfs' | 'reflink' | 'copy';

export interface CopyOnWriteBackendSelection {
  readonly platform: NodeJS.Platform | string;
  readonly uid?: number;
  readonly available: readonly CopyOnWriteBackend[];
}

/**
 * Pick a backend that can write above a sealed snapshot without making the
 * lower tree writable. Linux overlayfs needs a privileged mount; an
 * unprivileged capsule must therefore prefer fuse-overlayfs and skip a bare
 * overlayfs probe when fuse is absent. The caller supplies probes so this
 * decision stays deterministic and does not turn a failed mount into success.
 */
export function selectSealedLowerCowBackend(input: CopyOnWriteBackendSelection): CopyOnWriteBackend | null {
  const available = new Set(input.available);
  if (input.platform === 'darwin') {
    if (available.has('clonefile')) return 'clonefile';
    if (available.has('copy')) return 'copy';
    return null;
  }
  if (input.platform === 'win32') return available.has('copy') ? 'copy' : null;
  if (input.platform === 'linux') {
    const privileged = input.uid === undefined || input.uid === 0;
    if (privileged && available.has('overlay')) return 'overlay';
    if (!privileged && available.has('fuse-overlayfs')) return 'fuse-overlayfs';
    if (available.has('reflink')) return 'reflink';
    if (available.has('copy')) return 'copy';
    return null;
  }
  return available.has('copy') ? 'copy' : null;
}

export const selectCopyOnWriteBackend = selectSealedLowerCowBackend;
const LEVELS: readonly IsolationLevel[] = ['L0', 'L1', 'L2a', 'L2b', 'L3'];
export function maxIsolationLevel(a?: unknown, b?: unknown): IsolationLevel | undefined {
  const ia = typeof a === 'string' ? LEVELS.indexOf(a as IsolationLevel) : -1;
  const ib = typeof b === 'string' ? LEVELS.indexOf(b as IsolationLevel) : -1;
  const best = Math.max(ia, ib);
  return best >= 0 ? LEVELS[best] : undefined;
}
type Bound = { key: string; min: number; max: number; glob?: string; forVerb?: string; exceptVerbs?: string[] };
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
    if (!Object.hasOwn(policy.tags, tag) || !rule) return { level: 'L3', tag: `unknown:${tag}` };
    const level = policy.levels[bounded(rule, read)]!;
    if (policy.levels.indexOf(level) > policy.levels.indexOf(result.level)) result = { level, tag };
  }
  return result;
}
export function isolationTags(params: Readonly<Record<string, unknown>>, read: IsolationReader): string[] {
  const tags = Array.isArray(params.isolationTags) ? params.isolationTags.map(String) : [];
  if (typeof params.verb === 'string' && params.verb.trim() && !tags.some(t => t.startsWith('verb:'))) tags.push(`verb:${params.verb.trim().toLowerCase()}`);
  const verbs = tags.filter(t => t.startsWith('verb:')).map(t => t.slice(5).toLowerCase());
  if (Array.isArray(params.files)) for (const path of params.files.map(String)) {
    const normalized = path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
    if (posix.isAbsolute(path) || win32.isAbsolute(path) || path.startsWith('~/') || normalized.split('/').includes('..') || /^[A-Za-z]:\//.test(normalized)) tags.unshift('risk:host-env');
    for (const [tag, rule] of Object.entries(policy.tags)) {
      if (rule.forVerb && !verbs.includes(rule.forVerb)) continue;
      if (verbs.length && verbs.every(v => rule.exceptVerbs?.includes(v))) continue;
      if (rule.glob && new Bun.Glob(rule.glob).match(normalized)) tags.push(tag);
    }
  }
  if (params.security4 !== undefined && params.security4 !== 'none') tags.push('risk:security4');
  if (typeof params.expectedMinutes === 'number' && params.expectedMinutes > bounded(policy.duration, read, policy.duration.max)) tags.push('risk:long');
  return tags;
}
/** SAME-GUARD-AT-THE-DESK (12-30): a contract row with any class but `none`, `unknown` too, is no work for a subagent. The server refuses it there;
 *  the desk that places the goal asks this same question, so such a goal goes to a child harness at once (12-30: 11 were sent to a server first). */
export const contractIsGuarded = (contract?: { readonly core: readonly { readonly security4: string }[] } | null): boolean =>
  (contract?.core ?? []).some(c => c.security4 !== 'none');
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
/** One-step upward promotion on the isolation ladder (L0 -> L1 -> L2a -> L2b -> L3 -> null). */
export function promoteIsolationStep(level: IsolationLevel): IsolationLevel | null {
  const index = policy.levels.indexOf(level);
  if (index < 0 || index + 1 >= policy.levels.length) return null;
  return policy.levels[index + 1]!;
}
const SERVICE_START_PATTERNS: readonly RegExp[] = [
  /\bsystemctl\s+(?:start|restart|reload|enable)\b/i,
  /\bservice\s+\S+\s+(?:start|restart|reload)\b/i,
  /\blaunchctl\s+(?:load|bootstrap|start|kickstart)\b/i,
  /\bdocker(?:\s+compose)?\s+(?:up|start)\b/i,
  /\bdocker\s+run\b(?=.*(?:-d\b|--detach\b))/i,
  /\b(?:pm2|supervisorctl)\s+(?:start|restart)\b/i,
  /(?:^|[;&|]\s*)(?:setsid|nohup)\s+/i,
];
/** Return a promotion reason when an L2b tool call crosses an L3 effect boundary (e.g., service start). */
export function l2bPromotionReason(toolName: string, args: Readonly<Record<string, unknown>>): string | null {
  if (toolName !== 'Bash' && toolName !== 'PtyShell') return null;
  const cmd = typeof args.command === 'string' ? args.command : typeof args.cmd === 'string' ? args.cmd : '';
  if (!cmd) return null;
  return SERVICE_START_PATTERNS.some(re => re.test(cmd)) ? 'service-start' : null;
}
/** Pool boundary: immutable, git-free root pinned until release. On owner loss, retain while a workspace ledger row references its lower. */
export interface SnapshotLease { root: string; snapshotHit?: boolean; release(): void | Promise<void> }
export type CapsuleWorkspaceRow = CapsuleWorkspace & {
  readonly goal: string;
  readonly backend?: string;
  readonly root: string | null;
  readonly kind?: 'workspace' | 'tool-refused' | 'watch';
  readonly overReach?: boolean | number;
  readonly tool?: string;
  readonly line?: string;
  readonly runId?: string;
  readonly receipt?: string;
  readonly writeToolCalls?: number;
};
export interface IsolationPorts {
  read?: IsolationReader;
  acquireSnapshot?: (repo: string, base: string, stateRoot: string, workspace: CapsuleWorkspace) => Promise<SnapshotLease>;
  record?: (row: CapsuleWorkspaceRow) => void;
  cowBackend?: import('./capsule-cow.js').CowBackendKind;
  measureHost?: () => import('./fleet-batch-capacity.js').BatchHost;
  testSlotWaitMs?: { readonly maxWaitMs: number; readonly pollMs: number };
  testPeakMb?: number;
  testSlotGate?: import('./capsule-cow.js').TestSlotGate;
  /** ASK-THE-DOCTOR: what a body asks before it ends blocked (absent: nobody; the live driver asks over the relay) */
  askDoctor?: import('./ask-doctor.js').AskDoctor;
}
export function recordCapsuleWorkspace(stateRoot: string, row: CapsuleWorkspaceRow): void {
  mkdirSync(stateRoot, { recursive: true });
  appendFileSync(join(stateRoot, 'capsule-workspace.jsonl'), JSON.stringify(row) + '\n');
}
export const L0_LEDGER_READ_TOOLS: ReadonlySet<string> = new Set([
  'logs_query', 'ops_status', 'self_recall', 'memory_recall',
  'release_status', 'ops_seats', 'decisions_pending', 'proact_meter', 'context_now',
]);
export interface IsolationToolRefusal {
  readonly level: IsolationLevel;
  readonly tool: string;
  readonly overReach: boolean;
  readonly line: string;
}
export interface IsolationCatalogOptions {
  readonly allowedReadTools?: ReadonlySet<string>;
  readonly onRefusal?: (info: IsolationToolRefusal) => void;
}
/** Catalog and dispatch are both restricted: an invented tool call also receives a typed refusal. */
export function isolationCatalog(
  base: Omit<AgentSpawnOpts, 'prompt' | 'label'>,
  w: CapsuleWorkspace,
  root: string,
  options?: IsolationCatalogOptions,
): Omit<AgentSpawnOpts, 'prompt' | 'label'> {
  if (w.level === 'L2a' || w.level === 'L2b') return base;
  if (w.level === 'L0') {
    const allowed = options?.allowedReadTools ?? L0_LEDGER_READ_TOOLS;
    const tools = (base.tools ?? []).filter(t => allowed.has(t.name));
    const names = new Set(tools.map(t => t.name));
    const refuse = (name: string) => {
      const line = `workspace-tool-refused: L0 disallows ${name} (over-reach)`;
      options?.onRefusal?.({ level: w.level, tool: name, overReach: true, line });
      return line;
    };
    return { ...base, tools, definition: { ...base.definition, tools: tools.map(t => t.name) }, async dispatchTool(name, args) {
      if (names.has(name) && base.dispatchTool && !(name === 'memory_recall' && args.restoreId !== undefined)) {
        return base.dispatchTool(name, args);
      }
      return refuse(name);
    }, async onUnlistedTool(name) {
      return refuse(name);
    } };
  }
  const given = (base.tools ?? []).filter(t => readsOnly(t.name));
  const tools = [...(w.level === 'L1' ? snapshotToolSpecs : []), ...given];
  const refuseUnknownTool = (tool: string) => ({ code: 'workspace-tool-refused', level: w.level, tool });
  return { ...base, tools, refuseUnknownTool, definition: { ...base.definition, tools: tools.map(t => t.name) }, async dispatchTool(name, args, signal) {
    const refusal = refuseUnknownTool(name);
    if (given.some(t => t.name === name)) return base.dispatchTool!(name, args, signal);
    if (w.level !== 'L1') return refusal;
    try { return runSnapshotTool(root, name, args) ?? refusal; } catch { return refusal; }
  } };
}
