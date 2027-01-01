// JUDGE-SIM-RECEIPT (대표 11-28 15:2x «시뮬레이션 및 우주 합성 이벤트도 초록의 조건으로») — sim world / test-universe synthetic
// event receipts as formal «must met» evidence of the requirement-judge kit.
//
// S: the butler signed on same-head receipt ⊕ focused exit 0 only; a cell whose done criterion is a sim world scene or a
//    synthetic test-universe event was signed without that run (48 of 103 criteria on the 0.3.39 board read that way).
// C: the evidence already exists in two shapes — `eln --test sim world run` writes <root>/sim-world/<runId>/summary.json
//    (SimWorldSummary · per scene × engine × seed verdicts) and `eln release checklist evidence run <cell>` writes the E4 line
//    («E4 test|sim 층 — runId … 칸 <id> … rc 0»). No new format.
// A: graphs/policies/judging.yaml `sim_evidence` decides; this file applies it:
//    · a summary counts for a cell when its runId binds to a bound PR's landed head (src/land-graph/pr-binding.ts
//      receiptNameBindsPrHead «{pr}-{head12}») and for the registered scene ids NAMED in the doneCriterion or the PR body;
//      each named scene needs ≥ min_seeds distinct passing seeds, every engine in `engines`, and 0 non-passing records;
//    · a criterion that names scenes needs those scenes; a criterion that reads as a sim / synthetic event (`markers`) and
//      names none needs the cell's E4 run line — otherwise not green, with the exact run to request.
// SIM-RECEIPT-CARRY (11-28 19:xx · greens 3/h): a receipt measured on an older head of the PR still binds when the carry rule
//    says the PR-own change is the same (`deps.carries` = src/kit/smart-merge/delta.ts carryProof — main merges only after it) — the
//    land graph's smart-merge / direct-land merges moved the head and every honest receipt died. A run whose run id binds a
//    PR head is also published to `publish.root` (the one shared receipt root every reader lists), wherever it ran.
// JUDGE-MAIN-RED-NOT-BLOCKING (11-30 10:40 · greens 0/h for an hour): four cells were refused for reds that main has too —
//    a scene red on every seed that is registered red on main (xfail · sim-world-expect.json «expect red»), a scene regression that
//    main before the PR shows with the same verdict and reason, a PR sim test whose receipt focused stage failed only on
//    main-also failures. `main_red` (judging.yaml) decides: such a scene is no gap of this cell — «main 기존 빨강 · PR 새 실패 0»
//    — and it is handed back (`mainRed`) so the body routes it to one «main 빨강» cell. A PR comment / body that carries a sim
//    world summary JSON of the PR head is read as a summary too (simSummariesInText).
// JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL (12-04 · greens 7/h): 82 of 240 refusals in 10 h were «regression 2 (infra-error@legacy·s1
//    infra-error@graph·s1)» — the sim RUNNER failed (the host had no `unshare -rn` / `bwrap --unshare-net`), and the cell was
//    refused as if its scene had regressed. `infra` (judging.yaml) decides: an infra verdict is no measurement — never a
//    regression; a scene left short only by infra records is `need: 'missing'` with `infra` set, which the butler retries on
//    another host (retry_max) and past that raises ONE infra card — never a refusal of the cell.
import { receiptNameBindsPrHead } from '../../land-graph/pr-binding.js';
import type { BoardEvidence } from './index.js';
import { loadSimEvidencePolicy, type SimEvidencePolicy } from './sim-evidence-policy.js';
import type { CitedLanding, SceneOnMain } from './scene-on-main.js';
import { runName, type SimSummaryIn } from './sim-evidence-receipts.js';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { sceneInjectedResultWhy, sceneModule, SceneHeadUnavailable, scenesNamed, simSceneIndex, type SceneSourceAt } from './sim-evidence-scenes.js';

/** JUDGE-UP-NO-SCENE: read a scene module inside `repoRoot` only (symlinks escaping `repoRoot` or missing files return null). */
export function checkoutSourceAtRoot(repoRoot: string): SceneSourceAt {
  return (_head, path) => {
    if (path.includes('..') || path.startsWith('/') || path.startsWith('\\')) return null;
    try {
      const root = realpathSync(repoRoot);
      const target = realpathSync(resolve(root, path));
      const within = relative(root, target);
      if (within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) return null;
      return readFileSync(target, 'utf8');
    } catch { return null; }
  };
}

/** JUDGE-MAIN-RED-NOT-BLOCKING: a scene red for this PR that main shows red the same way — not this cell's gap. `basis` =
 *  «expect-red» (registered red on main · xfail) or the main baseline commit(s) («main-<head12>»). */
export interface MainRedScene { readonly scene: string; readonly world: string | null; readonly pr: number; readonly head: string; readonly verdicts: readonly string[]; readonly reasons: readonly string[]; readonly basis: readonly string[] }

