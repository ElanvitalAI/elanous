import { standsAcrossMain } from '../receipt-carry/across-main.js';
import { refusalEvents } from '../../land-graph/refusal-reader.js';
/**
 * REPAIR-LANE — landing-heal's repair nodes (대표 12-01 08:5x «기존에 수리 레인을 뒀었다 · 새너타이징하고(헤드나 기타 최신으로 맞추고)
 * 그 내용 고민해 달라» · 09:0x «그림자 없이 시뮬에서 충분한 검증을 하고 바로 실가동»).
 *
 * S: 12-01 06:58 smart-merge (#41101) went live, yet the land graph logged 40 churn refusals in 2 h. 28 of them were the SAME four
 *    old PRs (#39891 · #40558 · #40922 · #40931) re-recorded every tick as `semantic-conflict` — the ladder stops on what it may
 *    not decide: a file main deleted (src/retired/classic-dashboard · classic TUI = delete-only), version keys both sides bumped
 *    (package.json · server.json · acp agent.json `.version`), a test literal, a real 22-file rework. Nobody took them further.
 * C: most of that is mechanical by POLICY, not by text: a generated / version value is main's, a retired path main deleted stays
 *    deleted. What is left (the same key with different meaning · an own-file hunk) is the author's — or DSP's when nobody writes.
 * A: one repair pass per target PR, inside the ONE merge engine (kit/smart-merge refreshSync with the repair hooks):
 *    ① targets — refused ≥ refusals_min times on the current head in window_h (land ledger · local) ⊕ PR-triage class c
 *       (conflict / stale-base case) ⊕ ≥ stale_behind commits behind main (local git) · one tick ≤ per_tick_max.
 *    ② sanitize in an isolated worktree — merge main (rerere → structural/registry ladder) → policy resolutions (take_main ·
 *       main_deletion_wins · main_wins_keys) → generators (generated files from their sources) → fix commands.
 *    ③ receipt rule (#41109 · kit/smart-merge receiptDeltaFacts): the PR's own diff unchanged → its receipt stands · own files
 *       changed → only their focused tests run here; RED → nothing pushed (the repair commit never exists on the branch).
 *    ④ plain push of the repair commit (trailer `Repair-Lane: landing-heal`) · the branch must still be at the head — a hand's
 *       push in between → head-moved (retried next tick on the new head) · never a force.
 *       REPAIR-DIRTY-WORKTREE-ISOLATE: a hand's dirty / unpushed worktree on the branch is NOT a reason to wait — the repair
 *       always runs in its own detached worktree from the fetched remote head (never the hand's tree: no stash · no reset ·
 *       no checkout there), and the plain push is a compare-and-swap on that remote head. The hand's tree is named in the
 *       row's why (it pulls before its next push). Before: 18 rows · 3 PRs · 6 `transient` each on one head (12-01 ledger).
 *    ⑤ semantic conflict → one rework case to the writer seat (kit/incident · domain repair-lane) · no writer → DSP.
 *    ⑥ max_failures failed repairs on the same PR·head → «unrepairable»: the land graph skips that head (no slot, no re-record).
 *    ⑦ REPAIR-LANE-STOP-AFTER-N (OP 12-10 15:3x · landing audit #1 «repair-lane-conflict» 22–33/h for hours: PRs 1000+ commits
 *       behind main re-tried every time the engine hash moved, which re-opened their stale `rework` rows): needs_rebuild_after
 *       attempts that ended rework / red / failed on one PR·head — counted across engine hashes — → «needs-rebuild»: off the
 *       repair lane and the land line for good on that head · one PR comment (rebuild on a new branch or close · fleet XS8) ·
 *       the hq-lane line parked `needs-rebuild` · a new head resets the count (the key is PR·head).
 * R&R: the land line's A = train-manager · the repair lane is its R (graphs/landing/landing-heal.yaml).
 * 세 얼굴: 관측 = <stateRoot>/land-graph/repair-lane.jsonl ⊕ the situation line «수리 레인 대기 N · 오늘 수리 N · 수리 불가 N» /
 * 판단 근거 = each row's result · why · resolved rules · receipt verdict / 수복과 인계 = the repair push (the land graph lands the new
 * head on its kept or focused receipt) · the rework case ladder (writer → coordinator → eln OP) · unrepairable = off the land line.
 */
import { ownRevertHeads } from './own-revert.js';
import { createHash } from 'node:crypto';
import { debug } from '../../debug/log.js';
import { checkConcurrentDefinitions, concurrentDefinitionCard } from './semantic-guard.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { GitRun } from '../../git-fs/smart-run.js';
import { gitAt, SMART_MERGE_IDENTITY } from '../../git-fs/smart-run.js';
import { resolveFileStructurally, type FileConflict, type LadderResult } from './conflict-ladder.js';
import { llmCapExceeded, type LlmCap } from './smart-refresh.js';
import { receiptDeltaFacts } from './delta.js';
import { mergeValue } from './registry-merge.js';
import { handBusy, refreshSync, type SmartMergeRequest } from './api.js';
import { clashesUnderWay, fleetRepairs, readRepairCellClaims, type FleetBatchLiveness, type RepairCellClaim } from '../../worker/assign.js';
import { loadRepairYieldPolicy, repairLeaseWhy } from '../work-pull/repair-cells.js';

// ── policy (policy.yaml `repair_lane:`) ─────────────────────────────────────────────────────────────────────────────

export interface Generator { readonly name: string; readonly when: readonly string[]; readonly run: readonly string[] }
export interface RepairPolicy {
  readonly refusalsMin: number; readonly windowH: number; readonly staleBehind: number;
  /** REPAIR-ONE-CONFLICT (대표 12-01 14:4x): per refusal class threshold over refusalsMin — `merge-conflict: 1` = one refusal on the
   *  current head is enough (12-01 14:37: 43 of 48 merge-conflict refusals never entered the lane at refusals_min 2). */
  readonly refusalsMinByClass: Readonly<Record<string, number>>;
  readonly perTickMax: number; readonly maxFailures: number;
  /** REPAIR-LANE-STOP-AFTER-N: attempts ending rework / red / failed on one PR·head (any engine hash) → needs-rebuild. */
  readonly needsRebuildAfter?: number;
  readonly takeMain: readonly string[]; readonly mainDeletionWins: readonly string[];
  readonly mainWinsKeys: Readonly<Record<string, readonly string[]>>;
  readonly generators: readonly Generator[]; readonly fix: readonly (readonly string[])[];
  readonly reworkOwnerFallback: string;
  /** REPAIR-THROUGHPUT: repairs at once in one tick (each its own worktree · git only on the HQ host). */
  readonly parallel: number;
  /** kit/resource-facts route purpose of the hosts that run the focused tests (HQ never · heavy). */
  readonly focusedRoute: string;
  /** SMART-MERGE-REMOTE: where a repair (worktree merge ⊕ ladder ⊕ focused ⊕ push) runs — `remote` = the whole `land repair one`
   *  on a room host of `focusedRoute` over ssh (that host's checkout · its own GitHub credential pushes) · `hq` = here (old rule). */
  readonly mergeOn?: 'hq' | 'remote';
  /** «repaired → waiting for a land slot» over land slot cap × this → one case to the guardian (land_slot_wait_p50). */
  readonly landWaitAlarmPerCap: number;
  /** Registry files merged by key (policy.yaml `registry_files.paths`) — settled in pre-sort when `registryListKeys` is active. */
  readonly registryPaths?: readonly string[];
  /** Key fields for keyed-list registry merges (policy.yaml `registry_files.list_keys`, e.g. `['id']` from #41497). */
  readonly registryListKeys?: readonly string[];
  /** Content hash of smart-merge policy + registry-merge engine — invalidates stale `semanticOnHead` / `rework` cache on upgrade. */
  readonly engineHash?: string;
}
export const POLICY_PATH = join(import.meta.dir, 'policy.yaml');
const REGISTRY_MERGE_SOURCE = join(import.meta.dir, 'registry-merge.ts');
const REGISTRY_MERGE_BUILT = join(import.meta.dir, 'registry-merge.js');
let cachedEngineHash: string | null = null;
/** Deterministic fingerprint of smart-merge policy + registry-merge engine (REPAIR-LANE-SEMANTIC-CACHE-INVALIDATE).
 *  Changes whenever policy.yaml (`registry_files.paths` / `list_keys` / `repair_lane`) or `registry-merge` changes so
 *  stale `semantic-conflict` / `rework` cache entries from an older build are re-evaluated once on the same PR head. */
