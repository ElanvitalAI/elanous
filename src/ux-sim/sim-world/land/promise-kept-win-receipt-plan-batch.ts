import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { runMerged, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { simWorldScenarios as priorScenes } from './win-receipt-plan-batch.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH',
  title: 'One receipt plan batches Git work across one hundred PRs',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'batch-repo');
    const put = (file: string, text: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
    const setup = (...args: string[]) => {
      const result = spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@elanous.local', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
      if (result.status !== 0) throw Error(`git ${args[0]}: ${result.stderr}`);
      return result.stdout;
    };
    const policy = { ...runnerPolicy(), git_buffer_bytes: 32_768 };
    const changed = 'src/platform/win-device.ts';
    const test = 'src/platform/win-device.test.ts';
    put(changed, 'export const device = true;\n');
    put(test, 'test("device", () => {});\n');
    for (const world of policy.scene_worlds) {
      const module = `src/ux-sim/sim-world/${world}/promise-kept.ts`;
      put(module, "import { device } from '../../../platform/win-device.js';\nexport const seen = device;\n");
      put(`src/ux-sim/worlds/packs/${world}/PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH.yaml`, `schema: 1\nworld: ${world}\nscenarios:\n  - id: PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH\n    module: ${module}\n`);
    }
    setup('init', '-q');
    setup('add', '.');
    setup('commit', '-q', '-m', 'promise fixture');
    const prs: PrInfo[] = [];
    for (let number = 1; number <= 100; number++) {
      if (number > 1) setup('commit', '--allow-empty', '-q', '-m', `merged PR ${number}`);
      prs.push({ number, head: setup('rev-parse', 'HEAD').trim(), files: [changed], state: 'MERGED', crossRepo: false } as PrInfo);
    }
    const unreadable = 'f'.repeat(40);
    prs[99] = { ...prs[99]!, head: unreadable };

    const bin = join(ctx.universeRoot, 'git-bin');
    const countFile = join(bin, 'calls');
    const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf x >> '${countFile}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
    const oldPath = process.env.PATH;
    const store = winStore(ctx.universeRoot, () => 'b'.repeat(40));
    let results: Awaited<ReturnType<typeof runMerged>>;
    try {
      process.env.PATH = bin + ':' + oldPath;
      ctx.recorder.step('one-batch-for-one-hundred-prs');
      results = await runMerged({ root: ctx.universeRoot, repo, store, open: () => [], hosts: () => [] }, prs);
    } finally { process.env.PATH = oldPath; }
    const gitCalls = existsSync(countFile) ? readFileSync(countFile, 'utf8').length : 0;
    const known = results.slice(0, 99).every(result => result.reason === 'no-host');
    const unknown = results[99];
    ctx.recorder.event('win-receipt.plan-batch', { prs: prs.length, gitCalls, known, unreadable: unknown?.reason });
    if (gitCalls >= prs.length) return fail('git-per-pr', `expected fewer than ${prs.length} Git processes; observed ${gitCalls}`);
    if (!known) return fail('known-prs-not-planned', `expected 99 planned PRs to reach no-host; observed ${JSON.stringify(results.slice(0, 2))}`);
    if (!unknown || unknown.reason !== 'source') return fail('unreadable-pr-was-planned', JSON.stringify(unknown));

    ctx.recorder.step('preserve-old-receipt-plan-checks');
    const prior = priorScenes.find(scene => scene.id === 'WIN-RECEIPT-PLAN-BATCH');
    if (!prior) return fail('old-scene-missing', 'WIN-RECEIPT-PLAN-BATCH');
    const preserved = await prior.run(ctx);
    if (!preserved.ok) return preserved;
    return { ok: true };
  },
}];
