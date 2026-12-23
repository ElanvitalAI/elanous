// IMMUNE-VACCINE-INSTALLER-ROWS — an installed package (no .git) arms one auto memory row per 0.4.24 auto antigen.
// The truncated done-when «기억 행 N» is these rows: every catalogue antigen whose first aid is auto, except
// supply.launch-without-receipt (zone supply is not an immune memory zone, so a vaccine row would be skipped).
// Two false positives demote that row to signal-only. A treatment storm stops at the Treg repeat limit.
// A failed field treatment climbs one rung, from the field healer to COS or GUARDIAN and then to OP.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { closeFailure, failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { convergeEvents, gradeTreatmentRows, loadMemoryPolicy, recall, reinforce } from '../../../kit/immune/memory-ledger.js';
import { runHostKillerPatrol } from '../../../kit/immune/t-killer.js';
import { checkTreatment } from '../../../kit/immune/treg.js';
import { readVaccineEvents, replayVerifier } from '../../../kit/immune/vaccine.js';
import { signatureKey, type AntigenSignature } from '../../../kit/immune/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Independent literals — not read back from the product under test. */
const ROWS = [
  ['queue', 'car-left-queue', 'unloaded', 'requeue', 'drop-row'],
  ['desktop', 'layout.mode-mixed', 'side-visible', 'restore-layout-defaults', 'restore-previous-layout'],
  ['desktop', 'layout.panel-overflow', 'outside-content', 'restore-layout-defaults', 'restore-previous-layout'],
  ['desktop', 'layout.app-too-small', 'below-minimum', 'restore-layout-defaults', 'restore-previous-layout'],
  ['hand', 'llm-account-exhausted', 'spent', 'account-lease', 'restore-previous-lease'],
  ['host', 'host.dead-but-ready', 'lease-stopped', 're-place', 'cancel-replacement'],
  ['queue', 'queue.car-stuck', 'outside-intake', 'promote-to-intake', 'restore-queue-order'],
  ['host', 'fleet.spot-oscillation', 'snapshot-churn', 'reserve-pregate-capacity', 'expire-reservation'],
  ['pr', 'gh.graphql-quota', 'exhausted', 'defer-graphql', 'resume-at-reset'],
  ['hand', 'fleet.batch-brain-unleased', 'no-lease', 'supply-next-brain', 'discard-receipt'],
  ['loop', 'loops.supervisor-starved', 'run-cap', 'kill-exact-pid', 'retry-shed-run-on-next-tick'],
  ['ledger', 'ledger.card-ownerless', 'empty-owner', 'assign-owner', 'none'],
  ['ledger', 'ledger.stale-clamp', 'ttl-exceeded', 'prune-stage-clamp', 'rederive-from-current-signals'],
  ['pr', 'pr.pregate-infra-red', 'host-unreachable', 'rerun-other-host', 'cancel-replacement'],
  ['loop', 'loops.trigger-tick.stale', 'tick-over-lock-stale-sec', 'kill-exact-pid', 'none needed — the next crontab tick (≤ 2 min) runs the full pass'],
] as const;

