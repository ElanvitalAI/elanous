// SPOT-WARM-POOL-LEND-CLEAN-RETURN: the shipped graphs, fleet ledger, pool ledger and loan door over a fake cloud. Each fake spot really holds
// files, processes and a relay key, and a job writes down what it finds when it starts, so a skipped or unconfirmed cleaning shows as a leak.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { borrowSpot, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { nodeRefill, refillLoop } from '../../../kit/fleet-conductor/refill.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { poolSpots } from '../../../res-graphs/spot-warm-pool.js';
import { goal, world } from './fleet-place-in-two-minutes.js';
import { spotWorld } from './guardian-spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const HQ = 'a'.repeat(40), NEXT = 'b'.repeat(40), HOUR = 3600;
interface Box { files: string[]; procs: string[]; key: string | null; sha: string; cleaned: number; base?: string[]; seal?: string; unsaved?: boolean }
type Fault = 'clean' | 'silent' | 'key' | 'proc' | null;

export function poolWorld(universe: string) {
  const boxes: Record<string, Box> = {}, jobs: Record<string, 'running' | 'ended' | 'lost'> = {}, placed: Record<string, number> = {};
  const seen: string[] = [], dead = new Set<string>();
  const s = { waiting: 0, blocked: 0, hq: HQ, fault: null as Fault, spend: false, keys: 0, tests: 0 };
  const w = spotWorld(universe, { now: new Date('2026-12-22T10:00:00+09:00'), deskRunning: () => ({}), placedBatches: () => placed, stageSlots: () => ({ stages: { test: s.tests ? { cap: 7, localRoom: 0, signalAgeMin: 0, queueDepth: s.tests, kpi: { waitPerSlot: s.tests / 7 } } : { cap: 1, localRoom: 1, signalAgeMin: 0, kpi: { waitPerSlot: 0 } } } }) });
  const { policy } = w.deps(), proofs = join(w.root, 'spot-workers', policy.onboard.hand!.proofDir);
  mkdirSync(proofs, { recursive: true });
  for (const family of new Set(policy.offers.map(o => o.imageFamily)))   // the images already passed a real job
    writeFileSync(join(proofs, `${family.replace(/[^A-Za-z0-9._-]/g, '-')}.json`), JSON.stringify({ imageFamily: family, host: 'spot-proof', batch: 'proof', at: w.now.toISOString(), envelopes: [] }));
  const box = (host: string): Box => boxes[host] ??= { files: [], procs: [], key: null, sha: s.hq, cleaned: 0 };
  const deps = (): SpotDeps => {
    const d = w.deps();
    return { ...d, stateRoot: universe, lease: async () => ({ ok: true, detail: '' }), warmEnabled: false, hqSha: () => s.hq,
      policy: { ...d.policy, onboard: { ...d.policy.onboard, hand: { ...d.policy.onboard.hand!, relayLeases: [] } },
        budget: { ...d.policy.budget, ...(s.spend ? { stageDailyCapUsd: 0 } : {}) } } as SpotDeps['policy'],
      pool: {
        work: () => ({ servable: s.waiting, blocked: s.blocked }),
        job: id => jobs[id] ?? 'none',
        commitAt: sha => sha === HQ ? 1_000_000 : sha === NEXT ? 1_000_000 + 24 * HOUR : null,
        stop: async host => { const b = box(host); if (s.fault !== 'proc') b.procs = []; return b.procs.length; },
        save: async host => box(host).unsaved ? 'checkpoint of 1 work trees did not arrive' : null,
        revoke: async host => { const b = box(host), key = b.key; b.key = null; if (s.fault === 'key') return false; if (key) dead.add(key); return true; },
        build: async host => box(host).sha,
        clean: async (host, seal) => {
          const b = box(host);
          if (s.fault === 'silent' || (!seal && b.base)) return null;   // the script does not answer on a wrong machine or a second «first»
          b.cleaned++;
          if (!seal) { b.base = [...b.files]; b.seal = `seal of ${b.base.join()}`; }
          else if (seal !== `seal of ${b.base!.join()}`) return { left: 1, keys: 0 };
          else if (s.fault !== 'clean') b.files = [...b.base!];
          return { left: b.files.length - b.base!.length, keys: b.key ? 1 : 0, ...(seal ? {} : { seal: b.seal }) };
        },
      } };
  };
  const keep = () => w.walk('warm-pool-keeper', deps());
  const guard = () => w.walk('guardian-spot-workers', deps());
  /** One job: borrows, starts, notes what an earlier job left, then leaves its own traces. */
  const start = (host: string, id: string): string | null => borrowSpot(deps(), host, id) ?? run(host, id);
  const run = (host: string, id: string): null => {
    const b = box(host);
    seen.push(...b.files, ...b.procs, ...(b.key ? [b.key] : []));
    b.files = [`file of ${id}`]; b.procs = [`process of ${id}`]; b.key = `key of ${id} ${++s.keys}`;
    jobs[id] = 'running'; placed[host] = 1;
    return null;
  };
  const end = (host: string, id: string, how: 'ended' | 'lost' = 'ended') => { jobs[id] = how; delete placed[host]; };
  const live = () => w.fleet().workers.filter(x => x.stage === 'warm/lend' && x.state === 'ready').map(x => x.host);
  const acts = (act: string) => w.events().filter(e => e.kind === 'spot-pool' && e.act === act);
  /** Work waits → the guardian warms one spot → the keeper proves it clean. */
  const warm = async (waiting = 1): Promise<string> => { s.waiting = waiting; await guard(); await keep(); return live()[0] ?? ''; };
  return { w, s, box, seen, dead, deps, keep, guard, start, run, end, live, acts, warm };
}
type World = ReturnType<typeof poolWorld>;
type Check = (what: string, got: unknown, want?: unknown) => void;

