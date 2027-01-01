// 12-31: of 136 reviews started in one hour 41 ended «review cap 0». The loop named rented servers by their CPU and memory; the placement kept no seat
// for a review there, so each waited for ten minutes on a place that could not come, while the permanent servers had free seats.
// Real: the loop's own reading of the room, the placement's own seats, the operating value, the server ledger. Synthetic: the three servers, which are signed in themselves (a rented one takes the same road with the value of the relay).
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveFleetRoom, onlySeats } from './src/kit/review-loop/fleet.ts';
import { livePlacementDeps } from './src/agent-substrate/review-placement.ts';
import { setOpsValue } from './src/kit/ops-values/live.ts';
import { recordWorldEvents } from './src/resource-ledger/resource-ledger.ts';
import { writeHost } from './src/resource-ledger/host-registry.ts';
import { liveWriteRows } from './src/kit/host-readiness/live.ts';
import { liveReadinessGate } from './src/kit/host-readiness/index.ts';
import { resetResourceFactsCache } from './src/kit/resource-facts/index.ts';
const root = process.env.ELANOUS_STATE_DIR, ledger = process.env.RESOURCE_FACTS_LEDGER, now = Date.now(), at = new Date(now).toISOString(), failures = [];
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': observed ' + JSON.stringify(seen)); };
const hosts = ['worker-a', 'worker-b', 'worker-c'];
writeFileSync(process.env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: Object.fromEntries(hosts.map(h => [h, { paid: false }])) }));
for (const host of hosts) {
  const added = writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason: 'SimKit', addTags: ['role:hand', 'role:review', 'role:gate', 'billing:owned', 'capability:userns'] }, { ledgerPath: ledger, now: new Date(now - 1) });
  want('the server stands in the ledger', added.result === 'applied', added);
}
recordWorldEvents(hosts.map(host => ({ event: 'world-actor', at, by: 'GUARDIAN', actor: { id: 'host:' + host, kind: 'host', mode: 'owner', host, meta: { ncpu: 32, load1: 0, loadAt: at, memAvailGb: 128, diskFreeMb: 65536 } } })), ledger);
liveWriteRows(hosts.map(host => ({ host, row: { at, verdict: 'ready', failed: [], passed: [...liveReadinessGate().contract.checks.keys()], repoLagH: 0, kind: 'relay' } })), ledger, new Date(now));
mkdirSync(join(root, 'loop-agents/guardian'), { recursive: true }); mkdirSync(join(process.env.ELANOUS_SEAT_STATE, 'RES-INFRA'), { recursive: true });
writeFileSync(join(process.env.ELANOUS_SEAT_STATE, 'RES-INFRA/POOL-CAPS.json'), JSON.stringify({ review_cap: {} }));
writeFileSync(join(root, 'loop-agents/guardian/stage-slots.json'), JSON.stringify({ at, stages: { review: { cap: 9 }, judge: { cap: 9 } } }));
const set = value => setOpsValue({ key: 'review-host-caps.yaml#placement.own_login.cap', value, by: 'GUARDIAN', why: 'scene' }, { stateRoot: root });
const look = () => { resetResourceFactsCache(); return liveFleetRoom(root, Date.now()); };
const said = await set(0); want('the value is written', said.ok, said);
const seats = livePlacementDeps(root, { loopRoute: 'review' }).hosts().hosts.map(h => [h.host, h.cap]);
want('the placement keeps no seat on the three servers', seats.length === 3 && seats.every(s => s[1] === 0), seats);
const none = look();
want('no review starts where no seat is', none.review.length === 0, none.review);
want('the other work of these servers keeps its room', none.judge.length > 0, none.judge);
await set(1); const one = look().review;
want('one seat each: one start each', [...one].sort().join() === hosts.join(), one);
await set(2); const two = look().review;
want('two seats each: never more than two starts for a server', two.length > 3 && hosts.every(h => two.filter(x => x === h).length <= 2), two);
const left = onlySeats(['a', 'a', 'a', 'b', 'c', 'd'], [{ host: 'a', cap: 3, inflight: 1 }, { host: 'b', cap: 1, inflight: 1 }, { host: 'c', cap: null, inflight: 0 }]);
want('running reviews hold their seats; a server the placement does not list is asked by the review itself', left.join() === 'a,a,d', left);
console.log('RESULT ' + JSON.stringify(failures));
process.exit(0);
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-REVIEW-STARTS-ONLY-WHERE-A-SEAT-IS', title: 'The loop starts a review on a server only while the placement has a free seat there',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-seats'); mkdirSync(root, { recursive: true });
    const child = spawnSync('bun', ['--eval', script], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { // not-policy: end of a hung child
      PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: join(root, 'config'), XDG_CACHE_HOME: join(root, 'cache'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_PHASE_OFF: '1', ELANOUS_SEAT_STATE: join(root, 'seats'), RESOURCE_FACTS_LEDGER: join(root, 'world.jsonl'), RESOURCE_FACTS_POLICY: join(root, 'policy.json'), ELANOUS_REVIEW_SLOT_ROOT: join(root, 'slots') } as unknown as NodeJS.ProcessEnv });
    const line = child.stdout?.split('\n').find(l => l.startsWith('RESULT ')), said = child.stderr || child.stdout || '';
    ctx.recorder.event('review.seats', { line: line ?? null });
    if (!line) return { ok: false, reason: 'the child gave no result', diff: `${child.status} ${said.slice(-1500)}` };
    const failures = JSON.parse(line.slice(7)) as string[];
    return failures.length ? { ok: false, reason: 'a review starts where no seat is', diff: failures.join(' | ') } : { ok: true };
  },
}];
