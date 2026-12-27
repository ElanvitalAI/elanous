import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Readings } from '../../../kit/pipeline-council/index.js';
import { loadCouncil, liveIo, runCouncilNode } from '../../../kit/pipeline-council/node.js';
import { readFedHealthPolicy, readFedHealthRows } from '../../../kit/fed-health-ledger/index.js';
import { postFedHealth } from '../../../kit/fed-health-ledger/live.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOUR = 3_600_000;
const MIN = 60_000;
const REPO = resolve(import.meta.dir, '../../../..');

function makeReadings(now: number, opts: {
  claimRed?: boolean;
  claimUnmeasured?: boolean;
  judgeRed?: boolean;
  servedNexus?: number;
  memoryFloorBreach?: number;
} = {}): Readings {
  const iso = (m: number) => new Date(now - m * MIN).toISOString();
  return {
    doctor: {
      ok: true,
      value: {
        metrics: {
          ready_to_claim_per_hour: 60,
          'target:lands_per_hour': 50,
          lands_per_hour: 55,
          review_tick_health: 0,
          pregate_waiting: 0,
          greens_per_hour: 12,
          'target:greens_per_hour': 10,
          served_nexus: opts.servedNexus ?? 1,
          memory_floor_breach: opts.memoryFloorBreach ?? 0,
        },
      },
    },
    doctor_state: { ok: true, value: { episodes: [] } },
    fed_kpi: opts.claimUnmeasured
      ? { ok: false, error: 'missing' }
      : { ok: true, value: { aux: opts.claimRed ? { workNext: 500, claims: 4 } : { workNext: 50, claims: 30 } } },
    hand_reap: { ok: true, value: { stuck_hands_open: 0, stuck_hand_reap_minutes: 0, heal_success_ratio: 1 } },
    dsp: { ok: true, value: { at: iso(5), kpi: 0 } },
    hand_leases: { ok: true, rows: [] },
    job_capacity: { ok: true, value: { last: { at: iso(5), lanes: [{ lane: 'pregate', oldestAgeMin: 2, room: 20, empty: false }] } } },
    situation: {
      ok: true,
      value: {
        at: iso(5), targets: { lands_per_hour: 50, greens_per_hour: 10 },
        fleetGoalsDonePerHour: 60, opsInstallLagMin: 10, lastInstall: { outcome: 'ok' },
        openPrInventory: 80, prAgeP90H: 12, draftStale24h: 0, redFailUntouched4h: 0, pipelineSupplyLagMaxMin: 0,
      },
    },
    fleet_lead: { ok: true, value: { at: now - 5 * MIN, fleet_fail_ratio: 0.1 } },
    fleet_ready: { ok: true, value: { at: iso(5), ready: [{ cell: 'C-1' }] } },
    stage_slots: { ok: true, value: { at: iso(5), stages: [{ stage: 'impl', cap: 4 }] } },
    judge: {
      ok: true,
      value: {
        door: opts.judgeRed
          ? Object.fromEntries(['A', 'B', 'C', 'D'].map(id => [id, { reason: 'no-receipt', at: iso(120) }]))
          : {},
      },
    },
    train: { ok: true, rows: [{ at: iso(10), event: 'train.done', landed: [1] }] },
    hq_receipts: { ok: true, ageMin: 5 },
    known_tests: { ok: true, value: { known_failing_tests_on_main: 0 } },
    main_red: { ok: true, value: { main_red_to_green_min: 0 } },
  };
}

async function runMeeting(root: string, now: number, r: Readings, loaded: ReturnType<typeof loadCouncil>) {
  const io = { ...liveIo, now: () => now, readSources: async () => r, capacity: () => ['sim: capacity'] };
  const outputs: Record<string, Record<string, unknown>> = {};
  const step = async (operation: string) => {
    outputs[operation] = await runCouncilNode({ nodeInput: { operation }, input: { vars: { stateRoot: root } }, outputs }, io, loaded);
  };
  await step('gather');
  await step('review');
  if (outputs.review?.op_step) await step('card');
  if (outputs.gather?.red_stages) await step('prescribe');
  if (outputs.prescribe?.capacity_bound) await step('capacity');
  await step('minutes');
  return outputs;
}