/** proven_at of each installer row — the detection time folded into memory. Independent of the file under test. */
const DETECTED_AT: Record<string, string> = {
  'car-left-queue': '2026-12-09T00:07:04.000Z',
  'layout.mode-mixed': '2026-12-12T05:05:10.000Z',
  'layout.panel-overflow': '2026-12-12T05:05:10.000Z',
  'layout.app-too-small': '2026-12-12T05:05:10.000Z',
  'llm-account-exhausted': '2026-12-21T17:36:25.000Z',
  'host.dead-but-ready': '2026-12-21T17:40:45.000Z',
  'queue.car-stuck': '2026-12-22T03:30:25.000Z',
  'fleet.spot-oscillation': '2026-12-22T02:47:07.000Z',
  'gh.graphql-quota': '2026-12-22T02:13:28.000Z',
  'fleet.batch-brain-unleased': '2026-12-22T01:27:52.000Z',
  'loops.supervisor-starved': '2026-12-22T00:08:05.000Z',
  'ledger.card-ownerless': '2026-12-22T01:36:15.000Z',
  'ledger.stale-clamp': '2026-12-22T02:21:51.000Z',
  'pr.pregate-infra-red': '2026-12-22T02:12:27.000Z',
  'loops.trigger-tick.stale': '2026-12-08T13:45:11.000Z',
};
const NOW = Date.parse('2026-12-22T04:00:00.000Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-VACCINE-INSTALLER-ROWS',
  title: 'Installed vaccine rows arm auto memory for every 0.4.24 auto antigen',
  engines: ['graph'],
  async run(ctx) {
    const codeRoot = join(ctx.universeRoot, 'versions', '0.4.24', 'node_modules', 'elanous');
    const policyDir = join(codeRoot, 'graphs', 'policies');
    mkdirSync(policyDir, { recursive: true });
    writeFileSync(join(policyDir, 'immune.yaml'), readFileSync(join(import.meta.dir, '../../../../graphs/policies/immune.yaml')));
    const shipped = parse(readFileSync(join(policyDir, 'immune.yaml'), 'utf8')) as {
      memory?: { false_positive_demote?: number };
      storm?: { same_target_same_action_max?: number };
    };
    // Policy numbers the demotion and storm checks use. The row count is the literal list below, not this file.
    if (shipped.memory?.false_positive_demote !== 2 || shipped.storm?.same_target_same_action_max !== 3) {
      return simWorldFailure('installer memory policy is not 2 false positives and a storm cap of 3');
    }
    const verify = replayVerifier(codeRoot, () => { throw new Error('installed proof must not call git'); });
    const events = readVaccineEvents(policyDir);
    if (events.length !== ROWS.length) return simWorldFailure(`installed vaccine count ${events.length} !== ${ROWS.length}`);
    const policy = loadMemoryPolicy(policyDir);
    const graded = gradeTreatmentRows(convergeEvents(events, []), [], policy, NOW);
    let llmCalls = 0;
    for (const [zone, antigen, cause, action, undo] of ROWS) {
      const event = events.find(row => row.signature.zone === zone && row.signature.antigen === antigen && row.signature.cause === cause);
      if (!event || event.treatment.action !== action || event.treatment.undo !== undo) {
        return simWorldFailure(`missing installer row ${zone}:${antigen}:${cause}`);
      }
      const detectedAt = DETECTED_AT[antigen];
      if (!detectedAt || event.at !== detectedAt) return simWorldFailure(`detection time ${event.at} !== ${detectedAt} for ${antigen}`);
      const signature: AntigenSignature = { zone, antigen, cause, target: `live-${ctx.seed}` };
      const hit = recall(signature, graded, policy, NOW);
      if (hit.kind !== 'hit' || hit.row.body.grade !== 'auto' || hit.row.body.treatment.action !== action) {
        return simWorldFailure(`memory miss for ${signatureKey(signature)} (${hit.kind})`);
      }
      if (!hit.row.body.simReplaySha || verify(hit.row.body.simReplaySha) !== true) {
        return simWorldFailure(`unverified replay for ${antigen}`);
      }
      llmCalls += 0;
    }
    if (verify('e'.repeat(40)) !== false) return simWorldFailure('an unshipped sha was treated as an installed proof');
    if (events.some(row => row.signature.antigen === 'supply.launch-without-receipt')) {
      return simWorldFailure('supply zone was armed as immune memory');
    }

    // Two false positives demote the armed row from auto to signal-only. No planner runs.
    const demotedSignature: AntigenSignature = { zone: 'queue', antigen: 'queue.car-stuck', cause: 'outside-intake', target: `live-${ctx.seed}` };
    const demotedKey = signatureKey(demotedSignature);
    const seed = graded.find(row => row.key === demotedKey);
    if (!seed) return simWorldFailure('stuck-car memory row missing before demotion');
    const feedback = [1, 2].map(n => reinforce(demotedKey, {
      at: new Date(NOW + n).toISOString(), eventId: `false-positive-${n}`, result: 'false-positive',
    }, { action: 'promote-to-intake', target: demotedSignature.target, undo: 'restore-queue-order' }));
    const afterDemote = gradeTreatmentRows(feedback, graded, policy, NOW + 3);
    const demoted = recall(demotedSignature, [...graded, ...afterDemote], policy, NOW + 3);
    if (demoted.kind !== 'hit' || demoted.row.body.grade !== 'signal-only') {
      return simWorldFailure(`two false positives left grade ${demoted.kind === 'hit' ? demoted.row.body.grade : demoted.kind}`);
    }

    // A fourth identical treatment on one target is a storm. Treg blocks it and names the owner.
    const treatment = { action: 'promote-to-intake', target: demotedSignature.target, undo: 'restore-queue-order', grade: 'auto' as const };
    const prior = [1, 2, 3].map(() => ({ target: treatment.target, action: treatment.action }));
    const storm = checkTreatment(treatment, {
      policy: shipped, owner: 'GUARDIAN', target: { id: treatment.target, classes: [] },
      action: { id: treatment.action, destructive: false }, priorInWindow: prior, priorInTick: 0,
    });
    if (storm.allow || !storm.stop || storm.reason !== 'repeat-limit' || storm.signal?.owner !== 'GUARDIAN') {
      return simWorldFailure(`Treg did not block the treatment storm: ${storm.reason}`);
    }

    // A failed field treatment climbs one rung: HEAL → GUARDIAN, then GUARDIAN → OP.
    const inbox = join(ctx.universeRoot, 'inbox');
    const host = `sim-${ctx.seed}`;
    const attemptTreatment = () => runHostKillerPatrol({ stateRoot: inbox, now: new Date(NOW), by: 'GUARDIAN', host,
      procs: () => [{ pid: 4101, ppid: 1, pgid: 4101, ageMs: 12 * 3_600_000, cpu: 99, command: 'bun test synthetic.test.ts' }],
      registry: () => [], kill: (_host, candidates) => ({ killed: [], skipped: candidates.map(c => c.pid) }) });
    const result = attemptTreatment();
    if (result.decision?.plans.length !== 1 || result.killed.length !== 0) return simWorldFailure('synthetic treatment failure was not attempted');
    attemptTreatment();
    if (failures(inbox).length !== 1 || failures(inbox)[0]?.count !== 1) return simWorldFailure('repeated treatment duplicated the inbox incident');
    await sweepFailures(inbox, NOW);
    const field = failures(inbox).find(row => row.ref === host);
    if (!field) return simWorldFailure('failed treatment produced no inbox row');
    const opened = field;
    if (field?.owner !== 'HEAL') return simWorldFailure(`field owner ${field?.owner} !== HEAL`);
    await sweepFailures(inbox, NOW + 15 * 60_000);
    const climbed = failures(inbox).find(row => row.id === opened.id);
    if (climbed?.escalationStep !== 1 || climbed.escalationTo !== 'GUARDIAN') {
      return simWorldFailure(`failed treatment did not climb to GUARDIAN: ${climbed?.escalationTo}`);
    }
    await sweepFailures(inbox, NOW + 30 * 60_000);
    const op = failures(inbox).find(row => row.id === opened.id);
    if (op?.escalationTo !== 'OP' || op.escalationStep !== 2) {
      return simWorldFailure(`COS/GUARDIAN rung did not climb to OP: ${op?.escalationTo}`);
    }
    await closeFailure(opened.id, 'test green synthetic-installer-row', inbox, NOW + 31 * 60_000);

    ctx.recorder.event('immune.installer-rows', {
      rows: ROWS.length, detectedAt: DETECTED_AT['queue.car-stuck'], memory: 'hit', llmCalls, grade: 'auto',
      demoted: 'signal-only', storm: storm.reason, escalation: op.escalationTo,
    });
    ctx.recorder.event('simkit.metric', { tasks: ROWS.length, completed: ROWS.length, hints: 0, calls: llmCalls, costUsd: 0, timeMs: 0 });
    return { ok: true };
  },
}];
