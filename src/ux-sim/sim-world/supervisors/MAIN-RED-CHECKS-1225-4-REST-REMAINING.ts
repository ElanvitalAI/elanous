import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const checks = [
  ['src/cli/doctor-cli.test.ts', 'runDoctor resolves readiness from injected read-only lookups when readiness is omitted'],
  ['src/ux-sim/sim-world/supervisors/GOAL-FLEET-REPAIR-CAPSULE-SHAPE-B-PROOF.sim.test.ts', 'repair relaunch is green'],
  ['src/ux-sim/sim-world/supervisors/GOAL-FLEET-LEAD-ELAN-PROOF.sim.test.ts', 'supervisors/GOAL-FLEET-LEAD-ELAN-PROOF sim scenario passes and matches shard'],
] as const;

// A zero exit alone is insufficient: a renamed or skipped test can run nothing.
export function focusedCheckPassed(exit: number, output: string): boolean {
  return exit === 0 && /^\s*1 pass\s*$/m.test(output) && /^\s*0 fail\s*$/m.test(output) && !/^\s*\d+ skip\s*$/m.test(output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-CHECKS-1225-4-REST-REMAINING',
  title: 'Remaining isolated checks and the earlier CLI help repair',
  async run(ctx) {
    for (const [file, name] of checks) {
      // The doctor test injects authentication but not the version probe. Keep that
      // outside dependency deterministic without changing the test or the host.
      const fakeBin = file === 'src/cli/doctor-cli.test.ts' ? mkdtempSync(join(ctx.universeRoot, 'doctor-tool-')) : undefined;
      try {
        if (fakeBin) {
          writeFileSync(join(fakeBin, 'gh'), '#!/bin/sh\n[ "$1" = "--version" ] || exit 1\nprintf "gh version 2.80.0\\n"\n', { mode: 0o755 });
        }
        const env = fakeBin ? { ...process.env, PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ''}` } : process.env;
        const child = Bun.spawn([process.execPath, 'test', file, '-t', name], { cwd: root, env, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
        const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        const output = `${stdout}\n${stderr}`;
        ctx.recorder.event('focused-check', { file, name, exit, output });
        if (!focusedCheckPassed(exit, output)) return simWorldFailure(`Focused check failed or did not run: ${file} > ${name}\n${output}`);
      } finally {
        if (fakeBin) rmSync(fakeBin, { recursive: true, force: true });
      }
    }
    const cli = spawnElanousSync(['--config-dir', ctx.universeRoot, '--help'], { stateDir: ctx.universeRoot, cwd: root, encoding: 'utf8', env: { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined, NODE_ENV: 'development', COLUMNS: '300' } });
    const { stdout: help, stderr: errors, status: exit } = cli;
    const pinned = [
      'feature                                      기능 공개 상태 보기 / Inspect feature availability',
      'playbook                                     checked YAML test playbooks',
      'green                                        The graph that conducts the green cells: what it does now, how wide it may go, and stop',
      'immune                                       Immune system observations and HITL bundle handling',
    ];
    ctx.recorder.event('previous-help-repair', { exit, found: pinned.map(line => help.includes(line)) });
    if (exit !== 0 || pinned.some(line => !help.includes(line))) return simWorldFailure(`Previous CLI help entries missing: ${errors}`);
    return { ok: true };
  },
}];
