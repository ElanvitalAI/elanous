import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import type { FlowPorts, FlowRow } from '../../../land-graph/goal-flow/index.js';
import { simWorldScenarios as fleetScenes } from '../land/FLEET-GRAPH-EVENTS.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic heads and receipts exercise admission; the real head still needs its own pregate.
const PR = 51546;
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51546-PROOF',
  title: 'Fleet events and main proof gates survive the merge; landing requires a same-head green receipt',
  async run(ctx) {
    const fleet = fleetScenes.find(scene => scene.id === 'FLEET-GRAPH-EVENTS');
    if (!fleet) return simWorldFailure('fleet event scene missing', 'FLEET-GRAPH-EVENTS');
    const fleetResult = await fleet.run(ctx);
    if (!fleetResult.ok) return simWorldFailure('fleet event graph failed', JSON.stringify(fleetResult));

    const rows: FlowRow[] = [];
    const doors: string[] = [];
    let clock = Date.parse('2026-12-27T00:00:00Z');
    const ports: FlowPorts = {
      implemented: async () => PR, headOf: async () => HEAD,
      gate: async name => { doors.push(name); return { ok: true, evidence: 'synthetic pass' }; },
      proofs: async () => { doors.push('proofs'); return { ok: true, evidence: 'synthetic proof' }; },
      repair: async () => null, seats: async () => {},
      landed: async () => ({ ok: true, evidence: 'shadow' }), confirm: async () => ({ ok: true, evidence: 'synthetic green' }),
      rows: () => rows, record: row => rows.push(row), now: () => clock, sleep: async ms => { clock += ms; },
    };
    const walk = await runGoalFlow(ports, false);
    if (!walk.green || doors.join(',') !== 'merge-state,checks,types,proofs,review') {
      return simWorldFailure('main proof gate path missing', JSON.stringify({ doors, path: walk.run.path }));
    }

    const pr: PrInfo = { number: PR, head: HEAD, base: 'main', draft: false, state: 'OPEN', title: 'Fleet graph events repair', author: 'fixture', files: ['src/land-graph/goal-flow/index.ts'] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: HEAD, host: 'fixture', focused: ['src/land-graph/goal-flow/fleet-events.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    async function tick(name: string, receipt: Receipt | null, older: string | null = null) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-27T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === PR && receipt?.head === wanted ? receipt : null,
        olderReceiptHead: () => older, focused: row => row.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 }, security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      return { error: result.error, decision: result.decisions.find(row => row.pr === PR), landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed') };
    }
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    const stale = await tick('stale', { ...green, head: OLD }, OLD);
    const accepted = await tick('green', green);
    const repeat = await tick('green', green);
    const observed = { conflict, red, stale, accepted, repeat, attempts };
    ctx.recorder.event('land.repair.51546.proof', observed);
    if (Object.values(observed).slice(0, 5).some(row => 'error' in row && row.error)
      || conflict.decision?.cls !== 'merge-conflict' || red.decision?.cls !== 'pregate-red' || stale.decision?.cls !== 'stale-head'
      || accepted.decision?.action !== 'land' || accepted.landed?.head !== HEAD || repeat.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('landing admission differs from contract', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
