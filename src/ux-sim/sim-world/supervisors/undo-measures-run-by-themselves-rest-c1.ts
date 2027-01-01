import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { currentHashes, rowTextHash, writeUndoStore } from '../../../kit/undo-records/store.js';
import { remeasureStale } from '../../../kit/undo-records/remeasure.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { simWorldScenarios as previous } from './undo-measures-run-by-themselves-rest-c0.js';
import { simWorldScenarios as judgeScenes } from '../judge/UNDO-RECORD-ANSWERS-THE-ROW.js';
import { simWorldDevices } from './build-sim-device.js';
import type { SimWorldScenario } from '../types.js';

export { simWorldDevices };
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNDO-MEASURES-RUN-BY-THEMSELVES-REST-C1', title: 'Unknown remote measurement is not counted', devices: ['TWO-TIER-CLOCK-POLICY'],
  async run(ctx) {
    const repo = join(ctx.universeRoot, `undo-c1-${ctx.seed}`), stateRoot = join(repo, 'state');
    mkdirSync(join(repo, 'src/ux-sim/worlds/packs/judge'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(repo, 'src/ux-sim/worlds/packs/judge/a.yaml'), 'scenarios:\n  - id: A\n    module: src/ux-sim/a.ts\n');
    writeFileSync(join(repo, 'src/ux-sim/a.ts'), 'export const scene = true;\n');
    writeFileSync(join(repo, 'src/product.ts'), 'export const product = true;\n');
    git('add', '.'); git('commit', '-qm', 'landing (#101)'); const old = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'src/product.ts'), 'export const product = false;\n');
    const patch = git('diff', '--full-index', '--', 'src/product.ts') + '\n';
    writeFileSync(join(repo, 'src/product.ts'), 'export const product = true;\n');
    const row = { cell: 'A', row: 'C1', textHash: rowTextHash('product promise'), scene: 'judge/A', parts: [{ text: 'product promise' }], at: '2026-01-01T00:00:00.000Z' };
    const record: Measurement = { cell: 'A', row: 'C1', part: 'product promise', rowHash: row.textHash, scene: row.scene, ...currentHashes(repo, old, row.scene, ['src/product.ts']), commit: old, patch, firstRedLine: 'product promise broke', greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'previous', time: row.at };
    writeUndoStore(stateRoot, [row], [record]);
    writeFileSync(join(repo, 'src/ux-sim/a.ts'), 'export const scene = false;\n'); git('add', 'src'); git('commit', '-qm', 'change');
    const main = git('rev-parse', 'HEAD');
    const cell = { id: 'A', status: 'yellow', evidence: '#101', contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'product promise', security4: 'none', proof: { kind: 'sim', ref: 'judge/A', status: 'exists' } }], edges: [] } } as CellIn;
    const facts = [{ pr: 101, merged: true, landedHead: old, files: ['src/product.ts'], receipt: null, securityFindings: [], binding: null } as PrFacts];
    const report = await remeasureStale(stateRoot, repo, { main, cells: [{ cell, facts }] }, { parts: 8, servers: 1, timeoutMs: 60000 }, { hosts: () => ['other'], measure: (() => [{ record: { without: 'unknown' } }]) as never });
    if ('skipped' in report || report.foundStale !== 1 || report.measured !== 0 || !report.error?.includes('incomplete remote measurement')) return { ok: false, diff: `C1 partial: unknown must not count as measured: ${JSON.stringify(report)}` };
    const prior = previous[0]!; const result = await prior.run(ctx);
    if (!result.ok) return { ok: false, diff: `E1: ${result.diff ?? result.reason ?? 'unknown'}` };
    const judge = await judgeScenes[0]!.run(ctx);
    if (!judge.ok) return { ok: false, diff: `C1 auto-goal: ${judge.diff ?? judge.reason ?? 'unknown'}` };
    ctx.recorder.event('undo.unknown-rejected', { measured: report.measured, error: report.error });
    return { ok: true };
  },
}];
