// READY-GH-OR-HARVEST (12-22): new spots and half of the fixed workers come up without a GitHub login. The mission bundle refused them, and
// a mission that did start there tried to push and stranded its commit. A login or the measured HQ harvest path opens the pad, and without
// a login HQ publishes. Driven through the real nodePlace and nodeHarvest.
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { join } from 'node:path';
import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
import { nodeExecution, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const CASES = { login: ['gh_auth'], harvest: ['hq_harvest'], neither: [] } as const;

export async function harvestScene(root: string, name: keyof typeof CASES, measured = true) {
  const now = Date.now(), host = crypto.randomUUID(), id = 'HARVEST-CELL';
  const login = measured ? name === 'login' : undefined;
  const base = missionFact(host, now, false);
  const readiness = { ...base.readiness!, passed: [...base.readiness!.passed!.filter(x => x !== 'gh_auth'), ...CASES[name]] };
  const fact = { ...base, readiness, capability: healMeasurements(readiness, null) };
  const prompts: string[] = [], shipped: string[] = [];
  let done = false;
  const c = rig(join(root, name + String(login), 'loop-agents', 'fleet-conductor'), id, () => false, {
    hosts: () => [host],
    githubLogin: () => login,
    missionAvailable: () => missionPad(fact, false, null, now),
    launchMission: (_host, _batch, text) => { prompts.push(text); return { ok: true, id: crypto.randomUUID() }; },
    readMission: () => done ? { status: 'done', id: 'synthetic', summary: `Committed.\nCAPSULE_SHIP ${id} branch=fleet/own` } : { status: 'running', id: 'synthetic' },
    shipToHq: input => { shipped.push(`${input.host === host}:${input.branch}`); return { ok: true, pr: 7, head: 'b'.repeat(40) }; },
  });
  const d = c.d(new Date(now));
  nodeExecution(d);
  nodePlace(d);
  done = true;
  nodeHarvest(c.d(new Date(now + 60_000))); await nodeShipRound(c.d(new Date(now + 60_000)));
  return { door: missionPad(fact, false, null, now).door, missions: prompts.length,
    commitOnly: prompts.map(t => t.includes('CAPSULE_SHIP ' + id) && !t.includes('git push -u')), shipped, pr: readLedger(d).goals[id]!.pr ?? null };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-READY-GH-OR-HARVEST-PROOF',
  title: 'A mission host needs a GitHub login or the HQ harvest path; without a login HQ publishes the commit',
  async run(ctx) {
    const got = { login: await harvestScene(ctx.universeRoot, 'login'), harvest: await harvestScene(ctx.universeRoot, 'harvest'),
      unmeasured: await harvestScene(ctx.universeRoot, 'login', false), neither: await harvestScene(ctx.universeRoot, 'neither') };
    const own = { door: 'native', missions: 1, commitOnly: [false], shipped: [], pr: null };
    const want = { login: own, harvest: { door: 'native', missions: 1, commitOnly: [true], shipped: ['true:fleet/own'], pr: 7 }, unmeasured: own,
      neither: { door: 'none', missions: 0, commitOnly: [], shipped: [], pr: null } };
    ctx.recorder.event('ready-gh-or-harvest', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a host without a GitHub login did not hand its mission commit to HQ', diff: JSON.stringify({ got, want }) };
  },
}];
