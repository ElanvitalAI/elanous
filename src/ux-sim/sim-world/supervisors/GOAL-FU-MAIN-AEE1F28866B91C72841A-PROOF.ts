// GOAL-FU-MAIN-AEE1F28866B91C72841A-PROOF — recovery 6F3FEF455782833F9A62-6707.
// The named ratchet is green on main; a temporary checkout with one provenance stamp
// removed must make that same ratchet red.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE_ID = 'GOAL-FU-MAIN-AEE1F28866B91C72841A-PROOF';
const repoRoot = (): string => process.env.FU_MAIN_AEE1F28866B91C72841A_REPO_ROOT ?? resolve(import.meta.dir, '../../../../');
const sourceRoot = (): string => process.env.FU_MAIN_AEE1F28866B91C72841A_SOURCE_ROOT ?? resolve(import.meta.dir, '../../../../');
const TEST_REL = 'src/instance/state-dir-provenance-ratchet.test.ts';
const TEST_NAME = 'ELANOUS_STATE_DIR 을 쓰는 파일은 ELANOUS_STATE_DIR_SOURCE 도 쓴다';
const MUTATED_FILE = 'orchestration/tool.ts';
const REMOVED_STAMP = 'ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root, o.env)';
const NAME_FILTER = TEST_NAME.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&');

function runFile(cwd: string, file: string): { status: number | null; output: string; error?: string } {
  const run = spawnSync(process.execPath, ['test', file, '-t', NAME_FILTER], {
    cwd, encoding: 'utf8', timeout: 120_000,
  });
  return { status: run.status, output: `${run.stdout ?? ''}\n${run.stderr ?? ''}`, error: run.error?.message };
}

function link(src: string, dst: string): void {
  mkdirSync(dirname(dst), { recursive: true });
  symlinkSync(src, dst);
}

function mirrorWithMutation(root: string): void {
  const srcRoot = join(root, 'src');
  const realSrc = join(sourceRoot(), 'src');
  mkdirSync(srcRoot, { recursive: true });
  for (const name of readdirSync(realSrc)) {
    if (name !== 'instance' && name !== 'orchestration') link(join(realSrc, name), join(srcRoot, name));
  }

  const instanceRoot = join(srcRoot, 'instance');
  mkdirSync(instanceRoot, { recursive: true });
  for (const name of readdirSync(join(realSrc, 'instance'))) {
    if (name === 'state-dir-provenance-ratchet.test.ts') continue;
    link(join(realSrc, 'instance', name), join(instanceRoot, name));
  }
  writeFileSync(join(instanceRoot, 'state-dir-provenance-ratchet.test.ts'),
    readFileSync(join(realSrc, 'instance', 'state-dir-provenance-ratchet.test.ts'), 'utf8'));

  const orchestrationRoot = join(srcRoot, 'orchestration');
  mkdirSync(orchestrationRoot, { recursive: true });
  for (const name of readdirSync(join(realSrc, 'orchestration'))) {
    if (name === 'tool.ts') continue;
    link(join(realSrc, 'orchestration', name), join(orchestrationRoot, name));
  }
  const original = readFileSync(join(realSrc, MUTATED_FILE), 'utf8');
  if (original.split(REMOVED_STAMP).length !== 2) throw new Error(`mutation anchor missing in ${MUTATED_FILE}`);
  writeFileSync(join(orchestrationRoot, 'tool.ts'), original.replace(REMOVED_STAMP, ''));

  for (const name of ['node_modules', 'package.json', 'bunfig.toml', 'tsconfig.json']) {
    link(join(sourceRoot(), name), join(root, name));
  }
  mkdirSync(join(root, 'test'), { recursive: true });
  for (const name of ['preload-isolation.ts', 'preload-child-env.ts', 'fu-main-aee1f28866b91c72841a-proof.test.ts']) {
    link(join(repoRoot(), 'test', name), join(root, 'test', name));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE_ID,
  title: 'state-dir provenance ratchet is green on main and red when one stamp is removed',
  async run(ctx) {
    const mutant = mkdtempSync(join(tmpdir(), 'fu-main-aee1-'));
    try {
      mirrorWithMutation(mutant);
      const main = runFile(repoRoot(), TEST_REL);
      if (main.error || main.status !== 0 || !/\b1 pass\b/.test(main.output) || !/\b0 fail\b/.test(main.output)) {
        return simWorldFailure(`C1/U1: named test not green (status=${String(main.status)} error=${String(main.error)})\n${main.output.slice(-4000)}`, SCENE_ID);
      }
      const broken = runFile(mutant, TEST_REL);
      if (broken.error || broken.status === 0 || !/\b0 pass\b/.test(broken.output) || !/\b1 fail\b/.test(broken.output)) {
        return simWorldFailure(`E1: removing ${REMOVED_STAMP} did not make the named ratchet red (status=${String(broken.status)} error=${String(broken.error)})\n${broken.output.slice(-4000)}`, SCENE_ID);
      }
      ctx.recorder.event('state-dir-provenance-ratchet-proof', {
        test: TEST_REL, name: TEST_NAME, main: { pass: 1, fail: 0 }, mutant: { pass: 0, fail: 1 }, removed: MUTATED_FILE,
      });
      return { ok: true };
    } finally {
      rmSync(mutant, { recursive: true, force: true });
    }
  },
}];
