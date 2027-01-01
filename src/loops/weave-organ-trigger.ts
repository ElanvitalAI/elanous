// WEAVE-ORGAN-SIGNAL-TRIGGER (0.4.13 · 내부 문서 `WEAVE-DYNAMIC-ELAN` §1 ⓖ · §5e · §6): weaves and organs signal each other
// through the trigger registry — a weave end `weave:<id>.done` starts the next weave (W11 → W24) or forms an organ, and an organ
// event `organ:<id>.<type>` fires a weave. No new execution path: the existing external-event ingress
// (graph-runner/graph-events.ts dispatchDeclaredGraphExternalEvent → loops/graph-trigger-dispatch.ts → runGraph) with its durable
// registry dedupe (same dedupeKey = the same run), aimed at v2 weaves that declare `loop.trigger.events: [<type>]`.
//
// S: ⓖ (WEAVE-DYNAMIC-ELAN §1) — «a template continues from another template's event» (W11 earnings deck → W24 video briefing) and
//    «the investment organ subscribes to the news organ» — had no wire: a weave end raised nothing, organ events stayed in their file.
// C: a chain must fire once per event (a redelivered done must not start a second briefing or form a second organ).
// Q: which existing door carries a weave/organ event to the weaves that declared it, deduplicated?
// A: two event builders (weave done · organ line) with stable dedupe keys ⊕ one router over the weaves that declare the type.
//    The organ side forms through the weave: the target weave's `call: organ:<id>@^1` node (WEAVE-ORGAN-NODE) takes the units from
//    the event payload. `weave:<id>.done` is also an organ form source (kit/elan-organ/sources.ts) for organs run by their own tick:
//    each announced done is one pending unit, recorded once per run.
//
// 세 얼굴: 관측 = the trigger registry rows (one per dedupeKey) ⊕ the routed runs ⊕ `<state>/elan-organ/weave-done/<id>.jsonl` /
//          판단 근거 = the target weave's `loop.trigger.events` (YAML) / 수복과 인계 = a redelivery is `duplicate`, never a second run;
//          a target that fails to start is reported per target (the other targets still run).
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { GraphExternalTriggerDispatchResult, GraphExternalTriggerEvent } from '../graph-runner/graph-events.js';
import type { GraphRunOptions, GraphRunState } from '../graph-runner/runner-types.js';
import { weaveDonePath } from '../kit/elan-organ/weave-done.js';

export type WeaveSignalEvent = GraphExternalTriggerEvent;

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function lastJson(text: unknown): Record<string, unknown> | undefined {
  if (isMap(text)) return text;
  if (typeof text !== 'string') return undefined;
  for (const line of text.trim().split('\n').reverse()) {
    try { const v = JSON.parse(line) as unknown; if (isMap(v)) return v; } catch { /* not JSON */ }
  }
  return undefined;
}

/** The weave's end result: the `result` of the last executed node that produced one (the terminal gate carries none). */
export function weaveResult(state: Pick<GraphRunState, 'nodes'>): unknown {
  for (const record of [...state.nodes].reverse()) {
    if (!record.ok || !record.executed) continue;
    const value = lastJson(record.output);
    if (value && Object.hasOwn(value, 'result')) return value.result;
  }
  return null;
}

/** The weaves this run's start event already passed through (a chain started by `weave:<x>.done` carries x, x's own chain …). */
export function weaveChainOf(state: Pick<GraphRunState, 'input'>): string[] {
  const weave = isMap(state.input) && isMap(state.input.weave) ? state.input.weave : null;
  const chain = weave && Array.isArray(weave.chain) ? weave.chain.filter((x): x is string => typeof x === 'string') : [];
  return weave && typeof weave.graphId === 'string' ? [...chain, weave.graphId] : chain;
}

/** `weave:<id>.done` for a weave run that ended done — dedupeKey = the run (a redelivered end is the same event). The payload
 *  carries the chain so far: a weave that is already in its own chain does not announce again (A → B → A stops at the second A). */