export function smartMergeEngineHash(opts?: { policyPath?: string; policyText?: string; registryMergePath?: string; registryMergeText?: string }): string {
  const isDefault = !opts || (opts.policyPath === undefined && opts.policyText === undefined && opts.registryMergePath === undefined && opts.registryMergeText === undefined);
  if (isDefault && cachedEngineHash) return cachedEngineHash;
  const h = createHash('sha256');
  let policyText = opts?.policyText;
  if (policyText === undefined) {
    try { policyText = readFileSync(opts?.policyPath ?? POLICY_PATH, 'utf8'); } catch { policyText = ''; }
  }
  let mergeText = opts?.registryMergeText;
  if (mergeText === undefined) {
    const candidates = opts?.registryMergePath ? [opts.registryMergePath] : [REGISTRY_MERGE_SOURCE, REGISTRY_MERGE_BUILT];
    mergeText = '';
    for (const p of candidates) {
      try { if (existsSync(p)) { mergeText = readFileSync(p, 'utf8'); break; } } catch { /* next */ }
    }
  }
  h.update('smart-merge-engine/1\0');
  h.update(policyText);
  h.update('\0');
  h.update(mergeText);
  const digest = h.digest('hex').slice(0, 16);
  if (isDefault) cachedEngineHash = digest;
  return digest;
}
/** policy.yaml `repair_lane.needs_rebuild_after` when the key is absent (an older policy file). */
export const NEEDS_REBUILD_AFTER_DEFAULT = 3;
const posInt = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
const strs = (v: unknown): string[] | null => (Array.isArray(v) && v.every(x => typeof x === 'string' && x.length > 0) ? v as string[] : null);
/** The `repair_lane:` section · null = missing / malformed (the lane then does nothing — fail-closed). */
export function parseRepairPolicy(text: string): RepairPolicy | null {
  try {
    const doc = parseYaml(text) as Record<string, any> | null;
    const r = doc?.repair_lane;
    if (!r || typeof r !== 'object') return null;
    const [refusalsMin, windowH, staleBehind, perTickMax, maxFailures, parallel, landWaitAlarmPerCap] = [r.refusals_min, r.window_h, r.stale_behind, r.per_tick_max, r.max_failures, r.parallel, r.land_wait_alarm_per_cap].map(posInt);
    if (!refusalsMin || !windowH || !staleBehind || !perTickMax || !maxFailures || !parallel || !landWaitAlarmPerCap) return null;
    if (typeof r.focused_route !== 'string' || !r.focused_route.trim()) return null;
    const takeMain = strs(r.take_main ?? []); const mainDeletionWins = strs(r.main_deletion_wins ?? []);
    if (!takeMain || !mainDeletionWins) return null;
    const mainWinsKeys: Record<string, string[]> = {};
    for (const [path, keys] of Object.entries(r.main_wins_keys ?? {})) { const k = strs(keys); if (!k) return null; mainWinsKeys[path] = k; }
    const generators: Generator[] = [];
    for (const g of r.generators ?? []) {
      const when = strs(g?.when); const run = strs(g?.run);
      if (typeof g?.name !== 'string' || !when || !run) return null;
      generators.push({ name: g.name, when, run });
    }
    const fix: string[][] = [];
    for (const f of r.fix ?? []) { const a = strs(f); if (!a) return null; fix.push(a); }
    const needsRebuildAfter = r.needs_rebuild_after === undefined ? NEEDS_REBUILD_AFTER_DEFAULT : posInt(r.needs_rebuild_after);
    if (!needsRebuildAfter) return null;
    const refusalsMinByClass: Record<string, number> = {};
    for (const [cls, n] of Object.entries(r.refusals_min_by_class ?? {})) { const v = posInt(n); if (!v) return null; refusalsMinByClass[cls] = v; }
    const rf = doc?.registry_files;
    const registryPaths = Array.isArray(rf?.paths) ? rf.paths.map(String).filter(Boolean) : undefined;
    const registryListKeys = Array.isArray(rf?.list_keys) ? rf.list_keys.map(String).filter(Boolean) : undefined;
    return { refusalsMin, refusalsMinByClass, windowH, staleBehind, perTickMax, maxFailures, needsRebuildAfter, takeMain, mainDeletionWins, mainWinsKeys, generators, fix,
      parallel, landWaitAlarmPerCap, focusedRoute: r.focused_route.trim(),
      ...(r.merge_on === 'remote' || r.merge_on === 'hq' ? { mergeOn: r.merge_on } : {}),
      reworkOwnerFallback: typeof r.rework_owner_fallback === 'string' && r.rework_owner_fallback.trim() ? r.rework_owner_fallback.trim() : 'DSP',
      ...(registryPaths ? { registryPaths } : {}),
      ...(registryListKeys ? { registryListKeys } : {}) };
  } catch { return null; }
}
export function loadRepairPolicy(path = POLICY_PATH): RepairPolicy | null {
  try {
    const text = readFileSync(path, 'utf8');
    const parsed = parseRepairPolicy(text);
    return parsed ? { ...parsed, engineHash: smartMergeEngineHash(path === POLICY_PATH ? undefined : { policyPath: path, policyText: text }) } : null;
  } catch { return null; }
}

/** Glob → RegExp: `**` any depth · `*` one segment · everything else literal. */
export function globRe(glob: string): RegExp {
  const esc = glob.split('**').map(part => part.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*');
  return new RegExp(`^${esc}$`);
}
export const matchesAny = (path: string, globs: readonly string[]): boolean => globs.some(g => globRe(g).test(path));

// ── ② policy resolutions on a stopped merge (ours = the PR · theirs = main) ────────────────────────────────────────

const stage = (git: GitRun, n: 1 | 2 | 3, path: string): string | null => { const r = git(['show', `:${n}:${path}`]); return r.status === 0 ? r.stdout : null; };

/** Clash key `k` is covered by a policy key: the same path or below it («.distribution» covers «.distribution.npx.package»). */
export const keyCovered = (k: string, keys: readonly string[]): boolean => keys.some(x => k === x || k.startsWith(`${x}.`) || k.startsWith(`${x}[`));

export function policyResolve(policy: RepairPolicy, touched: string[] = []) {
  return (git: GitRun, worktree: string, remaining: FileConflict[]): LadderResult => {
    const resolved: LadderResult['resolved'] = []; const left: FileConflict[] = [];
    for (const f of remaining) {
      const theirs = stage(git, 3, f.path);
      // a generated file: main's copy (the generator below re-derives it from the merged sources)
      if (matchesAny(f.path, policy.takeMain)) {
        const ok = theirs === null ? git(['rm', '-q', '--', f.path]).status === 0
          : git(['checkout', '--theirs', '--', f.path]).status === 0 && git(['add', '--', f.path]).status === 0;
        if (ok) { resolved.push({ path: f.path, rule: 'repair-take-main' }); continue; }
      }
      // main deleted a retired path the PR still edits — the deletion wins (classic TUI = delete-only)
      if (theirs === null && matchesAny(f.path, policy.mainDeletionWins) && git(['rm', '-q', '--', f.path]).status === 0) {
        resolved.push({ path: f.path, rule: 'repair-main-deleted' }); continue;
      }
      // version-like keys both sides changed: main's value, every other key 3-way merged
      const keys = policy.mainWinsKeys[f.path];
      if (keys && /\.json$/i.test(f.path) && theirs !== null) {
        const ours = stage(git, 2, f.path); const base = stage(git, 1, f.path);
        try {
          if (ours !== null) {
            const clash: string[] = [];
            const v = mergeValue(base === null ? undefined : JSON.parse(base), JSON.parse(ours), JSON.parse(theirs), '', clash);
            if (clash.every(k => keyCovered(k, keys))) {
              const indent = /\n( +)"/.exec(theirs)?.[1]?.length ?? 2;
              writeFileSync(join(worktree, f.path), `${JSON.stringify(v, null, indent)}\n`);
              if (git(['add', '--', f.path]).status === 0) { resolved.push({ path: f.path, rule: 'repair-main-wins-key' }); continue; }
            }
          }
        } catch { /* unparsable side → the author's */ }
      }
      left.push(f);
    }
    touched.push(...resolved.map(x => x.path));
    return { resolved, remaining: left };
  };
}

// ── ② generators ⊕ fix · ③ receipt rule — run in the worktree before the push ────────────────────────────────────

export type Exec = (argv: readonly string[], cwd: string) => { ok: boolean; out: string };
/** `head` = the repaired commit (the remote host fetches exactly it) · `transient` = no host could run it (not a RED: the next tick
 *  tries again · never a failed repair). */
export type Focused = (worktree: string, files: readonly string[], head: string) => { ok: boolean; why: string; transient?: boolean; host?: string };
/** `fast` = the mechanical lane (clean merge · take_main / generator / version-key / retired-deletion only): no focused run here —
 *  the land graph re-pregates the new head anyway. `host` = where the focused tests ran (never the HQ host). */
export interface Receipt { kept: boolean; focused: string[]; generated: string[]; fixed: number; fast?: boolean; host?: string }

/** The focused tests of changed own files: a test file itself · `<x>.test.ts` next to a changed `<x>.ts` when it exists (`has` = in the tree). */
export function focusedTests(worktree: string, files: readonly string[], has = (path: string): boolean => existsSync(join(worktree, path))): string[] {
  const out = new Set<string>();
  for (const f of files) {
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f)) { if (has(f)) out.add(f); continue; }
    const m = /^(.*)\.([cm]?[jt]sx?)$/.exec(f);
    if (m && has(`${m[1]}.test.${m[2]}`)) out.add(`${m[1]}.test.${m[2]}`);
  }
  return [...out].sort();
}

