// REVIEWED-HEADS-GET-THEIR-CHECK-FIRST: the real tick of the land graph over forty pull requests, more than its time reaches. Made up are the list, the
// receipts, the reviews and the desk that takes the checks; every read of a receipt costs ten seconds of the tick's clock.
import { join } from 'node:path';
import type { IncrementalDecideDeps } from '../../../land-graph/incremental-decide.js';
import { PUT_OFF_TO, setHold, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { ReceiptRehome } from '../../../land-graph/receipt-rehome.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (n: number): string => `a${String(n).padStart(39, '0')}`;
const pr = (n: number): PrInfo => ({ number: n, head: sha(n), base: 'main', draft: false, state: 'OPEN', title: `feat: #${n}`, author: 'HAND-AGY-3', files: [`src/mod-${n}/index.ts`], headRef: `hand/pr-${n}` });

function world(stateRoot: string, engine: string, slow = 10_000, perTickMax = 2, clear = new Set([60037, 60038]), slowReview = 0) {
  const prs = Array.from({ length: 40 }, (_, i) => pr(60000 + i)), asked: number[] = [], mails: Array<{ to: string; body: string }> = [], reads: boolean[] = [];
  // what stands at the very end of the line: read and nothing to fix · reviewed clear but held · reviewed with a core finding
  const heldClear = 60036, core = 60039, green = 60000;
  const jobs = new Set<number>(); let clock = 0;
  const rehome: ReceiptRehome = {
    perTickMax, stranded: () => ({ stranded: false, why: 'made up' }),
    open: n => jobs.has(n) ? { key: `k-${n}`, pr: n, head: sha(n), status: 'queued', rc: null } : null,
    submit: n => { const reused = jobs.has(n); if (!reused) { jobs.add(n); asked.push(n); } return { key: `k-${n}`, reused, terminal: false, status: 'queued' }; },
    collect: () => [],
  };
  const incremental: IncrementalDecideDeps = { mainSha: () => sha(1), mainChangedFiles: () => new Set(),
    receiptFingerprint: (n, h) => `verified-receipts|${n === green ? `g:${n}-${h.slice(0, 12)}-host:1:1` : ''}||rev:0|tri:0|led:x` };
  const list = { fetchedAt: 1, prs: [] } as unknown as ReturnType<NonNullable<LandDeps['openSnapshot']>>;
  const deps: LandDeps = {
    now: () => new Date('2026-12-25T06:00:00.000Z'), stateRoot: join(stateRoot, engine), mode: 'live', slots: 0,
    listPrs: async () => prs, openSnapshot: () => list, prNow: async (n, given) => { reads.push(given === list); return n === 59000 ? { ...pr(n), state: 'MERGED' } : prs.find(p => p.number === n) ?? null; },
    receipt: () => { clock += slow; return null; }, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    terra: n => { clock += slowReview; return clear.has(n) || n === heldClear ? { verdict: 'WARN', securityFindings: [], mustFix: [] } : n === core ? { verdict: 'WARN', securityFindings: [], mustFix: ['a real fault'] } : null; },
    land: async () => ({ rc: 0, text: '' }), post: (to, body) => { mails.push({ to, body }); }, record: () => {},
    incremental, clock: () => clock, decideBudgetSec: 180, rehome,
  };
  return { deps, prs, asked, mails, reads, clear, heldClear, core, tick: async () => { clock = 0; return tickLand(deps); }, now: () => clock, faster: () => { slow = 0; } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'REVIEWED-HEADS-GET-THEIR-CHECK-FIRST', title: 'A pull request whose review is clear gets its check before those that only waited longer, and a tick that does not get round is told', async run(ctx) {
  const bad: string[] = [], w = world(ctx.universeRoot, ctx.engine); let asks = 0;
  const is = (what: string, got: unknown, want: unknown): void => { asks++; if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`); };
  setHold(w.deps.stateRoot, w.heldClear, 'a person reads it first', 'OP', w.deps.now());

  // 1) The first tick keeps no order yet; the second has time for eighteen and room for two checks.
  await w.tick(); w.asked.length = 0;
  const second = await w.tick();
  const reached = new Set(second.decisions.filter(x => !/decide budget/u.test(x.why ?? '')).map(x => x.pr));
  is('both clear heads were decided or asked for', [...w.clear].filter(n => !reached.has(n) && !w.asked.includes(n)), []);
  is('a held head takes no place in front', w.asked.includes(w.heldClear), false);
  is('a head with a core finding takes no place in front of the others', w.asked.includes(w.core) && w.asked.length <= 2 && !reached.has(60001), false);
  ctx.recorder.event('order', { asked: w.asked.slice(), reached: [...reached].length });

  // 2) Two ticks that put off more than five times what they looked at are told once, to both.
  const s = world(join(ctx.universeRoot, 'slow'), ctx.engine, 100_000);
  await s.tick(); await s.tick(); await s.tick();
  const told = s.mails.filter(m => m.body.includes('두 바퀴 이어서')); is('told once to each', told.map(m => m.to), [...PUT_OFF_TO]);
  s.faster(); await s.tick(); await s.tick();
  is('a tick that gets round is not told', s.mails.filter(m => m.body.includes('두 바퀴 이어서')).length, PUT_OFF_TO.length);

  // 3) The checks a clear head needs are asked for in the tick that puts it off, not in the one after.
  const fresh = [60101, 60102, 60103, 60104], n = world(join(ctx.universeRoot, 'new'), ctx.engine, 100_000, 8, new Set(fresh));
  await n.tick(); n.prs.push(...fresh.map(pr)); n.asked.length = 0; await n.tick();
  // The time of the tick is over after two, and the reads for those put off are bounded too: the third is asked for although no tick put it off before.
  is('asked in the tick that puts it off', n.asked.filter(x => fresh.includes(x)).sort(), fresh.slice(0, 3));
  ctx.recorder.event('told', { mails: told.length, asked: n.asked.slice() });

  // 5) Reviews that take a second each: the look at them ends after ten, and the tick goes on in the old order.
  const lag = world(join(ctx.universeRoot, 'lag'), ctx.engine, 0, 2, new Set([60037, 60038]), 1_000);
  await lag.tick(); const late = await lag.tick();
  is('slow reviews do not hold the tick', late.decisions.length >= 40 && lag.now() <= 12_000, true);

  // 4) A read no merge hangs on is given the list that is there.
  is('every such read had the list', w.reads.every(Boolean) && s.reads.every(Boolean), true);
  ctx.recorder.event('assert', { ok: bad.length === 0, asks, bad });
  return bad.length ? simWorldFailure(bad.join(' · ')) : { ok: true };
} }];
