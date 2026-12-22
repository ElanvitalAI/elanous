// Trusted user/org harness only. No device facts or credentials in argv.
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { elanousStateRoot } from '../../src/autopilot/state-paths.js';
import { triggerOfficeRehearsal, type OfficeScenePort } from '../../src/office/demo-rehearsal.js';

if (import.meta.main) {
  const [head, harness] = process.argv.slice(2);
  if (!head) throw Error('Usage: office-demo-rehearsal.ts <commit> [trusted-harness.ts]');
  const port: OfficeScenePort | undefined = harness
    ? (await import(pathToFileURL(resolve(harness)).href)).port : undefined;
  const result = await triggerOfficeRehearsal({ head, port, universe: 'real',
    root: join(elanousStateRoot(), 'office-demo-rehearsals') });
  console.log(JSON.stringify(result));
  if (result.status !== 'pass') process.exitCode = 1;
}