/** A merge's worktree has no packages of its own: it borrows this checkout's, and the call that comes back takes them out again (the next
 *  step of a merge stages everything). */
export function lendPackages(repo: string, wt: string): () => void {
  const lent = ['node_modules', 'apps/pwa/node_modules'].filter(p => existsSync(join(repo, p)) && existsSync(dirname(join(wt, p))) && !existsSync(join(wt, p)));
  for (const p of lent) symlinkSync(join(repo, p), join(wt, p));
  return () => { for (const p of lent) rmSync(join(wt, p), { force: true }); };
}
/** The focused tests on this host. A test that cannot load a package measured nothing → transient, never RED. */
export function focusedHere(repo: string, exec: Exec): Focused {
  return (wt, files) => {
    const back = lendPackages(repo, wt);
    try {
      const r = exec(['bun', 'test', `--timeout=${FOCUSED_TEST_MS}`, ...files], wt);
      const unloaded = !r.ok && /Cannot find (?:package|module) '(?![./])/u.exec(r.out);
      return { ok: r.ok, why: r.out.slice(-600), host: 'here', ...(unloaded ? { transient: true } : {}) };
    } finally { back(); }
  };
}
/** One test's time: a busy check server takes longer than bun's own 5 s, and a slow test is not a broken one. */
export const FOCUSED_TEST_MS = 60_000; // not-policy: the same allowance as the check before landing

/** `touched` = the paths the policy resolutions settled · a generator runs only when one of them is among its `when` sources. */
export function beforePush(policy: RepairPolicy, d: { exec: Exec; focused: Focused }, out: { receipt?: Receipt; red?: string; transient?: string }, touched: readonly string[] = [], fast = false) {
  return (git: GitRun, worktree: string, o: { head: string; main: string; newHead: string; fill?: () => boolean }): { ok: true; newHead: string } | { ok: false; why: string } => {
    const receipt: Receipt = { kept: false, focused: [], generated: [], fixed: 0 };
    const unfilled = () => o.fill && !o.fill() ? { ok: false as const, why: 'the whole tree could not be written' } : null;
    // 'none' = nothing changed · 'fail' = the amend itself failed (the repair stops — nothing pushed)
    const amend = (): 'ok' | 'none' | 'fail' => {
      if (git(['add', '-A']).status !== 0) return 'fail';
      const staged = git(['diff', '--cached', '--name-only']);
      if (staged.status !== 0) return 'fail';
      if (!staged.stdout.trim()) return 'none';
      return git([...SMART_MERGE_IDENTITY, 'commit', '-q', '--amend', '--no-edit', '--no-verify']).status === 0 ? 'ok' : 'fail';
    };
    for (const g of policy.generators) {
      if (!touched.some(p => matchesAny(p, g.when))) continue;
      const no = unfilled(); if (no) return no;
      const r = d.exec(g.run, worktree);
      if (!r.ok) return { ok: false, why: `generator ${g.name} failed: ${r.out.slice(-200)}` };
      const a = amend();
      if (a === 'fail') return { ok: false, why: `generator ${g.name}: amend failed` };
      if (a === 'ok') receipt.generated.push(g.name);
    }
    for (const f of policy.fix) {
      const no = unfilled(); if (no) return no;
      const r = d.exec(f, worktree);
      if (!r.ok) return { ok: false, why: `fix ${f.join(' ')} failed: ${r.out.slice(-200)}` };
      const a = amend();
      if (a === 'fail') return { ok: false, why: `fix ${f.join(' ')}: amend failed` };
      if (a === 'ok') receipt.fixed++;
    }
    const head = git(['rev-parse', 'HEAD']).stdout.trim();
    const facts = receiptDeltaFacts(git, o.head, head, o.main);
    if (facts.ownDiffEqual === null || facts.ownFilesChanged === null) return { ok: false, why: 'own diff unreadable — receipt rule cannot judge' };
    const impact = standsAcrossMain(git, 'repair-proof', o.head, o.main);
    if (impact.answer === 'unread') return { ok: false, why: 'Main delta unreadable during repair' };
    if (facts.ownDiffEqual && impact.stands) receipt.kept = true;
    else {
      receipt.focused = focusedTests(worktree, facts.ownDiffEqual ? [...impact.ownFiles] : facts.ownFilesChanged,
        path => git(['cat-file', '-e', `${head}:${path}`]).status === 0);
      if (fast) receipt.fast = true;
      else if (receipt.focused.length) {
        const no = unfilled(); if (no) return no;
        const r = d.focused(worktree, receipt.focused, head);
        if (r.host) receipt.host = r.host;
        if (!r.ok && r.transient) { out.transient = `focused not run: ${r.why.slice(-300)}`; out.receipt = receipt; return { ok: false, why: out.transient }; }
        if (!r.ok) { out.red = `focused RED on the repaired head (${receipt.focused.join(', ')}): ${r.why.slice(-300)}`; out.receipt = receipt; return { ok: false, why: out.red }; }
      }
    }
    out.receipt = receipt;
    return { ok: true, newHead: head };
  };
}

// ── one repair ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** `vanished` = after a main merge the PR's own diff is empty or whitespace-only (its content already on main) — never repaired:
 *  one case to the writer (close recommended · the lane never closes a PR: irreversible). */
/** `needs-rebuild` = the lane's one-time notice row on a PR·head it gave up on (REPAIR-LANE-STOP-AFTER-N · never a repair outcome). */
export type RepairResultKind = 'repaired' | 'up-to-date' | 'rework' | 'red' | 'failed' | 'transient' | 'vanished' | 'needs-rebuild';
export interface RepairOutcome {
  pr: number; head: string; result: RepairResultKind; why: string;
  newHead?: string; receipt?: Receipt; resolved?: string[]; smart?: string;
  /** This host could not read a commit of the job. That says nothing about the branch: another host is asked once. */
  unread?: true;
}
export const REPAIR_TRAILER = 'Repair-Lane: landing-heal';
/** Where a host leaves the repair of `head` for HQ to fetch and push. */
export const repairDoneRef = (head: string): string => `refs/heads/repair-done/${head}`;
/** The checkout a repair lives in, for both ends. HQ sends the commits to `dir` of the host and starts the command there; the command works
 *  where it was started. It looked for the host's own `~/elanous-hq/repo.git` before: 22 of 22 commits HQ had sent were not in it (12-25). */
export const repairCheckout = {
  sent: (dir: string): { url: (host: string) => string; shell: string; start: string } => ({ url: host => `${host}:${dir}`, shell: `~/${dir}`, start: dir }),
  worked: (o: { here?: boolean; cwd: string; root: string | null }): string => o.here ? o.cwd : o.root ?? o.cwd,
};

