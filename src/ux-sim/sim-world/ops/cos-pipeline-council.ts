import assert from 'node:assert/strict';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import type { Readings, StageRow } from '../../../kit/pipeline-council/index.js';
import { liveIo, runCouncilNode } from '../../../kit/pipeline-council/node.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = resolve(import.meta.dir, '../../../../graphs/triggers/pipeline-council.yaml');
const rows = (root: string, name: string) => readFileSync(join(root, 'cos/council', name + '.jsonl'), 'utf8')
  .trim().split('\n').map(line => JSON.parse(line));

function readings(now: number, signal: string): Readings {
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const done = (minutes: number, landed: number[]) => ({ at: ago(minutes), event: 'train.done', landed });
  // A downstream empty train must not displace claim starvation.
  const train = signal === 'empty_train' || signal === 'assign_starvation'
    ? [5, 15, 25, 35].map(m => done(m, []))
    : signal === 'train_upgrade_stall'
      ? [done(50, [1]), { at: ago(40), event: 'train.upgrade-drain' }, { at: ago(39), event: 'train.upgrade-handoff' }]
      : [done(10, [1])];
  return {
    doctor: { ok: true, value: { metrics: {
      ready_to_claim_per_hour: 60, 'target:lands_per_hour': 50, lands_per_hour: 55, review_tick_health: 0,
      pregate_waiting: 0, greens_per_hour: 12, 'target:greens_per_hour': 10,
    } } },
    doctor_state: { ok: true, value: { episodes: [] } },
    fed_kpi: { ok: true, value: {
      aux: signal === 'assign_starvation' ? { workNext: 500, claims: 4 } : { workNext: 50, claims: 30 },
    } },
    dsp: { ok: true, value: { at: ago(5), kpi: 0 } },
    hand_leases: { ok: true, rows: signal === 'impl_freeze' ? [{ cell: 'CELL-1', version: '0.4.24', seat: 'A', endedAt: null, claimAt: ago(60) }] : [] },
    job_capacity: { ok: true, value: { last: { lanes: [{ lane: 'pregate', oldestAgeMin: 2 }] } } },
    judge: { ok: true, value: { door: signal === 'judge_rerequest_missing'
      ? Object.fromEntries(['A', 'B', 'C', 'D'].map(id => [id, { reason: 'no-receipt', at: ago(120) }])) : {} } },
    train: { ok: true, rows: train },
    hq_receipts: { ok: true, ageMin: signal === 'hand_receipt_missing' ? 240 : 5 },
  };
}

// Continue the graph's persisted Rx with the node's clock seam, keeping real ledger and mail writes.
async function followUp(stateRoot: string, start: number, id: string) {
  const times = [start];
  for (const hour of [1, 2, 3, 4]) {
    const now = start + hour * 3_600_000;
    times.push(now);
    const io = { ...liveIo, now: () => now, readSources: async () => readings(now, hour === 4 ? '' : 'assign_starvation') };
    const outputs: Record<string, Record<string, unknown>> = {};
    const step = async (operation: string) => {
      outputs[operation] = await runCouncilNode({ nodeInput: { operation }, input: { vars: { stateRoot } }, outputs }, io);
    };
    await step('gather');
    await step('review');
    if (outputs.review!.op_step) await step('card');
    if (outputs.gather!.red_stages) await step('prescribe');
    await step('minutes');
  }
  const minutes = rows(stateRoot, 'minutes');
  assert.deepEqual(minutes.map(m => Date.parse(m.at)), times);
  assert.deepEqual(minutes.map(m => m.stepped), [0, 0, 1, 0, 0]);
  assert.deepEqual(minutes[4].verified, [id]);
  assert.equal(rows(stateRoot, 'rx').length, 1);
  const mail = openMsgStore(join(stateRoot, 'msg/messages.db'));
  try {
    assert.deepEqual(mail.list('DSP').map(m => m.intent), ['request']);
    assert.deepEqual(mail.list('COS').map(m => m.intent), ['request']);
    assert.deepEqual(mail.list('OP').map(m => m.intent), ['decision']);
  } finally { mail.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COS-PIPELINE-COUNCIL',
  title: 'Hourly council prescribes the earliest red stage and follows up through OP',
  async run(ctx) {
    try {
      assert.equal(readGraphFile(graph).loop.trigger.cron, '7 * * * *');
      for (const [signal, stage, owner] of [
        ['assign_starvation', 'claim', 'DSP'],
        ['judge_rerequest_missing', 'judge', 'JUDGE-BUTLER'],
        ['impl_freeze', 'impl', 'RUN-DOCTOR'],
        ['hand_receipt_missing', 'pregate', 'GATE-DESK'],
        ['empty_train', 'land', 'TRAIN-MANAGER'],
        ['train_upgrade_stall', 'land', 'TRAIN-MANAGER'],
      ] as const) {
        const root = join(ctx.universeRoot, signal);
        mkdirSync(root, { recursive: true });
        const readingsFile = join(root, 'readings.json');
        writeFileSync(readingsFile, JSON.stringify(readings(Date.now(), signal)));
        const result = await runGraph(graph, {
          input: { vars: { stateRoot: root, readingsFile } }, deps: { root, processStartMs: Date.now }, pinChildUniverse: true, quiet: true,
        });
        assert.equal(result.status, 'done', signal + ' ' + result.reason);
        const minutes = rows(root, 'minutes');
        assert.equal(minutes.length, 1);
        const [m] = minutes;
        assert.deepEqual(m.table.map((s: StageRow) => s.id), ['ready', 'claim', 'fleet', 'impl', 'pr', 'inventory', 'review', 'pregate', 'judge', 'land', 'rail', 'capacity']);
        assert.deepEqual([m.chair, m.signal, m.owner], ['COS', signal, owner]);
        const rx = rows(root, 'rx');
        assert.equal(rx.length, 1);
        const [r] = rx;
        assert.deepEqual([r.kind, r.stage, r.actor, r.status, r.verify], ['rx', stage, owner, 'open', 'probe:council-not-red:' + signal]);
        assert.ok(r.door && r.id && r.id === m.prescribed);
        assert.equal(Date.parse(r.due) - Date.parse(m.at), 3_600_000);
        if (stage === 'claim') await followUp(root, Date.parse(m.at), r.id);
        ctx.recorder.event('council.minutes', { signal: m.signal, stage: r.stage, owner: m.owner });
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'Council graph or hourly follow-up failed');
    }
  },
}];
