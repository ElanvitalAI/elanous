// SMART-MERGE-GRAPH (0.4.5 · 대표 12-04 06:50 «스마트 머지 … 그래프 러너로») — the in-process handlers of graphs/land/smart-merge.yaml
// and the run entry. Git work is real git in a worktree of `env.repo` (the same code in sims and live); only the boundaries are
// ports: the PR cache, the LLM brains, the typecheck ⊕ focused tests, generators (processes), the decision card, the knowhow
// ledger and the clock. Numbers = graphs/policies/smart-merge-graph.yaml · file patterns = src/kit/smart-merge/policy.yaml.
//
// 세 얼굴: 관측 = run ledger <stateRoot>/land-graph/smart-merge.jsonl (one row per run: outcome · conflict files · resolutions) ⊕
//          debug category `smart-merge-graph` · 판단 근거 = the merge state (conflict · markers · risk · clean · uptodate), the
//          verify verdict (markers · revert guard · move-aware stale-base · checks) and the ARG adapt facts · 수복과 인계 =
//          known patterns by code → intent context from the supervisors who know the work (req/v1 · bounded) → LLM hunk resolver
//          with both sides' intent (brain fallback) → the owning supervisor's «main · pr · combine» when the LLM still drops main
//          lines → one follow-up edit on a red tsc/test → one LLM retry with the error → autopsy@1 → lesson → repair (security-4 only → card).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync, statSync, mkdtempSync, renameSync } from 'node:fs';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { resolutionPatch, type ResolutionPatch } from '../../kit/smart-merge/api.js';
import { security4Hits } from '../../judge-butler/done-when.js';
import { appendRepairRow, loadRepairPolicy, noteRepairWake, policyResolve } from '../../kit/smart-merge/repair-lane.js';
import { findConflictHunks } from '../../autopilot/build/llm-conflict-merge.js';
import { dirname, join, resolve } from 'node:path';
import { defaultProductionInProcessHandlers, type InProcessHandler, type InProcessHandlerResult } from '../../graph-runner/in-process-registry.js';
import { gitAt, SMART_MERGE_IDENTITY, type GitRun } from '../../git-fs/smart-run.js';
import { droppedOwnHunks } from '../../kit/receipt-identity/index.js';
import { ownLines } from './block-check.js';
import { hasLadderConflictMarkers } from '../../kit/smart-merge/conflict-markers.js';
import { ledgerMaps, mergeRegistry } from '../../kit/smart-merge/registry-merge.js';
import { expectMainLines, NO_RERERE_ARGS, RERERE_ARGS, runLadderSync, unmergedPaths, type LlmResolve } from '../../kit/smart-merge/conflict-ladder.js';
import ts from 'typescript';
import { revertGuard } from '../../kit/smart-merge/revert-guard.js';
import { exportListRefusal } from '../../kit/smart-merge/export-list-refs.js';
import { guardedClash } from './server-brains.js';
import { mergeUndisputed, WORDS_RULE } from './word-merge.js';
import { twoVersions } from './clash-faults.js';
import { isTestOrScene, MAIN_IN_TEST, takeMainInTest } from './main-in-tests.js';
import { changedLines, fixupFault, importsOf, shownForFixup } from './fixup-edits.js';
import { mayBeCovered, type Covered } from './covered-line.js';
import { clashFaults } from './clash-faults.js';
import { carriedAdditions, lostAdditions, revertSuspect } from './revert-suspect.js';
import { droppedMainLines } from './dropped-lines.js';
import { mayGo } from './named-lines.js';
import type { ReadAsk } from './second-read.js';
export { droppedMainLines };
import { codeParseError, validSyntax } from '../../kit/smart-merge/syntax-check.js';
import { joinImports, movedFunction } from './import-join.js';
import { LineCounter, parseDocument } from 'yaml';
import { detectStaleBaseRevert, parseDeclaredRemovals } from '../../land-guard/stale-base-revert.js';
import { debug } from '../../debug/log.js';
import {
  acceptFixup, adaptPlan, classifyMerge, intentBlock, knownKind, parseOwnerAnswer, receiptName, sharedSymbols,
  type AdaptPlan, type IntentAnswer, type OwnerVerdict, type KnownPatterns, type LedgerRow, type MergeState, type SmartMergeGraphPolicy, type SmartMergeReceipt,
} from './plan.js';

export const SMART_MERGE_GRAPH = resolve(import.meta.dir, '../../../graphs/land/smart-merge.yaml');

/** Only the exact structural answer can account for a reformatted expect record. */
export function expectMergeAccounted(path: string, base: string, own: string, main: string, result: string): boolean {
  if (!/^src\/ux-sim\/worlds\/expect\/.+\.json$/u.test(path)) return false;
  const merged = mergeRegistry(path, base, own, main);
  return merged.ok && merged.text === result;
}

export interface PrTarget { ok: true; pr: number; head: string; branch: string; body: string }
export interface PrGone { ok: false; pr: number; why: string }

export interface Generator { name: string; when: string[]; run: string[] }

/** The boundaries — everything that is not git in the worktree. */
export interface SmartMergeBoundaries {
  /** PR head · branch · body from the batched PR cache (snapshot / ls-remote) — never a per-PR REST call. */
  resolvePr(pr: number): Promise<PrTarget | PrGone>;
  /** The hunk resolver of one brain · null = this brain is unavailable (the next one is tried). */
  brain(name: string, paths: readonly string[]): LlmResolve | null;
  /** Why `brain` gave none: «unavailable» with its reason, so that a refusal never ends on the bare word. */
  brainAway?(name: string, paths: readonly string[]): string;
  /** The branch's own tests at its own head, before a brain is asked: what is red there and green on main. null = nothing, or it could not be told. */
  testsBefore?(o: { head: string; files: readonly string[]; main: string }): { red: string[]; text: string } | null;
  /** One turn of a brain on one file, for a replay that keeps them: what it was shown, what it wrote, why that was not taken. Absent = not kept. */
  turn?(t: { path: string; brain: string; shown: string; answer: string; refused?: string; noted?: string }): void;
  /** Changed-file typecheck ⊕ focused tests of `files` on `commit` (main = `main`) · unmeasured = no host measured it. */
  checks(o: { worktree: string; pr: number; commit: string; main: string; files: readonly string[] }): Promise<{ verdict: 'green' | 'red' | 'unmeasured'; detail: string }>;
  /** A previously checked identical synthetic commit, if a refresh recreated it with different timestamps. */
  resumeFocusedCommit?(o: { worktree: string; pr: number; commit: string; main: string }): string | null;
  /** The branch's own tests and scenes on the solved head, on this very host · absent = this host runs none, so main's line never stands in for one of the branch. */
  /** another brain reads a solved product file: does each side's change still take effect? null = yes, else what does not. Absent = nobody reads. */
  secondRead?(o: ReadAsk): Promise<string | null>;
  /** a brain other than the solver's answers for each lost line: does its meaning still stand? null = all do. Absent = every lost line refuses. */
  namedLines?(o: ReadAsk, lines: readonly string[]): Promise<string | null>;
  /** CLASH-COVERED-LINE: another brain than the solver's says whether the merged file does everything one lost line of the branch did. */
  coveredLine?(o: ReadAsk, line: string, dead: string): Promise<Covered>;
  testsHere?(o: { worktree: string; files: readonly string[]; main: string }): { ok: boolean; why: string; /** nothing of the branch could be run */ unmeasured?: true; mainUnmeasured?: true; /** a named test or scene is red, and main does not fail it */ red?: true };
  /** The types of the solved tree against main's, on this very host. `unmeasured` = it did not run, and nothing is pushed. */
  typesHere?(o: { worktree: string; main: string }): { ok: boolean; why: string; unmeasured?: true };
  /** Run a generator (argv) in the worktree (lockfile regen). */
  exec(argv: readonly string[], cwd: string): { ok: boolean; out: string };
  /** Raise the author's decision card (kit/incident). */
  card(c: { pr: number; head: string; cls: string; detail: string; owner: string; severity: string; by: string }): void;
  /** Intent context: ask the supervisors who know the work (req/v1) ⊕ read what they publish · resolves within waitMs ([] = silent). */
  intent?(q: { pr: number; head: string; branch: string; body: string; files: readonly string[]; waitMs: number }): Promise<IntentAnswer[]>;
  /** The owning supervisor's «main · pr · combine <how>» on files the LLM could not resolve · null = silent within waitMs. */
  askOwner?(q: { pr: number; head: string; branch: string; body: string; files: readonly string[]; detail: string; intent: string; waitMs: number }): Promise<{ from: string; text: string } | null>;
  /** One small follow-up edit (path → full new text) on the files shown, for a verify error · null = no proposal. */
  fixup?(q: { pr: number; files: Record<string, string>; error: string; intent: string; /** per file, the lines the branch's own change stands on */ near?: Record<string, number[]>; /** what main changed since the branch began, in the shown files and in the files they import */ mainChange?: string }): Promise<Record<string, string> | null>;
  /** One lesson line into the landing knowhow ledger (dedup by key). */
  lesson(l: { key: string; title: string; situation: string; prescription: string }): void;
  handoff?(row: Parameters<typeof appendRepairRow>[1]): void;
  now(): number;
}

const MAIN_CHANGE_SHOWN = 12_000; // not-policy: characters of main's change a follow-up brain is shown
/** The branch's own tests were red before any merge: no clash to solve, the branch's repair gets the red text and this head is not asked again. */
export const BRANCH_RED = 'branch-tests-red';
/** CLASH-BRANCH-EDITS-WHAT-MAIN-REMOVED: the branch rewrote lines main took out. Keeping them brings back what main removed, leaving them out loses
 *  the branch's change: no text passes both guards (12-25 #52287: six brain turns, each refused by one guard or the other). It ends as soon as one
 *  answer was refused for having a line and another for not having it: both sides are named, the branch's repair gets that text, and this head is
 *  not asked again. */
export const SIDES_CLASH = 'branch-edits-what-main-removed';
export const semanticClash = (cls?: string) => ['merge-conflict', 'conflict-markers', 'revert-guard', 'stale-base-revert', 'verify-red'].includes(cls ?? '');

export interface SmartMergeEnv {
  /** A clone whose `remote` holds main and the PR branches. */
  repo: string;
  remote: string;
  mainBranch: string;
  /** <stateRoot>/land-graph — ledger · receipts · locks · worktrees live under it. */
  landDir: string;
  known: KnownPatterns;
  generators: Generator[];
  /** Override graph publication for receipt-only board composition. */
  expectedHead?: string;
  /** For an offloaded run both objects have already been transferred; no forge credentials are needed. */
  pinnedMain?: string;
  deltaChecks?: boolean;
  reworkOwner?: string;
  pushToPr?: boolean;
}

export interface SmartMergeRunResult {
  status: string;
  path: string[];
  runId?: string;
  pr: number;
  outcome: 'merged' | 'up-to-date' | 'queued' | 'card' | 'aside' | 'gone' | 'unstarted';
  headBefore?: string;
  headAfter?: string;
  receiptPath?: string;
  state?: MergeState;
  cls?: string;
  detail?: string;
  resolutions: { path: string; type: string; brain?: string; gone?: string[]; covered?: string; refused?: string[]; noted?: string }[];
  adapt?: AdaptPlan;
  autopsy?: string;
  /** who spoke into the intent context · the owner's verdict (when asked) · whether a follow-up edit was applied */
  intentFrom?: string[];
  owner?: { from: string; verdict: string } | 'silent';
  fixup?: boolean;
}

type BoardReceipt = SmartMergeReceipt & Partial<ResolutionPatch> & { mainPatch?: string; resultTree?: string };

const ledgerPath = (env: SmartMergeEnv) => join(env.landDir, 'smart-merge.jsonl');
const receiptDir = (env: SmartMergeEnv) => join(env.landDir, 'smart-merge');
const lockDir = (env: SmartMergeEnv) => join(env.landDir, 'smart-merge', 'locks');
/** Take the half-open probe slot of an ARG rule: true = this run probes. Read-check-write of the rule's last-probe time runs under
 *  a mkdir mutex (atomic on one host · Terra #43820 r1–r3), so probes are ≥ everyMs apart across concurrent runs. A run that finds
 *  the mutex held does not probe (the holder decides) · a mutex older than 60 s (a crashed run) is taken over once. */
