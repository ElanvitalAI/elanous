// BODY-WRAP — the handlers of graphs/goal-flow/body-wrap.yaml. On 12-22 no body got from its own work to a PR by itself: the work was
// done and the steps around it (a seat, the folder, the push) stopped it, outside every graph. Observe = one row per step and repair ·
// judge = the first matching reason of graphs/policies/body-wrap.yaml, and whether a repair removed any error · recover = ARG appends
// one repair per refusal; a repair that changed no error is undone, and past the count a person gets the refusals and the tries.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { GraphRunState } from '../graph-runner/runner-types.js';
import type { GraphSubscriptionDispatch } from '../graph-runner/graph-subscriptions.js';
import type { InProcessHandler, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';
import { runtimeRoot } from '../instance/cli-bin.js';
import { policiesDir, withOpsValues } from '../kit/ops-values/reader.js';
import type { GraphEdgeSpec, GraphNodeSpec } from '../self-implement/graph-yaml.js';
import type { Choice } from './triage.js';
import { readHandoverNote, type HandoverNote } from './handover-note.js';

/** Read only the note ref for the folder's actual starting commit. A failed read never prevents startup. */
export function prepareHandover(git: (args: string[]) => string, goal: string, prefix: string): { reason: string; note?: HandoverNote } {
  if (!/^[A-Za-z0-9._-]+$/.test(goal) || !/^refs\/[A-Za-z0-9._/-]+\/$/.test(prefix)) return { reason: 'invalid goal or note prefix' };
  try {
    const head = git(['rev-parse', '--verify', 'HEAD^{commit}']).trim();
    if (!/^[0-9a-f]{40}$/.test(head)) return { reason: 'starting commit unreadable' };
    const ref = `${prefix}${goal}/${head.slice(0, 12)}.note`;
    if (!git(['for-each-ref', '--format=%(refname)', ref]).split('\n').includes(ref)) return { reason: 'absent' };
    const parents = git(['show', '-s', '--format=%P', ref]).trim();
    if (parents !== head) return { reason: 'commit mismatch' };
    const size = Number(git(['cat-file', '-s', ref]).trim());
    if (!Number.isSafeInteger(size) || size < 0) return { reason: 'unreadable' };
    if (size > 8192) return { reason: 'oversized' };
    const text = git(['show', '-s', '--format=%B', ref]);
    if (Buffer.byteLength(text) > 4097) return { reason: 'oversized' };
    const note = readHandoverNote(text, goal);
    return note ? { reason: 'accepted', note } : { reason: 'broken or goal mismatch' };
  } catch { return { reason: 'unreadable' }; }
}

export const WRAP_STEPS = ['pick', 'place', 'prepare', 'author', 'start', 'work', 'check', 'commit', 'push', 'pr'] as const;
export type WrapStep = (typeof WRAP_STEPS)[number];
export type WrapAct = 'body' | 'retry' | 'seat' | 'prepare' | 'continue' | 'evidence' | 'collect' | 'author' | 'up';
const ACTS: readonly string[] = ['body', 'retry', 'seat', 'prepare', 'continue', 'evidence', 'collect', 'author', 'up'] satisfies WrapAct[];
export interface WrapReason { readonly code: string; readonly act: WrapAct; readonly step?: readonly WrapStep[]; readonly maxSame?: number; readonly match: RegExp }
/** One question of the `check` node (self-check.ts). `cut` = a line to remove · `callers` = the users of the edited functions. */
export interface WrapAsk { readonly name: string; readonly by: 'cut' | 'callers'; readonly must?: boolean; readonly ask: string }
export interface WrapPolicy { readonly maxSame: number; readonly maxRepairs: number; readonly repairWallMs: number; readonly wallMs: number; readonly maxTurns: number; readonly checkRunMs: number; readonly authorMs: number; readonly authorBigFiles: number; readonly asks: readonly WrapAsk[]; readonly callersMax: number; readonly refusalSummaryMaxChars?: number; readonly historySummaryMaxChars?: number; readonly reasons: readonly WrapReason[] }
export interface WrapRefusal { readonly step: WrapStep; readonly code: string; readonly act: WrapAct; readonly words: string; readonly maxSame?: number }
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
  /** After the check: the lines one by one. `no` = a proof shows less than its line. Absent = the answer of the check stands. */
  rejudge?(no: WrapRefusal | null): Promise<{ readonly no: string | null; readonly why: string }>;
  /** The way of a goal whose lines are not all met. `limit` = why the same body may not be asked again. null = none of the six. */
  triage?(refusal: WrapRefusal, limit: string | null): Promise<Choice | null>;
  /** The change is not the one the check node passed. */
  unchecked?(): boolean;
  /** Optional work item checked at `pick` for evidence and updated by the `evidence` node. */
  goal?: WrapGoalItem;
  /** Optional ports to search files and records when `pick` refuses with `no-evidence`. */
  evidence?: WrapEvidencePorts;
  /** Called when the `evidence` node attaches files or records to `goal`. */
  onGoalUpdated?(item: WrapGoalItem): void;
  /** What is known of a step that passed (a host, a commit, a PR). `before` = it was done before this walk, which did not judge it. */
  fact?(name: WrapStep): { readonly before?: boolean; readonly why: string } | undefined;
}
export interface WrapGoalItem {
  readonly id: string;
  readonly title?: string;
  readonly done?: string;
  goal?: string;
  files?: readonly string[];
  readonly body?: string;
  record?: { readonly line?: string; readonly evidence?: string; readonly ref?: string; readonly head?: string };
}
export interface WrapEvidencePorts {
  findFiles?(goal: WrapGoalItem): Promise<readonly string[]> | readonly string[];
  findRecords?(goal: WrapGoalItem): Promise<readonly string[]> | readonly string[];
}
export interface WrapEvidenceResult {
  readonly found: boolean;
  readonly item: WrapGoalItem;
  readonly files: readonly string[];
  readonly records: readonly string[];
}
export interface WrapResult { readonly ok: boolean; readonly refusal?: WrapRefusal; readonly why: string; /** It ended in a way that is no delivery and needs no person: triage.ts. */ readonly way?: Choice; /** The graph itself failed: it decided nothing about the body. */ readonly broken?: boolean; readonly limit?: WrapLimit; readonly repairs: number; readonly run: GraphRunState }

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

