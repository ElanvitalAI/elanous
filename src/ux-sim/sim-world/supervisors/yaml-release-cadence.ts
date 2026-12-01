// SIM-WORLD supervisors · YAML-RELEASE-CADENCE-DEF (0.4.3 P1 · 내부 문서 `YAML-SYSTEM` §3 #12 · §7 V1/V2/V3).
// Verifies across 5 seeds × legacy/graph:
//   - YAML-RELEASE-CADENCE-CLOCK: release graph (rehearsal-hard T-4h, go, auto-surgery), release-rocket defaultClock,
//     waiver evaluation, and OPS-RULES prose cadence removal all derive directly from graphs/policies/release-cadence.yaml,
//     and editing only the YAML deterministically shifts every runtime clock (V1) in a fresh isolated universe (V2).
//   - YAML-RELEASE-CADENCE-FAULTS: missing file, inverted ordering (hard rehearsal after cut), security-4 waivable,
//     non-data checklist ledger, and dry-run hard rehearsal substitution all fail closed (V3).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  deriveCadenceClock, deriveClockFromPublishAt, detectOpsRulesProseCadence, evaluateCadenceWaiver,
  isAutoSurgeryDue, loadReleaseCadencePolicy, parseReleaseCadencePolicy, releaseCadencePolicyPath,
  replaceOpsRulesProseCadence, validateHardRehearsalMode,
} from '../../../kit/release-cadence/index.js';
import { createRun, earliestStart, loadRun, releaseSteps, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const SEEDS_DATA: ReadonlyArray<{ version: string; day: string; shiftMin: number }> = [
  { version: '0.4.3', day: '2026-12-01', shiftMin: 30 }, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
  { version: '0.4.4', day: '2026-12-02', shiftMin: 45 }, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
  { version: '0.4.5', day: '2026-12-03', shiftMin: 60 }, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
  { version: '0.4.6', day: '2026-12-04', shiftMin: 75 }, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
  { version: '0.4.7', day: '2026-12-05', shiftMin: 90 }, // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
];

const rowFor = (seed: number) => SEEDS_DATA[((seed - 1) % SEEDS_DATA.length + SEEDS_DATA.length) % SEEDS_DATA.length]!;
const msPerMin = 60_000; // 출처: 내부 문서 `YAML-SYSTEM` §3 #12

function makeShadowDeps(stateRoot: string, now: () => Date, cadence: ReturnType<typeof loadReleaseCadencePolicy>): ExecDeps {
  const probes: ConditionProbes = {
    now, watch: async () => null, mtimeMs: () => null, readJson: () => ({ ok: true }), readLines: () => [],
    cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
    publishedVersions: async () => [], installedVersion: async () => null,
  };
  return {
    now, stateRoot, mode: () => 'shadow', probes, detect: async () => null,
    start: () => 0, alive: () => false, post: () => 'msg#1',
    planOptions: { seatState: stateRoot, repo: stateRoot, instanceRoot: stateRoot, cli: 'elanous', cadence },
  };
}

async function runCadenceClock(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const row = rowFor(ctx.seed);
  const root = join(ctx.universeRoot, `cadence-clock-${ctx.engine}-${ctx.seed}`);
  mkdirSync(root, { recursive: true });

  const shippedText = readFileSync(releaseCadencePolicyPath(), 'utf8');
  const policyA = parseReleaseCadencePolicy(shippedText);
  if (policyA.hardRehearsal.beforePublishMin !== 240 || policyA.checklistLedger.storage !== 'data') { // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
    return fail('shipped cadence policy mismatch', { beforePublishMin: policyA.hardRehearsal.beforePublishMin, storage: policyA.checklistLedger.storage });
  }

  // V1: mutate YAML offsets without touching TS code, write to isolated universe (V2), reload.
  const rawB = parseYaml(shippedText) as Record<string, unknown>;
  const shiftedHardMin = policyA.hardRehearsal.beforePublishMin + row.shiftMin;
  const shiftedAutoMin = policyA.waiver.autoSurgeryBeforePublishMin + row.shiftMin;
  const shiftedCutMin = Math.max(policyA.primary.cutBeforePublishMin, shiftedAutoMin + 30); // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
  const shiftedRehMin = Math.max(policyA.primary.rehearsalBeforePublishMin, shiftedHardMin + 60); // 출처: 내부 문서 `YAML-SYSTEM` §7 V1
  rawB.primary = {
    ...(rawB.primary as Record<string, unknown>),
    cut_before_publish_minutes: shiftedCutMin,
    rehearsal_before_publish_minutes: shiftedRehMin,
    hard_rehearsal_before_publish_minutes: shiftedHardMin,
    auto_surgery_before_publish_minutes: shiftedAutoMin,
  };
  rawB.hard_rehearsal = {
    ...(rawB.hard_rehearsal as Record<string, unknown>),
    before_publish_minutes: shiftedHardMin,
  };
  rawB.waiver = {
    ...(rawB.waiver as Record<string, unknown>),
    auto_surgery_before_publish_minutes: shiftedAutoMin,
  };
  const customYamlPath = join(root, 'release-cadence.yaml');
  writeFileSync(customYamlPath, stringifyYaml(rawB));
  const policyB = loadReleaseCadencePolicy(customYamlPath);

  const noonKst = new Date(`${row.day}T03:00:00.000Z`);
  const clockA = deriveCadenceClock(policyA, noonKst);
  const clockB = deriveClockFromPublishAt(policyB, clockA.publishAt);

  const stepsA = releaseSteps(row.version, clockA, { notesFile: join(root, 'n.md'), prepDir: join(root, 'p') }, { cadence: policyA });
  const stepsB = releaseSteps(row.version, clockB, { notesFile: join(root, 'n.md'), prepDir: join(root, 'p') }, { cadence: policyB });
  const hardA = earliestStart(stepsA.find(s => s.id === 'rehearsal-hard')!, clockA);
  const hardB = earliestStart(stepsB.find(s => s.id === 'rehearsal-hard')!, clockB);
  if (hardA === null || hardB === null || hardA - hardB !== row.shiftMin * msPerMin) {
    return fail('V1 hard-rehearsal shift mismatch', { hardA, hardB, shiftMin: row.shiftMin });
  }

  // Real release-graph run using policyB auto-switches to quick-surgery at the shifted T-autoSurgery boundary.
  const stateRoot = join(root, 'state');
  const triggerAt = new Date(Date.parse(clockB.publishAt) - shiftedAutoMin * msPerMin);
  if (isAutoSurgeryDue(policyA, clockA.publishAt, triggerAt)) {
    return fail('policyA triggered auto-surgery too early', { triggerAt: triggerAt.toISOString(), publishAt: clockA.publishAt });
  }
  if (!isAutoSurgeryDue(policyB, clockB.publishAt, triggerAt)) {
    return fail('policyB failed to trigger auto-surgery at shifted boundary', { triggerAt: triggerAt.toISOString() });
  }
  createRun(stateRoot, {
    version: row.version, quick: true, clock: clockB, profile: 'normal',
    notesFile: join(root, 'n.md'), prepDir: join(root, 'p'),
  }, triggerAt);
  const st = loadRun(stateRoot, row.version)!;
  st.hardStop = { at: triggerAt.toISOString(), by: 'graph', reason: 'soft check failed', step: 'pregate', noncritical: true };
  writeFileSync(join(stateRoot, 'release-graph', row.version, 'state.json'), JSON.stringify(st));
  const summary = await tickRelease(row.version, makeShadowDeps(stateRoot, () => triggerAt, policyB));
  if (!summary.events.some(e => e.kind === 'auto-quick-surgery') || loadRun(stateRoot, row.version)!.profile !== 'quick-surgery') {
    return fail('release-graph did not auto-switch from policyB YAML', { events: summary.events, profile: loadRun(stateRoot, row.version)?.profile });
  }

  // OPS-RULES prose cadence replacement leaves 0 prose cadence lines.
  const prose = [
    '- 12: 발행 4시간 전 «하드 예행» — 실제 release run 경로.',
    '- 컷 = 발행 2시간 전(06:00 판 → 04:00 · 18:00 판 → 16:00).',
    '- 예행(하드 예행·critpath dry-run)은 컷보다 먼저 현재 main 으로 돌려 구멍을 미리 찾는다(06:00 판 → 전날 22:00 · 18:00 판 → 14:00).',
  ].join('\n');
  const replaced = replaceOpsRulesProseCadence(prose);
  if (replaced.replacedLines.length !== 3 || detectOpsRulesProseCadence(replaced.text).length !== 0) { // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
    return fail('OPS-RULES prose replacement incomplete', { replacedLines: replaced.replacedLines });
  }

  ctx.recorder.event('yaml-release-cadence:clock-ok', {
    version: row.version,
    shiftMin: row.shiftMin,
    hardRehearsalA: clockA.hardRehearsalAt,
    hardRehearsalB: clockB.hardRehearsalAt,
    replacedLines: replaced.replacedLines.length,
  });
  return { ok: true };
}

async function runCadenceFaults(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `cadence-faults-${ctx.engine}-${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  const shippedText = readFileSync(releaseCadencePolicyPath(), 'utf8');
  const policy = parseReleaseCadencePolicy(shippedText);

  const expectsThrow = (label: string, fn: () => unknown): string | null => {
    try { fn(); return `${label} did not throw`; }
    catch { return null; }
  };

  // 1. Missing YAML fails closed.
  const e1 = expectsThrow('missing-yaml', () => loadReleaseCadencePolicy(join(root, 'absent.yaml')));
  if (e1) return fail(e1, {});

  // 2. Hard rehearsal after cut fails closed.
  const inverted = parseYaml(shippedText) as Record<string, unknown>;
  inverted.primary = { ...(inverted.primary as Record<string, unknown>), hard_rehearsal_before_publish_minutes: 90 }; // 출처: 내부 문서 `YAML-SYSTEM` §7 V3
  inverted.hard_rehearsal = { ...(inverted.hard_rehearsal as Record<string, unknown>), before_publish_minutes: 90 }; // 출처: 내부 문서 `YAML-SYSTEM` §7 V3
  const e2 = expectsThrow('inverted-order', () => parseReleaseCadencePolicy(stringifyYaml(inverted)));
  if (e2) return fail(e2, {});

  // 3. security4_waivable=true fails closed.
  const sec4 = parseYaml(shippedText) as Record<string, unknown>;
  sec4.waiver = { ...(sec4.waiver as Record<string, unknown>), security4_waivable: true };
  const e3 = expectsThrow('security4-waivable', () => parseReleaseCadencePolicy(stringifyYaml(sec4)));
  if (e3) return fail(e3, {});

  // 4. Checklist ledger moved out of data storage fails closed.
  const badLedger = parseYaml(shippedText) as Record<string, unknown>;
  badLedger.checklist_ledger = { storage: 'yaml', command: 'eln release checklist' };
  const e4 = expectsThrow('non-data-ledger', () => parseReleaseCadencePolicy(stringifyYaml(badLedger)));
  if (e4) return fail(e4, {});

  // 5. Dry-run substitution for hard rehearsal refused; critical P0 & security-4 waivers refused.
  if (validateHardRehearsalMode(policy, { dryRun: true }).ok) {
    return fail('dry-run hard rehearsal was accepted', {});
  }
  const p0 = evaluateCadenceWaiver(policy, { priority: 'P0', reason: 'waive' });
  const s4 = evaluateCadenceWaiver(policy, { priority: 'P2', security4: true, reason: 'waive' });
  const noReason = evaluateCadenceWaiver(policy, { priority: 'P2', reason: '' });
  if (p0.waivable || s4.waivable || noReason.waivable) {
    return fail('waiver guard permitted forbidden waiver', { p0, s4, noReason });
  }

  ctx.recorder.event('yaml-release-cadence:faults-ok', {
    missingRejected: true,
    invertedRejected: true,
    security4Rejected: true,
    nonDataLedgerRejected: true,
    dryRunRejected: true,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'YAML-RELEASE-CADENCE-CLOCK',
    title: 'release graph reads cut/rehearsal/hard-rehearsal(T-4h)/auto-surgery/waiver clocks from release-cadence.yaml (V1/V2) and retires OPS-RULES prose times',
    run: runCadenceClock,
  },
  {
    id: 'YAML-RELEASE-CADENCE-FAULTS',
    title: 'missing/inverted/security4-waivable/non-data-ledger cadence YAML and dry-run hard rehearsal fail closed (V3)',
    run: runCadenceFaults,
  },
];