export interface SimPrIn { readonly pr: number; readonly head: string | null; /** registered scene ids its body names (collector) */ readonly scenes?: readonly string[];
  /** JUDGE-SCENE-FROM-PR-DIFF: registered scene ids its own diff registers/changes (collector diffScenesOf) — read only when the
   *  criterion reads as a sim, names no scene and the cell has no E4 line (never makes a non-sim criterion stricter). */
  readonly diffScenes?: readonly string[];
  /** JUDGE-SCENE-FAIL-CLOSED-FU: PR diff read failed (ownChange threw or returned null) — refused explicitly. */
  readonly diffReadFailed?: boolean;
  /** JUDGE-SIM-TEST-IN-RECEIPT: its own sim test files the same-head receipt's focused stage ran and passed (collector) — read
   *  under the same condition as diffScenes, after them. */
  readonly simTests?: readonly string[];
  /** JUDGE-RECEIPT-HEAD-FETCH (12-17 WIN-NATIVE-EDGES-1215): the PR's own changed files (PrFacts.files) — a scene is homed at the
   *  PR whose own change carries its module · absent / null = unknown (no PR is preferred · the old behaviour). */
  readonly files?: readonly string[] | null }
export interface SimEvidenceInput { readonly cellId: string; readonly criterion: string; /** the cell's E4 run line (done-when simEvidenceLine) */ readonly e4Line: string | null; readonly prs: readonly SimPrIn[]; /** Qualified world/scene references from a contract. */ readonly requiredScenes?: readonly string[] }
export type SimEvidenceResult =
  | { readonly need: 'none' }
  | { readonly need: 'met'; readonly rows: BoardEvidence[]; readonly note: string; /** scenes red on main the same way (no gap · routed to a main-red cell) */ readonly mainRed?: readonly MainRedScene[] }
  | { readonly need: 'missing'; readonly why: string; readonly request: string; readonly passedRows?: readonly BoardEvidence[];
      /** JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: every gap is a scene short only by runner failures — retry / infra card, never a refusal. */
      readonly infra?: { readonly scenes: readonly string[]; readonly records: number;
        /** what the runs said, without the paths of one run: the same words on every host are not about the host */ readonly said?: string };
      /** Confirmed absent at every cited head; do not retry an E4 run until a scene-supply PR lands. */
      readonly supplyScenes?: readonly string[];
      /** SUPERVISORS-EXECUTE-NOT-PROPOSE: the runs that would close it — scenes (world · scene) bound to the PR head the runIds
       *  must carry · absent = the cell's own E4 run (`request.e4`). */
      /** SCENE-MEASURED-ON-MAIN: scenes whose text of today no cited landing holds: a run on main would close the gap. */
      readonly mainRuns?: ReadonlyArray<{ readonly world: string; readonly scene: string; readonly pr: number }>;
      readonly runs?: { readonly pr: number; readonly head: string; readonly scenes: ReadonlyArray<{ readonly world: string; readonly scene: string }> } };

/** SIM-RECEIPT-CARRY: may a receipt measured on `receiptHead` (12 hex · from its run id) stand for PR `pr`'s landed `head`?
 *  The live port is src/kit/smart-merge/delta.ts carryProofAt — ancestor · only merge commits after it · PR-own lines identical. */
export type SimCarry = (receiptHead: string, pr: number, head: string) => { readonly ok: boolean; readonly reason?: string };

