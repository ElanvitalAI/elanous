// PASS-WRITES-ONCE — 12-30: one placement pass wrote the whole ledger, 80 MB, again for each body it was going to send. The refill held the turn for 41 % of the time, up to 85 seconds,
// and captains, renewals and revivals stood in line. Real placement, turn, start, git and policy (the world of REPAIR-GOALS-GO-TO-SUBAGENTS); GitHub, the servers and the bodies are made up.
import assert from 'node:assert/strict';
import { cpSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadCellBusyPolicy } from '../../../kit/cell-busy/index.js';
import { ledgerPath, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { endTurn, tryTurn, turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { reserveRepair } from '../../../kit/work-pull/repair-reservation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './repair-goals-go-to-subagents.js';

const NUMBERS = [1, 2, 3, 4, 5, 6], BODIES = 3, ID = (n: number) => `LAND-REPAIR-${n}`;
async function setup(root: string) {
  const w = await world(root, Object.fromEntries(NUMBERS.map(n => [n, { branch: `fleet/part-${n}` }])), undefined, 0), dir = w.d().dir, path = ledgerPath({ dir });
  const seen = { files: new Set<string>(), held: [] as boolean[], known: [] as boolean[], asked: 0, bodies: 0 };
  let atBody: ((n: number) => void) | undefined, clock: (() => number) | undefined;
  const slow = () => Bun.sleepSync(150), free = () => { const mine = { dir, runId: 'somebody-else' }, ok = tryTurn(mine); if (ok) endTurn(mine); return ok; };
  // A body has its place when its two pull requests are locked. The pass asks for the time after each place.
  const locked = () => NUMBERS.filter(n => { const lock = reserveRepair(join(root, 'state'), n); lock?.[Symbol.dispose](); return !lock; }).length;
  const time = (now: number) => {
    if (turnHolder({ dir })) for (const all = Math.floor(locked() / 2); seen.bodies < all;) { seen.files.add(String(statSync(path, { bigint: true }).ino)); atBody?.(++seen.bodies); }
    return clock ? clock() : now;
  };
  const d = (): ConductorDeps => { const x = w.d(); return { ...x, cellBusy: loadCellBusyPolicy(), ports: { ...x.ports, cellLeases: () => new Map(), clock: () => time(+x.now),
    // GitHub takes its time, and is asked before the turn.
    openPrs: () => { slow(); seen.held.push(!free()); return NUMBERS.map(n => { const v = x.ports.prView(n)!; return { number: n, state: v.state, isDraft: true, headRefOid: v.head, headRefName: v.branch, baseRefName: v.base, title: v.title, labels: [], isCrossRepository: false, files: [] }; }) as never; },
    // The server takes its time too: somebody else can write meanwhile, and the ledger knows the body that is about to run.
    launch: (h, batch, goals, env, kind) => { slow(); seen.held.push(!free()); seen.known.push(goals.every(g => readLedger({ dir }).goals[g.id]?.batch === batch) && !!readLedger({ dir }).batches[batch]); return x.ports.launch(h, batch, goals, env, kind); },
  } satisfies ConductorPorts }; };
  const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
  return { w, d, dir, seen, events, place: () => runConductorNode('place', d()), sent: () => w.launches.flatMap(x => x.goals.map(g => g.id)), status: (n: number, at = dir) => readLedger({ dir: at }).goals[ID(n)]!.status, body: (f?: (n: number) => void) => { atBody = f; }, clock: (f?: () => number) => { clock = f; } };
}
const claims = (dir: string) => existsSync(join(dir, 'moved')) ? readdirSync(join(dir, 'moved')) : [];
async function passes(root: string): Promise<unknown> {
  // C1: six goals in three bodies, and the ledger is the same file from the first place taken to the last. Each body is in it before it starts, and nobody waits for a server or for GitHub.
  const a = await setup(join(root, 'many')); let taken = -1;
  // Until the ledger says it, a hand that asks for one of these pull requests is refused by its lock.
  a.body(n => { if (n === BODIES) taken = NUMBERS.filter(pr => { const lock = reserveRepair(join(root, 'many/state'), pr); lock?.[Symbol.dispose](); return lock; }).length; });
  await a.place(); assert.equal(taken, 0, 'a hand could take a pull request of this pass');
  const tick = a.events().filter(e => e.kind === 'place-tick' && Number(e.savesHeld) > 0)[0];
  assert.deepEqual([a.sent().sort(), a.seen.files.size], [NUMBERS.map(ID), 1], a.w.log());
  assert.ok(Number(tick?.savesHeld) >= BODIES, JSON.stringify(tick));
  assert.deepEqual([a.seen.known.length, a.seen.known.every(Boolean), a.seen.held.length > BODIES, a.seen.held.some(Boolean)], [BODIES, true, true, false], JSON.stringify([...a.seen.known, ...a.seen.held]));
  // C2: the next round places none of them again.
  await a.place(); assert.equal(a.sent().length, NUMBERS.length); assert.deepEqual(claims(a.dir), []);
  // E1: an error ends the pass in the middle. What had its place keeps it, and the others go in the next round; no goal goes twice.
  const b = await setup(join(root, 'error')); b.body(n => { if (n === 2) b.clock(() => { throw new Error('the clock stands still'); }); });
  const broke = await b.place().catch(e => ({ outcome: 'error', error: String(e) })), had = NUMBERS.filter(n => b.status(n) === 'placed');
  assert.deepEqual([broke.outcome, had.length > 0 && had.length < NUMBERS.length, b.sent()], ['error', true, []], `${JSON.stringify(broke).slice(0, 300)} ${b.w.log()}`);
  b.body(); b.clock(); await b.place(); assert.deepEqual([new Set(b.sent()).size, b.sent().length, b.sent().some(id => had.map(ID).includes(id))], [NUMBERS.length - had.length, NUMBERS.length - had.length, false], b.w.log());
  // E2: the process is cut in the middle: this copy of its folder is what it leaves. Nothing was sent, and the ledger says that all of them still wait.
  const c = await setup(join(root, 'cut')), left = join(root, 'left'); c.body(n => { if (n === BODIES) { assert.deepEqual(c.sent(), []); cpSync(c.dir, left, { recursive: true }); } });
  await c.place(); assert.deepEqual(NUMBERS.map(n => c.status(n, left)), NUMBERS.map(() => 'verified')); assert.equal(Object.keys(readLedger({ dir: left }).batches).length, 0);
  return { held: tick?.savesHeld, bodies: a.sent().length, afterError: b.sent().length };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'PASS-WRITES-ONCE', title: 'A placement pass writes the ledger once, before it gives the turn back and before any body is sent', async run(ctx) {
  try { ctx.recorder.event('passes', { seen: await passes(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800), 'a placement pass writes the ledger for each body, or loses a place'); }
} }];
