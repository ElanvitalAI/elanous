// LAND-CAPACITY-AUTOSCALE ② (GUARDIAN · 0.4.4 P0 · 대표 12-02 16:4x «랜딩이 병목이라고 한다면 꾸준하게 용량을 늘려야»): the merge race.
//
// S: the land tick reserves up to its slot cap of lands on disjoint files and the gate desk starts them together; each land command
//    (op-direct-land-v2.sh: ratchet · tsc · isolation on the merge result · then `gh pr merge --squash --match-head-commit`) runs
//    ≈ 8–10 min, so a batch reaches GitHub's merge within seconds of each other.
// C: GitHub refuses every merge but the first with «GraphQL: Base branch was modified» (12-02 실측: 28 of 84 finished land-runs ·
//    33 % · every one of them a passed preflight). The land graph reads rc 7 as merge-conflict → a full re-run of the land command
//    (another 8–10 min of ratchet · tsc) a tick later, and a second race → a refusal ⊕ smart-merge refresh → a new head → re-pregate.
//    Capacity spent on lands that had already passed every gate.
// A: inside the same land-run job, a merge that lost the race is retried — merge only, one at a time under the HQ merge lock, after a
//    gap (GitHub recomputes mergeability once the base moved) — when, and only when, main moved since the preflight on files this
//    PR does not touch (the land tick's own same-files rule · stricter than the first try, which never re-checks a main that moved
//    during its 8–10 min preflight) and no JUD veto arrived meanwhile. Anything else keeps rc 7 (the tick's full re-run decides).
//    Numbers = graphs/loop-agents/train-manager/agent.yaml policies (land_merge_race_*) · absent → no retry (never a guessed default).
//
// 세 얼굴: 관측 = the land-run receipt text (`MERGE_RACE …` lines · `eln job status --by land-graph`) · land-graph-<pr>.log /
//   판단 근거 = rc 7 ⊕ GitHub's own «Base branch was modified» text · the preflight main (`RATCHET_PREFLIGHT … main=`) · the files
//   main changed since it ∩ the PR's files · the veto at retry time /
//   수복과 인계 = merged → rc 0 (the tick settles a land) · overlap / veto / spent / lock timeout → rc 7 or the held STOP line (the
//   tick's existing classes: retry once → refusal ⊕ smart-merge) — the job never hides a refusal.

/** GitHub's answer when the base moved between its mergeability check and the merge call (a race, not a conflict). */
const MERGE_RACE_TEXT = /Base branch was modified/u;
const SHA40 = /^[0-9a-f]{40}$/u;

export interface MergeRacePolicy {
  /** merge-only retries inside one land-run (0 = off). */
  readonly retries: number;
  /** wait before each retry (GitHub recomputes mergeability after the base moved) — the k-th retry waits k × gap. */
  readonly gapSec: number;
  /** how long a retry waits for the HQ merge lock (one merge at a time) before it gives the land back to the tick. */
  readonly lockWaitSec: number;
}

export interface MergeRaceIo {
  /** the HQ merge lock — null when not acquired within `waitMs` · else its release. */
  lock(waitMs: number): Promise<(() => void) | null> | (() => void) | null;
  sleep(ms: number): Promise<void>;
  /** fetch origin main → its sha (null = unreadable). */
  mainNow(): string | null;
  /** files changed between two mains (null = unreadable). */
  changedFiles(from: string, to: string): readonly string[] | null;
  /** a veto on this head right now (null = none). */
  hold(): string | null;
  /** the PR already merged (an earlier call that answered an error but went through). */
  merged(): boolean | Promise<boolean>;
  /** one `gh pr merge <pr> --squash --match-head-commit <head>` through the governed door. */
  merge(): { ok: boolean; text: string };
}

/** rc 7 (the land command's «STOP merge») whose merge error is GitHub's base-moved race. */
export function isMergeRace(rc: number, text: string): boolean {
  return rc === 7 && /^\s*STOP merge\b/mu.test(text) && MERGE_RACE_TEXT.test(text);
}

