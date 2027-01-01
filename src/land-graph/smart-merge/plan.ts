// SMART-MERGE-GRAPH (0.4.5 · 대표 12-04 06:50) — the pure part of graphs/land/smart-merge.yaml: policy parse, merge outcome
// classification, semantic-risk symbols, known-pattern matching, the ARG adapt plan from the run ledger, the receipt shape.
// No IO here — body.ts (handlers) and live.ts (ports) do the git / LLM / checks work. Numbers = graphs/policies/smart-merge-graph.yaml.
import { parse as parseYaml } from 'yaml';

export interface ArgRule {
  id: string;
  fact: string;
  action: 'serialize' | 'observe-llm' | 'known-to-llm';
  atLeast?: number;
  below?: number;
  minSamples?: number;
  /** SMART-MERGE-SKIP-LLM-LATCH: what one sample is — `run` (one smart-merge run with that type: ok = all its resolutions of the
   *  type ok) or `resolution` (one resolved file · the old unit: a 6-file failure counted 6). Absent = resolution. */
  unit?: 'run' | 'resolution';
  /** half-open: while the rule holds, one try of the skipped step after this many minutes since its last try (a sample · self-release). */
  probeEveryMin?: number;
}

export interface SmartMergeGraphPolicy {
  headMoveCooldownMin: number;
  headMoveBackoffMaxMin: number;
  /** refusals of one head before its turn ends (a new head starts over) */
  /** answers one head gets before its turn ends */ headMoveTriesMax: number;
  /** turns in all, with those in which nobody judged the clash; also the turns a repair that cannot be started is tried */ headMoveTurnsMax: number;
  /** the same refusal this many times in a row → one signal to the landing owner */
  headMoveSameRefusalSignal: number;
  /** words of a hold that says the work itself is not wanted: such a pull request is not solved */
  headMoveHeldNever: string[];
  /** a held pull request is solved only when nobody pushed to it for this long */
  headMoveHeldQuietMin: number;
  /** the short tick's silence after which the land tick moves the line of clashes itself */
  headMoveClockAliveMin: number;
  /** how old the list of open pull requests may be that clashes are handed out from, minutes */ headMoveListMaxMin: number;
  /** seconds of one turn spent on counting the conflict blocks of heads nobody counted yet */ headMoveSizeSec: number;
  /** the short clock works every other turn once the 5-minute load, or the length of a turn, has been over these for so many minutes */
  headMoveBusyLoad: number; headMoveSlowSec: number; headMoveBusyMin: number;
  autoMergeTarget: number;
  merge: { maxMainMoves: number; llmRetries: number; staleBehind: number };
  semantic: { minSharedSymbols: number };
  /** `resolver` = the resolver's version — ARG success facts count only runs of this version (a new resolver starts fresh) */
  llm: { brains: string[]; contextMainCommits: number; contextMaxChars: number; resolver: string;
    /** files at or over this many chars are resolved conflict block by conflict block (bytes outside the blocks untouched) · 0 = always */
    hunkFirstMinChars: number;
    /** on a check server: HQ relay backends asked in this order · the same for files of security, secrets, money, deletion */
    /** lost imports, comments and sentences another brain may answer for, per file · 0 = every lost line refuses */ goneLinesMax: number;
    relayBrains: string[]; relayBrainsGuarded: string[]; /** the backend that answers when a named one is off: asked on its own, never in place of a refusal */ relayBrainElse: string; /** dollars one solve may spend on a backend paid per use; 0 = it is never asked */ relayPaidBatchUsd: number; /** seconds a check server waits for one answer of the relay */ relayAnswerSec: number; /** how often one brain is asked for one conflict block, the first time included */ blockTries: number };
  verify: { conflictMarkers: boolean; revertGuardMinLines: number; staleBase: boolean; typecheck: string; focusedTests: string };
  receipt: { maxAgeMin: number };
  arg: { windowH: number; lockTtlMin: number; rules: ArgRule[] };
  card: { ownerFallback: string; severity: string; by: string };
  lesson: { agent: string };
  /** «intent context» — the supervisors asked before the LLM hunk solver (req/v1 · bounded wait · silent = proceed without). */
  intent: { from: string; ask: string[]; waitS: number; maxChars: number; mainBodies: number };
  /** «which side wins / combine how» — the owning supervisor, asked when the LLM still drops main lines (before any human card). */
  owner: { waitS: number; fallback: string };
  /** a small follow-up edit the brain proposes when the resolved merge fails tsc / focused tests (adapt one side to the other's API). */
  fixup: { maxFiles: number; maxChars: number; /** lines one follow-up edit may change in one file */ maxLines: number };
}

