import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-2B41D1D9F8A3-PROOF',
  title: 'Landing snapshot and train reads remain type safe',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const files = ['src/cli/land-graph-cli.ts', 'src/land-graph/train/queue.ts'];
    mkdirSync(ctx.universeRoot, { recursive: true });
    symlinkSync(join(repo, 'node_modules'), join(ctx.universeRoot, 'node_modules'), 'dir');
    const config = join(ctx.universeRoot, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({ extends: join(repo, 'tsconfig.json'), compilerOptions: { noEmit: true }, files: files.map(f => join(repo, f)), include: [] }));
    const check = spawnSync(join(repo, 'node_modules/.bin/tsgo'), ['--project', config, '--pretty', 'false'], { cwd: repo, encoding: 'utf8', timeout: 120000, maxBuffer: 4194304 });
    const output = check.stdout + check.stderr;
    if (check.error || check.signal || (check.status !== 0 && check.status !== 1)) return simWorldFailure(`type checker failed: ${check.error?.message ?? check.signal ?? check.status}`);
    const diagnostics = output.split('\n').filter(line => /error TS\d+:/.test(line));
    if (check.status === 1 && diagnostics.length === 0) return simWorldFailure(`type checker produced no diagnostics: ${output}`);
    const targetDiagnostics: string[] = [];
    for (const file of files) {
      const found = diagnostics.filter(line => line.includes(file));
      ctx.recorder.event('typecheck', { file, count: found.length });
      targetDiagnostics.push(...found);
    }
    if (targetDiagnostics.length !== 0) return simWorldFailure(targetDiagnostics.join(' | '));
    const snapshot = readLandTickSnapshot(ctx.universeRoot, {}, { root: ctx.universeRoot, slug: null }, { readPrs: () => [], git: () => ({ status: 1, stdout: '', stderr: 'offline' }) });
    if (snapshot.prs.length !== 0 || snapshot.complete !== true) return simWorldFailure('empty snapshot was not retained');
    const rows: QueueLine[] = [{ pr: 101, note: 'memo' }];
    const starts: number[] = [];
    const policy = parseLandTrainPolicy(readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8'));
    await serveQueue({
      queue: { read: () => rows.slice(), take: prs => { for (let i = rows.length - 1; i >= 0; i--) if (prs.includes(rows[i]!.pr)) rows.splice(i, 1); }, requeue: more => { rows.unshift(...more); } },
      resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: 'a'.repeat(40), files: ['a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
      runTrain: async cars => { starts.push(...cars.map(c => c.pr)); return { ...emptyTrainResult(), status: 'done' }; },
      ledger: () => {}, wait: async () => {}, stop: () => true,
    }, policy);
    if (rows.length !== 0 || starts.join(',') !== '101') return simWorldFailure(`queue result: ${rows.length}, ${starts.join(',')}`);
    return { ok: true };
  },
}];
