import { spawnSync } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { hostname } from 'node:os';
import { parse as parseYaml } from 'yaml';
import type { Database } from 'bun:sqlite';
import { debug } from '../debug/log.js';
import { emitDecision } from '../live/detail-switch.js';
import { cronMatches } from '../domains/cron-match.js';
import { resolveTimeZone } from '../time/time-zone.js';
import { inventoryCrontab, listSchedules, openSchedulesDb, type ScheduleRow } from '../domains/schedule-registry.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { getUserConfig } from '../user-config/reader.js';
import type { UserConfig } from '../user-config/types.js';
import { runGraph, type GraphRunState } from '../graph-runner/runner.js';
import { FENCE_ROLES } from '../hq/hq.js';
import { dueBefore } from './schedule-due.js';
import type { CheckEntry } from './checker-contract.js';
import type { LoopEntry, LoopRoot, LoopRun, LoopStage } from './registry-contract.js';
export type { LoopEntry, LoopRoot, LoopRun, LoopStage } from './registry-contract.js';
export {
  findSupervisorLoopByRef,
  loadSupervisorLoopYamls,
  parseSupervisorLoopYaml,
  simulateSupervisorLoopTick,
  type SupervisorDecisionTier,
  type SupervisorLoopManifest,
  type SupervisorLoopPolicy,
  type SupervisorLoopTickInput,
  type SupervisorLoopTickResult,
} from './supervisor-loop-registry.js';
import { readUnreadCount } from '../msg/msg-store.js';
import { loopMessageRoute, SEAT_MESSAGE_ROUTES, type LoopReplyBody, type MessageWake } from './msg-address.js';
import { resolveWake, type WakeDeps, type WakeResolution } from './msg-wake.js';
import {
  registerGraphTriggerDispatchBinding,
  type GraphTriggerDispatchBindingInput,
  type RegisteredGraphTriggerDispatchBinding,
} from './graph-trigger-dispatch-lease.js';
export {
  claimGraphTriggerDispatchLease,
  getGraphTriggerDispatchBinding,
  getGraphTriggerDispatchBinding as getGraphTriggerRun,
  listGraphTriggerDispatchBindings,
  listGraphTriggerDispatchBindings as listGraphTriggerRuns,
  renewGraphTriggerDispatchLease,
  releaseGraphTriggerDispatchLease,
} from './graph-trigger-dispatch-lease.js';
export type {
  GraphTriggerDispatchBindingRecord,
  GraphTriggerDispatchLease,
  GraphTriggerDispatchLeaseClaim,
  GraphTriggerDispatchLeaseInput,
} from './graph-trigger-dispatch-lease.js';

const LOOP_STAGES: readonly LoopStage[] = ['proposed', 'shadow', 'live', 'retiring', 'retired'];

export interface GraphTriggerRunRegistration extends GraphTriggerDispatchBindingInput {}

export interface RegisteredGraphTriggerRun extends RegisteredGraphTriggerDispatchBinding {}

/** The loop registry exposes the same durable binding used by dispatch leases. */
export function registerGraphTriggerRun(input: GraphTriggerRunRegistration, options: {
  registryRoot?: string;
  stateRoot?: string;
  createRunId?: () => string;
} = {}): RegisteredGraphTriggerRun {
  const registration = registerGraphTriggerDispatchBinding(input, {
    ...(options.registryRoot ? { registryRoot: options.registryRoot } : {}),
    ...(options.stateRoot ? { stateRoot: options.stateRoot } : {}),
    ...(options.createRunId ? { createRunId: options.createRunId } : {}),
  });
  debug.log('loops.registry', 'graph-trigger-registered', {
    graphId: registration.graphId, runId: registration.runId, created: registration.created,
  });
  return registration;
}

export interface LoopRegistryOptions {
  root?: string;
  stateRoot?: string;
  now?: Date;
  /** Inject a parsed config for isolated inventory checks. */
  config?: UserConfig;
  /** An already-inventoried registry; keeps focused tests isolated. */
  schedules?: ScheduleRow[];
  scheduleAction?: (action: 'create' | 'enable' | 'disable', args: Record<string, unknown>) => Promise<unknown>;
  /** Home used to expand `~`/`$HOME` in cron redirects; tests inject a temp dir instead of writing the real HOME. */
  home?: string;
  /** Seat wake resolution (pty manifest ⊕ seat folders); tests inject fixed rows. */
  wakeDeps?: WakeDeps;
}

function messageFields(id: string, stateRoot: string): { msgAddress: string | null; replyBody: LoopReplyBody; wake: MessageWake; wakeSource?: WakeResolution['source']; unreadCount: number | null } {
  const route = loopMessageRoute(id);
  return { ...route, ...(route.msgAddress ? { wakeSource: 'loop-table' as const } : {}), unreadCount: route.msgAddress ? readUnreadCount(route.msgAddress, join(stateRoot, 'msg', 'messages.db')) : null };
}

/** A seat row is addressed by its seat; its wake path is resolved on this host (pty name → herdr pane → 모름). */
function seatMessageFields(seat: string, stateRoot: string, wakeDeps?: WakeDeps): { msgAddress: string; replyBody: LoopReplyBody; wake: MessageWake; wakeSource: WakeResolution['source']; unreadCount: number | null } {
  const wake = resolveWake(seat, wakeDeps);
  return { msgAddress: seat, replyBody: 'agent', wake: wake.wake, wakeSource: wake.source,
    unreadCount: readUnreadCount(seat, join(stateRoot, 'msg', 'messages.db')) };
}

function graphFiles(dir: string): string[] {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return entries.flatMap(e => e.isDirectory() ? graphFiles(join(dir, e.name)) : e.isFile() && /\.ya?ml$/.test(e.name) ? [join(dir, e.name)] : []).sort();
}

/** A wrapper cron that runs the graph itself declares its loop with a trailing `# elanous-loop=<graph_id>` comment. */
const LOOP_MARKER = /#\s*elanous-loop=([A-Za-z0-9][\w.-]*)\s*$/;

/** Match only the actual graph CLI invocation, not a filename mentioned in a shell argument. */
export function graphJobMatches(command: string | null, file: string, root: string, graphId?: string): boolean {
  if (!command) return false;
  if (graphId && command.match(LOOP_MARKER)?.[1] === graphId) return true;
  for (const segment of shellSegments(command)) {
    for (const words of launchedCommands(segment)) {
      const { script, args } = launchedScript(words);
      if (!isElanousExecutable(script)) continue;
      const graph = args[0]?.text === '--test' ? (args[1]?.text === 'graph' ? 1 : 2)
        : args[0]?.text.startsWith('--test=') ? 1 : 0;
      if (args[graph]?.text !== 'graph' || args[graph + 1]?.text !== 'run' || !args[graph + 2]) continue;
      const arg = args[graph + 2]!.text;
      if (resolve(root, arg) === file || (isAbsolute(arg) && resolve(arg) === file)) return true;
    }
  }
  return false;
}

