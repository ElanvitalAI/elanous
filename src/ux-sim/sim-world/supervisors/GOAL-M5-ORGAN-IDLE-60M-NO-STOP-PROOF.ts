import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { markBlockedNotified, organChannelPath, readOrganMemory, readOrganState, runOrganTick } from '../../../kit/elan-organ/store.js';
import type { OrganFacts, OrganTickResult } from '../../../kit/elan-organ/tick.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic clocks and assignment/source events enter the same persisted tick as live organs.
// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd): n/a;
// no process is launched or terminated by these observation scenes.
const spec = parseOrganSpec(readFileSync(new URL('../../../../graphs/loop-agents/_organs/dev-mission/organ.yaml', import.meta.url), 'utf8')).spec!;
const start = Date.parse('2026-12-22T00:00:00Z');
const at = (minutes: number) => new Date(start + minutes * 60_000); // not-policy: unit conversion
const facts: OrganFacts = { pending: [{ id: 'synthetic-unit', since: at(0).toISOString() }], members: { convener: 'up' }, hands: null };
const cases = [
  { suffix: '', mode: 'running', title: 'Idle threshold records progress without stopping a live worker' },
  { suffix: '-HOST-WAIT', mode: 'host-wait', title: 'Unavailable host remains retryable after idle expiry' },
  { suffix: '-SOURCE-OUTAGE', mode: 'source-outage', title: 'Unreadable source records unknown progress and preserves work' },
] as const;

const idleScenarios: readonly SimWorldScenario[] = cases.map(({ suffix, mode, title }) => ({
  id: `GOAL-M5-ORGAN-IDLE-60M-NO-STOP-PROOF${suffix}`, title,
  async run({ universeRoot: root }) {
    assert.equal(spec.level, 'live');
    let available = mode !== 'host-wait';
    let assignments = 0;
    const deps = { assign: async () => { assignments++; return available ? 'elan:synthetic-worker' : { wait: 'synthetic host unavailable' }; } };
    const tick = (minutes: number, input = facts) => runOrganTick(spec, root, input, at(minutes), deps);
    const first = await tick(0);
    const initialProgress = first.state.lastProgressAt;
    const before = await tick(spec.dissolve.idleMin - 1);
    assert(!before.moves.some(m => m.kind === 'progress-check'));
    const observed = mode === 'source-outage' ? { ...facts, pending: null, unreadable: 'synthetic source timeout' } : facts;
    for (const minute of [spec.dissolve.idleMin, spec.dissolve.idleMin + 1]) {
      const result = await tick(minute, observed);
      assert.equal(result.state.phase, 'active');
      assert.equal(result.state.stoppingReason, undefined);
      assert.equal(result.state.lastProgressAt, initialProgress, 'observation must not fabricate progress');
      assert(!result.moves.some(m => ['stop', 'kill', 'dissolve', 'close-channel'].includes(m.kind)));
      const checks = result.moves.filter(m => m.kind === 'progress-check');
      assert.equal(checks.length, 1);
      assert.equal(checks[0]!.shadow, false);
      assert.deepEqual(checks[0]!.units, ['synthetic-unit']);
      assert(checks[0]!.why.includes(`source ${mode === 'source-outage' ? 'unreadable' : 'observed'}`));
      assert(result.line.includes('Progress check:'));
      assert.equal(readOrganState(root, spec.id)?.lastLine, result.line);
      const rows = readFileSync(organChannelPath(root, spec.id, result.state.generation), 'utf8').trim().split('\n').map(row => JSON.parse(row));
      assert(rows.some(row => row.at === at(minute).toISOString() && row.kind === 'progress-check'));
      assert.equal(readOrganMemory(root, spec.id).length, 0);
    }
    let resumed: OrganTickResult;
    if (mode === 'host-wait') {
      available = true;
      const attempts = assignments;
      resumed = await tick(spec.dissolve.idleMin + 2);
      assert.equal(assignments, attempts + 1, 'idle must not fence the assignment door');
      assert(resumed.moves.some(m => m.kind === 'bind'));
      assert.equal(resumed.state.runsUsed, 1, 'host waits do not spend runs');
    } else {
      resumed = await tick(spec.dissolve.idleMin + 2, { ...facts, stages: { 'slot-1': 'done' } });
      assert.equal(assignments, 1, 'no replacement worker while the original is live');
      assert.equal(resumed.state.lastProgressAt, at(spec.dissolve.idleMin + 2).toISOString());
      assert(!resumed.moves.some(m => m.kind === 'progress-check'));
    }
    // A separate hard wall still stops live work; observing idle never extends that budget.
    const wall = await tick(spec.budget.wallMin + 1);
    assert(wall.moves.some(m => m.kind === 'stop'));
    assert.equal(wall.state.stoppingReason, `wall budget ${spec.budget.wallMin}m`);
    return { ok: true };
  },
}));

