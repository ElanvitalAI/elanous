import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { proveSingleVolume } from './GOAL-SPOT-SINGLE-VOLUME-DATA-DISK-PROOF.js';

test('single-volume 15-spot placement, low-space exclusion, and 100% binding-drop alarm', () => {
  const root = mkdtempSync(join(tmpdir(), 'single-volume-'));
  try { expect(proveSingleVolume(root).canaryDropPercent).toBe(100); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
test('the real disk probe distinguishes root scratch, separate data, and split temp', () => {
  const script = resourceProbes.find(p => p.includes('root_scratch=ok'))!;
  const run = (work: string, temp: string) => spawnSync('sh', ['-c', `
    df() { case "$2" in /) dev=root;; "$HOME/fleet-work") dev="$SIM_WORK";; *) dev="$SIM_TEMP";; esac
      printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n%s 150000000 30000000 120000000 20%% /\\n' "$dev"; }
    ${script}`], { encoding: 'utf8', env: { ...process.env, SIM_WORK: work, SIM_TEMP: temp } }).stdout;
  expect(run('root', 'root')).toContain('root_scratch=ok');
  expect(run('root', 'root')).not.toContain('data_disk=ok');
  expect(run('data', 'data')).toContain('data_disk=ok');
  expect(run('data', 'data')).not.toContain('root_scratch=ok');
  expect(run('root', 'other')).not.toContain('root_scratch=ok');
});