/** `cron_entry` identifies the script actually launched by cron, not text in another command's arguments. */
function cronEntryMatches(command: string | null, entry: string): boolean {
  if (!command) return false;
  return shellSegments(command).some(segment => launchedCommands(segment).some(words => {
    let index = 0;
    if (/(?:^|\/)(?:bun|node)$/.test(words[0]?.text ?? '') && /(?:^|\/)cron-run\.ts$/.test(words[1]?.text ?? '')) {
      index = words.findIndex(word => word.text === '--shell') + 1;
      if (index === 0) return false;
    }
    if (/(?:^|\/)(?:sh|bash|zsh)$/.test(words[index]?.text ?? '')) index++;
    const script = words[index]?.text;
    return !!script && /\.sh$/.test(script) && (script === entry || script.endsWith(`/${entry}`));
  }));
}

function recentRuns(id: string, stateRoot: string, count = 5): LoopRun[] {
  const dir = join(stateRoot, 'graph-runs', id);
  let files: string[];
  try { files = readdirSync(dir).filter(f => f.endsWith('.json') && !f.endsWith('.decision.json')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return files.map(file => ({ file, at: statSync(join(dir, file)).mtimeMs }))
    .sort((a, b) => b.at - a.at).slice(0, count).map(({ file, at }) => {
      const path = join(dir, file);
      const state = JSON.parse(readFileSync(path, 'utf8')) as GraphRunState;
      if (state.graphId !== id) throw new Error(`graph run identity mismatch: ${path}`);
      const start = state.startedAt ? Date.parse(state.startedAt) : NaN;
      const end = state.finishedAt ? Date.parse(state.finishedAt) : NaN;
      return { at: state.startedAt ?? new Date(at).toISOString(), status: state.status, path, runId: state.runId,
        failedNodes: state.nodes.filter(n => !n.ok || !!n.error).map(n => n.nodeId),
        durationMs: Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null };
    });
}

export function nextLoopFire(cron: string, now: Date): string | null {
  if (cron.trim().split(/\s+/).length !== 5) return null;
  let minute = Math.floor(now.getTime() / 60000) * 60000 + 60000;
  const timeZone = resolveTimeZone().timeZone;
  // Covers leap years and annual cron expressions; a nonmatching expression stays unknown.
  for (let i = 0; i < 527040; i++, minute += 60000) {
    if (cronMatches(cron, new Date(minute), { timeZone })) return new Date(minute).toISOString();
  }
  return null;
}

function schedules(opts: LoopRegistryOptions): ScheduleRow[] {
  if (opts.schedules) return opts.schedules;
  const db: Database = openSchedulesDb();
  try {
    inventoryCrontab(db);
    return listSchedules(db);
  } finally { db.close(); }
}

type OwnerSource = NonNullable<LoopEntry['ownerSource']>;
function resolveOwner(id: string, title: string, config: UserConfig, header?: unknown, seat?: string, seatSource: OwnerSource = 'seat'): { owner: string; ownerSource: OwnerSource } {
  if (typeof header === 'string' && /^(OP|TC|MK|UX|RES)$/.test(header)) return { owner: header, ownerSource: 'header' };
  const owners = config.loops?.owners;
  const configured = owners && (Object.hasOwn(owners, id) ? owners[id] : Object.hasOwn(owners, title) ? owners[title] : undefined);
  if (configured) return { owner: configured, ownerSource: 'config' };
  if (seat) return { owner: seat, ownerSource: seatSource };
  return { owner: config.loops?.defaultOwner ?? 'OP', ownerSource: 'default' };
}

/** Output redirects in the installed cron line (including a quoted hq-fence payload) estimate runs, not success. */
function cronLogMtime(command: string, home: string = homedir()): { at?: string; targets: number } {
  const expandHome = (path: string) => path.replace(/^~(?=\/)/, home).replace(/^\$HOME(?=\/)/, home);
  const operand = String.raw`(?:'([^']+)'|"([^"]+)"|([^\s;|&'"<>]+))`;
  const cdPattern = new RegExp(String.raw`(?:^|[\s'"])cd\s+${operand}\s*&&`, 'g');
  const redirectPattern = new RegExp(String.raw`(?:[12]|&)?>{1,2}\s*${operand}`, 'g');
  const cds: Array<{ index: number; cwd: string }> = [];
  for (const match of command.matchAll(cdPattern)) {
    const path = expandHome(match[1] ?? match[2] ?? match[3]!);
    cds.push({ index: match.index, cwd: resolve(cds.at(-1)?.cwd ?? home, path) });
  }
  let latest: number | undefined;
  let targets = 0;
  for (const match of command.matchAll(redirectPattern)) {
    const path = expandHome(match[1] ?? match[2] ?? match[3]!);
    if (path === '/dev/null') continue;
    const cwd = [...cds].reverse().find(cd => cd.index < match.index)?.cwd ?? home;
    const target = resolve(cwd, path);
    targets++;
    try {
      const stat = statSync(target);
      if (stat.isFile()) latest = Math.max(latest ?? -Infinity, stat.mtimeMs);
    } catch (error) {
      debug.log('loops.registry', 'cron-log-unavailable', { path: target, error: String(error) });
    }
  }
  if (latest === undefined) debug.log('loops.registry', 'cron-log-unavailable', { command, targets, reason: 'no-output-files' });
  return { at: latest === undefined ? undefined : new Date(latest).toISOString(), targets };
}

/** Where loop graphs live and where their cron line `cd`s — the same rule as the other elanous crons:
 *  the installed package when there is one, else this checkout. Never the caller's cwd: a loop started
 *  from a disposable worktree would schedule a cron into a directory that is about to disappear (🅣 09-29). */
export function defaultLoopRoot(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { installedCronRoot, repoRoot } = require('../domains/schedule-registry.js') as typeof import('../domains/schedule-registry.js');
  return installedCronRoot() ?? repoRoot();
}

/** Two ROOTs (조율자 · 수호자) ⊕ the three kingdoms (federation 11-23: 판정국 · 발행국 · 자원국) — release-rocket declares 발행국.
 *  A loop whose header root is not here is left out of the registry (graph-invalid-root), so its trigger never fires —
 *  registry-shipped-roots.test.ts keeps every shipped graph inside this list (12-05: fleet-conductor `root: DSP` → supply 0). */
export const LOOP_ROOTS = ['조율자', '수호자', '판정국', '발행국', '자원국'] as const;

const warnedLegacyRoots = new Set<string>();

export function listLoops(opts: LoopRegistryOptions = {}): LoopEntry[] {
  const root = resolve(opts.root ?? defaultLoopRoot());
  const stateRoot = opts.stateRoot ?? effectiveInstanceRoot();
  const rows = schedules(opts);
  const config = opts.config ?? getUserConfig();
  const loops: LoopEntry[] = [];
  for (const file of graphFiles(join(root, 'graphs'))) {
    let doc: Record<string, unknown> | null;
    try { doc = parseYaml(readFileSync(file, 'utf8')) as Record<string, unknown> | null; }
    catch (error) {
      debug.log('loops.registry', 'graph-read-failed', { file, error: String(error) });
      continue;
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) || typeof doc.graph_id !== 'string' || !doc.graph_id) continue;
    const header = doc.loop && typeof doc.loop === 'object' && !Array.isArray(doc.loop) ? doc.loop as Record<string, unknown> : null;
    const trigger = header?.trigger && typeof header.trigger === 'object' && !Array.isArray(header.trigger) ? header.trigger as Record<string, unknown> : null;
    const declaredCron = typeof trigger?.cron === 'string' ? trigger.cron : null;
    const events = Array.isArray(trigger?.events) ? trigger.events.filter((e): e is string => typeof e === 'string') : [];
    const cronEntry = typeof doc.cron_entry === 'string' && doc.cron_entry.length ? doc.cron_entry : null;
    const entryRows = cronEntry ? rows.filter(row => cronEntryMatches(row.command, cronEntry) && row.source === 'crontab' && row.run_via === 'crontab' && row.disabled_reason !== 'vanished') : [];
    const matched = rows.filter(row => (graphJobMatches(row.command, file, root, doc.graph_id as string) || entryRows.includes(row)) && row.source === 'crontab' && row.run_via === 'crontab' && row.disabled_reason !== 'vanished');
    if (entryRows.length) debug.log('loops.registry', 'cron-entry-match', { id: doc.graph_id, jobs: entryRows.map(row => row.id) });
    if (!declaredCron && !events.length && !matched.length) continue;
    if (!/^[a-zA-Z0-9][\w.-]*$/.test(doc.graph_id)) throw new Error(`unsafe loop graph_id: ${doc.graph_id}`);
    if (loops.some(loop => loop.id === doc.graph_id)) throw new Error(`duplicate loop graph_id: ${doc.graph_id}`);
    if (header?.root != null && !(LOOP_ROOTS as readonly string[]).includes(String(header.root))) {
      debug.log('loops.registry', 'graph-invalid-root', { id: doc.graph_id, root: String(header.root), file });
      continue;
    }
    if (header?.stage !== undefined && (typeof header.stage !== 'string' || !LOOP_STAGES.includes(header.stage as LoopStage))) {
      debug.log('loops.registry', 'graph-invalid-stage', { id: doc.graph_id, stage: String(header.stage), file });
      continue;
    }
    if (header?.root == null && !warnedLegacyRoots.has(file)) {
      warnedLegacyRoots.add(file);
      debug.log('loops.registry', 'legacy-root-missing', { id: doc.graph_id, file });
    }
    const jobs = matched.map(row => ({ id: row.id, cron: row.cron, enabled: !!row.enabled,
      ...(entryRows.includes(row) ? { entryScript: true } : {}) }));
    const active = matched.filter(row => !!row.enabled && !!row.cron);
    const next = active.map(row => nextLoopFire(row.cron!, opts.now ?? new Date())).filter((v): v is string => v !== null).sort()[0] ?? null;
    const title = typeof header?.title === 'string' ? header.title : doc.graph_id;
    const entry: LoopEntry = { id: doc.graph_id, title, ...messageFields(doc.graph_id, stateRoot),
      description: typeof header?.description === 'string' ? header.description : null,
      ...(typeof header?.parent === 'string' ? { parent: header.parent } : {}),
      ...(header?.root === '조율자' || header?.root === '수호자' ? { root: header.root } : {}),
      ...(typeof header?.purpose === 'string' ? { purpose: header.purpose } : {}),
      ...(typeof header?.stage === 'string' ? { stage: header.stage as LoopStage } : {}),
      ...resolveOwner(doc.graph_id, title, config, header?.owner),
      mode: typeof header?.mode === 'string' ? header.mode : null, file: relative(root, file),
      trigger: { cron: declaredCron, events }, jobs, enabled: matched.some(row => !!row.enabled),
      lastRun: recentRuns(doc.graph_id, stateRoot, 1)[0] ?? null, nextRun: next };
    loops.push(entry);
  }
  debug.log('loops.registry', 'list', { count: loops.length });
  return loops;
}

export interface AllLoopEntry extends CheckEntry {
  parent?: LoopEntry['parent'];
  root?: LoopEntry['root'];
  purpose?: LoopEntry['purpose'];
  stage?: LoopEntry['stage'];
  msgAddress?: string | null;
  replyBody?: LoopReplyBody;
  wake?: MessageWake;
  /** Where `wake` came from — `unresolved` is «모름», not a measured absence. */
  wakeSource?: WakeResolution['source'];
  unreadCount?: number | null;
  kind: 'graph' | 'seat' | 'cron-shell' | 'orchestrator' | 'unregistered';
  title: string;
  cron?: string;
  command?: string;
  /** True when the cron's fire gaps vary (e.g. `0 9,17 * * *`); `expectEveryMinutes` is then the longest gap. */
  cronIrregular?: boolean;
  fenceRole?: string;
  host?: string;
  observationCategory?: string;
}

/** Inspect only words of the launched command. Quoted arguments are kept whole, not searched for flags. */
function launchedWords(command: string): Array<{ text: string; quoted: boolean }> {
  const launched = command.replace(/^cd\s+(?:'[^']*'|"[^"]*"|\S+)\s*&&\s*/, '');
  const words: Array<{ text: string; quoted: boolean }> = [];
  let text = '';
  let quoted = false;
  let quote: string | null = null;
  for (let i = 0; i < launched.length; i++) {
    const ch = launched[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < launched.length) text += launched[++i];
      else text += ch;
    } else if (ch === "'" || ch === '"') { quote = ch; quoted = true; }
    else if (ch === '\\' && i + 1 < launched.length) { text += launched[++i]; }
    else if (ch === ';' || ch === '|' || ch === '&') break;
    else if (/\s/.test(ch)) {
      if (text || quoted) { words.push({ text, quoted }); text = ''; quoted = false; }
    } else text += ch;
  }
  if (text || quoted) words.push({ text, quoted });
  return words;
}

type LaunchWord = { text: string; quoted: boolean };

function isElanousExecutable(script: string): boolean {
  return /^(?:eln|elanous|elanous\.mjs)$/.test(script.split('/').pop() ?? '');
}

/** Skip only leading global CLI options, leaving the action words untouched. */
function elanousActionStart(args: LaunchWord[]): number {
  let start = 0;
  while (args[start] && !args[start]!.quoted) {
    const option = args[start]!.text;
    if (option === '--test' || option.startsWith('--test=')) { start++; continue; }
    if (option === '--config-dir' || option === '--state-dir' || option === '--state-root') { start += 2; continue; }
    if (option.startsWith('--config-dir=') || option.startsWith('--state-dir=') || option.startsWith('--state-root=')) { start++; continue; }
    break;
  }
  return start;
}

/** Include every launched segment of a wrapper's quoted shell payload, in execution order. */
function launchedCommandsWithFence(command: string): Array<{ words: LaunchWord[]; fenceRole?: string }> {
  const launches: Array<{ words: LaunchWord[]; fenceRole?: string }> = [];
  launchedCommand(command, undefined, (words, fenceRole) => { if (words.length) launches.push({ words, ...(fenceRole ? { fenceRole } : {}) }); });
  return launches;
}

function launchedCommands(command: string): LaunchWord[][] {
  return launchedCommandsWithFence(command).map(({ words }) => words);
}

/** Only executable-prefix wrappers are stripped; a quoted argument mentioning a loop is not a launch. */
function launchedCommand(command: string, onFence?: (role: string) => void,
  onLaunch?: (words: LaunchWord[], fenceRole?: string) => void, inheritedFenceRole?: string): LaunchWord[] {
  const words = launchedWords(command);
  let activeFenceRole = inheritedFenceRole;
  const markFence = (role: string) => { activeFenceRole = role; onFence?.(role); };
  const wrappers: Record<string, { values: readonly string[]; positionals: number }> = {
    env: { values: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string'], positionals: 0 },
    flock: { values: ['-w', '--wait', '-E', '--conflict-exit-code'], positionals: 1 },
    nice: { values: ['-n', '--adjustment'], positionals: 0 },
    timeout: { values: ['-s', '--signal', '-k', '--kill-after'], positionals: 1 },
    'hq-fence': { values: [], positionals: 0 },
  };
  let offset = 0;
  while (offset < words.length) {
    if (!words[offset]!.quoted && /^[A-Za-z_][A-Za-z_0-9]*=/.test(words[offset]!.text)) {
      offset++;
      continue;
    }
    if (/(?:^|\/)(?:bun|node)$/.test(words[offset]?.text ?? '')
      && /(?:^|\/)cron-run\.ts$/.test(words[offset + 1]?.text ?? '')
      && words[offset + 2]?.text === '--schedule-id' && words[offset + 4]?.text === '--shell') {
      offset += 5;
      continue;
    }
    const name = words[offset]!.text.split('/').pop()!;
    const spec = wrappers[name];
    if (!spec || words[offset]!.quoted) {
      const { script, args } = launchedScript(words.slice(offset));
      const actionStart = isElanousExecutable(script) ? elanousActionStart(args) : 0;
      const actionArgs = args.slice(actionStart);
      if (!isElanousExecutable(script) || actionArgs[0]?.text !== 'hq' || actionArgs[1]?.text !== 'fence') break;
      const separator = actionArgs.findIndex(word => word.text === '--' && !word.quoted);
      if (separator < 0) break;
      for (let i = 2; i < separator; i++) {
        const role = actionArgs[i]?.text === '--role' && i + 1 < separator ? actionArgs[i + 1]?.text
          : actionArgs[i]?.text.startsWith('--role=') ? actionArgs[i]!.text.slice('--role='.length) : undefined;
        if (role) { markFence(role); break; }
      }
      offset = words.length - actionArgs.length + separator + 1;
      continue;
    }
    if (name === 'hq-fence') {
      let commandAt = offset + 1;
      if (words[commandAt]?.text === '--role' && !words[commandAt]?.quoted) {
        const role = words[commandAt + 1]?.text;
        if (role && FENCE_ROLES.includes(role as typeof FENCE_ROLES[number])) {
          markFence(role);
          commandAt += words[commandAt + 2]?.text === '--' ? 3 : 2;
        }
      } else if (FENCE_ROLES.includes(words[commandAt]?.text as typeof FENCE_ROLES[number]) && !words[commandAt]?.quoted) {
        markFence(words[commandAt]!.text);
        commandAt++;
      }
      if (words[commandAt]?.quoted && words[commandAt]!.text.includes(' ')) {
        const parts = shellSegments(words[commandAt]!.text);
        for (const part of parts.slice(0, -1)) {
          launchedCommand(part, onFence, onLaunch, activeFenceRole);
        }
        return launchedCommand(parts.at(-1) ?? '', onFence, onLaunch, activeFenceRole);
      }
      offset = commandAt;
      continue;
    }
    let index = offset + 1;
    while (index < words.length) {
      const word = words[index]!;
      if (word.text === '--' && !word.quoted) { index++; break; }
      if (name === 'env' && /^[A-Za-z_][A-Za-z_0-9]*=/.test(word.text)) { index++; continue; }
      if (name === 'nice' && /^-\d+$/.test(word.text) && !word.quoted) { index++; continue; }
      if (!word.text.startsWith('-') || word.quoted) break;
      const flag = word.text.split('=')[0]!;
      index += spec.values.includes(flag) && !word.text.includes('=') ? 2 : 1;
    }
    index += spec.positionals;
    if (name === 'flock' && words[index]?.text === '-c' && !words[index]?.quoted) {
      const payload = words[index + 1]?.text;
      if (!payload) return [];
      // The payload is its own shell line: each segment may launch a loop.
      const parts = shellSegments(payload);
      for (const part of parts.slice(0, -1)) {
        launchedCommand(part, onFence, onLaunch, activeFenceRole);
      }
      return launchedCommand(parts.at(-1) ?? '', onFence, onLaunch, activeFenceRole);
    }
    if (index >= words.length) break;
    offset = index;
  }
  const launch = words.slice(offset);
  if (launch.length) onLaunch?.(launch, activeFenceRole);
  return launch;
}

/** Split a shell line at top-level `&&`, `||`, `;` and `|` only — separators inside quotes stay in their word. */
export function shellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      current += ch;
      if (ch === '\\' && quote === '"' && i + 1 < command.length) { current += command[++i]; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) { current += ch + command[++i]; continue; }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    const two = command.slice(i, i + 2);
    if (two === '&&' || two === '||') { segments.push(current); current = ''; i++; continue; }
    if (ch === ';' || ch === '|' || ch === '\n') { segments.push(current); current = ''; continue; }
    current += ch;
  }
  segments.push(current);
  return segments.map(segment => segment.trim()).filter(Boolean);
}

