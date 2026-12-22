// OP-ELAN-BOTTLENECK-DOCTOR — SimKit verification for OP-ELAN-BOTTLENECK-DOCTOR-1:
// Contract OP-ELAN-BOTTLENECK-DOCTOR-1-1: C1 (S1·S3·S4 green · 0 brain wakeups), E1 (out-of-condition inputs keep the fixed
// main result) and U1 (synthetic events inside ctx.universeRoot under a temporary --config-dir) are checked against literals.
// Drives REAL `diagnoseBottleneck`, `loadDoctor`, `cycle`, `verify`, `handoff`, and `CommitmentLedger` against ctx.universeRoot:
//   1) Baseline reproduction & empty/nonmatching inputs return baseline-equivalent empty selection and null prescription (zero side effects)
//   2) Multi-red / large deferred batch deterministically picks earliest red stage in policy.order with 0 brain wakeups (`ignite: false`)
//   3) Policy/risk changes dynamically reshape prescription owner, knob action, and due_at
//   4) Real cycle/verify/handoff completes S1/S3/S4 green with `missed_kpi_drops: 0`
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { extractConfigDirFlag } from '../../../cli/config-dir-flag.js';
import {
  getElanousConfigDir,
  getElanousConfigDirOverride,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { diagnoseBottleneck } from '../../../cli/op-elan-bottleneck-doctor.js';
import type { Facts } from '../../../kit/bottleneck-doctor/index.js';
import { cycle, doctorHome, handoff, verify } from '../../../kit/bottleneck-doctor/cycle.js';
import { livePorts, loadDoctor, reviewHealth } from '../../../kit/bottleneck-doctor/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const readJsonl = <T>(path: string): T[] =>
  existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as T) : [];