/** HQ decides at launch and tells the body: a pad has no copy of the ledger. `only_goal` keeps the first real runs to the
 *  goals it names, with a comma between them: the batch carries the names, and each body of the batch compares its own. */
export const WRAP_ENV = 'ELANOUS_CAPSULE_BODY_WRAP';
export function wrapLaunchEnv(goals: readonly string[], stateRoot?: string, picked: readonly string[] = []): Record<string, string> {
  const p = wrapSwitch(stateRoot), names = [...p.names.map(n => n.goal), ...picked].join(',');
  return p.live && (names === 'all' || goals.some(g => named(names, g))) ? { [WRAP_ENV]: names } : {};
}
/** `only_goal` as it stands now. `CELL:subagent` asks for the lighter body, `CELL@<commit>` names the oldest installed version that has what the
 *  goal needs; a body on an older build compares names only, so it is sent the names. */
function wrapSwitch(stateRoot?: string): { live: boolean; next: number; names: { goal: string; subagent: boolean; from?: string }[] } {
  const p = withOpsValues('body-wrap.yaml', parse(readFileSync(join(policiesDir(), 'body-wrap.yaml'), 'utf8')), { stateRoot }) as { live?: unknown; only_goal?: unknown; next_at_once?: unknown };
  const words = String(p.only_goal).split(',').map(n => n.trim()).filter(Boolean);
  return { live: p.live === 1, next: words.includes('next') ? Number(p.next_at_once) || 1 : 0, names: words.filter(n => n !== 'next').map(n => {
    const [cell = '', from] = n.split('@'); return { goal: cell.replace(/:subagent$/u, ''), subagent: cell.endsWith(':subagent'), ...(from ? { from } : {}) }; }) };
}
/** `next` in `only_goal`: when no named goal waits or runs, the conductor names goals itself, the first in rank that a subagent may do. How many may walk at once; 0 = off. */
export const wrapPicksNext = (stateRoot?: string): number => { const p = wrapSwitch(stateRoot); return p.live && !p.names.some(n => n.goal === 'all') ? p.next : 0; };
/** The named goals that are to walk the graph in a subagent. */
export function wrapSubagents(stateRoot?: string): ReadonlySet<string> {
  const p = wrapSwitch(stateRoot); return new Set(p.live ? p.names.filter(n => n.subagent && n.goal !== 'all').map(n => n.goal) : []);
}
/** The oldest version a named goal may run on. A goal without one runs on the version HQ installed last. */
export function wrapFloors(stateRoot?: string): ReadonlyMap<string, string> {
  return new Map(wrapSwitch(stateRoot).names.flatMap(n => n.from ? [[n.goal, n.from] as const] : []));
}
const named = (names: string, goal: string): boolean => !!goal && names.split(',').some(n => n.trim() === goal);
export const bodyWrapLive = (goal: string, env: Readonly<Record<string, string | undefined>>): boolean => env[WRAP_ENV] === 'all' || named(env[WRAP_ENV] ?? '', goal);
/** This goal is named, not taken in by `all`: it goes to the body that walks the graph. A native mission has no such walk. */
export const bodyWrapNamed = (goal: string, env: Readonly<Record<string, string | undefined>>): boolean => env[WRAP_ENV] !== 'all' && bodyWrapLive(goal, env);
export function loadWrapPolicy(text = readFileSync(join(policiesDir(), 'body-wrap.yaml'), 'utf8')): WrapPolicy {
  const p = parse(text), count = (key: string) => { const v = p?.[key]; if (!Number.isInteger(v) || v < 1) throw new Error(`Invalid body-wrap ${key}`); return v as number; };
  if (!Array.isArray(p?.reasons) || !p.reasons.length) throw new Error('Invalid body-wrap reasons');
  const asks = p.asks as WrapAsk[];
  if (!Array.isArray(asks) || !asks.some(a => a?.must) || asks.some(a => !/^[a-z]+$/u.test(a?.name ?? '') || !['cut', 'callers'].includes(a.by) || !a.ask) || new Set(asks.map(a => a.name)).size !== asks.length) throw new Error('Invalid body-wrap asks');
  const optCount = (key: string) => { const v = p?.[key]; if (v === undefined) return undefined; if (!Number.isInteger(v) || v < 1) throw new Error(`Invalid body-wrap ${key}`); return v as number; };
  return { maxSame: count('max_same'), maxRepairs: count('max_repairs'), repairWallMs: count('repair_wall_min') * 60_000, wallMs: count('repairs_wall_min') * 60_000, maxTurns: count('repairs_turns'), checkRunMs: count('check_run_min') * 60_000, authorMs: count('author_wall_min') * 60_000, authorBigFiles: count('author_big_files'), asks, callersMax: count('callers_max'),
    ...(optCount('refusal_summary_max_chars') !== undefined ? { refusalSummaryMaxChars: optCount('refusal_summary_max_chars') } : {}),
    ...(optCount('history_summary_max_chars') !== undefined ? { historySummaryMaxChars: optCount('history_summary_max_chars') } : {}),
    reasons: (p.reasons as { code: string; act: WrapAct; step?: WrapStep[]; max_same?: unknown; match: string }[]).map(r => {
      if (!r.code || !ACTS.includes(r.act) || r.step?.some(s => !WRAP_STEPS.includes(s))) throw new Error(`Invalid body-wrap reason ${r.code}`);
      if (r.max_same !== undefined && (!Number.isInteger(r.max_same) || (r.max_same as number) < 1)) throw new Error(`Invalid body-wrap max_same for ${r.code}`);
      const { max_same, ...rest } = r;
      return { ...rest, ...(typeof max_same === 'number' ? { maxSame: max_same } : {}), match: new RegExp(r.match, 'mu') };
    }) };
}

