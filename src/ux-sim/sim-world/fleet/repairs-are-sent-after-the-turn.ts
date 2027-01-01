// REPAIRS-ARE-SENT-AFTER-THE-TURN — 12-29: one placement round of the fleet held the ledger for 25 to 120 seconds, and everybody else waited: captains, renewals, answers. Up to 45 seconds
// of it were pull requests on their way to servers. Real placement, start, git and policy (the world of REPAIR-GOALS-GO-TO-SUBAGENTS); GitHub and the bodies are made up.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { nodePlace, readLedger, runPendingLaunches, type ConductorPorts, type LaunchJob } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './repair-goals-go-to-subagents.js';

type Seed = NonNullable<ConductorPorts['seedRepair']>;
async function sends(root: string): Promise<unknown> {
  const pr = () => ({ 42: { branch: 'fleet/part-42' } as { branch: string; state?: string } });
  const setup = async (name: string, prs = pr()) => {
    const w = await world(join(root, name), prs), d = w.d(), seeds: string[] = [], real = d.ports.seedRepair as Seed; let during: (() => void) | undefined, no: string | undefined;
    w.policy.yield.subagentCodeMax = 0; d.ports.typecheckSlot = () => false;   // the body is a child harness, and its pull request is sent from here
    d.ports.seedRepair = ((h, t) => { seeds.push(h); if (no === h) return { ok: false, detail: 'the disk is full' }; const r = real(h, t); during?.(); return r; }) as Seed;
    const place = () => (nodePlace({ ...w.d(), deferLaunch: true }).queuedLaunches ?? []) as LaunchJob[], start = (jobs: LaunchJob[]) => runPendingLaunches({ ...w.d(), deferLaunch: true }, jobs);
    return { w, d, prs, seeds, place, start, while: (f?: () => void) => { during = f; }, refuse: (h?: string) => { no = h; } };
  };
  // C1: the round takes the place and sends nothing. The head is sent afterwards, and the body starts from it.
  const a = await setup('one'), jobs = a.place(); assert.equal(jobs.length, 1, a.w.log()); assert.deepEqual(a.seeds, [], 'a head was sent while the ledger was held');
  assert.equal(jobs[0]!.capsuleArgs?.kind, 'child-harness'); assert.equal(a.w.row().status, 'placed');
  // C2: another round while the head is still on its way does not begin the same pull request again.
  assert.deepEqual(a.place(), []); await a.start(jobs); assert.deepEqual(a.place(), []);
  assert.equal(a.w.launches.length, 1); assert.equal(a.seeds.length, 1); const l = a.w.launches[0]!;
  assert.equal(l.env.ELANOUS_REPAIR_HEAD, a.w.tip('fleet/part-42')); assert.equal(l.goals[0]!.gatewayRepair?.pr, 42);
  // C3: somebody pushes while the head is on its way. Nothing starts on the old head, nobody is blamed, and the next round begins with the new one, once.
  const b = await setup('moved'), old = b.w.tip('fleet/part-42'); b.while(() => { b.while(); b.w.push('fleet/part-42', 'src/shared.py', 'other head\n'); });
  await b.start(b.place()); assert.equal(b.w.launches.length, 0, 'a body began on a head that is gone'); assert.deepEqual([b.w.row().status, b.w.row().attempts], ['verified', 0]);
  await b.start(b.place()); assert.equal(b.w.launches.length, 1, b.w.log()); assert.notEqual(b.w.launches[0]!.env.ELANOUS_REPAIR_HEAD, old); assert.equal(b.w.launches[0]!.env.ELANOUS_REPAIR_HEAD, b.w.tip('fleet/part-42'));
  // E1: it is closed meanwhile: no body.
  const c = await setup('closed'); c.while(() => { c.prs[42]!.state = 'CLOSED'; }); await c.start(c.place()); assert.equal(c.w.launches.length, 0); assert.equal(c.w.row().attempts, 0);
  // E2: GitHub does not answer the second look. The head was read before it was sent, so the body starts.
  const e = await setup('unread'), view = e.d.ports.prView; const ready = e.place(); e.while(() => { e.d.ports.prView = () => null; }); await e.start(ready); e.d.ports.prView = view; assert.equal(e.w.launches.length, 1, e.w.log());
  // E3: a server that cannot take it is not asked again for this head while another one is there, and the goal keeps its tries.
  const f = await setup('refused'), first = f.d.ports.hosts('capsule' as never)[0]!; f.d.ports.hosts = ((_: string, q?: { candidates: { host: string }[] }) => q ? q.candidates.map(x => x.host) : [first, 'other-server']) as unknown as ConductorPorts['hosts'];
  const one = f.place(); f.refuse(one[0]!.host); await f.start(one); assert.equal(f.w.launches.length, 0); assert.equal(f.w.row().attempts, 0); assert.deepEqual(readLedger(f.d).goals['LAND-REPAIR-42']!.seedRefused?.hosts, [one[0]!.host]);
  const two = f.place(); assert.equal(two.length, 1, f.w.log()); assert.notEqual(two[0]!.host, one[0]!.host);
  return { seeds: a.seeds.length, launches: a.w.launches.length };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'REPAIRS-ARE-SENT-AFTER-THE-TURN', title: 'A pull request is sent to its server after the round has given the ledger back', async run(ctx) {
  try { ctx.recorder.event('repairs', { seen: await sends(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'a pull request is sent while the ledger is held'); }
} }];
