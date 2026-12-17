// DESKTOP-MAIN-BOOT-NODE-SAFE — the desktop Electron main bundle loads under Node. Real parts only: the real desktop main build
// (Bun.build of apps/desktop/src/main.ts, like build-main.ts) loaded by a real Node runtime with electron stubbed
// (apps/desktop/scripts/boot-smoke.ts). Found 12-15 on a Windows test host: a main build died at start because
// terminate-tree.ts did join(import.meta.dir, …) at module load (Bun-only → undefined under Node).
// C1/U1 the current main bundle loads · C2 the smoke goes RED on a Bun-only top-level path (ERR_INVALID_ARG_TYPE) ·
// E1 under Bun the CLI still reads graphs/policies/process-terminate.yaml as before. 🔗 내부 문서 `DESKTOP-APP`
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootSmoke, buildMainForSmoke } from '../../../../apps/desktop/scripts/boot-smoke.js';
import { processTerminatePolicyFile, readProcessTerminatePolicy } from '../../../shell-primitive/terminate-tree.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-MAIN-BOOT-NODE-SAFE',
  title: 'The desktop main bundle loads under Node (no Bun-only API at module top level)',
  async run(ctx) {
    const runtime = { command: 'node', name: 'node', env: {} };
    const work = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'boot-node-safe-'));
    try {
      // C1/U1 — today's main bundle
      const bundle = await buildMainForSmoke(join(work, 'dist'));
      const main = bootSmoke(bundle, { runtime });
      ctx.recorder.event('desktop.boot-smoke.main', { ok: main.ok, runtime: main.runtime, code: main.code ?? null });
      if (!main.ok) return { ok: false, diff: `desktop main bundle threw while loading: ${main.code ?? ''} ${main.detail}` };
      // The isolated bundle has no graphs directory. A site override would expose a leaked repo policy.
      const source = readFileSync(bundle, 'utf8');
      const probe = join(work, 'fallback.js');
      writeFileSync(probe, source + `
if (terminateGraceMs('plugin-hook') !== 2000 || readProcessTerminatePolicy().killWaitMs !== 1000)
        throw new Error('Missing YAML did not select the default termination policy');`);
      const fallback = bootSmoke(probe, { runtime });
      if (!fallback.ok) return { ok: false, diff: fallback.detail };

      // C2/U1 — revert just the initializer in a private copy of the same build.
      const bad = join(work, 'bun-only.js');
      const reverted = source.replace(/(\bPROCESS_TERMINATE_POLICY_FILE\s*=\s*)[^;]+;/,
        `$1bootPolicyJoin(import.meta.dir, '../../graphs/policies/process-terminate.yaml');`);
      if (reverted === source) return { ok: false, diff: 'Termination policy initializer missing from desktop main' };
      writeFileSync(bad, `import { join as bootPolicyJoin } from 'node:path';
` + reverted);
      const red = bootSmoke(bad, { runtime });
      ctx.recorder.event('desktop.boot-smoke.bun-only', { ok: red.ok, code: red.code ?? null });
      if (red.ok || red.code !== 'ERR_INVALID_ARG_TYPE') return { ok: false, diff: `smoke did not catch a Bun-only top-level path: ${JSON.stringify(red)}` };
      // E1 — under Bun the policy file is the repo YAML, read exactly as before
      const file = processTerminatePolicyFile();
      // Independent values from graphs/policies/process-terminate.yaml, including both non-default sites.
      const policy = readProcessTerminatePolicy();
      const same = file === join(import.meta.dir, '../../../../graphs/policies/process-terminate.yaml')
        && policy.graceMs === 2000 && policy.killWaitMs === 1000
        && policy.sites['plugin-hook'] === 200 && policy.sites['mcp-dispose'] === 5000;
      ctx.recorder.event('desktop.boot-smoke.bun-policy', { same });
      return same ? { ok: true } : { ok: false, diff: `under Bun the terminate policy no longer comes from the repo YAML (${file})` };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
}];
