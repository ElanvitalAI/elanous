// OP-CEO-TICK-DEADLINE — the OP CEO tick (op-ceo-tick · */15) ends inside its tick deadline (op-decide.yaml tick.budget_sec = 150 s)
// even when every external call hangs to its bound, and it ALWAYS leaves one ceo-ticks row ⊕ its decision-ledger row.
// Live 12-18 04:46~ KST: every fire ended `timed out after 180000 ms` · zero rows · the same heal re-persisted itself (OP-CEO-TICK-TIMEOUT-1218).
// The REAL entry point: buildLiveTick (the live wiring · op-mandate/live.ts) → runCeoTick, the same ports the recipe's main builds.
// Fakes: only the external CLIs (eln spawn · ps · lsof · git · the revive child) and the monotonic clock — synthetic events.
//   C1  hang   every call burns its whole bound → no call starts past the deadline · 1 ceo-ticks row · the decision row · unstarted revive fails verification
//   E1  remove the worktree remove door starts at ≥ 20 s left (130 000 ms elapsed) and is deferred «act-budget» one ms later — no half-cut checkout
//   E2  spent  under 2 s left no call starts (rows are still written) · probe: exactly 2 s left still starts the one read
//   U1  mutation  the deadline disabled (a clock that never advances) makes the same checker report violations — the scene is not vacuous
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runOpDecide } from '../../../kit/op-decide/live.js';
import { buildLiveTick, runCeoTick, verifyTick } from '../../../kit/op-mandate/live.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const nowMs = Date.parse('2026-12-18T06:00:00Z');
const old = Date.parse('2026-12-15T06:00:00Z');
const graph = readGraphFile(new URL('../../../../graphs/triggers/op-ceo-tick.yaml', import.meta.url).pathname);

type Mode = 'hang' | 'spent' | 'remove' | 'defer' | 'probe';
interface Observed { readonly mode: Mode; readonly violations: string[]; readonly calls: string[]; readonly elapsed: number; readonly rows: number; readonly decisions: number; readonly status: unknown }

