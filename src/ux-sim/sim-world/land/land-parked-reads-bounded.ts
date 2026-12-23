// LAND-PARKED-READS-BOUNDED — 12-23 09:16 KST: the decide budget was 180 s and the decide phase ran 735 s. 357 PRs were put off to the
// next tick, and each of them still read its receipts (1.6 s) to learn whether a pregate should be asked for it.
// Real: tickLand with its budget, order, cache and rehome. Given: the PR list, a slow receipt desk, the clock.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { ReceiptRehome } from '../../../land-graph/receipt-rehome.js';
import type { IncrementalDecideDeps } from '../../../land-graph/incremental-decide.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (n: number): string => `a${String(n).padStart(39, '0')}`;
const pr = (n: number): PrInfo => ({ number: n, head: sha(n), base: 'main', draft: false, state: 'OPEN', title: `feat: #${n}`, author: 'HAND-1', files: [`src/mod-${n}/index.ts`], headRef: `hand/pr-${n}` });
interface World { readonly cap: number; /** seconds of one receipt read */ readonly read: number; readonly open?: boolean; readonly red?: boolean | ((n: number) => boolean); readonly ticks?: number }
async function ticks(w: World, stateRoot: string) {
  let clock = 0; const reads: number[] = [], asked: number[] = [], everAsked: number[] = [], prs = Array.from({ length: 100 }, (_, i) => pr(80000 + i));
  const incremental: IncrementalDecideDeps = { mainSha: () => 'm'.repeat(40), mainChangedFiles: () => new Set(prs.flatMap(p => p.files)), receiptFingerprint: (n, h) => `verified-receipts|none:${n}:${h.slice(0, 12)}` };
  const rehome: ReceiptRehome = { perTickMax: w.cap, stranded: () => ({ stranded: false, why: '' }), collect: () => [],
    open: n => w.open || (w.ticks && everAsked.includes(n)) ? { key: `job-${n}`, status: 'queued' } as never : null,
    submit: n => { asked.push(n); everAsked.push(n); return { key: `job-${n}`, status: 'queued', reused: false } as never; } };
  const deps = (): LandDeps => ({ stateRoot, now: () => new Date('2026-12-23T00:16:00Z'), mode: 'live', slots: 2, listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt: (n, h) => { reads.push(n); clock += w.read * 1000; return (typeof w.red === 'function' ? w.red(n) : w.red) ? { dir: `/r/${n}`, head: h, host: 'sim', focused: [], rawDir: '/sim', focusedExit: 1, red: { failed: [{ name: 'focused', exit: 1 }] } } as never : null; },
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    reviewHoldFp: () => 'rh:[null,true,[],[]]', incremental, clock: () => clock, decideBudgetSec: 180, rehome });
  const run = async () => { reads.length = 0; asked.length = 0; clock = 0; const r = await tickLand(deps()); return { sec: clock / 1000, reads: reads.length, asked: asked.length, putOff: r.decisions.filter(d => /^decide budget /.test(d.why ?? '')).length,
    inFlight: r.decisions.filter(d => / · in-flight job-\d+$/.test(d.why ?? '')).length, everAsked: new Set(everAsked).size, twice: everAsked.length - new Set(everAsked).size,
    rows: readFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), 'utf8').split('\n').filter(l => l.includes(' · in-flight job-')).length }; };
  await run();   // puts the tail off once; the second tick finds PRs that were put off before
  let r = await run(); for (let i = 1; i < (w.ticks ?? 1); i++) r = await run();
  return r;
}
const CASES: Record<string, { world: World; ok(r: Awaited<ReturnType<typeof ticks>>): boolean }> = {
  // the shape of 12-23: the cap is reached after two, the rest of the tail reads nothing
  'CAP-REACHED': { world: { cap: 2, read: 10 }, ok: r => r.putOff > 0 && r.sec <= 180 + 10 + 20 && r.asked === 2 },
  // edge: a wide cap and slow reads: one work share (60 s) is the end, and the tail is still served for that long
  'SLOW-READS': { world: { cap: 100, read: 10 }, ok: r => r.putOff > 0 && r.sec <= 180 + 10 + 60 && r.asked >= 6 },
  // edge: each put-off PR has a job already: no receipt is read and none is asked twice
  'ALREADY-ASKED': { world: { cap: 100, read: 10, open: true }, ok: r => r.putOff > 0 && r.sec <= 190 && r.asked === 0 && r.inFlight === r.putOff && r.rows === r.putOff },
  // edge: the first 40 of the tail carry a RED that the receipt list does not show, and one tick reads six: the ones behind them still get their turn,
  // and no tick reads for longer than its share
  'SLOW-REDS-IN-FRONT': { world: { cap: 100, read: 10, red: n => n < 80070, ticks: 14 }, ok: r => r.everAsked >= 25 && r.twice === 0 && r.sec <= 250 },
  // edge: a RED that carries is an answer: nothing is asked for it
  'RED-IS-AN-ANSWER': { world: { cap: 100, read: 10, red: true }, ok: r => r.putOff > 0 && r.asked === 0 && r.sec <= 250 },
};
export const CASE_NAMES = Object.keys(CASES);
export async function redOf(name: string, root: string): Promise<string | null> {
  const r = await ticks(CASES[name]!.world, join(root, name)); return CASES[name]!.ok(r) ? null : JSON.stringify(r);
}
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `LAND-PARKED-READS-BOUNDED-${name}`, title: `A put-off PR does not spend the next minutes of the tick: ${name}`,
  async run(ctx) { const red = await redOf(name, ctx.universeRoot); ctx.recorder.event('land.decide.parked-reads', { ok: !red }); return red ? simWorldFailure(red) : { ok: true }; },
}));