function cronFenceRole(command: string): string | undefined {
  for (const segment of shellSegments(command)) {
    let role: string | undefined;
    launchedCommand(segment, value => { role = value; });
    if (role) return role;
  }
  return undefined;
}

function fenceCommandTitle(command: string, role: string): string | undefined {
  const launches = shellSegments(command).flatMap(segment => launchedCommands(segment));
  const inner = launches.at(-1);
  if (!inner?.length) return undefined;
  const { script, args } = launchedScript(inner);
  const executable = script.split('/').pop();
  const action = elanousCronName(command) ?? (executable === 'git' ? [executable, args[0]?.text].filter(Boolean).join(' ')
    : /^(?:sh|bash|zsh)$/.test(executable ?? '') ? args[0]?.text.split('/').pop() : executable);
  return action ? `${action} (hq-fence ${role})` : undefined;
}

function launchedScript(words: LaunchWord[]): { script: string; args: LaunchWord[] } {
  const offset = /^(?:.*\/)?(?:bun|node)$/.test(words[0]?.text ?? '') ? 1 : 0;
  return { script: words[offset]?.text ?? '', args: words.slice(offset + 1) };
}

/** Return each launched action with its own fence role; one fenced segment cannot cover a sibling. */
export function cronLaunchedActionsWithFence(command: string): Array<{ script: string; args: string[]; fenceRole?: string }> {
  return shellSegments(command).flatMap(segment => launchedCommandsWithFence(segment).map(({ words, fenceRole }) => {
    const { script, args } = launchedScript(words);
    return { script, args: args.slice(isElanousExecutable(script) ? elanousActionStart(args) : 0).map(word => word.text),
      ...(fenceRole ? { fenceRole } : {}) };
  }));
}