export function weaveDoneEvent(state: Pick<GraphRunState, 'graphId' | 'runId' | 'status' | 'nodes' | 'input'>, at: Date): WeaveSignalEvent | null {
  if (state.status !== 'done') return null;
  const chain = weaveChainOf(state);
  if (chain.includes(state.graphId)) return null;
  return { eventId: `weave:${state.graphId}#${state.runId}.done`, type: `weave:${state.graphId}.done`, dedupeKey: `weave:${state.graphId}#${state.runId}`,
    at: at.toISOString(), payload: { weave: { graphId: state.graphId, runId: state.runId, result: weaveResult(state), chain } } };
}

/** One organ-event@1 line as `organ:<id>.<type>` — dedupeKey = organ ⊕ generation ⊕ sequence (the line's identity). */
export function organSignalEvent(line: { readonly organ: string; readonly gen: number; readonly seq: number; readonly type: string; readonly at: string } & Record<string, unknown>): WeaveSignalEvent {
  return { eventId: `organ:${line.organ}#g${line.gen}:${line.seq}`, type: `organ:${line.organ}.${line.type}`,
    dedupeKey: `organ:${line.organ}#g${line.gen}:${line.seq}`, at: line.at, sequence: line.seq, payload: { organEvent: { ...line } } };
}

function yamlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name.startsWith('.') ? [] : yamlFiles(path);
    return entry.isFile() && /\.ya?ml$/iu.test(entry.name) ? [path] : [];
  });
}

interface CachedWeaveTarget {
  readonly path: string;
  readonly graphId: string;
  readonly events: readonly string[];
}

// Re-parsing 1000+ YAML files under graphs/ on every weave-done or organ-signal dispatch pinned CPU
// for ~1s per event and timed out multi-seed SimKit runs (ELAN-HSC-POOL-6-EVENT). Cache each directory's
// parsed v2 trigger declarations by path+content sha256 fingerprint so edits, additions, and removals
// are observed on the very next call while unchanged trees skip YAML parsing.
const weaveTargetCache = new Map<string, { fingerprint: string; targets: readonly CachedWeaveTarget[] }>();

function declaredWeaveTargetsInDir(dir: string): readonly CachedWeaveTarget[] {
  const files = yamlFiles(dir).sort();
  const contents = files.map((file) => {
    const raw = readFileSync(file);
    const digest = createHash('sha256').update(raw).digest('hex');
    return { file, raw, digest };
  });
  const fingerprint = contents.map((entry) => `${entry.file}\0${entry.digest}`).join('\n');
  const cached = weaveTargetCache.get(dir);
  if (cached?.fingerprint === fingerprint) return cached.targets;
  const targets: CachedWeaveTarget[] = [];
  for (const { file, raw } of contents) {
    let doc: unknown;
    try { doc = parseYaml(raw.toString('utf8')); } catch { continue; }
    if (!isMap(doc) || doc.apiVersion !== 'elanous.dev/graph/v2' || !isMap(doc.loop) || !isMap(doc.loop.trigger) || !isMap(doc.graph)) continue;
    const events = doc.loop.trigger.events;
    if (Array.isArray(events) && typeof doc.graph.id === 'string') {
      targets.push({ path: file, graphId: doc.graph.id, events: events.filter((e): e is string => typeof e === 'string') });
    }
  }
  weaveTargetCache.set(dir, { fingerprint, targets });
  return targets;
}

