// PR-TRIAGE-FLEET-ORGAN (CEO 12-10 08:0x «PR 트리아지도 연합 함대» · P1 · owner TC): the fleet step of the PR triage organ
// (graphs/triggers/pr-triage.yaml run node · `eln land triage run`). Converts the 12-09 one-off scripts (seat-state OP evidence
// 20261209/pr-triage-federation: classify.py · facts-remote.py · J01–J03 agy judges) into this kit — no ops script survives.
//
// S: 12-09 night one manual pass closed 173 open PRs; its «same cell = duplicate» class closed 16 distinct PRs (reopened). The
//    standing triage (triageRows) never sees non-draft PRs (class land), has no «already in main» fact, and leaves its
//    close-candidates to nobody. C: git facts (merge onto main changes nothing · same patch-id as a main commit · same patch-id as
//    another open PR) need a full clone and ~1 merge-tree per PR — too heavy for the HQ host; the grey zone needs judgement.
// Q: who closes what is provably redundant, and who judges the rest, every day without a person? A: this step —
//    1. facts on a routed host (kit/host-exec · route purpose from policy · never the HQ host): fleetFactsCommand → parseFleetFacts
//    2. fleetTriageRows: in-main (close) · dup-patch (same patch-id as a better open PR · close) · judge (grey zone) · none.
//       Duplicate = same patch-id ONLY (the 12-09 false-positive class «same cell» is never duplicate evidence here; same cell ⊕
//       file overlap stays the standing triage's dup rule with its own guards).
//    3. applyFleet: closes (reversible · comment names `gh pr reopen`) ⊕ judge batches dispatched as read-only agy missions ⊕
//       finished verdicts collected on the next run and applied only if the head is unchanged and the PR still unprotected.
// Numbers = graphs/policies/pr-aging.yaml `triage.fleet:`; this file holds none.
//
// 세 얼굴: 관측 = <stateRoot>/land-graph/pr-triage-fleet.json (last run · rows · judge book) ⊕ pr-triage.jsonl rows phase «fleet» /
// 판단 근거 = git facts of the head (merge-tree tree id · patch-id) ⊕ the hq-lane queue ⊕ land ledger ⊕ receipts ⊕ board cell
// movement ⊕ an agy verdict per PR with its evidence / 수복과 인계 = every close is reopenable and says how · protections (queue ·
// train · stack · keep/hold · GREEN · non-agent branch/author · cell moved · fresh head) are never overridden · no facts host →
// no closes this run (never a local heavy git run).
import { parse } from 'yaml';
import { checkoutScript } from '../host-readiness/index.js';

export interface FleetTriagePolicy {
  readonly routePurpose: string; readonly retryMinutes: number; readonly mainPatchIdDays: number;
  readonly agentBranchPrefixes: readonly string[]; readonly agentAuthors: readonly string[];
  readonly protectTouchedHours: number; readonly protectCellMovedHours: number; readonly ridingTrainHours: number;
  readonly judgeIdleHours: number; readonly closePerRun: number;
  /** pause between two closes · words of a title or label that leave the PR to a person */
  readonly closeGapMs: number; readonly personWords: readonly string[];
  readonly everyHours: number; readonly openPrsOver: number; readonly burstCooldownHours: number;
  /** maximum wait for one overlap decision (triage.fleet.decision_timeout_ms) */
  readonly decisionTimeoutMs: number;
  readonly judge: { readonly agent: string; readonly batchSize: number; readonly parallel: number; readonly maxAgeHours: number; readonly rejudgeAfterHours: number };
}