/** Recognize direct .sh execution or sh/bash/zsh with option flags and a script or -c payload. */
function isCronShellCommand(command: string): boolean {
  return shellSegments(command).some(segment => launchedCommands(segment).some(words => {
    const executable = words[0]?.text ?? '';
    if (/\.sh$/.test(executable)) return true;
    if (!/(?:^|\/)(?:sh|bash|zsh)$/.test(executable)) return false;
    let index = 1;
    let inline = false;
    while (words[index] && /^-[a-zA-Z]+$/.test(words[index]!.text) && !words[index]!.quoted) {
      inline ||= words[index]!.text.includes('c');
      index++;
    }
    if (words[index]?.text === '--') index++;
    return !!words[index] && (inline || /\.sh$/.test(words[index]!.text));
  }));
}

function launchedSeat(command: string): string | undefined {
  for (const segment of shellSegments(command)) {
    for (const words of launchedCommands(segment)) {
      const { script, args } = launchedScript(words);
      const named = script.match(/(?:^|\/)(op|tc|mk|ux)-seat(?:\.[\w-]+)?$/i)?.[1];
      if (named) return named.toUpperCase();
      if (!/(?:^|\/)seat-loop(?:\.[\w-]+)?$/i.test(script)) continue;
      for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg.quoted) continue;
        const seat = arg.text === '--seat' ? (!args[i + 1]?.quoted ? args[i + 1]?.text : undefined)
          : arg.text.startsWith('--seat=') ? arg.text.slice('--seat='.length) : undefined;
        if (seat && /^(OP|TC|MK|UX)$/i.test(seat)) return seat.toUpperCase();
      }
    }
  }
  return undefined;
}