export function readRefusal(step: WrapStep, words: string, policy = loadWrapPolicy()): WrapRefusal {
  const hit = policy.reasons.find(r => (!r.step || r.step.includes(step)) && r.match.test(words));
  return { step, code: hit?.code ?? 'unknown', act: hit?.act ?? 'up', words, ...(hit?.maxSame !== undefined ? { maxSame: hit.maxSame } : {}) };
}

const MISSING_EVIDENCE_RE = /(details|record|evidence)[^\n]{0,120}(missing|not present|absent)/iu;
const FILE_EVIDENCE_RE = /(?:^|[\s(`'"])(?:[\w.-]+\/)*[\w.-]+\.(?:ts|tsx|js|mjs|cjs|yaml|yml|json|md|sh|py)\b/gu;

function hasExistingFileRef(text: string): boolean {
  if (!text || MISSING_EVIDENCE_RE.test(text)) return false;
  for (const match of text.matchAll(FILE_EVIDENCE_RE)) {
    const file = match[0].trim().replace(/^[(`'"]/u, '');
    if (file && existsSync(join(runtimeRoot(), file))) return true;
  }
  return false;
}

/** True when a work item carries a record or a file that exists. */
export function hasGoalEvidence(item: WrapGoalItem): boolean {
  if (item.files?.some(file => existsSync(join(runtimeRoot(), file)))) return true;
  if (item.record && (item.record.evidence?.trim() || item.record.line?.trim())) return true;
  const goal = (item.goal ?? '').trim();
  const body = (item.body ?? '').trim();
  if (MISSING_EVIDENCE_RE.test(goal) || MISSING_EVIDENCE_RE.test(body)) return false;
  return hasExistingFileRef(goal) || hasExistingFileRef(body);
}

/** Attach found files and records to a work item without mutating when nothing was found. */
export function attachGoalEvidence(item: WrapGoalItem, rawFiles: readonly string[], rawRecords: readonly string[]): WrapEvidenceResult {
  const files = [...new Set(rawFiles.map(f => f.trim()).filter(Boolean))];
  const records = [...new Set(rawRecords.map(r => r.trim()).filter(Boolean))];
  if (!files.length && !records.length) return { found: false, item, files: [], records: [] };
  const mergedFiles = files.length ? [...new Set([...(item.files ?? []), ...files])] : item.files;
  const sections = [
    item.goal?.trim() || '',
    files.length ? `Evidence files: ${files.join(', ')}` : '',
    records.length ? `Evidence records:\n${records.join('\n')}` : '',
  ].filter(Boolean);
  const updated: WrapGoalItem = {
    ...item,
    ...(mergedFiles ? { files: mergedFiles } : {}),
    ...(records.length ? { record: { ...item.record, evidence: [item.record?.evidence, ...records].filter(Boolean).join('\n') } } : {}),
    goal: sections.join('\n\n'),
  };
  return { found: true, item: updated, files, records };
}

/** Search files and records for a work item and attach what is found. */
export async function collectGoalEvidence(item: WrapGoalItem, ports: WrapEvidencePorts): Promise<WrapEvidenceResult> {
  let files: readonly string[] = [];
  let records: readonly string[] = [];
  try { files = (await ports.findFiles?.(item)) ?? []; } catch { files = []; }
  try { records = (await ports.findRecords?.(item)) ?? []; } catch { records = []; }
  return attachGoalEvidence(item, files, records);
}
/** The errors a refusal names, without run times and positions, so a moved line is still the same error. */
export function errorsOf(words: string): string[] {
  const lines = words.split('\n').map(l => l.trim()).filter(Boolean), named = lines.filter(l => /^\(fail\)|error TS\d+|^error: /u.test(l));
  return [...new Set((named.length ? named : lines).map(l => l.replace(/\s*\[[\d.]+m?s\]$/u, '').replace(/\(\d+,\d+\)|:\d+(:\d+)?/gu, '').replace(/\b[0-9a-f]{12,40}\b/gu, '')))];
}

const refusalSummary = (words: string): string => words.split('\n').map(l => l.trim()).find(Boolean) ?? '';
/** Compact the latest actionable refusal for limit/up reasons, stripping self-check boilerplate. */
function summarizeRefusal(words: string, maxChars = 240 /* source: graphs/policies/body-wrap.yaml */): string {
  const cleaned = words.replace(/\r?\nCommit your work; do not push it[\s\S]*$/u, '').replace(/\s+/gu, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned;
}

/** Bound attempt history to the most recent entries within `maxChars` so the latest refusal is never crowded out. */
function summarizeHistory(history: readonly string[], maxChars = 320 /* source: graphs/policies/body-wrap.yaml */): string {
  if (!history.length) return '';
  const joined = history.join(' · ');
  if (joined.length <= maxChars) return joined;
  const kept: string[] = [];
  let used = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]!;
    const sep = kept.length ? 3 : 0; // ' · '
    if (used + sep + entry.length <= maxChars - 4) {
      kept.unshift(entry);
      used += sep + entry.length;
    } else break;
  }
  if (kept.length) return `… · ${kept.join(' · ')}`;
  const last = history.at(-1)!;
  return `${last.slice(0, maxChars - 1)}…`;
}

