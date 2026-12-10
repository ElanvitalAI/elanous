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
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { receiptNameBindsPrHead, receiptNameParts } from '../../land-graph/pr-binding.js';
import { preexistingOnly } from '../../land-graph/receipt-rules.js';
import type { SimWorldSummary } from '../../ux-sim/sim-world/types.js';
import { principlesLiveMarkers, principlesSyntheticMarkers } from '../principles-lint/index.js';
import type { BoardEvidence } from './index.js';

export interface SimEvidencePolicy {
  readonly roots: readonly string[];
  readonly runIdBinding: string;
  readonly minSeeds: number;
  readonly engines: readonly string[];
  readonly passVerdicts: readonly string[];
  readonly markers: readonly string[];
  readonly request: { readonly scene: string; readonly e4: string };
  /** SIM-RECEIPT-CARRY: where a PR-bound run's summary.json is copied (one of `roots` · YAML gives its index) · `host` = the
   *  host whose judge reads it — «hq» = the resource-facts HQ host (off that host the copy goes over ssh) · null root = none. */
  readonly publish: { readonly root: string | null; readonly host: string | null };
  /** JUDGE-SCENE-FROM-PR-DIFF: where a PR registers a scene (pack yaml · expect json · scene code) — a criterion that reads as a
   *  sim and names no scene takes the scenes the PR's own diff touches under these paths · `diffScenesMax` caps them (over = none). */
  readonly scenePaths: readonly string[];
  readonly diffScenesMax: number;
  /** JUDGE-SIM-TEST-IN-RECEIPT: a PR-own file is a sim test when it ends in `.test.ts` and starts with one of `paths` or ends in
   *  one of `suffixes` — run by the same-head receipt's focused stage, passed, it is the sim receipt of a criterion naming no scene. */
  readonly simTests: { readonly paths: readonly string[]; readonly suffixes: readonly string[] };
  /** JUDGE-SYNTHETIC-AS-LIVE (대표 11-30): the E4 line layers that count · the live-measurement markers · whether a cell citing no
   *  PR closes on its own E4 line when its criterion reads as a sim/synthetic event or a live measurement. */
  readonly syntheticAsLive: { readonly layers: readonly string[]; readonly liveMarkers: readonly string[]; readonly noPrCell: boolean };
  /** JUDGE-MAIN-RED-NOT-BLOCKING: `knownRedVerdicts` = verdicts that mean «registered red on main» (xfail) · `baselineRunId` = the
   *  run id prefix of a main baseline run («main-{head12}» · same roots) — counts only on a main commit that does not carry the PR. */
  readonly mainRed: { readonly knownRedVerdicts: readonly string[]; readonly baselineRunId: string };
  /** JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: `verdicts` = runner failures (no measurement) · `retryMax` = butler re-runs on another
   *  host before ONE card · `cardTo` = the seat that owns the sim runner hosts. */
  readonly infra: { readonly verdicts: readonly string[]; readonly retryMax: number; readonly cardTo: string };
}
const defaultSyntheticMarkers = (): readonly string[] => {
  const fromPrinciples = principlesSyntheticMarkers();
  return fromPrinciples.length ? fromPrinciples : ['시뮬', '시험 우주', '합성 사건', '합성 이벤트', '합성 주입', 'sim world', 'synthetic event'];
};
export const DEFAULT_SIM_POLICY: SimEvidencePolicy = {
  roots: ['~/.elanous-test'], runIdBinding: '{pr}-{head12}', minSeeds: 5, engines: ['legacy', 'graph'], passVerdicts: ['pass', 'promoted'],
  markers: defaultSyntheticMarkers(),
  request: { scene: 'eln --test sim world run {world} --seed {seed} --engine both --only {scene} --run-id {pr}-{head12}-s{seed}-{scene}', e4: 'eln release checklist evidence run {cell}' },
  publish: { root: null, host: null },
  scenePaths: ['src/ux-sim/worlds/', 'src/ux-sim/sim-world/'], diffScenesMax: 6,
  simTests: { paths: ['src/ux-sim/'], suffixes: ['.sim.test.ts', '-sim.test.ts'] },
  syntheticAsLive: { layers: ['test', 'sim'], liveMarkers: [], noPrCell: false },
  mainRed: { knownRedVerdicts: ['xfail'], baselineRunId: 'main-{head12}' },
  infra: { verdicts: ['infra-error'], retryMax: 2, cardTo: 'GUARDIAN' },
};
const policyFile = fileURLToPath(new URL('../../../graphs/policies/judging.yaml', import.meta.url));
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown, d: readonly string[]): readonly string[] => (Array.isArray(v) && v.length && v.every(x => typeof x === 'string' && x.trim()) ? v as string[] : d);

