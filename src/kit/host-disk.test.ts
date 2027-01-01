import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOME_DISK_DF, homeDisk, HOST_DISKS_DF, hostDisks } from './host-disk.js';

describe('home disk df', () => {
  test('selects HOME and parses portable KiB into GB', () => {
    expect(HOME_DISK_DF).toBe('df -Pk "$HOME"');
    expect(homeDisk('Filesystem 1024-blocks Used Available Capacity Mounted\ndata 4194304000 4001366016 192937984 95% /data\n')).toEqual({ totalGb: 4000, freeGb: 184 });
  });
  test('unreadable or inconsistent output is not a zero reading', () => {
    for (const output of ['', 'df: error', 'Filesystem 1024-blocks Used Available Capacity Mounted\nx bad 1 2 3% /', 'x 1 0 2 0% /']) expect(homeDisk(output)).toBeNull();
  });
});

test('the work disk is named only when it is another disk; a work folder that cannot be read is said', () => {
  const row = (mount: string, free: number) => `Filesystem 1024-blocks Used Available Capacity Mounted\nx 1048576000 0 ${free * 1048576} 1% ${mount}\n`;
  expect(hostDisks(row('/', 500))).toEqual({ totalGb: 1000, freeGb: 500 });
  expect(hostDisks(`${row('/', 500)}\n${row('/', 500)}`)).toEqual({ totalGb: 1000, freeGb: 500 });
  expect(hostDisks(`${row('/', 500)}\n${row('/work', 5)}`)).toEqual({ totalGb: 1000, freeGb: 500, work: { totalGb: 1000, freeGb: 5 } });
  expect(hostDisks(`${row('/', 500)}\nunread\n`)).toEqual({ totalGb: 1000, freeGb: 500, work: null });
  expect(hostDisks('')).toBeNull();
  const home = mkdtempSync(join(tmpdir(), 'host-disks-'));
  try {
    const ask = () => { const r = spawnSync('bash', ['-c', HOST_DISKS_DF], { encoding: 'utf8', env: { ...process.env, HOME: home } }); return [r.status, hostDisks(r.stdout)] as const; };
    expect(ask()[1]).not.toHaveProperty('work');
    symlinkSync(join(home, 'gone'), join(home, 'fleet-work'));
    expect(ask()).toMatchObject([0, { work: null }]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
