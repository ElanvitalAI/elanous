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
import { appendRepairRow, noteRepairWake } from '../../kit/smart-merge/repair-lane.js';
import { findConflictHunks } from '../../autopilot/build/llm-conflict-merge.js';
import { dirname, join, resolve } from 'node:path';
import { defaultProductionInProcessHandlers, type InProcessHandler, type InProcessHandlerResult } from '../../graph-runner/in-process-registry.js';
import { gitAt, SMART_MERGE_IDENTITY, type GitRun } from '../../git-fs/smart-run.js';
import { hasLadderConflictMarkers } from '../../kit/smart-merge/conflict-markers.js';
import { ledgerMaps } from '../../kit/smart-merge/registry-merge.js';
import { NO_RERERE_ARGS, RERERE_ARGS, runLadderSync, unmergedPaths, type LlmResolve } from '../../kit/smart-merge/conflict-ladder.js';
import { revertGuard } from '../../kit/smart-merge/revert-guard.js';
import { revertSuspect } from './revert-suspect.js';
import { validSyntax } from '../../kit/smart-merge/syntax-check.js';
import { detectStaleBaseRevert, parseDeclaredRemovals } from '../../land-guard/stale-base-revert.js';
import { debug } from '../../debug/log.js';
import {
  acceptFixup, adaptPlan, classifyMerge, intentBlock, knownKind, parseOwnerAnswer, receiptName, sharedSymbols,
  type AdaptPlan, type IntentAnswer, type OwnerVerdict, type KnownPatterns, type LedgerRow, type MergeState, type SmartMergeGraphPolicy, type SmartMergeReceipt,
} from './plan.js';

export const SMART_MERGE_GRAPH = resolve(import.meta.dir, '../../../graphs/land/smart-merge.yaml');

export interface PrTarget { ok: true; pr: number; head: string; branch: string; body: string }
export interface PrGone { ok: false; pr: number; why: string }

export interface Generator { name: string; when: string[]; run: string[] }

/** The boundaries — everything that is not git in the worktree. */
export interface SmartMergeBoundaries {
  /** PR head · branch · body from the batched PR cache (snapshot / ls-remote) — never a per-PR REST call. */
  resolvePr(pr: number): Promise<PrTarget | PrGone>;
  /** The hunk resolver of one brain · null = this brain is unavailable (the next one is tried). */
  brain(name: string, paths: readonly string[]): LlmResolve | null;
  /** Changed-file typecheck ⊕ focused tests of `files` on `commit` (main = `main`) · unmeasured = no host measured it. */
  checks(o: { worktree: string; pr: number; commit: string; main: string; files: readonly string[] }): Promise<{ verdict: 'green' | 'red' | 'unmeasured'; detail: string }>;
  /** Run a generator (argv) in the worktree (lockfile regen). */
  exec(argv: readonly string[], cwd: string): { ok: boolean; out: string };
  /** Raise the author's decision card (kit/incident). */
  card(c: { pr: number; head: string; cls: string; detail: string; owner: string; severity: string; by: string }): void;
  /** Intent context: ask the supervisors who know the work (req/v1) ⊕ read what they publish · resolves within waitMs ([] = silent). */
  intent?(q: { pr: number; head: string; branch: string; body: string; files: readonly string[]; waitMs: number }): Promise<IntentAnswer[]>;
  /** The owning supervisor's «main · pr · combine <how>» on files the LLM could not resolve · null = silent within waitMs. */
  askOwner?(q: { pr: number; head: string; branch: string; body: string; files: readonly string[]; detail: string; intent: string; waitMs: number }): Promise<{ from: string; text: string } | null>;
  /** One small follow-up edit (path → full new text) on the files shown, for a verify error · null = no proposal. */
  fixup?(q: { pr: number; files: Record<string, string>; error: string; intent: string }): Promise<Record<string, string> | null>;
  /** One lesson line into the landing knowhow ledger (dedup by key). */
  lesson(l: { key: string; title: string; situation: string; prescription: string }): void;
  handoff?(row: Parameters<typeof appendRepairRow>[1]): void;
  now(): number;
}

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
  resolutions: { path: string; type: string; brain?: string }[];
  adapt?: AdaptPlan;
  autopsy?: string;
  /** who spoke into the intent context · the owner's verdict (when asked) · whether a follow-up edit was applied */
  intentFrom?: string[];
  owner?: { from: string; verdict: string } | 'silent';
  fixup?: boolean;
}

