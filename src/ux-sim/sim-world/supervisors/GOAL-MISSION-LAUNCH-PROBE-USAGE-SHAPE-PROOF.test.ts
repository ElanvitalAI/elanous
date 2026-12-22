// L2 synthetic worker shell events at the production readiness probe entry point.
import { beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { missionLaunchProbe } from '../../../kit/host-readiness/resource-probes.js';
import { judgeReadiness, loadReadinessPolicy, parseProbe } from '../../../kit/host-readiness/index.js';
import rows from '../../worlds/expect/supervisors/GOAL-MISSION-LAUNCH-PROBE-USAGE-SHAPE-PROOF.json';

const scene = 'supervisors/GOAL-MISSION-LAUNCH-PROBE-USAGE-SHAPE-PROOF';
let usage: string;
beforeAll(async () => {
  const cli = await simCli(['mission', '--usage'], { mode: 'spawn', injectTestFlag: false, allowPaths: [['mission']] });
  expect(cli.exitCode).toBe(0);
  usage = cli.stdout.trim();
  expect(JSON.parse(usage).commands.run.flags.some((f: string) => f.startsWith('--agent '))).toBe(true);
});

function sweep(input: string, location: 'path' | 'install_dirs' | 'missing', script = missionLaunchProbe): { status: string; path?: string; passed: boolean } {
  const home = mkdtempSync(join(tmpdir(), 'mission-probe-'));
  try {
    const bin = join(home, 'bin'), install = join(home, '.bun/bin');
    mkdirSync(bin); mkdirSync(install, { recursive: true });
    symlinkSync(Bun.which('node')!, join(bin, 'node'));
    if (location !== 'missing') {
      const executable = join(location === 'path' ? bin : install, 'codex');
      writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    }
    const result = spawnSync('/bin/sh', ['-c',
      'eln() { [ "$*" = "mission --usage" ] || return 1; printf "%s" "$SIM_USAGE"; }\n' + script,
    ], { encoding: 'utf8', env: { HOME: home, PATH: bin, SIM_USAGE: input } });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    // E4: no usage, arbitrary worker output, or filesystem paths cross the boundary.
    expect(result.stdout).toMatch(/^mission_launch=[a-z_]+\n(?:mission_launch_path=(?:path|install_dirs)\n)?$/);
    const measurements = parseProbe(result.stdout);
    const judged = judgeReadiness(measurements, loadReadinessPolicy(), null);
    return { status: measurements.mission_launch, path: measurements.mission_launch_path,
      passed: judged.passed.includes('mission_launch') };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

for (const [name, row] of Object.entries(rows.entries)) {
  test(name, () => {
    const payload = JSON.parse(usage);
    if (row.event === 'missing-agent') payload.commands.run.flags = [];
    const input = row.event === 'malformed' ? '{private-invalid-json' : JSON.stringify(payload);
    expect(sweep(input, row.location as 'path' | 'install_dirs' | 'missing')).toEqual(row.result);
  });
}

test(scene + ' · old command mutation withdraws the mission capability', () => {
  const oldCommand = missionLaunchProbe.replace("'mission' '--usage'", "'mission' 'run' '--usage'");
  expect(oldCommand).not.toBe(missionLaunchProbe);
  expect(sweep(usage, 'install_dirs', oldCommand)).toEqual({ status: 'usage_failed', path: undefined, passed: false });
});