export function repairPr(req: Pick<SmartMergeRequest, 'repo' | 'pr' | 'head' | 'branch' | 'lockDir' | 'mainRef' | 'stillOpen' | 'gitFor' | 'handBusyCheck' | 'push' | 'handed' | 'onPushAttempt'>,
  policy: RepairPolicy, d: { exec: Exec; focused: Focused }, fast = false): RepairOutcome {
  const out: { receipt?: Receipt; red?: string; transient?: string } = {}; const touched: string[] = [];
  // REPAIR-DIRTY-WORKTREE-ISOLATE: the hand's tree is only READ (named in the why) — the refresh below never waits on it.
  const hand = (() => { try { return (req.handBusyCheck ?? (() => handBusy(req.repo, req.branch, req.head.toLowerCase(), req.gitFor)))(); } catch { return null; } })();
  const isolated = hand ? ` · ${hand} — left untouched, repaired in an isolated worktree from the remote head (the hand pulls before its next push)` : '';
  let timedOut: { operation: 'fetch' | 'worktree'; why: string } | undefined;
  const gitFor = (cwd: string): GitRun => {
    const run = (req.gitFor ?? gitAt)(cwd);
    return (args, opts) => {
      const result = run(args, opts);
      const operation = args[0] === 'fetch' ? 'fetch' : args[0] === 'worktree' && args[1] === 'add' ? 'worktree' : undefined;
      if (operation) timedOut = result.timedOut ? { operation, why: result.stderr } : undefined;
      return result;
    };
  };
  const r = refreshSync({ ...req, ...(req.handed ? { push: false } : {}), gitFor, handBusyCheck: () => null, caller: 'repair-lane', trailer: REPAIR_TRAILER, extraResolve: policyResolve(policy, touched), beforePush: beforePush(policy, d, out, touched, fast) });
  const base = { pr: req.pr, head: req.head, smart: r.result };
  if (r.result === 'error' && timedOut && ((timedOut.operation === 'fetch' && r.why.startsWith('fetch failed:')) || (timedOut.operation === 'worktree' && r.why === 'worktree add failed'))) {
    try { debug.log('repair-lane', 'transient', { pr: req.pr, operation: timedOut.operation, why: timedOut.why, next: 'retry next tick' }); } catch { /* logging must not change repair */ }
    return { ...base, result: 'transient', why: timedOut.why };
  }
  const said = r.result === 'error' ? r.why : r.result === 'guard' ? r.card : '';
  if (req.handed && /\bunreadable\b/.test(said)) return { ...base, result: 'transient', unread: true, why: `not read on this host — nothing pushed: ${said.slice(0, 300)}` };
  switch (r.result) {
    case 'merged': case 'rebuilt':
      // HQ fetches the repaired head by this name and pushes it.
      if (req.handed && gitFor(req.repo)(['update-ref', repairDoneRef(req.head), r.newHead]).status !== 0) return { ...base, result: 'failed', why: 'the repaired head could not be named for HQ' };
      return { ...base, result: 'repaired', why: `${r.method} main → ${r.newHead.slice(0, 12)}${out.receipt?.kept ? ' · receipt kept (own diff unchanged)' : out.receipt?.fast ? ' · fast lane (mechanical · re-pregate on land)' : ` · focused ${out.receipt?.focused.length ?? 0}${out.receipt?.host ? ` on ${out.receipt.host}` : ''}`}${isolated}`,
        newHead: r.newHead, ...(out.receipt ? { receipt: out.receipt } : {}), resolved: r.resolved.map(x => `${x.path}:${x.rule}`) };
    case 'up-to-date': return { ...base, result: 'up-to-date', why: 'the branch already contains main' };
    case 'conflict': case 'needs-llm':
      return { ...base, result: 'rework', why: `${r.result === 'conflict' ? r.card : `own-file hunks left: ${r.files.join(', ')}`}${isolated}`.slice(0, 1500) };
    case 'guard': return { ...base, result: 'failed', why: r.card.slice(0, 1500) };
    // the remote branch moved off the head we started from (fetch or the pre-push ls-remote · or the plain push refused as
    // non-fast-forward): nothing pushed, never forced — the next tick repairs the NEW head (a new PR·head key, not a streak)
    case 'head-moved': case 'needs-force': return { ...base, result: 'transient', why: `remote moved — nothing pushed: ${r.why}` };
    // lock held by another smart-merge · PR closed — the next tick decides again
    case 'busy': case 'hand-busy': case 'closed': return { ...base, result: 'transient', why: r.why };
    // no remote host could run the focused tests (all down / busy) — nothing pushed, not the PR's fault: the next tick tries again
    default: if (out.transient) return { ...base, result: 'transient', why: out.transient };
      return { ...base, result: out.red ? 'red' : 'failed', ...(out.receipt ? { receipt: out.receipt } : {}), why: r.why };
  }
}

// ── ① targets · ⑥ unrepairable · the ledger ───────────────────────────────────────────────────────────────────────

export interface RepairRow { preRebase?: import('../../land-graph/pre-rebase.js').PreRebase; at: string; pr: number; head: string; result: RepairResultKind; why: string; cause?: 'train-pretsc'; newHead?: string; synthetic?: boolean; engineHash?: string }
export const repairLedgerPath = (stateRoot: string): string => join(stateRoot, 'land-graph', 'repair-lane.jsonl');
export function readRepairRows(stateRoot: string): RepairRow[] {
  const p = repairLedgerPath(stateRoot);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as RepairRow]; } catch { return []; } });
}
export function appendRepairRow(stateRoot: string, row: RepairRow): void {
  mkdirSync(dirname(repairLedgerPath(stateRoot)), { recursive: true });
  appendFileSync(repairLedgerPath(stateRoot), `${JSON.stringify(row)}\n`);
}

/** Count distinct repaired heads and their subsequent landing, excluding synthetic and future rows. */
export function repairConversion(
  repairs: readonly RepairRow[],
  lands: readonly { at: string; doneAt?: string; pr: number; head: string; event: string; synthetic?: boolean }[],
  nowMs: number,
  windowMin: number,
): { repaired: number; landed: number } {
  const since = nowMs - windowMin * 60_000;
  const cohort = new Map<string, number>();
  for (const row of repairs) {
    const t = Date.parse(row.at);
    if (row.synthetic || row.result !== 'repaired' || !row.newHead || !Number.isFinite(t) || t < since || t > nowMs) continue;
    const key = `${row.pr}@${row.newHead}`;
    cohort.set(key, Math.min(cohort.get(key) ?? t, t));
  }
  const landed = new Set<string>();
  for (const row of lands) {
    const t = Date.parse(row.doneAt ?? row.at);
    const key = `${row.pr}@${row.head}`;
    const repairedAt = cohort.get(key);
    if (!row.synthetic && row.event === 'landed' && repairedAt !== undefined && t >= repairedAt && t <= nowMs) landed.add(key);
  }
  return { repaired: cohort.size, landed: landed.size };
}

