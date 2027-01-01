// FLEET-GRAPH-EVENTS — goal-to-main graph, runner, policy and ledger handle the five fleet events:
// spot-reclaim, quota-limit -> pick-body; host-disconnect -> wait-old-body -> pick-body; install -> keep-body; human-stop -> harvest-cleanup.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import type { FlowAnswer, FlowGate, FlowPorts, FlowRow } from '../../../land-graph/goal-flow/index.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import type { SimWorldScenario } from '../types.js';

interface SyntheticFleetEvent {
  readonly eventId: string;
  readonly type: 'spot-reclaim' | 'quota-limit' | 'install' | 'host-disconnect' | 'human-stop';
  readonly goal: string; readonly why: string; readonly at: string; readonly host?: string; readonly version?: string;
}
const readRows = (file: string): FlowRow[] => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as FlowRow) : [];
const appendRow = (file: string, row: FlowRow) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, `${existsSync(file) ? readFileSync(file, 'utf8') : ''}${JSON.stringify(row)}\n`); };

function makePorts(root: string, goal: string, o: { events?: SyntheticFleetEvent[]; prAfterEvents?: number; oldBodyStoppedAtPoll?: number; onPickBody?: (ev: SyntheticFleetEvent) => void } = {}) {
  const ledger = join(root, 'land-graph', 'goal-to-main.jsonl'), queue = [...(o.events ?? [])];
  let clock = Date.parse('2026-12-23T00:00:00Z'), polls = 0, oldBodyPolls = 0;
  const picked: SyntheticFleetEvent[] = [], kept: SyntheticFleetEvent[] = [], harvested: SyntheticFleetEvent[] = [];
  const ports: FlowPorts & Record<string, unknown> = {
    goalId: goal,
    implemented: async () => (++polls, queue.length > 0 ? undefined : (o.prAfterEvents ?? (polls >= 2 ? 42 : undefined))),
    headOf: async () => 'a'.repeat(40), gate: async (_n: FlowGate): Promise<FlowAnswer> => ({ ok: true, evidence: 'pass' }),
    repair: async () => null, seats: async () => {}, landed: async () => ({ ok: true, landed: false, evidence: 'shadow' }), confirm: async () => ({ ok: true, evidence: 'green' }),
    rows: () => readRows(ledger), record: (row: FlowRow) => appendRow(ledger, row), now: () => clock, sleep: async (ms: number) => { clock += ms; },
    fleetEvents: async () => queue.length ? [queue.shift()!] : [],
    pickBody: async (ev: SyntheticFleetEvent) => { picked.push(ev); o.onPickBody?.(ev); },
    oldBodyStopped: async () => (++oldBodyPolls, o.oldBodyStoppedAtPoll === undefined ? true : oldBodyPolls >= o.oldBodyStoppedAtPoll),
    keepBody: async (ev: SyntheticFleetEvent) => { kept.push(ev); },
    harvestCleanup: async (ev: SyntheticFleetEvent) => { harvested.push(ev); },
  };
  return { ports, ledger, picked, kept, harvested, getOldBodyPolls: () => oldBodyPolls };
}