export function loadSimEvidencePolicy(path: string = policyFile): SimEvidencePolicy {
  try {
    const y: unknown = parse(readFileSync(path, 'utf8'));
    const s = isRecord(y) && isRecord(y.sim_evidence) ? y.sim_evidence : null;
    if (!s) return DEFAULT_SIM_POLICY;
    const req = isRecord(s.request) ? s.request : {};
    const pub = isRecord(s.publish) ? s.publish : {};
    const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const roots = strings(s.roots, DEFAULT_SIM_POLICY.roots);
    const pubRoot = typeof pub.root === 'number' && Number.isInteger(pub.root) ? roots.at(pub.root) ?? null : text(pub.root);
    return {
      roots,
      runIdBinding: typeof s.run_id_binding === 'string' && s.run_id_binding.includes('{pr}') && s.run_id_binding.includes('{head12}') ? s.run_id_binding : DEFAULT_SIM_POLICY.runIdBinding,
      minSeeds: typeof s.min_seeds === 'number' && Number.isInteger(s.min_seeds) && s.min_seeds >= 1 ? s.min_seeds : DEFAULT_SIM_POLICY.minSeeds,
      engines: strings(s.engines, DEFAULT_SIM_POLICY.engines),
      passVerdicts: strings(s.pass_verdicts, DEFAULT_SIM_POLICY.passVerdicts),
      markers: strings(s.markers, DEFAULT_SIM_POLICY.markers),
      request: { scene: typeof req.scene === 'string' ? req.scene : DEFAULT_SIM_POLICY.request.scene, e4: typeof req.e4 === 'string' ? req.e4 : DEFAULT_SIM_POLICY.request.e4 },
      publish: { root: pubRoot, host: text(pub.host) },
      scenePaths: strings(s.scene_paths, DEFAULT_SIM_POLICY.scenePaths),
      simTests: { paths: strings(isRecord(s.sim_tests) ? s.sim_tests.paths : undefined, DEFAULT_SIM_POLICY.simTests.paths), suffixes: strings(isRecord(s.sim_tests) ? s.sim_tests.suffixes : undefined, DEFAULT_SIM_POLICY.simTests.suffixes) },
      diffScenesMax: typeof s.diff_scenes_max === 'number' && Number.isInteger(s.diff_scenes_max) && s.diff_scenes_max >= 1 ? s.diff_scenes_max : DEFAULT_SIM_POLICY.diffScenesMax,
      syntheticAsLive: (() => {
        const l = isRecord(s.synthetic_as_live) ? s.synthetic_as_live : {};
        const d = DEFAULT_SIM_POLICY.syntheticAsLive;
        const layers = strings(l.layers, d.layers).filter(x => /^[a-z][a-z-]*$/u.test(x));
        const liveFallback = l.no_pr_cell === true ? principlesLiveMarkers() : d.liveMarkers;
        return { layers: layers.length ? layers : d.layers, liveMarkers: Array.isArray(l.live_markers) ? strings(l.live_markers, liveFallback) : liveFallback, noPrCell: l.no_pr_cell === true };
      })(),
      mainRed: (() => {
        const m = isRecord(s.main_red) ? s.main_red : {};
        const d = DEFAULT_SIM_POLICY.mainRed;
        const known = Array.isArray(m.known_red_verdicts) && m.known_red_verdicts.every(x => typeof x === 'string') ? m.known_red_verdicts as string[] : d.knownRedVerdicts;
        // a pass verdict is never «red»
        return { knownRedVerdicts: known.filter(v => !['pass', 'promoted'].includes(v)),
          baselineRunId: typeof m.baseline_run_id === 'string' && m.baseline_run_id.includes('{head12}') && !m.baseline_run_id.includes('{pr}') ? m.baseline_run_id : d.baselineRunId };
      })(),
      infra: (() => {
        const i = isRecord(s.infra) ? s.infra : {};
        const d = DEFAULT_SIM_POLICY.infra;
        return { verdicts: strings(i.verdicts, d.verdicts).filter(v => !['pass', 'promoted'].includes(v)),
          retryMax: typeof i.retry_max === 'number' && Number.isInteger(i.retry_max) && i.retry_max >= 0 ? i.retry_max : d.retryMax,
          cardTo: typeof i.card_to === 'string' && /^[A-Z][A-Z0-9-]*$/u.test(i.card_to) ? i.card_to : d.cardTo };
      })(),
    };
  } catch { return DEFAULT_SIM_POLICY; }
}

const markerIn = (lower: string, m: string): boolean => {
  const k = m.toLowerCase();
  // an ASCII word marker («live») matches as a word only (not «deliver» · «olive»)
  return /^[a-z0-9 ]+$/u.test(k) ? new RegExp(`(^|[^a-z0-9])${k.replace(/ /gu, '\\s+')}($|[^a-z0-9])`, 'u').test(lower) : lower.includes(k);
};
/** JUDGE-SYNTHETIC-AS-LIVE: the marker a criterion reads by — a sim / synthetic event (`markers`) or a live measurement
 *  (`syntheticAsLive.liveMarkers`) · null = neither. */
export function syntheticOrLiveMarker(criterion: string, policy: Pick<SimEvidencePolicy, 'markers' | 'syntheticAsLive'> = loadSimEvidencePolicy()): string | null {
  const lower = criterion.toLowerCase();
  return policy.markers.find(m => markerIn(lower, m)) ?? policy.syntheticAsLive.liveMarkers.find(m => markerIn(lower, m)) ?? null;
}

let sceneIndexMemo: ReadonlyMap<string, string> | null = null;
/** Registered scene id → world, from the world packs (src/ux-sim/worlds/sim-world-<world>.yaml · the kernel's own loader). */
export function simSceneIndex(): ReadonlyMap<string, string> {
  if (sceneIndexMemo) return sceneIndexMemo;
  const out = new Map<string, string>();
  try {
    // deferred: the kernel module is only needed to read the packs
    const kernel = require('../../ux-sim/sim-world/kernel.js') as typeof import('../../ux-sim/sim-world/kernel.js');
    const { SIM_WORLD_IDS } = require('../../ux-sim/sim-world/types.js') as typeof import('../../ux-sim/sim-world/types.js');
    for (const world of SIM_WORLD_IDS) {
      try { for (const row of kernel.loadSimWorldPack(world, kernel.SIM_WORLD_PACK_ROOT).scenarios) out.set(row.id, world); } catch { /* a pack absent on this checkout */ }
    }
  } catch { /* no kernel → no registered scenes */ }
  sceneIndexMemo = out;
  return out;
}

