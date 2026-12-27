import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { linkNew, turnPath } from '../../../kit/fleet-conductor/turn.js';
import { nodePlace, readLedger, runPendingLaunches, saveLedger, type ConductorPorts, type LaunchJob } from '../../../kit/fleet-conductor/graph-nodes.js';
import { goal } from './fleet-place-in-two-minutes.js';
import { world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'REPAIR-STARTS-SIDE-BY-SIDE';
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

async function setup(root: string, repairs: number, cells: number) {
  const prs = Object.fromEntries(Array.from({ length: repairs }, (_, i) => [i + 1, { branch: `fleet/repair-${i + 1}` }]));
  const w = await world(root, prs);
  const d = w.d(), hosts = Array.from({ length: 12 }, (_, i) => `worker-${i + 1}`);
  const ledger = readLedger(d);
  for (let i = 0; i < cells; i++) {
    const cell = { ...goal(`CELL-${i}`, 'verified'), priority: 'P2' };
    ledger.goals[cell.id] = cell;
  }
  saveLedger(d, ledger);
  const ports = d.ports;
  ports.hosts = ((_purpose, query) => query ? query.candidates.map(c => c.host) : hosts) as ConductorPorts['hosts'];
  ports.resourceRoom = ((_host, inflight) => ({ cap: 1, left: Math.max(0, 1 - inflight), slots: 1 })) as NonNullable<ConductorPorts['resourceRoom']>;
  const policy = { ...d.policy, placement: { ...d.policy.placement, hostBatchesMax: 1, launchConcurrency: 12, placeBudgetSec: 90 },
    yield: { ...d.policy.yield, subagentHostMax: 12, subagentCodeMax: 32, subagentBrainMax: 32 } };
  return { w, d: { ...d, policy, deferLaunch: true }, hosts };
}

async function parallel(root: string, slow: boolean) {
  const { w, d } = await setup(root, 13, 40);
  let now = 0, active = 0, peak = 0, maxHost = 0;
  const activeHosts = new Map<string, number>(), waiting = new Map<string, () => void>(), completed: Array<{ host: string; at: number }> = [];
  d.ports.clock = () => now;
  d.ports.seedRepair = (async (host: string) => {
    active++; peak = Math.max(peak, active);
    const count = (activeHosts.get(host) ?? 0) + 1; activeHosts.set(host, count); maxHost = Math.max(maxHost, count);
    await new Promise<void>(resolve => waiting.set(host, resolve));
    active--; activeHosts.set(host, count - 1); completed.push({ host, at: now });
    return { ok: true, base: 'base' };
  }) as unknown as NonNullable<ConductorPorts['seedRepair']>;
  const out = nodePlace(d), jobs = (out.queuedLaunches ?? []) as LaunchJob[];
  const repairs = jobs.filter(j => j.seedRepair), other = jobs.filter(j => !j.seedRepair);
  assert.ok(repairs.length > 0 && other.length > 0, `both kinds must be reserved: ${JSON.stringify({ jobs: jobs.length, repairs: repairs.length, other: other.length, out })}`);
  assert.equal(waiting.size, 0, 'seeding ran while the ledger turn was held');
  assert.ok(!((out.holds ?? []) as Array<{ code: string }>).some(h => h.code === 'place-time'));
  const running = runPendingLaunches(d, jobs);
  for (let i = 0; i < 100 && waiting.size < Math.min(4, repairs.length); i++) await tick();
  assert.equal(waiting.size, Math.min(4, repairs.length));
  const slowHost = [...waiting.keys()][0]!;
  for (let round = 0; round < 20; round++) {
    const ready = [...waiting.entries()].filter(([host]) => !slow || host !== slowHost || now >= 60_000);
    if (ready.length) { now += 8_000; for (const [host, done] of ready) { waiting.delete(host); done(); } }
    else if (slow && waiting.has(slowHost)) now = 60_000;
    await tick();
    if (completed.length === repairs.length) break;
  }
  const result = await running;
  assert.equal(completed.length, repairs.length);
  assert.ok(peak <= 4 && peak > 1 && maxHost === 1, JSON.stringify({ peak, maxHost }));
  assert.ok(result.placed.length > 0 && w.launches.some(x => x.goals.some(g => g.id.startsWith('CELL-'))));
  if (slow) assert.ok(completed.some(x => x.host !== slowHost && x.at < 60_000), JSON.stringify(completed));
  return completed.filter(x => x.host !== slowHost).map(x => x.at);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Repairs and other work start together without waiting for a slow host',
  async run({ universeRoot }) {
    const fast = await parallel(join(universeRoot, 'fast'), false);
    const slow = await parallel(join(universeRoot, 'slow'), true);
    assert.ok(fast.length && slow.length && Math.min(...slow) === Math.min(...fast));

    const share = await setup(join(universeRoot, 'share'), 13, 40);
    const shareLedger = readLedger(share.d);
    for (const g of Object.values(shareLedger.goals)) if (g.kind === 'land-repair') g.ownPrRefused = 'the check is red';
    saveLedger(share.d, shareLedger);
    const realNow = Date.now, pin = share.d.ports.accountPin;
    let clock = realNow();
    share.d.ports.accountPin = ((...args) => { clock += 32_000; return pin(...args); }) as ConductorPorts['accountPin'];
    let shareJobs: LaunchJob[];
    try {
      Date.now = () => clock;
      shareJobs = (nodePlace(share.d).queuedLaunches ?? []) as LaunchJob[];
    } finally { Date.now = realNow; }
    const otherAt = shareJobs.findIndex(j => !j.seedRepair);
    assert.ok(otherAt >= 2 && shareJobs.slice(0, otherAt).every(j => j.seedRepair), 'other work lost its time to repairs');

    const retry = await setup(join(universeRoot, 'refusal'), 1, 0);
    let refused = '';
    retry.d.ports.seedRepair = ((host: string) => { if (!refused) { refused = host; return { ok: false, detail: 'host refused' }; } return { ok: true, base: 'base' }; }) as NonNullable<ConductorPorts['seedRepair']>;
    const first = nodePlace(retry.d), firstJobs = (first.queuedLaunches ?? []) as LaunchJob[];
    assert.equal(firstJobs.length, 1);
    await runPendingLaunches(retry.d, firstJobs);
    const back = retry.w.row('LAND-REPAIR-1');
    assert.equal(back.status, 'verified'); assert.equal(back.attempts, 0);
    const again = nodePlace(retry.d), nextJobs = (again.queuedLaunches ?? []) as LaunchJob[];
    assert.equal(nextJobs.length, 1); assert.notEqual(nextJobs[0]!.host, refused);
    await runPendingLaunches(retry.d, nextJobs);
    assert.equal(retry.w.row('LAND-REPAIR-1').attempts, 0);

    // edge: a program that lives keeps the start of one server and never gives it back. The round ends in its time, the other servers start,
    // and the goal of that server is back in the line with no attempt counted.
    const stuck = await setup(join(universeRoot, 'stuck'), 0, 3), short = { ...stuck.d, policy: { ...stuck.d.policy, placement: { ...stuck.d.policy.placement, launchTimeoutSec: 1 } } };
    const stuckJobs = (nodePlace(short).queuedLaunches ?? []) as LaunchJob[], kept = stuckJobs[0]!, cell = kept.capsuleArgs!.goals[0]!.id;
    assert.ok(stuckJobs.length === 3, JSON.stringify(stuckJobs.map(j => j.host)));
    assert.ok(linkNew(turnPath({ dir: join(short.dir, 'start-locks', `host-${encodeURIComponent(kept.host)}`, '0') }), JSON.stringify({ run: 'stuck-start', pid: process.pid, at: '2026-12-26T05:00:00.000Z' })));
    const from = Date.now(), round = await runPendingLaunches(short, stuckJobs);
    assert.ok(Date.now() - from < 20_000 && round.placed.length === 2 && round.placed.every(p => p.host !== kept.host), JSON.stringify(round));
    const waits = stuck.w.row(cell);
    assert.deepEqual([waits.status, waits.attempts], ['verified', 0]);
    assert.ok(readFileSync(join(short.dir, 'events.jsonl'), 'utf8').includes('is held by stuck-start'), 'the event names who keeps the place');

    const alone = await setup(join(universeRoot, 'alone'), 13, 0);
    alone.d.ports.seedRepair = (() => ({ ok: true, base: 'base' })) as NonNullable<ConductorPorts['seedRepair']>;
    const only = nodePlace(alone.d), onlyJobs = (only.queuedLaunches ?? []) as LaunchJob[];
    assert.ok(onlyJobs.length > 8 && onlyJobs.every(j => j.seedRepair), JSON.stringify(only));
    await runPendingLaunches(alone.d, onlyJobs);
    return { ok: true };
  },
}];
