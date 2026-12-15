// DESKTOP-MAIN-BOOT-NODE-SAFE — the desktop Electron main bundle loads under Node. Real parts only: the real desktop main build
// (Bun.build of apps/desktop/src/main.ts, like build-main.ts) loaded by a real Node runtime with electron stubbed
// (apps/desktop/scripts/boot-smoke.ts). Found 12-15 on a Windows test host: a main build died at start because
// terminate-tree.ts did join(import.meta.dir, …) at module load (Bun-only → undefined under Node).
// C1/U1 the current main bundle loads · C2 the smoke goes RED on a Bun-only top-level path (ERR_INVALID_ARG_TYPE) ·
// E1 under Bun the CLI still reads graphs/policies/process-terminate.yaml as before. 🔗 내부 문서 `DESKTOP-APP`
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BOOT_SMOKE_RUNTIME_MISSING, bootSmoke, bootSmokeRuntime, buildMainForSmoke } from '../../../../apps/desktop/scripts/boot-smoke.js';
import { parseProcessTerminatePolicy, processTerminatePolicyFile, readProcessTerminatePolicy } from '../../../shell-primitive/terminate-tree.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-MAIN-BOOT-NODE-SAFE',
  title: 'The desktop main bundle loads under Node (no Bun-only API at module top level)',
  async run(ctx) {
    const runtime = bootSmokeRuntime();
    if (!runtime) return { ok: false, diff: BOOT_SMOKE_RUNTIME_MISSING };
    const work = mkdtempSync(join(tmpdir(), 'boot-node-safe-'));
    try {
      // C1/U1 — today's main bundle
      const main = bootSmoke(await buildMainForSmoke(join(work, 'out')), { runtime });
      ctx.recorder.event('desktop.boot-smoke.main', { ok: main.ok, runtime: main.runtime, code: main.code ?? null });
      if (!main.ok) return { ok: false, diff: `desktop main bundle threw while loading: ${main.code ?? ''} ${main.detail}` };
      // C2 — the smoke catches the class: a bundle with a Bun-only path at module load goes RED
      const bad = join(work, 'bun-only.js');
      writeFileSync(bad, "import { join } from 'node:path';\nexport const POLICY = join(import.meta.dir, '../policy.yaml');\n");
      const red = bootSmoke(bad, { runtime });
      ctx.recorder.event('desktop.boot-smoke.bun-only', { ok: red.ok, code: red.code ?? null });
      if (red.ok || red.code !== 'ERR_INVALID_ARG_TYPE') return { ok: false, diff: `smoke did not catch a Bun-only top-level path: ${JSON.stringify(red)}` };
      // E1 — under Bun the policy file is the repo YAML, read exactly as before
      const file = processTerminatePolicyFile();
      const same = !!file && file.endsWith(join('graphs', 'policies', 'process-terminate.yaml'))
        && JSON.stringify(readProcessTerminatePolicy()) === JSON.stringify(parseProcessTerminatePolicy(readFileSync(file, 'utf8')));
      ctx.recorder.event('desktop.boot-smoke.bun-policy', { same });
      return same ? { ok: true } : { ok: false, diff: `under Bun the terminate policy no longer comes from the repo YAML (${file})` };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
}];