/** The registered scene ids that appear as whole tokens in `text` (registry ∩ text · no pattern guessing). */
export function scenesNamed(text: string, index: ReadonlyMap<string, string>): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const id of index.keys()) {
    let at = text.indexOf(id);
    while (at >= 0) {
      const before = text[at - 1] ?? ' '; const after = text[at + id.length] ?? ' ';
      if (!/[A-Za-z0-9_-]/u.test(before) && !/[A-Za-z0-9_-]/u.test(after)) { out.push(id); break; }
      at = text.indexOf(id, at + 1);
    }
  }
  return out.sort();
}

/** The sim world a repo-relative scene/pack/expect file belongs to (null = shared or non-world path). */
function worldOfScenePath(path: string, worlds: ReadonlySet<string>): string | null {
  const pack = /^src\/ux-sim\/worlds\/sim-world-([a-z0-9-]+)\.yaml$/u.exec(path)?.[1];
  if (pack && worlds.has(pack)) return pack;
  const shard = /^src\/ux-sim\/worlds\/packs\/([a-z0-9-]+)\//u.exec(path)?.[1];
  if (shard && worlds.has(shard)) return shard;
  const expectFile = /^src\/ux-sim\/worlds\/expect\/([a-z0-9-]+)(?:\.json|\/)/u.exec(path)?.[1];
  if (expectFile && worlds.has(expectFile)) return expectFile;
  const codeDir = /^src\/ux-sim\/sim-world\/([a-z0-9-]+)\//u.exec(path)?.[1];
  if (codeDir && worlds.has(codeDir)) return codeDir;
  return null;
}

/**
 * World-scoped scene extraction over a PR's own unified diff (`ownChangeLines`).
 * Files belonging to a specific sim world (`src/ux-sim/sim-world/<w>/...`, pack/expect for `<w>`) only match scenes
 * registered in `<w>` so short identifiers in another world (e.g. `const C2` in `memory/recall-jev-live.ts` colliding
 * with `capsule-events/C2`) never bind a foreign world's scene. When `policy` is given, only files under `policy.scenePaths`
 * are scanned; without `policy`, headerless test snippets fall back to flat `scenesNamed`.
 */
export function scenesInOwnDiff(ownChange: string, index: ReadonlyMap<string, string>, policy?: Pick<SimEvidencePolicy, 'scenePaths'>): string[] {
  if (!ownChange) return [];
  const lines = ownChange.split('\n');
  if (!lines.some(l => l.startsWith('diff --git '))) return policy ? [] : scenesNamed(ownChange, index);
  const worlds = new Set(index.values());
  const byWorld = new Map<string, Map<string, string>>();
  for (const [id, world] of index) {
    let sub = byWorld.get(world);
    if (!sub) { sub = new Map(); byWorld.set(world, sub); }
    sub.set(id, world);
  }
  const found = new Set<string>();
  let on = false;
  let activeIndex: ReadonlyMap<string, string> = index;
  let bucket: string[] = [];
  const flush = () => {
    if (!bucket.length) return;
    for (const id of scenesNamed(bucket.join('\n'), activeIndex)) found.add(id);
    bucket = [];
  };
  for (const l of lines) {
    if (l.startsWith('diff --git ')) {
      flush();
      const path = /^diff --git a\/(\S+) b\//u.exec(l)?.[1] ?? '';
      on = !path.endsWith('.test.ts') && (policy ? policy.scenePaths.some(p => path.startsWith(p)) : true);
      const w = worldOfScenePath(path, worlds);
      activeIndex = w ? (byWorld.get(w) ?? new Map()) : index;
      continue;
    }
    if (!on || l.startsWith('+++') || l.startsWith('---')) continue;
    if (l.startsWith('+') || l.startsWith('-')) bucket.push(l.slice(1));
  }
  flush();
  return [...found].sort();
}

/**
 * JUDGE-SCENE-FROM-PR-DIFF (11-30 01:4x · greens 1/h): the registered scene ids on the PR's OWN changed lines (`ownChange` =
 * src/kit/smart-merge/delta.ts ownChangeLines) inside the files under `policy.scenePaths` — a pack row `- id: X`, an expect key
 * `"<world>/X"`, the scene's own code. File headers and context are not read; a prose mention elsewhere never binds a scene.
 */
export function diffScenesOf(ownChange: string, index: ReadonlyMap<string, string>, policy: Pick<SimEvidencePolicy, 'scenePaths'> = loadSimEvidencePolicy()): string[] {
  return scenesInOwnDiff(ownChange, index, policy);
}

/** JUDGE-SIM-TEST-IN-RECEIPT: the PR's own sim test files that its receipt's focused stage ran — only when that stage passed
 *  (raw pass > 0 ∧ fail 0, or the step exit 0). `files` = the PR's files · `focused` = receipt.json `focused`.
 *  JUDGE-MAIN-RED-NOT-BLOCKING: a focused stage whose every failure also fails on main (pregate focusedBaseline · newFailures [] ·
 *  FOCUSED_PREEXISTING_ONLY) passed for this PR — the same «focused exit 0» done-when.ts and the land graph read. */
