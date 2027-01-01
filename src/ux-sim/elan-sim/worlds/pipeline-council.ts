// FED-HEALTH-1213-COUNCIL-CLIMB (FED-HEALTH-HOURLY-HEAL · U1): five synthetic hourly meetings through the REAL
// pipeline-council node ops (gather → review → card → prescribe → capacity → minutes) on the checkout's policy.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readings } from '../../../kit/pipeline-council/index.js';
import { loadCouncil, liveIo, runCouncilNode } from '../../../kit/pipeline-council/node.js';
import { readFedHealthRows, readFedHealthPolicy } from '../../../kit/fed-health-ledger/index.js';
import type { ElanSimScene } from '../scene.js';
import type { ElanSimEvent, ElanSimTickRow } from '../run.js';
import { isObj, onlyKeys, posInt, WorldSpecError, type WorldContext, type WorldResult } from './index.js';

const HOUR = 3_600_000;
const MIN = 60_000;

function readingsFor(now: number, signal: string): Readings {
  const iso = (m: number) => new Date(now - m * MIN).toISOString();
  const done = (m: number, landed: number[]) => ({ at: iso(m), event: 'train.done', landed });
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
          served_nexus: 1,
          memory_floor_breach: 0,
        },
      },
    },
    doctor_state: { ok: true, value: { episodes: [] } },
    fed_kpi: {
      ok: true,
      value: {
        aux: signal === 'assign_starvation' ? { workNext: 500, claims: 4 } : { workNext: 50, claims: 30 },
      },
    },
    hand_reap: { ok: true, value: { stuck_hands_open: 0, stuck_hand_reap_minutes: 0, heal_success_ratio: 1 } },
    dsp: { ok: true, value: { at: iso(5), kpi: 0 } },
    hand_leases: { ok: true, rows: [] },
    job_capacity: {
      ok: true,
      value: { last: { at: iso(5), lanes: [{ lane: 'pregate', oldestAgeMin: 2, room: 20, empty: false }] } },
    },
    situation: {
      ok: true,
      value: {
        at: iso(5),
        targets: { lands_per_hour: 50, greens_per_hour: 10 },
        fleetGoalsDonePerHour: 60,
        opsInstallLagMin: 10,
        lastInstall: { outcome: 'ok' },
        openPrInventory: 80,
        prAgeP90H: 12,
        draftStale24h: 0,
        redFailUntouched4h: 0,
        pipelineSupplyLagMaxMin: 0,
      },
    },
    fleet_lead: { ok: true, value: { at: now - 5 * MIN, fleet_fail_ratio: 0.1 } },
    fleet_ready: { ok: true, value: { at: iso(5), ready: [{ cell: 'C-1' }] } },
    stage_slots: { ok: true, value: { at: iso(5), stages: [{ stage: 'impl', cap: 4 }] } },
    judge: { ok: true, value: { door: {} } },
    train: { ok: true, rows: [done(10, [1])] },
    hq_receipts: { ok: true, ageMin: 5 },
    known_tests: { ok: true, value: { known_failing_tests_on_main: 0 } },
    main_red: { ok: true, value: { main_red_to_green_min: 0 } },
  };
}

const jsonlCount = (path: string): number => {
  if (!existsSync(path)) return 0;
  const text = readFileSync(path, 'utf8').trim();
  return text ? text.split('\n').length : 0;
};

export async function runPipelineCouncilWorld(scene: ElanSimScene, ctx: WorldContext): Promise<WorldResult> {
  const w = scene.world;
  if (!isObj(w)) throw new WorldSpecError('world must be a mapping');
  onlyKeys(w, ['meetings', 'signal'], 'world');
  const meetings = posInt(w.meetings ?? 5, 'world.meetings');
  const signal = typeof w.signal === 'string' && w.signal.trim() ? w.signal.trim() : 'assign_starvation';

  const root = mkdtempSync(join(tmpdir(), 'elan-sim-council-'));
  const loaded = loadCouncil(ctx.repoRoot);
  const start = Date.parse(scene.start || '2026-12-13T08:07:00Z');
  const events: ElanSimEvent[] = [];
  const ticks: ElanSimTickRow[] = [];
  const rxPath = join(root, 'cos', 'council', 'rx.jsonl');
  const fhPolicy = readFedHealthPolicy(join(ctx.repoRoot, 'graphs', 'policies', 'fed-health-ledger.yaml'));

  try {
    let prevRxRows = 0;
    let prevJointP0 = 0;
    for (let i = 0; i < meetings; i++) {
      const tick = i + 1;
      const now = start + i * HOUR;
      const io = {
        ...liveIo,
        output: undefined,
        acts: undefined,
        actingBody: undefined,
        now: () => now,
        readSources: async () => readingsFor(now, signal),
        capacity: () => ['sim: capacity'],
      };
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

      const tickEvents: ElanSimEvent[] = [];
      const curRxRows = jsonlCount(rxPath);
      if (curRxRows > prevRxRows) {
        const rows = readFileSync(rxPath, 'utf8').trim().split('\n').slice(prevRxRows).map(l => JSON.parse(l) as { status?: string; actor?: string; event?: string; id?: string });
        for (const r of rows) {
          const rowName = r.event ? `rx-${r.event}` : 'rx-open';
          tickEvents.push({ tick, kind: 'acted', row: rowName, to: r.actor, detail: `${r.id ?? ''} -> ${r.status ?? ''} (${r.actor ?? ''})` });
        }
        prevRxRows = curRxRows;
      }
      if (fhPolicy) {
        const p0Rows = readFedHealthRows(root, fhPolicy).filter(r => r.kind === 'escalate' && r.severity === 'P0');
        if (p0Rows.length > prevJointP0) {
          tickEvents.push({ tick, kind: 'acted', row: 'joint-p0', to: 'OP', detail: p0Rows.at(-1)!.id });
          prevJointP0 = p0Rows.length;
        }
      }
      const opened = String(outputs.prescribe?.opened ?? '');
      if (opened) tickEvents.push({ tick, kind: 'acted', row: 'open', to: String(outputs.prescribe?.owner ?? ''), detail: opened });
      if (i === meetings - 1 && !opened && outputs.prescribe?.folded) {
        tickEvents.push({ tick, kind: 'acted', row: 'no-second-ladder', detail: String(outputs.prescribe.folded) });
      }
      events.push(...tickEvents);
      ticks.push({
        tick,
        at: new Date(now).toISOString(),
        woke: true,
        kpi: { name: signal, value: i, ok: false },
        judgement: String(outputs.minutes?.minutes ?? ''),
        actions: tickEvents.map(e => ({ row: e.row ?? 'acted', line: e.detail })),
        refused: [],
        events: tickEvents,
        resources: { brainCalls: 0, costUsd: 0 },
      });
    }
    return { kind: 'world:pipeline-council', events, ticks, warnings: [] };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