/** Parse `triage.fleet:` of graphs/policies/pr-aging.yaml. Missing / invalid → throws (never defaulted). */
export function parseFleetTriagePolicy(text: string): FleetTriagePolicy & {
  readonly runBudgetMs: number; readonly factsTimeoutMs: number;
} {
  const f = ((parse(text) as Record<string, Record<string, unknown>> | null)?.triage as Record<string, unknown> | undefined)?.fleet as Record<string, unknown> | undefined;
  if (!f || typeof f !== 'object') throw new Error('pr-triage fleet policy: invalid triage.fleet');
  const j = f.judge as Record<string, unknown> | undefined;
  if (!j || typeof j !== 'object') throw new Error('pr-triage fleet policy: invalid triage.fleet.judge');
  const num = (o: Record<string, unknown>, at: string, k: string, min = 0): number => {
    const n = o[k];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min) throw new Error(`pr-triage fleet policy: invalid ${at}${k}`);
    return n;
  };
  const str = (o: Record<string, unknown>, at: string, k: string): string => {
    const s = o[k];
    if (typeof s !== 'string' || !s) throw new Error(`pr-triage fleet policy: invalid ${at}${k}`);
    return s;
  };
  const names = (k: string): string[] => {
    const a = f[k];
    if (!Array.isArray(a) || !a.length || !a.every(x => typeof x === 'string' && x)) throw new Error(`pr-triage fleet policy: invalid triage.fleet.${k}`);
    return a as string[];
  };
  const at = 'triage.fleet.'; const aj = 'triage.fleet.judge.';
  return {
    runBudgetMs: num(f, at, 'run_budget_ms', 1), factsTimeoutMs: num(f, at, 'facts_timeout_ms', 1), decisionTimeoutMs: num(f, at, 'decision_timeout_ms', 1),
    routePurpose: str(f, at, 'route_purpose'), retryMinutes: Math.max(1, Math.min(num(f, at, 'retry_minutes'), num(f, at, 'every_hours', 1) * 60)), mainPatchIdDays: num(f, at, 'main_patch_id_days', 1),
    agentBranchPrefixes: names('agent_branch_prefixes'), agentAuthors: names('agent_authors'),
    protectTouchedHours: num(f, at, 'protect_touched_hours'), protectCellMovedHours: num(f, at, 'protect_cell_moved_hours'),
    ridingTrainHours: num(f, at, 'riding_train_hours'), judgeIdleHours: num(f, at, 'judge_idle_hours', 1), closePerRun: num(f, at, 'close_per_run'),
    closeGapMs: num(f, at, 'close_gap_ms'), personWords: names('person_words'),
    everyHours: num(f, at, 'every_hours', 1), openPrsOver: num(f, at, 'open_prs_over'), burstCooldownHours: num(f, at, 'burst_cooldown_hours'),
    judge: {
      agent: str(j, aj, 'agent'), batchSize: num(j, aj, 'batch_size', 1), parallel: num(j, aj, 'parallel'),
      maxAgeHours: num(j, aj, 'max_age_hours', 1), rejudgeAfterHours: num(j, aj, 'rejudge_after_hours', 1),
    },
  };
}

/** Due when the last fleet step is older than every_hours, or the open set is over open_prs_over and the burst cooldown passed. */
export function fleetDue(lastAtMs: number | null, open: number, pol: FleetTriagePolicy, nowMs: number): { due: boolean; why: string } {
  const h = lastAtMs === null ? Infinity : (nowMs - lastAtMs) / 3_600_000;
  if (h >= pol.everyHours) return { due: true, why: lastAtMs === null ? 'first fleet step' : `last fleet step ${Math.floor(h)}h ago ≥ ${pol.everyHours}h` };
  if (open > pol.openPrsOver && h >= pol.burstCooldownHours) return { due: true, why: `open PRs ${open} > ${pol.openPrsOver} · last step ${h.toFixed(1)}h ago` };
  return { due: false, why: `last fleet step ${h.toFixed(1)}h ago · open ${open}` };
}

// ── git facts (run on a routed host) ────────────────────────────────────────────────────────────────────────────────
export interface FleetFacts {
  readonly pr: number; readonly head: string; readonly mergeBase: string; readonly nfiles: number; readonly patchId: string;
  /** same patch-id as a main commit of the last main_patch_id_days */
  readonly patchIdInMain: boolean;
  /** merge onto main conflict-free and the merged tree equals main's tree (the change is already there) */
  readonly inMain: boolean;
  readonly conflict: boolean;
  /** The head conflicts with main, yet every line it adds stands in main and every line it removes is gone: the work landed another way. */
  readonly linesInMain?: boolean;
  /** For a change that is in main: `file: commit #PR`, the last commit of main that touched each changed file. */
  readonly landedBy?: readonly string[];
  readonly landed?: string;
}

