import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { classifyTypecheckErrors, parseTypecheckErrors, readTestTypecheckBaseline } from '../../../typecheck-ratchet.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const files = [
  'src/agent-mission/driver-recover.test.ts',
  'src/cli/pty-takeover-cli.test.ts',
  'src/graph-runner/capability-providers/notify.test.ts',
  'src/nexus/api/http-server-board.test.ts',
  'src/self-dev/dev-cli.test.ts',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TEST-TSC-DEBT',
  title: 'Repaired test roots stay type-clean without a baseline exemption',
  async run(ctx) {
    const config = join(ctx.universeRoot, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({ extends: join(repo, 'tsconfig.gate.json'), include: [], files: files.map(file => join(repo, file)) }));
    const compiler = join(repo, 'node_modules/@typescript/native-preview/bin/tsgo');
    const run = spawnSync(process.execPath, [compiler, '--noEmit', '-p', config], { cwd: repo, encoding: 'utf8', timeout: 90000, maxBuffer: 16 * 1024 * 1024 });
    const text = `${run.stdout ?? ''}${run.stderr ?? ''}`;
    const baseline = readTestTypecheckBaseline(repo);
    const diagnostics = parseTypecheckErrors(text).map(error => ({ ...error, file: relative(repo, resolve(repo, error.file)) }));
    const repaired = diagnostics.filter(error => (error.file.startsWith('test/') || /\.test\.tsx?$/.test(error.file)) && !baseline.has(error.file));
    const injected = files.map(file => `${file}(1,1): error TS2322: simulated regression`).join('\n');
    const classified = classifyTypecheckErrors(parseTypecheckErrors(injected), new Set(files), baseline);
    const listed = files.filter(file => baseline.has(file));
    const observed = { exit: run.status, compilerError: run.error?.message, repaired: repaired.map(error => error.line), listed, rejected: classified.failing.map(error => error.file) };
    ctx.recorder.event('test-typecheck', observed);
    if (run.error || (run.status !== 0 && run.status !== 1) || repaired.length || listed.length || JSON.stringify(observed.rejected) !== JSON.stringify(files)) {
      return { ok: false, reason: 'test-typecheck-debt', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];
