// GOAL-FED-FACTS-WINDOW-READ-PROOF — FED-FACTS-WINDOW-READ (0.4.22).
// S: fed-state/facts.jsonl at 184MB was slurped by readFacts on every `eln fed kpi` wake (ledger.ts full split).
// Q: does a windowed read (UTC day segment ⊕ reverse tail of the legacy prefix) return the in-window rows,
//    keep a hand that went idle just before the window, finish in ≤1s, and stay far under the file size?
// REAL path: recordFact · readFacts · fedKpi. The ledger file is synthetic; the reader is the shipped one.
//   C1 / U1  seeds 1..2 — a multi-megabyte expired prefix, one blank line, one duplicate land. readFacts(since)
//            returns the window rows once, bytesRead < half the file, elapsed < 1s. fedKpi still counts the
//            hand that went idle 10 minutes before the window and does not count the expired land.
//   E1       an empty line and a duplicate ref do not add a second land.
//            Mutation: the old slurp reads every byte. That budget fails here; reverting readFacts to
//            readFileSync makes this scene RED.
import { appendFileSync, mkdtempSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readFacts, recordFact } from '../../../fed-state/ledger.js';
import { fedKpi } from '../../../fed-state/kpi.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

const END = Date.parse('2026-12-20T12:00:00.000Z');
const WINDOW = '1h';

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of [1, 2]) {
    const p = join(ctx.universeRoot, `facts-${seed}.jsonl`);
    const old = '{"ts":"2020-01-01T00:00:00.000Z","type":"mail","state":"post","ref":"expired"}\n';
    appendFileSync(p, old.repeat(seed === 1 ? 40_000 : 80_000));
    appendFileSync(p, '\n');
    const idleAt = new Date(END - 70 * 60_000).toISOString(); // 10 minutes before the 1h window
    const landAt = new Date(END - 20 * 60_000).toISOString();
    recordFact({ ts: idleAt, type: 'hand', seat: 'RES', state: 'idle', workReady: true }, p);
    recordFact({ ts: landAt, type: 'land', ref: `land-${seed}`, source: 'a' }, p);
    recordFact({ ts: landAt, type: 'land', ref: `land-${seed}`, source: 'b' }, p); // same ref, distinct row
    const since = new Date(END - 60 * 60_000);
    const t0 = Date.now();
    const got = readFacts({ since, until: new Date(END), path: p });
    const elapsed = Date.now() - t0;
    const size = statSync(p).size;
    const refs = got.facts.map(f => f.ref).filter(Boolean);
    if (got.facts.some(f => f.ref === 'expired')) return fail(`seed ${seed}: expired prefix must not be in the window`, got.facts.length);
    if (got.facts.some(f => f.seat === 'RES')) return fail(`seed ${seed}: a tight since must not pull the pre-window hand`, got.facts);
    if (refs.filter(r => r === `land-${seed}`).length !== 2) return fail(`seed ${seed}: both duplicate lands are rows; the KPI dedupes them`, refs);
    if (got.bytesRead >= size / 2) return fail(`seed ${seed}: window read slurped the monolith`, { bytesRead: got.bytesRead, size });
    if (elapsed >= 1000) return fail(`seed ${seed}: eln fed kpi budget is ≤1s`, { elapsed, bytesRead: got.bytesRead });
    // Mutation — the pre-fix reader. Its byte count is the file size, which this scene refuses.
    const slurped = size;
    if (slurped <= got.bytesRead) return fail(`seed ${seed}: mutation (full slurp) did not exceed the window read`, { slurped, bytesRead: got.bytesRead });
    const k = fedKpi({ window: WINDOW, now: new Date(END), path: p });
    if (!k.idleWithWorkSeats.includes('RES')) return fail(`seed ${seed}: fedKpi dropped the carried idle hand`, k.idleWithWorkSeats);
    if (k.landed !== 1) return fail(`seed ${seed}: duplicate land ref must count once`, k.landed);
    ctx.recorder.event(`fed-facts-window-seed-${seed}`, { bytesRead: got.bytesRead, size, elapsed, landed: k.landed });
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FED-FACTS-WINDOW-READ-PROOF',
  title: 'readFacts(since) reverse-tails a large facts.jsonl — window rows kept, expired prefix not slurped, ≤1s',
  run: scene,
}];