export function simTestsInReceipt(files: readonly string[] | null, focused: readonly string[] | undefined, result: { readonly pass: number; readonly fail: number } | { readonly exit: number } | null, stepExit: number | null | undefined,
  policy: Pick<SimEvidencePolicy, 'simTests'> = loadSimEvidencePolicy(), baseline?: { readonly mine: number; readonly newFailures: readonly string[] } | null): string[] {
  if (!files?.length || !focused?.length) return [];
  const passed = (result && 'pass' in result ? result.pass > 0 && result.fail === 0 : result && 'exit' in result ? result.exit === 0 : false) || stepExit === 0 || preexistingOnly(baseline);
  if (!passed) return [];
  const ran = new Set(focused);
  const isSim = (f: string) => f.endsWith('.test.ts') && (policy.simTests.paths.some(p => f.startsWith(p)) || policy.simTests.suffixes.some(x => f.endsWith(x)));
  return [...new Set(files.filter(f => isSim(f) && ran.has(f)))].sort();
}

export interface SimSummaryIn { readonly runId: string; readonly summary: Pick<SimWorldSummary, 'scenarios'> & Partial<SimWorldSummary> }

export const SIM_E4_PREFIX = 'E4 sim receipt — ';

/** Render only the desk's successful, pinned execution. Checklist text is a pointer to this record. */
export function simE4Receipt(job: import('../gate-desk/index.js').Job, scope: { cell: string; version: string; pr: number; head: string }): string | null {
  const { cell, version, pr, head } = scope;
  const { world, scene } = job.params;
  if (job.kind !== 'sim-scene' || job.by !== 'JUDGE-BUTLER' || job.status !== 'done' || job.result?.rc !== 0 ||
      !/^[a-f0-9]{40}$/u.test(head) || job.result.simHead !== head ||
      job.params.cell !== cell || job.params.version !== version || job.params.pr !== String(pr) || job.params.head !== head ||
      !/^sim-scene-[a-f0-9]{16}$/u.test(job.key) || !Number.isSafeInteger(job.attempt) || job.attempt < 1 ||
      ![cell, version, world, scene].every(s => typeof s === 'string' && /^[\w.-]+$/u.test(s))) return null;
  return `${SIM_E4_PREFIX}${job.key}/${job.attempt} · 칸 ${cell} · 판 ${version} · pr=${pr} · head=${head} · ${world}/${scene} · rc 0`;
}

/** Parse one rendered E4 receipt line back into its scope · a malformed (damaged, truncated, hand-written) line is null. */
export function parseSimE4Receipt(line: string): { key: string; attempt: number; cell: string; version: string; pr: number; head: string; world: string; scene: string } | null {
  const m = /^E4 sim receipt — (sim-scene-[a-f0-9]{16})\/(\d+) · 칸 ([\w.-]+) · 판 ([\w.-]+) · pr=(\d+) · head=([a-f0-9]{40}) · ([\w.-]+)\/([\w.-]+) · rc 0$/u.exec(line.trim());
  if (!m) return null;
  const attempt = Number(m[2]); const pr = Number(m[5]);
  if (!Number.isSafeInteger(attempt) || attempt < 1 || !Number.isSafeInteger(pr)) return null;
  return { key: m[1]!, attempt, cell: m[3]!, version: m[4]!, pr, head: m[6]!, world: m[7]!, scene: m[8]! };
}

/** True only when every required scene has a well-formed receipt line scoped to THIS cell, version and the PR's current landed head
 *  — a mere SIM_E4_PREFIX, a damaged line, another cell/version, or an old head does not count (the green re-run goes ahead). */
export function currentSimE4Receipts(evidence: string, scope: { cell: string; version: string; prs: readonly { pr: number; head: string }[]; scenes: readonly { world: string; scene: string }[] }): boolean {
  if (!scope.scenes.length) return false;
  const rs = evidence.split(/\r?\n/u).map(parseSimE4Receipt).filter((r): r is NonNullable<typeof r> => !!r &&
    r.cell === scope.cell && r.version === scope.version && scope.prs.some(p => p.pr === r.pr && p.head === r.head));
  return scope.scenes.every(s => rs.some(r => r.world === s.world && r.scene === s.scene));
}

/** Validate a fresh seed returned by the desk runner on its explicitly pinned checkout. */
export function passingSimSeed(text: string | undefined, expected: { runId: string; head: string; scene: string; world: string; seed: number }, policy: SimEvidencePolicy): boolean {
  if (!text) return false;
  try {
    const s = JSON.parse(text) as SimWorldSummary;
    return s.schema === 'sim-world.summary/1' && s.ok === true && s.runId === expected.runId &&
      s.sourceHead === expected.head && s.seed === expected.seed && s.scenarios.length === policy.engines.length &&
      policy.engines.every(engine => s.scenarios.some(r => r.engine === engine && r.world === expected.world &&
        r.scenario === expected.scene && r.seed === expected.seed && policy.passVerdicts.includes(r.verdict)));
  } catch { return false; }
}

/** JUDGE-SCENE-FAIL-REASON (12-10 · 15 cells «no-receipt» for 10 h): a pinned (version-scoped) seed that did not pass, with WHY.
 *  The desk used to say only «sim receipt missing or invalid for the pinned checkout» and kept no summary, so the butler read
 *  «no receipt» and re-ran the same head every retry window — while the runs were measured: the scene at that head still
 *  expected RED (a C1 baseline · the implementation not in that head). `bound` = the summary is this run's (schema · run id ·
 *  source head · seed) — a bound failing summary is a real verdict the judge may read (unmet → the writer), never a pass. */