function seatLoopCommand(command: string): { seat?: string; matched: boolean } {
  for (const segment of shellSegments(command)) {
    for (const words of launchedCommands(segment)) {
      const { script, args } = launchedScript(words);
      if (!isElanousExecutable(script)) continue;
      const action = args.slice(elanousActionStart(args));
      if (action[0]?.quoted || action[0]?.text !== 'seat' || action[1]?.quoted || action[1]?.text !== 'loop') continue;
      if (!action.slice(2).some(word => !word.quoted && word.text === '--once')) continue;
      const seatAt = action.findIndex((word, index) => index >= 2 && !word.quoted && word.text === '--seat');
      const seat = seatAt >= 0 && !action[seatAt + 1]?.quoted ? action[seatAt + 1]?.text
        : action.slice(2).find(word => !word.quoted && word.text.startsWith('--seat='))?.text.slice('--seat='.length);
      return { matched: true, ...(seat && /^(OP|TC|MK|UX)$/.test(seat) ? { seat } : {}) };
    }
  }
  return { matched: false };
}

function launchedOrchestrator(command: string): boolean {
  return shellSegments(command).some(segment => launchedCommands(segment).some(words =>
    /(?:^|\/)(?:\w+-)?orchestrator(?:\.[\w-]+)?$/i.test(launchedScript(words).script)));
}

/** Name only recognizable CLI entry points. Unknown actions remain visible via the unregistered cron warning. */
function elanousCronName(command: string): string | undefined {
  const known = new Set(['hq', 'harness', 'card', 'loop', 'graph', 'config', 'logs', 'where', '--version']);
  for (const segment of shellSegments(command)) {
    for (const words of launchedCommands(segment)) {
      const { script, args } = launchedScript(words);
      if (!isElanousExecutable(script)) continue;
      const start = elanousActionStart(args);
      const first = args[start];
      const second = args[start + 1];
      if (!first || first.quoted || !first.text || !known.has(first.text)) continue;
      return second && !second.quoted && !second.text.startsWith('-') && !/^(?:\d*>|\d*>>|<|<<|&>|\|)$/.test(second.text)
        ? `${first.text} ${second.text}` : first.text;
    }
  }
  return undefined;
}

/** Number only unclaimed named jobs, in installed schedule order, for inventory and warning lookup alike. */
function namedCronIds(rows: ScheduleRow[], graphClaimed: Set<string>): Map<string, string> {
  const counts = new Map<string, number>();
  const ids = new Map<string, string>();
  const candidates = rows.filter(row => !graphClaimed.has(row.id) && row.source === 'crontab'
    && row.run_via === 'crontab' && row.disabled_reason !== 'vanished'
    && !launchedSeat(row.command ?? '') && !seatLoopCommand(row.command ?? '').matched && !launchedOrchestrator(row.command ?? '')
    && !isCronShellCommand(row.command ?? '') && !!elanousCronName(row.command ?? ''));
  // Reserve the existing owner-key slots before assigning newly recognized commands.
  const established = (command: string): boolean => {
    const name = elanousCronName(command);
    if (!name) return false;
    if (name === 'harness queue') return /\bqueue\s+tick\b/.test(command);
    return ['hq heartbeat', 'hq arbiter-check', 'card intake-scan', 'loop status', 'loop list'].includes(name);
  };
  for (const row of [...candidates.filter(row => established(row.command ?? '')),
    ...candidates.filter(row => !established(row.command ?? ''))]) {
    const name = elanousCronName(row.command ?? '')!;
    const base = `elanous:${name.replace(/\s+/g, '-')}`;
    const count = (counts.get(base) ?? 0) + 1;
    counts.set(base, count);
    ids.set(row.id, `${base}${count > 1 ? `-${count}` : ''}`);
  }
  return ids;
}

/** Gaps between consecutive actual fires, rather than a guess based on cron text. A cron whose gaps vary
 *  (e.g. `0 9,17 * * *` = 8h then 16h) is irregular: report the longest gap so «late» never fires early. */
const CRON_PERIOD_SAMPLES = 8;
function cronPeriod(cron: string | null, now: Date): { minutes: number; irregular: boolean } | undefined {
  if (!cron) return undefined;
  const fires: number[] = [];
  let at = now;
  for (let i = 0; i <= CRON_PERIOD_SAMPLES; i++) {
    const next = nextLoopFire(cron, at);
    if (!next) break;
    fires.push(Date.parse(next));
    at = new Date(next);
  }
  if (fires.length < 2) return undefined;
  const gaps = fires.slice(1).map((fire, i) => (fire - fires[i]!) / 60_000);
  const longest = Math.max(...gaps);
  return { minutes: longest, irregular: gaps.some(gap => gap !== gaps[0]) };
}

function periodFields(period: { minutes: number; irregular: boolean } | undefined): Pick<AllLoopEntry, 'expectEveryMinutes' | 'cronIrregular'> {
  if (!period) return {};
  return { expectEveryMinutes: period.minutes, ...(period.irregular ? { cronIrregular: true } : {}) };
}