const FAILURES: readonly RepairResultKind[] = ['red', 'failed'];
/** PR·head → why it is off the land line: a rework case (an author must decide) · max_failures failed repairs (unrepairable). */
export type ExcludedState = 'rework' | 'unrepairable' | 'vanished' | 'needs-rebuild';
/** REPAIR-LANE-STOP-AFTER-N: results that count as one spent repair attempt on a head (whatever the engine hash was). */
const SPENT: readonly RepairResultKind[] = ['rework', 'red', 'failed'];
export interface RepairExclusion { state: ExcludedState; why: string; detail: string; cause?: RepairRow['cause'] }
/** `detail` = the deciding repair row's full why (LAND-AUTOFIX-ON-MERGE-CONFLICT reads its conflict file list). */
export function excludedHeads(rows: readonly RepairRow[], policy: Pick<RepairPolicy, 'maxFailures' | 'engineHash' | 'needsRebuildAfter'>): Map<string, RepairExclusion> {
  const fails = new Map<string, number>(); const out = new Map<string, RepairExclusion>();
  const spent = new Map<string, number>(); const rebuildAfter = policy.needsRebuildAfter ?? NEEDS_REBUILD_AFTER_DEFAULT;
  for (const r of rows) {
    const k = `${r.pr}@${r.head}`;
    // ⑦ needs-rebuild is final on this head (only «vanished» — close it — says more): no engine-hash invalidation re-opens it
    if (out.get(k)?.state === 'needs-rebuild') continue;
    // max_failures red/failed on one head stays «unrepairable» (⑥ · engine-independent already) — ⑦ covers the rest (rework mixes)
    const unrepairableNow = out.get(k)?.state === 'unrepairable' || (FAILURES.includes(r.result) && (fails.get(k) ?? 0) + 1 >= policy.maxFailures);
    if (r.result === 'needs-rebuild' || (SPENT.includes(r.result) && !unrepairableNow && out.get(k)?.state !== 'vanished')) {
      const n = r.result === 'needs-rebuild' ? rebuildAfter : (spent.get(k) ?? 0) + 1; spent.set(k, n);
      if (n >= rebuildAfter) {
        out.set(k, { state: 'needs-rebuild', why: `repair lane: needs-rebuild — ${n} repair attempts failed on this head (rebuild on a new branch from main or close · ${r.why.split('\n')[0]!.slice(0, 160)})`, detail: r.why });
        continue;
      }
    }
    if (r.result === 'vanished') out.set(k, { state: 'vanished', why: `repair lane: content vanished — the PR's own diff is empty after a main merge (close recommended · ${r.why.split('\n')[0]!.slice(0, 160)})`, detail: r.why });
    if (r.result === 'rework' && r.cause === 'train-pretsc') {
      out.set(k, { state: 'rework', cause: r.cause, why: 'repair lane: the car failed its standalone typecheck', detail: r.why });
    } else if (r.result === 'rework' && (!policy.engineHash || r.engineHash === policy.engineHash)) out.set(k, { state: 'rework', why: `repair lane: semantic conflict — the author reworks (${r.why.split('\n')[0]!.slice(0, 160)})`, detail: r.why });
    if (FAILURES.includes(r.result)) {
      const n = (fails.get(k) ?? 0) + 1; fails.set(k, n);
      if (n >= policy.maxFailures && !out.has(k)) out.set(k, { state: 'unrepairable', why: `repair lane: unrepairable after ${n} failed repairs (${r.why.split('\n')[0]!.slice(0, 160)})`, detail: r.why });
    }
  }
  return out;
}
/** Current live exclusions keyed by PR and head, shared by the land graph and its decide cache. */
export function readExcludedRepairHeads(stateRoot: string, policy?: ReturnType<typeof loadRepairPolicy>): Map<string, RepairExclusion> {
  const rows = readRepairRows(stateRoot).filter(r => !r.synthetic);
  if (!rows.length) return new Map();
  const active = policy === undefined ? loadRepairPolicy() : policy;
  return active ? excludedHeads(rows, active) : new Map();
}

/** The land graph's read: open PR → why its CURRENT head is off the land line (no slot · no churn re-record). */
export function landExcluded(stateRoot: string, prs: readonly { number: number; head: string }[], policy?: ReturnType<typeof loadRepairPolicy>): Map<number, string> {
  return new Map([...landExcludedDetail(stateRoot, prs, policy)].map(([n, e]) => [n, e.why] as const));
}
/** landExcluded with the state and the deciding row's full why (LAND-AUTOFIX-ON-MERGE-CONFLICT routes rework heads by it). */
export function landExcludedDetail(stateRoot: string, prs: readonly { number: number; head: string }[], policy?: ReturnType<typeof loadRepairPolicy>): Map<number, RepairExclusion> {
  const out = new Map<number, RepairExclusion>();
  const ex = readExcludedRepairHeads(stateRoot, policy);
  for (const p of prs) { const e = ex.get(`${p.number}@${p.head}`); if (e) out.set(p.number, e); }
  return out;
}

import { isLedgerRefusal } from '../../land-graph/refusal-events.js';

export interface TargetPr { number: number; head: string; branch: string | null; draft?: boolean; crossRepo?: boolean; base?: string; createdAt?: string }
export interface LandRow { at: string; pr: number; head: string; event: string; action?: string; cls?: string; why?: string; result?: string; synthetic?: boolean; persist?: boolean; engineHash?: string }
export interface TriageRow { pr: number; head: string; cls: string; why: string }
/** ③ pre-sort class (cheap · `git merge-tree` without a worktree): a vanished · b mechanical (fast lane, no focused run) ·
 *  c semantic (straight to the writer's rework case — no repair slot) · d normal repair. */
export type TargetClass = 'vanished' | 'mechanical' | 'semantic' | 'normal';
export interface Target {
  pr: number; head: string; branch: string; refusals: number; behind: number | null; triage: boolean; why: string;
  /** release roster P0 cell names this PR · first in line. */
  p0?: boolean;
  /** when it started waiting (first churn row on this head · else PR creation) — the older first. */
  since?: string;
  cls?: TargetClass; clsWhy?: string;
}

export interface FleetClaimedPr {
  readonly pr: number;
  readonly head: string;
  readonly seat: string;
  readonly why: string;
}

const CHURN = ['stale-base-revert', 'merge-conflict', 'main-moved-overlap'];
/** ① who the lane repairs this tick (in order) and how many wait. ③ every waiting PR is pre-sorted first (`classify` · absent =
 *  all normal): vanished / semantic never take a repair slot · order = roster P0 → woken (event) → mechanical (fast) → the oldest
 *  wait → PR no. Active `LAND-REPAIR-<PR>` cell leases are skipped: `fleet-claimed <seat>` (the fleet's batch) · `hand-lease <seat>`
 *  (a hand holds the repair cell · LAND-REPAIR-HAND-POOL). */
