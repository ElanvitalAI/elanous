import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/self-dev/dev-pipeline.test.ts';
const original = 'GLM alias를 role source와 무관하게 canonical OpenRouter ID로 review에 전달한다';
const current = 'GLM aliases are replaced by the configured non-GLM reviewer for every role source';
const next = '기본 seams — completion 별 approvePr 구성(pr→PR개설·worktree-only→미개설)';
const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';

function block(text: string, name: string): string {
  const start = text.indexOf(`  it('${name}'`);
  const end = text.indexOf(`  it('${next}'`, start + 1);
  if (start < 0 || end < 0) throw new Error(`Cannot locate historical test boundary: ${name}`);
  return text.slice(start, end);
}

function runTest(path: string, name: string) {
  const result = spawnSync('bun', ['test', path, '-t', name], { cwd: root, encoding: 'utf8', timeout: 120_000 });
  if (result.error) throw result.error;
  return { status: result.status, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
}

// #43703 deliberately moved GLM review roles to a non-GLM fallback; #56092 updated this obsolete test expectation.
// Restore just the pre-#56092 test in an isolated temporary tree against the real checkout product modules.
function runHistoricalTest() {
  const history = spawnSync('git', ['show', 'ed26d03dfc^:src/self-dev/dev-pipeline.test.ts'], { cwd: root, encoding: 'utf8', timeout: 30_000 });
  if (history.error) throw history.error;
  if (history.status !== 0) throw new Error(`Cannot read pre-#56092 test: ${history.stderr}`);
  const today = readFileSync(join(root, file), 'utf8');
  const replacement = block(today, current);
  const restored = today.replace(replacement, block(history.stdout, original));
  if (restored === today) throw new Error('Historical test block replacement produced no change');
  const temp = mkdtempSync(join(tmpdir(), 'review-recovery-1dc34d-'));
  try {
    mkdirSync(join(temp, 'src', 'self-dev'), { recursive: true });
    for (const entry of readdirSync(join(root, 'src'), { withFileTypes: true })) {
      if (entry.name !== 'self-dev') symlinkSync(join(root, 'src', entry.name), join(temp, 'src', entry.name), entry.isDirectory() ? dirLinkType : 'file');
    }
    for (const entry of readdirSync(join(root, 'src', 'self-dev'), { withFileTypes: true })) {
      if (entry.name !== 'dev-pipeline.test.ts') symlinkSync(join(root, 'src', 'self-dev', entry.name), join(temp, 'src', 'self-dev', entry.name), entry.isDirectory() ? dirLinkType : 'file');
    }
    for (const name of ['node_modules', 'package.json', 'bunfig.toml']) {
      const target = join(root, name);
      if (existsSync(target)) symlinkSync(target, join(temp, name), name === 'node_modules' ? dirLinkType : 'file');
    }
    const path = join(temp, file);
    writeFileSync(path, restored);
    return runTest(path, original);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-1DC34DBE1EA0DC959EB2-PROOF',
  title: 'Recovery GLM review test passes; prior test expectation fails when restored',
  async run(ctx) {
    try {
      const green = runTest(file, current);
      if (green.status !== 0 || !green.output.includes(`(pass) runDevPipeline — 디스패치 라우팅(주입·무실행) > ${current}`)
        || !/\b1 pass\b/.test(green.output) || !/\b0 fail\b/.test(green.output)) {
        return simWorldFailure(`Focused test did not pass (exit ${green.status}):\n${green.output}`, 'C1: focused test failed or did not run');
      }
      ctx.recorder.event('recovery.test-green', { file, name: current, output: green.output });
      const red = runHistoricalTest();
      if (red.status !== 1 || !red.output.includes(`(fail) runDevPipeline — 디스패치 라우팅(주입·무실행) > ${original}`)
        || !red.output.includes('Expected: true') || !red.output.includes('Received: false')
        || !/\b0 pass\b/.test(red.output) || !/\b1 fail\b/.test(red.output)) {
        return simWorldFailure(`Historical test did not reproduce the expected assertion (exit ${red.status}):\n${red.output}`, 'E1: historical assertion not reproduced');
      }
      ctx.recorder.event('recovery.historical-test-red', { name: original, output: red.output, change: 'test expectation from before #56092' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Recovery proof execution failed: ${error instanceof Error ? error.message : String(error)}`, 'E1: historical assertion not measured');
    }
  },
}];
