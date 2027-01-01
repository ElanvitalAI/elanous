import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOffice } from './win-office.js';
import { officeFixture } from '../ux-sim/sim-world/supervisors/win-virtual-office-clones.js';

test('failed cleanup releases the waiting office group without starting clones', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-retry-barrier-'));
  try {
    const f = officeFixture(root, 'happy');
    const run = f.d.run;
    let first = true;
    f.d.run = (args, timeout) => {
      if (first && args[0] === 'list' && args[1] === '-i' && args[2] === '-j') {
        first = false;
        return { status: 0, stdout: '[]' };
      }
      return run(args, timeout);
    };
    f.d.register = (_name, active) => { if (!active) throw Error('registry unavailable'); };
    await expect(runOffice('up', 'sim-carrier', 3, f.d)).rejects.toThrow('cleanup pending');
    expect(first).toBe(false);
    expect(f.calls.filter(args => args[0] === 'start')).toHaveLength(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 10000);