export function selectTargets(o: {
  prs: readonly TargetPr[]; landRows: readonly LandRow[]; triage: readonly TriageRow[]; repairRows: readonly RepairRow[];
  behind: (head: string) => number | null; policy: RepairPolicy; nowMs: number;
  p0?: ReadonlySet<number>; classify?: (t: Target) => { cls: TargetClass; why: string };
  /** ④ PR·heads the event entrance woke the lane for (`pr@head`) — right after roster P0. */
  woken?: ReadonlySet<string>;
  freshness?: ReadonlySet<string>;
  /** Explicit audit requests remain eligible after their original refusal ages out. */
  requested?: ReadonlySet<string>;
  preRebase?: { pending: ReadonlyMap<number, { source: number; file: string }>; cap: number };
  /** Explicit active `LAND-REPAIR-<PR>` claims, or resolved automatically when `stateRoot`/`leasePath` is provided. */
  claimedPrs?: ReadonlyMap<number, Pick<RepairCellClaim, 'seat'>>;
  stateRoot?: string;
  leasePath?: string;
  leaseSilenceMin?: number;
  batch?: FleetBatchLiveness;
  onLeaseReadIssue?: (line: string) => void;
}): {
  targets: Target[]; waiting: number; vanished: Target[]; semantic: Target[];
  byClass: Record<TargetClass, number>;
  fleetClaimed: FleetClaimedPr[];
  leaseReadNote?: string;
} {
  let claimed = o.claimedPrs;
  let leaseReadNote: string | undefined;
  if (!claimed && (o.stateRoot !== undefined || o.leasePath !== undefined)) {
    const read = readRepairCellClaims({
      ...(o.stateRoot !== undefined ? { stateRoot: o.stateRoot } : {}),
      ...(o.leasePath !== undefined ? { leasePath: o.leasePath } : {}),
      nowMs: o.nowMs,
      ...(o.leaseSilenceMin !== undefined ? { silenceMin: o.leaseSilenceMin } : {}),
      ...(o.batch ? { batch: o.batch } : {}),
      ...(o.onLeaseReadIssue ? { warn: o.onLeaseReadIssue } : {}),
    });
    claimed = new Map([...[...clashesUnderWay(o.stateRoot, o.nowMs)].map(pr => [pr, { seat: 'clash-line' }] as const), ...read.claims, ...fleetRepairs(o.stateRoot, o.nowMs)]);
    leaseReadNote = read.error;
  }
  const since = o.nowMs - o.policy.windowH * 3_600_000;
  const ex = excludedHeads(o.repairRows, o.policy);
  // a repaired head was replaced by the push · an up-to-date head may fall behind again later (not remembered)
  const done = new Set(o.repairRows.filter(r => r.result === 'repaired').map(r => `${r.pr}@${r.head}`));
  // A main merge cannot fix a ratchet refusal on this exact head. A new head may be considered again.
  const ratchetRefused = new Set(o.landRows.filter(r => !r.synthetic && isLedgerRefusal(r) && r.cls === 'ratchet-preflight' && !/STOP preflight rc=2\b/.test(r.why ?? '')).map(r => `${r.pr}@${r.head}`));
  // A main merge cannot change the author's diff. Leave the head with the land incident
  // until the guard is re-judged (including a body-only correction) or a new head arrives.
  // Do not write a rework row: it would block that same-head re-judgment.
  const ownReverts = ownRevertHeads(o.landRows, o.nowMs);
  const all: Target[] = [];
  const fleetClaimed: FleetClaimedPr[] = [];
  const selectedPrs = new Set<number>();
  for (const p of o.prs) {
    // only PRs onto main: a stacked / release-branch PR must never get a main merge pushed into it
    if (!p.branch || p.crossRepo || (p.base !== undefined && p.base !== 'main')) continue;
    // REPAIR-LANE-SKIP-DRAFTS (12-07 18:5x KST · Claude OP P0): a draft never lands (the land graph skips it), yet the oldest-wait order
    // put old ≥ stale_behind drafts first — 12-07 00–09Z the lane repaired 77 heads, 3 landed; of 75 traced, 39 were drafts the land
    // graph then skipped. A draft takes no repair slot; marked ready, it is refused for churn and comes back here on that head.
    if (p.draft) continue;
    const k = `${p.number}@${p.head}`;
    if (ownReverts.has(k) || ex.has(k) || done.has(k) || ratchetRefused.has(k)) continue; // ratchetRefused: a main merge cannot fix a ratchet refusal on this exact head (supersedes-side fix, #41423)
    const churnRows = [
      ...refusalEvents(o.landRows, [], since, o.nowMs + 1).filter(r => r.pr === p.number && r.head === p.head && !!r.cls && CHURN.includes(r.cls)),
      ...o.landRows.filter(r => !r.synthetic && !r.persist && r.pr === p.number && r.head === p.head && Date.parse(r.at) >= since && Date.parse(r.at) <= o.nowMs && r.event === 'smart-merge' && r.result === 'semantic-conflict'),
    ];
    const refusals = churnRows.length;
    // a class with its own threshold (refusals_min_by_class) is met on its own rows · else the total against refusals_min
    const byCls = churnRows.reduce<Record<string, number>>((m, r) => { const c = r.event === 'smart-merge' ? 'semantic-conflict' : r.cls!; m[c] = (m[c] ?? 0) + 1; return m; }, {});
    const clsMet = Object.entries(byCls).find(([c, n]) => o.policy.refusalsMinByClass[c] !== undefined && n >= o.policy.refusalsMinByClass[c]!);
    const refusedEnough = refusals >= o.policy.refusalsMin || !!clsMet;
    const triage = o.triage.some(t => t.pr === p.number && t.head === p.head && t.cls === 'incident' && /merge-conflict|stale-base|conflict/i.test(t.why));
    const behind = refusedEnough || triage ? null : o.behind(p.head);
    const stale = behind !== null && behind >= o.policy.staleBehind;
    const freshness = o.freshness?.has(k);
    const pre = o.preRebase?.pending.get(p.number);
    if (!pre && !refusedEnough && !triage && !stale && !freshness && !o.requested?.has(k)) continue;
    if (selectedPrs.has(p.number)) continue;
    selectedPrs.add(p.number);
    const activeClaim = claimed?.get(p.number);
    if (activeClaim) {
      // LAND-REPAIR-HAND-POOL — a hand holding LAND-REPAIR-<pr> writes the PR: the lane yields with `hand-lease <seat>`.
      fleetClaimed.push({ pr: p.number, head: p.head, seat: activeClaim.seat, why: repairLeaseWhy(activeClaim.seat, loadRepairYieldPolicy()) });
      continue;
    }
    const why = [pre ? `Merge origin/main after #${pre.source} (${pre.file})` : '', o.requested?.has(k) ? 'landing audit request' : '', freshness ? 'train freshness diversion' : '', refusals >= o.policy.refusalsMin ? `refused ${refusals}× in ${o.policy.windowH}h` : clsMet ? `${clsMet[0]} ${clsMet[1]}× in ${o.policy.windowH}h` : '', triage ? 'triage class c' : '', stale ? `${behind} behind main` : ''].filter(Boolean).join(' · ');
    const historical = o.landRows.filter(r => r.pr === p.number && r.head === p.head).slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const first = [
      ...refusalEvents(historical, [], Number.NEGATIVE_INFINITY, o.nowMs + 1).filter(r => !!r.cls && CHURN.includes(r.cls)),
      ...historical.filter(r => !r.synthetic && !r.persist && Date.parse(r.at) <= o.nowMs && r.event === 'smart-merge' && r.result === 'semantic-conflict'),
    ].map(r => r.at).sort()[0];
    const waitedSince = first ?? p.createdAt;
    all.push({ pr: p.number, head: p.head, branch: p.branch, refusals, behind, triage, why, ...(o.p0?.has(p.number) ? { p0: true } : {}), ...(waitedSince ? { since: waitedSince } : {}) });
  }
  const byClass: Record<TargetClass, number> = { vanished: 0, mechanical: 0, semantic: 0, normal: 0 };
  for (const t of all) {
    let c: { cls: TargetClass; why: string } = { cls: 'normal', why: 'not classified' };
    try { if (o.classify) c = o.classify(t); } catch (e) { c = { cls: 'normal', why: `classify threw: ${String(e).slice(0, 120)}` }; }
    t.cls = c.cls; t.clsWhy = c.why; byClass[c.cls]++;
  }
  const rank = (t: Target) => (t.cls === 'mechanical' ? 0 : 1);
  const ms = (t: Target) => (t.since && Number.isFinite(Date.parse(t.since)) ? Date.parse(t.since) : Number.MAX_SAFE_INTEGER);
  // Rotate transient heads behind untried peers within the same priority class.
  const tried = new Map(o.repairRows.filter(r => r.preRebase && r.result === 'transient')
    .map(r => [r.pr, Date.parse(r.at)]));
  const order = (t: Target) => o.preRebase?.pending.has(t.pr) ? tried.get(t.pr) ?? 0 : 0;
  const repairable = all.filter(t => t.cls === 'mechanical' || t.cls === 'normal')
    .sort((a, b) => Number(!!b.p0) - Number(!!a.p0)
      || Number(!!o.woken?.has(`${b.pr}@${b.head}`)) - Number(!!o.woken?.has(`${a.pr}@${a.head}`))
      || order(a) - order(b) || rank(a) - rank(b) || ms(a) - ms(b) || a.pr - b.pr);
  let slots = o.preRebase?.cap ?? 0;
  const admitted = repairable.filter(t => !o.preRebase?.pending.has(t.pr) || slots-- > 0);
  return { targets: admitted.slice(0, o.policy.perTickMax), waiting: repairable.length, byClass,
    vanished: all.filter(t => t.cls === 'vanished'), semantic: all.filter(t => t.cls === 'semantic'),
    fleetClaimed,
    ...(leaseReadNote ? { leaseReadNote } : {}) };
}

/** ③ The cheap pre-sort of one target: `git merge-tree --write-tree` (no worktree · no checkout) of main and the head.
 *  clean ⊕ the result equals main ignoring whitespace → vanished (a · e.g. #40922) · clean → mechanical (b) · every conflicted
 *  path is policy-settled (take_main · main_deletion_wins · main_wins_keys · keyed-list registry_files when not already semantic
 *  under the current engineHash) → mechanical (b) · the land graph's smart-merge already said semantic on this head under the
 *  current engineHash and a conflicted path is outside the policy → semantic (c) · more left than the LLM step may read →
 *  semantic (c) · else normal (d). */
