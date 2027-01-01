import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'src/code-edit/source-delta.test.ts';

/** Run the real tests without the PWA's node_modules; the negative control restores the old import direction. */
export async function sourceDeltaWithoutWebPackages(root: string) {
  const work = mkdtempSync(join(root, 'source-delta-without-web-packages-'));
  try {
    for (const entry of readdirSync(repo)) {
      if (['src', 'apps', '.git'].includes(entry)) continue;
      symlinkSync(join(repo, entry), join(work, entry));
    }
    cpSync(join(repo, 'src'), join(work, 'src'), { recursive: true });
    mkdirSync(join(work, 'apps', 'pwa'), { recursive: true });
    for (const entry of readdirSync(join(repo, 'apps'))) {
      if (entry !== 'pwa') symlinkSync(join(repo, 'apps', entry), join(work, 'apps', entry));
    }
    for (const entry of readdirSync(join(repo, 'apps', 'pwa'))) {
      if (entry === 'node_modules') continue;
      const from = join(repo, 'apps', 'pwa', entry), to = join(work, 'apps', 'pwa', entry);
      if (entry === 'src') cpSync(from, to, { recursive: true });
      else symlinkSync(from, to);
    }
    const run = async (file: string) => {
      const child = Bun.spawn([process.execPath, 'test', file], { cwd: work, stdout: 'pipe', stderr: 'pipe' });
      const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      return { code, output: stdout + stderr };
    };
    const positive = await run(testFile);
    const prior = await run('src/agent-substrate/review-goal-edges.test.ts');
    // The pre-fix export makes the same entry load the TSX screen. This must reproduce the recorded error.
    writeFileSync(join(work, 'src/plugins/core/studio.ts'), "export * from '../../../apps/pwa/src/lib/studio-public-bundled.js';\n");
    const negative = await run(testFile);
    return { positive, prior, negative };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-919208DF6E08814B06F9-REST-REMAINING',
  title: 'Source delta and prior self review work without web packages',
  async run(ctx) {
    const proof = await sourceDeltaWithoutWebPackages(ctx.universeRoot);
    const positive = proof.positive.code === 0 && /\b4 pass\b/.test(proof.positive.output) && /\b0 fail\b/.test(proof.positive.output);
    const prior = proof.prior.code === 0 && /\b2 pass\b/.test(proof.prior.output) && /\b0 fail\b/.test(proof.prior.output);
    const negative = proof.negative.code !== 0 && proof.negative.output.includes("Cannot find module 'react/jsx-runtime'") && proof.negative.output.includes('studio-public-bundled.tsx');
    ctx.recorder.event('source-delta-without-web-packages', { positive: proof.positive, prior: proof.prior, negative: proof.negative });
    return positive && prior && negative ? { ok: true } : { ok: false, reason: 'isolated-reproduction-failed', diff: JSON.stringify(proof) };
  },
}];