export type ScopedSeedVerdict = { readonly pass: true } | { readonly pass: false; readonly bound: boolean; readonly expectsRed: boolean; readonly why: string };
export function scopedSeedVerdict(text: string | undefined, expected: { runId: string; head: string; scene: string; world: string; seed: number }, policy: SimEvidencePolicy): ScopedSeedVerdict {
  if (!text) return { pass: false, bound: false, expectsRed: false, why: 'no summary.json from the run' };
  let s: SimWorldSummary;
  try { s = JSON.parse(text) as SimWorldSummary; } catch { return { pass: false, bound: false, expectsRed: false, why: 'summary.json unreadable' }; }
  if (passingSimSeed(text, expected, policy)) return { pass: true };
  const bound = s.schema === 'sim-world.summary/1' && s.runId === expected.runId && s.sourceHead === expected.head && s.seed === expected.seed;
  if (!bound) return { pass: false, bound: false, expectsRed: false, why: `summary not bound to this run (run id ${String(s.runId)} · source head ${String(s.sourceHead ?? '-').slice(0, 12)} · seed ${String(s.seed)})` };
  const recs = (Array.isArray(s.scenarios) ? s.scenarios : []).filter(r => r.scenario === expected.scene && r.world === expected.world);
  const list = recs.map(r => `${r.verdict}@${r.engine}${r.observedReason ? `(${String(r.observedReason).slice(0, 60)})` : ''}`).join(' ');
  const expectsRed = recs.length > 0 && recs.every(r => r.expected === 'red');
  return { pass: false, bound: true, expectsRed,
    why: `${list || 'no record of the scene'}${expectsRed ? ' — the scene at this head still expects RED (baseline only · the implementation is not in this head)' : ''}` };
}

/** JUDGE-MAIN-RED-NOT-BLOCKING: the main commit (12 hex) a main baseline run id names (`main_red.baseline_run_id`) · null = not one. */
export function mainBaselineHead(runId: string, policy: Pick<SimEvidencePolicy, 'mainRed'> = loadSimEvidencePolicy()): string | null {
  const [pre, post] = policy.mainRed.baselineRunId.split('{head12}') as [string, string | undefined];
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const m = new RegExp(`^${esc(pre)}([0-9a-f]{12})${esc(post ?? '')}(?:-|$)`, 'iu').exec(runId);
  return m ? m[1]!.toLowerCase() : null;
}

/** JUDGE-MAIN-RED-NOT-BLOCKING ③: sim world summaries a PR comment / body carries verbatim (a fenced JSON block of
 *  `schema: sim-world.summary/1` with its runId and scenarios — what `eln --test sim world run` writes). Only the shape is read
 *  here; whether a run id binds the PR head is assessSimEvidence's (the same run_id_binding as every summary on disk). */
export function simSummariesInText(text: string | null | undefined): SimSummaryIn[] {
  if (!text) return [];
  const out: SimSummaryIn[] = [];
  const take = (v: unknown) => {
    if (!isRecord(v) || v.schema !== 'sim-world.summary/1' || typeof v.runId !== 'string' || !Array.isArray(v.scenarios)) return;
    out.push({ runId: v.runId, summary: v as unknown as SimSummaryIn['summary'] });
  };
  for (const m of text.matchAll(/```[a-z]*\r?\n([\s\S]*?)```/giu)) {
    try { const v: unknown = JSON.parse(m[1]!); if (Array.isArray(v)) v.forEach(take); else take(v); } catch { /* not JSON */ }
  }
  return out;
}

/** JUDGE-MAIN-RED-NOT-BLOCKING: a scene red for this PR that main shows red the same way — not this cell's gap. `basis` =
 *  «expect-red» (registered red on main · xfail) or the main baseline commit(s) («main-<head12>»). */
export interface MainRedScene { readonly scene: string; readonly world: string | null; readonly pr: number; readonly head: string; readonly verdicts: readonly string[]; readonly reasons: readonly string[]; readonly basis: readonly string[] }
const expand = (root: string): string => (root.startsWith('~/') ? join(homedir(), root.slice(2)) : root);
/** SUPERVISORS-EXECUTE-NOT-PROPOSE: the test universe a self-run writes into — the first sim_evidence root (resolved), so the
 *  reader below finds its summaries. */
export const simEvidenceRunRoot = (policy: SimEvidencePolicy = loadSimEvidencePolicy()): string => expand(policy.roots[0] ?? DEFAULT_SIM_POLICY.roots[0]!);

/** Live reader: <root>/sim-world/<runId>/summary.json for runIds shaped like a PR-head binding («<digits>-<hex12>…») or a main
 *  baseline (`main_red.baseline_run_id` · «main-<hex12>…»). */
export function readSimSummaries(policy: SimEvidencePolicy = loadSimEvidencePolicy()): SimSummaryIn[] {
  const out: SimSummaryIn[] = [];
  for (const root of policy.roots) {
    const dir = join(expand(root), 'sim-world');
    if (!existsSync(dir)) continue;
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const runId of names) {
      if (!/^\d+-[0-9a-f]{12}/iu.test(runId) && !mainBaselineHead(runId, policy)) continue;
      try {
        const summary = JSON.parse(readFileSync(join(dir, runId, 'summary.json'), 'utf8')) as SimSummaryIn['summary'];
        if (Array.isArray(summary?.scenarios)) out.push({ runId, summary });
      } catch { /* unreadable summary = not evidence */ }
    }
  }
  return out;
}