function runSeed(root: string, seed: number): Record<string, unknown> | SimWorldScenarioOutcome {
  mkdirSync(root, { recursive: true });
  const config = loadDoctor();
  const baseAt = Date.parse('2026-12-07T00:36:00Z') + seed * 60_000;
  const iso = (ms: number) => new Date(ms).toISOString();

  const makeFacts = (
    at: number,
    metrics: Facts['metrics'],
    phase = 'sim-test',
    sources: Facts['risk']['sources'] = {},
  ): Facts => ({
    at,
    throughputAt: iso(at),
    overloadedHosts: [],
    risk: { at: iso(at), schema: 'risk-phase@1', phase, sources },
    metrics,
  });

  // 1) Baseline reproduction: empty, green, and unrelated metrics produce identical empty baseline without mutations.
  const baseline = { selection: { candidates: [], ignite: false }, prescription: null };
  const emptyRes = diagnoseBottleneck(makeFacts(baseAt, {}), config);
  const greenRes = diagnoseBottleneck(makeFacts(baseAt, {
    idle_with_work: 0,
    stalled_hands: 0,
    pregate_waiting: 0,
    review_tick_health: 0,
    greens_per_hour: 15,
    lands_per_hour: 55,
    'target:greens_per_hour': 10,
    'target:lands_per_hour': 50,
  }), config);
  const unrelatedRes = diagnoseBottleneck(makeFacts(baseAt, { custom_unrelated_metric: 99, noop_flag: 1 }), config);
  if (JSON.stringify(emptyRes) !== JSON.stringify(baseline) ||
      JSON.stringify(greenRes) !== JSON.stringify(baseline) ||
      JSON.stringify(unrelatedRes) !== JSON.stringify(baseline)) {
    return fail('nonmatching or empty input diverged from baseline', JSON.stringify({ emptyRes, greenRes, unrelatedRes }));
  }

  // 2) Deterministic earliest-red selection across large multi-red inputs regardless of insertion order.
  const deferredMetrics = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`deferred_extra_${i}`, i + 1]));
  const multiMetricsA: Facts['metrics'] = {
    ...deferredMetrics,
    lands_per_hour: 2,
    greens_per_hour: 3,
    review_tick_health: 25,
    pregate_waiting: 40,
    idle_with_work: 2,
  };
  const multiMetricsB = Object.fromEntries(Object.entries(multiMetricsA).reverse());
  const diagA = diagnoseBottleneck(makeFacts(baseAt, multiMetricsA), config);
  const diagB = diagnoseBottleneck(makeFacts(baseAt, multiMetricsB), config);
  if (JSON.stringify(diagA) !== JSON.stringify(diagB) ||
      diagA.selection.candidates[0]?.stage !== 'review' ||
      diagA.selection.ignite !== false ||
      diagA.prescription?.owner !== 'REVIEW-LOOP') {
    return fail('multi-red earliest selection was non-deterministic or woke brain unexpectedly', JSON.stringify({ diagA, diagB }));
  }

  // 3) Policy-derived prescription draft (changed policy owner / knob / due_min reflects in output).
  const alteredConfig = {
    ...config,
    policy: { ...config.policy, due_min: 45 },
    risk: {
      ...config.risk,
      bottlenecks: config.risk.bottlenecks.map((row) => row.id === 'idle-hands'
        ? { ...row, owner: 'SYNTH-OWNER', knob: 'synth recover idle' }
        : row),
    },
  };
  const policyDiag = diagnoseBottleneck(makeFacts(baseAt, { idle_with_work: 2 }), alteredConfig);
  if (policyDiag.prescription?.owner !== 'SYNTH-OWNER' ||
      policyDiag.prescription?.action !== 'synth recover idle' ||
      policyDiag.prescription?.due_at !== iso(baseAt + 45 * 60_000)) {
    return fail('prescription draft was not derived from policy', JSON.stringify(policyDiag));
  }

  // 4) Real cycle / verify / handoff execution across S1 (supply), S3 (review health), and S4 (land refusal drops) with 0 brain wakeups.
  let brainWakeups = 0;
  const tickScene = (
    scene: string,
    offsetMin: number,
    metrics: Facts['metrics'],
    sources: Facts['risk']['sources'] = {},
  ) => {
    const home = join(root, scene);
    const at = baseAt + offsetMin * 60_000;
    const facts = makeFacts(at, {
      idle_with_work: 0,
      stalled_hands: 0,
      pregate_waiting: 0,
      review_tick_health: 0,
      greens_per_hour: 14,
      lands_per_hour: 52,
      host_load_per_cpu: 0.7,
      'target:greens_per_hour': 10,
      'target:lands_per_hour': 50,
      ...metrics,
    }, scene, sources);
    const diag = diagnoseBottleneck(facts, config);
    if (diag.selection.ignite) brainWakeups += 1;
    const ports = livePorts(home, at);
    const report = cycle(home, facts, diag.selection.candidates[0], diag.prescription, config.policy, ports);
    handoff(home, verify(home, facts, config.policy, ports), ports);
    return { report, diag };
  };

  // S1: supply bottleneck opens once, stays ongoing on repeated ticks, resolves to done when idle_with_work drops to 0.
  const s1Start = tickScene('s1-supply', 0, { idle_with_work: 2 });
  const s1Repeat = tickScene('s1-supply', 5, { idle_with_work: 2 });
  const s1Done = tickScene('s1-supply', config.policy.due_min + 5, { idle_with_work: 0 });
  const s1Commitments = new CommitmentLedger({ root: join(root, 's1-supply', 'commitments') }).list('COS');
  if (s1Start.diag.selection.candidates[0]?.stage !== 'supply' ||
      s1Start.diag.prescription?.owner !== 'DSP' ||
      s1Start.diag.selection.ignite !== false ||
      s1Repeat.report.outcome !== 'ongoing' ||
      s1Done.report.kpi.missed_kpi_drops !== 0 ||
      s1Commitments[0]?.status !== 'done') {
    return fail('S1 supply cycle did not converge to done cleanly', JSON.stringify({ s1Start: s1Start.report, s1Repeat: s1Repeat.report, s1Commitments }));
  }

  // S3: review bottleneck detected and routed to REVIEW-LOOP without brain wakeup or extra notices.
  const health = reviewHealth(21, 11, 600, config.policy);
  const s3Start = tickScene('s3-review', 0, { review_tick_health: health });
  const s3Repeat = tickScene('s3-review', 5, { review_tick_health: health });
  const s3Commitments = new CommitmentLedger({ root: join(root, 's3-review', 'commitments') }).list('COS');
  const s3Notices = readJsonl<{ to: string }>(join(doctorHome(join(root, 's3-review')), 'notices.jsonl'));
  if (s3Start.diag.selection.candidates[0]?.stage !== 'review' ||
      s3Start.diag.selection.ignite !== false ||
      s3Repeat.report.outcome !== 'ongoing' ||
      s3Commitments[0]?.assignee !== 'REVIEW-LOOP' ||
      s3Notices.length !== 0) {
    return fail('S3 review cycle failed owner routing', JSON.stringify({ diag: s3Start.diag, s3Repeat: s3Repeat.report, s3Commitments, s3Notices }));
  }

  // S4: sustained land KPI drops with synthetic refusal source resolve deterministically to TRAIN-MANAGER with 0 brain wakeups and missed_kpi_drops === 0.
  const landRefusalSources: Facts['risk']['sources'] = {
    land: { ok: true, error: null, raw: null, fields: {}, dists: { refusals: { 'merge-conflict': 8 } } },
  };
  const drops = [18, 12, 9, 21, 17, 23].map((lands, idx) =>
    tickScene('s4-drops', idx * 5, { lands_per_hour: lands }, landRefusalSources));
  if (drops[0]?.diag.selection.candidates[0]?.stage !== 'land' ||
      drops[0]?.diag.selection.candidates[0]?.cause_key !== 'land-merge-conflict' ||
      drops[0]?.diag.prescription?.owner !== 'TRAIN-MANAGER' ||
      drops.some((d) => d.diag.selection.ignite !== false) ||
      drops[0]?.report.outcome !== 'prescribed' ||
      drops.slice(1).some((d) => d.report.outcome !== 'ongoing') ||
      drops.at(-1)?.report.kpi.missed_kpi_drops !== 0 ||
      brainWakeups !== 0) {
    return fail('S4 land drop cycle woke brain or missed KPI drops', JSON.stringify({
      brainWakeups,
      firstDiag: drops[0]?.diag,
      reports: drops.map((d) => d.report),
    }));
  }

  return {
    seed,
    baselineOk: true,
    earliestStage: diagA.selection.candidates[0]?.stage,
    ignite: diagA.selection.ignite,
    s1Status: s1Commitments[0]?.status,
    s3Owner: s3Commitments[0]?.assignee,
    s4Stage: drops[0]?.diag.selection.candidates[0]?.stage,
    s4Owner: drops[0]?.diag.prescription?.owner,
    brainWakeups,
    missedDrops: drops.at(-1)?.report.kpi.missed_kpi_drops,
    e1: JSON.stringify(unrelatedRes),
  };
}

