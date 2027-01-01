// RUN-CUT-SHORT-IS-NO-GREEN — 12-23 #49665: a timer a test had left ended bun with exit 0 while a later test was still running. The light
// pregate read the exit code alone, so tests that never ran counted as passed. Real: the light pregate script, git, bun test over a small
// tracked repository. Replaced: the type checker (always passes).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface Said { failure: string | null; steps: { name: string; exit: number }[]; focusedRaw: string; focusedBaseline?: { error?: string } }

export function lightPregate(root: string, cut: boolean): Said {
  const repo = mkdtempSync(join(root, 'cut-short-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (path: string, text: string) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text); };
  const commit = (say: string) => { git('add', '-A'); git('commit', '-qm', say); return git('rev-parse', 'HEAD'); };
  git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
  put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n');
  put('src/z.test.ts', "import { expect, test } from 'bun:test';\ntest('late', () => { expect(1).toBe(1); });\n");
  git('update-ref', 'refs/remotes/origin/main', commit('base'));
  // Each file runs in its own process, so the timer cuts the test that follows it in the same file; main has no such file.
  put('src/a.test.ts', `import { expect, test } from 'bun:test';\ntest('early', () => { expect(1).toBe(1); ${cut ? 'setTimeout(() => process.exit(0), 50);' : ''} });\ntest('next', async () => { await Bun.sleep(1_000); expect(1).toBe(1); });\n`);
  put('src/z.test.ts', "import { expect, test } from 'bun:test';\ntest('late', async () => { await Bun.sleep(1_000); expect(1).toBe(1); });\n");
  commit('pr'); git('checkout', '-q', '--detach');
  let out = '';
  try { out = execFileSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) { out = String((error as { stdout?: string }).stdout ?? ''); }
  const said = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out)?.[1];
  if (!said) throw new Error(`no pregate receipt: ${out.slice(-400)}`);
  return JSON.parse(said) as Said;
}

export function redOf(root: string): string | null {
  const whole = lightPregate(root, false), cut = lightPregate(root, true);
  const ends = (said: Said) => said.focusedRaw.match(/^Ran \d+ tests? across 1 file/gmu)?.length ?? 0;
  if (whole.failure !== null || ends(whole) !== 2) return `a run that reached its end is not green: ${JSON.stringify(whole).slice(0, 600)}`;
  if (ends(cut) !== 1 || !cut.focusedRaw.includes('(pass) early') || cut.focusedRaw.includes('(pass) next')) return `the staged run was not cut short in its first file: ${cut.focusedRaw.slice(0, 600)}`;
  if (cut.failure !== 'focused' || !cut.focusedBaseline?.error?.includes('did not reach its end')) return `a run cut short with exit 0 counted as passed: ${JSON.stringify(cut).slice(0, 600)}`;
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RUN-CUT-SHORT-IS-NO-GREEN', title: 'A test run that ended with exit 0 before its last file is not a pass',
  async run(ctx) { const red = redOf(ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}];