export function classifyTarget(git: GitRun, o: { head: string; main: string; policy: RepairPolicy; semanticOnHead: boolean; semanticEngineHash?: string | null;
  /** CONFLICTS-GO-TO-FLEET: the LLM step's bounds · absent = not checked. */
  llmCap?: LlmCap }): { cls: TargetClass; why: string } {
  // Axis 2: invalidate stale semanticOnHead cache when policy/registry-merge engineHash moved forward.
  const effectiveSemantic = o.semanticOnHead && (
    o.semanticEngineHash === undefined || !o.policy.engineHash || o.semanticEngineHash === o.policy.engineHash
  );
  if (effectiveSemantic) {
    const base = git(['merge-base', o.head, o.main]);
    if (base.status === 0 && base.stdout.trim()) {
      const check = checkConcurrentDefinitions(git, base.stdout.trim(), o.head, o.main);
      if (check.ok && check.conflicts.length) {
        return { cls: 'semantic', why: concurrentDefinitionCard(check.conflicts) };
      }
    }
  }
  const mt = git(['-c', 'merge.conflictStyle=diff3', 'merge-tree', '--write-tree', '--name-only', '--no-messages', o.main, o.head]);
  if (mt.status !== 0 && mt.status !== 1) return { cls: 'normal', why: `merge-tree rc ${mt.status}: ${mt.stderr.trim().slice(0, 120)}` };
  const [tree = '', ...rest] = mt.stdout.split('\n');
  if (!/^[0-9a-f]{40,64}$/.test(tree.trim())) return { cls: 'normal', why: 'merge-tree printed no tree' };
  if (mt.status === 0) {
    const d = git(['diff', '--quiet', '-w', '--ignore-blank-lines', o.main, tree.trim()]);
    if (d.status === 0) return { cls: 'vanished', why: 'main merge leaves no own diff (whitespace-only or already on main)' };
    return { cls: 'mechanical', why: 'clean main merge' };
  }
  const files = [...new Set(rest.map(l => l.trim()).filter(Boolean))];
  // Axis 1: keyed-list registry files (`registry_files.paths` + `list_keys`) are settled by registry-merge unless the current
  // engineHash already proved a same-key semantic clash on this exact head.
  const regPaths = o.policy.registryPaths ?? [];
  const hasListKeys = (o.policy.registryListKeys?.length ?? 0) > 0;
  const registrySettled = (f: string) => !effectiveSemantic && hasListKeys && regPaths.includes(f);
  const settled = (f: string) => matchesAny(f, o.policy.takeMain) || matchesAny(f, o.policy.mainDeletionWins) || f in o.policy.mainWinsKeys || registrySettled(f);
  const open = files.filter(f => !settled(f));
  if (!open.length) return { cls: 'mechanical', why: `policy-settled conflicts only: ${files.slice(0, 4).join(', ')}` };
  if (effectiveSemantic) return { cls: 'semantic', why: `smart-merge said semantic on this head · open: ${open.slice(0, 4).join(', ')}` };
  // CONFLICTS-GO-TO-FLEET: hunks past the LLM step's bounds end as a rework case whatever the lane does, so they skip its slot. Rerere is not read here.
  if (o.llmCap) {
    const left = open.flatMap(path => {
      const r = git(['show', `${tree.trim()}:${path}`]);
      const hunks = r.status === 0 ? resolveFileStructurally(path, r.stdout)?.left ?? [] : [];
      return hunks.length ? [{ path, text: '', hunks }] : [];
    });
    const over = llmCapExceeded(left, o.llmCap);
    if (over) return { cls: 'semantic', why: `own-file hunks left: ${left.map(f => f.path).join(', ')} · ${over}` };
  }
  return { cls: 'normal', why: `conflicts the ladder decides: ${open.slice(0, 4).join(', ')}` };
}

// ── board · «수리 레인 대기 N · 오늘 수리 N · 수리 불가 N» ──────────────────────────────────────────────────────────

export interface RepairBoard {
  preRebase?: { samples: number; p50Minutes: number | null };
  at: string; waiting: number; repairedToday: number; unrepairable: number; rework: number;
  /** open PRs whose head the lane found content-vanished (close recommended to the writer). */
  vanished?: number;
  /** ⑦ open PRs whose head the lane gave up on (needs-rebuild · rebuild on a new branch or close). */
  needsRebuild?: number;
  /** PRs skipped this tick because an active fleet-batch nexus lease holds `LAND-REPAIR-<PR>`. */
  fleetClaimed?: readonly FleetClaimedPr[];
  /** Fail-open observation when the nexus cell-writer lease ledger could not be read cleanly. */
  leaseNote?: string;
  /** ⑤ downstream: repaired heads still open (waiting for a land slot) · the land slot cap in force (null = unknown). */
  landWait?: { repairedWaiting: number; landCap: number | null };
}
export const repairBoardPath = (stateRoot: string): string => join(stateRoot, 'land-graph', 'repair-lane.json');
export function boardOf(
  rows: readonly RepairRow[],
  openHeads: ReadonlyMap<number, string>,
  waiting: number,
  policy: Pick<RepairPolicy, 'maxFailures' | 'needsRebuildAfter'>,
  now: Date,
  extra?: { readonly fleetClaimed?: readonly FleetClaimedPr[]; readonly leaseNote?: string },
): RepairBoard {
  const day = now.toISOString().slice(0, 10);
  const ex = excludedHeads(rows, policy);
  let unrepairable = 0; let rework = 0; let vanished = 0; let needsRebuild = 0;
  for (const [pr, head] of openHeads) { const e = ex.get(`${pr}@${head}`); if (e?.state === 'unrepairable') unrepairable++; else if (e?.state === 'rework') rework++; else if (e?.state === 'vanished') vanished++; else if (e?.state === 'needs-rebuild') needsRebuild++; }
  return {
    at: now.toISOString(),
    waiting,
    repairedToday: rows.filter(r => r.result === 'repaired' && r.at.startsWith(day)).length,
    unrepairable,
    rework,
    ...(vanished ? { vanished } : {}),
    ...(needsRebuild ? { needsRebuild } : {}),
    ...(extra?.fleetClaimed?.length ? { fleetClaimed: extra.fleetClaimed } : {}),
    ...(extra?.leaseNote ? { leaseNote: extra.leaseNote } : {}),
  };
}
/** ⑤ repaired heads still open = the lane's output waiting for a land slot (the next bottleneck after the lane). */
export function repairedWaiting(rows: readonly RepairRow[], openHeads: ReadonlyMap<number, string>): number {
  const fresh = new Set(rows.filter(r => r.result === 'repaired' && r.newHead).map(r => `${r.pr}@${r.newHead}`));
  let n = 0;
  for (const [pr, head] of openHeads) if (fresh.has(`${pr}@${head}`)) n++;
  return n;
}
export function writeRepairBoard(stateRoot: string, b: RepairBoard): void {
  mkdirSync(dirname(repairBoardPath(stateRoot)), { recursive: true });
  const tmp = `${repairBoardPath(stateRoot)}.${process.pid}.tmp`; // atomic: the situation writer reads it concurrently
  writeFileSync(tmp, JSON.stringify(b)); renameSync(tmp, repairBoardPath(stateRoot));
}
export function readRepairBoard(stateRoot: string): RepairBoard | null {
  try { const b = JSON.parse(readFileSync(repairBoardPath(stateRoot), 'utf8')) as RepairBoard; return typeof b?.waiting === 'number' ? b : null; } catch { return null; }
}
export const repairLaneLine = (b: RepairBoard | null | undefined): string =>
  b ? `수리 레인 대기 ${b.waiting} · 오늘 수리 ${b.repairedToday} · 수리 불가 ${b.unrepairable}${b.rework ? ` · 재작업 ${b.rework}` : ''}${b.vanished ? ` · 내용 소멸 ${b.vanished}` : ''}${b.needsRebuild ? ` · 재구성 대기 ${b.needsRebuild}` : ''}${b.fleetClaimed?.length ? ` · 함대 임대 ${b.fleetClaimed.length}` : ''}${b.landWait ? ` · 수리됨 → 착지 대기 ${b.landWait.repairedWaiting} · land slot cap ${b.landWait.landCap ?? '?'}` : ''}` : '';

/** ④ The event entrance: the land graph writes the newest churn refusal here (one rewrite per new PR·head — a re-recorded row of
 *  the same head never rewrites it) · the landing-repair trigger (condition state-changed) fires on it · the run puts it first. */