/** Pure: does the cell carry the sim / synthetic-event receipt its criterion asks for? */
export function assessSimEvidence(input: SimEvidenceInput, deps: { summaries: readonly SimSummaryIn[]; index?: ReadonlyMap<string, string>; policy?: SimEvidencePolicy; carries?: SimCarry;
  /** Collected main commit; undefined retains the legacy behavior for non-butler callers. */
  mainHead?: string | null;
  /** JUDGE-MAIN-RED-NOT-BLOCKING: does main commit `main12` NOT carry PR `pr`@`head` (src/kit/smart-merge/delta.ts landedIn)? Only
   *  such a main run is a baseline for this PR · absent = no main baseline is read (registered xfail still is). */
  mainIndependent?: (main12: string, pr: number, head: string) => boolean;
  /** SCENE-MEASURED-ON-MAIN: may a run of the scene at `runHead` (12 hex · from its run id) speak for all cited landings? Absent = the
   *  cell takes no run on main (its class, or a caller without git). */
  runOnMain?: (runHead: string, landings: readonly CitedLanding[], world: string, scene: string, module: string) => SceneOnMain;
  /** A receipt of the landing commit stands behind the cell: only runs on main count for its scenes. */
  onlyOnMain?: boolean;
  /** JUDGE-RULE-NO-INJECTED-RESULT: a named scene's refusal line when its source injects the measured KPI (default: the
   *  registered module read under judging.yaml `sim_evidence.injected_result`) · null = no injection. `at` = the PR head a
   *  receipt of that scene is bound to (null = no bound receipt and no PR head). */
  injectedWhy?: (world: string | undefined, scene: string, at: { readonly pr: number; readonly head: string } | null) => string | null;
  /** JUDGE-RULE-NO-INJECTED-RESULT r1 core 3: the scene module's source at a receipt's PR head (live: gitSceneSourceAt on the HQ
   *  repo) · absent = a registered scene with a module is refused (its source at the receipt head cannot be read). */
  sourceAt?: SceneSourceAt;
  /** A desk refusal already established that this specific head cannot run this scene. */
  homeUnavailable?: (world: string | undefined, scene: string, pr: number, head: string) => boolean;
  /** JUDGE-RECEIPT-HEAD-FETCH: «world/scene» → its registered module path (default: the pack registry) · null = none. */
  sceneModule?: (world: string | undefined, scene: string) => string | null }): SimEvidenceResult {
  const checkoutReader = input.cellId === 'CELL-CORE-PROOF-AT-READY' && !input.requiredScenes?.length
    && !deps.sourceAt && !deps.injectedWhy
    ? checkoutSourceAtRoot(resolve(import.meta.dir, '../../..'))
    : null;
  const policy = deps.policy ?? loadSimEvidencePolicy();
  const index = deps.index ?? simSceneIndex();
  const brainAnswer = /(?:brain|두뇌|뇌)[^\n.!?]{0,100}(?:answers?|answered|repl(?:y|ies|ied)|responds?|responded|답(?:한다|하다|변|했|하)|응답)/iu.test(input.criterion);
  if (input.requiredScenes?.length === 0 && !brainAnswer) return { need: 'none' };
  let named = input.requiredScenes ? [...input.requiredScenes] : [...new Set([...scenesNamed(input.criterion, index), ...input.prs.flatMap(p => (p.scenes ?? []).filter(s => index.has(s)))])].sort();
  const lower = input.criterion.toLowerCase();
  const marker = policy.markers.find(m => lower.includes(m.toLowerCase())) ?? null;
  // JUDGE-SCENE-FROM-PR-DIFF: «시뮬 꼴 · 장면 id 없음 · E4 없음» → the scenes the cell's own PR diff registers (the butler runs them)
  let fromDiff = false; let diffOver = 0;
  if (!named.length && marker && !input.e4Line) {
    const d = [...new Set(input.prs.flatMap(p => (p.diffScenes ?? []).filter(s => index.has(s))))].sort();
    if (d.length && d.length <= policy.diffScenesMax) { named = d; fromDiff = true; } else diffOver = d.length;
  }
  const via = fromDiff ? ' (PR diff 의 장면)' : '';
  // a run id of the landed head binds as before · one of an older head of the same PR binds only through the carry rule
  const memo = new Map<string, ReturnType<SimCarry>>();
  const refusedCarry: Array<{ readonly s: SimSummaryIn; readonly head12: string; readonly reason: string }> = [];
  const bound: Array<SimSummaryIn & { pr: number; head: string; carriedFrom: string | null }> = [];
  // JUDGE-MAIN-RED-NOT-BLOCKING: main baseline runs (same roots · «main-<head12>…»), read once
  const mainRuns: Array<{ s: SimSummaryIn; main12: string }> = [];
  for (const s of deps.summaries) {
    const name = runName(s.runId, policy);
    if (name.main12) mainRuns.push({ s, main12: name.main12 });
    for (const p of input.prs) {
      if (name.pr && name.pr.pr !== p.pr) continue;   // nearly all of them: the run is another pull request's
      if (receiptNameBindsPrHead(s.runId, p.pr, p.head, policy.runIdBinding)) { bound.push({ ...s, pr: p.pr, head: p.head!, carriedFrom: null }); continue; }
      if (!name.pr || !p.head || !deps.carries) continue;
      const { head12 } = name.pr, key = `${head12}\0${p.pr}\0${p.head}`;
      if (!memo.has(key)) { let c: ReturnType<SimCarry>; try { c = deps.carries(head12, p.pr, p.head); } catch (e) { c = { ok: false, reason: String(e).slice(0, 120) }; } memo.set(key, c); }
      const c = memo.get(key)!;
      if (c.ok) bound.push({ ...s, pr: p.pr, head: p.head, carriedFrom: head12 });
      else refusedCarry.push({ s, head12, reason: c.reason ?? 'PR-own change differs' });
    }
  }
  const first = input.prs.find(p => p.head);
  const sceneScope = (ref: string) => {
    if (!input.requiredScenes) return { world: index.get(ref), scene: ref };
    const [world, scene] = ref.split('/');
    return { world, scene: scene ?? '' };
  };
  // JUDGE-RECEIPT-HEAD-FETCH (12-17 · WIN-NATIVE-EDGES-1215 refused 17× «… at receipt head e98755681e91 (PR #46701) is
  // unreadable»): a bundle cell cites several PRs; its scenes were all requested and judged at the FIRST PR head — #46701, whose
  // tree has no BUNDLE/CLI/RUNNERS module (they landed in #46700). The runs there measured nothing (rc 1) and the source check
  // could never read the module. A scene is homed at the cited PR(s) whose own change carries its module (PrFacts.files): its
  // receipts count only there, its source is read there, and its runs are requested there · no file facts = the old behaviour.
  const moduleOf = deps.sceneModule ?? sceneModule;
  const homesOf = (ref: string): readonly SimPrIn[] | null => {
    const { world, scene } = sceneScope(ref);
    const mod = moduleOf(world, scene);
    if (!mod) return null;
    const hs = input.prs.filter(p => p.head && p.files?.includes(mod));
    return hs.length ? hs : null;
  };
  const homeOf = (ref: string): SimPrIn | undefined => {
    const { world, scene } = sceneScope(ref);
    const usable = (p: SimPrIn) => !!p.head && !deps.homeUnavailable?.(world, scene, p.pr, p.head);
    return homesOf(ref)?.find(usable) ?? input.prs.find(usable) ?? first;
  };
  const selectedHome = new Map<string, SimPrIn>();
  const fill = (t: string, ref: string) => {
    const { world, scene } = sceneScope(ref);
    const at = ref ? selectedHome.get(ref) ?? homeOf(ref) : first;
    return t.replaceAll('{world}', world ?? '<world>').replaceAll('{scene}', scene).replaceAll('{cell}', input.cellId)
      .replaceAll('{pr}', String(at?.pr ?? '<pr>')).replaceAll('{head12}', at?.head?.slice(0, 12) ?? '<head12>').replaceAll('{seed}', '1..' + policy.minSeeds);
  };
  const indep = new Map<string, boolean>();
  const independent = (main12: string, pr: number, head: string): boolean => {
    if (!deps.mainIndependent) return false;
    const k = `${main12}\0${pr}\0${head}`;
    if (!indep.has(k)) { let ok = false; try { ok = deps.mainIndependent(main12, pr, head); } catch { ok = false; } indep.set(k, ok); }
    return indep.get(k)!;
  };
  if (named.length) {
    const gaps: string[] = []; const rows: BoardEvidence[] = []; const notes: string[] = []; const mainRed: MainRedScene[] = [];
    const infraScenes: string[] = [], infraSaid = new Set<string>(); let infraRecords = 0;
    const realTurns: Array<{ scene: string; runId: string; id: string; provider: string }> = [];
    const turnTimeouts = new Set<string>();
    const gapRefs: string[] = []; const offHome: string[] = []; const supplyRefs: string[] = [];
    const gapAt = (ref: string, t: string): void => { gaps.push(t); gapRefs.push(ref); };
    const mainGaps: Array<{ ref: string; world: string; scene: string; pr: number; ask: boolean }> = [];
    for (const ref of named) {
      const { world, scene } = sceneScope(ref);
      const matches = (r: { scenario: string; world?: string }) => r.scenario === scene && (!input.requiredScenes || r.world === world);
      const homes = homesOf(ref);
      const anywhere = bound.flatMap(b => (b.summary.scenarios ?? []).filter(matches).map(r => ({ r, runId: b.runId, carriedFrom: b.carriedFrom, pr: b.pr, head: b.head })));
      // a receipt bound to a head whose tree has NO module of the scene measured nothing for it — set aside, never a gap. Only a
      // read that found nothing sets aside (r1 m1): a head that inherits the module keeps its receipts (a red there stays a gap) ·
      // no reader / no module path / an unfetchable head = keep.
      const mod = moduleOf(world, scene);
      if (deps.onlyOnMain && (!input.requiredScenes || !mod || !deps.sourceAt || !deps.mainHead)) { gapAt(ref, `Scene ${scene}: the receipt is of the landing commit and no run on main can be read`); continue; }
      const absentAt = new Map<string, boolean>();
      const sourceAt = new Map<string, string | null>();
      let readFailure: string | null = null;
      const homesForScene = homesOf(ref) ?? [];
      const isHome = (pr: number, h: string): boolean => homesForScene.some(p => p.pr === pr && p.head === h);
      const absent = (h: string, pr: number): boolean => {
        if (!mod || !deps.sourceAt) return false;
        const key = `${pr}\0${h}`;
        if (!absentAt.has(key)) {
          try { const source = deps.sourceAt(h, mod, pr); sourceAt.set(key, source); absentAt.set(key, source === null); }
          catch (e) {
            // A receipt head which does not carry this scene is only an alternate
            // candidate.  Do not let an unavailable alternate head turn the
            // scene's usable home into an infrastructure refusal.  The home head
            // (or every head when no PR owns the module) remains fail-closed.
            if (!isHome(pr, h) && homesForScene.length) { /* alternate head; keep its receipts */ }
            else if (!deps.homeUnavailable?.(world, scene, pr, h)) readFailure = `PR #${pr}: ${e instanceof Error ? e.message : String(e)}`;
            absentAt.set(key, false);
          }
        }
        return absentAt.get(key)!;
      };
      const candidates = input.prs.filter((p): p is SimPrIn & { head: string } => !!p.head);
      if (checkoutReader && mod && candidates.length) {
        const first = candidates[0]!;
        const injected = sceneInjectedResultWhy(world, scene, undefined, { pr: first.pr, head: first.head, read: checkoutReader });
        if (!injected) deps = { ...deps, sourceAt: checkoutReader };
      }
      const states = candidates.map(p => absent(p.head, p.pr));
      if (readFailure !== null) { gapAt(ref, `Scene ${scene} could not be read — not measured (infrastructure) · ${readFailure}`); infraScenes.push(ref); continue; }
      if (mod && !deps.sourceAt && !deps.injectedWhy) { gapAt(ref, `Scene ${scene} has no source reader — not measured (infrastructure)`); infraScenes.push(ref); continue; }
      if (mod && deps.sourceAt && candidates.length && candidates.length === input.prs.length && states.every(Boolean)) {
        const unreadable = input.cellId === 'CELL-CORE-PROOF-AT-READY'
          ? candidates.find(p => sourceAt.get(`${p.pr}\0${p.head}`) === null)
          : undefined;
        if (unreadable) {
          gapAt(ref, `Scene ${scene} at receipt head ${unreadable.head.slice(0, 12)} (PR #${unreadable.pr}) is unreadable`);
        } else {
          supplyRefs.push(ref);
          gapAt(ref, `Scene ${scene} is missing at all cited PR heads — supply the scene in a PR`);
        }
        continue;
      }
      // Only differing landed texts need arbitration. The receipt must independently pass at one
      // landing with main's exact bytes; combining seeds across different landings is not enough.
      if (input.requiredScenes && mod && deps.sourceAt && deps.mainHead !== undefined) {
        const texts = candidates.map(p => sourceAt.get(`${p.pr}\0${p.head}`) ?? null);
        if (deps.onlyOnMain || new Set(texts.filter((s): s is string => s !== null)).size > 1) { // source: #54762
          const prs = candidates.map(p => `#${p.pr}`).join(' · ');
          let current: string | null;
          try { current = deps.mainHead ? deps.sourceAt(deps.mainHead, mod, 0) : null; }
          catch { gapAt(ref, `Scene ${scene}: main cannot be read; measure ${prs}`); continue; }
          if (!deps.mainHead) { gapAt(ref, `Scene ${scene}: main cannot be read; measure ${prs}`); continue; }
          if (current === null || current.length === 0) { gapAt(ref, `Scene ${scene}: scene is gone from main; measure ${prs}`); continue; }
          const matching = deps.onlyOnMain ? [] : candidates.filter((_, i) => texts[i] === current);
          const noText = deps.onlyOnMain ? 'the receipt is of the landing commit' : "no cited landing holds main's text";
          if (!matching.length && deps.runOnMain && world && candidates.length === input.prs.length) {
            const landings = candidates.map(p => ({ pr: p.pr, head: p.head }));
            const at = new Map<string, number>();
            for (const s of deps.summaries) {
              const parts = runName(s.runId, policy).pr;
              if (!parts || !candidates.some(p => p.pr === parts.pr) || candidates.some(p => p.head.startsWith(parts.head12)) || !(s.summary.scenarios ?? []).some(matches)) continue;
              at.set(parts.head12, parts.pr);
            }
            const said: string[] = []; let stands = false, red = false;
            for (const [head12, pr] of at) {
              const run = deps.runOnMain(head12, landings, world, scene, mod);
              if (!run.ok) { said.push(run.reason); continue; }
              // The same judgment as at a landed head: seeds, engines, no regression, no result the scene gave itself.
              const result = assessSimEvidence({ ...input, prs: [{ ...candidates.find(p => p.pr === pr)!, head: run.commit }], requiredScenes: [ref] }, { ...deps, mainHead: undefined, carries: undefined, runOnMain: undefined, onlyOnMain: undefined });
              if (result.need === 'met') {
                rows.push(...result.rows.map(row => ({ ...row, text: JSON.stringify({ ...JSON.parse(row.text) as object, measuredOnMain: run.commit, landings: landings.map(l => `#${l.pr}@${l.head}`) }) })));
                notes.push(`${result.note} (measured on main ${run.commit.slice(0, 12)})`);
                stands = true; break;
              }
              if (result.need === 'missing') { said.push(`on main ${run.commit.slice(0, 12)}: ${result.why}`); if (!result.infra) red = true; }
            }
            if (stands) continue;
            mainGaps.push({ ref, world, scene, pr: candidates[0]!.pr, ask: !red });
            gapAt(ref, `Scene ${scene}: ${noText}; ${red ? 'its run on main does not pass' : 'a run on main is needed'} (${prs})${said.length ? ` — ${[...new Set(said)].join(' / ')}` : ''}`);
            continue;
          }
          if (!matching.length) { gapAt(ref, `Scene ${scene}: ${noText}; measure ${prs}`); continue; }
          selectedHome.set(ref, matching[0]!);
          let success: Extract<SimEvidenceResult, { need: 'met' }> | undefined;
          const failures: string[] = [];
          const unavailable: NonNullable<Extract<SimEvidenceResult, { need: 'missing' }>['infra']>[] = [];
          for (const landing of matching) {
            const carries: SimCarry | undefined = deps.carries && ((receiptHead, pr, head) => {
              const carried = deps.carries!(receiptHead, pr, head);
              if (!carried.ok) return carried;
              try { return deps.sourceAt!(receiptHead, mod, pr) === current ? carried : { ok: false, reason: 'receipt scene text differs from main' }; }
              catch { return { ok: false, reason: 'receipt scene text cannot be read' }; }
            });
            const result = assessSimEvidence({ ...input, prs: [landing], requiredScenes: [ref] }, { ...deps, mainHead: undefined, carries });
            if (result.need === 'met') { success = result; break; }
            if (result.need === 'missing') { failures.push(result.why); if (result.infra) unavailable.push(result.infra); }
          }
          if (!success) {
            const older = anywhere.some(x => !matching.some(p => p.pr === x.pr) && policy.passVerdicts.includes(x.r.verdict));
            gapAt(ref, `Scene ${scene}: no green run of main's text at ${matching.map(p => `#${p.pr}`).join(' · ')}${older ? ' — older text has passing results' : ''} — ${failures.join(' / ')}`);
            if (unavailable.length === matching.length) { infraScenes.push(ref); for (const infra of unavailable) { infraRecords += infra.records; for (const said of infra.said ?? []) infraSaid.add(said); } }
            continue;
          }
          rows.push(...success.rows); notes.push(success.note);
          continue;
        }
      }
      const all = anywhere.filter(x => !absent(x.head, x.pr));
      if (all.length < anywhere.length) offHome.push(`${scene} 장면 없는 head 영수 ${anywhere.length - all.length} 제외(#${[...new Set(anywhere.filter(x => !all.includes(x)).map(x => x.pr))].join('·#')}${homes ? ` · 장면은 #${homes.map(h => h.pr).join('·#')}` : ''})`);
      // JUDGE-RULE-NO-INJECTED-RESULT: a scene that assigns its own KPI result proves nothing — whatever its receipts say.
      // r1 core 3: judged at each PR head its receipts are bound to (and a carried receipt's own head), never the judge's checkout.
      const ats = new Map<string, { pr: number; head: string }>();
      for (const x of all) {
        ats.set(x.head, { pr: x.pr, head: x.head });
        if (x.carriedFrom) ats.set(x.carriedFrom, { pr: x.pr, head: x.carriedFrom });
      }
      const home = homeOf(ref);
      if (!ats.size && home?.head) ats.set(home.head, { pr: home.pr, head: home.head });
      // r2: no port or no receipt head = a refusal line (sceneInjectedResultWhy never falls back to the judge's checkout)
      const judgeAt = deps.injectedWhy ?? ((w: string | undefined, s: string, at: { readonly pr: number; readonly head: string } | null) =>
        sceneInjectedResultWhy(w, s, undefined, at && deps.sourceAt ? { ...at, read: deps.sourceAt } : null));
      let injected: string | null = null; let headGone: string | null = null;
      for (const at of ats.size ? [...ats.values()] : [null]) {
        // JUDGE-RECEIPT-HEAD-FETCH E: the head object could not be fetched — infrastructure (measured nothing), never the cell's refusal
        try { injected = judgeAt(world, scene, at); } catch (e) { injected = null; if (e instanceof SceneHeadUnavailable) { headGone = e.message; break; } }
        if (injected) break;
      }
      if (headGone) { gaps.push(`장면 ${scene} 소스 head 가져오기 실패 — 측정 없음(인프라) · ${headGone}`); gapRefs.push(ref); infraScenes.push(ref); continue; }
      if (injected) { gapAt(ref, injected); continue; }
      // JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: a runner failure measured nothing — it is set aside, never counted as the scene's regression
      const recs = all.filter(x => !policy.infra.verdicts.includes(x.r.verdict));
      const slot = (list: typeof recs, sd: number, e: string): boolean => list.some(x => x.r.seed === sd && x.r.engine === e);
      const infraRecs = all.filter(x => policy.infra.verdicts.includes(x.r.verdict) && !slot(recs, x.r.seed, x.r.engine));
      const infraGap = (why: string): void => { gapAt(ref, why); infraScenes.push(ref); infraRecords += infraRecs.length;
        for (const x of infraRecs) if (x.r.diffFirstLine) infraSaid.add(x.r.diffFirstLine.replace(/\/(?:var\/)?tmp\/\S+/gu, '<tmp>').slice(0, 200)); }; // not-policy: one quoted line
      if (!recs.length && infraRecs.length) {
        infraGap(`장면 ${scene} 인프라 오류 ${infraRecs.length} (${[...new Set(infraRecs.map(x => `${x.r.verdict}@${x.r.engine}·s${x.r.seed}`))].slice(0, 3).join(' ')}) — 측정 없음 · 회귀 아님${[...new Set(infraRecs.map(x => x.r.diffFirstLine ?? '').filter(d => d.startsWith('tool missing: ')))].map(d => ` · ${d}`).join('')}`);
        continue;
      }
      if (!recs.length) {
        const old = refusedCarry.filter(x => (x.s.summary.scenarios ?? []).some(matches));
        const why = old.length ? ` · 옛 head ${[...new Set(old.map(x => x.head12))].sort().join('·')} 영수 승계 불가 — ${[...new Set(old.map(x => x.reason))].join(' · ')}` : '';
        gapAt(ref, `장면 ${scene} 영수 없음(같은 PR head 의 sim world summary${why})`); continue;
      }
      if (brainAnswer) for (const { r } of recs) {
        if (r.brainPath?.provider === 'real' && r.brainTurn?.status === 'timeout' && typeof r.brainTurn.reason === 'string' && r.brainTurn.reason.trim())
          turnTimeouts.add(r.brainTurn.reason.trim());
      }
      const bad = recs.filter(x => !policy.passVerdicts.includes(x.r.verdict));
      const good = recs.filter(x => policy.passVerdicts.includes(x.r.verdict));
      const seeds = new Set<number>(good.map(x => x.r.seed));
      if (input.requiredScenes) for (const seed of seeds) {
        if (!policy.engines.every(engine => slot(good, seed, engine))) seeds.delete(seed);
      }
      const engines = new Set<string>(good.map(x => x.r.engine));
      const lacking = policy.engines.filter(e => !engines.has(e));
      // JUDGE-MAIN-RED-NOT-BLOCKING ②: every red record is red on main the same way → «main 기존 빨강 · PR 새 실패 0» (not a gap)
      const prOf = bound.find(b => recs.some(x => x.runId === b.runId));
      const basis = new Set<string>();
      const onMain = (x: (typeof bad)[number]): boolean => {
        if (policy.mainRed.knownRedVerdicts.includes(x.r.verdict)) { basis.add('expect-red'); return true; }
        if (!prOf) return false;
        const hit = mainRuns.find(m => independent(m.main12, prOf.pr, prOf.head) && (m.s.summary.scenarios ?? []).some(r => matches(r) && r.engine === x.r.engine &&
          r.verdict === x.r.verdict && (r.observedReason ?? null) === (x.r.observedReason ?? null)));
        if (hit) basis.add(`main-${hit.main12}`);
        return !!hit;
      };
      // A required contract proof needs a pass even when main reproduces the failure.
      if (bad.length && input.requiredScenes) {
        gapAt(ref, `scene-red ${ref} regression ${bad.length} (${[...new Set(bad.map(x => x.r.verdict))].join(', ')})`);
        continue;
      }
      if (bad.length && prOf && bad.every(onMain)) {
        if (infraRecs.length) {
          infraGap(`Scene ${scene} still has ${infraRecs.length} infrastructure errors after matching measured results against main`);
          continue;
        }
        mainRed.push({ scene, world: world ?? null, pr: prOf.pr, head: prOf.head, verdicts: [...new Set(bad.map(x => x.r.verdict))].sort(),
          reasons: [...new Set(bad.map(x => x.r.observedReason ?? '').filter(Boolean))].sort(), basis: [...basis].sort() });
        rows.push({ id: `SIM-MAINRED-${scene}`, text: JSON.stringify({ scene, world: world ?? null, mainRed: true, basis: [...basis].sort(), red: bad.length, newFailures: 0, runs: [...new Set(recs.map(x => x.runId))].sort() }) });
        notes.push(`${scene} main 기존 빨강 ${bad.length}(${[...basis].sort().join('·')}) — PR 새 실패 0`);
        continue;
      }
      if (bad.length) { gapAt(ref, `장면 ${scene} regression ${bad.length} (${[...new Set(bad.map(x => `${x.r.verdict}@${x.r.engine}·s${x.r.seed}`))].slice(0, 3).join(' ')})`); continue; }
      // the shortfall is infra only when the infra records COVER the missing slots: counted as if measured, the seeds reach
      // min_seeds and every lacking engine is there — an infra record beside a real gap (another seed · engine) leaves it a gap
      // slot = seed × engine: infra only when every required slot of the counted seeds is passed or infra — a missing seed needs
      // all its engines filled (Terra r2: seeds and engines unioned apart let s5@graph cover s5@legacy)
      const filled = (sd: number, e: string): boolean => slot(good, sd, e) || slot(infraRecs, sd, e);
      const coverSeeds = [...new Set(infraRecs.map(x => x.r.seed))].filter(sd => !seeds.has(sd) && policy.engines.every(e => filled(sd, e)));
      // … and every slot of the passing seeds too (r3: s4 passed on legacy only + s5 infra on both → s4@graph is a real hole)
      const covered = infraRecs.length > 0 && seeds.size + coverSeeds.length >= policy.minSeeds && [...seeds].every(sd => policy.engines.every(e => filled(sd, e)));
      const infraNote = infraRecs.length ? ` · 인프라 오류 ${infraRecs.length} 측정 없음${covered ? '' : '(빈 자리 밖)'}` : '';
      const gapOf = covered ? infraGap : (t: string): void => { gapAt(ref, t); };
      if (seeds.size < policy.minSeeds) { gapOf(`장면 ${scene} 시드 ${seeds.size}/${policy.minSeeds}${infraNote}`); continue; }
      if (lacking.length) { gapOf(`장면 ${scene} 엔진 ${lacking.join('·')} 없음${infraNote}`); continue; }
      if (covered && [...seeds].some(sd => policy.engines.some(e => !slot(good, sd, e)))) {
        infraGap(`Scene ${scene} still has ${infraRecs.length} infrastructure errors in unmeasured seed and engine slots`);
        continue;
      }
      if (brainAnswer) for (const { r, runId } of good) {
        if (r.brainPath?.provider !== 'real') continue;
        const turn = r.brainTurn;
        if (turn?.status === 'timeout' && typeof turn.reason === 'string' && turn.reason.trim()) turnTimeouts.add(turn.reason.trim());
        if (r.actual === 'pass' && turn?.status === 'completed' && typeof turn.id === 'string' && turn.id.trim() && typeof turn.provider === 'string' && turn.provider.trim())
          realTurns.push({ scene, runId, id: turn.id, provider: turn.provider });
      }
      const runs = [...new Set(recs.map(x => x.runId))].sort();
      rows.push({ id: `SIM-${scene}`, text: JSON.stringify({ scene, world: world ?? null, seeds: [...seeds].sort((a, b) => a - b), engines: [...engines].sort(), regression: 0, runs }) });
      const from = [...new Set(recs.map(x => x.carriedFrom).filter((x): x is string => !!x))].sort();
      notes.push(`${scene} 시드 ${seeds.size}·${[...engines].sort().join('+')}·regression 0${from.length ? ` (승계 ← ${from.join('·')} · PR 고유 변경 동일)` : ''}`);
    }
    if (brainAnswer && realTurns.length === 0) gapAt(named[0]!, turnTimeouts.size
      ? `Real provider turn timed out: ${[...turnTimeouts].sort().join('; ')}`
      : 'Brain answer requires an identified completed real-provider turn; scripted or undeclared providers do not qualify');
    if (brainAnswer && realTurns.length) rows.push({ id: 'SIM-REAL-BRAIN-TURN', text: JSON.stringify(realTurns[0]) });
    const infraOnly = gaps.length > 0 && infraScenes.length === gaps.length;
    // runs: the PR that homes the first gap scene · only the scenes homed there (the rest follow on a later tick)
    const runnableRefs = (supplyRefs.length ? gapRefs.filter(ref => !supplyRefs.includes(ref)) : (infraOnly ? infraScenes : named)).filter(ref => !mainGaps.some(x => x.ref === ref));
    const targetRef = runnableRefs[0] ?? gapRefs[0] ?? named[0]!;
    const target = selectedHome.get(targetRef) ?? homeOf(targetRef);
    const homedAt = (ref: string): boolean => { const selected = selectedHome.get(ref); const hs = homesOf(ref); return selected ? selected.pr === target?.pr : !hs || !target || hs.some(h => h.pr === target.pr); };
    const offNote = offHome.length ? ` · ${offHome.join(' · ')}` : '';
    if (gaps.length) return { need: 'missing', why: `${infraOnly ? '시뮬 인프라 오류(측정 없음)' : '시뮬 영수 미충족'}${via} — ${gaps.join(' · ')}${offNote}`, request: supplyRefs.length ? `Supply the missing scene in a PR: ${supplyRefs.join(' · ')}` : named.map(s => fill(policy.request.scene, s)).join(' · '),
      ...(input.requiredScenes ? { passedRows: rows } : {}),
      ...(supplyRefs.length ? { supplyScenes: supplyRefs } : {}),
      ...(mainGaps.some(x => x.ask) ? { mainRuns: mainGaps.filter(x => x.ask).map(({ world, scene, pr }) => ({ world, scene, pr })) } : {}),
      ...(infraOnly ? { infra: { scenes: infraScenes.map(ref => sceneScope(ref).scene), records: infraRecords, ...(infraSaid.size ? { said: [...infraSaid].sort().join(' | ') } : {}) } } : {}),
      ...(runnableRefs.length && target?.head ? { runs: { pr: target.pr, head: target.head, scenes: runnableRefs.filter(homedAt).map(sceneScope).flatMap(({ world, scene }) => world ? [{ world, scene }] : []) } } : {}) };
    return { need: 'met', rows, note: `sim${via} ${notes.join(' / ')}`, ...(mainRed.length ? { mainRed } : {}) };
  }
  if (brainAnswer) return { need: 'missing', why: 'Brain answer requires an identified completed real-provider turn; a generic E4 receipt does not identify one', request: fill(policy.request.e4, '') };
  if (marker && !input.e4Line) {
    // JUDGE-SIM-TEST-IN-RECEIPT (11-30 · HAND-NAME-GENERAL · WEBHOOK-E4 · CX7 …): the PR's own sim test file ran in the same-head
    // receipt's focused stage and passed — that run IS the sim receipt (같은 head 영수 + focused exit 0 · 대표 not over-strict)
    const withTests = input.prs.filter(p => p.head && (p.simTests ?? []).length);
    if (withTests.length) return { need: 'met',
      rows: withTests.map(p => ({ id: `SIM-TEST-${p.pr}`, text: JSON.stringify({ pr: p.pr, head: p.head!.slice(0, 12), files: p.simTests, ran: 'same-head receipt focused · pass' }) })),
      note: `sim 시험 파일(같은 head 영수 focused 통과) ${withTests.map(p => `#${p.pr} ${p.simTests!.join('·')}`).join(' / ')}` };
  }
  if (marker) {
    if (input.e4Line) return { need: 'met', rows: [{ id: 'E4-RUN', text: input.e4Line }], note: `E4 합성 사건 영수 (${/runId (\S+)/u.exec(input.e4Line)?.[1] ?? 'evidence-run'} rc 0)` };
    const diffReadFailed = input.prs.some(p => p.diffReadFailed === true);
    const diffWhy = (diffReadFailed
      ? ' · PR diff 읽기 실패'
      : diffOver
        ? ` · PR diff 장면 ${diffOver}개 > 상한 ${policy.diffScenesMax}`
        : ' · PR diff 에 등록 장면 없음') + ' · 같은 head 영수 focused 에 PR 의 시뮬 시험 파일 없음';
    return { need: 'missing', why: `완료조건이 시뮬/합성 사건 꼴(«${marker}») — 같은 칸 E4 실행 영수 또는 장면 id 를 적은 sim world 영수 없음${diffWhy}`, request: fill(policy.request.e4, '') };
  }
  return { need: 'none' };
}