// Fixed, main-compatible literals (never read back from the product).
const E1_OUT_OF_CONDITION = '{"selection":{"candidates":[],"ignite":false},"prescription":null}';
const C1_ROW = ['review', false, 'done', 'REVIEW-LOOP', 'land', 'TRAIN-MANAGER', 0, 0] as const;

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // U1: temporary --config-dir isolation inside the test universe, parsed through the real flag extractor.
  const configDir = join(ctx.universeRoot, 'config-dir');
  mkdirSync(configDir, { recursive: true });
  const parsed = extractConfigDirFlag(['sim', 'run', '--config-dir', configDir]);
  if (parsed.dir !== configDir || JSON.stringify(parsed.argv) !== '["sim","run"]') {
    return fail('U1: --config-dir flag was not extracted', JSON.stringify(parsed));
  }
  const priorDir = getElanousConfigDirOverride();
  const priorSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(parsed.dir, 'flag');
  try {
    if (getElanousConfigDir() !== configDir) {
      return fail('U1: config dir is not isolated to the universe', JSON.stringify({ configDir, got: getElanousConfigDir() }));
    }
    const rows: Record<string, unknown>[] = [];
    for (let k = 0; k < 5; k++) {
      const seed = ctx.seed + k;
      const dir = join(getElanousConfigDir(), `s${seed}`);
      rmSync(dir, { recursive: true, force: true });
      const out = runSeed(dir, seed);
      if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
      const row = out as Record<string, unknown>;
      // C1: S1·S3·S4 GREEN · 0 brain wakeups.
      const c1 = [row.earliestStage, row.ignite, row.s1Status, row.s3Owner, row.s4Stage, row.s4Owner, row.brainWakeups, row.missedDrops];
      if (JSON.stringify(c1) !== JSON.stringify(C1_ROW)) return fail('C1: S1/S3/S4 outcome diverged', JSON.stringify({ seed, c1 }));
      // E1: out-of-condition inputs keep the fixed main result.
      if (row.e1 !== E1_OUT_OF_CONDITION) return fail('E1: out-of-condition result diverged from main', JSON.stringify({ seed, e1: row.e1 }));
      // U1: all three doctor cycles persist state under the configured test root.
      for (const scene of ['s1-supply', 's3-review', 's4-drops']) {
        const state = join(configDir, `s${seed}`, scene, 'loop-agents', 'bottleneck-doctor', 'state.json');
        if (!existsSync(state)) return fail('U1: doctor state is missing from the configured directory', state);
      }
      rows.push(row);
    }
    if (getElanousConfigDir() !== configDir) return fail('U1: config dir drifted during the run', getElanousConfigDir());
    ctx.recorder.event('op-elan-bottleneck-doctor', { rows, contract: ['C1', 'E1', 'U1'], configDir });
    return { ok: true };
  } finally {
    if (priorDir === undefined) resetElanousConfigDir();
    else setElanousConfigDir(priorDir, priorSource);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OP-ELAN-BOTTLENECK-DOCTOR',
    title: 'Real diagnosis selects the earliest red stage without changing nonmatching outcomes',
    run,
  },
];
