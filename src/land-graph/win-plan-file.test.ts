import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PrInfo } from './land-graph.js';
import { planOnce } from './win-plan-file.js';
import { planGit, planWinReceipt, runnerPolicy } from './win-receipt-runner.js';

type Kept = { readonly plan: number };
const kept = (x: unknown): x is Kept => typeof (x as Kept | undefined)?.plan === 'number';

test('a plan is made once for the same facts, again for any other fact, and never kept when it failed', () => {
  const root = mkdtempSync(join(tmpdir(), 'win-plan-'));
  try {
    let made = 0; const ask = (...facts: unknown[]) => planOnce<Kept>(root, facts, kept, () => ({ plan: ++made }));
    expect([ask('build', 'head', ['a']), ask('build', 'head', ['a'])]).toEqual([{ plan: 1 }, { plan: 1 }]);
    expect([ask('build', 'other head', ['a']), ask('build', 'head', ['a', 'b']), ask('other build', 'head', ['a'])].map(x => x.plan)).toEqual([2, 3, 4]);
    expect(() => planOnce<Kept>(root, ['fails'], kept, () => { throw new Error('source'); })).toThrow('source');
    expect(ask('fails').plan).toBe(5);
    // A file that cannot be understood, or a row of another shape, is planned anew.
    const file = join(root, 'cache/win-plans.json'), rows = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify(Object.fromEntries(Object.keys(rows).map(k => [k, 'x'])))); expect(ask('build', 'head', ['a']).plan).toBe(6);
    writeFileSync(file, '{broken'); expect(ask('build', 'head', ['a']).plan).toBe(7);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a plan read by object id names the test and the scenes of the commit, also when the checkout moved on', () => {
  const repo = mkdtempSync(join(tmpdir(), 'win-plan-repo-'));
  try {
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' }).trim();
    const put = (f: string, text: string) => { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), text); };
    const p = runnerPolicy(), world = p.scene_worlds[0]!, module = `src/ux-sim/sim-world/${world}/uses.ts`;
    git('init', '-q'); put('src/platform/win-a.ts', 'export const a = 1;\n'); put('src/platform/win-b.ts', 'export const b = 1;\n'); put('src/platform/win-b.test.ts', '// 시험\n');
    put(module, "import { a } from '../../../platform/win-a.js';\n"); put(`src/ux-sim/worlds/packs/${world}/p.yaml`, `scenarios:\n  - id: USES\n    module: ${module}\n`);
    git('add', '.'); git('commit', '-qm', 'one'); const head = git('rev-parse', 'HEAD');
    put(module, '// no import any more\n'); git('commit', '-qam', 'two');
    const d = planGit(repo, p.git_buffer_bytes, () => 60_000, () => {}), plan = (at: string) => planWinReceipt(d.git, d.cat, { number: 1, head: at, files: ['src/platform/win-a.ts', 'src/platform/win-b.ts'] } as unknown as PrInfo, p); // 출처: a minute for a repository of six files
    expect(plan(head)).toEqual({ tests: ['src/platform/win-b.test.ts'], scenes: [{ ref: `${world}/USES`, module }] });
    expect(plan(git('rev-parse', 'HEAD'))).toEqual({ reason: 'uncovered:1' });
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