export interface SimPrIn { readonly pr: number; readonly head: string | null; /** registered scene ids its body names (collector) */ readonly scenes?: readonly string[];
  /** JUDGE-SCENE-FROM-PR-DIFF: registered scene ids its own diff registers/changes (collector diffScenesOf) — read only when the
   *  criterion reads as a sim, names no scene and the cell has no E4 line (never makes a non-sim criterion stricter). */
  readonly diffScenes?: readonly string[];
  /** JUDGE-SCENE-FAIL-CLOSED-FU: PR diff read failed (ownChange threw or returned null) — refused explicitly. */
  readonly diffReadFailed?: boolean;
  /** JUDGE-SIM-TEST-IN-RECEIPT: its own sim test files the same-head receipt's focused stage ran and passed (collector) — read
   *  under the same condition as diffScenes, after them. */
  readonly simTests?: readonly string[] }
export interface SimEvidenceInput { readonly cellId: string; readonly criterion: string; /** the cell's E4 run line (done-when simEvidenceLine) */ readonly e4Line: string | null; readonly prs: readonly SimPrIn[]; readonly requiredScenes?: readonly string[] }
export type SimEvidenceResult =
  | { readonly need: 'none' }
  | { readonly need: 'met'; readonly rows: BoardEvidence[]; readonly note: string; /** scenes red on main the same way (no gap · routed to a main-red cell) */ readonly mainRed?: readonly MainRedScene[] }
  | { readonly need: 'missing'; readonly why: string; readonly request: string; readonly passedRows?: readonly BoardEvidence[];
      /** JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: every gap is a scene short only by runner failures — retry / infra card, never a refusal. */
      readonly infra?: { readonly scenes: readonly string[]; readonly records: number };
      /** SUPERVISORS-EXECUTE-NOT-PROPOSE: the runs that would close it — scenes (world · scene) bound to the PR head the runIds
       *  must carry · absent = the cell's own E4 run (`request.e4`). */
      readonly runs?: { readonly pr: number; readonly head: string; readonly scenes: ReadonlyArray<{ readonly world: string; readonly scene: string }> } };

/** SIM-RECEIPT-CARRY: may a receipt measured on `receiptHead` (12 hex · from its run id) stand for PR `pr`'s landed `head`?
 *  The live port is src/kit/smart-merge/delta.ts carryProofAt — ancestor · only merge commits after it · PR-own lines identical. */
export type SimCarry = (receiptHead: string, pr: number, head: string) => { readonly ok: boolean; readonly reason?: string };