const num = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`smart-merge-graph policy: ${what} must be a number ≥ 0`);
  return v;
};
const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`smart-merge-graph policy: ${what} must be a non-empty string`);
  return v.trim();
};

const unitOf = (v: unknown, what: string): 'run' | 'resolution' => {
  if (v !== 'run' && v !== 'resolution') throw new Error(`smart-merge-graph policy: ${what} must be run | resolution`);
  return v;
};

/** graphs/policies/smart-merge-graph.yaml → typed policy · throws on a missing / malformed field (fail closed: no run). */
export function parseSmartMergeGraphPolicy(text: string): SmartMergeGraphPolicy {
  const y = parseYaml(text) as Record<string, any>;
  if (y?.schema !== 'smart-merge-graph/1') throw new Error('smart-merge-graph policy: schema must be smart-merge-graph/1');
  const actions = new Set(['serialize', 'observe-llm', 'known-to-llm']);
  const rules: ArgRule[] = (Array.isArray(y.arg?.rules) ? y.arg.rules : []).map((r: Record<string, unknown>, i: number) => {
    const action = str(r.action, `arg.rules[${i}].action`);
    if (!actions.has(action)) throw new Error(`smart-merge-graph policy: arg.rules[${i}].action unknown: ${action}`);
    return {
      id: str(r.id, `arg.rules[${i}].id`), fact: str(r.fact, `arg.rules[${i}].fact`), action: action as ArgRule['action'],
      ...(r.at_least !== undefined ? { atLeast: num(r.at_least, `arg.rules[${i}].at_least`) } : {}),
      ...(r.below !== undefined ? { below: num(r.below, `arg.rules[${i}].below`) } : {}),
      ...(r.min_samples !== undefined ? { minSamples: num(r.min_samples, `arg.rules[${i}].min_samples`) } : {}),
      ...(r.unit !== undefined ? { unit: unitOf(r.unit, `arg.rules[${i}].unit`) } : {}),
      ...(r.probe_every_min !== undefined ? { probeEveryMin: num(r.probe_every_min, `arg.rules[${i}].probe_every_min`) } : {}),
    };
  });
  const names = (v: unknown, at: string): string[] => Array.isArray(v) ? v.map((b: unknown, i: number) => str(b, `${at}[${i}]`)) : [];
  const brains = Array.isArray(y.llm?.brains) ? y.llm.brains.map((b: unknown, i: number) => str(b, `llm.brains[${i}]`)) : [];
  if (!brains.length) throw new Error('smart-merge-graph policy: llm.brains must list at least one brain');
  // CLASH-THIRD-BRAIN-IS-ASKED: a brain name without a backend was never asked on a check server (12-25: 27 of 29 refusals ended «hard=unavailable»)
  const relayBrains = names(y.llm?.relay_brains, 'llm.relay_brains'), relayBrainElse = y.llm?.relay_brain_else === undefined ? '' : str(y.llm.relay_brain_else, 'llm.relay_brain_else');
  if (relayBrains.length < brains.length) throw new Error(`smart-merge-graph policy: llm.relay_brains names ${relayBrains.length} backend(s) for ${brains.length} brains: «${brains[relayBrains.length]}» has none, so no check server could ask it`);
  return {
    headMoveCooldownMin: Math.max(1, Math.min(60, num(y.head_move_cooldown_min, "head_move_cooldown_min"))),
    headMoveBackoffMaxMin: Math.max(60, Math.min(1440, num(y.head_move_backoff_max_min, "head_move_backoff_max_min"))),
    headMoveTriesMax: Math.max(1, Math.min(20, y.head_move_tries_max === undefined ? 2 : num(y.head_move_tries_max, 'head_move_tries_max'))),
    headMoveTurnsMax: Math.max(1, Math.min(20, y.head_move_turns_max === undefined ? 3 : num(y.head_move_turns_max, 'head_move_turns_max'))),
    headMoveSameRefusalSignal: Math.max(2, Math.min(20, y.head_move_same_refusal_signal === undefined ? 3 : num(y.head_move_same_refusal_signal, 'head_move_same_refusal_signal'))),
    headMoveHeldNever: names(y.head_move_held_never, 'head_move_held_never'),
    headMoveHeldQuietMin: Math.max(30, Math.min(1440, num(y.head_move_held_quiet_min, 'head_move_held_quiet_min'))),
    headMoveBusyLoad: num(y.head_move_busy_load, 'head_move_busy_load'), headMoveSlowSec: num(y.head_move_slow_sec, 'head_move_slow_sec'), headMoveBusyMin: num(y.head_move_busy_min, 'head_move_busy_min'),
    headMoveListMaxMin: Math.max(1, Math.min(14, num(y.head_move_list_max_min, 'head_move_list_max_min'))), // not-policy: under the 900 s the list reader itself keeps (gh-governor.yaml stale_max_sec)
    headMoveSizeSec: Math.min(120, num(y.head_move_size_sec, 'head_move_size_sec')), // not-policy: a turn holds the lock of the line
    headMoveClockAliveMin: Math.max(10, Math.min(120, num(y.head_move_clock_alive_min, 'head_move_clock_alive_min'))),
    autoMergeTarget: Math.min(1, num(y.auto_merge_target, 'auto_merge_target')),
    merge: { maxMainMoves: num(y.merge?.max_main_moves, 'merge.max_main_moves'), llmRetries: num(y.merge?.llm_retries, 'merge.llm_retries'), staleBehind: num(y.merge?.stale_behind, 'merge.stale_behind') },
    semantic: { minSharedSymbols: num(y.semantic?.min_shared_symbols, 'semantic.min_shared_symbols') },
    llm: { brains, contextMainCommits: num(y.llm?.context_main_commits, 'llm.context_main_commits'), contextMaxChars: num(y.llm?.context_max_chars, 'llm.context_max_chars'), resolver: str(y.llm?.resolver, 'llm.resolver'),
      hunkFirstMinChars: y.llm?.hunk_first_min_chars === undefined ? 0 : num(y.llm.hunk_first_min_chars, 'llm.hunk_first_min_chars'),
      relayBrains, relayBrainElse, relayPaidBatchUsd: y.llm?.relay_paid_batch_usd === undefined ? 0 : Math.max(0, num(y.llm.relay_paid_batch_usd, 'llm.relay_paid_batch_usd')), relayBrainsGuarded: names(y.llm?.relay_brains_guarded, 'llm.relay_brains_guarded'), relayAnswerSec: num(y.llm?.relay_answer_sec, 'llm.relay_answer_sec'),
      goneLinesMax: Math.max(0, Math.min(2, y.llm?.gone_lines_max === undefined ? 0 : num(y.llm.gone_lines_max, 'llm.gone_lines_max'))),
      blockTries: Math.max(1, Math.min(6, y.llm?.block_tries === undefined ? 1 : num(y.llm.block_tries, 'llm.block_tries'))) },
    verify: {
      conflictMarkers: y.verify?.conflict_markers !== false, revertGuardMinLines: num(y.verify?.revert_guard_min_lines, 'verify.revert_guard_min_lines'),
      staleBase: y.verify?.stale_base !== false, typecheck: str(y.verify?.typecheck, 'verify.typecheck'), focusedTests: str(y.verify?.focused_tests, 'verify.focused_tests'),
    },
    receipt: { maxAgeMin: num(y.receipt?.max_age_min, 'receipt.max_age_min') },
    arg: { windowH: num(y.arg?.window_h, 'arg.window_h'), lockTtlMin: num(y.arg?.lock_ttl_min, 'arg.lock_ttl_min'), rules },
    card: { ownerFallback: str(y.card?.owner_fallback, 'card.owner_fallback'), severity: str(y.card?.severity, 'card.severity'), by: str(y.card?.by, 'card.by') },
    lesson: { agent: str(y.lesson?.agent, 'lesson.agent') },
    intent: {
      from: str(y.intent?.from, 'intent.from'),
      ask: (Array.isArray(y.intent?.ask) ? y.intent.ask : []).map((a: unknown, i: number) => str(a, `intent.ask[${i}]`)),
      waitS: num(y.intent?.wait_s, 'intent.wait_s'), maxChars: num(y.intent?.max_chars, 'intent.max_chars'), mainBodies: num(y.intent?.main_bodies, 'intent.main_bodies'),
    },
    owner: { waitS: num(y.owner?.wait_s, 'owner.wait_s'), fallback: str(y.owner?.fallback, 'owner.fallback') },
    fixup: { maxFiles: num(y.fixup?.max_files, 'fixup.max_files'), maxChars: num(y.fixup?.max_chars, 'fixup.max_chars'), maxLines: num(y.fixup?.max_lines, 'fixup.max_lines') },
  };
}

