// SLOTS-FROM-SERVER-SIZE — a spot runs as many heavy checks at once as its cores allow, and an install does not wait for one of those places.
// Real: the line the worker setup writes, in bash; pregate's worker in its unit test. Synthetic: the core count and pregate's outside programs.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewSlotSetup, workerSetup } from '../../../../scripts/dr/golden-worker.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../../../kit/resource-facts/defaults.js';
import { workerFixture } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import type { SimWorldScenario } from '../types.js';

const tools = fileURLToPath(new URL('../../../../seat-state/RES/tools/', import.meta.url));
const TEST = 'WorkerContractScenesTest.test_an_install_takes_no_heavy_slot_and_a_check_does';

function slots(root: string, cores: number): string {
  const home = join(root, `cores-${cores}`), bin = join(home, 'bin'), file = loadReadinessPolicy().gateRuntimeFiles.find(f => f.endsWith('review-cap.txt'))!;
  mkdirSync(join(home, file, '..'), { recursive: true }); mkdirSync(bin);
  writeFileSync(join(home, file), '2');   // HQ's number, as the setup copies it first
  writeFileSync(join(bin, 'getconf'), `#!/bin/sh\necho ${cores}\n`, { mode: 0o755 });
  const r = spawnSync('bash', ['-ec', reviewSlotSetup()], { env: { NODE_ENV: 'test', HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
  return r.status === 0 ? readFileSync(join(home, file), 'utf8') : `exit ${r.status} ${r.stderr}`;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SLOTS-FROM-SERVER-SIZE',
  title: 'A new spot gets its number of heavy places from its own cores',
  async run(ctx) {
    const got = Object.fromEntries([2, 8, 16, 32, 96].map(c => [c, slots(ctx.universeRoot, c)])), want = { 2: '1', 8: '2', 16: '4', 32: '8', 96: '8' };
    const staged = join(ctx.universeRoot, 'staged'), seat = join(staged, ...DEFAULT_SEAT_STATE_SEGMENTS);
    mkdirSync(join(seat, 'bin'), { recursive: true }); workerFixture(seat);
    const setup = workerSetup(staged), last = setup.indexOf(reviewSlotSetup()) > setup.lastIndexOf('install -Dm755');   // after HQ's number, or HQ's stays
    ctx.recorder.event('slots', { got, last });
    return last && JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'the number of heavy places does not follow the server', diff: JSON.stringify({ got, want, last }) };
  },
}, {
  id: 'INSTALL-TAKES-NO-HEAVY-SLOT',
  title: 'Installing packages does not wait behind a type check',
  async run(ctx) {
    const r = spawnSync('python3', ['-B', 'test_pregate_contract_scenes_worker.py', TEST], { cwd: tools, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', TMPDIR: ctx.universeRoot } });
    const ran = /^Ran 1 test/m.test(r.stderr);
    ctx.recorder.event('slots.install', { ran, exit: r.status });
    return r.status === 0 && ran ? { ok: true } : { ok: false, reason: 'an install waits for a heavy place', diff: `${r.error ?? ''}${r.stderr}`.slice(-1500) };
  },
}];