export const repairWakePath = (stateRoot: string): string => join(stateRoot, 'land-graph', 'repair-wake.json');
export interface RepairWakeEntry { pr: number; head: string; at: string; freshness?: true; requested?: true }
export interface RepairWake { at: string; prs: RepairWakeEntry[] }
export function readRepairWake(stateRoot: string): RepairWake | null {
  try {
    const w = JSON.parse(readFileSync(repairWakePath(stateRoot), 'utf8')) as Partial<RepairWake> | null;
    if (!w || typeof w !== 'object' || Array.isArray(w) || typeof w.at !== 'string' || !Array.isArray(w.prs)) return null;
    const prs = w.prs.filter((x): x is RepairWakeEntry =>
      !!x && typeof x === 'object' && Number.isSafeInteger(x.pr) && x.pr > 0 && typeof x.head === 'string' && x.head.length > 0 && typeof x.at === 'string');
    return { at: w.at, prs };
  } catch { return null; }
}
/** Record one churn event · true = written (a new PR·head) · false = already there (dedupe) · keeps the newest `keep` entries. */
export function noteRepairWake(stateRoot: string, ev: RepairWakeEntry, keep = 50): boolean {
  const cur = readRepairWake(stateRoot)?.prs ?? [];
  const old = cur.find(x => x.pr === ev.pr && x.head === ev.head);
  if (old && (!ev.freshness || old.freshness) && (!ev.requested || (old.requested && old.at === ev.at))) return false;
  const entry = { ...old, ...ev };
  const next: RepairWake = { at: ev.at, prs: [...cur.filter(x => x.pr !== ev.pr), entry].slice(-keep) };
  mkdirSync(dirname(repairWakePath(stateRoot)), { recursive: true });
  const tmp = `${repairWakePath(stateRoot)}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(next)); renameSync(tmp, repairWakePath(stateRoot));
  return true;
}

// ── ② focused tests on a remote host (never the HQ host) ─────────────────────────────────────────────────────────────

export type RemoteFocusedRun = (host: string, worktree: string, head: string, files: readonly string[]) =>
  { kind: 'ran'; ok: boolean; out: string } | { kind: 'busy' | 'infra'; why: string };
/** The focused tests on the first host that runs them (busy / infra → the next host) · none ran → transient (the next tick tries
 *  again · nothing pushed · not a failed repair) · an empty host list (none under the guardian headroom) → transient too. */
export function remoteFocused(hosts: readonly string[], run: RemoteFocusedRun): Focused {
  return (wt, files, head) => {
    const tried: string[] = [];
    for (const h of hosts) {
      let r: ReturnType<RemoteFocusedRun>;
      try { r = run(h, wt, head, files); } catch (e) { r = { kind: 'infra', why: String(e) }; }
      if (r.kind === 'ran') return { ok: r.ok, why: r.out.slice(-600), host: h };
      tried.push(`${h} ${r.kind} ${r.why.slice(0, 80)}`);
    }
    return { ok: false, transient: true, why: hosts.length ? `no remote host ran the focused tests (${tried.join(' · ')})` : 'no remote host under the guardian headroom' };
  };
}
type HandTarget = Pick<Target, 'pr' | 'head' | 'branch'>;
/** `head` = the head cannot be read or moved, so no other host helps now. */
export type HandGiven = { ok: true; main: string } | { ok: false; detail: string; head?: boolean };
export interface RepairHand {
  /** The host's own eln knows a handed head. */
  on(host: string): boolean;
  give(host: string, t: HandTarget): HandGiven;
  take(host: string, t: HandTarget, newHead: string, main: string): { ok: true } | { ok: false; detail: string };
}
/** One tick owns the available test-run slots. Lease until SSH finishes, even when
 * workers finish out of order. Retire a lost host for this tick and retry the
 * original PR/head on the next free slot. The child's plain push guards retries. */
export function repairPlacement(hosts: readonly string[], remote: {
  capacity(host: string): number;
  dir: string;
  seat: string;
  run(argv: string[]): Promise<{ status: number | null; stdout: string }>;
  /** A spot has no GitHub login and its copy of the repository holds an old main only, so HQ gives it the head and main and pushes what it made. */
  hand?: RepairHand;
}) {
  const { capacity, dir, seat, run, hand } = remote;
  const room = [...new Set(hosts)].map(host => ({ host, free: capacity(host) })).filter(h => h.free > 0);
  const parallel = room.reduce((sum, h) => sum + h.free, 0);
  const waiting: Array<() => void> = [];
  async function repair(t: Pick<Target, 'pr' | 'head' | 'branch' | 'cls'>): Promise<RepairOutcome> {
    const transient = (why: string): RepairOutcome => ({ pr: t.pr, head: t.head, result: 'transient', why });
    const lost: string[] = [], why: string[] = [];
    let unread: { host: string; res: RepairOutcome } | undefined;
    while (room.length) {
      if (unread && room.every(h => h.host === unread!.host)) return unread.res;
      const slot = room.find(h => h.free > 0 && h.host !== unread?.host);
      if (!slot) { await new Promise<void>(resolve => waiting.push(resolve)); continue; }
      slot.free--;
      const { host } = slot;
      try {
        const given = hand?.on(host) ? hand.give(host, t) : null;
        if (given && !given.ok && given.head) return transient(given.detail);
        if (given && !given.ok) throw new Error(given.detail);
        const handed = given?.ok === true;
        const argv = remoteRepairArgv(host, dir, seat, ['land', 'repair', 'one', String(t.pr), '--head', t.head,
          '--branch', t.branch, '--class', t.cls ?? 'normal', '--hosts', '-', '--here', ...(given?.ok ? ['--handed', given.main] : [])], 10);
        const out = await run(argv);
        if (out.status === 0) {
          const res = JSON.parse(out.stdout.trim().split('\n').at(-1) ?? '') as RepairOutcome;
          if (res?.pr !== t.pr || res.head !== t.head || typeof res.why !== 'string' ||
            !['repaired', 'up-to-date', 'rework', 'red', 'failed', 'transient'].includes(res.result) ||
            (res.result === 'repaired' && (!res.receipt || !/^[a-f0-9]{40}$/i.test(res.newHead ?? '')))) {
            return transient(`invalid remote repair receipt @${host}`);
          }
          if (handed && res.unread) {
            // One more host, once. When that one cannot read it either, the row counts as a failure, so the head is not tried for ever.
            if (unread) return { ...res, result: 'failed', why: `${res.why} · handed over by HQ · @${unread.host} and @${host}` };
            unread = { host, res: { ...res, why: `${res.why} · handed over by HQ · @${host}` } };
            continue;
          }
          if (given?.ok && res.result === 'repaired') {
            const took = hand!.take(host, t, res.newHead!, given.main);
            if (!took.ok) return transient(`${took.detail} · @${host}`);
          }
          return { ...res, why: `${res.why}${handed ? ' · handed over by HQ' : ''} · @${host}${lost.length ? ' after losing ' + lost.join(', ') : ''}` };
        }
      } catch (e) { why.push(`${host}: ${String(e).slice(0, 160)}`); /* SSH failed, its final outcome line was lost, or the head did not arrive */ }
      finally {
        slot.free++;
        waiting.splice(0).forEach(wake => wake()); // all of them: the one at the front may not want this host
      }
      lost.push(host);
      const index = room.indexOf(slot);
      if (index >= 0) room.splice(index, 1);
      if (!room.length) waiting.splice(0).forEach(wake => wake());
    }
    return transient(`no remote repair room${lost.length ? ' after losing ' + lost.join(', ') : ''}${why.length ? ` (${why.join(' · ')})` : ''}`);
  }
  return { parallel, repair };
}
/** The ssh argv that runs one repair on `host` in its checkout (`dir` · `~`-relative) — the child prints one RepairOutcome line. */
export function remoteRepairArgv(host: string, dir: string, seat: string, args: readonly string[], connectTimeoutSec: number): string[] {
  const q = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`;
  const cmd = `cd ${q(repairCheckout.sent(dir).start)} && ELANOUS_TRACK=${q(seat)} elanous ${args.map(q).join(' ')}`;
  return ['ssh', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${connectTimeoutSec}`, host, `zsh -lc ${q(cmd)}`];
}
/** Rotate the host order per repair so the parallel repairs of a tick spread over the hosts (the i-th repair starts at host i). */
export const hostOrderFor = (hosts: readonly string[], i: number): string[] =>
  hosts.length ? [...hosts.slice(i % hosts.length), ...hosts.slice(0, i % hosts.length)] : [];

/** Run `fn` over `items` with at most `n` at once · results in input order. */
export async function inParallel<T, R>(items: readonly T[], n: number, fn: (x: T, i: number) => R | Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length); let next = 0;
  const worker = async () => { for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]!, i); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  return out;
}
