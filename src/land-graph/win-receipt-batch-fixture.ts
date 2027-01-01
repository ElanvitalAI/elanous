import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PrInfo } from './land-graph.js';
import { planGit, planWinReceipt, planWinReceiptBatch, runnerPolicy } from './win-receipt-runner.js';

/** Exercise the actual git doors against distinct commit trees, not a model of the planner. */
export function checkReceiptBatch(repo: string): string {
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const put = (path: string, text: string) => { const file = join(repo, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  // source: 내부 문서 `SIMKIT`; deliberately small fixture limit, exceeded by one scene.
  const p = { ...runnerPolicy(), git_buffer_bytes: 4096, tests_per_pr_max: 1 };
  const world = p.scene_worlds[0]!;
  const module = `src/ux-sim/sim-world/${world}/uses.ts`;
  const device = 'src/platform/win-device.ts';
  git('init', '-q');
  put(device, 'export const x = 1;\n');
  put(`src/ux-sim/worlds/packs/${world}/pack.yaml`, `scenarios:\n  - id: USES\n    module: ${module}\n`);
  const prs: PrInfo[] = [];
  // source: CASE-REPAIR-81A63FA3-22475-1-REST-W1 requires 100 uncached PRs.
  for (let i = 0; i < 100; i++) {
    if (i) git('rm', '-q', `src/platform/win-extra-${i - 1}.ts`, `src/platform/win-extra-${i - 1}.test.ts`);
    const extra = `src/platform/win-extra-${i}.ts`;
    put(extra, 'export const x = 1;\n');
    put(extra.replace('.ts', '.test.ts'), '// test\n');
    put(module, i % 5 === 4 ? `import '../../../platform/win-device.js';\n// ${'x'.repeat(4096)}\n` : i % 5 === 1 ? '// no import\n' : "import '../../../platform/win-device.js';\n");
    put('src/platform/win-device.test.ts', i % 5 === 2 ? '// test\n' : '');
    // An empty tracked test is still a test: remove it from commits that should have only a scene.
    if (i % 5 !== 2) git('rm', '-f', '--ignore-unmatch', 'src/platform/win-device.test.ts');
    git('add', '.');
    if (i % 5 !== 2) git('rm', '-f', '--cached', '--ignore-unmatch', 'src/platform/win-device.test.ts');
    git('commit', '-qm', `head ${i}`);
    prs.push({ number: i + 1, head: git('rev-parse', 'HEAD'), files: [ ...(i % 5 === 3 ? [extra] : [device]), `docs/pr-${i}.md` ] } as unknown as PrInfo);
  }
  // source: 내부 문서 `SIMKIT`; one minute for this local fixture.
  const door = planGit(repo, p.git_buffer_bytes, () => 60_000, () => {});
  const batch = planWinReceiptBatch(door.cat, prs, p);
  const counts: Record<string, number> = {};
  for (const [i, pr] of prs.entries()) {
    let expected: ReturnType<typeof planWinReceipt>;
    try { expected = planWinReceipt(door.git, door.cat, pr, p); } catch { expected = { reason: 'source' }; }
    const actual = batch.get(pr.number);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return `mismatch ${i}: ${JSON.stringify({ actual, expected })}`;
    const kind = 'reason' in expected ? expected.reason : expected.tests.length ? 'tests' : 'scene';
    if (i % 5 === 0 && JSON.stringify(actual) !== JSON.stringify({ tests: [], scenes: [{ ref: `${world}/USES`, module }] })) return `wrong scene ${i}`;
    if (i % 5 === 3 && JSON.stringify(actual) !== JSON.stringify({ tests: [`src/platform/win-extra-${i}.test.ts`], scenes: [] })) return `wrong test ${i}`;
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  if (batch.size !== 100) return `batch size ${batch.size}`;
  if (JSON.stringify(counts) !== JSON.stringify({ scene: 20, 'uncovered:1': 20, 'over-cap:2': 20, tests: 20, source: 20 })) return `coverage ${JSON.stringify(counts)}`;
  return '';
}
