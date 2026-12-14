// ELAN-APPLICATIONS-IN-RELEASE-3: drive the real CLI in two isolated test universes.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { liveBatchHost } from '../../../worker/fleet-batch.js';
import { parse } from 'yaml';
import { join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-APPLICATIONS-IN-RELEASE-MISSION',
  title: 'mission PASS and unmet ladder refusal in isolated test universes',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'mission-'));
    try {
      async function run(name: string, organs: string[]) {
        const state = join(root, name, 'state');
        const config = join(root, name, 'config');
        mkdirSync(state, { recursive: true });
        mkdirSync(config, { recursive: true });
        const policy = parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/capsule-launder.yaml'), 'utf8'));
        const ram = policy.profiles['single-machine-16gb'].machine_ram_mb;
        writeFileSync(join(config, 'elan-test-sim.json'), JSON.stringify({
          host: { ...liveBatchHost(), totalRamMb: ram, freeRamMb: ram, load1: 0 },
          organs, locations: { shell: 'sim-shell', window: 'sim-window' },
          summary: 'evidence: README summary · attach: none',
        }));
        const result = await simCli(['--test', state, '--config-dir', config, 'elan', 'run', 'mission',
          '--goal', 'README 요약 한 줄', '--done-when', 'probe:evidence-row', '--json'],
          { allowPaths: [['elan', 'run']], stateRoot: state, configRoot: config });
        return { result, receipt: JSON.parse(result.stdout.trim().split('\n').pop() ?? '{}') };
      }
      const pass = await run('pass', ['subagent', 'hand']);
      const fail = await run('fail', ['child-harness']);
      ctx.recorder.event('elan.run.mission', { pass: pass.receipt, fail: fail.receipt });
      if (pass.result.exitCode !== 0 || pass.receipt.verdict !== 'done' || pass.receipt.template !== 'mission'
        || fail.result.exitCode !== 1 || fail.receipt.verdict !== 'failed' || fail.receipt.template !== 'mission'
        || !fail.receipt.reason?.includes('world guide') || !fail.receipt.reason?.includes('ladder')) {
        return { ok: false, reason: 'mission receipt mismatch', diff: JSON.stringify({ pass, fail }) };
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