/** Inventory all installed loop agents without changing the graph-only `listLoops` contract. */
export function listAllLoops(opts: LoopRegistryOptions = {}): AllLoopEntry[] {
  const now = opts.now ?? new Date();
  const config = opts.config ?? getUserConfig();
  const rows = schedules(opts).filter(row => row.source === 'crontab' && row.run_via === 'crontab' && row.disabled_reason !== 'vanished');
  const graphOpts = { ...opts, now, schedules: rows };
  const graphLoops = listLoops(graphOpts);
  const claimed = new Set<string>();
  const all: AllLoopEntry[] = graphLoops.map(loop => {
    for (const job of loop.jobs) claimed.add(job.id);
    // The installed job's cron is what actually runs — a disabled install still beats the declared trigger.
    const cron = loop.jobs.find(job => job.enabled && job.cron)?.cron ?? loop.jobs.find(job => job.cron)?.cron ?? loop.trigger.cron;
    const runs = recentRuns(loop.id, opts.stateRoot ?? effectiveInstanceRoot());
    const lastRun = runs[0] ?? null;
    const period = cronPeriod(cron, now);
    const dueAt = cron ? dueBefore(cron, now) : null;
    const installed = rows.filter(row => loop.jobs.some(item => item.id === row.id));
    const fenceRole = installed.map(row => cronFenceRole(row.command ?? '')).find((role): role is string => !!role);
    const graphDoc = parseYaml(readFileSync(join(resolve(opts.root ?? defaultLoopRoot()), loop.file), 'utf8')) as Record<string, unknown> | null;
    const header = graphDoc?.loop && typeof graphDoc.loop === 'object' && !Array.isArray(graphDoc.loop)
      ? graphDoc.loop as Record<string, unknown> : {};
    const declaredHost = typeof header.host === 'string' && header.host ? header.host : undefined;
    const declaredCategory = typeof header.observationCategory === 'string' && header.observationCategory ? header.observationCategory : undefined;
    return { kind: 'graph', id: loop.id, title: loop.title, owner: loop.owner ?? undefined, ownerSource: loop.ownerSource,
      ...(loop.parent ? { parent: loop.parent } : {}), ...(loop.root ? { root: loop.root } : {}),
      ...(loop.purpose ? { purpose: loop.purpose } : {}), ...(loop.stage ? { stage: loop.stage } : {}),
      msgAddress: loop.msgAddress, replyBody: loop.replyBody, wake: loop.wake, ...(loop.wakeSource ? { wakeSource: loop.wakeSource } : {}), unreadCount: loop.unreadCount,
      ...(declaredHost || installed.length ? { host: declaredHost ?? hostname() } : {}),
      observationCategory: declaredCategory ?? 'graph.runner',
      ...(fenceRole ? { fenceRole } : {}),
      mode: loop.mode ?? undefined, enabled: loop.enabled, registered: loop.jobs.length > 0,
      ...(cron ? { cron } : {}), ...periodFields(period),
      ...(dueAt ? { dueAt } : {}),
      ...(lastRun ? { lastRunAt: lastRun.at, lastStatus: lastRun.status } : {}),
      recentStatuses: runs.map(run => run.status) };
  });
  const namedIds = namedCronIds(rows, claimed);
  const seatOf = new Map<AllLoopEntry, string>();
  for (const row of rows) {
    if (claimed.has(row.id)) continue;
    const command = row.command ?? '';
    const seat = launchedSeat(command);
    const seatArg = seatLoopCommand(command).seat;
    const orchestrator = launchedOrchestrator(command);
    const shell = isCronShellCommand(command);
    const namedId = namedIds.get(row.id);
    const fenceRole = cronFenceRole(command);
    const fencedGitPush = fenceRole === 'git-push' && fenceCommandTitle(command, fenceRole) === 'git push (hq-fence git-push)';
    const kind: AllLoopEntry['kind'] = seat || seatArg ? 'seat' : orchestrator ? 'orchestrator' : 'cron-shell';
    if (kind === 'cron-shell' && !shell && !namedId && !fencedGitPush) continue;
    const cron = row.cron;
    const period = cronPeriod(cron, now);
    const dueAt = cron ? dueBefore(cron, now) : null;
    const id = seatArg ? `elanous:seat-loop:${seatArg}` : seat ? `${seat.toLowerCase()}-seat:${row.id}` : namedId ?? row.id;
    if (seatArg && all.some(entry => entry.id === id)) continue;
    const title = seatArg ? `${seatArg} seat loop` : seat ? `${seat} seat` : row.note || (fenceRole ? fenceCommandTitle(command, fenceRole) : undefined) || (namedId ? elanousCronName(command) : undefined) || row.name;
    const { at: logMtime, targets } = (kind === 'cron-shell' || seatArg) && command ? cronLogMtime(command, opts.home) : { at: undefined, targets: 0 };
    const recorded = row.last_run && Number.isFinite(Date.parse(row.last_run)) ? row.last_run : undefined;
    const picked = logMtime && (!recorded || Date.parse(logMtime) >= Date.parse(recorded)) ? 'log-mtime'
      : recorded ? 'registry' : 'none';
    debug.log('loops.registry', 'cron-last-run', { id, targets, picked });
    const pushed: AllLoopEntry = { kind, id, title,
      ...resolveOwner(id, title, config, undefined, seatArg ?? seat, seatArg ? 'seat-arg' : 'seat'), ...(fenceRole ? { fenceRole } : {}),
      host: hostname(), observationCategory: row.category,
      enabled: !!row.enabled, registered: true,
      ...(cron ? { cron } : {}), ...(command ? { command } : {}),
      ...periodFields(period),
      ...(dueAt ? { dueAt } : {}),
      ...(picked === 'log-mtime' ? { lastRunAt: logMtime, evidence: picked }
        : picked === 'registry' ? { lastRunAt: recorded, evidence: picked } : {}),
      ...(row.last_status ? { lastStatus: row.last_status } : {}),
      recentStatuses: row.last_status ? [row.last_status] : [] };
    all.push(pushed);
    const seatName = (seatArg ?? seat)?.toUpperCase();
    // 선언된 자리 줄만 자리 주소로 공개한다 — 모르는 `--seat FOO` 는 종전처럼 주소 없음.
    if (kind === 'seat' && seatName && Object.hasOwn(SEAT_MESSAGE_ROUTES, seatName)) seatOf.set(pushed, seatName);
  }
  const warnings = unregisteredCronLoops(all, graphOpts);
  for (const row of warnings) {
    const title = `미등록: ${row.command ?? row.id}`;
    all.push({ kind: 'unregistered', id: row.id, title,
      ...resolveOwner(row.id, title, config), host: hostname(), observationCategory: row.category,
      enabled: !!row.enabled, registered: false,
      ...(row.cron ? { cron: row.cron } : {}), ...(row.command ? { command: row.command } : {}),
      ...periodFields(cronPeriod(row.cron, now)), recentStatuses: [] });
  }
  const bySource: Record<OwnerSource, number> = { header: 0, config: 0, seat: 0, 'seat-arg': 0, default: 0 };
  for (const loop of all) bySource[loop.ownerSource!]++;
  debug.log('loop.check', 'ownership', { total: all.length, bySource });
  debug.log('loops.registry', 'list-all', { count: all.length });
  const stateRoot = opts.stateRoot ?? effectiveInstanceRoot();
  return all.map(entry => entry.kind === 'graph' ? entry
    : seatOf.has(entry) ? { ...entry, ...seatMessageFields(seatOf.get(entry)!, stateRoot, opts.wakeDeps) }
      : { ...entry, ...messageFields(entry.id, stateRoot) });
}

