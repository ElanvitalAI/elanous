import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/self-dev/dev-pipeline.test.ts';
const original = '리뷰 폴백은 모델에서 해석한 provider를 streamLLM에 함께 전달하고 unknown 모델은 건너뛴다';
const current = 'unknown review models fail closed and Terra overload fallback passes the inferred Grok provider';
const next = 'Grok review fallback is skipped when cached weekly usage reaches 70 percent';

function block(text: string, name: string): string {
  const start = text.indexOf(`  it('${name}'`);
  const end = text.indexOf(`  it('${next}'`, start + 1);
  if (start < 0 || end < 0) throw new Error(`Cannot locate historical test boundary: ${name}`);
  return text.slice(start, end);
}

function runTest(path: string, name: string) {
  const result = spawnSync('bun', ['test', path, '-t', name], { cwd: root, encoding: 'utf8', timeout: 120_000 });
  return { status: result.status, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
}

// #56092 changed an obsolete test expectation, not product code. Undo just that test
// in a temporary tree; every imported product module remains the real checkout module.
function runHistoricalTest() {
  const history = spawnSync('git', ['show', 'ed26d03dfc^:src/self-dev/dev-pipeline.test.ts'], { cwd: root, encoding: 'utf8', timeout: 30_000 });
  if (history.status !== 0) throw new Error(`Cannot read pre-#56092 test: ${history.stderr}`);
  const today = readFileSync(join(root, file), 'utf8');
  const replacement = block(today, current);
  const restored = today.replace(replacement, block(history.stdout, original));
  const temp = mkdtempSync(join(tmpdir(), 'review-recovery-284362-'));
  try {
    mkdirSync(join(temp, 'src', 'self-dev'), { recursive: true });
    for (const entry of readdirSync(join(root, 'src'), { withFileTypes: true })) {
      if (entry.name !== 'self-dev') symlinkSync(join(root, 'src', entry.name), join(temp, 'src', entry.name), entry.isDirectory() ? 'dir' : 'file');
    }
    for (const entry of readdirSync(join(root, 'src', 'self-dev'), { withFileTypes: true })) {
      if (entry.name !== 'dev-pipeline.test.ts') symlinkSync(join(root, 'src', 'self-dev', entry.name), join(temp, 'src', 'self-dev', entry.name), entry.isDirectory() ? 'dir' : 'file');
    }
    for (const name of ['node_modules', 'package.json', 'bunfig.toml']) {
      const target = join(root, name);
      if (existsSync(target)) symlinkSync(target, join(temp, name), name === 'node_modules' ? 'dir' : 'file');
    }
    const path = join(temp, file);
    writeFileSync(path, restored);
    return runTest(path, original);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-284362C834E0152AA9C0-PROOF',
  title: 'Recovery review test passes; prior test expectation fails when restored',
  async run(ctx) {
    const green = runTest(file, current);
    if (green.status !== 0 || !/\b1 pass\b/.test(green.output) || !/\b0 fail\b/.test(green.output)) {
      return simWorldFailure(`Focused test did not pass (exit ${green.status}):\n${green.output}`, 'C1: focused test failed or did not run');
    }
    ctx.recorder.event('recovery.test-green', { file, name: current, output: green.output });
    try {
      const red = runHistoricalTest();
      if (red.status !== 1 || !red.output.includes(`(fail) runDevPipeline — 디스패치 라우팅(주입·무실행) > ${original}`)
        || !red.output.includes('Expected length: 1') || !red.output.includes('Received length: 0')
        || !/\b0 pass\b/.test(red.output) || !/\b1 fail\b/.test(red.output)) {
        return simWorldFailure(`Historical test did not reproduce the expected assertion (exit ${red.status}):\n${red.output}`, 'E1: historical assertion not reproduced');
      }
      ctx.recorder.event('recovery.historical-test-red', { name: original, output: red.output, change: 'test expectation from before #56092' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Historical test restoration failed: ${String(error)}`, 'E1: historical assertion not measured');
    }
  },
}];
