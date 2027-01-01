import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/ops/fail-struct-ff80e299e95fedb61554-603.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

test('fleet canary finding carries the failed probe and preserves decided-open behavior', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-canary-evidence-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('removing canary diagnostics makes the real proof scene report the below-target failure', async () => {
  const repo = join(import.meta.dir, '../../..');
  const copy = mkdtempSync(join(tmpdir(), 'canary-cut-'));
  try {
    cpSync(repo, copy, { recursive: true, filter: path => !['.git', 'node_modules'].includes(path.split(/[\\/]/).at(-1)!) });
    symlinkSync(realpathSync(join(repo, 'node_modules')), join(copy, 'node_modules'), 'dir');
    const file = join(copy, 'src/kit/fleet-conductor/fleet-lead.ts');
    const source = readFileSync(file, 'utf8');
    const cut = "canary_failures: results.filter(r => r.stage !== probe.pass.stage || r.reason !== probe.pass.reason)\n        .map(({ goal, stage, reason }) => ({ goal, stage, reason })),";
    expect(source.split(cut)).toHaveLength(2);
    writeFileSync(file, source.replace(cut, ''));
    const result = await simCli(['sim', 'run', 'supervisors/GOAL-CASE-REPAIR-FF80E299-603-1-PROOF', '--cell', 'CASE-REPAIR-FF80E299-603-1'], {
      mode: 'spawn', entrypoint: join(copy, 'bin/elanous.mjs'), cwd: copy, injectTestFlag: false,
      allowPaths: [['sim', 'run']], timeoutMs: 120_000,
    });
    expect(result.exitCode, result.stderr).toBe(1);
    expect(result.stdout).toContain('RED supervisors:supervisors/GOAL-CASE-REPAIR-FF80E299-603-1-PROOF');
    expect(result.stdout).toContain('Fleet canary below target: last-tick lacks complete probe diagnostics');
  } finally { rmSync(copy, { recursive: true, force: true }); }
}, 180_000);
