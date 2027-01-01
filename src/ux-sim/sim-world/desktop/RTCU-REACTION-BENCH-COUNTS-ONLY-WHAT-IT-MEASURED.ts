import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-REACTION-BENCH-COUNTS-ONLY-WHAT-IT-MEASURED',
  title: 'Bench retains its own measured and unmeasured scenario runs',
  async run(ctx) {
    const root = ctx.universeRoot;
    const scenario = join(root, 'scenario.mjs');
    writeFileSync(scenario, `export const arms = [{provider:'alpha',os:'sim',speedTier:'fast'},{provider:'beta',os:'sim',speedTier:'fast'}];
export async function measure(arm, round) {
 if (arm.provider === 'beta' && round === 2) throw Error('disconnected');
 return { stages: [{stage:'notice',latencyMs:round*10}], misjudgments:round === 3 ? 1 : 0, completed:round !== 3 };
}`);
    const report = fileURLToPath(new URL('../../../../scripts/bench-report.ts', import.meta.url));
    const receipts = join(root, 'receipts.json');
    const invoke = (...args: string[]) => spawnSync('bun', [report, ...args], { cwd: root, encoding: 'utf8' });
    const run = invoke('--reaction-run', scenario, '--rounds', '3', '--out', receipts);
    if (run.status !== 0) return simWorldFailure(run.stderr, 'Run the bench command');
    const rows = JSON.parse(readFileSync(receipts, 'utf8'));
    const expected = [
      '| provider | OS | speed tier | stage latency ms (mean) | misjudgments | completed / trials | unmeasured |',
      '|---|---|---|---|---|---|---|',
      '| alpha | sim | fast | notice: 20 | 1 | 2/3 | 0 |',
      '| beta | sim | fast | notice: 20 | 1 | 1/2 | 측정 불가 (1) |',
    ].join('\n');
    if (rows.length !== 6 || rows[4]?.measurement !== null || run.stdout.trimEnd() !== expected)
      return simWorldFailure(run.stdout, 'Keep every run and compare measured runs only');
    const replay = invoke('--reaction', receipts);
    if (replay.status !== 0 || replay.stdout !== run.stdout) return simWorldFailure(replay.stderr, 'Reopen the kept receipts');
    const missing = join(root, 'missing.json');
    writeFileSync(missing, JSON.stringify(rows.map((r: object) => ({ ...r, measurement: null }))));
    const empty = invoke('--reaction', missing);
    if (empty.status !== 0 || !empty.stdout.includes('| beta | sim | fast | 측정 불가 | 측정 불가 | 측정 불가 | 측정 불가 (3) |'))
      return simWorldFailure(empty.stdout, 'Show no share when nothing was measured');
    const broken = join(root, 'broken.json');
    rows[0].measurement = {};
    writeFileSync(broken, JSON.stringify(rows));
    const refused = invoke('--reaction', broken);
    if (refused.status === 0 || !refused.stderr.includes('receipt 1 (alpha)') || /NaN/.test(refused.stdout))
      return simWorldFailure(refused.stdout + refused.stderr, 'Refuse a broken receipt by name');
    ctx.recorder.event('reaction-bench', { table: run.stdout, receipts: rows.length, refused: refused.stderr });
    return { ok: true };
  },
}];
