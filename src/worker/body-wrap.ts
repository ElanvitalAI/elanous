// BODY-WRAP — the handlers of graphs/goal-flow/body-wrap.yaml. On 12-22 no body got from its own work to a PR by itself: the work was
// done and the steps around it (a seat, the folder, the push) stopped it, outside every graph. Observe = one row per step and repair ·
// judge = the first matching reason of graphs/policies/body-wrap.yaml, and whether a repair removed any error · recover = ARG appends
// one repair per refusal; a repair that changed no error is undone, and past the count a person gets the refusals and the tries.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { GraphRunState } from '../graph-runner/runner-types.js';
import type { GraphSubscriptionDispatch } from '../graph-runner/graph-subscriptions.js';
import type { InProcessHandler, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';
import { runtimeRoot } from '../instance/cli-bin.js';
import { policiesDir, withOpsValues } from '../kit/ops-values/reader.js';
import type { GraphEdgeSpec, GraphNodeSpec } from '../self-implement/graph-yaml.js';

export const WRAP_STEPS = ['pick', 'place', 'prepare', 'start', 'work', 'commit', 'push', 'pr'] as const;
export type WrapStep = (typeof WRAP_STEPS)[number];
export type WrapAct = 'body' | 'retry' | 'seat' | 'prepare' | 'continue' | 'evidence' | 'collect' | 'up';
const ACTS: readonly string[] = ['body', 'retry', 'seat', 'prepare', 'continue', 'evidence', 'collect', 'up'] satisfies WrapAct[];
export interface WrapReason { readonly code: string; readonly act: WrapAct; readonly step?: readonly WrapStep[]; readonly match: RegExp }
export interface WrapPolicy { readonly maxSame: number; readonly maxRepairs: number; readonly repairWallMs: number; readonly wallMs: number; readonly maxTurns: number; readonly reasons: readonly WrapReason[] }
export interface WrapRefusal { readonly step: WrapStep; readonly code: string; readonly act: WrapAct; readonly words: string }
/** Which limit ended the repairs. It says the value was reached, not that the repair cannot work: the numbers of the policy are set from it. */
export type WrapLimit = 'same' | 'repairs' | 'minutes' | 'turns';
export interface WrapRow { readonly step: string; readonly outcome: string; readonly code?: string; readonly why?: string; readonly limit?: WrapLimit }
export interface WrapPorts {
  /** The step's own door: null = passed, else its words. A step the host has already done answers null. */
  step(name: WrapStep): Promise<string | null>;
  /** The repairs this host can do; a reason that needs another one goes up. */
  readonly acts: readonly WrapAct[];
  /** Body turns the repairs have used so far. Absent = one per repair. */
  turns?(): number;
  now?(): number;
  /** Do the repair within `wallMs`. `ask` = the refusal and what was tried before it. A word = it could not run. */
  repair(refusal: WrapRefusal, ask: string, wallMs: number): Promise<string | null>;
  /** Put the folder back as it was before the last repair (what the repair left is kept under a ref). false = it is not back. */
  undo?(): Promise<boolean>;
  record(row: WrapRow): void;
  /** What is known of a step that passed (a host, a commit, a PR). `before` = it was done before this walk, which did not judge it. */
  fact?(name: WrapStep): { readonly before?: boolean; readonly why: string } | undefined;
}
export interface WrapResult { readonly ok: boolean; readonly refusal?: WrapRefusal; readonly why: string; readonly limit?: WrapLimit; readonly repairs: number; readonly run: GraphRunState }

type Git = (args: string[]) => string;
export interface FolderMark { readonly head: string; readonly index: string; readonly tree: string }
/** The files as they are, tracked or not, without the ignored ones; the index is left as it was. */
export function markFolder(git: Git): FolderMark {
  const index = git(['write-tree']).trim();
  git(['add', '-A']);
  const tree = git(['write-tree']).trim();
  git(['read-tree', index]);
  return { head: git(['rev-parse', 'HEAD']).trim(), index, tree };
}
/** Back to the mark: commits, edits and new files. What was there is kept under `ref`. The answer is read from the files, not assumed. */
export function restoreFolder(git: Git, mark: FolderMark, ref: string): boolean {
  const now = markFolder(git);
  if (now.head !== mark.head || now.tree !== mark.tree) {
    git(['update-ref', ref, git(['-c', 'user.name=body-wrap', '-c', 'user.email=body-wrap@example.invalid', 'commit-tree', now.tree, '-p', now.head, '-m', 'undone repair']).trim()]);
    git(['add', '-A']);
    git(['read-tree', '--reset', '-u', mark.tree]);
    git(['reset', '-q', '--soft', mark.head]);
  }
  git(['read-tree', mark.index]);
  const back = markFolder(git);
  return back.head === mark.head && back.tree === mark.tree;
}

/** HQ decides at launch and tells the body: a pad has no copy of the ledger. `only_goal` keeps the first real runs to one goal: the batch
 *  carries its name, and each body of the batch compares its own. */
export const WRAP_ENV = 'ELANOUS_CAPSULE_BODY_WRAP';
export function wrapLaunchEnv(goals: readonly string[], stateRoot?: string): Record<string, string> {
  const p = withOpsValues('body-wrap.yaml', parse(readFileSync(join(policiesDir(), 'body-wrap.yaml'), 'utf8')), { stateRoot }) as { live?: unknown; only_goal?: unknown };
  return p.live === 1 && (p.only_goal === 'all' || goals.some(g => g === p.only_goal)) ? { [WRAP_ENV]: String(p.only_goal) } : {};
}
export const bodyWrapLive = (goal: string, env: Readonly<Record<string, string | undefined>>): boolean => env[WRAP_ENV] === 'all' || (!!goal && env[WRAP_ENV] === goal);
export function loadWrapPolicy(text = readFileSync(join(policiesDir(), 'body-wrap.yaml'), 'utf8')): WrapPolicy {
  const p = parse(text), count = (key: string) => { const v = p?.[key]; if (!Number.isInteger(v) || v < 1) throw new Error(`Invalid body-wrap ${key}`); return v as number; };
  if (!Array.isArray(p?.reasons) || !p.reasons.length) throw new Error('Invalid body-wrap reasons');
  return { maxSame: count('max_same'), maxRepairs: count('max_repairs'), repairWallMs: count('repair_wall_min') * 60_000, wallMs: count('repairs_wall_min') * 60_000, maxTurns: count('repairs_turns'),
    reasons: (p.reasons as { code: string; act: WrapAct; step?: WrapStep[]; match: string }[]).map(r => {
      if (!r.code || !ACTS.includes(r.act) || r.step?.some(s => !WRAP_STEPS.includes(s))) throw new Error(`Invalid body-wrap reason ${r.code}`);
      return { ...r, match: new RegExp(r.match, 'mu') };
    }) };
}

export function readRefusal(step: WrapStep, words: string, policy = loadWrapPolicy()): WrapRefusal {
  const hit = policy.reasons.find(r => (!r.step || r.step.includes(step)) && r.match.test(words));
  return { step, code: hit?.code ?? 'unknown', act: hit?.act ?? 'up', words };
}
/** The errors a refusal names, without run times and positions, so a moved line is still the same error. */
export function errorsOf(words: string): string[] {
  const lines = words.split('\n').map(l => l.trim()).filter(Boolean), named = lines.filter(l => /^\(fail\)|error TS\d+|^error: /u.test(l));
  return [...new Set((named.length ? named : lines).map(l => l.replace(/\s*\[[\d.]+m?s\]$/u, '').replace(/\(\d+,\d+\)|:\d+(:\d+)?/gu, '').replace(/\b[0-9a-f]{12,40}\b/gu, '')))];
}

export async function runBodyWrap(ports: WrapPorts, policy = loadWrapPolicy(), signal?: AbortSignal): Promise<WrapResult> {
  let refusal: WrapRefusal | undefined, tried: { refusal: WrapRefusal; outcome: string } | undefined, repairs = 0, back: WrapStep = 'push', why = '', limit: WrapLimit | undefined;
  const now = ports.now ?? Date.now;
  let since = 0;
  const left = () => since + policy.wallMs - now();
  const counts = new Map<string, number>(), history: string[] = [];
  const say = (step: string, outcome: string, extra: Partial<WrapRow> = {}): InProcessHandlerResult => {
    const row: WrapRow = { step, outcome, ...extra };
    ports.record(row);
    return { ok: true, outcome, result: row };
  };
  const step = (name: WrapStep): InProcessHandler => async () => {
    const words = await ports.step(name);
    const last = tried?.refusal.step === name ? tried : undefined;
    if (words === null) { if (last) { history.push(`${last.refusal.code}: repaired`); tried = undefined; }
      const fact = ports.fact?.(name);
      ports.record({ step: name, outcome: fact?.before ? 'before' : 'ok', ...(fact ? { why: fact.why } : {}) });
      return { ok: true, outcome: 'ok', result: fact ?? null };
    }
    refusal = readRefusal(name, words, policy);
    if (last) {
      // An effect = at least one error the repair was asked about is gone. New errors next to it are the next repair's work.
      const now = new Set(errorsOf(words)), effect = errorsOf(last.refusal.words).some(e => !now.has(e));
      const undone = effect || !ports.undo ? null : await ports.undo().catch(() => false);
      history.push(`${last.refusal.code}: ${last.outcome}${effect ? ', some errors gone' : `, no error gone${undone === null ? '' : undone ? ', undone' : ', and its changes are still in the folder'}`}`);
      tried = undefined;
    }
    return say(name, 'refused', { code: refusal.code, why: words.slice(0, 600) });
  };
  const handlers: Record<string, InProcessHandler> = {
    ...Object.fromEntries(WRAP_STEPS.map(s => [`wrap-${s}`, step(s)])),
    'wrap-decide': async ctx => {
      const { code, act } = refusal!, key = `${refusal!.step}/${code}`, same = counts.get(key) ?? 0, turns = ports.turns?.() ?? repairs;
      since ||= now();
      const no = act === 'up' ? `${code} is for a person` : !ports.acts.includes(act) ? `this host has no «${act}» repair` : null;
      limit = no ? undefined : same >= policy.maxSame ? 'same' : repairs >= policy.maxRepairs ? 'repairs' : left() <= 0 ? 'minutes' : turns >= policy.maxTurns ? 'turns' : undefined;
      const stop = no ?? (limit && `limit reached: ${{ same: `«${act}» ${same} times for ${code}`, repairs: `${repairs} repairs`, minutes: `${policy.wallMs / 60_000} minutes`, turns: `${turns} body turns` }[limit]}`);
      if (stop) { why = `${stop}${history.length ? ` · tried: ${history.join(' · ')}` : ''}`; return say('decide', limit ? 'limit' : 'up', { code, why, ...(limit ? { limit } : {}) }); }
      counts.set(key, same + 1); repairs++;
      await ctx.emitEvent!('body.refused', { code, repair: repairs });
      return say('decide', 'repair', { code, why: act });
    },
    'wrap-repair': async () => {
      const asked = refusal!, could = await ports.repair(asked, [asked.words, ...(history.length ? [`Tried before: ${history.join(' · ')}. Do something else.`] : [])].join('\n'), Math.min(policy.repairWallMs, Math.max(1, left())));
      tried = { refusal: asked, outcome: could ?? asked.act };
      back = asked.step === 'pr' ? 'push' : asked.step;
      return say('repair', 'ok', { code: asked.code, why: could ?? asked.act });
    },
    'wrap-again': async () => ({ ok: true, outcome: back, result: { back } }),
  };
  const append = async (d: GraphSubscriptionDispatch): Promise<void> => {
    if (d.event.type !== 'body.refused' || !d.appendGraph) return;
    const nodeId = `repair-${repairs}`;
    await d.appendGraph({ nodes: [{ nodeId, kind: 'agent', recipe: 'handler:wrap-repair', maxVisits: 1 } as GraphNodeSpec],
      edges: [{ from: nodeId, on: 'outcome', map: { ok: 'again', fail: 'up', error: 'up' } } as GraphEdgeSpec],
      entryNodeId: nodeId, returnTo: 'again', failureTo: 'up', reason: `${refusal!.step} refused: ${refusal!.code}` });
  };
  const { runGraph } = await import('../graph-runner/runner.js');
  const run = await runGraph(join(runtimeRoot(), 'graphs/goal-flow/body-wrap.yaml'), { input: {}, quiet: true, deps: { inProcessHandlers: handlers, dispatchGraphSubscription: append }, ...(signal ? { signal } : {}) });
  const ok = run.path.at(-1) === 'done';
  return { ok, ...(ok || !refusal ? {} : { refusal }), ...(limit ? { limit } : {}), why: ok ? history.join(' · ') : why || run.reason || String(run.path.at(-1)), repairs, run };
}
