// SILENT-MISSION-CLOSES-ITS-HOST. S: on 12-24 two missions on one spot wrote nothing for 40 minutes while they worked; every spot was closed to
// missions, and 370 of 435 waiting goals had no place. Q: which servers does a mission close? A: none while HQ reads it as running, and only its
// own when HQ cannot hear it. The shipped harvest, execution and placement nodes run here; servers and bodies are synthetic.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeExecution, nodeHarvest, nodePlace, readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from './spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-24T04:18:00.000Z');
/** Old missions on worker-a (one server each when `apart`), then four goals that need a mission. A server with an old mission has no seat left. */
function run(root: string, o: { heard: boolean; apart?: true }): { closed: string[]; on: string[] } {
  const hosts = ['worker-a', 'worker-b', 'worker-c'], on: string[] = [];
  const c = rig(join(root, 'fleet-conductor'), 'G-0', h => h !== 'none', {
    hosts: () => hosts, missionAvailable: () => ({ door: 'native', why: 'sim' }), launchMission: (host, id) => { on.push(host); return { ok: true, id }; },
    readMission: (host, id) => id.startsWith('OLD') ? o.heard ? { status: 'running', id } : { unreachable: 'unanswered' } : { status: 'running', id },
  });
  const d = c.d(NOW), path = join(c.dir, 'ledger.json'), l = JSON.parse(readFileSync(path, 'utf8')) as { goals: Record<string, GoalRow>; batches: Record<string, unknown> };
  for (const id of ['G-1', 'G-2', 'G-3']) l.goals[id] = { ...l.goals['G-0']!, id };
  for (let i = 0; i < d.policy.yield.maxSilentMissions; i++) {
    const host = o.apart ? hosts[i]! : 'worker-a', id = `OLD-${i}`;
    l.goals[id] = { ...l.goals['G-0']!, id, status: 'placed', batch: id, host } as GoalRow;
    l.batches[id] = { id, host, goals: [id], at: new Date(+NOW - (d.policy.yield.noReplyMin + 10) * 60_000).toISOString(), state: 'placed', account: null, executionPath: 'mission', hostClass: 'spot', missionId: id, goalKinds: {} };
  }
  writeFileSync(path, JSON.stringify(l));
  nodeHarvest(d); nodeExecution(d);
  const closed = Object.keys((JSON.parse(readFileSync(join(c.dir, 'execution.json'), 'utf8')) as { limited: Record<string, true> }).limited);
  nodePlace(d);
  return { closed: closed.sort(), on: [...new Set(Object.values(readLedger(d).batches).filter(b => !b.id.startsWith('OLD')).map(b => b.host))].sort() };
}
const CASES: Record<string, { title: string; o: Parameters<typeof run>[1]; want: ReturnType<typeof run> }> = {
  'STILL-WORKS': { title: 'Missions that HQ reads as running close nothing, however long they write no line', o: { heard: true }, want: { closed: [], on: ['worker-b', 'worker-c'] } },
  'CLOSES-ITS-HOST': { title: 'Missions HQ cannot hear close their own server, and the others go on', o: { heard: false }, want: { closed: ['worker-a'], on: ['worker-b', 'worker-c'] } },
  'APART-CLOSES-NONE': { title: 'One unheard mission on each of two servers closes neither', o: { heard: false, apart: true }, want: { closed: [], on: ['worker-c'] } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, c]): SimWorldScenario => ({ id: `SILENT-MISSION-${name}`, title: c.title,
  async run(ctx) { const r = run(ctx.universeRoot, c.o); ctx.recorder.event('silent-mission', { r }); return JSON.stringify(r) === JSON.stringify(c.want) ? { ok: true as const } : { ok: false as const, reason: 'a silent mission closed the wrong servers', diff: JSON.stringify({ r, want: c.want }) }; } }));