// Run once on the routed fleet checkout. Bind registrations to the world, and
// consider only a single newly added scenario, never a reference in a test.
const cleanupIndex = String.raw`
git log --first-parent --format=%s "$M" | sed -nE 's/^.*\(([A-Z][A-Z0-9_-]+)\) \(#[0-9]+\)$/\1/p' | sort -u > "$P.cells"
git grep -E '^ *- id: ' "$M" -- src/ux-sim/worlds/packs | awk -F/ '{split($NF,a,"id: "); print $5 "/" a[2]}' > "$P.scenes"
cleanup() {
  if [ -n "$2" ] && grep -Fxq "$2" "$P.cells"; then echo "cell $2"; return; fi
  scene=$(git diff -U0 "$mb" "$h" -- src/ux-sim/worlds/packs | awk '
    /^\+\+\+ b\// {split($2,a,"/"); world=a[6]}
    /^\+ *- id: [A-Za-z0-9_-]+$/ && world {print world "/" $NF}')
  if [[ "$scene" =~ ^[A-Za-z0-9_-]+/[A-Za-z0-9_-]+$ ]] && grep -Fxq "$scene" "$P.scenes"; then echo "scene $scene"; fi
}
export -f cleanup
`;

// A conflicting head is in main when each file it changes holds every line it adds (as often as the head does) and none it removes. A
// file git shows no lines for (binary, mode, empty) proves nothing. TRIAGE-CLOSES-WHAT-IS-ON-MAIN: #51690, #50750 and ten more.
const inMainFacts = String.raw`
mode_of() { git ls-tree "$1" -- "$2" | cut -d' ' -f1; }
lines_in_main() {
  [ "$(git diff --name-only --no-renames "$2" "$1" | wc -l)" -gt 0 ] || return 1
  while IFS= read -r file; do
    mode=$(mode_of "$1" "$file"); [ "$mode" = "$(mode_of "$2" "$file")" ] || [ "$mode" = "$(mode_of "$M" "$file")" ] || return 1
    awk 'k==1 { if (/^@@/) body=1; else if (body && /^[+]/) { if (substr($0,2) ~ /[^[:space:]]/) add[substr($0,2)]=1 } else if (body && /^-/) { if (substr($0,2) ~ /[^[:space:]]/) gone[substr($0,2)]=1 } next }
      k==2 { head[$0]++; next } { main[$0]++ }
      END { n=0; for (l in add) { n++; if (main[l]+0 < head[l]+0) exit 1 } for (l in gone) { n++; if (main[l]+0 > head[l]+0) exit 1 } if (!n) exit 1 }'       k=1 <(git diff -U0 --no-renames "$2" "$1" -- "$file") k=2 <(git show "$1:$file" 2>/dev/null) k=3 <(git show "$M:$file" 2>/dev/null) || return 1
  done < <(git diff --name-only --no-renames "$2" "$1")
}
landed_by() {
  git diff --name-only --no-renames "$2" "$1" | { n=0; while IFS= read -r file; do n=$((n+1)); [ "$n" -le 60 ] || continue
    printf '%s: %s|' "$file" "$(git log -1 --format='%h %s' "$M" -- "$file" | sed -E -e 's/^([0-9a-f]+) .*[(](#[0-9]+)[)]$/\1 \2/' -e t -e 's/^([0-9a-f]+) .*/\1/')"
  done; [ "$n" -le 60 ] || printf 'and %s more files|' "$((n-60))"; }
}
export -f mode_of lines_in_main landed_by
`;

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** One `bash -c` command: fetch main + every PR head into refs/prtriage/*, then one `F` line per PR (tab separated). Read-only
 *  for the working tree (refs only). `repo` may start with `~/`. Runs on the routed host (its login shell may not be bash). */