// ── merge outcome ────────────────────────────────────────────────────────────────────────────────────────────────────

export type MergeState = 'uptodate' | 'clean' | 'risk' | 'conflict' | 'markers';

/**
 * The merge's outcome class: conflict (git stopped) · markers (git merged, but the head itself carries marker lines) ·
 * risk (clean text, but main and the PR changed the same symbol since the merge base) · clean · uptodate (main already in).
 */
export function classifyMerge(o: { conflicted: readonly string[]; headMarkers: readonly string[]; sharedSymbols: number; upToDate: boolean; minSharedSymbols: number }): MergeState {
  if (o.conflicted.length) return 'conflict';
  if (o.headMarkers.length) return 'markers';
  if (o.upToDate) return 'uptodate';
  return o.minSharedSymbols > 0 && o.sharedSymbols >= o.minSharedSymbols ? 'risk' : 'clean';
}

/** file → the symbols (hunk-header context: function / class / const name) a `git diff -U0` touches. */
export function hunkSymbols(unifiedZero: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  let file = '';
  for (const line of unifiedZero.split('\n')) {
    if (line.startsWith('+++ ')) { file = line === '+++ /dev/null' ? '' : line.slice(4).replace(/^b\//, ''); continue; }
    const m = /^@@ [^@]+ @@ ?(.*)$/.exec(line);
    if (!m || !file) continue;
    const sym = symbolOf(m[1] ?? '');
    if (!sym) continue;
    const set = out.get(file) ?? new Set<string>(); set.add(sym); out.set(file, set);
  }
  return out;
}

/** The declared name in a hunk header context line (`export function foo(` → foo · `class Bar` → Bar · `const x =` → x). */
export function symbolOf(context: string): string | null {
  const m = /\b(?:function\*?|class|interface|type|enum|const|let|var|def)\s+([A-Za-z_$][\w$]*)/.exec(context)
    ?? /^\s*(?:(?:export|public|private|protected|static|async|readonly)\s+)*([A-Za-z_$][\w$]*)\s*[(:=]/.exec(context);
  return m ? m[1]! : null;
}

/** (file, symbol) pairs both sides touched — main since the merge base vs the PR's own change. */
export function sharedSymbols(mainDiff: string, prDiff: string): { file: string; symbol: string }[] {
  const a = hunkSymbols(mainDiff); const b = hunkSymbols(prDiff);
  const out: { file: string; symbol: string }[] = [];
  for (const [file, syms] of a) for (const s of syms) if (b.get(file)?.has(s)) out.push({ file, symbol: s });
  return out;
}

// ── known patterns (decision: code, no LLM) ──────────────────────────────────────────────────────────────────────────

export interface KnownPatterns { takeMain: string[]; generated: string[]; lockfiles: string[]; registry: string[] }
export type KnownKind = 'lockfile' | 'generated' | 'registry';

/** Glob (`**` · `*`) → RegExp over a repo path. */
export function globRe(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** The known resolution kind for one conflicted path · null = not a known pattern (the LLM or the card decides). */
export function knownKind(path: string, p: KnownPatterns): KnownKind | null {
  const hit = (list: readonly string[]) => list.some((g) => globRe(g).test(path));
  if (hit(p.lockfiles)) return 'lockfile';
  if (hit(p.generated) || hit(p.takeMain)) return 'generated';
  if (hit(p.registry) || /\.json$/i.test(path)) return 'registry';
  return null;
}

// ── ARG adapt (the supervisor's facts over the run ledger) ───────────────────────────────────────────────────────────

/** One row of <stateRoot>/land-graph/smart-merge.jsonl (one per finished run). */
export interface LedgerRow {
  at: number;
  pr: number;
  outcome: string;
  conflictFiles: string[];
  resolutions: { type: 'clean' | 'known' | 'llm' | 'restore' | 'owner' | 'fixup'; ok: boolean }[];
  /** the resolver version that wrote the row (policy llm.resolver) · absent = before versioning */
  resolver?: string;
}

export interface AdaptPlan {
  facts: { fileConflicts: Record<string, number>; successRate: Record<string, { ok: number; n: number; rate: number | null }> };
  /** hot files this PR touches (serialize: one run at a time per file) */
  serialize: string[];
  lowLlmSuccess: boolean;
  knownToLlm: boolean;
  fired: string[];
  /** rules that hold but let this run try the step (half-open probe · probe_every_min since the type's last try) */
  probes: string[];
}

export function adaptPlan(rows: readonly LedgerRow[], policy: SmartMergeGraphPolicy, prFiles: readonly string[], nowMs: number): AdaptPlan {
  const since = nowMs - policy.arg.windowH * 3600_000;
  const recent = rows.filter((r) => r.at >= since);
  const fileConflicts: Record<string, number> = {};
  for (const r of recent) for (const f of new Set(r.conflictFiles)) fileConflicts[f] = (fileConflicts[f] ?? 0) + 1;
  const successRate: AdaptPlan['facts']['successRate'] = {};
  // success rates describe THIS resolver: rows of another version (or none) only count for the hot-file facts
  for (const r of recent.filter((x) => x.resolver === policy.llm.resolver)) for (const res of r.resolutions) {
    const s = successRate[res.type] ?? { ok: 0, n: 0, rate: null }; s.n += 1; if (res.ok) s.ok += 1; s.rate = s.ok / s.n; successRate[res.type] = s;
  }
  // per-run unit (SMART-MERGE-SKIP-LLM-LATCH): one run with the type = one sample, ok when every resolution of the type in it is ok
  const mine = recent.filter((x) => x.resolver === policy.llm.resolver);
  const runRate = (type: string) => {
    const runs = mine.filter((r) => r.resolutions.some((x) => x.type === type));
    const ok = runs.filter((r) => r.resolutions.every((x) => x.type !== type || x.ok)).length;
    return { ok, n: runs.length, rate: runs.length ? ok / runs.length : null, lastAt: runs.reduce((m, r) => Math.max(m, r.at), -Infinity) };
  };
  const plan: AdaptPlan = { facts: { fileConflicts, successRate }, serialize: [], lowLlmSuccess: false, knownToLlm: false, fired: [], probes: [] };
  for (const rule of policy.arg.rules) {
    if (rule.fact === 'file_conflicts' && rule.action === 'serialize' && rule.atLeast !== undefined) {
      const hot = prFiles.filter((f) => (fileConflicts[f] ?? 0) >= rule.atLeast!);
      if (hot.length) { plan.serialize.push(...hot.filter((f) => !plan.serialize.includes(f))); plan.fired.push(rule.id); }
      continue;
    }
    const m = /^success_rate\.(\w+)$/.exec(rule.fact);
    if (m && rule.below !== undefined) {
      const run = rule.unit === 'run' ? runRate(m[1]!) : null;
      const s = run ?? successRate[m[1]!];
      if (!s || s.rate === null || s.n < (rule.minSamples ?? 1) || s.rate >= rule.below) continue;
      // half-open: the type's last try is older than probe_every_min → this run tries it (its row is the next sample)
      if (rule.probeEveryMin !== undefined) {
        const lastAt = run ? run.lastAt : mine.filter((r) => r.resolutions.some((x) => x.type === m[1])).reduce((x, r) => Math.max(x, r.at), -Infinity);
        if (nowMs - lastAt >= rule.probeEveryMin * 60_000) { plan.probes.push(rule.id); continue; }
      }
      if (rule.action === 'observe-llm') plan.lowLlmSuccess = true;
      if (rule.action === 'known-to-llm') plan.knownToLlm = true;
      plan.fired.push(rule.id);
    }
  }
  return plan;
}

// ── receipt ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SmartMergeReceipt {
  schema: 'smart-merge-receipt/1';
  pr: number;
  branch: string;
  headBefore: string;
  headAfter: string;
  main: string;
  status: 'merged' | 'up-to-date';
  state: MergeState;
  resolutions: { path: string; type: string; brain?: string; /** lines of the branch that main's stand for, in a test or scene */ gone?: string[]; /** what does the work of the lines in `gone`, by another brain's word */ covered?: string }[];
  verify: { markers: 'ok' | 'skipped'; revertGuard: 'ok'; staleBase: 'ok' | 'skipped'; moved: number; checks: 'green' | 'unmeasured' | 'skipped'; detail: string };
  runId?: string;
  at: string;
}

export const receiptName = (pr: number, head: string): string => `${pr}-${head.slice(0, 12)}.json`;

/** A receipt the train may honour: this PR, this head, young enough, main an ancestor of now (checked by the caller). */
export function receiptFresh(r: SmartMergeReceipt | null, pr: number, head: string, nowMs: number, maxAgeMin: number): boolean {
  return !!r && r.schema === 'smart-merge-receipt/1' && r.pr === pr && r.headAfter === head && nowMs - Date.parse(r.at) <= maxAgeMin * 60_000;
}

// ── intent context · owner decision · follow-up edit ────────────────────────────────────────────────────────────────

/** One answer of a supervisor who knows the work (or a fact it already published), for the LLM's intent block. */
export interface IntentAnswer { from: string; text: string }

/** The intent block the LLM hunk solver reads — one section per source, cut to `maxChars`. Pure. */
export function intentBlock(answers: readonly IntentAnswer[], maxChars: number): string {
  const parts = answers.filter((a) => a.text.trim()).map((a) => `[${a.from}] ${a.text.trim()}`);
  if (!parts.length) return '';
  return ['What the supervisors who know this work say about each side\'s intent:', ...parts].join('\n').slice(0, maxChars);
}

export type OwnerVerdict = { verdict: 'main' | 'pr' | 'combine'; how: string };

/**
 * The owning supervisor's answer → a verdict. Pure. The answer's first word decides: «main» (main's side wins the conflicting
 * hunks) · «pr» / «ours» (the PR's side wins them) · «combine» (the rest = how — fed to the LLM) · anything else = no verdict.
 */
export function parseOwnerAnswer(text: string | null | undefined): OwnerVerdict | null {
  const t = (text ?? '').trim();
  const m = /^(main|theirs|pr|ours|combine)\b[\s:·—-]*([\s\S]*)$/i.exec(t);
  if (!m) return null;
  const w = m[1]!.toLowerCase();
  const how = (m[2] ?? '').trim();
  if (w === 'main' || w === 'theirs') return { verdict: 'main', how };
  if (w === 'pr' || w === 'ours') return { verdict: 'pr', how };
  return how ? { verdict: 'combine', how } : null;
}

/** A follow-up edit the brain proposed: only files it was shown, no markers, inside the size cap. Pure. */
export function acceptFixup(shown: readonly string[], edits: Record<string, string> | null, maxChars: number, hasMarkers: (t: string) => boolean,
  /** what counts against the cap for one file: the text that is new in it · absent = the whole file */ sizeOf: (path: string, text: string) => number = (_, text) => text.length): { ok: true; files: string[] } | { ok: false; why: string } {
  if (!edits) return { ok: false, why: 'no follow-up edit proposed' };
  const files = Object.keys(edits);
  if (!files.length) return { ok: false, why: 'empty follow-up edit' };
  const allowed = new Set(shown);
  const foreign = files.filter((f) => !allowed.has(f));
  if (foreign.length) return { ok: false, why: `edit outside the shown files: ${foreign.join(', ')}` };
  const total = files.reduce((n, f) => n + sizeOf(f, edits[f]!), 0);
  if (total > maxChars) return { ok: false, why: `edit ${total} chars over the cap ${maxChars}` };
  const marked = files.filter((f) => hasMarkers(edits[f]!));
  if (marked.length) return { ok: false, why: `conflict markers in the edit: ${marked.join(', ')}` };
  return { ok: true, files };
}