/** One tick at the real entry point. `frozenClock` = the mutation: the deadline can never trip (time stands still for the tick). */
async function drive(ctx: SimWorldScenarioContext, mode: Mode, frozenClock: boolean): Promise<Observed> {
  const root = mkdtempSync(join(ctx.universeRoot, `${mode}${frozenClock ? '-mut' : ''}-`));
  const op = join(root, 'elan/organs/op');
  mkdirSync(op, { recursive: true });
  writeFileSync(join(op, 'decide-inbox.jsonl'), JSON.stringify({
    at: '2026-12-18T05:59:00.000Z', from: 'TC', key: 'breach:JUDGE-BUTLER', body: 'JUDGE-BUTLER silent',
    ref: 'super-cover:TC:breach:JUDGE-BUTLER:2026-12-17T18:00:00.000Z',
  }) + '\n');
  const dir = join(root, 'seats/OP/.claude/wt/old');
  mkdirSync(dir, { recursive: true });
  for (const file of ['HEAD', 'index']) {
    writeFileSync(join(dir, file), '');
    utimesSync(join(dir, file), old / 1000, old / 1000);
  }
  utimesSync(dir, old / 1000, old / 1000);
  let elapsed = 0;
  const violations: string[] = [];
  const calls: string[] = [];
  const call = (name: string, ms: number): void => {
    if (!(ms >= 2_000 && elapsed + ms <= 150_000)) violations.push(`${mode}: ${name} at ${elapsed} for ${ms}`);
    calls.push(name);
    if (mode === 'hang') elapsed += ms; // the call hangs to its whole bound
  };
  const live = await buildLiveTick({
    root, hqRoot: root, nowMs, clock: () => (frozenClock ? 0 : elapsed), loadPerCpu: () => 100, readbackMs: 3_000,
    spawn(argv, ms) { call(argv.join(' '), ms); return { status: null, stdout: '', stderr: '' }; },
    ps(ms) { call('ps', ms); return null; },
    cwds(ms) { call('lsof', ms); if (mode === 'probe') elapsed += 1; return []; },
    git(_cwd, args, ms) { call('git', ms); return args.includes('status') ? '' : args.includes('rev-list') ? '0\n' : args.includes('rev-parse') ? dir : 'OP/old'; },
    start() { calls.push('revive'); return { pid: 42, exited: Promise.resolve(0), unref() {}, tail: () => '' }; },
  });
  if (live.calls.remaining() !== 150_000) violations.push(`${mode}: tick budget ${live.calls.remaining()} ≠ 150000`);
  if (mode === 'remove' || mode === 'defer') {
    elapsed = mode === 'remove' ? 130_000 : 130_001;
    const result = runOpDecide({ root, nowMs, ports: live.decide, door: live.door,
      heal: { symptom: 'hq-overload', key: 'hq-overload:worktrees', owner: 'OP', door: 'order',
        orders: [{ cause: 'worktrees', owner: 'OP', order: 'cleanup', decide: true, subject: 'OP', value: 114 }] } });
    const removes = calls.filter(c => c.includes('worktree remove')).length;
    if (removes !== (mode === 'remove' ? 1 : 0)) violations.push(`${mode}: worktree remove started ${removes}×`);
    if (mode === 'defer' && !result.rows.some(r => r.reason.includes('act-budget'))) violations.push('defer: no act-budget row');
    return { mode, violations, calls, elapsed, rows: 0, decisions: 0, status: null };
  }
  if (mode === 'probe') {
    elapsed = 148_000;
    live.decide.worktrees('OP');
    if (JSON.stringify(calls) !== JSON.stringify(['lsof'])) violations.push(`probe: exactly 2 s left must start the lsof read · got ${JSON.stringify(calls)}`);
  } else if (mode === 'spent') {
    elapsed = 148_001;
    await live.detach(['loop', 'agent', 'test', 'tick'], { address: 'TC', tickFile: null });
    live.decide.worktrees('OP');
    if (calls.length !== 0) violations.push(`spent: a call started under 2 s left ${JSON.stringify(calls)}`);
  }
  await runCeoTick({ ...live, root, nowMs, version: '0.4.19' });
  if (elapsed > 150_000) violations.push(`${mode}: tick ended at ${elapsed} ms > 150000`);
  if (mode === 'hang' && calls.length === 0) violations.push('hang: no call was made — the scene is vacuous');
  if (mode === 'spent' && calls.length !== 0) violations.push(`spent: calls ${JSON.stringify(calls)}`);
  const rows = readFileSync(join(op, 'ceo-ticks.jsonl'), 'utf8').trim().split('\n');
  if (rows.length !== 1) violations.push(`${mode}: ceo-ticks rows ${rows.length} ≠ 1`);
  else if (JSON.parse(rows[0]!).at !== '2026-12-18T06:00:00.000Z') violations.push(`${mode}: ceo-ticks row at ${JSON.parse(rows[0]!).at}`);
  const decisions = readFileSync(join(op, 'decisions.jsonl'), 'utf8').trim().split('\n');
  if (!decisions.some(line => JSON.parse(line).key === 'breach:JUDGE-BUTLER')) violations.push(`${mode}: no decision-ledger row for breach:JUDGE-BUTLER`);
  const judge = verifyTick(root, live.mandate, nowMs + elapsed, 15);
  const status = graph.edges.find((e: { from: string }) => e.from === 'verify').map[String(judge.outcome)];
  const wantStatus = 'failed';
  if (status !== wantStatus) violations.push(`${mode}: verify → ${String(status)} (${judge.outcome})`);
  if (mode === 'hang' && judge.why !== 'door revive rc null') violations.push(`hang: unexpected verify reason ${String(judge.why)}`);
  return { mode, violations, calls, elapsed, rows: rows.length, decisions: decisions.length, status };
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const mode of ['hang', 'spent', 'remove', 'defer', 'probe'] as const) {
    const o = await drive(ctx, mode, false);
    ctx.recorder.event('op-ceo-tick', { mode, elapsed: o.elapsed, rows: o.rows, decisions: o.decisions, status: o.status, calls: o.calls });
    if (o.violations.length) return simWorldFailure(`${mode}: ${o.violations.join(' | ')}`, o.violations[0]);
  }
  // U1 — disable the deadline: the same checker must now report violations (hang burns 60 s per call past 150 s)
  const mutant = await drive(ctx, 'hang', true);
  ctx.recorder.event('op-ceo-tick.mutant', { violations: mutant.violations.length, first: mutant.violations[0] ?? null });
  if (mutant.violations.length === 0) return simWorldFailure('the deadline-disabled mutant still passes — the scene does not pin the deadline', 'mutant-passes');
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OP-CEO-TICK-DEADLINE',
    title: 'OP CEO tick ends inside its 150 s deadline at the real entry point and always leaves its ceo-ticks ⊕ decision rows',
    run: scene,
  },
];