export function takeProbeSlot(dir: string, ruleId: string, by: string, nowMs: number, everyMs: number): boolean {
  mkdirSync(dir, { recursive: true });
  const stem = join(dir, `probe-${ruleId.replace(/[^A-Za-z0-9_-]/g, '_')}`);
  const mutex = `${stem}.lk`;
  const lock = (): boolean => { try { mkdirSync(mutex); return true; } catch { return false; } };
  if (!lock()) {
    let age = 0;
    try { age = Date.now() - statSync(mutex).mtimeMs; } catch { age = 0; }
    if (age < 60_000) return false;
    try { rmSync(mutex, { recursive: true, force: true }); } catch { /* another run took it over */ }
    if (!lock()) return false;
  }
  try {
    let last = NaN;
    try { last = Number((JSON.parse(readFileSync(`${stem}.json`, 'utf8')) as { at?: unknown }).at); } catch { last = NaN; }
    if (Number.isFinite(last) && nowMs - last < everyMs) return false;
    writeFileSync(`${stem}.json`, JSON.stringify({ by, at: nowMs }));
    return true;
  } finally { try { rmSync(mutex, { recursive: true, force: true }); } catch { /* best effort */ } }
}

export function readLedger(env: SmartMergeEnv): LedgerRow[] {
  try {
    return readFileSync(ledgerPath(env), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as LedgerRow]; } catch { return []; } });
  } catch { return []; }
}

/** The receipt the train reads for one PR·head (null = none). */
export function readSmartMergeReceipt(landDir: string, pr: number, head: string): BoardReceipt | null {
  try { return JSON.parse(readFileSync(join(landDir, 'smart-merge', receiptName(pr, head)), 'utf8')) as BoardReceipt; } catch { return null; }
}

export function readGreenSmartMergeParent(landDir: string, pr: number, head: string): string | null {
  const sm = readSmartMergeReceipt(landDir, pr, head);
  return sm?.pr === pr && sm.headBefore !== head && sm.headAfter === head && sm.verify?.checks === 'green' && /^[a-f0-9]{40}$/.test(sm.headBefore)
    ? sm.headBefore : null;
}

const fileKey = (f: string) => f.replace(/[^A-Za-z0-9._-]/g, '_');

/** Per-file lock (hot-file serialization) · exclusive create · a lock of a dead pid or past ttl is taken over. */
function takeFileLocks(dir: string, files: readonly string[], owner: string, nowMs: number, ttlMs: number): { ok: true; release: () => void } | { ok: false; heldBy: string; file: string } {
  mkdirSync(dir, { recursive: true });
  const taken: string[] = [];
  const release = () => { for (const p of taken) { try { rmSync(p, { force: true }); } catch { /* gone */ } } };
  for (const f of files) {
    const p = join(dir, `${fileKey(f)}.lock`);
    try { writeFileSync(p, JSON.stringify({ owner, at: nowMs, pid: process.pid }), { flag: 'wx' }); taken.push(p); continue; } catch { /* held */ }
    let held: { owner?: string; at?: number; pid?: number } = {};
    try { held = JSON.parse(readFileSync(p, 'utf8')); } catch { /* torn */ }
    const alive = (() => { try { if (held.pid) process.kill(held.pid, 0); return !!held.pid; } catch { return false; } })();
    if (alive && nowMs - (held.at ?? 0) < ttlMs) { release(); return { ok: false, heldBy: held.owner ?? '?', file: f }; }
    writeFileSync(p, JSON.stringify({ owner, at: nowMs, pid: process.pid })); taken.push(p);
  }
  return { ok: true, release };
}

interface RunState {
  target?: PrTarget;
  worktree?: string;
  git?: GitRun;
  main?: string;
  mergeBase?: string;
  ownBase?: string;
  state?: MergeState;
  conflicted: string[];
  headMarkers: string[];
  shared: { file: string; symbol: string }[];
  resolutions: { path: string; type: string; brain?: string; ok?: boolean; /** lines of the branch that main's line stands for */ gone?: string[]; /** CLASH-COVERED-LINE: what another brain named as doing the work of the one line in `gone` */ covered?: string; /** why each answer before this one was not taken */ refused?: string[]; noted?: string }[];
  llmTries: number;
  mainMoves: number;
  verifyError?: string;
  importCollisions?: string[];
  firstVerifyError?: string;
  failure?: { cls: string; detail: string };
  adapt?: AdaptPlan;
  release?: () => void;
  receipt?: SmartMergeReceipt;
  receiptPath?: string;
  moved: number;
  checks: 'green' | 'unmeasured' | 'skipped';
  checksDetail: string;
  autopsy?: string;
  outcome: SmartMergeRunResult['outcome'];
  /** the intent block (supervisors' answers ⊕ main commits' bodies) · '' = none */
  intent: string;
  intentFrom: string[];
  /** files the LLM left (owner question) · the owner's verdict once asked */
  unresolved: string[];
  owner?: OwnerVerdict & { from: string };
  ownerAsked: boolean;
  /** the branch's own tests before the merge: undefined = not asked · '' = none red by itself · else the names */
  ownRed?: string;
  fixupTried: boolean;
  /** the class this red ends with when the follow-up edit gives nothing */
  redClass?: string;
}

const ok = (result: Record<string, unknown>, outcome = 'ok'): InProcessHandlerResult => ({ ok: true, outcome, result });

const LOST_SHOWN = 900; // not-policy: characters of the lost lines a brain hears back
const REFUSED_ANSWER = /=(?:revert-suspect|one-side|dropped|not-kept|invalid)/u, REFUSALS_TOLD = 3; // not-policy: one per brain of the list
/** Only discard a wrapper when the entire remainder is valid for this file. */
function unwrappedAnswer(path: string, answer: string): string {
  if (validSyntax(path, answer)) return answer;
  const withoutSentence = answer.replace(/^[^\n.!?]+[.!?][ \t]*\r?\n/u, '');
  const fence = withoutSentence.match(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t\r\n]*$/u)
    // The door's historical strip removes a closing fence even when a sentence precedes the opening one.
    ?? (withoutSentence !== answer ? withoutSentence.match(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*)$/u) : null);
  const candidate = fence ? `${fence[1]}\n` : withoutSentence;
  return candidate !== answer && candidate.trim() && (validSyntax(path, candidate) || (!!fence && /\.[cm]?[jt]sx?$/i.test(path))) ? candidate : answer;
}

/** validSyntax remains the authority; these details explain its first failed parser. */
function syntaxDiagnostic(path: string, text: string): { kind: string; line: number; message: string } {
  const code = codeParseError(path, text);
  if (code) return { kind: code.startsWith('no parser in this runtime') ? 'unavailable' : 'code', line: Number(code.match(/\(line (\d+)\)/u)?.[1] ?? text.split('\n').length), message: code.replace(/ \(line \d+\)$/u, '') };
  if (/\.json$/iu.test(path)) try { JSON.parse(text); } catch (e) {
    const message = String(e), offset = Number(message.match(/position (\d+)/u)?.[1] ?? 0);
    return { kind: 'json', line: Number(message.match(/line (\d+)/iu)?.[1] ?? text.slice(0, offset).split('\n').length), message: message.split('\n')[0] ?? 'parse error' };
  }
  if (/\.(?:json|ya?ml)$/iu.test(path)) try {
    const lineCounter = new LineCounter(), doc = parseDocument(text, { uniqueKeys: true, lineCounter });
    if (doc.errors.length) { const e = doc.errors[0]!; return { kind: 'yaml', line: e.linePos?.[0]?.line ?? 1, message: e.message.split('\n')[0] ?? 'parse error' }; }
    doc.toJS();
  } catch (e) { return { kind: 'yaml', line: 1, message: String(e).split('\n')[0] ?? 'parse error' }; }
  return { kind: 'unknown', line: 1, message: 'parse error' };
}

const NAMED_CHARS = 4000; // not-policy: characters of exact lines a second try is given, whole lines only
/** CLASH-SECOND-TRY-NAMES-THE-LINES: the lines themselves, each whole, for the try that follows a refusal. A count and the first 900 characters named
 *  no line past the ninth (12-25: 22 of 54 unsolved heads ended on a lost or a revived line after two tries). */
