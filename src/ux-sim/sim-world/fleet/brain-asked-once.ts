// Real place node; synthetic host, brain door and relay seat facts.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairStage } from '../../../kit/fleet-conductor/repair-stage.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRAIN-ASKED-ONCE', title: 'A full relay seat question is asked once per host and question in a place tick',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const p = loadFleetConductorPolicy(), now = new Date('2026-12-24T11:00:00Z'), hosts = Array.from({ length: 12 }, (_, i) => `host-${i}`);
    const goals: GoalRow[] = Array.from({ length: 400 }, (_, i) => ({ id: `G-${i}`, title: `G-${i}`, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: 'Edit.' }));
    goals[1]!.triedBrains = ['claude']; goals[2]!.missionAgent = 'codex';
    goals[3]!.why = 'infra_interrupted'; goals[3]!.batch = 'old';
    const initial = JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: { old: { id: 'old', host: 'gone', goals: ['G-3'], at: now.toISOString(), state: 'lost', executionPath: 'mission', missionDoor: 'native', brain: { route: 'codex' } } }, pregates: {} });
    const execution = JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} });
    writeFileSync(join(dir, 'ledger.json'), initial);
    writeFileSync(join(dir, 'execution.json'), execution);
    let full = true; const asks: string[] = [], launched: string[] = [];
    const ports = {
      hosts: () => hosts, missionAvailable: () => ({ door: 'native', why: 'sim' }),
      relaySeats: () => ({ policy: { ...RELAY_OFF, enabled: true, order: ['codex'], backends: { codex: { id: 'codex', route: 'codex', payer: 'codex', enabled: true, maxSessions: full ? 0 : 500 } } }, errors: [] }),
      missionBrain: (ask: { host: string; agent?: string; named?: boolean; avoid?: string[] }, relay: (host: string, backend: string) => { why?: string }) => {
        asks.push(JSON.stringify([ask.host, ask.agent ?? null, ask.named ?? false, ask.avoid ?? []]));
        const answer = relay(ask.host, 'codex');
        return answer.why ? { wait: `no mission brain: ${answer.why}` } : { door: 'native', agent: 'codex', route: 'codex', payer: 'codex', model: null, account: null, pace: null, why: 'sim' };
      },
      relayDoor: () => ({ door: 'relay', why: 'sim' }), prepareRelayMission: () => ({ ok: true, url: 'http://relay.invalid' }),
      launchMission: (host: string, _id: string, text: string) => { launched.push(`${host}:${text}`); return { ok: true, id: 'sim' }; },
      mail: () => true,
    } as unknown as ConductorPorts;
    const d = { now, dir, runId: 'sim', ports, policy: { ...p, yield: { ...p.yield, explorationShare: 0, forcedCapsule: false } } };
    // One round draws at most this many goals for a server (ONE-WAITING-GOAL-KEEPS-NO-SERVER); the rest keep their place in line, unasked.
    const drawn = repairStage(JSON.parse(initial), d.policy, +now, ctx.universeRoot).row.kMax;
    assert(drawn > 3 && drawn < goals.length, `the draws of a round: ${drawn}`);
    nodePlace(d);
    const ledger = readLedger(d);
    const rows = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s)).filter(e => e.kind === 'mission-brain-wait');
    ctx.recorder.event('brain-asked-once', { asks: asks.length, unique: new Set(asks).size, rows: rows.length, waited: Object.values(ledger.goals).filter(g => g.brainWait).length });
    // One ordinary, one named, one resumed, and two draws for the goal that tried Claude.
    assert(asks.length <= hosts.length * 5, `too many asks: ${asks.length}`);
    assert.equal(Object.values(ledger.goals).filter(g => g.brainWait?.why.includes('relay seats codex 0/0')).length, drawn);
    assert(rows.every(e => e.goals >= 1 && e.cells.length === Math.min(3, e.goals) && e.cell === e.cells[0]));
    assert.equal(rows.reduce((n, e) => n + e.goals, 0), hosts.length * drawn);
    assert(asks.some(a => a.includes('claude')) && asks.some(a => a.includes('"codex",true')) && asks.some(a => a.includes('"codex",false')));
    full = false; asks.length = 0; nodePlace(d);
    assert(launched.length > 0, 'a free seat on the next tick starts work');
    const placed = Object.values(readLedger(d).batches).filter(b => b.state === 'placed').map(b => [b.host, b.goals]);
    const fresh = join(ctx.universeRoot, 'fresh', 'loop-agents', 'fleet-conductor'); mkdirSync(fresh, { recursive: true });
    writeFileSync(join(fresh, 'ledger.json'), initial); writeFileSync(join(fresh, 'execution.json'), execution);
    nodePlace({ ...d, dir: fresh });
    assert.deepEqual(Object.values(readLedger({ dir: fresh }).batches).filter(b => b.state === 'placed').map(b => [b.host, b.goals]), placed,
      'a seat open from the start and one opened before the next tick place the same goals on the same hosts');
    return { ok: true };
  },
}];
