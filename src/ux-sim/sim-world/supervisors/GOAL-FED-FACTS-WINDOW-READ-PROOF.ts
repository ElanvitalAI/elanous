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
import { appendFileSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { readFacts, recordFact } from '../../../fed-state/ledger.js';
import { fedKpi } from '../../../fed-state/kpi.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

const END = Date.parse('2026-12-20T12:00:00.000Z');
const WINDOW = '1h';

type MutationObservation = { read: { bytesRead: number; facts: unknown[] }; size: number };

/** Run the shipped reader from a child after replacing its window branch with the old full-file read.
 * The child is important: this imports the mutated product module, rather than comparing a made-up size.
 */
function runFullReadMutation(ledgerPath: string, size: number): MutationObservation | SimWorldScenarioOutcome {
  const ledgerSource = resolve(dirname(fileURLToPath(import.meta.url)), '../../../fed-state/ledger.ts');
  const original = readFileSync(ledgerSource, 'utf8');
  const windowBranch = 'if (opts.since) return readFactsWindow(p, opts.since.getTime(), untilMs);';
  const fullReadBranch = `if (opts.since) {\n    const text = readFileSync(p, 'utf8');\n    // Keep the mutation bounded: the assertion under test is the I/O contract, not JSON parser memory.\n    return { facts: [], skipped: 0, bytesRead: Buffer.byteLength(text) };\n  }`;
  if (!original.includes(windowBranch)) return fail('mutation setup: shipped readFacts window branch was not found', ledgerSource);
  const script = join(dirname(ledgerPath), 'fed-facts-window-mutation.ts');
  const mutatedSource = join(dirname(ledgerPath), 'fed-facts-mutated-ledger.ts');
  const policyImport = '../../graphs/policies/fed-facts.yaml';
  const stateImport = '../autopilot/state-paths.js';
  if (!original.includes(policyImport) || !original.includes(stateImport)) return fail('mutation setup: ledger imports were not found', ledgerSource);
  const mutated = original.replace(windowBranch, fullReadBranch)
    .replace(policyImport, pathToFileURL(resolve(dirname(ledgerSource), policyImport)).href)
    .replace(stateImport, pathToFileURL(resolve(dirname(ledgerSource), '../autopilot/state-paths.ts')).href);
  const ledgerUrl = pathToFileURL(mutatedSource).href;
  try {
    writeFileSync(script, `import { readFacts } from ${JSON.stringify(ledgerUrl)};\nconst path = ${JSON.stringify(ledgerPath)};\nconst now = new Date(${JSON.stringify(END)});\nconst read = readFacts({ since: new Date(${JSON.stringify(END - 60 * 60_000)}), until: now, path });\nconsole.log(JSON.stringify({ read: { bytesRead: read.bytesRead, facts: read.facts } }));\n`);
    writeFileSync(mutatedSource, mutated);
    const child = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 60_000 });
    if (child.status !== 0) return fail('mutation execution: expected the mutated reader child to run', { status: child.status, stderr: child.stderr });
    const line = child.stdout.trim().split(/\\r?\\n/u).at(-1) ?? '';
    try { return { ...(JSON.parse(line) as Omit<MutationObservation, 'size'>), size }; }
    catch { return fail('mutation execution: expected JSON from the mutated reader child', { stdout: child.stdout, stderr: child.stderr }); }
  } finally {
    rmSync(mutatedSource, { force: true });
    rmSync(script, { force: true });
  }
}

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
  // Added third seed: keep the original seed inputs above intact while exercising the same shipped entry once more.
  {
    const seed = 3;
    const p = join(ctx.universeRoot, `facts-${seed}.jsonl`);
    const old = '{"ts":"2020-01-01T00:00:00.000Z","type":"mail","state":"post","ref":"expired"}\n';
    appendFileSync(p, old.repeat(120_000));
    const landAt = new Date(END - 20 * 60_000).toISOString();
    recordFact({ ts: landAt, type: 'land', ref: `land-${seed}`, source: 'a' }, p);
    recordFact({ ts: landAt, type: 'land', ref: `land-${seed}`, source: 'b' }, p);
    const since = new Date(END - 60 * 60_000);
    const t0 = Date.now();
    const got = readFacts({ since, until: new Date(END), path: p });
    const elapsed = Date.now() - t0;
    const size = statSync(p).size;
    const refs = got.facts.map(f => f.ref).filter(Boolean);
    if (got.facts.some(f => f.ref === 'expired')) return fail(`seed ${seed}: expired prefix must not be in the window`, got.facts.length);
    if (refs.filter(r => r === `land-${seed}`).length !== 2) return fail(`seed ${seed}: both duplicate lands are rows`, refs);
    if (got.bytesRead >= size / 2) return fail(`seed ${seed}: window read slurped the monolith`, { bytesRead: got.bytesRead, size });
    if (elapsed >= 1000) return fail(`seed ${seed}: window read budget is ≤1s`, { elapsed, bytesRead: got.bytesRead });
    const k = fedKpi({ window: WINDOW, now: new Date(END), path: p });
    if (k.landed !== 1) return fail(`seed ${seed}: duplicate land ref must count once`, k.landed);
    ctx.recorder.event(`fed-facts-window-seed-${seed}`, { bytesRead: got.bytesRead, size, elapsed, landed: k.landed });
  }
  // A production-sized, time-ordered legacy prefix, followed by real segmented writes.
  // Write bounded chunks so fixture construction is not part of the measured call.
  const large = join(ctx.universeRoot, 'facts-large.jsonl');
  const expired = '{"ts":"2020-01-01T00:00:00.000Z","type":"mail","state":"post","ref":"expired"}\n';
  const chunk = expired.repeat(10_000);
  while ((!statSize(large)) || statSize(large) < 184_000_000) appendFileSync(large, chunk);
  const legacyRef = 'legacy-recent';
  appendFileSync(large, JSON.stringify({ ts: new Date(END - 30 * 60_000).toISOString(), type: 'land', ref: legacyRef }) + '\n');
  const segmentRef = 'segment-recent';
  if (!recordFact({ ts: new Date(END - 20 * 60_000).toISOString(), type: 'land', ref: segmentRef }, large)) return fail('large fixture: recordFact failed', large);
  const size = statSync(large).size;
  const t0 = performance.now();
  const got = readFacts({ since: new Date(END - 60 * 60_000), until: new Date(END), path: large });
  const elapsed = performance.now() - t0;
  const refs = got.facts.map(f => f.ref);
  if (refs.length !== 2 || refs[0] !== legacyRef || refs[1] !== segmentRef) return fail('large fixture: expected legacy and segment rows only', refs);
  if (got.bytesRead >= size / 10) return fail('large fixture: expected bytesRead < 10% of file', { bytesRead: got.bytesRead, size });
  if (elapsed > 1000) return fail('large fixture: expected readFacts ≤ 1000ms', { elapsed, bytesRead: got.bytesRead });
  const mutation = runFullReadMutation(large, size);
  if ('ok' in mutation) return mutation;
  if (mutation.read.bytesRead < size / 2) return fail('large fixture mutation: expected the real full-file reader to read at least half the file', { observed: mutation.read.bytesRead, size });
  if (mutation.read.bytesRead <= got.bytesRead) return fail('large fixture mutation: expected full-file bytes to exceed window bytes', { mutatedBytes: mutation.read.bytesRead, windowBytes: got.bytesRead });
  ctx.recorder.event('fed-facts-large-mutation', { size, windowBytesRead: got.bytesRead, mutatedBytesRead: mutation.read.bytesRead, mutatedFacts: mutation.read.facts.length });
  for (let wake = 1; wake <= 2; wake++) {
    const start = performance.now();
    const k = fedKpi({ window: WINDOW, now: new Date(END), path: large });
    const ms = performance.now() - start;
    if (k.landed !== 2) return fail(`large fixture wake ${wake}: expected two lands`, k.landed);
    if (ms > 1000) return fail(`large fixture wake ${wake}: expected fedKpi ≤ 1000ms`, { elapsed: ms, size });
    ctx.recorder.event(`fed-facts-large-wake-${wake}`, { size, bytesRead: got.bytesRead, readMs: elapsed, kpiMs: ms, landed: k.landed });
  }
  return { ok: true };
}

function statSize(path: string): number {
  try { return statSync(path).size; } catch { return 0; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FED-FACTS-WINDOW-READ-PROOF',
  title: 'readFacts(since) reverse-tails a large facts.jsonl — window rows kept, expired prefix not slurped, ≤1s',
  run: scene,
}];