export function fleetFactsCommand(repo: string | readonly string[], prs: readonly number[], mainPatchIdDays: number, cells: ReadonlyMap<number, string> = new Map()): string {
  return `bash -c ${shq(fleetFactsScript(repo, prs, mainPatchIdDays, cells))}`;
}
function fleetFactsScript(repo: string | readonly string[], prs: readonly number[], mainPatchIdDays: number, cells: ReadonlyMap<number, string> = new Map()): string {
  const nums = [...new Set(prs.filter(n => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  const jobs = nums.map(n => {
    const id = cells.get(n) ?? '';
    return n + ':' + (/^[A-Z][A-Z0-9_-]+$/.test(id) ? id : '');
  });
  const enter = typeof repo === 'string'
    ? `cd ${repo.startsWith('~/') ? `"$HOME"/${shq(repo.slice(2))}` : shq(repo)} || exit 3`
    : `${checkoutScript(repo)}; [ -n "$R" ] && cd "$R" || exit 3`;
  const specs = ['+refs/heads/main:refs/prtriage/main', ...nums.map(n => `+refs/pull/${n}/head:refs/prtriage/${n}`)];
  return [
    'set -u', enter,
    // Clear the cached PR refs before retrying individually. A failed fetch leaves its old destination intact.
    'P=$(mktemp)',
    `git fetch -q --no-tags origin ${specs.join(' ')} 2>/dev/null || {`,
    `  git fetch -q --no-tags origin ${specs[0]} || exit 4;`,
    `  printf 'delete refs/prtriage/%s\\n' ${nums.join(' ') || '0'} | git update-ref --stdin || exit 4;`,
    // One PR whose head GitHub no longer serves (12-23: #47680 of 1059) fails the fetch of them all, and one fetch per PR does not end in
    // time. So: ask which heads exist, fetch those by the hundred, and one by one only in a group that still fails.
    `  git ls-remote origin 'refs/pull/*/head' | cut -f2 | sort > "$P.there" || exit 4;`,
    `  printf '%s\\n' ${nums.map(n => `refs/pull/${n}/head`).join(' ') || "''"} | sort | comm -12 - "$P.there" | sed -E 's#^refs/pull/([0-9]+)/head$#+&:refs/prtriage/\\1#' |`,
    `    xargs -P 6 -n 100 bash -c '[ $# = 0 ] || git fetch -q --no-tags origin "$@" 2>/dev/null || for s; do git fetch -q --no-tags origin "$s" 2>/dev/null; done' _; true;`,
    '}',
    'M=$(git rev-parse refs/prtriage/main) || exit 5', 'export M MT=$(git rev-parse "$M^{tree}") P',
    `git log --since=${Math.floor(mainPatchIdDays)}.days -p --no-merges --format='commit %H' "$M" | git patch-id --stable | cut -d' ' -f1 | sort -u > "$P"`,
    cleanupIndex, inMainFacts,
    `f() { h=refs/prtriage/$1; head=$(git rev-parse -q --verify "$h^{commit}") || { printf 'X\\t%s\\n' "$1"; return; }; mb=$(git merge-base "$M" "$h") || { printf 'X\\t%s\\n' "$1"; return; }; ` +
      `nf=$(git diff --name-only "$mb" "$h" | wc -l | tr -d ' '); pid=$(git diff "$mb" "$h" | git patch-id --stable | cut -d' ' -f1); ` +
      `inp=0; [ -n "$pid" ] && grep -qx "$pid" "$P" && inp=1; out=$(git merge-tree --write-tree --name-only --no-messages "$M" "$h" 2>/dev/null); rc=$?; ` +
      `t=$(printf '%s\\n' "$out" | head -1); inm=0; [ "$rc" = 0 ] && [ "$t" = "$MT" ] && inm=1; [ "$rc" = 1 ] && [ "$inp" = 0 ] && lines_in_main "$h" "$mb" && inm=2; ` +
      `by=; [ "$inm$inp" = 00 ] || by=$(landed_by "$h" "$mb"); ` +
      `printf 'F\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$1" "$head" "$mb" "$nf" "\${pid:--}" "$inp" "$inm" "$rc" "$(cleanup "$1" "$2")" "$by"; }`,
    'export -f f',
    `printf '%s\\n' ${jobs.join(' ') || '0:'} | xargs -P 6 -n 1 bash -c 'f "\${0%%:*}" "\${0#*:}"'`,
    'rm -f "$P" "$P.cells" "$P.scenes" "$P.there"',
  ].join('\n');
}

/** Parse the `F` lines (unknown lines ignored · `X` = head unreadable → no facts → never closed by facts). */
export function parseFleetFacts(stdout: string): Map<number, FleetFacts> {
  const out = new Map<number, FleetFacts>();
  for (const line of stdout.split('\n')) {
    const c = line.split('\t');
    if (c[0] !== 'F' || c.length < 9) continue;
    const pr = Number(c[1]);
    if (!Number.isSafeInteger(pr) || pr <= 0 || !/^[0-9a-f]{40}$/.test(c[2]!) || !/^[0-9a-f]{40}$/.test(c[3]!)) continue;
    // A partial or malformed remote row is not negative evidence. In particular, never let an unknown
    // patch/merge flag or file count become false/zero alongside a positive in-main flag.
    if (!/^(0|[1-9][0-9]*)$/.test(c[4]!) || !Number.isSafeInteger(Number(c[4])) ||
        !/^(?:-|[0-9a-f]{40})$/.test(c[5]!) || !/^[01]$/.test(c[6]!) || !/^[012]$/.test(c[7]!) ||
        !/^[01]$/.test(c[8]!) || (c[7] === '2' && c[8] !== '1') || (c[7] === '1' && c[8] !== '0')) continue;
    out.set(pr, { pr, head: c[2]!, mergeBase: c[3]!, nfiles: Number(c[4]), patchId: c[5] === '-' ? '' : c[5]!, patchIdInMain: c[6] === '1', inMain: c[7] === '1', conflict: c[8] === '1',
      ...(c[7] === '2' ? { linesInMain: true } : {}), ...(c[10] ? { landedBy: c[10].split('|').filter(Boolean) } : {}),
      ...(/^(cell [A-Z0-9_-]+|scene [\w-]+\/[\w-]+)$/.test(c[9] ?? '') ? { landed: c[9] } : {}) });
  }
  return out;
}

// ── classification ──────────────────────────────────────────────────────────────────────────────────────────────────
/** One open PR as the fleet step reads it (the standing triage's row class rides along). */
export interface FleetPr {
  readonly pr: number; readonly head: string; readonly base: string; readonly headRef: string; readonly author: string; readonly title: string;
  readonly draft: boolean; readonly labels: readonly string[];
  /** hours since the head commit · null = unknown (never judged as idle) */
  readonly idleHours: number | null;
  readonly green: boolean;
  /** the standing triage's class of this PR this run (keep = keep label · title marker · land hold) */
  readonly triageCls: string;
  readonly cell: { readonly id: string; readonly status: string; readonly movedHours: number | null } | null | undefined;
  readonly queued: boolean; readonly ridingTrain: boolean; readonly stackParent: boolean;
  readonly landRepairOpen?: boolean;
  readonly leasedBy?: string;
  readonly crossRepo?: boolean;
  /** Existing person-only policy matched title, label or money path. */
  readonly personOnly?: boolean;
  /** a review of this head is on file */
  readonly reviewed?: boolean;
}
export type FleetClass = 'in-main' | 'dup-patch' | 'judge' | 'none';
export interface FleetRow {
  readonly pr: number; readonly head: string; readonly cls: FleetClass; readonly why: string;
  /** protections that hold this PR (non-empty = never closed this run) */
  readonly protectedBy: readonly string[];
  readonly dupOf?: number;
  /** the duplicate is the very same commit, so nothing is lost whatever its cell says */
  readonly sameHead?: boolean;
}

/** The change of this head is on main already. */
export const factInMain = (f: FleetFacts): boolean => f.inMain || f.patchIdInMain || !!f.linesInMain;

/** Hard protections hold every class; soft ones hold judgement classes (a fact class is not a judgement). */
export function fleetProtections(p: FleetPr, pol: FleetTriagePolicy, closeCellStatuses: readonly string[]): { hard: string[]; soft: string[] } {
  const hard: string[] = [];
  if (p.personOnly) hard.push('Person review required');
  if (p.leasedBy) hard.push('Active writer lease');
  if (p.queued) hard.push('hq-lane queue');
  if (p.ridingTrain) hard.push('riding the land train');
  if (p.stackParent) hard.push('stack parent');
  if (p.base !== 'main') hard.push(`stack layer (base ${p.base})`);
  if (p.triageCls === 'keep') hard.push('keep label / hold');
  if (!pol.agentBranchPrefixes.some(x => p.headRef.toLowerCase().startsWith(x.toLowerCase()))) hard.push('non-agent branch');
  if (!pol.agentAuthors.includes(p.author)) hard.push('non-agent author');
  const soft: string[] = [];
  if (p.green) hard.push('GREEN at head');
  if (p.landRepairOpen) soft.push('LAND-REPAIR cell open');
  if (p.idleHours === null || p.idleHours < pol.protectTouchedHours) soft.push(`head touched < ${pol.protectTouchedHours}h`);
  if (p.cell && !closeCellStatuses.includes(p.cell.status) && p.cell.movedHours !== null && p.cell.movedHours < pol.protectCellMovedHours) soft.push(`cell ${p.cell.id} moved < ${pol.protectCellMovedHours}h`);
  return { hard, soft };
}

/** Exactly one row per PR. Fact classes first (in-main · dup-patch), then the grey zone for an agy judge. */
export function fleetTriageRows(prs: readonly FleetPr[], facts: ReadonlyMap<number, FleetFacts>, pol: FleetTriagePolicy, closeCellStatuses: readonly string[]): FleetRow[] {
  const byNo = new Map(prs.map(p => [p.pr, p] as const));
  const factOf = (p: FleetPr): FleetFacts | undefined => { const f = facts.get(p.pr); return f && f.head === p.head ? f : undefined; };
  // same patch-id among open PRs on main: keep the best (in the check line · reviewed and GREEN · no conflict · freshest head · newest number; of one commit twice, the PR opened first)
  const rank = (p: FleetPr): number[] => [p.queued || p.ridingTrain ? 1 : 0, (p.reviewed ? 1 : 0) + (p.green ? 1 : 0), p.green ? 1 : 0, factOf(p)!.conflict ? 0 : 1, -(p.idleHours ?? 0)];
  const better = (a: FleetPr, b: FleetPr): boolean => { const x = rank(a); const y = rank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! > y[i]!; return a.head === b.head ? a.pr < b.pr : a.pr > b.pr; };
  const byPid = new Map<string, FleetPr[]>();
  for (const p of prs) { const f = factOf(p); if (f && f.patchId && f.nfiles > 0 && p.base === 'main') byPid.set(f.patchId, [...(byPid.get(f.patchId) ?? []), p]); }
  const dupOf = new Map<number, number>();
  for (const g of byPid.values()) {
    if (g.length < 2) continue;
    const best = g.reduce((a, b) => (better(b, a) ? b : a));
    for (const p of g) if (p.pr !== best.pr) dupOf.set(p.pr, best.pr);
  }
  const out: FleetRow[] = [];
  for (const p of [...prs].sort((a, b) => a.pr - b.pr)) {
    const f = factOf(p);
    const { hard, soft } = fleetProtections(p, pol, closeCellStatuses);
    if (f && factInMain(f)) {
      out.push({ pr: p.pr, head: p.head, cls: 'in-main', protectedBy: hard,
        why: (f.inMain ? 'already in main — merging this head onto main changes nothing' : f.patchIdInMain ? `already in main — same patch-id as a main commit (last ${pol.mainPatchIdDays}d)`
          : 'already in main — it conflicts, yet main holds every line it adds and none it removes') + (f.landedBy?.length ? ` (${f.landedBy.join(' · ')})` : '') });
      continue;
    }
    const d = dupOf.get(p.pr);
    if (d !== undefined && byNo.has(d)) {
      const sameHead = byNo.get(d)!.head === p.head;
      out.push({ pr: p.pr, head: p.head, cls: 'dup-patch', dupOf: d, protectedBy: hard, ...(sameHead ? { sameHead } : {}),
        why: `duplicate of #${d} — ${sameHead ? 'the same commit; kept the one in the check line, else the one with a review or a GREEN on file, else the one opened first' : 'the same patch-id (identical change); kept the greener/fresher one'}` });
      continue;
    }
    const idle = p.idleHours;
    const grey = p.triageCls === 'candidate' || ((p.triageCls === 'land' || p.triageCls === 'wait') && idle !== null && idle >= pol.judgeIdleHours && !p.green);
    if (grey) {
      out.push({ pr: p.pr, head: p.head, cls: 'judge', protectedBy: [...hard, ...soft],
        why: `grey zone (${p.triageCls}) · head ${idle === null ? '?' : Math.floor(idle)}h idle · ${p.cell ? `cell ${p.cell.id} ${p.cell.status}` : p.cell === null ? 'no cell' : 'board unreadable'}` });
      continue;
    }
    out.push({ pr: p.pr, head: p.head, cls: 'none', protectedBy: [], why: 'nothing for the fleet step' });
  }
  return out;
}

// ── agy judge ───────────────────────────────────────────────────────────────────────────────────────────────────────
export interface JudgeItem { readonly pr: number; readonly head: string; readonly title: string; readonly branch: string; readonly draft: boolean; readonly idleHours: number | null; readonly cell: string; readonly cellStatus: string; readonly conflict: boolean | null; readonly why: string }
export type JudgeVerdict = 'keep' | 'close' | 'rework';

/** The read-only judge brief (one batch). The mission answers with one JSON array. */
export function judgePrompt(items: readonly JudgeItem[], tag: string): string {
  return [
    `# PR-TRIAGE-FLEET-ORGAN · judge ${tag} (read-only)`, '',
    'For EACH open PR below decide one verdict: "keep" (still needed, can land) · "rework" (still needed but blocked — the cell owner repairs or relaunches) · "close" (obsolete · no-op · superseded · its cell is done without this head).',
    'Rubric: 1) a proof-scene PR (SIM-SCENE · test(sim)) whose cell is green → keep if the cell still needs this scene and main has no equivalent scene file, else close. 2) no live cell ⊕ head idle > 72h ⊕ no GREEN → close unless the diff is a real unlanded fix still relevant on main (then keep or rework). 3) the same cell as another open PR is NOT a reason to close (12-09 false positive) — compare the diffs. 4) otherwise keep.',
    'Inspect read-only: `gh pr view <n> --json body,files,title` · `gh pr diff <n>` · `git log origin/main --oneline -S<symbol>` · `eln release checklist list --json`. Do NOT push, comment, label or close anything.',
    'Output exactly one JSON array: [{"pr":N,"verdict":"keep|close|rework","reason":"<one line>","evidence":"<what you checked>"}]',
    'Finish with `eln mission reply --mission <your missionId> --done \'<the JSON array>\'`.', '',
    'No shadow mode: the verdicts are applied on the next triage run (a close is reopenable).', '', '## PRs',
    ...items.map(i => JSON.stringify(i)), '',
  ].join('\n');
}

/** The verdict array inside a mission result (first JSON array that parses) · [] when none. */
export function parseJudgeVerdicts(text: string): { pr: number; verdict: JudgeVerdict; reason: string }[] {
  for (let i = text.indexOf('['); i >= 0; i = text.indexOf('[', i + 1)) {
    for (let j = text.lastIndexOf(']'); j > i; j = text.lastIndexOf(']', j - 1)) {
      try {
        const a = JSON.parse(text.slice(i, j + 1)) as unknown;
        if (!Array.isArray(a)) continue;
        const v = a.filter((x): x is { pr: number; verdict: JudgeVerdict; reason?: string } => !!x && typeof x === 'object' && Number.isInteger((x as { pr?: unknown }).pr) && ['keep', 'close', 'rework'].includes((x as { verdict?: string }).verdict ?? ''));
        if (v.length) return v.map(x => ({ pr: x.pr, verdict: x.verdict, reason: String(x.reason ?? '').slice(0, 300) }));
      } catch { /* try a shorter slice */ }
    }
  }
  return [];
}

// ── apply ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface FleetJudgeJob { readonly missionId: string; readonly out: string; readonly at: string; readonly prs: readonly { pr: number; head: string }[]; readonly triage?: import('./lead-verdict.js').Park[]; readonly leadVerdicts?: import('./lead-verdict.js').Verdict[] }
export interface FleetBook { readonly jobs: Record<string, FleetJudgeJob>; /** `pr@head` → last verdict (keep/rework re-judged after rejudge_after_hours) */ readonly judged: Record<string, { verdict: JudgeVerdict; at: string }> }
export interface FleetEffects {
  close(pr: number, comment: string): { ok: boolean; why?: string };
  /** launch one read-only judge mission writing its result to `out` · missionId on success */
  dispatch(prompt: string, out: string): { ok: boolean; missionId?: string; why?: string };
  /** the mission result text when finished · null = still running */
  readOut(job: FleetJudgeJob): string | null;
}
export interface FleetAct { readonly pr: number; readonly head: string; readonly cls: FleetClass; readonly state: 'closed' | 'failed' | 'dispatched' | 'judged-keep' | 'judged-rework' | 'expired' | 'deferred'; readonly why: string }

export function fleetCloseComment(r: FleetRow, verdictReason?: string): string {
  const why = verdictReason ? `agy judge: ${verdictReason} (${r.why})` : r.why;
  return `[pr-triage fleet · ${r.cls}] closed — ${why}. Reopen if wrong: \`gh pr reopen ${r.pr}\` (ledger land-graph/pr-triage.jsonl · organ PR-TRIAGE-FLEET-ORGAN).`;
}

/** One fleet step: collect finished judges → close fact classes → dispatch new judge batches. Closes ≤ close_per_run in total. */
export function applyFleet(rows: readonly FleetRow[], items: ReadonlyMap<number, JudgeItem>, pol: FleetTriagePolicy, fx: FleetEffects, book: FleetBook, now: Date, outPath: (key: string) => string): { acts: FleetAct[]; book: FleetBook } {
  const acts: FleetAct[] = []; const jobs = { ...book.jobs }; const judged = { ...book.judged };
  const byPr = new Map(rows.map(r => [r.pr, r] as const));
  let closes = 0;
  const close = (r: FleetRow, reason?: string): void => {
    if (closes >= pol.closePerRun) { acts.push({ pr: r.pr, head: r.head, cls: r.cls, state: 'deferred', why: `close_per_run ${pol.closePerRun} reached` }); return; }
    const o = fx.close(r.pr, fleetCloseComment(r, reason));
    if (o.ok) closes++;
    acts.push({ pr: r.pr, head: r.head, cls: r.cls, state: o.ok ? 'closed' : 'failed', why: o.ok ? (reason ? `judge: ${reason}` : r.why) : (o.why ?? 'close failed') });
  };
  // 1. finished judges (a verdict applies only to the same head, still a judge row, still unprotected)
  for (const [key, job] of Object.entries(jobs)) {
    if (job.triage) continue; // PR-LEAD verdicts have their own schema.
    const text = fx.readOut(job);
    if (text === null) {
      if (now.getTime() - Date.parse(job.at) > pol.judge.maxAgeHours * 3_600_000) { delete jobs[key]; for (const x of job.prs) acts.push({ pr: x.pr, head: x.head, cls: 'judge', state: 'expired', why: `judge ${job.missionId} no result in ${pol.judge.maxAgeHours}h` }); }
      continue;
    }
    delete jobs[key];
    const heads = new Map(job.prs.map(x => [x.pr, x.head] as const));
    for (const v of parseJudgeVerdicts(text)) {
      const r = byPr.get(v.pr); const h = heads.get(v.pr);
      if (!h) continue;
      judged[`${v.pr}@${h}`] = { verdict: v.verdict, at: now.toISOString() };
      if (!r || r.head !== h || r.cls !== 'judge') continue;
      if (v.verdict !== 'close') { acts.push({ pr: r.pr, head: r.head, cls: 'judge', state: v.verdict === 'keep' ? 'judged-keep' : 'judged-rework', why: v.reason }); continue; }
      if (r.protectedBy.length) { acts.push({ pr: r.pr, head: r.head, cls: 'judge', state: 'judged-keep', why: `judge said close but protected: ${r.protectedBy.join(' · ')}` }); continue; }
      close(r, v.reason);
    }
  }
  // 2. fact classes
  for (const r of rows) if ((r.cls === 'in-main' || r.cls === 'dup-patch') && !r.protectedBy.length) close(r);
  // 3. new judge batches (unprotected grey rows not judged on this head lately and not already out)
  const pending = new Set(Object.values(jobs).filter(j => !j.leadVerdicts).flatMap(j => j.prs.map(x => `${x.pr}@${x.head}`)));
  const fresh = (k: string): boolean => { const j = judged[k]; return !!j && now.getTime() - Date.parse(j.at) < pol.judge.rejudgeAfterHours * 3_600_000; };
  const todo = rows.filter(r => r.cls === 'judge' && !r.protectedBy.length && items.has(r.pr) && !pending.has(`${r.pr}@${r.head}`) && !fresh(`${r.pr}@${r.head}`));
  let slots = Math.max(0, pol.judge.parallel - Object.values(jobs).filter(j => !j.leadVerdicts).length);
  for (let i = 0; i < todo.length && slots > 0; i += pol.judge.batchSize, slots--) {
    const batch = todo.slice(i, i + pol.judge.batchSize);
    const key = `J-${now.toISOString().replace(/[:.]/g, '')}-${i / pol.judge.batchSize + 1}`;
    const out = outPath(key);
    const o = fx.dispatch(judgePrompt(batch.map(r => items.get(r.pr)!), key), out);
    for (const r of batch) acts.push({ pr: r.pr, head: r.head, cls: 'judge', state: o.ok ? 'dispatched' : 'failed', why: o.ok ? `mission ${o.missionId} (${pol.judge.agent})` : (o.why ?? 'dispatch failed') });
    if (o.ok && o.missionId) jobs[key] = { missionId: o.missionId, out, at: now.toISOString(), prs: batch.map(r => ({ pr: r.pr, head: r.head })) };
  }
  // keep the judged memo bounded to heads still open
  const open = new Set(rows.map(r => `${r.pr}@${r.head}`));
  for (const k of Object.keys(judged)) if (!open.has(k)) delete judged[k];
  return { acts, book: { jobs, judged } };
}