type BoardReceipt = SmartMergeReceipt & Partial<ResolutionPatch> & { headPatch?: string; resultTree?: string };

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
  resolutions: { path: string; type: string; brain?: string; ok?: boolean }[];
  llmTries: number;
  mainMoves: number;
  verifyError?: string;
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
  fixupTried: boolean;
}

const ok = (result: Record<string, unknown>, outcome = 'ok'): InProcessHandlerResult => ({ ok: true, outcome, result });

/** Non-blank lines main (theirs) has that the resolution lacks and the PR's own change (base → ours) did not remove (line multisets). */
export function droppedMainLines(base: string, ours: string, theirs: string, out: string): string[] {
  const bag = (t: string) => { const m = new Map<string, number>(); for (const l of t.split('\n')) { const k = l.trim(); if (k) m.set(k, (m.get(k) ?? 0) + 1); } return m; };
  const outBag = bag(out); const oursBag = bag(ours); const baseBag = bag(base);
  const dropped: string[] = [];
  for (const [line, n] of bag(theirs)) {
    const missing = n - (outBag.get(line) ?? 0);
    if (missing <= 0) continue;
    // the PR's own removals of this line (in base, gone from ours) are allowed
    const ownRemoved = Math.max(0, (baseBag.get(line) ?? 0) - (oursBag.get(line) ?? 0));
    for (let i = 0; i < missing - ownRemoved; i++) dropped.push(line);
  }
  return dropped;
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
        for (const r of ladder.resolved) if (!st.resolutions.some((x) => x.path === r.path)) st.resolutions.push({ path: r.path, type: `known:${r.rule}`, ok: true });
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
      // conflicted files (git stopped) or files whose ADDED lines carry markers (a head committed with markers)
      const targets = st.conflicted.length ? st.conflicted : st.headMarkers;
      const unresolved: string[] = [];
      for (const path of targets) {
        let text: string;
        try { text = readFileSync(join(wt, path), 'utf8'); } catch { unresolved.push(`${path} (unreadable · delete/modify)`); continue; }
        if (!hasLadderConflictMarkers(text)) { unresolved.push(`${path} (not a text conflict)`); continue; }
        const ours = git()(['show', `:2:${path}`]); const theirs = git()(['show', `:3:${path}`]); const baseStage = git()(['show', `:1:${path}`]);
        let done = false; const tried: string[] = [];
        // SMART-MERGE-HUNK-FIRST ②: the next brain hears why the previous one's resolution was refused (once per file · bounded)
        const withRefusal = (ctx: string): string => {
          const last = tried.at(-1);
          return last ? `${ctx}\nThe previous resolution of this file was refused (${last.slice(0, 200)}) — keep every line main added, keep the PR's change, do not copy one side.`.slice(0, policy.llm.contextMaxChars + 260) : ctx;
        };
        // the retry starts one brain further down the list — the brain whose resolution verify refused does not get it again
        const brains = [...policy.llm.brains.slice(Math.min(st.llmTries - 1, policy.llm.brains.length - 1)), ...policy.llm.brains.slice(0, Math.min(st.llmTries - 1, policy.llm.brains.length - 1))];
        for (const name of brains) {
          const brain = b.brain(name, [path]);
          if (!brain) { tried.push(`${name}=unavailable`); continue; }
          let out: string;
          try { out = await brain(path, text, wt, withRefusal(contextFor(path, text))); } catch (e) { tried.push(`${name}=${(e as Error).message.slice(0, 60)}`); continue; }
          // never «take ours» (or theirs) wholesale: one side's copy drops the other side's change
          const wholesale = (ours.status === 0 && out === ours.stdout && ours.stdout !== theirs.stdout) || (theirs.status === 0 && out === theirs.stdout && ours.stdout !== theirs.stdout);
          if (!out.trim() || hasLadderConflictMarkers(out) || !validSyntax(path, out) || wholesale) { tried.push(`${name}=${wholesale ? 'one-side' : 'invalid'}`); continue; }
          // the revert guard per file, before the commit (live #42378: two LLM outputs dropped 5 and 18 of main's lines):
          // main's lines missing from the output must be lines the PR's own change removed (base → ours)
          const dropped = ours.status === 0 && theirs.status === 0 && baseStage.status === 0 ? droppedMainLines(baseStage.stdout, ours.stdout, theirs.stdout, out) : [];
          if (dropped.length >= policy.verify.revertGuardMinLines) { tried.push(`${name}=dropped ${dropped.length} main line(s) e.g. ${JSON.stringify(dropped[0]!.trim().slice(0, 60))}`); continue; }
          writeFileSync(join(wt, path), out); git()(['add', '--', path]);
          st.resolutions.push({ path, type: 'llm', brain: name, ok: true }); done = true; break;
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
      const named = touched.filter((f) => err.includes(f));
      const resolved = st.resolutions.filter((r) => r.ok !== false && r.path !== '*').map((r) => r.path);
      const shown = [...new Set([...named, ...resolved])].filter((f) => existsSync(join(wt, f))).slice(0, policy.fixup.maxFiles);
      const files: Record<string, string> = {};
      for (const f of shown) files[f] = readFileSync(join(wt, f), 'utf8');
      let edits: Record<string, string> | null = null;
      try { edits = await b.fixup!({ pr, files, error: err.slice(0, 3000), intent: st.intent }); } catch (e) { edits = null; debug.log('smart-merge-graph', 'fixup-failed', { pr, err: String(e) }); }
      const a = acceptFixup(shown, edits, policy.fixup.maxChars, hasLadderConflictMarkers);
      const bad = a.ok ? a.files.filter((f) => !validSyntax(f, edits![f]!)) : [];
      if (!a.ok || bad.length) return fail('verify-red', `${err.slice(0, 1500)}\nfollow-up edit: ${a.ok ? `invalid syntax in ${bad.join(', ')}` : a.why}`);
      for (const f of a.files) { writeFileSync(join(wt, f), edits![f]!); git()(['add', '--', f]); st.resolutions.push({ path: f, type: 'fixup', ok: true }); }
      if (!commitMerge(`fix: adapt #${pr} to main after the merge (smart-merge-graph follow-up edit)`)) return fail('commit-failed', 'follow-up commit failed');
      return ok({ files: a.files.length });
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
      const head = rev('HEAD');
      const errors: string[] = [];
      const markers = addedMarkerFiles(git(), st.main!, head);
      if (policy.verify.conflictMarkers && markers.length) errors.push(`conflict markers in ${markers.join(', ')}`);
      const restored = st.resolutions.filter(r => r.type === 'restore').map(r => r.path);
      const lost = revertSuspect(git(), st.ownBase!, t.head, st.main!, head);
      if (lost.length) errors.push(`revert-guard revert-suspect: lost added lines — ${lost.join('; ')} — nothing pushed`);
      const g = revertGuard(git(), { mainRef: st.main!, result: head, restored, ownBase: st.ownBase!, ownHead: t.head, minLines: policy.verify.revertGuardMinLines });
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
        if (c.verdict === 'unmeasured') return fail('checks-unmeasured', c.detail);
        if (c.verdict === 'red') errors.push(c.detail);
      }
      if (!errors.length) { st.verifyError = undefined; return ok({ verdict: 'green', checks: st.checks }); }
      st.verifyError = errors.join('\n');
      const llmUsed = st.resolutions.some((r) => r.type === 'llm' && r.ok);
      // a red tsc / focused test after a clean resolution (no marker · no revert) → one small follow-up edit first
      if (!st.llmTries && !st.firstVerifyError && st.state === 'conflict' && st.resolutions.some(r => r.type.startsWith('known:') && r.ok)) {
        for (const r of st.resolutions) if (r.type.startsWith('known:')) r.ok = false;
        return ok({ verdict: 'red', retry_llm: true, detail: st.verifyError }, 'red');
      }
      const fixupReady = !!b.fixup && !st.fixupTried && !markers.length && g.ok && !/stale-base/.test(st.verifyError) && st.resolutions.some((r) => r.ok !== false && r.type !== 'clean');
      if (fixupReady) return ok({ verdict: 'red', fixup_ready: true, retry_llm: false, detail: st.verifyError.slice(0, 500) }, 'red');
      const retry = llmUsed && st.llmTries <= policy.merge.llmRetries;
      if (!retry) st.failure = { cls: markers.length ? 'conflict-markers' : /stale-base/.test(st.verifyError) ? 'stale-base-revert' : /revert-guard/.test(st.verifyError) ? 'revert-guard' : 'verify-red',
        detail: [st.verifyError.slice(0, 2000), ...(st.firstVerifyError && st.firstVerifyError !== st.verifyError ? ['first attempt:', st.firstVerifyError.slice(0, 1500)] : [])].join('\n') };
      // the LLM's resolutions are thrown away for the retry: the merge restarts from the PR head with the error in context
      if (retry) st.resolutions = st.resolutions.filter((r) => r.type !== 'llm');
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
      const reviewRequired = st.resolutions.some(({ type, ok }) =>
        ok !== false && (type === 'llm' || type === 'fixup' || type === 'known:rerere' || type.startsWith('owner:')));
      const patch = pushToPr ? null : resolutionPatch(git(), st.main!, t.head, head, reviewRequired);
      if (!pushToPr && !patch) return fail('receipt-failed', 'could not measure the verified resolution patch');
      const headDelta = env.pinnedMain ? git()(['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', t.head, head]) : null;
      const resultTree = env.pinnedMain ? git()(['rev-parse', `${head}^{tree}`]) : null;
      if (env.pinnedMain && (headDelta?.status !== 0 || resultTree?.status !== 0)) return fail('receipt-failed', 'could not measure head patch and tree');
      if (pushToPr && head !== t.head) {
        // plain push (no force): a branch that moved under us refuses — the author's new head wins, the train retries it
        const p = git()(['push', '-q', env.remote, `HEAD:refs/heads/${t.branch}`], { timeoutMs: 300_000 });
        if (p.status !== 0) return fail('push-rejected', `${p.stderr}`.trim().slice(0, 300));
      }
      const receipt: BoardReceipt = {
        ...patch, ...(headDelta && resultTree ? { headPatch: headDelta.stdout, resultTree: resultTree.stdout.trim() } : {}),
        schema: 'smart-merge-receipt/1', pr, branch: t.branch, headBefore: t.head, headAfter: pushToPr ? head : t.head, main: st.main!,
        status: head === t.head ? 'up-to-date' : 'merged', state: st.state!, resolutions: st.resolutions.filter((r) => r.ok !== false).map(({ path, type, brain }) => ({ path, type, ...(brain ? { brain } : {}) })),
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
    resolutions: st.resolutions.filter((r) => r.type !== 'clean' || r.ok).map((r) => ({ type: (r.type.startsWith('known') ? 'known' : r.type.startsWith('owner') ? 'owner' : r.type) as LedgerRow['resolutions'][number]['type'], ok: r.ok !== false && !!st.receipt })),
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
    resolutions: st.resolutions.filter((r) => r.ok !== false).map(({ path, type, brain }) => ({ path, type, ...(brain ? { brain } : {}) })),
    ...(st.adapt ? { adapt: st.adapt } : {}), ...(st.autopsy ? { autopsy: st.autopsy } : {}),
    ...(st.intentFrom.length ? { intentFrom: st.intentFrom } : {}),
    ...(st.ownerAsked ? { owner: st.owner ? { from: st.owner.from, verdict: st.owner.verdict } : 'silent' as const } : {}),
    ...(st.resolutions.some((r) => r.type === 'fixup' && r.ok) ? { fixup: true } : {}),
  };
}