const readJsonl = (path: string) => existsSync(path)
  ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
  : [];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FED-HEALTH-HOURLY-HEAL-PROOF',
  title: 'Hourly council climbs owner -> COS (nudge owner+deputy) -> OP -> DIRECTOR, records rx.jsonl transitions, never erases Rx on covered front, and sends triad to GUARDIAN',
  async run(ctx) {
    try {
      const loaded = loadCouncil(REPO);
      const fhPolicy = readFedHealthPolicy(join(REPO, 'graphs/policies/fed-health-ledger.yaml'));
      assert.ok(fhPolicy, 'fed-health-ledger.yaml readable');
      const t0 = Date.parse('2026-12-13T08:07:00Z');

      // C1 + E1: 5 hourly meetings climbing owner -> COS -> OP -> DIRECTOR, then 5th still red -> no second ladder, no repeat P0
      const climbRoot = join(ctx.universeRoot, 'climb');
      mkdirSync(climbRoot, { recursive: true });
      for (let h = 0; h < 5; h++) {
        await runMeeting(climbRoot, t0 + h * HOUR, makeReadings(t0 + h * HOUR, { claimRed: true }), loaded);
      }
      const rxRows = readJsonl(join(climbRoot, 'cos/council/rx.jsonl'));
      assert.equal(new Set(rxRows.map(r => r.id)).size, 1, 'no second ladder for escalated stage');
      assert.deepEqual(rxRows.map(r => r.event ?? 'open'), ['open', 'step', 'step', 'step'], 'rx.jsonl transitions');
      assert.deepEqual(rxRows.map(r => r.actor), ['DSP', 'COS', 'OP', 'DIRECTOR'], 'ladder holders');
      assert.equal(rxRows[3]!.status, 'escalated');

      const jointRows = readFedHealthRows(climbRoot, fhPolicy);
      assert.equal(jointRows.filter(r => r.kind === 'diagnose').length, 1, 'diagnose row in shared ledger');
      assert.equal(jointRows.filter(r => r.kind === 'prescribe').length, 1, 'prescribe row in shared ledger');
      assert.equal(jointRows.filter(r => r.kind === 'escalate' && r.severity === 'P0').length, 1, 'single P0 escalate row (no repeat P0)');

      const mail = openMsgStore(join(climbRoot, 'msg/messages.db'));
      try {
        assert.equal(mail.list('DSP').length, 2, 'DSP got initial Rx + COS nudge');
        assert.equal(mail.list('BRD').length, 1, 'deputy BRD got COS nudge');
        assert.equal(mail.list('COS').length, 1, 'COS got step escalation');
        assert.equal(mail.list('OP').filter(m => m.intent === 'decision').length, 1, 'OP got decision card');
      } finally { mail.close(); }

      // C1 unmeasured x2: 1st unmeasured holds, 2nd unmeasured climbs to COS
      const unmRoot = join(ctx.universeRoot, 'unmeasured');
      mkdirSync(unmRoot, { recursive: true });
      await runMeeting(unmRoot, t0, makeReadings(t0, { claimRed: true }), loaded);
      await runMeeting(unmRoot, t0 + HOUR, makeReadings(t0 + HOUR, { claimUnmeasured: true }), loaded);
      let unmRx = readJsonl(join(unmRoot, 'cos/council/rx.jsonl'));
      assert.equal(unmRx.at(-1)!.event, 'unmeasured');
      assert.equal(unmRx.at(-1)!.step, 0);
      await runMeeting(unmRoot, t0 + 2 * HOUR, makeReadings(t0 + 2 * HOUR, { claimUnmeasured: true }), loaded);
      unmRx = readJsonl(join(unmRoot, 'cos/council/rx.jsonl'));
      assert.equal(unmRx.at(-1)!.event, 'step');
      assert.equal(unmRx.at(-1)!.actor, 'COS');

      // C2: covered front stage -> next red stage gets Rx; output rows (served_nexus, memory_floor) get own Rx; triad -> GUARDIAN
      const covRoot = join(ctx.universeRoot, 'covered-and-output');
      mkdirSync(covRoot, { recursive: true });
      await runMeeting(covRoot, t0, makeReadings(t0, { claimRed: true }), loaded);
      const out2 = await runMeeting(covRoot, t0 + HOUR, makeReadings(t0 + HOUR, {
        claimRed: true, judgeRed: true, servedNexus: 0, memoryFloorBreach: 1,
      }), loaded);
      assert.equal(out2.prescribe?.signal, 'judge_rerequest_missing', 'covered front stage falls through to next red stage');
      assert.equal(out2.prescribe?.owner, 'REVIEW-LOOP');
      const covRx = readJsonl(join(covRoot, 'cos/council/rx.jsonl'));
      const kpis = new Set(covRx.map(r => r.kpi));
      assert.ok(kpis.has('assign_starvation') && kpis.has('judge_rerequest_missing') && kpis.has('served_nexus') && kpis.has('memory_floor'), 'output rows got their own Rx');
      const covMail = openMsgStore(join(covRoot, 'msg/messages.db'));
      try {
        assert.ok(covMail.list('GUARDIAN').some(m => m.body.includes('3인방 용량 요청')), 'triad capacity request sent to GUARDIAN');
      } finally { covMail.close(); }

      const retryRoot = mkdtempSync(join(ctx.universeRoot, 'hourly-heal-'));
      const retryPolicy = readFedHealthPolicy();
      if (!retryPolicy) return { ok: false, reason: 'fed health policy unavailable', diff: 'policy unavailable' };
      const retryInput = { kind: 'observe' as const, from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@x', body: 'synthetic', id: 'fh:o:hourly-proof' };
      const retryNow = new Date('2026-12-19T00:00:00Z');
      const first = postFedHealth(retryRoot, retryInput, retryNow, retryPolicy).fresh;
      const retry = postFedHealth(retryRoot, retryInput, retryNow, retryPolicy).fresh;
      const retryRows = readFedHealthRows(retryRoot, retryPolicy).map(r => [r.id, r.kind, r.class, r.severity]);
      ctx.recorder.event('hourly-heal-ledger', { first, retry, rows: retryRows });
      if (first !== true || retry !== false || JSON.stringify(retryRows) !== JSON.stringify([['fh:o:hourly-proof', 'observe', 'kpi-unacted', 'P0']])) {
        return { ok: false, reason: 'ledger retry mismatch', diff: JSON.stringify({ first, retry, rows: retryRows }) };
      }

      ctx.recorder.event('fed-health-hourly-heal.proof', { climbRows: rxRows.length, jointRows: jointRows.length });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'FED-HEALTH-HOURLY-HEAL proof failed');
    }
  },
}];
