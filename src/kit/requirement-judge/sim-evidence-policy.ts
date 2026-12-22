import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { isRecord } from '../../primitives/guards.js';
import { principlesLiveMarkers, principlesSyntheticMarkers } from '../principles-lint/index.js';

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

export const markerIn = (lower: string, m: string): boolean => {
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