// Repeated failure events, source completion and delivered-card receipts use the persisted live entry.
const handoffScenarios: readonly SimWorldScenario[] = [false, true].map(livePeer => ({
  id: `GOAL-M5-ORGAN-IDLE-60M-NO-STOP-PROOF-BLOCKED-${livePeer ? 'LIVE-PEER' : 'HANDOFF'}`,
  title: livePeer ? 'Blocked handoff waits for a live peer to finish' : 'Blocked handoff retains its outbox until the owner card is delivered',
  async run({ universeRoot: root }) {
    const peer = { id: 'peer', since: at(0).toISOString() };
    const pending = facts.pending!;
    const deps = { assign: async () => 'elan:synthetic-worker' };
    const tick = (minutes: number, input: OrganFacts) => runOrganTick(spec, root, input, at(minutes), deps);
    const first = await tick(0, { ...facts, pending: [...pending, peer] });
    const slot = first.state.slots[0]!.id;
    const failed = (id: string): OrganFacts => ({ ...facts, stages: { [id]: 'failed' }, failureReasons: { [id]: 'synthetic repeated failure' } });
    const retry = await tick(1, failed(slot));
    const retryAt = (Date.parse(retry.state.units['synthetic-unit']!.retry!.nextAt) - start) / 60_000;
    const retried = await tick(retryAt, facts);
    const next = retried.state.slots.find(s => s.status === 'running')!.id;
    const blocked = await tick(retryAt + 1, failed(next));
    assert.equal(blocked.state.units['synthetic-unit']!.retry!.blocked, true);
    assert.equal(blocked.note, null, 'undelivered owner card must retain the outbox');
    const waiting = await tick(spec.dissolve.idleMin + 1, facts);
    assert.equal(waiting.state.phase, 'active');
    assert(waiting.moves.some(m => m.kind === 'progress-check'));
    markBlockedNotified(root, spec.id, waiting.state.generation, 'synthetic-unit', 'synthetic-owner-card');
    let result: OrganTickResult;
    if (livePeer) {
      const active = await tick(spec.dissolve.idleMin + 2, { ...facts, pending: [...pending, { ...peer, id: 'live-peer' }] });
      assert.equal(active.note, null, 'a delivered card must not stop another worker');
      assert(active.state.slots.some(s => s.status === 'running'));
      assert(!active.moves.some(m => ['stop', 'kill', 'dissolve'].includes(m.kind)));
      // Source completion alone does not release a body: observe its final stage too.
      result = active;
      for (let stage = 0; stage < spec.verbs.length && !result.note; stage++) {
        const stages = Object.fromEntries(result.state.slots.filter(s => s.status === 'running').map(s => [s.id, 'done' as const]));
        result = await tick(spec.dissolve.idleMin + 3 + stage, { ...facts, stages });
      }
    } else result = await tick(spec.dissolve.idleMin + 2, facts);
    if (!result.note) {
      assert(!result.state.slots.some(s => s.status === 'running'));
      const due = (Date.parse(result.state.lastProgressAt!) - start) / 60_000 + spec.dissolve.idleMin;
      result = await tick(due, facts);
    }
    assert(result.note);
    assert(result.note.reason.includes('needs human'));
    assert.deepEqual(result.note.unitsLeft, ['synthetic-unit']);
    assert(result.note.unitsDone.includes('peer'));
    assert.equal(result.state.phase, 'dormant');
    assert.equal(readOrganMemory(root, spec.id).length, 1);
    return { ok: true };
  },
}));
export const simWorldScenarios = [...idleScenarios, ...handoffScenarios];
