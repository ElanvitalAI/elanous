// 칸: FU-MAIN-8271431386F0C1F305FD · SCENE-AUTHOR-F003491D215022BB8F4DCFA0
// GOAL-FU-MAIN-8271431386F0C1F305FD-PROOF — exercise the OP CEO tick at its real entry point.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildLiveTick, runCeoTick, verifyTick } from '../../../kit/op-mandate/live.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

type Observation = {
  readonly calls: readonly string[];
  readonly elapsed: number;
  readonly rows: number;
  readonly verdict: string;
};

const TICK_AT = Date.parse('2026-12-18T06:00:00.000Z');
const TICK_BUDGET_MS = 150_000;
const OLD = Date.parse('2026-12-15T06:00:00Z');

async function drive(ctx: SimWorldScenarioContext, engine: string, deadlineEnabled: boolean): Promise<Observation> {
  const root = mkdtempSync(join(ctx.universeRoot, `${engine}-${deadlineEnabled ? 'normal' : 'mutant'}-`));
  const op = join(root, 'elan/organs/op');
  mkdirSync(op, { recursive: true });
  writeFileSync(join(op, 'decide-inbox.jsonl'), JSON.stringify({
    at: '2026-12-18T05:59:00.000Z', from: 'TC', key: 'breach:JUDGE-BUTLER', body: 'JUDGE-BUTLER silent',
    ref: 'super-cover:TC:breach:JUDGE-BUTLER:2026-12-17T18:00:00.000Z',
  }) + '\n');
  const oldWorktree = join(root, 'seats/OP/.claude/wt/old');
  mkdirSync(oldWorktree, { recursive: true });
  for (const file of ['HEAD', 'index']) {
    writeFileSync(join(oldWorktree, file), '');
    utimesSync(join(oldWorktree, file), OLD / 1000, OLD / 1000);
  }
  utimesSync(oldWorktree, OLD / 1000, OLD / 1000);

  let elapsed = 0;
  const calls: string[] = [];
  const call = (name: string, timeoutMs: number): void => {
    calls.push(name);
    // A frozen clock is the mutation: external calls keep consuming wall time while the live budget sees no progress.
    if (!deadlineEnabled) elapsed += timeoutMs;
  };
  try {
    const live = await buildLiveTick({
      root,
      hqRoot: root,
      nowMs: TICK_AT,
      clock: () => (deadlineEnabled ? elapsed : 0),
      loadPerCpu: () => 100,
      readbackMs: 3_000,
      spawn(argv, timeoutMs) {
        call(argv.join(' '), timeoutMs);
        return { status: 0, stdout: '', stderr: '' };
      },
      ps(timeoutMs) { call('ps', timeoutMs); return ''; },
      cwds(timeoutMs) { call('lsof', timeoutMs); return []; },
      git(_cwd, args, timeoutMs) {
        call(`git ${args.join(' ')}`, timeoutMs);
        return args.includes('status') ? '' : args.includes('rev-list') ? '0\\n' : args.includes('rev-parse') ? oldWorktree : 'OP/old';
      },
      start() { calls.push('revive'); return { pid: 42, exited: Promise.resolve(0), unref() {}, tail: () => '' }; },
    });
    const row = await runCeoTick({
      ...live,
      root,
      nowMs: TICK_AT,
      version: '0.4.31',
      // The external door is fake; the path into buildLiveTick/runCeoTick is real.
      door: () => ({ rc: 0, out: 'synthetic door accepted' }),
    });
    const rowsPath = join(op, 'ceo-ticks.jsonl');
    const rows = readFileSync(rowsPath, 'utf8').trim().split('\\n').filter(Boolean).length;
    const verdict = verifyTick(root, live.mandate, TICK_AT + (deadlineEnabled ? elapsed : TICK_BUDGET_MS), 15);
    if (!row || rows !== 1) throw new Error(`real entry point wrote ${rows} CEO rows`);
    return { calls, elapsed, rows, verdict: String(verdict.outcome) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-8271431386F0C1F305FD-PROOF',
  title: 'OP CEO tick deadline at the real entry point and disabling mutation',
  async run(ctx) {
    for (const engine of ['legacy', 'graph']) {
      const normal = await drive(ctx, engine, true);
      ctx.recorder.event('op-ceo-tick', { engine, mode: 'normal', calls: normal.calls, elapsed: normal.elapsed, rows: normal.rows, verdict: normal.verdict });
      if (normal.rows !== 1 || normal.verdict !== 'ok' || normal.calls.length === 0 || normal.elapsed > TICK_BUDGET_MS) {
        return simWorldFailure(`${engine}: normal tick violated literal deadline/row/verdict expectations`, JSON.stringify(normal));
      }
      const mutant = await drive(ctx, engine, false);
      ctx.recorder.event('op-ceo-tick.mutant', { engine, calls: mutant.calls, elapsed: mutant.elapsed, rows: mutant.rows, verdict: mutant.verdict });
      if (mutant.elapsed <= TICK_BUDGET_MS || mutant.calls.length === 0) {
        return simWorldFailure(`${engine}: disabling deadline did not restore a failing over-budget run`, JSON.stringify(mutant));
      }
    }
    return { ok: true };
  },
}];
