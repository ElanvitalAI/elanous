// A cell whose own landing changed a product file that only a scene reaches is not signed, and is signed once a product file calls it.
// Real: the scanner, the nightly pass that keeps its list, the judge's round and its store. Synthetic: the small tree, the repository, the hours.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finish } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { mainSuitePass, mainSuiteResult } from '../../../kit/gate-desk/main-suite.js';
import { uncalledFiles } from '../../../kit/gate-desk/product-reach.js';
import { withSceneProofs } from '../judge/GREEN-BY-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const FILE = 'src/kit/approval.ts';
const UNCALLED = { [FILE]: 'export const approval = true;\n', 'src/kit/entry.ts': "export { approval } from './approval.js';\n", 'src/ux-sim/sim-world/supervisors/settled-formula-one.ts': "import { approval } from '../../../kit/approval.js';\n" };
const CALLED = { ...UNCALLED, 'bin/app.ts': "import { approval } from '../src/kit/entry.js';\n" };
/** One night of main with one piece: what the server prints goes through the desk into the list the judge reads. */
function night(root: string, day: string, main: string, tree: Record<string, string>): void {
  const store = liveDeskStore(root), kinds = loadJobKinds(), begins = Date.parse(`${day}T13:00:00Z`); // 22:00 in Seoul
  const policy = { startHourKst: 22, startWindowHours: 8, runHours: 23, pieces: 1, boxGb: 1, fileMinutes: 1, newRecordsPerNight: 1, forgetAfterNights: 3, hourly: [] };
  const pass = (at: number) => mainSuitePass(store, kinds, policy, { main: () => main, files: () => ['src/a.test.ts'], landed: () => new Set(), board: () => ({ has: () => false, add: () => {} }), unfinished: () => {} }, root, at);
  pass(begins);
  const job = store.list('main-suite-').find(j => j.params.night === day)!, dir = join(store.root, 'receipts', job.key);
  store.write({ ...job, status: 'running', host: 'synthetic' });
  const said = mainSuiteResult(job, { kind: 'ran', rc: 0, commit: main, host: 'synthetic', ms: 1, stderr: Buffer.from(''),
    stdout: Buffer.from(`__CLEAR_PIECE__=${JSON.stringify({ ran: 1, failing: [], uncalled: uncalledFiles(new Map(Object.entries(tree))) })}\n`) }) as { receipt: unknown };
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'receipt.json'), JSON.stringify(said.receipt));
  finish(store, job.key, job.attempt, { rc: 0 }, begins + 1000); pass(begins + 2000);
}

const run = withSceneProofs(async ({ example, want, at: { main, before } }) => {
  const why = new RegExp(`nothing in the product calls ${FILE} yet \\(main ${main.slice(0, 12)}\\)`, 'u');
  let root = '';
  const held = await example('only-a-scene-calls-it', { prepare: r => { root = r; night(r, '2026-12-24', main, UNCALLED); }, observe: (_r, round) => { if (round === 1) night(root, '2026-12-25', main, CALLED); },
    later: [{ now: '2026-12-25T06:10:00.000Z' }, { now: '2026-12-25T14:00:00.000Z' }] });
  want('a cell with an uncalled file is not signed, its reason names the file, and it is signed once a product file calls it', held.rounds.join() === 'yellow,yellow,green' && held.why.some(w => why.test(w)) && !held.reach, held);
  const customer = await example('customer', { claim: 'The approval of a customer keeps the evidence', person: true, prepare: r => night(r, '2026-12-24', main, UNCALLED) });
  want('a sensitive cell is asked the same', customer.status === 'yellow' && customer.why.some(w => why.test(w)), customer);
  const later = await example('landed-after-that-night', { prepare: r => night(r, '2026-12-24', before, UNCALLED) });
  want('the list says nothing about a landing after it', later.status === 'green' && !later.reach, later);
  const none = await example('no-list', {}), old = await example('old-list', { prepare: r => night(r, '2026-12-21', main, UNCALLED) });
  for (const [name, seen] of Object.entries({ none, old })) want(`${name}: a list that is missing or old changes nothing, and the round says so`, seen.status === 'green' && /^reach list not measured/u.test(seen.reach ?? ''), seen);
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'WHO-CALLS-THIS-IN-THE-PRODUCT', title: 'No cell is signed while a product file of its own landing is reached by tests and scenes only', run },
];