/** The main the land command checked the merge result on — the ratchet preflight's (else the tsc preflight's) `main=` · null = none
 *  (a batch receipt or an output without it: the retry cannot prove what main moved, so it does not run). */
export function preflightMain(text: string): string | null {
  for (const re of [/^RATCHET_PREFLIGHT result=passed main=([0-9a-f]{40})\b/mu, /^TSC_PREFLIGHT result=passed main=([0-9a-f]{40})\b/mu]) {
    const m = re.exec(text);
    if (m && SHA40.test(m[1]!)) return m[1]!;
  }
  return null;
}

export interface MergeRaceResult { readonly rc: number; readonly text: string; readonly attempts: number }

/**
 * The land command's result → itself, or a merge-only retry of a lost race (see the header). `pr.files` = the PR's changed files
 * (the same list the land tick serialises on). Never throws: an io error ends the retry with rc 7 and the reason in the text.
 */
export async function retryMergeRace(first: { rc: number; text: string }, pr: { number: number; head: string; files: readonly string[] },
  pol: MergeRacePolicy | null, io: MergeRaceIo): Promise<MergeRaceResult> {
  if (!pol || pol.retries <= 0 || !isMergeRace(first.rc, first.text)) return { ...first, attempts: 0 };
  const lines: string[] = [];
  const give = (why: string, rc = 7): MergeRaceResult => ({ rc, text: `${first.text}\n${[...lines, rc === 7 ? `STOP merge rc=1 · MERGE_RACE ${why}` : why].join('\n')}`, attempts: lines.filter(l => l.startsWith('MERGE_RACE try')).length });
  const m0 = preflightMain(first.text);
  if (!m0) return give('no preflight main in the land output — the tick re-runs the land on the new main');
  if (!pr.files.length) return give('the PR file list is unknown (disjointness unprovable) — the tick re-runs the land');
  const own = new Set(pr.files);
  for (let k = 1; k <= pol.retries; k++) {
    let release: (() => void) | null = null;
    try {
      release = await io.lock(pol.lockWaitSec * 1000);
      if (!release) return give(`merge lock busy ${pol.lockWaitSec}s — the tick re-runs the land`);
      await io.sleep(k * pol.gapSec * 1000);
      if (await io.merged()) { lines.push(`MERGE_RACE try ${k}: #${pr.number} already merged`); return { rc: 0, text: `${first.text}\n${lines.join('\n')}`, attempts: k }; }
      const veto = io.hold();
      // the land command's own STOP line for a veto that arrived during the land (classifyLandExit → held)
      if (veto) return give(`STOP verdict-hold-at-merge(${veto.slice(0, 160)})`, 10);
      const m = io.mainNow();
      if (!m) return give('main unreadable (fetch failed) — the tick re-runs the land');
      const changed = m === m0 ? [] : io.changedFiles(m0, m);
      if (!changed) return give(`main delta ${m0.slice(0, 12)}..${m.slice(0, 12)} unreadable — the tick re-runs the land`);
      const overlap = changed.filter(f => own.has(f));
      if (overlap.length) return give(`main moved on this PR's own files since the preflight (${overlap.slice(0, 4).join(', ')}) — the tick re-runs the land on the new main`);
      lines.push(`MERGE_RACE try ${k}: main ${m0.slice(0, 12)} → ${m.slice(0, 12)} · ${changed.length} files moved · none of this PR's · retry after ${k * pol.gapSec}s`);
      const r = io.merge();
      if (r.ok) { lines.push(`OK MERGE_RACE merged on try ${k}`); return { rc: 0, text: `${first.text}\n${lines.join('\n')}`, attempts: k }; }
      lines.push(r.text.trim().split('\n').slice(-3).join(' | ').slice(0, 300));
      if (!MERGE_RACE_TEXT.test(r.text)) return give('the retry answered something other than the race — the tick decides');
    } catch (e) {
      return give(`retry error: ${String(e).slice(0, 160)}`);
    } finally { release?.(); }
  }
  return give(`${pol.retries} merge retries spent — the tick re-runs the land`);
}
