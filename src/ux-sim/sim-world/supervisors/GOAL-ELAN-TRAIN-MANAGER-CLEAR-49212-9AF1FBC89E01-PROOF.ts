// GOAL-ELAN-TRAIN-MANAGER-CLEAR-49212-9AF1FBC89E01-PROOF — review must for PR #49212 (DESKTOP-BUILD-CAUSE-TAIL supervisor):
// both sim engines (legacy · graph) pass through the REGISTERED supervisor (desktop pack → supervisors/DESKTOP-BUILD-CAUSE-TAIL.ts),
// and each engine fails when the desktop-build tail selection in scripts/release-loop/desktop-daily.ts is disabled.
// REAL path: the shipped desktop pack + the real sim kernel (runSimWorldPackInProcess, --engine both, --only DESKTOP-BUILD-CAUSE-TAIL)
// in a child bun process. Mutation: a runtime Bun plugin rewrites `masked.slice(-500)` → `masked.slice(0, 500)` on load (fixture).
// E1 (placed again after the first capsule failed → pinned): a second placement on a new seed after the red run returns the
// identical rows — green stays green, the mutant stays red. No network · no LLM · no shadow mode.
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'DESKTOP-BUILD-CAUSE-TAIL';
const MODULE = 'src/ux-sim/sim-world/supervisors/DESKTOP-BUILD-CAUSE-TAIL.ts';
const DRIVER = resolve(import.meta.dir, 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-49212-9AF1FBC89E01-PROOF.fixture.ts');
const ROOT = resolve(import.meta.dir, '../../../..');

type Row = { scenario: string; engine: string; actual: string; verdict: string; diff: string | null };
type Report = { mode: string; mutated: number; registered: { id: string; module: string }[]; rows: Row[] };

export function runPlacement(mode: 'intact' | 'tail-off', runDir: string, seed: number): Report | string {
  const child = spawnSync(process.execPath, [DRIVER, mode, runDir, String(seed)], { cwd: ROOT, encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, NODE_ENV: 'test' } });
  const line = (child.stdout ?? '').trim().split('\n').at(-1) ?? '';
  try { return JSON.parse(line) as Report; } catch { return `${mode} seed ${seed} exit ${child.status}: ${(child.stderr ?? '').trim().split('\n').slice(-3).join(' | ')}`; }
}

const shape = (report: Report) => report.rows.map((row) => [row.engine, row.actual, row.verdict]);
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const TAIL_DIFF = 'Expected ENOSPC writing native module in receipt cause, but the diagnostic was missing.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-49212-9AF1FBC89E01-PROOF',
  title: 'Both sim engines pass the registered desktop build-cause-tail supervisor and fail without tail selection',
  async run(ctx) {
    const reports: Record<string, Report> = {};
    for (const [mode, seed] of [['intact', 1], ['tail-off', 1], ['intact', 2], ['tail-off', 2]] as const) {
      const report = runPlacement(mode, join(ctx.universeRoot, `${mode}-${seed}`), seed);
      if (typeof report === 'string') return simWorldFailure(report, 'placement did not report');
      ctx.recorder.event('clear-49212.placement', { mode, seed, mutated: report.mutated, rows: report.rows });
      if (!same(report.registered, [{ id: ID, module: MODULE }])) return simWorldFailure(JSON.stringify(report.registered), 'desktop pack must register exactly the supervisor module');
      if (report.mutated !== (mode === 'tail-off' ? 1 : 0)) return simWorldFailure(`${mode} mutated=${report.mutated}`, 'mutation must hit desktop-daily.ts exactly when tail selection is off');
      reports[`${mode}-${seed}`] = report;
    }
    const intact = reports['intact-1']!;
    if (!same(shape(intact), [['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']])) return simWorldFailure(JSON.stringify(intact.rows), 'both engines must pass via the supervisor');
    const off = reports['tail-off-1']!;
    if (!same(off.rows.map((row) => row.engine), ['legacy', 'graph']) || off.rows.some((row) => row.actual !== 'fail' || row.diff !== TAIL_DIFF))
      return simWorldFailure(JSON.stringify(off.rows), 'each engine must fail on the missing tail cause when tail selection is disabled');
    // E1 — placed again after the failed capsule: identical (pinned) outcome per engine on a new seed.
    if (!same(reports['intact-2']!.rows, intact.rows) || !same(reports['tail-off-2']!.rows, off.rows))
      return simWorldFailure(JSON.stringify({ intact: reports['intact-2']!.rows, off: reports['tail-off-2']!.rows }), 're-placement must reproduce the pinned rows');
    return { ok: true };
  },
}];
