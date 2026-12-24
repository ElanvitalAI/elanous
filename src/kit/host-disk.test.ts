import { describe, expect, test } from 'bun:test';
import { HOME_DISK_DF, homeDisk } from './host-disk.js';

describe('home disk df', () => {
  test('selects HOME and parses portable KiB into GB', () => {
    expect(HOME_DISK_DF).toBe('df -Pk "$HOME"');
    expect(homeDisk('Filesystem 1024-blocks Used Available Capacity Mounted\ndata 4194304000 4001366016 192937984 95% /data\n')).toEqual({ totalGb: 4000, freeGb: 184 });
  });
  test('unreadable or inconsistent output is not a zero reading', () => {
    for (const output of ['', 'df: error', 'Filesystem 1024-blocks Used Available Capacity Mounted\nx bad 1 2 3% /', 'x 1 0 2 0% /']) expect(homeDisk(output)).toBeNull();
  });
});