const scene = (id: string, title: string, body: (root: string) => Promise<void>): SimWorldScenario => ({
  id, title, async run(ctx) {
    try { await body(ctx.universeRoot); ctx.recorder.event('fleet-graph-events', { id }); return { ok: true as const }; }
    catch (error) { return { ok: false as const, reason: 'fleet graph event handling failed', diff: String(error).slice(0, 1500) }; }
  },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('FLEET-GRAPH-EVENTS', 'All five fleet events wake their designated nodes and are recorded in the goal ledger', async (root) => {
    const g1 = makePorts(join(root, 'g1'), 'CELL-G1', { events: [
      { eventId: 'ev-reclaim-1', type: 'spot-reclaim', goal: 'CELL-G1', why: 'spot notice', at: '2026-12-23T00:01:00Z', host: 'spot-1' },
      { eventId: 'ev-quota-1', type: 'quota-limit', goal: 'CELL-G1', why: 'standby-key-expired', at: '2026-12-23T00:02:00Z', host: 'spot-2' },
      { eventId: 'ev-install-1', type: 'install', goal: 'CELL-G1', why: 'new build installed', at: '2026-12-23T00:03:00Z', version: 'v2' },
      { eventId: 'ev-disc-1', type: 'host-disconnect', goal: 'CELL-G1', why: '2 unreachable ticks', at: '2026-12-23T00:04:00Z', host: 'spot-3' },
    ] });
    const r1 = await runGoalFlow(g1.ports, false);
    assert.equal(r1.green, true, `expected green walk after 4 events, got ${r1.run.path.join('->')} (${r1.run.reason})`);
    assert.deepEqual(g1.picked.map(e => e.type), ['spot-reclaim', 'quota-limit', 'host-disconnect']);
    assert.deepEqual(g1.kept.map(e => e.type), ['install']);
    assert.equal(g1.harvested.length, 0);
    const rows1 = readRows(g1.ledger);
    for (const [node, code] of [['pick-body', 'spot-reclaim'], ['pick-body', 'quota-limit'], ['keep-body', 'install'], ['wait-old-body', 'host-disconnect']]) {
      assert.ok(rows1.some(r => r.node === node && r.code === code), `${code} recorded at ${node}`);
    }
    appendTriggerEvent(triggerEventLedgerPath(join(root, 'g2')), 'fleet.human-stop', { goal: 'CELL-G2', why: 'paused by OP' }, new Date('2026-12-23T00:05:00Z'), 'ev-stop-1');
    const g2 = makePorts(join(root, 'g2'), 'CELL-G2', { events: [{ eventId: 'ev-stop-1', type: 'human-stop', goal: 'CELL-G2', why: 'paused by OP', at: '2026-12-23T00:05:00Z' }] });
    const r2 = await runGoalFlow(g2.ports, false);
    assert.deepEqual([r2.green, r2.run.path.at(-1), g2.harvested.map(e => e.type)], [false, 'person', ['human-stop']]);
    assert.ok(readRows(g2.ledger).some(r => r.node === 'harvest-cleanup' && r.code === 'human-stop'));
  }),
  scene('FLEET-GRAPH-EVENTS-OLD-BODY', 'A goal is not given to another body before the old body is confirmed stopped', async (root) => {
    let pickedWhileUnconfirmed = false, confirmed = false;
    const g = makePorts(join(root, 'old-body'), 'CELL-OLD', {
      events: [{ eventId: 'ev-disc-old', type: 'host-disconnect', goal: 'CELL-OLD', why: '2 unreachable ticks', at: '2026-12-23T00:01:00Z', host: 'spot-9' }],
      oldBodyStoppedAtPoll: 3, onPickBody: () => { if (!confirmed) pickedWhileUnconfirmed = true; },
    });
    const orig = g.ports.oldBodyStopped as () => Promise<boolean>;
    g.ports.oldBodyStopped = async () => { const ok = await orig(); if (ok) confirmed = true; return ok; };
    const r = await runGoalFlow(g.ports, false);
    assert.equal(r.green, true, `expected green after old body confirmed stopped, got ${r.run.path.join('->')}`);
    assert.deepEqual([pickedWhileUnconfirmed, g.getOldBodyPolls(), g.picked.length], [false, 3, 1]);
    const never = makePorts(join(root, 'never-stopped'), 'CELL-NEVER', {
      events: [{ eventId: 'ev-disc-never', type: 'host-disconnect', goal: 'CELL-NEVER', why: '2 unreachable ticks', at: '2026-12-23T00:01:00Z', host: 'spot-10' }], oldBodyStoppedAtPoll: 9999,
    });
    const rNever = await runGoalFlow(never.ports, false);
    assert.deepEqual([rNever.green, rNever.run.path.at(-1), never.picked.length], [false, 'person', 0]);
  }),
  scene('FLEET-GRAPH-EVENTS-HUMAN-STOP', 'A goal stopped by a human is not launched again', async (root) => {
    const dir = join(root, 'human-stop');
    const first = makePorts(dir, 'CELL-STOP', { events: [{ eventId: 'ev-stop-a', type: 'human-stop', goal: 'CELL-STOP', why: 'OP hold', at: '2026-12-23T00:01:00Z' }] });
    assert.equal((await runGoalFlow(first.ports, false)).run.path.at(-1), 'person');
    assert.equal(first.harvested.length, 1);
    const second = makePorts(dir, 'CELL-STOP', { events: [{ eventId: 'ev-reclaim-after-stop', type: 'spot-reclaim', goal: 'CELL-STOP', why: 'spot notice', at: '2026-12-23T00:05:00Z' }], prAfterEvents: 99 });
    const r2 = await runGoalFlow(second.ports, false);
    assert.deepEqual([r2.green, r2.run.path.at(-1), second.picked.length], [false, 'person', 0]);
  }),
  scene('FLEET-GRAPH-EVENTS-TWICE', 'The same event arriving twice acts only once', async (root) => {
    const dir = join(root, 'twice'), dup: SyntheticFleetEvent = { eventId: 'ev-dup-1', type: 'spot-reclaim', goal: 'CELL-DUP', why: 'spot notice', at: '2026-12-23T00:01:00Z' };
    const first = makePorts(dir, 'CELL-DUP', { events: [dup, dup] });
    assert.deepEqual([(await runGoalFlow(first.ports, false)).green, first.picked.length], [true, 1]);
    const second = makePorts(dir, 'CELL-DUP', { events: [dup] });
    assert.deepEqual([(await runGoalFlow(second.ports, false)).green, second.picked.length], [true, 0]);
  }),
];