export async function runBodyWrap(ports: WrapPorts, policy = loadWrapPolicy(), signal?: AbortSignal): Promise<WrapResult> {
  let refusal: WrapRefusal | undefined, tried: { refusal: WrapRefusal; outcome: string } | undefined, repairs = 0, back: WrapStep = 'push', why = '', limit: WrapLimit | undefined, unmet: WrapRefusal | null = null, way: Choice | undefined;
  const now = ports.now ?? Date.now;
  let since = 0;
  const left = () => since + policy.wallMs - now();
  const counts = new Map<string, number>(), history: string[] = [];
  const say = (step: string, outcome: string, extra: Partial<WrapRow> = {}): InProcessHandlerResult => {
    const row: WrapRow = { step, outcome, ...extra };
    ports.record(row);
    return { ok: true, outcome, result: row };
  };
  /** Why the refusal at hand may not be repaired · null = it may. */
  const stopOf = () => {
    const { code, act, maxSame } = refusal!, key = `${refusal!.step}/${code}`, same = counts.get(key) ?? 0, turns = ports.turns?.() ?? repairs;
    since ||= now();
    const no = act === 'up' ? `${code} is for a person` : !ports.acts.includes(act) ? `this host has no «${act}» repair` : null;
    limit = no ? undefined : same >= (maxSame ?? policy.maxSame) ? 'same' : repairs >= policy.maxRepairs ? 'repairs' : left() <= 0 ? 'minutes' : turns >= policy.maxTurns ? 'turns' : undefined;
    const stop = no ?? (limit ? `limit reached: ${{ same: `«${act}» ${same} times for ${code}`, repairs: `${repairs} repairs`, minutes: `${policy.wallMs / 60_000} minutes`, turns: `${turns} body turns` }[limit]}` : null);
    return { code, act, key, same, stop };
  };
  const step = (name: WrapStep): InProcessHandler => async () => {
    let words = await ports.step(name);
    if (words === null && name === 'pick' && ports.goal && !hasGoalEvidence(ports.goal)) {
      words = `evidence missing for ${ports.goal.id}`;
    }
    const last = tried?.refusal.step === name ? tried : undefined;
    if (name === 'check') unmet = null;
    if (words === null) { if (last) { const prior = refusalSummary(last.refusal.words); history.push(`${last.refusal.code}: repaired${prior ? ` (${prior})` : ''}`); tried = undefined; }
      const fact = ports.fact?.(name);
      ports.record({ step: name, outcome: fact?.before ? 'before' : 'ok', ...(fact ? { why: fact.why } : {}) });
      return { ok: true, outcome: 'ok', result: fact ?? null };
    }
    refusal = readRefusal(name, words, policy);
    if (name === 'check') unmet = refusal;
    if (last) {
      // An effect = at least one error the repair was asked about is gone. New errors next to it are the next repair's work.
      const now = new Set(errorsOf(words)), effect = errorsOf(last.refusal.words).some(e => !now.has(e));
      const undone = effect || !ports.undo ? null : await ports.undo().catch(() => false);
      const prior = refusalSummary(last.refusal.words);
      history.push(`${last.refusal.code}: ${last.outcome}${effect ? ', some errors gone' : `, no error gone${undone === null ? '' : undone ? ', undone' : ', and its changes are still in the folder'}`}${prior ? ` (${prior})` : ''}`);
      tried = undefined;
    }
    return say(name, 'refused', { code: refusal.code, why: words.slice(0, 600) });
  };
  const handlers: Record<string, InProcessHandler> = {
    ...Object.fromEntries(WRAP_STEPS.map(s => [`wrap-${s}`, step(s)])),
    'wrap-rejudge': async () => {
      const seen = await ports.rejudge?.(unmet), open = !!unmet || !!seen?.no;
      if (!unmet && seen?.no) refusal = readRefusal('check', seen.no, policy);
      if (seen) ports.record({ step: 'rejudge', outcome: open ? 'open' : 'ok', why: seen.why });
      return { ok: true, outcome: open ? 'open' : 'ok', result: seen ?? null };
    },
    'wrap-triage': async () => {
      const choice = await ports.triage?.(refusal!, stopOf().stop) ?? null, end = !!choice && !['again', 'criteria', 'partial'].includes(choice.way);
      if (!choice) return { ok: true, outcome: 'decide', result: null };
      if (end) { way = choice; why = choice.why; }
      if (choice.tell) refusal = { ...refusal!, words: `${refusal!.words}\n${choice.tell}` };
      return { ...say('triage', choice.way, { why: choice.why }), outcome: end ? 'aside' : choice.way === 'partial' ? 'partial' : 'decide' };
    },
    'wrap-decide': async ctx => {
      const { code, act, key, same, stop } = stopOf();
      if (stop) {
        const lastWords = refusal ? summarizeRefusal(refusal.words, policy.refusalSummaryMaxChars) : '';
        const triedText = summarizeHistory(history, policy.historySummaryMaxChars);
        why = `${stop}${lastWords ? ` · last: ${lastWords}` : ''}${triedText ? ` · tried: ${triedText}` : ''}`;
        return say('decide', limit ? 'limit' : 'up', { code, why, ...(limit ? { limit } : {}) });
      }
      counts.set(key, same + 1); repairs++;
      await ctx.emitEvent!('body.refused', { code, repair: repairs });
      return say('decide', 'repair', { code, why: act });
    },
    'wrap-repair': async () => {
      const asked = refusal!;
      let could: string | null, ran = true;
      if (asked.act === 'evidence' && ports.goal && ports.evidence) {
        const gathered = await collectGoalEvidence(ports.goal, ports.evidence);
        if (gathered.found) {
          Object.assign(ports.goal, gathered.item);
          ports.onGoalUpdated?.(gathered.item);
          could = `attached ${gathered.files.length} file(s), ${gathered.records.length} record(s)`;
        } else {
          could = 'no evidence found';
        }
      } else {
        could = await ports.repair(asked, [asked.words, ...(history.length ? [`Tried before: ${history.join(' · ')}. Do something else.`] : [])].join('\n'), Math.min(policy.repairWallMs, Math.max(1, left())));
        ran = could === null;
      }
      tried = { refusal: asked, outcome: could ?? asked.act };
      if (asked.act === 'evidence' && ((!ports.goal && could !== null) || (ports.goal && could === 'no evidence found'))) { why = could ?? 'no evidence found'; return say('repair', 'fail', { code: asked.code, why }); }
      // A repair after the check may have changed what was checked: then the change goes through the check again.
      // The walk goes on either way, but a repair that could not run is not written down as done.
      const said = () => ({ ...say('repair', ran ? 'ok' : 'failed', { code: asked.code, why: could ?? asked.act }), outcome: 'ok' });
      if (asked.act === 'author') { back = 'author'; return said(); }
      back = ['commit', 'push', 'pr'].includes(asked.step) && ports.unchecked?.() ? 'check' : asked.step === 'pr' ? 'push' : asked.step;
      return said();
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
  const run = await runGraph(join(runtimeRoot(), 'graphs/goal-flow/body-wrap.yaml'), { input: {}, quiet: true, deps: { startedBy: 'body', inProcessHandlers: handlers, dispatchGraphSubscription: append }, ...(signal ? { signal } : {}) });
  const ok = run.path.at(-1) === 'done', broken = !ok && !['up', 'aside'].includes(run.path.at(-1) ?? '') && !signal?.aborted;
  return { ok, ...(broken ? { broken } : {}), ...(ok || !refusal ? {} : { refusal }), ...(limit && !way ? { limit } : {}), ...(way ? { way } : {}), why: ok ? history.join(' · ') : why || run.reason || String(run.path.at(-1)), repairs, run };
}