/** v2 weaves under `dirs` that declare `type` in `loop.trigger.events` (a file that does not parse is skipped, never fatal). */
export function declaredWeaveTargets(dirs: readonly string[], type: string): Array<{ readonly path: string; readonly graphId: string }> {
  const out: Array<{ path: string; graphId: string }> = [];
  for (const dir of dirs) {
    for (const target of declaredWeaveTargetsInDir(dir)) {
      if (target.events.includes(type)) out.push({ path: target.path, graphId: target.graphId });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** The weaves an event already passed through (its source weave ⊕ that weave's own chain) — never started again by it. */
function eventChain(event: WeaveSignalEvent): string[] {
  const weave = isMap(event.payload.weave) ? event.payload.weave : null;
  if (!weave) return [];
  const chain = Array.isArray(weave.chain) ? weave.chain.filter((x): x is string => typeof x === 'string') : [];
  return typeof weave.graphId === 'string' ? [...chain, weave.graphId] : chain;
}

export interface WeaveSignalRouting {
  /** Where the target weaves live (the loop root's graphs/ · the member's own graphs/). */
  readonly targetDirs: readonly string[];
  readonly registryRoot: string;
  readonly stateRoot: string;
  readonly graphRunOptions?: Pick<GraphRunOptions, 'quiet' | 'deps'>;
}

export interface RoutedSignal { readonly target: string; readonly result?: GraphExternalTriggerDispatchResult; readonly error?: string; readonly skipped?: string }

/** Deliver one event to every weave that declares it — each through the deduplicating external-event ingress. */
export async function routeWeaveSignal(event: WeaveSignalEvent, routing: WeaveSignalRouting): Promise<RoutedSignal[]> {
  const { dispatchDeclaredGraphExternalEvent } = await import('../graph-runner/graph-events.js');
  const out: RoutedSignal[] = [];
  const chain = eventChain(event);
  for (const { path: target, graphId } of declaredWeaveTargets(routing.targetDirs, event.type)) {
    // a chain that would come back to a weave it already passed through stops (A → B → A)
    if (chain.includes(graphId)) { out.push({ target, skipped: `${graphId} is already in this chain (${chain.join(' → ')})` }); continue; }
    out.push(await deliverToTarget(event, target, routing));
  }
  return out;
}

/** One delivery; a failure is kept in the outbox (`<state>/graph-triggers/weave-signal-outbox.jsonl`) until a later delivery of the
 *  same event to the same target succeeds — the chain is never lost to one failed start. */
async function deliverToTarget(event: WeaveSignalEvent, target: string, routing: WeaveSignalRouting): Promise<RoutedSignal> {
  const { dispatchDeclaredGraphExternalEvent } = await import('../graph-runner/graph-events.js');
  const key = `${event.dedupeKey}→${target}`;
  try {
    const result = await dispatchDeclaredGraphExternalEvent(target, event, { registryRoot: routing.registryRoot,
      stateRoot: routing.stateRoot, runRoot: routing.stateRoot, weaveSignalDirs: routing.targetDirs,
      ...(routing.graphRunOptions ? { graphRunOptions: routing.graphRunOptions } : {}) });
    if (pendingOutbox(routing.stateRoot).has(key)) appendOutbox(routing.stateRoot, { key, resolved: true, at: new Date().toISOString() });
    return { target, result };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    appendOutbox(routing.stateRoot, { key, target, event, error: why.slice(0, 500), at: new Date().toISOString() });
    return { target, error: why };
  }
}

export const weaveSignalOutboxPath = (stateRoot: string): string => join(stateRoot, 'graph-triggers', 'weave-signal-outbox.jsonl');
function appendOutbox(stateRoot: string, row: Record<string, unknown>): void {
  mkdirSync(join(stateRoot, 'graph-triggers'), { recursive: true });
  appendFileSync(weaveSignalOutboxPath(stateRoot), `${JSON.stringify(row)}\n`);
}
/** Undelivered (event, target) pairs: the latest row per key that is not `resolved`. */
function pendingOutbox(stateRoot: string): Map<string, { target: string; event: WeaveSignalEvent }> {
  const path = weaveSignalOutboxPath(stateRoot);
  const pending = new Map<string, { target: string; event: WeaveSignalEvent }>();
  if (!existsSync(path)) return pending;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line) as { key?: unknown; resolved?: unknown; target?: unknown; event?: unknown };
      if (typeof r.key !== 'string') continue;
      if (r.resolved === true) pending.delete(r.key);
      else if (typeof r.target === 'string' && isMap(r.event)) pending.set(r.key, { target: r.target, event: r.event as unknown as WeaveSignalEvent });
    } catch { /* torn line */ }
  }
  return pending;
}

/** Retry every undelivered (event, target) pair — run before each new announce and organ route, so any later traffic drains it. */
export async function retryPendingWeaveSignals(routing: WeaveSignalRouting): Promise<RoutedSignal[]> {
  const out: RoutedSignal[] = [];
  for (const { target, event } of pendingOutbox(routing.stateRoot).values()) {
    if (!existsSync(target)) { appendOutbox(routing.stateRoot, { key: `${event.dedupeKey}→${target}`, resolved: true, why: 'target removed', at: new Date().toISOString() }); continue; }
    out.push(await deliverToTarget(event, target, routing));
  }
  return out;
}

/** A weave ended: record it as an organ form source row (once per run) and route `weave:<id>.done` to the weaves that declared it. */
export async function announceWeaveDone(state: Pick<GraphRunState, 'graphId' | 'runId' | 'status' | 'nodes' | 'input'>, routing: WeaveSignalRouting, at = new Date()): Promise<RoutedSignal[]> {
  await retryPendingWeaveSignals(routing);
  const event = weaveDoneEvent(state, at);
  if (!event) return [];
  const path = weaveDonePath(routing.stateRoot, state.graphId);
  const seen = existsSync(path) && readFileSync(path, 'utf8').split('\n').some((l) => l.includes(`"runId":${JSON.stringify(state.runId)}`));
  if (!seen) {
    mkdirSync(join(routing.stateRoot, 'elan-organ', 'weave-done'), { recursive: true });
    appendFileSync(path, `${JSON.stringify({ id: `${state.graphId}#${state.runId}`, runId: state.runId, since: event.at, result: (event.payload.weave as { result: unknown }).result })}\n`);
  }
  return routeWeaveSignal(event, routing);
}

/** Where target weaves live by default: the loop root's graphs/ (shipped · installed) ⊕ the member's own graphs/ (state root). */
export function defaultWeaveSignalDirs(stateRoot: string): string[] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { defaultLoopRoot } = require('./registry.js') as typeof import('./registry.js');
  return [join(defaultLoopRoot(), 'graphs'), join(stateRoot, 'graphs')];
}

/** Organ events → declared weaves. Targets are read once per event type (an organ emits many lines per tick); a routing failure is
 *  reported to `onError`, never thrown into the organ's tick. */
export function organSignalRouter(routing: WeaveSignalRouting, onError: (event: WeaveSignalEvent, why: string) => void = () => {}): (line: Parameters<typeof organSignalEvent>[0]) => Promise<RoutedSignal[]> {
  const known = new Map<string, boolean>();
  return async (line) => {
    const event = organSignalEvent(line);
    await retryPendingWeaveSignals(routing);
    if (!known.has(event.type)) known.set(event.type, declaredWeaveTargets(routing.targetDirs, event.type).length > 0);
    if (!known.get(event.type)) return [];
    const routed = await routeWeaveSignal(event, routing);
    for (const r of routed) if (r.error) onError(event, `${r.target}: ${r.error}`);
    return routed;
  };
}

/** Replay an organ generation's recorded events through the router (a driver that stopped before its routes finished — the
 *  registry answers `duplicate` for every line already delivered). Called when a live organ's ports are built. */
export async function replayOrganSignals(route: ReturnType<typeof organSignalRouter>, lines: readonly Record<string, unknown>[]): Promise<number> {
  let routed = 0;
  for (const line of lines) {
    if (typeof line.organ !== 'string' || typeof line.gen !== 'number' || typeof line.seq !== 'number' || typeof line.type !== 'string' || typeof line.at !== 'string') continue;
    const out = await route(line as Parameters<typeof route>[0]);
    routed += out.filter((r) => r.result && r.result.disposition !== 'ignored').length;
  }
  return routed;
}

/** Every recorded line of every generation of an organ (`<state>/elan/organs/<id>/events-g<n>.jsonl`) — what a restarted driver
 *  replays (a driver that stopped before its routes finished, in this generation or an earlier one). */
export function recordedOrganLines(stateRoot: string, organ: string): Record<string, unknown>[] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { organDir, readOrganEvents } = require('../kit/elan-organ/store.js') as typeof import('../kit/elan-organ/store.js');
  const dir = organDir(stateRoot, organ);
  if (!existsSync(dir)) return [];
  const gens = readdirSync(dir).map((f) => /^events-g(\d+)\.jsonl$/u.exec(f)?.[1]).filter((g): g is string => !!g).map(Number).sort((a, b) => a - b);
  return gens.flatMap((g) => readOrganEvents(stateRoot, organ, g));
}
