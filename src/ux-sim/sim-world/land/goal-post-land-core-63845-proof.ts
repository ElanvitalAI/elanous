import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { _resetBwrapPathCacheForTesting } from '../../../shell-primitive/sandbox.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-63845-PROOF',
  title: 'Capsule Bash distinguishes text from GitHub writes',
  async run(ctx) {
    if (process.platform !== 'linux') return simWorldFailure('scene needs a Linux sandbox device', 'unsupported platform');
    const repo = join(ctx.universeRoot, 'repo');
    const sandbox = join(ctx.universeRoot, 'fake-bwrap');
    mkdirSync(repo, { recursive: true });
    // The fake device runs only the harmless local echo in this scene. It is not an isolation test.
    const fakeGh = join(ctx.universeRoot, 'gh');
    writeFileSync(fakeGh, '#!/bin/sh\necho synthetic-gh-was-run\nexit 42\n');
    chmodSync(fakeGh, 0o755);
    writeFileSync(sandbox, '#!/usr/bin/env node\nconst {spawnSync}=require("node:child_process");\nconst a=process.argv.slice(2);\nconst i=Math.max(a.indexOf("--unshare-net"),a.indexOf("--new-session"))+1;\nconst r=spawnSync(a[i],a.slice(i+1),{stdio:"inherit",env:{...process.env,PATH:' + JSON.stringify(ctx.universeRoot + ':') + '+process.env.PATH}});\nprocess.exit(r.status??1);\n');
    chmodSync(sandbox, 0o755);
    _resetBwrapPathCacheForTesting(sandbox);
    try {
      const tools = buildCliAgentTools(undefined, undefined, repo, undefined, undefined, { artifactsDir: join(ctx.universeRoot, 'artifacts') });
      const text = await tools.dispatch('Bash', { command: 'echo gh api repos/o/r/contents/f -X PUT' }) as { exitCode: number | null; output: string };
      const synthetic = await tools.dispatch('Bash', { command: 'echo gh api repos/sim/project/contents/file -X PUT' }) as { exitCode: number | null; output: string };
      const write = await tools.dispatch('Bash', { command: 'gh api repos/o/r/contents/f -X PUT' }) as { exitCode: number | null; output: string };
      const ordinary = await tools.dispatch('Bash', { command: 'echo ordinary' }) as { exitCode: number | null; output: string };
      const outsideInputs: Array<{ exitCode: number | null; output: string }> = [];
      for (const command of ['true', 'false', "printf 'ordinary'", 'gh api repos/sim/project/contents/file']) {
        const result = await tools.dispatch('Bash', { command }) as { exitCode: number | null; output: string };
        outsideInputs.push({ exitCode: result.exitCode, output: result.output.trim() });
      }
      const checks = {
        echoAllowed: text.exitCode === 0 && text.output.trim() === 'gh api repos/o/r/contents/f -X PUT',
        syntheticReproduction: synthetic.exitCode === 0 && synthetic.output.trim() === 'gh api repos/sim/project/contents/file -X PUT',
        writeRefused: write.exitCode === 1 && write.output.includes('workspace-requires-child-harness'),
        ordinaryAllowed: ordinary.exitCode === 0 && ordinary.output.trim() === 'ordinary',
        outsideInputsPreserved: JSON.stringify(outsideInputs) === JSON.stringify([{ exitCode: 0, output: '' }, { exitCode: 1, output: '[exit 1]' }, { exitCode: 0, output: 'ordinary' }, { exitCode: 42, output: '[exit 42]\nsynthetic-gh-was-run' }]),
      };
      ctx.recorder.event('capsule-gh-command-position', { checks, text, synthetic, write, ordinary, outsideInputs });
      return Object.values(checks).every(Boolean) ? { ok: true as const } : simWorldFailure(`failed checks: ${Object.entries(checks).filter(([, v]) => !v).map(([k]) => k).join(', ')}; outside inputs: ${JSON.stringify(outsideInputs)}`, JSON.stringify({ checks, text, synthetic, write, ordinary, outsideInputs }));
    } finally { _resetBwrapPathCacheForTesting(); }
  },
}];
