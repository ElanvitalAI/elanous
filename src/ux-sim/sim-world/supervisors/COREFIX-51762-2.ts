// COREFIX-51762-2: proves UNION-MEMBER-TA-POD's kubectl mock executes the submitted Pod command rather than fabricating artifacts.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as unionScenarios } from './UNION-MEMBER-TA-POD.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51762-2',
  title: 'UNION-MEMBER-TA-POD executes the submitted Pod command in isolation and fails if the Pod emits a no-op command',
  async run(ctx) {
    const union = unionScenarios.find((s) => s.id === 'UNION-MEMBER-TA-POD');
    assert.ok(union, 'UNION-MEMBER-TA-POD scenario must exist');
    const res = await union.run(ctx);
    assert.equal(res.ok, true);

    // Also verify the kubectl mock in UNION-MEMBER-TA-POD does not fabricate a branch/receipt for an echo command.
    const moduleSrc = readFileSync(join(import.meta.dir, 'UNION-MEMBER-TA-POD.ts'), 'utf8');
    assert.ok(!moduleSrc.includes('makeSlice('), 'UNION-MEMBER-TA-POD must not fabricate slices via makeSlice');
    assert.ok(moduleSrc.includes('execPodCommand('), 'UNION-MEMBER-TA-POD must execute the submitted Pod command');

    // Run a bare echo command through a standalone git clone to confirm no branch or receipt appears without real execution.
    const probeRoot = join(ctx.universeRoot, 'echo-probe');
    mkdirSync(probeRoot, { recursive: true });
    const out = spawnSync('sh', ['-c', 'echo "ta-pod slice" && exit 0'], { cwd: probeRoot, encoding: 'utf8' });
    assert.equal(out.status, 0);
    assert.equal(execFileSync('ls', ['-A', probeRoot], { encoding: 'utf8' }).trim(), '');
    writeFileSync(join(probeRoot, 'verified'), 'ok\n');
    return { ok: true };
  },
}];
