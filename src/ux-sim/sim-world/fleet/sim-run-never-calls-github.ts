// SIM-RUN-NEVER-CALLS-GITHUB (partial): a pack must not start with proxy-only isolation.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPackInSandbox } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIM-RUN-NEVER-CALLS-GITHUB',
  title: 'Sim pack runners refuse without OS network isolation',
  async run(ctx) {
    const bin = join(ctx.universeRoot, 'bin');
    const marker = join(ctx.universeRoot, 'runner-started');
    mkdirSync(bin, { recursive: true });
    // No OS sandbox is available in this synthetic host. The runner would leave a marker if started.
    const runner = join(ctx.universeRoot, 'runner.ts');
    writeFileSync(runner, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'started'); console.log(JSON.stringify({rows:[],events:[]}));\n`);
    const previousPath = process.env.PATH;
    const previousNoUnblock = process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK;
    const previousStrict = process.env.ELANOUS_SIM_REQUIRE_OS_SANDBOX;
    try {
      // A deliberately failing sandbox probe and no bwrap simulate an unavailable OS sandbox.
      writeFileSync(join(bin, 'unshare'), '#!/bin/sh\nexit 1\n');
      chmodSync(join(bin, 'unshare'), 0o755);
      process.env.PATH = bin;
      process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK = '1';
      delete process.env.ELANOUS_SIM_REQUIRE_OS_SANDBOX;
      const request = { world: 'fleet', seed: 1, engine: 'legacy' as const, only: null, runDir: ctx.universeRoot,
        packRoot: ctx.universeRoot, expectFile: join(ctx.universeRoot, 'expect.json'), expectBaseFile: null };
      await assert.rejects(async () => runPackInSandbox(request, ctx.universeRoot, {}, 5000, runner),
        /sim pack requires OS network isolation/);
      assert.equal(existsSync(marker), false);
      ctx.recorder.event('sim.os-isolation-required', { runnerStarted: false });
    } finally {
      if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
      if (previousNoUnblock === undefined) delete process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK; else process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK = previousNoUnblock;
      if (previousStrict === undefined) delete process.env.ELANOUS_SIM_REQUIRE_OS_SANDBOX; else process.env.ELANOUS_SIM_REQUIRE_OS_SANDBOX = previousStrict;
    }
    return { ok: true };
  },
}];