/** An unclaimed cron line with any elanous marker must surface as an unregistered warning. */
function looksElanousRelated(command: string): boolean {
  return /(?:^|[^\w.-])(?:elanous(?:\.mjs)?|eln|hq-fence)(?=$|[^\w.-])|(?:^|\/)\.elanous(?:\/|$)/i.test(command);
}

/** Crontab elanous loop launches not represented by any graph, seat, shell or orchestrator row. */
export function unregisteredCronLoops(entries: AllLoopEntry[], opts: LoopRegistryOptions = {}): ScheduleRow[] {
  const graphJobs = new Map(listLoops(opts).map(loop => [loop.id, loop.jobs.map(job => job.id)]));
  const rows = schedules(opts);
  const graphClaimed = new Set([...graphJobs.values()].flat());
  const namedRows = new Map([...namedCronIds(rows, graphClaimed)].map(([rowId, name]) => [name, rowId]));
  const accounted = entries.flatMap(entry => entry.kind === 'graph'
    ? graphJobs.get(entry.id) ?? []
    : entry.kind === 'unregistered' ? []
      : [entry.kind === 'seat' && entry.id.startsWith('elanous:seat-loop:')
        ? rows.find(row => row.command === entry.command && row.cron === entry.cron)?.id ?? entry.id
        : entry.kind === 'seat' ? entry.id.slice(entry.id.indexOf(':') + 1)
          : namedRows.get(entry.id) ?? entry.id]);
  const claimed = new Set(accounted);
  const related = rows.filter(row => row.source === 'crontab' && row.run_via === 'crontab'
    && row.disabled_reason !== 'vanished' && row.disabled_reason !== 'manual'
    && !!row.cron && looksElanousRelated(row.command ?? ''));
  const warnings = related.filter(row => !claimed.has(row.id));
  const relatedIds = new Set(related.map(row => row.id));
  const registeredCount = accounted.filter(id => relatedIds.has(id)).length;
  const counts = new Map<string, number>();
  for (const id of accounted) counts.set(id, (counts.get(id) ?? 0) + 1);
  const lines = related.filter(row => (counts.get(row.id) ?? 0) > 1);
  if (related.length !== registeredCount + warnings.length || lines.length) {
    debug.log('loops.registry', 'unaccounted', { lines: lines.map(row => row.raw ?? row.command ?? row.id) });
    for (const row of lines) if (!warnings.includes(row)) warnings.push(row);
  }
  return warnings;
}

/** Newest-first run history of one loop without re-listing the registry (health reads a longer window than `loop status`). */
export function loopRecentRuns(id: string, opts: LoopRegistryOptions = {}, count = 5): LoopRun[] {
  return recentRuns(id, opts.stateRoot ?? effectiveInstanceRoot(), count);
}

export function loopStatus(id: string, opts: LoopRegistryOptions = {}): LoopEntry & { recentRuns: LoopRun[] } {
  const loop = listLoops(opts).find(entry => entry.id === id);
  if (!loop) throw new Error(`loop not found: ${id}`);
  const recent = recentRuns(id, opts.stateRoot ?? effectiveInstanceRoot());
  debug.log('loops.registry', 'status', { id, runs: recent.length });
  return { ...loop, recentRuns: recent };
}

/** The crontab line a loop runs — same shape as the other elanous crons: cron starts in $HOME with a thin PATH,
 *  so a bare `elanous graph run <relative file>` fails silently every tick (09-29 steward). */
export function loopCronLogPath(id: string, stateRoot = effectiveInstanceRoot()): string {
  if (!stateRoot.trim() || !isAbsolute(stateRoot) || /[\r\n%\0]/.test(stateRoot)) throw new Error('invalid loop cron stateRoot');
  return join(stateRoot, 'loop-logs', `elanous-loop-${id.replace(/[^\w.-]/g, '_')}.log`);
}

