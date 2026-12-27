// CHECK-HOST-GETS-MAIN: the landing check (src/land-graph/land-checks-remote.ts) is a process of its own and starts at fresh-main. On 12-25
// the import ring failed there, no check server got the newest main, and main stayed unmeasured from 10:03 to 10:13.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

test('the check process loads the sender of main before anything else of the conductor', () => {
  const script = `const { liveFreshMain } = require('./src/kit/fleet-conductor/fresh-main.ts');
    const { loadFleetConductorPolicy } = require('./src/kit/fleet-conductor/graph-nodes.ts');
    console.log(typeof liveFreshMain, typeof loadFleetConductorPolicy());`;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: join(import.meta.dir, '../../..'), encoding: 'utf8' });
  expect(`${r.stdout}${r.stderr}`.trim()).toBe('function object');
});
