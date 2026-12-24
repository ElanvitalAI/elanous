// WAIT-SAYS-THE-SERVERS. S: on 12-24 at 13:28 the ledger said of 691 waiting goals «the guardian is draining the host». Q: what did they wait for? A: one
// server was draining; seven were at their number of batches, four overloaded, one short of disk. The shipped placement node runs here on synthetic servers.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from './spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const room = (n: number) => ({ cap: n, left: n, slots: n });
const NOW = new Date('2026-12-24T04:28:00.000Z');
/** Servers named «drain…» are being emptied; the word after the dash of the others is why they take nothing. */
function run(root: string, servers: string[]): { waits: string[]; told: string } {
  const c = rig(join(root, 'fleet-conductor'), 'G-0', h => h !== 'none', { hosts: () => servers,
    drain: ((h: string) => h.startsWith('drain') ? 'sim' : undefined) as unknown as ConductorPorts['drain'],
    resourceRoom: ((h: string) => h.startsWith('drain') ? room(h.length) : { ...room(0), why: h.split('-')[1]!.replace('_', ' ') }) as unknown as ConductorPorts['resourceRoom'] });
  const path = join(c.dir, 'ledger.json'), l = JSON.parse(readFileSync(path, 'utf8')) as { goals: Record<string, GoalRow> };
  for (const id of ['G-1', 'G-2']) l.goals[id] = { ...l.goals['G-0']!, id };
  writeFileSync(path, JSON.stringify(l));
  const d = c.d(NOW); nodePlace(d);
  const tick = readFileSync(join(c.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind: string; holds?: { code: string; why: string; servers?: number }[] }).filter(e => e.kind === 'place-tick').at(-1);
  const top = tick?.holds?.[0];
  return { waits: [...new Set(Object.values(readLedger(d).goals).map(g => `${g.wait?.code} | ${g.wait?.why} | ${g.wait?.hosts?.length}`))], told: `${top?.code} ${top?.servers}` };
}
const DRAINING = 'host-draining | the guardian is draining the host';
const CASES: Record<string, { title: string; servers: string[]; want: ReturnType<typeof run> }> = {
  '': { title: 'One server is being emptied and four take nothing: the four are the reason, with their number', servers: ['drain1', 'a-batch_cap', 'b-overloaded', 'c-batch_cap', 'd-below disk floor'],
    want: { waits: ['host-room | 4 server(s) take nothing: 2 batch cap · 1 overloaded · 1 below disk floor | 4'], told: 'host-room 4' } },
  '-ALL-FULL': { title: 'With no server free the reason is each server\'s own, not «no host has room»', servers: ['a-batch_cap', 'b-overloaded'], want: { waits: ['host-room | 2 server(s) take nothing: 1 batch cap · 1 overloaded | 2'], told: 'host-room 2' } },
  '-DRAIN-IS-THE-REASON': { title: 'When most servers are being emptied, that stays the reason', servers: ['drain1', 'drain2', 'a-batch_cap'], want: { waits: [`${DRAINING} | 2`], told: 'host-draining 2' } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, c]): SimWorldScenario => ({ id: `WAIT-SAYS-THE-SERVERS${name}`, title: c.title,
  async run(ctx) { const r = run(ctx.universeRoot, c.servers); ctx.recorder.event('wait', { r }); return JSON.stringify(r) === JSON.stringify(c.want) ? { ok: true as const } : { ok: false as const, reason: 'the wait names the wrong servers', diff: JSON.stringify({ r, want: c.want }) }; } }));
