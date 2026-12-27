import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { OPS_WORK_REPO } from '../../../kit/ops-work/index.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function runAdoptionDry(
  universeRoot: string,
  tag: string,
  seatState: string,
  psLine: string,
): { ok: true; directLandRow: string } | { ok: false; reason: string } {
  const stateRoot = join(universeRoot, `${tag}-state`);
  const fakeHome = join(universeRoot, `${tag}-home`);
  const fakeBin = join(universeRoot, `${tag}-bin`);
  openTriggerRegistry(stateRoot).close();
  mkdirSync(join(fakeHome, 'Library', 'LaunchAgents'), { recursive: true });
  mkdirSync(fakeBin, { recursive: true });
  const crontabPath = join(fakeBin, 'crontab');
  const psPath = join(fakeBin, 'ps');
  writeFileSync(crontabPath, '#!/bin/sh\nexit 0\n');
  writeFileSync(psPath, '#!/bin/sh\nprintf \'%s\\n\' "$FAKE_PS_OUTPUT"\n');
  chmodSync(crontabPath, 0o755);
  chmodSync(psPath, 0o755);

  const res = spawnSync(process.execPath, [join(OPS_WORK_REPO, 'src/kit/ops-work/adoption.ts'), '--dry'], {
    cwd: OPS_WORK_REPO,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      ELANOUS_STATE_DIR: stateRoot,
      ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(stateRoot),
      ELANOUS_SEAT_STATE: seatState,
      HOME: fakeHome,
      PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
      FAKE_PS_OUTPUT: psLine,
    },
  });
  if (res.status !== 0) {
    return { ok: false, reason: `adoption.ts --dry failed (rc=${res.status}): ${res.stderr || res.stdout}` };
  }
  let parsed: { outcome?: string; rows?: string[] };
  try {
    parsed = JSON.parse(res.stdout.trim()) as { outcome?: string; rows?: string[] };
  } catch (err) {
    return { ok: false, reason: `invalid JSON from adoption.ts --dry: ${String(err)}` };
  }
  const directLandRow = parsed.rows?.find(r => r.startsWith('direct-land '));
  if (!directLandRow) return { ok: false, reason: `direct-land row missing in ${JSON.stringify(parsed.rows)}` };
  return { ok: true, directLandRow };
}

export function verifyAdoptionPathMatching(universeRoot: string, prefix: string): string | null {
  const fixtureSeatState = '/home/sim-operator/fixtures/seat-state';
  const fixtureRes = runAdoptionDry(
    universeRoot,
    `${prefix}-fixture-path`,
    fixtureSeatState,
    `bun ${fixtureSeatState}/OP/tools/op-direct-land-v2.sh --dry-run`,
  );
  if (!fixtureRes.ok) return fixtureRes.reason;
  if (!fixtureRes.directLandRow.includes('legacy=0')) {
    return `fixture path sighting with trailing args must be excluded: ${fixtureRes.directLandRow}`;
  }

  const liveSeatState = '/home/sim-operator/seat-state';
  const argFixtureRes = runAdoptionDry(
    universeRoot,
    `${prefix}-arg-fixture`,
    liveSeatState,
    `${liveSeatState}/OP/tools/op-direct-land-v2.sh --fixture ${universeRoot}/fixtures/sample.json`,
  );
  if (!argFixtureRes.ok) return argFixtureRes.reason;
  if (!argFixtureRes.directLandRow.includes('legacy=1 process:op-direct-land-v2.sh')) {
    return `live script with fixture path in args must still be counted: ${argFixtureRes.directLandRow}`;
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-EDGE-GRAPH-ADOPTION-CALLER-METRIC-E1',
    title: 'Exclude test and fixture paths by sighting path in adoption metric',
    async run(ctx) {
      const err = verifyAdoptionPathMatching(ctx.universeRoot, 'e1');
      if (err) return simWorldFailure(err);
      ctx.recorder.event('adoption.skip_path_match', { fixtureExcluded: true, liveWithFixtureArgCounted: true });
      return { ok: true };
    },
  },
];
