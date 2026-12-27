// WIN-RECEIPT-PLAN-BATCH (OP 12-23) — choosing what a PR measures on Windows costs a few git processes, not one per scene file.
//
// S: the receipt runner asked git for each scene file and each pack that names a changed file, one process each; it kept 0.3 to 0.4 of an
//    HQ core busy around the clock with processes that live for milliseconds.
// Q: does the plan stay the same (tests, scenes, what stays uncovered) when all files come from one process?
// A: a real repository with two scene worlds and more scene files than processes allowed. The commit is read, not the folder: a scene that
//    exists only in the folder is not chosen. Files that are each within the size limit are read although together they are over it,
//    and one file over it is refused. A PR whose file no scene covers is still handed over.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { planGit, planWinReceipt, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const PER_WORLD = 8; // 출처: WIN-RECEIPT-PLAN-BATCH more scene files than the five processes the plan may start
const FILE_MAX = 4096; // 출처: WIN-RECEIPT-PLAN-BATCH above one scene file here and far below all of them together
const PAD = `// ${'가'.repeat(1000)}\n`; // 출처: WIN-RECEIPT-PLAN-BATCH 3 KB of text, so four files are already over FILE_MAX

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-RECEIPT-PLAN-BATCH',
  title: 'The Windows receipt plan reads every scene file with a handful of git processes',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    const put = (file: string, text: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
    let started = 0;
    const setup = (...args: string[]) => {
      const r = spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@elanous.local', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
      if (r.status !== 0) throw Error(`git ${args[0]}: ${r.stderr}`);
      return r.stdout;
    };

    ctx.recorder.step('a-commit-with-scenes');
    const device = 'src/platform/win-device.ts', store = 'src/platform/win-store.ts', lone = 'src/platform/win-lone.ts';
    for (const f of [device, store, lone]) put(f, 'export const x = 1;\n');
    put('src/platform/win-store.test.ts', '// 한글 이름의 시험\n');
    const p = { ...runnerPolicy(), git_buffer_bytes: FILE_MAX };
    const want: string[] = [];
    for (const world of p.scene_worlds) {
      const rows: string[] = [];
      for (let i = 0; i < PER_WORLD; i++) {
        const uses = i % 2 === 0;   // the others only mention the name
        const module = `src/ux-sim/sim-world/${world}/scene-${i}.ts`;
        put(module, uses ? `// 장치 ${i}\nimport { x } from '../../../platform/win-device.js';\nexport const y = x;\n${PAD}` : '// win-device is not imported here\n');
        rows.push(`  - id: ${world.toUpperCase()}-${i}\n    module: ${module}`);
        if (uses) want.push(`${world}/${world.toUpperCase()}-${i}`);
      }
      put(`src/ux-sim/worlds/packs/${world}/pack.yaml`, `schema: 1\nworld: ${world}\nscenarios:\n${rows.join('\n')}\n`);
    }
    mkdirSync(repo, { recursive: true });
    setup('init', '-q'); setup('add', '.'); setup('commit', '-q', '-m', 'scenes');
    const head = setup('rev-parse', 'HEAD').trim();
    const doors = (fileMax: number) => { const d = planGit(repo, fileMax, () => 60_000, () => {}); return { git: (...a: string[]) => { started++; return d.git(...a); }, cat: (i: string, ...a: string[]) => { started++; return d.cat(i, ...a); } }; }; // 출처: WIN-RECEIPT-PLAN-BATCH one minute is far above a small repository
    const { git, cat } = doors(FILE_MAX);
    const world = p.scene_worlds[0]!;
    put(`src/ux-sim/sim-world/${world}/only-here.ts`, "import '../../../platform/win-device.js';\n");
    put(`src/ux-sim/worlds/packs/${world}/only-here.yaml`, `schema: 1\nworld: ${world}\nscenarios:\n  - id: ONLY-HERE\n    module: src/ux-sim/sim-world/${world}/only-here.ts\n`);
    const pr = (files: string[]) => ({ number: 1, head, files }) as unknown as PrInfo;

    ctx.recorder.step('same-plan-few-processes');
    started = 0;
    const plan = planWinReceipt(git, cat, pr([device, store]), p);
    ctx.recorder.event('win-receipt.plan', { started, plan });
    if ('reason' in plan) return fail('no-plan', plan.reason);
    if (plan.scenes.map(s => s.ref).sort().join() !== [...want].sort().join()) return fail('wrong-scenes', JSON.stringify({ got: plan.scenes, want }));
    if (plan.tests.join() !== 'src/platform/win-store.test.ts') return fail('wrong-tests', JSON.stringify(plan.tests));
    if (started > 5) return fail('one-process-per-file', `${started} git processes for ${2 * PER_WORLD} scene files, limit 5`);

    ctx.recorder.step('one-file-over-the-limit');
    const refused = (() => { try { planWinReceipt(git, cat, pr([device]), { ...p, git_buffer_bytes: 2048 }); return false; } catch { return true; } })(); // 출처: WIN-RECEIPT-PLAN-BATCH below one padded file
    if (!refused) return fail('big-file-read', 'a scene file over the per-file limit was read');

    ctx.recorder.step('uncovered-is-handed-over');
    const gap = planWinReceipt(git, cat, pr([device, lone]), p);
    return 'reason' in gap && gap.reason === 'uncovered:1' ? { ok: true } : fail('uncovered-lost', JSON.stringify(gap));
  },
}];