export function namedForRetry(keep: ReadonlySet<string>, out: ReadonlySet<string>): string {
  let room = NAMED_CHARS; const whole = (lines: ReadonlySet<string>): string[] => [...lines].filter(l => l.trim() && (room -= l.length + 1) >= 0);
  const k = whole(keep), o = whole(out);
  return [...(k.length ? ['Your answer must contain each of these lines, exactly as written here:', ...k] : []), ...(o.length ? ['Your answer must not contain these lines, main took them out:', ...o] : [])].join('\n');
}
/** What the second reader sees of a solved file (already in the worktree): each side's change, and what the answer changes against main. */
/** Every one of these lines was added by the branch and by the branch alone: a line of main never goes on a reader's word. */
function onlyOwn(d: Pick<ReadAsk, 'own' | 'main'>, lines: readonly string[]): boolean {
  const added = (diff: string) => new Set(diff.split('\n').filter(l => l.startsWith('+') && !l.startsWith('+++')).map(l => l.slice(1).trim()));
  const own = added(d.own), main = added(d.main);
  return lines.every(l => own.has(l.trim()) && !main.has(l.trim()));
}
function readDiffs(git: GitRun, path: string): Pick<ReadAsk, 'own' | 'main' | 'solved'> {
  const blob = git(['hash-object', '-w', '--', path]).stdout.trim(), diff = (a: string, b: string): string => git(['diff', '-U6', '--no-color', '--no-ext-diff', '--no-textconv', a, b]).stdout;
  return { own: diff(`:1:${path}`, `:2:${path}`), main: diff(`:1:${path}`, `:3:${path}`), solved: diff(`:3:${path}`, blob) };
}
/** Main's rewritten lines that one line of the answer carries together with the branch's change: the line is not main's word for word, and nothing of it is lost. */
const carriedInFile = (git: GitRun, path: string, out: string): Set<string> => carriedAdditions(git(['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', `:1:${path}`, `:3:${path}`]).stdout, out);
/** Only a standalone title property in the same uniquely identified scenario can be forgiven. */
export function sceneMainTitleLines(path: string, branch: string, main: string, out: string, base: string | null = null): string[] {
  if (!/^src\/ux-sim\/sim-world\/.+\.tsx?$/u.test(path)) return [];
  type Title = { value: string; line: string | null };
  const scenarios = (text: string): Map<string, Title | null> | null => {
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    if ((file as typeof file & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length) return null;
    const found = new Map<string, Title | null>();
    const walk = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const props = node.properties.filter(ts.isPropertyAssignment);
        const get = (name: string) => props.filter(p => (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name);
        const ids = get('id'), titles = get('title');
        if (ids.length === 1 && titles.length === 1 && ts.isStringLiteral(ids[0]!.initializer) && ts.isStringLiteral(titles[0]!.initializer)) {
          const id = ids[0]!.initializer.text, p = titles[0]!, start = p.getStart(file), end = p.end;
          const row = file.getLineAndCharacterOfPosition(start).line, last = file.getLineAndCharacterOfPosition(end).line;
          const line = text.split('\n')[row]!, col = file.getLineAndCharacterOfPosition(start).character;
          const prefix = line.slice(0, col), idProp = ids[0]!;
          const idStart = idProp.getStart(file), idRow = file.getLineAndCharacterOfPosition(idStart);
          const idOnly = idRow.line === row && /^\s*$/u.test(prefix.slice(0, idRow.character)) &&
            prefix.slice(idRow.character).trim() === `${text.slice(idStart, idProp.end)},`;
          const isolated = row === last && (/^\s*$/u.test(prefix) || idOnly) && /^\s*,?\s*$/u.test(line.slice(col + end - start));
          found.set(id, found.has(id) ? null : { value: titles[0]!.initializer.text, line: isolated ? line.trim() : null });
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(file); return found;
  };
  const a = scenarios(branch), b = scenarios(main), c = scenarios(out), o = base === null ? new Map<string, Title | null>() : scenarios(base); if (!a || !b || !c || !o) return [];
  const gone: string[] = [];
  for (const [id, own] of a) {
    const theirs = b.get(id), result = c.get(id);
    // Main wins only a title main itself wrote: one that main left as it was is the branch's rewrite being lost.
    if (o.has(id) && o.get(id)?.value === theirs?.value) continue;
    if (own?.line && theirs && result && own.value !== theirs.value && result.value === theirs.value) gone.push(own.line);
  }
  return gone;
}

export function excludeMainWonLines(git: GitRun, baseRef: string, branchRef: string, mainRef: string, resultRef: string, lost: string[]): string[] {
  const exempt = new Set<string>();
  const candidates = new Set(lost.map(line => line.slice(0, line.indexOf(': '))).filter(Boolean));
  for (const path of candidates) {
    if (!/^src\/ux-sim\/(?:worlds\/expect|sim-world)\//u.test(path)) continue;
    const at = (ref: string) => git(['show', `${ref}:${path}`]);
    const [base, own, main, result] = [at(baseRef), at(branchRef), at(mainRef), at(resultRef)];
    if (own!.status !== 0 || main!.status !== 0 || result!.status !== 0) continue;
    const lines = path.startsWith('src/ux-sim/worlds/expect/')
      ? expectMainLines(path, base!.status === 0 ? base!.stdout : null, own!.stdout, main!.stdout, result!.stdout)
      : sceneMainTitleLines(path, own!.stdout, main!.stdout, result!.stdout, base!.status === 0 ? base!.stdout : null);
    for (const line of lines) {
      // An identical line elsewhere could represent another promise.
      if (own!.stdout.split('\n').filter(l => l.trim() === line).length === 1) exempt.add(`${path}: ${line}`);
    }
  }
  return lost.filter(line => !exempt.has(line));
}

/** What one resolved file (already written to the worktree) no longer carries of either side, by the two rules the whole tree is judged
 *  with after the last file — told here, while another brain can still be asked. null = nothing is missing. */
export function lostInFile(git: GitRun, path: string, out: string): { lines: number; sample: string; wrong?: true; /** the lines by themselves, when that is all that is missing */ named?: string[]; /** every missing line, whole */ keep?: string[]; /** every line main took out that is there again, whole */ revived?: string[] } | null {
  const blob = git(['hash-object', '-w', '--', path]).stdout.trim();
  const diff = (a: string, b: string): string => {
    const r = git(['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', a, b]);
    if (r.status !== 0) return '';
    return r.stdout.replace(/^diff --git .*$/mu, () => `diff --git a/${path} b/${path}`).replace(/^--- .*$/mu, () => `--- a/${path}`).replace(/^\+\+\+ .*$/mu, () => `+++ b/${path}`);
  };
  const own = diff(`:1:${path}`, `:2:${path}`), theirs = diff(`:1:${path}`, `:3:${path}`);
  if (!blob || !own) return null; // an added file has no base: the whole-tree guards still read it
  const text = (n: 1 | 2 | 3): string => git(['show', `:${n}:${path}`]).stdout;
  const faults = clashFaults(text(1), { text: text(2), patch: own }, { text: text(3), patch: theirs }, out);
  const said = (rule: RegExp): string[] => faults.flatMap(f => { const m = rule.exec(f); return m ? [m[1]!] : []; });
  if (faults.length) return { lines: faults.length, sample: faults.join(' ⏎ '), wrong: true, keep: said(/^main rewrote this line and it must stay word for word: (.*)$/su),
    revived: said(/^main took out (?:or rewrote )?this line and the answer (?:brings it back|keeps a rewritten form of it): (.*)$/su) };
  const lost = lostAdditions(own, theirs, () => out);
  const left: string[] = [], lines = droppedOwnHunks(own, diff(`:3:${path}`, blob), theirs, false, (_, line) => left.push(line)).reduce((n, f) => n + f.lines, 0);
  // the hunks that are not there hold the named lines and no other
  if (lost.length) { const named = lost.map(l => l.slice(path.length + 2)); return { lines: lost.length, sample: named.join(' ⏎ '), keep: named, ...(lines <= named.length ? { named } : {}) }; }
  return lines ? { lines, sample: `a change of the pull request that main's copy does not have${left.length ? ` — ${ownLines(left)}` : ''}`, keep: left.filter(l => l.startsWith('+') && l.trim().length > 1).map(l => l.slice(1)) } : null;
}

/** Lines of `git diff -U0 a b` that ADD a conflict marker → the files carrying them. */
function addedMarkerFiles(git: GitRun, a: string, b: string): string[] {
  const r = git(['diff', '-U0', '--no-color', '--no-renames', a, b]);
  const hits = new Set<string>(); let file = '';
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('+++ ')) { file = line === '+++ /dev/null' ? '' : line.slice(4).replace(/^b\//, ''); continue; }
    if (line.startsWith('+') && file && hasLadderConflictMarkers(line.slice(1))) hits.add(file);
  }
  return [...hits];
}

/** The handlers bound to one run (exported for the runner registry and sims). */
export function smartMergeHandlers(pr: number, env: SmartMergeEnv, b: SmartMergeBoundaries, policy: SmartMergeGraphPolicy, st: RunState, graphPath = SMART_MERGE_GRAPH): Record<string, InProcessHandler> {
  const pushToPr = env.pushToPr ?? (readGraphFile(graphPath)?.push_to_pr === true);
  const git = () => st.git!;
  const fail = (cls: string, detail: string): InProcessHandlerResult => {
    const full = st.verifyError ? `${detail}\nverify (before): ${st.verifyError.slice(0, 1500)}` : detail;
    st.failure = { cls, detail: full }; return { ok: true, outcome: 'fail', result: { cls, detail: full } };
  };
  const rev = (ref: string) => git()(['rev-parse', '--verify', '-q', ref]).stdout.trim();
  const fetchMain = (): string | null => {
    if (env.pinnedMain) return env.pinnedMain;
    const f = git()(['fetch', '-q', env.remote, `+refs/heads/${env.mainBranch}:refs/remotes/${env.remote}/${env.mainBranch}`], { timeoutMs: 300_000 });
    return f.status === 0 ? rev(`refs/remotes/${env.remote}/${env.mainBranch}`) || null : null;
  };
  const mainRef = () => `refs/remotes/${env.remote}/${env.mainBranch}`;
  const commitMerge = (msg: string): boolean => {
    const inMerge = git()(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0;
    const staged = git()(['diff', '--cached', '--quiet']).status !== 0;
    if (!inMerge && !staged) return true;
    // rerere never records an unverified resolution (12-04 live #42378: a RED LLM resolution was replayed on the retry)
    const r = git()([...SMART_MERGE_IDENTITY, '-c', 'rerere.enabled=false', 'commit', '--no-verify', '-q', ...(inMerge ? ['--no-edit', '-m', msg] : ['-m', msg])]);
    return r.status === 0;
  };

  /** Both sides' intent for the LLM: the PR body, its own commit subjects, the main commits that touched the file, the verify error. */
  const contextFor = (path: string, text: string): string => {
    const t = st.target!;
    const own = git()(['log', '--no-merges', '--format=- %s', `${mainRef()}..${t.head}`]).stdout.trim();
    const theirs = git()(['log', `-${policy.llm.contextMainCommits}`, '--no-merges', '--format=- %s', `${st.mergeBase}..${mainRef()}`, '--', path]).stdout.trim();
    const budget = Math.floor(policy.llm.contextMaxChars / 5);
    const lines = text.split('\n');
    const hunks = (findConflictHunks(text) ?? []).map(({ start, end }) => {
      const block = lines.slice(start + 1, end);
      const split = block.indexOf('=======');
      const ours = block.slice(0, split).join('\n').split('|||||||')[0]!;
      return `L${start + 1} PR: ${ours.slice(0, budget / 3)} | main: ${block.slice(split + 1).join('\n').slice(0, budget / 3)}`;
    });
    const parts = [
      `PR #${t.pr} (ours = the PR branch) — intent:`, t.body.trim().slice(0, budget),
      `Conflicting hunks in ${path}:`, hunks.join('\n').slice(0, budget),
      st.intent.slice(0, budget),
      ...(st.verifyError ? ['The previous resolution failed verification — fix this:', st.verifyError.slice(0, budget)] : []),
      'Resolve hunk by hunk so BOTH changes survive. Never take one side wholesale.',
      ...(st.owner?.verdict === 'combine' ? [`The owning supervisor (${st.owner.from}) says how to combine — follow it:`, st.owner.how] : []),
      `main commits touching ${path} since the merge base (theirs = main) — keep their change too:`, theirs || '(none)',
      'PR commits:', own || '(none)',
    ];
    return parts.join('\n').slice(0, policy.llm.contextMaxChars);
  };

  return {
    'smart-merge-intake': async () => {
      const t = await b.resolvePr(pr);
      if (!t.ok) { st.outcome = 'gone'; return ok({ why: t.why }, 'gone'); }
      st.target = t;
      const wt = join(env.landDir, 'smart-merge', 'wt', `${pr}-${b.now()}`);
      const repoGit = gitAt(env.repo);
      const f = env.pinnedMain ? repoGit(['cat-file', '-e', `${t.head}^{commit}`]) : repoGit(['fetch', '-q', env.remote, `+refs/heads/${env.mainBranch}:refs/remotes/${env.remote}/${env.mainBranch}`, `+refs/heads/${t.branch}:refs/smart-merge/${pr}`], { timeoutMs: 300_000 });
      if (f.status !== 0) return fail('fetch-failed', f.stderr.trim().slice(0, 300));
      const at = env.pinnedMain ? t.head : repoGit(['rev-parse', `refs/smart-merge/${pr}`]).stdout.trim();
      if (!/^[0-9a-f]{40}$/.test(at)) return fail('fetch-failed', `branch ${t.branch} unreadable after fetch`);
      // the PR cache may lag one push behind — the fetched branch tip is the truth (the merge starts from it)
      if (env.expectedHead && at !== env.expectedHead) { st.outcome = 'gone'; return ok({ why: 'Head moved' }, 'gone'); }
      if (at !== t.head) { debug.log('smart-merge-graph', 'head-from-fetch', { pr, cache: t.head, fetched: at }); st.target = { ...t, head: at }; }
      mkdirSync(join(env.landDir, 'smart-merge', 'wt'), { recursive: true });
      const add = repoGit(['worktree', 'add', '-q', '--detach', wt, at]);
      if (add.status !== 0) return fail('worktree-failed', add.stderr.trim().slice(0, 300));
      st.worktree = wt; st.git = gitAt(wt, { timeoutMs: 300_000 });
      return ok({ head: at, branch: t.branch });
    },

    'smart-merge-adapt': async () => {
      const t = st.target!;
      const main = rev(mainRef());
      const files = git()(['diff', '--name-only', `${main}...${t.head}`]).stdout.split('\n').filter(Boolean);
      const plan = adaptPlan(readLedger(env), policy, files, b.now());
      st.adapt = plan;
      let hotBusy = false; let heldBy = '';
      if (plan.serialize.length) {
        const lk = takeFileLocks(lockDir(env), plan.serialize, `#${pr}`, b.now(), policy.arg.lockTtlMin * 60_000);
        if (lk.ok) st.release = lk.release; else { hotBusy = true; heldBy = `${lk.file} held by ${lk.heldBy}`; st.outcome = 'queued'; }
      }
      // half-open probe slot (Terra #43820 r1): one probe per rule per probe_every_min across concurrent runs — an exclusive marker
      // file; a run that loses the slot keeps the rule (skip) instead of a second LLM call before the first probe's row lands.
      for (const id of [...plan.probes]) {
        const rule = policy.arg.rules.find((r) => r.id === id);
        if (rule?.probeEveryMin === undefined || takeProbeSlot(lockDir(env), id, `#${pr}`, b.now(), rule.probeEveryMin * 60_000)) continue;
        plan.probes = plan.probes.filter((x) => x !== id); plan.fired.push(id);
        if (rule.action === 'observe-llm') plan.lowLlmSuccess = true;
        if (rule.action === 'known-to-llm') plan.knownToLlm = true;
      }
      debug.log('smart-merge-graph', 'adapt', { pr, fired: plan.fired, probes: plan.probes, serialize: plan.serialize, hotBusy });
      return ok({ hot_busy: hotBusy, held_by: heldBy, serialize: plan.serialize.length, low_llm_success: plan.lowLlmSuccess, known_to_llm: plan.knownToLlm, fired: plan.fired.join(','), probes: plan.probes.join(',') });
    },

    'smart-merge-merge': async () => {
      const t = st.target!;
      const main = fetchMain();
      if (!main) return fail('fetch-failed', 'git fetch main failed');
      // a retry after a RED verify starts again from the PR head (the LLM gets the error in its context)
      const retry = !!st.verifyError;
      if (retry) {
        st.firstVerifyError ??= st.verifyError;
        if (git()(['reset', '-q', '--hard', t.head]).status !== 0) return fail('reset-failed', 'Cannot restart from PR head');
        st.resolutions = st.resolutions.filter(r => r.ok === false);
      }
      st.main = main;
      const headNow = rev('HEAD');
      st.mergeBase = git()(['merge-base', headNow, main]).stdout.trim();
      st.ownBase ??= git()(['merge-base', t.head, main]).stdout.trim();
      const upToDate = git()(['merge-base', '--is-ancestor', main, headNow]).status === 0;
      const mainDiff = git()(['diff', '-U0', '--no-color', st.mergeBase, main]).stdout;
      const prDiff = git()(['diff', '-U0', '--no-color', st.mergeBase, headNow]).stdout;
      st.shared = sharedSymbols(mainDiff, prDiff);
      st.headMarkers = addedMarkerFiles(git(), st.ownBase, headNow);
      st.conflicted = [];
      if (!upToDate) {
        // the retry merges WITHOUT rerere: a replayed resolution is exactly the one verify just refused
        const m = git()([...SMART_MERGE_IDENTITY, ...(retry ? [...NO_RERERE_ARGS, '-c', 'merge.conflictStyle=diff3'] : RERERE_ARGS), 'merge', '--no-ff', '--no-commit', main]);
        st.conflicted = unmergedPaths(git());
        const out = `${m.stdout}${m.stderr}`;
        // rerere staged a recorded (verified-at-the-time) resolution: a known pattern — verify still checks it
        const replayed = [...out.matchAll(/^(?:Staged|Resolved) '([^']+)' using previous resolution/gm)].map((x) => x[1]!);
        for (const path of replayed) st.resolutions.push({ path, type: 'known:rerere', ok: true });
        if (m.status !== 0 && !st.conflicted.length && !replayed.length) return fail('merge-failed', out.trim().slice(0, 300));
      }
      st.state = classifyMerge({ conflicted: st.conflicted, headMarkers: st.headMarkers, sharedSymbols: st.shared.length, upToDate, minSharedSymbols: policy.semantic.minSharedSymbols });
      if ((st.state === 'clean' || st.state === 'risk') && !commitMerge(`Merge ${env.mainBranch} into #${pr} (smart-merge-graph)`)) return fail('commit-failed', 'merge commit failed');
      if (st.state === 'clean' || st.state === 'risk') st.resolutions.push({ path: '*', type: 'clean', ok: true });
      debug.log('smart-merge-graph', 'merge', { pr, state: st.state, conflicted: st.conflicted, shared: st.shared.length, markers: st.headMarkers });
      return ok({ state: st.state, conflicted: st.conflicted.length, shared_symbols: st.shared.length, markers: st.headMarkers.length });
    },

    'smart-merge-known': async () => {
      const wt = st.worktree!;
      // retry after a refused verify / knownToLlm → straight to the LLM, except policy ledgers (by-key merge only · never an LLM)
      const skipKnown = (!!st.verifyError || st.adapt?.knownToLlm === true) && !st.conflicted.some(path => ledgerMaps(path).length);
      const regen = new Set<string>();
      {
        for (const path of [...st.conflicted]) {
          const kind = knownKind(path, env.known);
          if (kind !== 'lockfile' && kind !== 'generated') continue;
          // generated / lockfile: main's copy wins, the generator re-derives it from the merged sources
          if (git()(['checkout', '--theirs', '--', path]).status === 0 && git()(['add', '--', path]).status === 0) {
            st.resolutions.push({ path, type: `known:${kind}`, ok: true });
            for (const g of env.generators) if (g.when.includes(path)) regen.add(g.name);
          }
        }
        // registry / JSON / append-only / import lists: the kit's structural ladder (by key · union · never an LLM)
        const ladder: ReturnType<typeof runLadderSync> = skipKnown ? { resolved: [], remaining: [] } : runLadderSync(git(), wt);
        const aside = ladder.remaining.find(f => ledgerMaps(f.path).length);
        if (aside) return fail('merge-conflict', `${aside.path} · ${aside.clash?.keys.join(', ') ?? 'unverified ledger merge'}`);
        // the repair lane's settled choices (a retired path main deleted · the release line's version) are the same here
        const repair = ladder.remaining.length ? loadRepairPolicy() : null;
        if (repair) ladder.resolved.push(...policyResolve(repair)(git(), wt, ladder.remaining).resolved);
        for (const r of ladder.resolved) if (!st.resolutions.some((x) => x.path === r.path)) st.resolutions.push({ path: r.path, type: `known:${r.rule}`, ok: true, ...(r.gone?.length ? { gone: r.gone } : {}) });
        for (const g of env.generators.filter((x) => regen.has(x.name))) {
          const r = b.exec(g.run, wt);
          if (!r.ok) return fail('generator-failed', `${g.name}: ${r.out.slice(0, 300)}`);
          for (const p of g.when) if (existsSync(join(wt, p))) git()(['add', '--', p]);
        }
      }
      const left = unmergedPaths(git());
      st.conflicted = left;
      if (!left.length && !commitMerge(`Merge ${env.mainBranch} into #${pr} (smart-merge-graph · known patterns)`)) return fail('commit-failed', 'merge commit failed');
      return ok({ left: left.length, resolved: st.resolutions.filter((r) => r.type.startsWith('known')).length });
    },

    'smart-merge-llm': async () => {
      const wt = st.worktree!;
      st.llmTries += 1;
      // CLASH-BRANCH-RED-IS-NOT-A-CLASH: asked once, before the first brain. A branch red by itself is repaired, not merged.
      if (b.testsBefore && st.ownRed === undefined && st.conflicted.length) {
        const own = git()(['diff', '--no-renames', '--name-only', '-z', '--diff-filter=d', st.mergeBase!, st.target!.head]).stdout.split('\0').filter(Boolean);
        const red = b.testsBefore({ head: st.target!.head, files: own, main: st.main! });
        st.ownRed = red ? red.red.join(' · ') : '';
        if (red) return fail(BRANCH_RED, `the branch's own tests are red at its own head, before any merge: ${red.red.slice(0, 5).join(' · ')}. No merge was tried and no brain was asked; this is the branch's to repair.\n${red.text}`);
      }
      // conflicted files (git stopped) or files whose ADDED lines carry markers (a head committed with markers)
      const targets = st.conflicted.length ? st.conflicted : st.headMarkers;
      const unresolved: string[] = [];
      // CLASH-TWO-VERSIONS-ONE-LINE: each clashing file is read once by the device before the first brain is asked.
      const read = new Map<string, { pairs: ReturnType<typeof twoVersions>; mainWins: string }>();
      if (st.llmTries === 1 && st.conflicted.length && !st.verifyError) for (const path of targets) {
        if (guardedClash([path]).length) continue;
        const stage = [1, 2, 3].map(n => git()(['show', `:${n}:${path}`]));
        let text: string; try { text = readFileSync(join(wt, path), 'utf8'); } catch { continue; }
        if (stage.some(s => s.status !== 0) || !hasLadderConflictMarkers(text)) continue;
        const dir = join(wt, '.git-smart-merge-read'); mkdirSync(dir, { recursive: true });
        const [fb, fo, ft] = ['base', 'ours', 'theirs'].map(n => join(dir, n));
        writeFileSync(fb!, stage[0]!.stdout); writeFileSync(fo!, stage[1]!.stdout); writeFileSync(ft!, stage[2]!.stdout);
        const wins = (side: string): string => git()(['merge-file', '-p', side, fo!, fb!, ft!]).stdout;
        const mainWins = wins('--theirs');
        rmSync(dir, { recursive: true, force: true });
        const patch = (a: number, b: number): string => git()(['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', `:${a}:${path}`, `:${b}:${path}`]).stdout;
        const own = { text: stage[1]!.stdout, patch: patch(1, 2) }, theirs = { text: stage[2]!.stdout, patch: patch(1, 3) };
        read.set(path, { pairs: twoVersions(own, theirs), mainWins });
      }
      for (const path of targets) {
        let text: string;
        try { text = readFileSync(join(wt, path), 'utf8'); } catch { unresolved.push(`${path} (unreadable · delete/modify)`); continue; }
        if (!hasLadderConflictMarkers(text)) { unresolved.push(`${path} (not a text conflict)`); continue; }
        const ours = git()(['show', `:2:${path}`]); const theirs = git()(['show', `:3:${path}`]); const baseStage = git()(['show', `:1:${path}`]);
        let noted: string | undefined;
        let done = false; const tried: string[] = [], keep = new Set<string>(), revived = new Set<string>();
        // CLASH-TWO-VERSIONS-ONE-LINE: where every disputed line has one line that carries both, the device writes it into main's answer; no brain
        const pairs = read.get(path)?.pairs ?? [];
        if (pairs.length && pairs.every(p => p.joined) && (b.secondRead || (b.testsHere && b.typesHere))) {
          const joinedText = read.get(path)!.mainWins.split('\n').map(l => { const p = pairs.find(x => x.main === l.trim()); return p ? `${l.slice(0, l.length - l.trimStart().length)}${p.joined}` : l; }).join('\n');
          if (validSyntax(path, joinedText)) {
            writeFileSync(join(wt, path), joinedText);
            const unread = lostInFile(git(), path, joinedText)?.sample ?? (b.secondRead && !isTestOrScene(path) ? await b.secondRead({ path, solver: WORDS_RULE, ...readDiffs(git(), path), guarded: !!guardedClash([path]).length, onNote: note => { noted = note; } }) : null);
            if (!unread) { git()(['add', '--', path]); st.resolutions.push({ path, type: WORDS_RULE, ok: true, ...(noted ? { noted } : {}) }); if (noted) b.turn?.({ path, brain: WORDS_RULE, shown: '', answer: '', noted }); continue; }
            writeFileSync(join(wt, path), text); tried.push(`joined=not-kept ${unread.slice(0, LOST_SHOWN)}`);
          }
        }
        // one order for a line with two versions, from the first try on: never «must contain» for each of the two
        const oneLine = pairs.length ? `\nThese are two versions of ONE line. Write one line for each pair, in place of both:\n${pairs.map(p => p.joined ? `- write exactly: ${p.joined}` : `- the PR has: ${p.own}\n  main has: ${p.main}\n  write one line that carries both changes; neither of the two may stand as it is`).join('\n')}`.slice(0, NAMED_CHARS) : '';
        const paired = new Set(pairs.flatMap(p => [p.own, p.main]));
        let torn: string[] = [];
        /** the reader's words about an answer of this file that kept every line · a lost line that nothing covers */
        let dead = '', uncovered = '';
        let told: { brain: string; shown: string; answer: string; at: number } | undefined;
        const kept = (taken = false): void => { if (told && b.turn) b.turn({ path, brain: told.brain, shown: told.shown, answer: told.answer, ...(taken ? (noted ? { noted } : {}) : { refused: tried.slice(told.at).join(' · ') }) }); told = undefined; };
        // CLASH-WORD-MERGE: what no word disputes needs no brain, on the first try; a brain gets only the blocks that are left
        const plain = (b.secondRead || (b.testsHere && b.typesHere)) && st.llmTries === 1 && st.conflicted.length && !st.verifyError && !guardedClash([path]).length ? mergeUndisputed(text) : null;
        if (plain?.merged) {
          if (!plain.left && validSyntax(path, plain.text)) {
            writeFileSync(join(wt, path), plain.text);
            const unread = lostInFile(git(), path, plain.text)?.sample ?? (b.secondRead && !isTestOrScene(path) ? await b.secondRead({ path, solver: WORDS_RULE, ...readDiffs(git(), path), guarded: !!guardedClash([path]).length, onNote: note => { noted = note; } }) : null);
            if (!unread) { git()(['add', '--', path]); st.resolutions.push({ path, type: WORDS_RULE, ok: true, ...(noted ? { noted } : {}) }); if (noted) b.turn?.({ path, brain: WORDS_RULE, shown: '', answer: '', noted }); continue; }
            writeFileSync(join(wt, path), text); tried.push(`words=not-kept ${unread.slice(0, LOST_SHOWN)}`);
          } else if (plain.left) text = plain.text;
        }
        // SMART-MERGE-HUNK-FIRST ②: the next brain hears why every answer before it was refused, its own too. A brain that was away or was not
        // asked says nothing: on 12-25 «hard=unavailable» was all the second round heard, and the same answer came back.
        const refusals = (): string[] => tried.filter(t => REFUSED_ANSWER.test(t)).map(t => t.slice(0, LOST_SHOWN));
        const withRefusal = (ctx: string): string => {
          const said = [...new Set(refusals().map(t => t.slice(t.indexOf('=') + 1)))].slice(-REFUSALS_TOLD).map(t => `- ${t}`);
          const single = (set: ReadonlySet<string>): Set<string> => new Set([...set].filter(l => !paired.has(l.trim())));
          const lines = namedForRetry(single(keep), single(revived));
          if (!said.length && oneLine) return `${ctx.slice(0, policy.llm.contextMaxChars)}${oneLine}`;
          return said.length ? `${ctx.slice(0, policy.llm.contextMaxChars)}\nEarlier answers for this file were refused:\n${said.join('\n')}\n${lines ? `${lines}\n` : ''}${oneLine ? `${oneLine.trimStart()}\n` : ''}Write one answer that meets every point above: keep every line main added, keep the PR's change, leave out what main took out, and do not copy one side.` : ctx;
        };
        // the retry starts one brain further down the list — the brain whose resolution verify refused does not get it again
        const brains = [...policy.llm.brains.slice(Math.min(st.llmTries - 1, policy.llm.brains.length - 1)), ...policy.llm.brains.slice(0, Math.min(st.llmTries - 1, policy.llm.brains.length - 1))];
        // an answer that lost lines or copied one side is asked once more: the refusal names the lines, and naming them is what helps
        for (const [turn, name] of [...brains, ...brains].entries()) {
          if (turn >= brains.length && !REFUSED_ANSWER.test(tried.at(turn - brains.length) ?? '')) { tried.push(`${name}=not asked again`); continue; }
          kept();
          const brain = b.brain(name, [path]);
          if (!brain) { tried.push(`${name}=${b.brainAway?.(name, [path]) ?? 'unavailable'}`); continue; }
          let out: string;
          const shown = withRefusal(contextFor(path, text));
          try { out = await brain(path, text, wt, shown); told = { brain: name, shown, answer: out, at: tried.length }; } catch (e) { tried.push(`${name}=${(e as Error).message.slice(0, 60)}`); continue; }
          // never «take ours» (or theirs) wholesale: one side's copy drops the other side's change
          out = unwrappedAnswer(path, out);
          const moved = !guardedClash([path]).length && baseStage.status === 0 && ours.status === 0 && theirs.status === 0 ? movedFunction(path, baseStage.stdout, ours.stdout, theirs.stdout, out) : undefined;
          if (moved) { tried.push(`${name}=${moved}`); kept(); return fail(SIDES_CLASH, `${path}: ${moved}`); }
          const joinedOriginal = out;
          const joined = guardedClash([path]).length ? { text: out, names: [], collisions: [] } : joinImports(path, out, theirs.stdout, !!b.typesHere);
          out = joined.text;
          const wholesale = (ours.status === 0 && out === ours.stdout && ours.stdout !== theirs.stdout) || (theirs.status === 0 && out === theirs.stdout && ours.stdout !== theirs.stdout);
          const marker = out.split('\n').findIndex(line => hasLadderConflictMarkers(line));
          const invalid = !validSyntax(path, out);
          const diagnostic = invalid ? syntaxDiagnostic(path, out) : null;
          // Only the same available parser failing on an input can defer this check to types.
          const badSide = !!(diagnostic && diagnostic.kind !== 'unknown' && diagnostic.kind !== 'unavailable' && b.typesHere && [ours, theirs].some(side => side.status === 0 && !validSyntax(path, side.stdout) && syntaxDiagnostic(path, side.stdout).kind === diagnostic.kind));
          if (!out.trim() || marker >= 0 || (invalid && !badSide) || wholesale) {
            const d = diagnostic;
            const why = wholesale ? 'one-side' : !out.trim() ? 'invalid: empty answer' : marker >= 0 ? `invalid: conflict marks left at line ${marker + 1}` : `invalid: not valid code at line ${d!.line}: ${d!.message} · ${(out.split('\n')[d!.line - 1] ?? '').slice(0, LOST_SHOWN)}`;
            tried.push(`${name}=${why}`); continue;
          }
          // the revert guard per file, before the commit (live #42378: two LLM outputs dropped 5 and 18 of main's lines):
          // main's lines missing from the output must be lines the PR's own change removed (base → ours)
          const dropped = ours.status === 0 && theirs.status === 0 && baseStage.status === 0 ? droppedMainLines(baseStage.stdout, ours.stdout, theirs.stdout, out).filter(l => !carriedInFile(git(), path, out).has(l)) : [];
          if (dropped.length >= policy.verify.revertGuardMinLines) { for (const l of dropped) keep.add(l); tried.push(`${name}=dropped ${dropped.length} main line(s) e.g. ${dropped.map(l => JSON.stringify(l.trim())).join(' ⏎ ').slice(0, LOST_SHOWN)}`); continue; }
          writeFileSync(join(wt, path), out);
          // Judge line preservation against the original answer too: a join must not hide
          // unrelated lost edits, but a mechanical rewrite alone must not cause a retry.
          const rawLost = joined.names.length ? (() => { writeFileSync(join(wt, path), joinedOriginal); const r = lostInFile(git(), path, joinedOriginal); writeFileSync(join(wt, path), out); return r; })() : null;
          const lost = joined.names.length && !rawLost ? null : lostInFile(git(), path, out);
          for (const l of lost?.keep ?? []) keep.add(l); for (const l of lost?.revived ?? []) revived.add(l);
          // CLASH-BRANCH-EDITS-WHAT-MAIN-REMOVED: one answer was refused for having a line, another for not having it. No text passes both: stop asking.
          const kept2 = new Set([...keep].map(l => l.trim()));
          torn = [...new Set([...revived].map(l => l.trim()))].filter(l => kept2.has(l) && !paired.has(l));
          if (torn.length && lost) { writeFileSync(join(wt, path), text); tried.push(`${name}=revert-suspect ${lost.wrong ? 'not taken' : `lost ${lost.lines} added line(s)`}: ${lost.sample.slice(0, LOST_SHOWN)}`); break; }
          // CLASH-NAMED-LINES: an import, a comment or a sentence may go when another brain answers for each of them; the pull request is told
          const named = lost?.named && lost.named.length <= policy.llm.goneLinesMax && lost.named.every(mayGo) && b.namedLines ? lost.named : undefined;
          const missed = named ? await b.namedLines!({ path, solver: name, ...readDiffs(git(), path) }, named) : null;
          if (missed) { writeFileSync(join(wt, path), text); tried.push(`${name}=not-kept ${missed.slice(0, LOST_SHOWN)}`); continue; }
          // CLASH-COVERED-LINE: the reader refused an answer that kept both lines, and this one is refused for one line it does not keep. No text
          // passes both: another brain says once whether the merged file does all that line did. Yes = it may go and is named; no = it ends here.
          const ones = !named && dead && lost && !lost.wrong && lost.named?.length && lost.named.length <= policy.llm.goneLinesMax && lost.named.every(mayBeCovered) && onlyOwn(readDiffs(git(), path), lost.named) && !isTestOrScene(path) && b.coveredLine && b.testsHere ? lost.named : undefined;
          let covered: Covered | undefined; const by: string[] = [];
          for (const one of ones ?? []) { // each line has its own answer: the first that is not covered ends it
            covered = await b.coveredLine!({ path, solver: name, ...readDiffs(git(), path) }, one, dead);
            if (b.turn) b.turn({ path, brain: 'covered-line', shown: `${one}\n${dead}`, answer: covered.ok ? `COVERS ${covered.by}` : `MISSING ${covered.why}`, ...(covered.ok ? {} : { refused: covered.why }) });
            if (!covered.ok) { if (!covered.nobody) uncovered = `the pull request's line «${one}» cannot stand next to main's lines (${dead.slice(0, 240)}), and without it something is missing (${covered.why})`; break; } // not-policy: length of a reason
            by.push(covered.by);
          }
          if (covered && !covered.ok) {
            writeFileSync(join(wt, path), text); tried.push(`${name}=not-covered ${covered.why.slice(0, LOST_SHOWN)}`);
            if (uncovered) break;
            continue;
          }
          if (lost && !named && !covered?.ok) { writeFileSync(join(wt, path), text); tried.push(`${name}=revert-suspect ${lost.wrong ? 'not taken' : `lost ${lost.lines} added line(s)`}: ${lost.sample.slice(0, LOST_SHOWN)}`); continue; }
          noted = undefined;
          // CLASH-SECOND-READ: every line can be there and the change still be dead (12-25: main's old return stood in front of the branch's new condition)
          const unread = b.secondRead && !isTestOrScene(path) ? await b.secondRead({ path, solver: name, ...readDiffs(git(), path), guarded: !!guardedClash([path]).length, onNote: note => { noted = note; } }) : null;
          if (unread) { dead ||= unread; writeFileSync(join(wt, path), text); tried.push(`${name}=not-kept ${unread.slice(0, LOST_SHOWN)}`); continue; }
          git()(['add', '--', path]);
          if (joined.collisions?.length) st.importCollisions = [...(st.importCollisions ?? []), ...joined.collisions];
          st.resolutions.push({ path, type: 'llm', brain: name, ok: true, ...(noted ? { noted } : {}), ...(named ? { gone: named } : {}), ...(covered?.ok ? { gone: ones!, covered: by.join(' · ') } : {}), ...((refusals().length || badSide || joined.names.length) ? { refused: [...refusals(), ...(badSide ? ['syntax check deferred: main or the pull request does not parse; type check decides'] : []), ...(joined.names.length ? [`joined imports: ${joined.names.join(', ')}`] : [])] } : {}) }); done = true; kept(true); break;
        }
        kept();
        if (uncovered) return fail(SIDES_CLASH, `${path}: ${uncovered}. One side has to give way, so no more brains were asked. Decide which line stands and say why in a new commit.`);
        if (torn.length) return fail(SIDES_CLASH, `${path}: the branch changes lines that main removed. One answer was refused for bringing them back and another for losing them, so one side has to give way and no more brains were asked. The lines: ${torn.join(' ⏎ ').slice(0, LOST_SHOWN)}. Keep the branch's change in the form main has now, or drop it, and push a new head. (${tried.join(' · ').slice(0, LOST_SHOWN)})`);
        if (!done && b.testsHere && st.conflicted.length && isTestOrScene(path)) {
          const m = takeMainInTest(git(), path);
          if (m.ok && validSyntax(path, m.text)) {
            writeFileSync(join(wt, path), m.text); git()(['add', '--', path]);
            st.resolutions.push({ path, type: MAIN_IN_TEST, ok: true, gone: m.gone }); done = true;
          } else tried.push(`main=${m.ok ? 'invalid' : m.why}`);
        }
        if (!done) { unresolved.push(`${path} (${tried.join(' · ') || 'no brain'})`); st.resolutions.push({ path, type: 'llm', ok: false }); }
      }
      if (unresolved.length) {
        // the owning supervisor decides before any human card (대표 12-04 07:56) — once per run
        if (b.askOwner && !st.ownerAsked && st.state !== 'markers') {
          st.unresolved = targets.filter((p) => unresolved.some((u) => u.startsWith(`${p} (`)));
          st.verifyError = undefined;
          st.failure = { cls: 'merge-conflict', detail: `LLM could not resolve: ${unresolved.join('; ')}` };
          return ok({ left: st.unresolved.length, detail: st.failure.detail.slice(0, 500) }, 'unresolved');
        }
        return fail(st.state === 'markers' ? 'conflict-markers' : 'merge-conflict', `LLM could not resolve: ${unresolved.join('; ')}`);
      }
      if (!commitMerge(st.state === 'markers' ? `fix: resolve conflict markers left in #${pr} (smart-merge-graph)` : `Merge ${env.mainBranch} into #${pr} (smart-merge-graph · LLM hunks)`)) return fail('commit-failed', 'commit failed');
      st.conflicted = [];
      return ok({ resolved: targets.length });
    },

    'smart-merge-intent': async () => {
      const t = st.target!;
      const files = st.conflicted.length ? st.conflicted : st.headMarkers;
      const answers: IntentAnswer[] = [];
      // main's side in its own words: the full message of the main commits that touched each file (squash = that PR's body)
      for (const f of files) {
        const log = git()(['log', `-${policy.intent.mainBodies}`, '--no-merges', '--format=%h %s%n%b%n--', `${st.mergeBase}..${mainRef()}`, '--', f]).stdout.trim();
        if (log) answers.push({ from: `main commits on ${f}`, text: log.slice(0, Math.floor(policy.intent.maxChars / 2)) });
      }
      let asked: IntentAnswer[] = [];
      if (b.intent) {
        try { asked = await b.intent({ pr, head: t.head, branch: t.branch, body: t.body, files, waitMs: policy.intent.waitS * 1000 }); } catch (e) { debug.log('smart-merge-graph', 'intent-failed', { pr, err: String(e) }); }
      }
      answers.unshift(...asked);
      st.intentFrom = asked.map((a) => a.from);
      st.intent = intentBlock(answers, policy.intent.maxChars);
      return ok({ answers: asked.length, silent: asked.length === 0 });
    },

    'smart-merge-ask-owner': async () => {
      const t = st.target!;
      st.ownerAsked = true;
      let a: { from: string; text: string } | null = null;
      if (b.askOwner) try { a = await b.askOwner({ pr, head: t.head, branch: t.branch, body: t.body, files: st.unresolved, detail: st.failure?.detail ?? '', intent: st.intent, waitMs: policy.owner.waitS * 1000 }); } catch (e) { debug.log('smart-merge-graph', 'ask-owner-failed', { pr, err: String(e) }); }
      const v = a ? parseOwnerAnswer(a.text) : null;
      if (!a || !v) return ok({ verdict: 'silent', from: a?.from ?? '' });
      st.owner = { ...v, from: a.from };
      st.failure = undefined;
      // «combine»: the LLM runs again on the files it left (same merge · the others stay resolved) with the owner's instruction
      if (v.verdict === 'combine') { st.conflicted = [...st.unresolved]; st.resolutions = st.resolutions.filter((r) => !(r.type === 'llm' && r.ok === false)); }
      return ok({ verdict: v.verdict, from: a.from });
    },

    'smart-merge-side': async () => {
      // the owner named the side: the CONFLICTING hunks take that side, every non-conflicting change of both sides stays
      const wt = st.worktree!; const side = st.owner!.verdict === 'main' ? '--theirs' : '--ours';
      for (const path of st.unresolved) {
        const stage = (n: number) => git()(['show', `:${n}:${path}`]);
        const base = stage(1); const ours = stage(2); const theirs = stage(3);
        if (base.status !== 0 || ours.status !== 0 || theirs.status !== 0) return fail('merge-conflict', `${path}: no three stages for «${st.owner!.verdict} wins» (delete/modify)`);
        const dir = join(wt, '.git-smart-merge-side'); mkdirSync(dir, { recursive: true });
        const [fb, fo, ft] = ['base', 'ours', 'theirs'].map((n) => join(dir, n));
        writeFileSync(fb!, base.stdout); writeFileSync(fo!, ours.stdout); writeFileSync(ft!, theirs.stdout);
        const r = git()(['merge-file', '-p', side, fo!, fb!, ft!]);
        rmSync(dir, { recursive: true, force: true });
        if (hasLadderConflictMarkers(r.stdout) || !validSyntax(path, r.stdout)) return fail('merge-conflict', `${path}: «${st.owner!.verdict} wins» left an invalid file`);
        writeFileSync(join(wt, path), r.stdout); git()(['add', '--', path]);
        st.resolutions.push({ path, type: `owner:${st.owner!.verdict}`, brain: st.owner!.from, ok: true });
      }
      if (!commitMerge(`Merge ${env.mainBranch} into #${pr} (smart-merge-graph · ${st.owner!.verdict} wins the conflicting hunks per ${st.owner!.from})`)) return fail('commit-failed', 'commit failed');
      st.conflicted = []; st.unresolved = [];
      return ok({ side: st.owner!.verdict });
    },

    'smart-merge-fixup': async () => {
      const wt = st.worktree!;
      st.fixupTried = true;
      const err = st.verifyError ?? '';
      const touched = git()(['diff', '--name-only', st.main!, 'HEAD']).stdout.split('\n').filter(Boolean);
      const resolved = st.resolutions.filter((r) => r.ok !== false && r.path !== '*').map((r) => r.path);
      const shown = shownForFixup(touched, err, resolved, (f) => existsSync(join(wt, f)) ? readFileSync(join(wt, f), 'utf8') : null, policy.fixup.maxFiles);
      const files: Record<string, string> = {};
      for (const f of shown) files[f] = readFileSync(join(wt, f), 'utf8');
      let edits: Record<string, string> | null = null;
      let said = ''; // why the brain's road gave no edit, in its own words
      const near: Record<string, number[]> = {};
      for (const f of shown) near[f] = [...git()(['diff', '-U0', '--no-color', st.main!, 'HEAD', '--', f]).stdout.matchAll(/^@@ -\S+ \+(\d+)/gmu)].map((m) => Number(m[1]));
      // the brain mends «one side still uses what the other changed»: it has to see what main changed (12-26 replay: 2 of 3 brains wrote no edit, shown the merged files alone)
      const mainChange = st.ownBase && shown.length ? git()(['diff', '-U2', '--no-color', st.ownBase, st.main!, '--', ...shown, ...shown.flatMap((f) => importsOf(f, files[f]!)).flatMap((x) => [`${x}.ts`, `${x}.tsx`])]).stdout.slice(0, MAIN_CHANGE_SHOWN) : '';
      try { edits = await b.fixup!({ pr, files, error: err.slice(0, 3000), intent: st.intent, near, ...(mainChange ? { mainChange } : {}) }); } catch (e) { edits = null; said = String((e as Error)?.message ?? e).slice(0, 300); debug.log('smart-merge-graph', 'fixup-failed', { pr, err: String(e) }); } // not-policy: length of a reason
      // the cap counts what the edit wrote, not the file it stands in (12-26 replay, #50636: a one-line edit of a long file was «759615 chars over the cap»)
      const a = acceptFixup(shown, edits, policy.fixup.maxChars, hasLadderConflictMarkers, (f, text) => changedLines(files[f] ?? '', text).came.join('\n').length);
      const bad = a.ok ? a.files.filter((f) => !validSyntax(f, edits![f]!)) : [];
      // CLASH-FOLLOW-UP-ON-THE-SERVER: a few lines, and never what a test expects, its name, or whether it runs
      const fault = a.ok && !bad.length ? a.files.map((f) => fixupFault(f, files[f]!, edits![f]!, policy.fixup.maxLines)).find(Boolean) ?? '' : '';
      const refused = !a.ok ? said || a.why : bad.length ? `invalid syntax in ${bad.join(', ')}` : fault;
      if (b.turn) b.turn({ path: shown.join(', '), brain: 'follow-up', shown: err.slice(0, 3000), answer: edits ? JSON.stringify(Object.fromEntries(Object.keys(edits).map((f) => [f, files[f] === undefined ? [] : changedLines(files[f]!, edits![f]!).came]))) : '', ...(refused ? { refused } : {}) });
      // the red stays whose it was: a merge no brain worked on, red in the branch's own tests, still goes to the branch's repair
      if (refused) return fail(st.redClass ?? 'verify-red', `${err.slice(0, 1500)}\nfollow-up edit: ${refused}`);
      const taken = a.ok ? a.files : [];
      for (const f of taken) { writeFileSync(join(wt, f), edits![f]!); git()(['add', '--', f]); st.resolutions.push({ path: f, type: 'fixup', ok: true }); }
      if (!commitMerge(`fix: adapt #${pr} to main after the merge (smart-merge-graph follow-up edit)`)) return fail('commit-failed', 'follow-up commit failed');
      return ok({ files: taken.length });
    },

    'smart-merge-revert-scan': async () => {
      const t = st.target!; const wt = st.worktree!;
      // The PR's own intent = its non-merge commits. A stale-base hit on a file those commits never touched is lines the
      // author's own main merge silently dropped → restore main's copy (a local commit · nothing pushed yet).
      const r = detectStaleBaseRevert(wt, st.main!, 'HEAD', { declared: parseDeclaredRemovals(t.body), nowSec: Math.floor(b.now() / 1000) });
      st.moved = r.moved?.length ?? 0;
      if (r.ok) return ok({ hits: 0, moved: st.moved });
      const log = git()(['log', '--no-merges', '--name-only', '--format=', `${st.main}..${t.head}`]);
      if (log.status !== 0) return fail('stale-base-revert', 'Cannot identify PR-owned files');
      const ownTouched = new Set(log.stdout.split('\n').filter(Boolean));
      const restorable = [...new Set(r.hits.map((h) => h.file))].filter((f) => !ownTouched.has(f));
      const genuine = r.hits.filter((h) => ownTouched.has(h.file));
      for (const f of restorable) {
        if (git()(['checkout', st.main!, '--', f]).status !== 0) return fail('restore-failed', f);
        st.resolutions.push({ path: f, type: 'restore', ok: true });
      }
      if (restorable.length && !commitMerge(`fix: restore main's lines of ${restorable.join(', ')} dropped by a stale main merge (#${pr} · smart-merge-graph)`)) return fail('commit-failed', 'restore commit failed');
      if (genuine.length) return fail('stale-base-revert', r.card ?? genuine.map((h) => `${h.file}: ${h.lines}`).join('; '));
      return ok({ hits: r.hits.length, restored: restorable.length, moved: st.moved });
    },

    'smart-merge-verify': async () => {
      const t = st.target!; const wt = st.worktree!;
      let head = rev('HEAD');
      const resume = b.resumeFocusedCommit?.({ worktree: wt, pr, commit: head, main: env.deltaChecks ? t.head : st.main! });
      if (resume && resume !== head) {
        // The live boundary verifies exact commit content apart from timestamps; check and push the actual earlier commit.
        if (git()(['reset', '--soft', resume]).status !== 0) return fail('checks-unmeasured', 'Cannot restore the previously checked commit');
        head = rev('HEAD');
        if (head !== resume) return fail('checks-unmeasured', 'Restored commit could not be verified');
      }
      const errors: string[] = [];
      if (st.importCollisions?.length && b.typesHere) {
        const types = b.typesHere({ worktree: wt, main: st.main! });
        if (types.unmeasured) return fail('checks-unmeasured', types.why);
        if (!types.ok) return fail('verify-red', `main's import was kept for ${[...new Set(st.importCollisions)].join(', ')}; the solved head has type errors that main does not have: ${types.why}`);
      }
      const markers = addedMarkerFiles(git(), st.main!, head);
      if (policy.verify.conflictMarkers && markers.length) errors.push(`conflict markers in ${markers.join(', ')}`);
      // a file policy settles with main's copy has nothing of the branch left to look for; a version key is main's inside a file both keep
      const settled = (...types: string[]) => st.resolutions.filter(r => r.ok !== false && types.includes(r.type)).map(r => r.path);
      const mains = settled('known:lockfile', 'known:generated', 'known:repair-take-main', 'known:repair-main-deleted');
      const restored = [...settled('restore'), ...mains];
      const stood = st.resolutions.filter(r => r.ok && r.type === MAIN_IN_TEST);
      const gone = new Set(st.resolutions.filter(r => r.ok && r.gone && r.type !== 'known:registry-structural').flatMap(r => (r.gone ?? []).map(l => `${r.path}: ${l}`)));
      const mainKeys = settled('known:repair-main-wins-key').map(path => `${path}: `);
      const rawLost = revertSuspect(git(), st.ownBase!, t.head, st.main!, head, restored);
      // Re-check the actual answer, rather than trusting a filename or recorded resolution.
      const lost = excludeMainWonLines(git(), st.ownBase!, t.head, st.main!, head, rawLost).filter(l => !mainKeys.some(p => l.startsWith(p)) && !gone.has(l));
      if (lost.length) errors.push(`revert-guard revert-suspect: lost added lines — ${lost.join('; ')} — nothing pushed`);
      // every clashing file, whoever solved it (a brain · a recorded answer · the structural rules)
      for (const path of new Set(st.resolutions.filter(r => r.ok && !mains.includes(r.path) && r.type !== 'clean' && r.type !== 'restore').map(r => r.path))) {
        const at = (ref: string): string | null => { const r = git()(['show', `${ref}:${path}`]); return r.status === 0 ? r.stdout : null; };
        const diff = (ref: string): string => git()(['diff', '-U0', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', st.ownBase!, ref, '--', path]).stdout;
        const [base, own, theirs, out] = [at(st.ownBase!), at(t.head), at(st.main!), at(head)];
        if (base === null || own === null || theirs === null || out === null) continue; // added or deleted on one side: the two guards beside this one read it
        const faults = clashFaults(base, { text: own, patch: diff(t.head) }, { text: theirs, patch: diff(st.main!) }, out);
        if (faults.length) errors.push(`revert-guard ${path}: ${faults.join('; ').slice(0, LOST_SHOWN)} — nothing pushed`);
      }
      // The hunk guard cannot align two independent whole-file additions. Permit
      // that one case only after accounting for every branch line as a multiset.
      const addAddAccounted = st.resolutions.filter(r => r.ok && r.type === 'known:registry-structural' && r.gone?.length).filter(r => {
        const at = (ref: string) => git()(['show', `${ref}:${r.path}`]);
        const [base, own, main, result] = [at(st.ownBase!), at(t.head), at(st.main!), at(head)];
        if (base!.status === 0 || own!.status !== 0 || main!.status !== 0 || result!.status !== 0 || lost.some(l => l.startsWith(`${r.path}: `))) return false;
        const allowed = new Set(expectMainLines(r.path, null, own!.stdout, main!.stdout, result!.stdout));
        const counts = new Map<string, number>();
        for (const line of result!.stdout.split('\n').map(l => l.trim()).filter(Boolean)) counts.set(line, (counts.get(line) ?? 0) + 1);
        for (const line of own!.stdout.split('\n').map(l => l.trim()).filter(Boolean)) {
          const count = counts.get(line) ?? 0;
          if (count) counts.set(line, count - 1);
          else if (!allowed.delete(line)) return false;
        }
        return true;
      }).map(r => r.path);
      const expectAccounted = st.resolutions.filter(r => r.ok && r.type === 'known:registry-structural').filter(r => {
        if (lost.some(l => l.startsWith(`${r.path}: `))) return false;
        const values = [st.ownBase!, t.head, st.main!, head].map(ref => git()(['show', `${ref}:${r.path}`]));
        return values.every(v => v.status === 0) && expectMergeAccounted(r.path, values[0]!.stdout, values[1]!.stdout, values[2]!.stdout, values[3]!.stdout);
      }).map(r => r.path);
      const g = revertGuard(git(), { mainRef: st.main!, result: head, restored, ownBase: st.ownBase!, ownHead: t.head, minLines: policy.verify.revertGuardMinLines, ownGone: [...st.resolutions.filter(r => r.ok && r.gone && r.type !== 'known:registry-structural').map(r => r.path), ...addAddAccounted, ...expectAccounted],
        carried: file => { const main = git()(['diff', '-U0', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', st.ownBase!, st.main!, '--', file]), text = git()(['show', `${head}:${file}`]); return main.status === 0 && text.status === 0 ? carriedAdditions(main.stdout, text.stdout) : new Set(); } }); // line by line these files were read by revertSuspect above
      // restored files are main's own lines — the guard compares against the PR's own change, which never removed them
      if (!g.ok) errors.push(g.card ?? 'revert guard refused');
      if (policy.verify.staleBase) {
        const s = detectStaleBaseRevert(wt, st.main!, head, { declared: parseDeclaredRemovals(t.body), nowSec: Math.floor(b.now() / 1000) });
        if (!s.ok) errors.push(s.card ?? 'stale-base-revert');
      }
      if (!errors.length) {
        const checkBase = env.deltaChecks ? st.target!.head : st.main!;
        const diff = git()(['diff', '--no-renames', '--name-only', '-z', checkBase, head]);
        if (diff.status !== 0) return fail('checks-unmeasured', 'Cannot enumerate changed files');
        const changed = diff.stdout.split('\0').filter(Boolean);
        const c = await b.checks({ worktree: wt, pr, commit: head, main: checkBase, files: changed });
        st.checks = c.verdict === 'red' ? 'skipped' : c.verdict; st.checksDetail = c.detail;
        // A check server has no servers of its own to check on. The solved head is pushed as «unmeasured» and earns its own GREEN in the landing line.
        if (c.verdict === 'unmeasured' && !env.pinnedMain) return fail('checks-unmeasured', c.detail);
        if (c.verdict === 'red') errors.push(c.detail);
      }
      // a brain's answer can read well and still break the branch's own tests (12-25: 4 of 25 read answers did). So can a merge nobody had to think
      // about: on 12-26 #53933 and #53318 were pushed with their own scenes red, because only a brain's answer was tested.
      let ownRed = false;
      if (!errors.length && b.testsHere && head !== t.head) {
        const own = git()(['diff', '--no-renames', '--name-only', '-z', '--diff-filter=d', st.main!, head]).stdout.split('\0').filter(Boolean);
        const run = b.testsHere({ worktree: wt, files: own, main: st.main! });
        // words nobody read again are pushed only on tests that ran; the types below never pass unmeasured
        if (run.unmeasured && !b.secondRead && st.resolutions.some(r => r.ok && r.type === WORDS_RULE)) return fail('checks-unmeasured', run.why);
        // a line that went on another brain's word is pushed only on tests that ran
        if (run.unmeasured && st.resolutions.some(r => r.ok && r.covered)) return fail('checks-unmeasured', `a line of the pull request went on a reader's word and ${run.why}`);
        ownRed = !!run.red;
        if (run.ok || run.unmeasured) st.checksDetail = [run.why, st.checksDetail].filter(Boolean).join(' · ');
        if (!run.ok && (stood.length || !run.unmeasured || run.mainUnmeasured)) errors.push(`the branch's own tests or scenes are not green on the solved head${st.ownRed === '' ? ', and its tests were green before the merge' : ''}: ${run.why}`);
      }
      if (!errors.length && b.typesHere) {
        const types = b.typesHere({ worktree: wt, main: st.main! });
        if (types.unmeasured) return fail('checks-unmeasured', types.why);
        if (!types.ok && st.importCollisions?.length) return fail('verify-red', `main's import was kept for ${[...new Set(st.importCollisions)].join(', ')}; the solved head has type errors that main does not have: ${types.why}`);
        if (!types.ok) errors.push(`the solved head has type errors that main does not have: ${types.why}`);
      }
      if (!errors.length) { st.verifyError = undefined; return ok({ verdict: 'green', checks: st.checks }); }
      st.verifyError = errors.join('\n');
      const llmUsed = st.resolutions.some((r) => (r.type === 'llm' || r.type === WORDS_RULE) && r.ok);
      // a red tsc / focused test after a clean resolution (no marker · no revert) → one small follow-up edit first
      if (!st.llmTries && !st.firstVerifyError && st.state === 'conflict' && st.resolutions.some(r => r.type.startsWith('known:') && r.ok)) {
        for (const r of st.resolutions) if (r.type.startsWith('known:')) r.ok = false;
        return ok({ verdict: 'red', retry_llm: true, detail: st.verifyError }, 'red');
      }
      const fixupReady = !!b.fixup && !st.fixupTried && !markers.length && g.ok && !/stale-base/.test(st.verifyError) && st.resolutions.some((r) => r.ok !== false && r.type !== 'clean');
      if (fixupReady) { st.redClass = ownRed && !llmUsed ? BRANCH_RED : 'verify-red'; return ok({ verdict: 'red', fixup_ready: true, retry_llm: false, detail: st.verifyError.slice(0, 500) }, 'red'); }
      const retry = llmUsed && st.llmTries <= policy.merge.llmRetries;
      if (!retry) st.failure = { cls: markers.length ? 'conflict-markers' : /stale-base/.test(st.verifyError) ? 'stale-base-revert' : /revert-guard/.test(st.verifyError) ? 'revert-guard'
        // no brain's answer to blame: the same merge is red again each time, so it goes to the branch's repair at once
        : ownRed && !llmUsed ? BRANCH_RED : 'verify-red',
        detail: [st.verifyError.slice(0, 2000), ...(st.firstVerifyError && st.firstVerifyError !== st.verifyError ? ['first attempt:', st.firstVerifyError.slice(0, 1500)] : [])].join('\n') };
      // the LLM's resolutions are thrown away for the retry: the merge restarts from the PR head with the error in context
      if (retry) st.resolutions = st.resolutions.filter((r) => r.type !== 'llm' && r.type !== 'fixup' && r.type !== MAIN_IN_TEST && r.type !== WORDS_RULE);
      return ok({ verdict: 'red', retry_llm: retry, detail: st.verifyError.slice(0, 500) }, 'red');
    },

    'smart-merge-push': async () => {
      const t = st.target!;
      const now = env.pinnedMain ?? (git()(['ls-remote', env.remote, `refs/heads/${env.mainBranch}`]).stdout.split('\t')[0]?.trim() ?? '');
      // main moved while we verified: when the newer main still merges cleanly onto our result and touches none of the files
      // this PR changes, an opt-in branch refresh can still push the verified merge. A board receipt is pinned
      // to the exact main it was verified on and retries from the original PR head.
      const fresh = pushToPr && now && now !== st.main ? (() => {
        if (git()(['fetch', '-q', env.remote, now], { timeoutMs: 300_000 }).status !== 0) return false;
        if (git()(['merge-tree', '--write-tree', 'HEAD', now]).status !== 0) return false;
        const moved = new Set(git()(['diff', '--name-only', st.main!, now]).stdout.split('\n').filter(Boolean));
        const mine = git()(['diff', '--name-only', st.main!, 'HEAD']).stdout.split('\n').filter(Boolean);
        return !mine.some((f) => moved.has(f));
      })() : false;
      if (fresh) debug.log('smart-merge-graph', 'main-moved-disjoint', { pr, from: st.main, to: now });
      if (now && now !== st.main && !fresh) {
        if (st.mainMoves >= policy.merge.maxMainMoves) return fail('main-moving', `main moved ${st.mainMoves + 1} times during the merge (last ${now.slice(0, 12)})`);
        st.mainMoves += 1; st.verifyError = undefined;
        if (!pushToPr) {
          if (git()(['reset', '-q', '--hard', t.head]).status !== 0) return fail('reset-failed', 'could not restart from the original PR head');
          st.ownBase = undefined;
          st.resolutions = [];
        }
        debug.log('smart-merge-graph', 'main-moved', { pr, from: st.main, to: now });
        return ok({ main: now }, 'main-moved');
      }
      const head = rev('HEAD');
      const exportMain = fresh ? now : st.main!;
      const exportBase = git()(['merge-base', t.head, exportMain]);
      if (exportBase.status !== 0 || !exportBase.stdout.trim()) return fail('revert-guard', 'Export-list merge-base unreadable — nothing pushed');
      const exportCard = exportListRefusal(git(), exportBase.stdout.trim(), t.head, exportMain, head);
      if (exportCard) return fail('revert-guard', exportCard);
      const reviewRequired = st.resolutions.some(({ type, ok }) =>
        ok !== false && (type === 'llm' || type === 'fixup' || type === 'known:rerere' || type.startsWith('owner:')));
      const patch = pushToPr ? null : resolutionPatch(git(), st.main!, t.head, head, reviewRequired);
      if (!pushToPr && !patch) return fail('receipt-failed', 'could not measure the verified resolution patch');
      const mainDelta = env.pinnedMain ? git()(['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', st.main!, head]) : null; // against main: a branch days old would carry all of main (45 MB on 12-25)
      const resultTree = env.pinnedMain ? git()(['rev-parse', `${head}^{tree}`]) : null;
      if (env.pinnedMain && (mainDelta?.status !== 0 || resultTree?.status !== 0)) return fail('receipt-failed', 'could not measure the patch over main and its tree');
      if (pushToPr && head !== t.head) {
        // plain push (no force): a branch that moved under us refuses — the author's new head wins, the train retries it
        const p = git()(['push', '-q', env.remote, `HEAD:refs/heads/${t.branch}`], { timeoutMs: 300_000 });
        if (p.status !== 0) return fail('push-rejected', `${p.stderr}`.trim().slice(0, 300));
      }
      const receipt: BoardReceipt = {
        ...patch, ...(mainDelta && resultTree ? { mainPatch: mainDelta.stdout, resultTree: resultTree.stdout.trim() } : {}),
        schema: 'smart-merge-receipt/1', pr, branch: t.branch, headBefore: t.head, headAfter: pushToPr ? head : t.head, main: st.main!,
        status: head === t.head ? 'up-to-date' : 'merged', state: st.state!, resolutions: st.resolutions.filter((r) => r.ok !== false).map(({ path, type, brain, gone, covered, refused, noted }) => ({ path, type, ...(noted ? { noted } : {}), ...(gone?.length ? { gone } : {}), ...(covered ? { covered } : {}), ...(refused ? { refused } : {}), ...(brain ? { brain } : {}) })),
        verify: { markers: policy.verify.conflictMarkers ? 'ok' : 'skipped', revertGuard: 'ok', staleBase: policy.verify.staleBase ? 'ok' : 'skipped', moved: st.moved, checks: st.checks, detail: st.checksDetail.slice(0, 300) },
        at: new Date(b.now()).toISOString(),
      };
      mkdirSync(receiptDir(env), { recursive: true });
      st.receiptPath = join(receiptDir(env), receiptName(pr, receipt.headAfter));
      const staging = mkdtempSync(join(receiptDir(env), '.receipt-'));
      try {
        const file = join(staging, 'receipt.json');
        writeFileSync(file, `${JSON.stringify(receipt, null, 1)}\n`);
        renameSync(file, st.receiptPath);
      } finally { rmSync(staging, { recursive: true, force: true }); }
      if (patch) {
        debug.log('smart-merge-graph', 'resolution-receipt', { pr, main: receipt.main, ownDiffId: patch.ownDiffId, patchSha256: patch.patchSha256, reviewRequired });
        // Head moves already request review after the push; boarding still requires review before composition.
        if (reviewRequired && !env.pinnedMain) return fail('resolution-review-required', `Resolution ${patch.patchSha256} needs a delta review before boarding`);
      }
      st.receipt = receipt; st.outcome = receipt.status === 'merged' ? 'merged' : 'up-to-date';
      return ok({ head: receipt.headAfter, receipt: st.receiptPath, ...(patch ? { ownDiffId: patch.ownDiffId, patchSha256: patch.patchSha256 } : {}) });
    },

    'smart-merge-failure': async () => {
      const f = st.failure ?? { cls: 'unknown', detail: 'no failure detail' };
      st.outcome = 'aside';
      // the death row autopsy@1 classifies (land-refused · its class) — never a guess: unknown → needs-human
      return ok({ cls: f.cls, death: { kind: 'land-refused', cls: f.cls, text: f.detail.slice(0, 1000), ref: `#${pr}`, at: new Date(b.now()).toISOString() }, ask: `smart-merge #${pr} ${f.cls}` });
    },

    'smart-merge-lesson': async (ctx) => {
      const f = st.failure ?? { cls: 'unknown', detail: '' };
      // autopsy@1's exit = its route (recover · re-author · split · land-repair · needs-human · no-action)
      const a = ctx.outputs['autopsy'] as Record<string, unknown> | undefined;
      const inner = a && typeof a.result === 'object' && a.result ? a.result as Record<string, unknown> : a;
      const route = typeof inner?.route === 'string' ? inner.route : typeof a?.outcome === 'string' ? a.outcome : 'needs-human';
      st.autopsy = route;
      const files = [...new Set([...st.conflicted, ...st.resolutions.filter((r) => r.ok === false).map((r) => r.path)])].slice(0, 4);
      const prescription: Record<string, string> = {
        'merge-conflict': 'Review the rejected hunks and resolver notes in the repair lane',
        'conflict-markers': 'a head carried marker lines — the child commit path now refuses staged markers (seams.commitWorktree); re-run the merge',
        'stale-base-revert': 'the PR\'s own commits removed lines main still owns — declare 의도된 삭제 or restore them; untouched files are restored by the graph',
        'verify-red': 'the merged result fails typecheck/tests — the conflict was semantic; the author reworks on the new main',
        'push-rejected': 'the branch moved while merging — the next train run merges the new head',
        'main-moving': 'main moved faster than the merge — serialize the hot files (ARG) and retry in the next train',
      };
      b.lesson({
        key: `smart-merge:${f.cls}:${files.join(',')}`,
        title: `smart-merge ${f.cls}${files.length ? ` · ${files.join(' ')}` : ''}`,
        situation: `#${pr} ${f.detail.split('\n')[0]?.slice(0, 200) ?? ''} (autopsy → ${route})`,
        prescription: prescription[f.cls] ?? `autopsy route ${route} — see the repair ledger`,
      });
      return ok({ route });
    },

    'smart-merge-handoff': async () => {
      const paths = [...st.conflicted, ...st.headMarkers, ...st.resolutions.map(r => r.path)];
      const hits = security4Hits(paths);
      if (env.reworkOwner && semanticClash(st.failure?.cls)) return ok({ hits, rework: true }, 'rework');
      if (hits.length) return ok({ hits }, 'security');
      const root = dirname(env.landDir);
      const f = st.failure ?? { cls: 'unknown', detail: 'No resolver detail' };
      const ref = { at: new Date(b.now()).toISOString(), pr, head: st.target!.head };
      const why = `smart-merge ${f.cls}: ${f.detail}\n${paths.join(', ')}`.slice(0, policy.intent.maxChars);
      const row = { ...ref, result: 'failed' as const, why };
      if (b.handoff) b.handoff(row);
      else { appendRepairRow(root, row); noteRepairWake(root, { ...ref, freshness: true }); }
      return ok({ cls: f.cls, head: ref.head });
    },

    'smart-merge-card': async () => {
      const f = st.failure ?? { cls: 'unknown', detail: '' };
      b.card({ pr, head: st.target?.head ?? '', cls: f.cls, detail: (env.reworkOwner ? 'Rework the conflicting change and push a new head.\n' : '') + f.detail.slice(0, 3000), owner: env.reworkOwner || policy.card.ownerFallback, severity: policy.card.severity, by: policy.card.by });
      st.outcome = 'card';
      return ok({ cls: f.cls });
    },
  };
}

export interface RunSmartMergeOptions {
  root?: string;
  graphPath?: string;
  runGraph?: typeof import('../../graph-runner/runner.js').runGraph;
}

/** Run graphs/land/smart-merge.yaml once for one PR. The worktree is removed and hot-file locks released at the end. */
export async function runSmartMergeGraph(pr: number, env: SmartMergeEnv, b: SmartMergeBoundaries, policy: SmartMergeGraphPolicy, opts: RunSmartMergeOptions = {}): Promise<SmartMergeRunResult> {
  const st: RunState = { conflicted: [], headMarkers: [], shared: [], resolutions: [], llmTries: 0, mainMoves: 0, moved: 0, checks: 'skipped', checksDetail: '', outcome: 'unstarted',
    intent: '', intentFrom: [], unresolved: [], ownerAsked: false, fixupTried: false };
  const handlers = smartMergeHandlers(pr, env, b, policy, st, opts.graphPath);
  const run = opts.runGraph ?? (await import('../../graph-runner/runner.js')).runGraph;
  let state: { status: string; path: string[]; runId?: string } = { status: 'unstarted', path: [] };
  try {
    state = await run(opts.graphPath ?? SMART_MERGE_GRAPH, { quiet: true, input: { pr },
      // the production handlers too: autopsy@1's classify-failure runs in the child unit with the same registry
      deps: { ...(opts.root ? { root: opts.root } : {}), inProcessHandlers: { ...defaultProductionInProcessHandlers(), ...handlers } } } as Parameters<typeof run>[1]);
  } finally {
    st.release?.();
    if (st.worktree) {
      try { gitAt(env.repo)(['worktree', 'remove', '--force', st.worktree]); } catch { /* best effort */ }
      try { rmSync(st.worktree, { recursive: true, force: true }); } catch { /* gone */ }
    }
    if (!env.pinnedMain) try { gitAt(env.repo)(['update-ref', '-d', `refs/smart-merge/${pr}`]); } catch { /* none */ }
  }
  const row: LedgerRow & Record<string, unknown> = {
    at: b.now(), pr, outcome: st.outcome, conflictFiles: [...new Set([...st.resolutions.filter((r) => r.type !== 'clean' && r.type !== 'restore').map((r) => r.path), ...st.conflicted])],
    resolutions: st.resolutions.filter((r) => r.type !== 'clean' || r.ok).map((r) => ({ type: (r.type.startsWith('known') ? 'known' : r.type.startsWith('owner') ? 'owner' : r.type === MAIN_IN_TEST ? 'known' : r.type) as LedgerRow['resolutions'][number]['type'], ok: r.ok !== false && !!st.receipt })),
    state: st.state, cls: st.failure?.cls, headBefore: st.target?.head, headAfter: st.receipt?.headAfter, runId: state.runId,
    resolver: policy.llm.resolver, intentFrom: st.intentFrom, ...(st.ownerAsked ? { owner: st.owner ? `${st.owner.verdict}:${st.owner.from}` : 'silent' } : {}),
  };
  if (st.outcome !== 'queued' && st.outcome !== 'gone') {
    const recent = readLedger(env).filter(r => r.at >= row.at - policy.arg.windowH * 3600_000);
    recent.push(row);
    const merged = recent.filter(r => r.outcome === 'merged').length;
    row.kpi = { key: 'auto-merge success ratio', value: merged / recent.length, merged, runs: recent.length, target: policy.autoMergeTarget };
    mkdirSync(env.landDir, { recursive: true });
    appendFileSync(ledgerPath(env), `${JSON.stringify(row)}\n`);
  }
  return {
    status: state.status, path: state.path, ...(state.runId ? { runId: state.runId } : {}), pr, outcome: st.outcome,
    ...(st.target ? { headBefore: st.target.head } : {}), ...(st.receipt ? { headAfter: st.receipt.headAfter } : {}),
    ...(st.receiptPath ? { receiptPath: st.receiptPath } : {}), ...(st.state ? { state: st.state } : {}),
    ...(st.failure ? { cls: st.failure.cls, detail: st.failure.detail } : {}),
    resolutions: st.resolutions.filter((r) => r.ok !== false).map(({ path, type, brain, gone, covered, refused, noted }) => ({ path, type, ...(noted ? { noted } : {}), ...(gone?.length ? { gone } : {}), ...(covered ? { covered } : {}), ...(refused ? { refused } : {}), ...(brain ? { brain } : {}) })),
    ...(st.adapt ? { adapt: st.adapt } : {}), ...(st.autopsy ? { autopsy: st.autopsy } : {}),
    ...(st.intentFrom.length ? { intentFrom: st.intentFrom } : {}),
    ...(st.ownerAsked ? { owner: st.owner ? { from: st.owner.from, verdict: st.owner.verdict } : 'silent' as const } : {}),
    ...(st.resolutions.some((r) => r.type === 'fixup' && r.ok) ? { fixup: true } : {}),
  };
}
