import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';

// The slow scene is a given: it really waits in the measurement process.
export const sceneRunner = () => (checkout: string) => {
  let marker = ''; try { marker = execFileSync('git', ['-C', checkout, 'config', '--get', 'grid.test-marker'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* only the lease-loss case gives a marker */ }
  if (marker) { writeFileSync(`${marker}.started`, 'started'); const child = spawn(process.execPath, ['-e', `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'survived'), 5000)`], { stdio: 'ignore' }); child.unref(); }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200);
  const cut = readFileSync(join(checkout, 'src/kit/grid/evidence.ts'), 'utf8').includes("return 'no evidence';\n  }\n  const hash =");
  return { status: cut ? 'red' as const : 'green' as const, firstRedLine: cut ? 'the quoted fact was refused' : '', runId: cut ? 'without' : 'with', numbers: {} };
};