const scene = (id: string, title: string, body: (p: World, is: Check) => Promise<void>): SimWorldScenario => ({ id: `SPOT-WARM-POOL-LEND-CLEAN-RETURN${id}`, title,
  async run({ universeRoot }): Promise<SimWorldScenarioOutcome> {
    const bad: string[] = [], p = poolWorld(universeRoot);
    try { await body(p, (what, got, want = true) => { if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${what}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }); }
    finally { p.w.restoreEnv(); }
    return bad.length ? { ok: false, diff: bad.join(' | ') } : { ok: true };
  } });

/** The cleaning could not be confirmed: this spot is never lent again, it leaves, and a new one takes its place. */
async function replaced(p: World, is: Check, fault: Fault) {
  const host = await p.warm(2);
  is('first loan', p.start(host, 'job-1'), null);
  p.end(host, 'job-1'); p.s.fault = fault; p.w.tick(3);
  await p.keep();
  is('not lent again', typeof p.start(host, 'job-2'), 'string');
  is('dropped', p.acts('drop').length, 1);
  is('returned to the cloud', p.w.cloud[host]?.state, 'terminated');
  p.s.fault = null; p.w.tick(3);
  const next = await p.warm();
  is('a new one is warm', !!next && next !== host);
  is('the next job starts there', p.start(next, 'job-2'), null);
  is('leaks', p.seen, []);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('', 'Waiting work → warm, lend, clean, return; nothing of the first job reaches the second; no work → 0', async (p, is) => {
    const host = await p.warm();
    is('one warm spot', p.live().length, 1);
    is('the server ledger says it is warm', (p.w.registry[host]?.tags as string[] | undefined)?.includes('pool:warm'));
    is('first loan', p.start(host, 'job-1'), null);
    p.w.tick(3); await p.keep();
    is('a running job is left alone', p.box(host).procs.length, 1);
    p.end(host, 'job-1'); p.w.tick(3); await p.keep();
    is('cleaned after the job', p.box(host).cleaned, 2);
    is('second loan', p.start(host, 'job-2'), null);
    is('leaks', p.seen, []);
    is('the first key is dead', p.dead.has('key of job-1 1'));
    p.end(host, 'job-2'); p.s.waiting = 0; p.w.tick(3); await p.keep();
    for (let i = 0; i < 3; i++) { p.w.tick(3); await p.keep(); await p.guard(); }
    is('no work: none left within 10 minutes', p.live(), []);
    is('ledger', ['warm', 'lend', 'return', 'drop'].map(a => p.acts(a).length), [1, 2, 2, 1]);
    is('lent at once', p.acts('lend').every(e => Number(e.idleS) <= 60));
  }),
  scene('-CONDUCTOR', 'The conductor\'s own door: a goal that arrives starts on the warm spot within a minute, one goal to a spot', async (p, is) => {
    const host = await p.warm(3);
    const c = world(p.w.root, 'conductor', { goals: [goal('D-1', 'done'), goal('D-2', 'done'), goal('D-3', 'done')], batches: [], hosts: [host] });
    const { ports, policy: { refill } } = c.d('t'), ledger = join(c.dir, 'ledger.json'), looked = { ...refill, loopSec: 1.6, everySec: 0.5, roomSec: 3600 };
    const launched: Array<{ goals: string[]; id: string; at: number }> = [];
    Object.assign(ports, {
      resourceRoom: (_: string, inflight: number) => ({ cap: 4, left: Math.max(0, 4 - inflight), slots: 4 }),
      borrow: (h: string, id?: string) => borrowSpot(p.deps(), h, id), poolSpots: () => poolSpots({ root: p.w.root }),
      launch: (h: string, id: string, goals: Array<{ id: string }>) => { launched.push({ goals: goals.map(g => g.id), id, at: Date.now() }); p.run(h, id); return { ok: true, detail: 'ok' }; },
    });
    let passes = 0, asked = 0;
    await refillLoop(() => c.d(`tick-${passes}`), looked, async (d, known) => {
      const out = await nodeRefill(d, known);
      if (!passes++) { const l = readLedger({ dir: c.dir }); for (const id of ['G-1', 'G-2', 'G-3']) (l.goals as Record<string, unknown>)[id] = goal(id, 'verified'); writeFileSync(ledger, JSON.stringify(l)); asked = Date.now(); }
      return out;
    });
    is('one goal took the spot', launched.map(l => l.goals.length), [1]);
    // The loop above looks every half second instead of every `every_sec`; the work of the pass itself is counted as it was.
    const wall = (launched[0]?.at ?? Infinity) - asked, looks = Math.ceil(Math.max(0, wall - Number(c.events('refill')[0]?.tookMs ?? 0)) / 500);
    is('seconds from the ask to the start', looks * refill.everySec + wall / 1000 <= 60);
    is('the others wait', Object.values(c.goals()).filter(g => g.status === 'verified').length, 2);
    const first = launched[0]?.id ?? '';
    p.end(host, first); c.seen.ended = [first]; await c.refill(1);
    is('not before it is clean', launched.length, 1);
    p.w.tick(3); await p.keep();
    await refillLoop(() => c.d('tick-next', 2), { ...looked, loopSec: 0.1 });
    is('then the next one, alone', launched.map(l => l.goals.length), [1, 1]);
    is('leaks', p.seen, []);
  }),
  scene('-E1', 'A cleaning that leaves a file, or gives no answer → never lent again, replaced', async (p, is) => { await replaced(p, is, 'clean'); }),
  scene('-E1-SILENT', 'The host does not confirm the cleaning → never lent again, replaced', async (p, is) => { await replaced(p, is, 'silent'); }),
  scene('-POOL-FILE-LOST', 'The pool ledger is lost → a used spot is not taken for a fresh one', async (p, is) => {
    const host = await p.warm(2);
    is('first loan', p.start(host, 'job-1'), null);
    p.end(host, 'job-1'); rmSync(join(p.w.root, 'spot-workers', 'pool.json')); p.w.tick(3); await p.keep();
    is('not lent again', typeof p.start(host, 'job-2'), 'string');
    is('returned to the cloud', p.w.cloud[host]?.state, 'terminated');
    is('leaks', p.seen, []);
  }),
  scene('-BASE-CHANGED', 'A job changed what the spot remembered of its fresh state → HQ sees it, and the spot is dropped', async (p, is) => {
    const host = await p.warm(2);
    is('first loan', p.start(host, 'job-1'), null);
    p.box(host).base = ['file of job-1']; p.end(host, 'job-1'); p.w.tick(3); await p.keep();
    is('not lent again', typeof p.start(host, 'job-2'), 'string');
    is('returned to the cloud', p.w.cloud[host]?.state, 'terminated');
    is('leaks', p.seen, []);
  }),
  scene('-UNSAVED', 'Work that did not reach HQ → the spot is kept, not lent, fills no warm place, and HEAL is told after an hour', async (p, is) => {
    const host = await p.warm();
    is('first loan', p.start(host, 'job-1'), null);
    p.end(host, 'job-1'); p.box(host).unsaved = true; p.w.tick(3); await p.keep();
    is('nothing deleted', p.box(host).files, ['file of job-1']);
    is('not lent', typeof p.start(host, 'job-2'), 'string');
    const other = (await p.warm(), p.live().filter(h => h !== host));
    is('another is warm', other.length, 1);
    is('kept', p.w.cloud[host]?.state, 'running');
    is('not told yet', p.w.incidents.length, 0);
    p.w.tick(60); await p.keep();
    is('told', p.w.incidents.filter(i => i.includes(host)).length, 1);
    p.box(host).unsaved = false; p.w.tick(3); await p.keep();
    is('saved later: clean', p.box(host).files, []);
  }),
  scene('-E2', 'The last job\'s key is not confirmed dead → not back in the pool', async (p, is) => { await replaced(p, is, 'key'); }),
  scene('-E3', 'A process of the last job still runs → not lent', async (p, is) => { await replaced(p, is, 'proc'); }),
  scene('-E4', 'Two jobs ask for one spot → one gets it', async (p, is) => {
    const host = await p.warm();
    is('one winner', [p.start(host, 'job-1'), p.start(host, 'job-2')], [null, 'the warm spot is lent to job-1']);
    is('leaks', p.seen, []);
    const more = (await p.warm(), p.live().filter(h => h !== host));
    is('the other gets the next', more.map(h => p.start(h, 'job-2')), [null]);
  }),
  scene('-E5', 'A warm spot is reclaimed → not counted, and a new one only while work waits', async (p, is) => {
    const host = await p.warm();
    p.w.cloud[host]!.state = 'terminated'; p.w.tick(3);
    await p.w.walk('guardian-spot-watch', p.deps());
    is('out of the count', p.live(), []);
    is('not lent', p.start(host, 'job-1') !== null || !p.w.fleet().workers.some(x => x.host === host && !x.endedAt));
    p.s.waiting = 0; await p.guard();
    is('no work, no new one', p.live(), []);
    p.w.tick(3); is('work, a new one', !!await p.warm());
  }),
  scene('-E6', 'The day\'s money is spent → none is warmed, with the reason; a running job goes on', async (p, is) => {
    const host = await p.warm();
    is('loan', p.start(host, 'job-1'), null);
    p.s.spend = true; p.w.tick(3); await p.guard(); await p.keep();
    is('no new spot', p.live(), [host]);
    is('the job runs', p.box(host).procs.length, 1);
    is('reason kept', /cap|budget|\$/i.test(String(p.acts('want').at(-1)?.why)));
  }),
  scene('-E7', 'Work waits but none can start → none is warmed', async (p, is) => {
    p.s.blocked = 5; await p.guard(); await p.keep();
    is('none', p.w.calls.filter(c => c.startsWith('launch:')).length, 0);
  }),
  scene('-ROOM-SHORT', 'Another stage asks for more spots than there is room for → the pool still gets its one, and only its one', async (p, is) => {
    p.s.tests = 300;
    is('one warm spot', !!await p.warm(5));
    p.w.tick(5); await p.guard();
    is('no second one', p.w.fleet().workers.filter(x => x.stage === 'warm/lend' && !x.endedAt).length, 1);
    is('the rest went to the other stage', p.w.fleet().workers.some(x => x.stage === 'test' && !x.endedAt));
  }),
  scene('-IMAGE-UNPROVEN', 'The pool never buys an image without a proven implementation run; meanwhile the other stages get their spots, and it buys one once the image is proven', async (p, is) => {
    const { offers, onboard } = p.w.deps().policy, proof = (f: string) => join(p.w.root, 'spot-workers', onboard.hand!.proofDir, `${f.replace(/[^A-Za-z0-9._-]/g, '-')}.json`);
    // Only AWS has a known price here, so only its images can be bought; the proven ones are elsewhere.
    const aws = [...new Set(offers.filter(o => o.provider === 'aws').map(o => o.imageFamily))], text = aws.map(f => readFileSync(proof(f), 'utf8'));
    for (const f of aws) rmSync(proof(f));
    p.s.tests = 300; p.s.waiting = 5; await p.guard();
    is('none bought for the pool', p.w.fleet().workers.filter(x => x.stage === 'warm/lend').length, 0);
    is('it says why, once', p.acts('no-offer').map(e => e.why), ['no offer on an image proven for implementation can be bought now']);
    is('the other stage got its spots', p.w.fleet().workers.some(x => x.stage === 'test' && !x.endedAt));
    aws.forEach((f, k) => writeFileSync(proof(f), text[k]!));
    p.w.tick(5);
    is('bought once the image is proven', !!await p.warm(5));
  }),
  scene('-E8', 'A spot far behind HQ\'s build → not lent, replaced, never updated in place', async (p, is) => {
    const host = await p.warm();
    p.s.hq = NEXT;
    is('not lent', /h behind/.test(String(p.start(host, 'job-1'))));
    p.w.tick(3); await p.keep();
    is('returned to the cloud', p.w.cloud[host]?.state, 'terminated');
    const next = await p.warm();
    is('the new one has the build', p.start(next, 'job-1'), null);
  }),
];