export function loopCronCommand(id: string, file: string, root: string, bun = process.execPath, stateRoot = effectiveInstanceRoot()): string {
  // Cron interprets percent and newline before the shell, even inside quotes.
  const q = (value: string) => {
    if (/[\r\n%\0]/.test(value)) throw new Error('invalid cron command path');
    return /^[\w./@+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
  };
  // JUD #117698: the registered line must not let the shell open the loop log — no `>>` anywhere.
  // The eln wrapper owns the guarded open (openLoopLogFile) and connects the graph child's stdout
  // and stderr to that descriptor; the trailing marker keeps crontab inventory bound to the loop.
  if (!/^[a-zA-Z0-9][\w.-]*$/.test(id)) throw new Error('invalid cron command loop id');
  return `cd ${q(root)} && ${q(bun)} bin/elanous.mjs loop cron ${q(id)} --graph ${q(file)} --state-root ${q(stateRoot)} # elanous-loop=${id}`;
}

/** Run one loop's graph cron through the guarded open: openLoopLogFile owns the log target and the
 *  graph child's stdout+stderr both land on that descriptor — the old line's `>> … 2>&1` without the
 *  shell ever touching the file. Returns the child's exit status for the caller to propagate. */
export function runLoopCron(id: string, file: string, stateRoot: string, deps: { bun?: string; graphArgs?: string[]; spawn?: typeof spawnSync } = {}): number {
  ensureLoopLogsDir(stateRoot);
  const fd = openLoopLogFile(loopCronLogPath(id, stateRoot));
  try {
    const child = (deps.spawn ?? spawnSync)(deps.bun ?? process.execPath, deps.graphArgs ?? ['bin/elanous.mjs', 'graph', 'run', file], { stdio: ['ignore', fd, fd] });
    return child.status ?? 1;
  } finally { closeSync(fd); }
}

/** A loop log target that is a symlink, a non-regular object, foreign-owned, or writable beyond the owner.
 *  Registration-time string checks cannot guarantee where cron later writes, so every open goes through here. */
export class LoopLogTargetError extends Error {
  constructor(reason: string) {
    super(`unsafe loop log target: ${reason}`);
    this.name = 'LoopLogTargetError';
  }
}

// Group/world write bits: loop cron logs are single-user files; anything broader is a planted target.
const LOOP_LOG_GROUP_WRITE_MASK = 0o022;
// O_NOFOLLOW refuses to open a symlinked leaf; O_NONBLOCK keeps a planted FIFO from blocking the open.
const LOOP_LOG_OPEN_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function assertOwnedByCurrentUser(stats: Stats, what: string): void {
  const euid = process.geteuid?.() ?? -1;
  if (stats.uid !== euid) throw new LoopLogTargetError(`${what} is owned by uid ${stats.uid}, not the current user (euid ${euid})`);
}

function assertOwnerOnlyWritable(stats: Stats, what: string): void {
  if (stats.mode & LOOP_LOG_GROUP_WRITE_MASK) throw new LoopLogTargetError(`${what} is writable by group/others (mode 0${stats.mode.toString(8)})`);
}

function assertSafeDirectory(path: string, stats: Stats): void {
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw new LoopLogTargetError(`${path} is not a real directory`);
  assertOwnedByCurrentUser(stats, path);
  assertOwnerOnlyWritable(stats, path);
}

/** Reject a leaf that exists but is not a plain owner-only file (symlink, FIFO, socket, …). */
function assertSafeExistingLogFile(path: string, stats: Stats): void {
  if (stats.isSymbolicLink() || !stats.isFile()) throw new LoopLogTargetError(`${path} is a ${stats.isSymbolicLink() ? 'symlink' : 'non-regular object'}, not a regular log file`);
  assertOwnedByCurrentUser(stats, path);
  assertOwnerOnlyWritable(stats, path);
}

/** Create `stateRoot/loop-logs` behind a barrier: existing components must be real directories we own. */
export function ensureLoopLogsDir(stateRoot: string): string {
  const dir = join(stateRoot, 'loop-logs');
  for (const path of [stateRoot, dir]) {
    let stats: Stats;
    try { stats = lstatSync(path); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    assertSafeDirectory(path, stats);
  }
  mkdirSync(dir, { recursive: true });
  assertSafeDirectory(dir, lstatSync(dir)); // what we actually have now — mkdir follows a symlink planted mid-call
  return dir;
}

/** Fail-closed validation of an already-existing log leaf (registration barrier). No-op when the log does not exist yet. */
export function guardLoopLogFile(logPath: string): void {
  let stats: Stats;
  try { stats = lstatSync(logPath); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  assertSafeExistingLogFile(logPath, stats);
}

/** Open a loop log for append with an open-time barrier: the parent must be a real owned directory,
 *  the leaf must not be a symlink (O_NOFOLLOW), and what the fd points at must be an owner-only regular file. */
export function openLoopLogFile(logPath: string): number {
  assertSafeDirectory(dirname(logPath), lstatSync(dirname(logPath)));
  guardLoopLogFile(logPath);
  const fd = openSync(logPath, LOOP_LOG_OPEN_FLAGS, 0o644);
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) throw new LoopLogTargetError(`${logPath} resolved to a non-regular object`);
    assertOwnedByCurrentUser(stats, logPath);
    assertOwnerOnlyWritable(stats, logPath);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** Append one chunk to a loop's cron log through the open-time barrier. Returns the log path. */
export function appendLoopLog(id: string, text: string, stateRoot = effectiveInstanceRoot()): string {
  const logPath = loopCronLogPath(id, stateRoot);
  ensureLoopLogsDir(stateRoot);
  const fd = openLoopLogFile(logPath);
  try { writeSync(fd, text); } finally { closeSync(fd); }
  return logPath;
}

export async function setLoopEnabled(id: string, enabled: boolean, yes = false, opts: LoopRegistryOptions = {}): Promise<unknown> {
  const loop = loopStatus(id, opts);
  const action = enabled ? 'start' : 'stop';
  // A trigger-registry graph is fired by the one `loop trigger tick` entry; a second direct graph cron would
  // bypass its dedupe, goal check, and shadow→live cutover.
  const header = (parseYaml(readFileSync(join(resolve(opts.root ?? defaultLoopRoot()), loop.file), 'utf8')) as { loop?: { managed_by?: unknown } } | null)?.loop;
  if (header?.managed_by === 'trigger-registry')
    throw new Error(`loop ${id} is managed by the graph trigger registry — use: eln loop trigger register / install`);
  if (enabled) {
    // SCHEDULER-CRON-PORT-ALL: also refuse re-arming a legacy loop cron once ported into graph-trigger-registry.db.
    const stateRoot = opts.stateRoot ?? effectiveInstanceRoot();
    const { openTriggerRegistry, triggerRegistryPath } = await import('./trigger-registry.js');
    const regPath = triggerRegistryPath(stateRoot);
    if (existsSync(regPath)) {
      const regDb = openTriggerRegistry(stateRoot);
      try {
        const active = regDb.query(`SELECT stage FROM graph_trigger_registry WHERE graph_id = ? AND stage != 'retired'`).get(id) as { stage?: string } | null;
        if (active) {
          throw new Error(`loop ${id} is managed by the graph trigger registry (${active.stage}) — use: eln loop trigger register / install`);
        }
      } finally { regDb.close(); }
    }
  }
  if (!loop.jobs.length && (!enabled || !loop.trigger.cron)) throw new Error(`loop ${id} has no cron job to ${action}`);
  // Registration creates a new cron; toggling an already installed legacy cron remains supported.
  if (enabled && !loop.jobs.length && !loop.root) throw new Error(`loop ${id} requires root (조율자|수호자) for new registration`);
  const pending = loop.jobs.filter(job => job.enabled !== enabled);
  const entryScript = loop.jobs.some(job => job.entryScript);
  const entryLabel = entryScript ? { entryScript: true } : {};
  if (!pending.length && loop.jobs.length) return { action, id, changed: false, enabled: loop.enabled, ...entryLabel };
  const changes = loop.jobs.length ? pending.map(job => ({ action: enabled ? 'enable' : 'disable', id: job.id })) :
    [{ action: 'create', cron: loop.trigger.cron, command: loopCronCommand(id, loop.file, resolve(opts.root ?? defaultLoopRoot()), process.execPath, opts.stateRoot) }];
  if (!yes) return { action, id, dryRun: true, changes, ...entryLabel, note: 'Apply with --yes (crontab backup).' };
  // Registration-time barrier: refuse to install the cron when the log target or its directory is a
  // symlink, foreign-owned, non-regular, or over-permissive — string checks cannot see a later swap.
  if (!loop.jobs.length) {
    const logStateRoot = opts.stateRoot ?? effectiveInstanceRoot();
    ensureLoopLogsDir(logStateRoot);
    guardLoopLogFile(loopCronLogPath(id, logStateRoot));
  }
  const dispatch = opts.scheduleAction ?? (async (kind: 'create' | 'enable' | 'disable', args: Record<string, unknown>) => {
    const { dispatchScheduleManage } = await import('../domains/schedule-manage-tool.js');
    return dispatchScheduleManage({ action: kind, ...args });
  });
  const results = [];
  for (const change of changes) {
    const { action: kind, ...args } = change;
    const result = await dispatch(kind as 'create' | 'enable' | 'disable', args);
    if (result && typeof result === 'object' && 'error' in result) throw new Error(String(result.error));
    results.push(result);
  }
  debug.log('loops.registry', action, { id, changes });
  emitDecision({ kind: 'ROUTE', what: `루프 ${enabled ? '켬' : '끔'}: ${id}`, reason: enabled ? '사용자 요청으로 예약 발화 활성화' : '사용자 요청으로 예약 발화 일시 중지', purpose: '루프 라이프사이클 제어', target: id });
  return { action, id, changed: true, results, ...entryLabel };
}

export async function runLoop(id: string, dryRun = false, opts: LoopRegistryOptions = {}): Promise<GraphRunState> {
  const loop = loopStatus(id, opts);
  debug.log('loops.registry', 'run', { id, dryRun });
  return runGraph(join(resolve(opts.root ?? defaultLoopRoot()), loop.file), { dryRun, deps: { root: opts.stateRoot ?? effectiveInstanceRoot() } });
}
