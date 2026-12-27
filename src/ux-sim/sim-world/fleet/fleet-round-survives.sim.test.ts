// ROUND-SURVIVES-ONE-ERROR — S: one conductor run serves every goal and host. C: one goal whose text cannot be judged, one host whose door
// throws, or one unreadable PR list ended the run with nothing placed (12-23, the CEO: «one error must not stop the whole»). Q: what does one
// error cost? A: that goal or that host, for one tick. Observed: goal-error, host-error, open-prs-unread. Recovery: the next tick asks again.
// Fake device = the ports of FLEET-PLACE-IN-TWO-MINUTES. Real code = the conductor's graph file and nodes.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { fleetConductorGraphPath, nodePlace, nodeVerify, nodeWrite, walkConductorGraph, type ConductorPorts, type GoalStatus } from '../../../kit/fleet-conductor/graph-nodes.js';
import { goal, world } from './fleet-place-in-two-minutes.js';

const root = mkdtempSync(join(tmpdir(), 'round-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
type Goal = ReturnType<typeof goal>;
const bare = (id: string, status: GoalStatus = 'verified') => ({ ...goal(id, status), files: undefined }) as unknown as Goal;
const over = (w: ReturnType<typeof world>, ports: Record<string, unknown>) => { const d = w.d('main'); return { ...d, ports: { ...d.ports, ...ports } as unknown as ConductorPorts }; };

test('C1 · a node that fails before the placement does not skip it: the ready goal is placed', async () => {
  for (const node of ['route', 'write', 'verify', 'execution']) {
    const w = world(root, `c1-${node}`, { goals: [goal('G-1', 'verified'), goal('G-2', 'routed'), goal('G-3', 'written')], batches: [] });
    const graph = join(root, `${node}.yaml`), shipped = fleetConductorGraphPath();
    const document = parse(oldFormText(readFileSync(shipped, 'utf8'), shipped)) as { nodes: Array<{ node_id: string; recipe: string }> };
    const target = document.nodes.find(n => n.node_id === node);
    expect(target?.recipe).toBe(`cmd:fleet-conductor-${node}`);
    target!.recipe = 'cmd:fleet-conductor-broken';
    writeFileSync(graph, stringify(document));
    const d = over(w, { boardList: () => [{ id: 'NEW', version: '0.4.24', priority: 'P0', title: 'NEW', done: 'd', kind: 'implement', world: 'ops' }], boards: () => ['0.4.24'] });
    const run = await walkConductorGraph(d, graph);
    expect(run.outcomes[run.path.indexOf(node)]).toBe('error');
    expect(w.seen.launched).toEqual(['h1:G-1']);
  }
}, 60_000);

test('C2 · a goal that cannot be judged stays where it is; the others are judged and written', async () => {
  const bad = { ...goal('BAD', 'written'), goal: { broken: true } } as unknown as Goal;
  const w = world(root, 'c2', { goals: [bad, goal('G-1', 'written')], batches: [] });
  nodeVerify(w.d('main'));
  expect(w.goals().BAD!.status).toBe('written');
  expect(w.goals()['G-1']!.status).toBe('card');   // judged: the stand-in text lacks lines every goal needs
  expect(w.events('goal-error')).toMatchObject([{ at: 'verify', goal: 'BAD' }]);

  const v = world(root, 'c2w', { goals: [{ ...bare('BAD', 'routed'), contract: { core: null } } as unknown as Goal, goal('G-1', 'routed'), goal('G-2', 'routed')], batches: [] });
  await nodeWrite(v.d('main'));
  expect(['BAD', 'G-1', 'G-2'].map(id => v.goals()[id]!.status)).toEqual(['routed', 'written', 'written']);
  expect(v.events('goal-error')).toMatchObject([{ at: 'write', goal: 'BAD' }]);
}, 60_000);

test('C3 · a host whose door throws is out for the tick and the next host gets the work', () => {
  const w = world(root, 'c3', { goals: ['G-1', 'G-2', 'G-3', 'G-4'].map(id => bare(id)), batches: [], hosts: ['h1', 'h2'] });
  nodePlace(over(w, { market: (h: string) => { if (h === 'h1') throw Error('database is locked'); return 'local'; } }));
  expect(w.seen.launched.map(x => x.split(':')[0])).toEqual(['h2']);
  expect(w.events('host-error').every(e => e.host === 'h1' && /database is locked/.test(String(e.error)))).toBe(true);
  expect(Object.values(w.goals()).filter(g => g.status === 'placed' && !g.batch)).toHaveLength(0);
});

test('C4 · an unreadable list of open PRs holds only the goals that name files', () => {
  const w = world(root, 'c4', { goals: [goal('FILES', 'verified'), bare('FREE')], batches: [] });
  nodePlace(over(w, { openPrs: () => { throw Error('rate limit'); } }));
  expect(w.seen.launched).toEqual(['h1:FREE']);
  expect(w.goals().FILES!.status).toBe('verified');
  expect(w.events('open-prs-unread')).toMatchObject([{ goals: 1 }]);
});

test('E1 · while too many goals fail, a repair still goes and new work waits', () => {
  const at = new Date(Date.parse('2026-12-22T07:00:00Z')).toISOString(), ended = (id: string, status: GoalStatus) => ({ ...goal(id, status), progressAt: at });
  const red = { ...bare('RED'), kind: 'main-red', repairKey: 'k1' } as unknown as Goal;
  const w = world(root, 'e1', { goals: [ended('D', 'done'), ended('F-1', 'failed'), ended('F-2', 'failed'), bare('NEW'), red], batches: [] });
  nodePlace(over(w, { openRepairs: () => [] }));
  expect(w.seen.launched).toEqual(['h1:RED']);
  expect(w.goals().NEW!.status).toBe('verified');
});
