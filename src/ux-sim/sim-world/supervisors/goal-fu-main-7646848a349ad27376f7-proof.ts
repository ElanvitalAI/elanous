import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/acp/made-notice.test.ts';
const filter = 'a reported homepage that cannot be read is not silently accepted as made';
const failingName = 'a reported homepage that cannot be read is not silently accepted as made';
const sourceFile = 'src/acp/made-notice.ts';
const unreadPageRepair = "        else if (!page && /\\.html?$/i.test(path)) unknown.push(path);\n";

function runTest(cwd: string) {
  const run = spawnSync(process.execPath, ['test', file, '-t', filter], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  return { status: run.status, error: run.error?.message ?? null, signal: run.signal, output: `${run.stdout ?? ''}\n${run.stderr ?? ''}` };
}

function mutant(root: string) {
  const levels = ['', 'src', 'src/acp'];
  for (let i = 0; i < levels.length; i++) {
    const dir = levels[i]!;
    mkdirSync(join(root, dir), { recursive: true });
    const omit = i + 1 < levels.length
      ? [levels[i + 1]!.split('/').at(-1)!]
      : ['made-notice.ts', 'made-notice.test.ts'];
    for (const entry of readdirSync(join(repo, dir))) {
      if (!omit.includes(entry)) symlinkSync(join(repo, dir, entry), join(root, dir, entry));
    }
  }
  const source = readFileSync(join(repo, sourceFile), 'utf8');
  if (source.split(unreadPageRepair).length !== 2) throw new Error('unread-page repair no longer has the expected shape');
  writeFileSync(join(root, sourceFile), source.replace(unreadPageRepair, ''));
  const testSource = readFileSync(join(repo, file), 'utf8').replace("from './made-notice.js';", "from './made-notice.ts';");
  writeFileSync(join(root, file), testSource);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-7646848A349AD27376F7-PROOF',
  title: 'The unread homepage recovery test passes and fails again when its missing-build repair is removed',
  async run(ctx) {
    try {
      const fixed = runTest(repo);
      if (fixed.error || fixed.signal || fixed.status !== 0 || !/^\s*1 pass\s*$/m.test(fixed.output) || !/^\s*0 fail\s*$/m.test(fixed.output))
        return { ok: false, diff: `C1/U1: fixed test failed: ${JSON.stringify(fixed)}` };
      const dir = join(ctx.universeRoot, 'repair-removed');
      mutant(dir);
      const before = runTest(dir);
      if (before.error || before.signal || before.status !== 1 || !before.output.includes(`(fail) ${failingName}`)
        || !/^\s*0 pass\s*$/m.test(before.output) || !/^\s*1 fail\s*$/m.test(before.output))
        return { ok: false, diff: `E1: removal did not reproduce the named failure: ${JSON.stringify(before)}` };
      ctx.recorder.event('fu-main-made-notice', { fixed: '1 pass / 0 fail', removed: '0 pass / 1 fail', failingName });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
  },
}];