/** Pure: does the cell carry the sim / synthetic-event receipt its criterion asks for? */
export function assessSimEvidence(input: SimEvidenceInput, deps: { summaries: readonly SimSummaryIn[]; index?: ReadonlyMap<string, string>; policy?: SimEvidencePolicy; carries?: SimCarry;
  /** JUDGE-MAIN-RED-NOT-BLOCKING: does main commit `main12` NOT carry PR `pr`@`head` (src/kit/smart-merge/delta.ts landedIn)? Only
   *  such a main run is a baseline for this PR · absent = no main baseline is read (registered xfail still is). */
  mainIndependent?: (main12: string, pr: number, head: string) => boolean }): SimEvidenceResult {
  const policy = deps.policy ?? loadSimEvidencePolicy();
  const index = deps.index ?? simSceneIndex();
  if (input.requiredScenes?.length === 0) return { need: 'none' };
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
  const bound = deps.summaries.flatMap(s => input.prs.flatMap(p => {
    if (receiptNameBindsPrHead(s.runId, p.pr, p.head, policy.runIdBinding)) return [{ ...s, pr: p.pr, head: p.head!, carriedFrom: null as string | null }];
    const parts = receiptNameParts(s.runId, policy.runIdBinding);
    if (!parts || parts.pr !== p.pr || !p.head || !deps.carries) return [];
    const key = `${parts.head12}\0${p.pr}\0${p.head}`;
    if (!memo.has(key)) { let c: ReturnType<SimCarry>; try { c = deps.carries(parts.head12, p.pr, p.head); } catch (e) { c = { ok: false, reason: String(e).slice(0, 120) }; } memo.set(key, c); }
    const c = memo.get(key)!;
    if (c.ok) return [{ ...s, pr: p.pr, head: p.head, carriedFrom: parts.head12 }];
    refusedCarry.push({ s, head12: parts.head12, reason: c.reason ?? 'PR-own change differs' });
    return [];
  }));
  const first = input.prs.find(p => p.head);
  const fill = (t: string, scene: string) => t.replaceAll('{world}', index.get(scene) ?? '<world>').replaceAll('{scene}', scene).replaceAll('{cell}', input.cellId)
    .replaceAll('{pr}', String(first?.pr ?? '<pr>')).replaceAll('{head12}', first?.head?.slice(0, 12) ?? '<head12>').replaceAll('{seed}', '1..' + policy.minSeeds);
  // JUDGE-MAIN-RED-NOT-BLOCKING: main baseline runs (same roots · «main-<head12>…»), read once
  const mainRuns = deps.summaries.map(s => ({ s, main12: mainBaselineHead(s.runId, policy) })).filter((x): x is { s: SimSummaryIn; main12: string } => !!x.main12);
  const indep = new Map<string, boolean>();
  const independent = (main12: string, pr: number, head: string): boolean => {
    if (!deps.mainIndependent) return false;
    const k = `${main12}\0${pr}\0${head}`;
    if (!indep.has(k)) { let ok = false; try { ok = deps.mainIndependent(main12, pr, head); } catch { ok = false; } indep.set(k, ok); }
    return indep.get(k)!;
  };
  if (named.length) {
    const gaps: string[] = []; const rows: BoardEvidence[] = []; const notes: string[] = []; const mainRed: MainRedScene[] = [];
    const infraScenes: string[] = []; let infraRecords = 0;
    for (const scene of named) {
      const all = bound.flatMap(b => (b.summary.scenarios ?? []).filter(r => r.scenario === scene && (!input.requiredScenes || r.world === index.get(scene))).map(r => ({ r, runId: b.runId, carriedFrom: b.carriedFrom })));
      // JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: a runner failure measured nothing — it is set aside, never counted as the scene's regression
      const recs = all.filter(x => !policy.infra.verdicts.includes(x.r.verdict));
      const slot = (list: typeof recs, sd: number, e: string): boolean => list.some(x => x.r.seed === sd && x.r.engine === e);
      const infraRecs = all.filter(x => policy.infra.verdicts.includes(x.r.verdict) && !slot(recs, x.r.seed, x.r.engine));
      const infraGap = (why: string): void => { gaps.push(why); infraScenes.push(scene); infraRecords += infraRecs.length; };
      if (!recs.length && infraRecs.length) {
        infraGap(`장면 ${scene} 인프라 오류 ${infraRecs.length} (${[...new Set(infraRecs.map(x => `${x.r.verdict}@${x.r.engine}·s${x.r.seed}`))].slice(0, 3).join(' ')}) — 측정 없음 · 회귀 아님`);
        continue;
      }
      if (!recs.length) {
        const old = refusedCarry.filter(x => (x.s.summary.scenarios ?? []).some(r => r.scenario === scene));
        const why = old.length ? ` · 옛 head ${[...new Set(old.map(x => x.head12))].sort().join('·')} 영수 승계 불가 — ${[...new Set(old.map(x => x.reason))].join(' · ')}` : '';
        gaps.push(`장면 ${scene} 영수 없음(같은 PR head 의 sim world summary${why})`); continue;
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
        const hit = mainRuns.find(m => independent(m.main12, prOf.pr, prOf.head) && (m.s.summary.scenarios ?? []).some(r => r.scenario === scene && r.engine === x.r.engine &&
          r.verdict === x.r.verdict && (r.observedReason ?? null) === (x.r.observedReason ?? null)));
        if (hit) basis.add(`main-${hit.main12}`);
        return !!hit;
      };
      if (bad.length && prOf && bad.every(onMain)) {
        if (infraRecs.length) {
          infraGap(`Scene ${scene} still has ${infraRecs.length} infrastructure errors after matching measured results against main`);
          continue;
        }
        mainRed.push({ scene, world: index.get(scene) ?? null, pr: prOf.pr, head: prOf.head, verdicts: [...new Set(bad.map(x => x.r.verdict))].sort(),
          reasons: [...new Set(bad.map(x => x.r.observedReason ?? '').filter(Boolean))].sort(), basis: [...basis].sort() });
        rows.push({ id: `SIM-MAINRED-${scene}`, text: JSON.stringify({ scene, world: index.get(scene) ?? null, mainRed: true, basis: [...basis].sort(), red: bad.length, newFailures: 0, runs: [...new Set(recs.map(x => x.runId))].sort() }) });
        notes.push(`${scene} main 기존 빨강 ${bad.length}(${[...basis].sort().join('·')}) — PR 새 실패 0`);
        continue;
      }
      if (bad.length) { gaps.push(`장면 ${scene} regression ${bad.length} (${[...new Set(bad.map(x => `${x.r.verdict}@${x.r.engine}·s${x.r.seed}`))].slice(0, 3).join(' ')})`); continue; }
      // the shortfall is infra only when the infra records COVER the missing slots: counted as if measured, the seeds reach
      // min_seeds and every lacking engine is there — an infra record beside a real gap (another seed · engine) leaves it a gap
      // slot = seed × engine: infra only when every required slot of the counted seeds is passed or infra — a missing seed needs
      // all its engines filled (Terra r2: seeds and engines unioned apart let s5@graph cover s5@legacy)
      const filled = (sd: number, e: string): boolean => slot(good, sd, e) || slot(infraRecs, sd, e);
      const coverSeeds = [...new Set(infraRecs.map(x => x.r.seed))].filter(sd => !seeds.has(sd) && policy.engines.every(e => filled(sd, e)));
      // … and every slot of the passing seeds too (r3: s4 passed on legacy only + s5 infra on both → s4@graph is a real hole)
      const covered = infraRecs.length > 0 && seeds.size + coverSeeds.length >= policy.minSeeds && [...seeds].every(sd => policy.engines.every(e => filled(sd, e)));
      const infraNote = infraRecs.length ? ` · 인프라 오류 ${infraRecs.length} 측정 없음${covered ? '' : '(빈 자리 밖)'}` : '';
      const gapOf = covered ? infraGap : (t: string): void => { gaps.push(t); };
      if (seeds.size < policy.minSeeds) { gapOf(`장면 ${scene} 시드 ${seeds.size}/${policy.minSeeds}${infraNote}`); continue; }
      if (lacking.length) { gapOf(`장면 ${scene} 엔진 ${lacking.join('·')} 없음${infraNote}`); continue; }
      if (covered && [...seeds].some(sd => policy.engines.some(e => !slot(good, sd, e)))) {
        infraGap(`Scene ${scene} still has ${infraRecs.length} infrastructure errors in unmeasured seed and engine slots`);
        continue;
      }
      const runs = [...new Set(recs.map(x => x.runId))].sort();
      rows.push({ id: `SIM-${scene}`, text: JSON.stringify({ scene, world: index.get(scene) ?? null, seeds: [...seeds].sort((a, b) => a - b), engines: [...engines].sort(), regression: 0, runs }) });
      const from = [...new Set(recs.map(x => x.carriedFrom).filter((x): x is string => !!x))].sort();
      notes.push(`${scene} 시드 ${seeds.size}·${[...engines].sort().join('+')}·regression 0${from.length ? ` (승계 ← ${from.join('·')} · PR 고유 변경 동일)` : ''}`);
    }
    const infraOnly = gaps.length > 0 && infraScenes.length === gaps.length;
    if (gaps.length) return { need: 'missing', why: `${infraOnly ? '시뮬 인프라 오류(측정 없음)' : '시뮬 영수 미충족'}${via} — ${gaps.join(' · ')}`, request: named.map(s => fill(policy.request.scene, s)).join(' · '),
      ...(input.requiredScenes ? { passedRows: rows } : {}),
      ...(infraOnly ? { infra: { scenes: infraScenes, records: infraRecords } } : {}),
      ...(first?.head ? { runs: { pr: first.pr, head: first.head, scenes: named.filter(s => index.has(s)).map(scene => ({ world: index.get(scene)!, scene })) } } : {}) };
    return { need: 'met', rows, note: `sim${via} ${notes.join(' / ')}`, ...(mainRed.length ? { mainRed } : {}) };
  }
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

/**
 * SIM-RECEIPT-CARRY: one shared receipt root. A run whose id binds a PR head («<pr>-<head12>…») copies its summary.json to
 * `<publish.root>/sim-world/<runId>/summary.json` — locally when this host is `publish.host` (or none is named), else over
 * ssh to that host — so the judge reads it whichever host or worktree ran it. Never fails the run: returns the line to print.
 */
export function publishSimReceipt(summaryPath: string, runId: string, policy: SimEvidencePolicy = loadSimEvidencePolicy(),
  io: { readonly hqHost?: () => string | null; readonly onPublishHost?: (host: string) => boolean; readonly ssh?: (host: string, remoteCmd: string, input: string) => number } = {}): string | null {
  if (!policy.publish.root || !receiptNameParts(runId, policy.runIdBinding)) return null;
  const host = policy.publish.host === 'hq' ? (io.hqHost ?? hqHostLive)() : policy.publish.host;
  const onHost = !host || (io.onPublishHost ?? onPublishHostLive)(host);
  try {
    if (onHost) {
      const dir = join(expand(policy.publish.root), 'sim-world', runId);
      const to = join(dir, 'summary.json');
      if (resolve(to) === resolve(summaryPath)) return null;
      mkdirSync(dir, { recursive: true });
      copyFileSync(summaryPath, to);
      return `sim receipt published: ${to}`;
    }
    const remoteRoot = policy.publish.root.startsWith('~/') ? `"$HOME"/${shq(policy.publish.root.slice(2))}` : shq(policy.publish.root);
    const remoteDir = `${remoteRoot}/sim-world/${shq(runId)}`;
    const rc = (io.ssh ?? sshLive)(host, `mkdir -p ${remoteDir} && cat > ${remoteDir}/summary.json`, readFileSync(summaryPath, 'utf8'));
    return rc === 0 ? `sim receipt published: ${host}:${policy.publish.root}/sim-world/${runId}/summary.json` : `sim receipt NOT published (ssh ${host} rc ${rc}) — the judge will not see ${runId}`;
  } catch (e) { return `sim receipt NOT published — ${String(e).slice(0, 160)}`; }
}
/** The resource-facts HQ host (src/kit/resource-facts hqHosts) — null when the facts name none (then the copy stays local). */
function hqHostLive(): string | null {
  try { return (require('../resource-facts/route.js') as typeof import('../resource-facts/route.js')).hqHosts()[0] ?? null; } catch { return null; }
}
const shq = (t: string): string => `'${t.replaceAll("'", "'\\''")}'`;
/** This machine is `host` ⇔ `ssh -G <host>` names a hostname that is this machine's hostname or one of its own addresses. */
function onPublishHostLive(host: string): boolean {
  const { hostname, networkInterfaces } = require('node:os') as typeof import('node:os');
  const g = spawnSync('ssh', ['-G', host], { encoding: 'utf8', timeout: 5_000 });
  const target = (g.stdout ?? '').split('\n').find(l => l.startsWith('hostname '))?.slice(9).trim().toLowerCase() ?? host.toLowerCase();
  const me = hostname().toLowerCase();
  if (target === me || target.split('.')[0] === me.split('.')[0]) return true;
  const mine = new Set(Object.values(networkInterfaces()).flatMap(a => a ?? []).map(a => a.address.toLowerCase()));
  if (mine.has(target)) return true;
  const look = spawnSync(process.platform === 'darwin' ? 'dscacheutil' : 'getent', process.platform === 'darwin' ? ['-q', 'host', '-a', 'name', target] : ['ahosts', target], { encoding: 'utf8', timeout: 5_000 });
  const addrs = (look.stdout ?? '').split('\n').map(l => l.replace(/^(ip_address|ipv6_address):\s*/u, '').trim().split(/\s+/u)[0]!.toLowerCase()).filter(Boolean);
  return addrs.some(a => mine.has(a));
}
const sshLive = (host: string, remoteCmd: string, input: string): number =>
  spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, remoteCmd], { input, encoding: 'utf8', timeout: 60_000 }).status ?? 1;
