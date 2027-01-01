import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { mkdirSync, renameSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { rig } from './apps/desktop/src/browser-pane-test-fixture.ts';
import { setBoard } from './src/release-loop/current-board.ts';
import { listChecklist } from './src/release-loop/checklist.ts';
import { liveGoneFaultTick } from './src/release-loop/gone-fault-tick.ts';
const home = process.argv[1], root = join(home, '.elanous'), version = '9.9.9';
setElanousConfigDir(root);
setBoard({ to: version, by: 'sim', cause: 'scene' });
const { pane } = rig({ home });
const recipe = JSON.stringify({ name: 'password=synthetic-secret', description: 'test', questions: { ready: { type: 'noul' } }, steps: [{ layer: 'screen', target: 'test' }] });
const run = async id => pane.bridgeStep('recipe', { runId: id, recipe });
const check = (ok, msg) => { if (!ok) throw new Error(msg); };
await run('run-one');
const ledger = join(root, 'desktop', 'screen-ledger', 'recipe-friction.jsonl');
check(readFileSync(ledger, 'utf8').length > 0, 'shipped entry did not record friction');
// Make the board unavailable while leaving the ledger accessible.
renameSync(join(root, 'release'), join(root, 'release-away'));
mkdirSync(join(root, 'release'));
mkdirSync(join(root, 'release', 'features.sqlite'));
liveGoneFaultTick();
check(readFileSync(ledger, 'utf8').length > 0, 'ledger lost on write failure');
renameSync(join(root, 'release'), join(root, 'release-blocked'));
renameSync(join(root, 'release-away'), join(root, 'release'));
liveGoneFaultTick();
let cells = listChecklist(version).items.filter(i => i.id.startsWith('BROWSER-REPAIR-'));
check(cells.length === 1, 'expected one cell after retry: ' + JSON.stringify(cells));
check(cells[0].body.includes('Recipe: ') && cells[0].body.includes('Reason: ') && cells[0].body.includes('run-one'), 'missing context');
check(!JSON.stringify(cells).includes('synthetic-secret'), 'secret leaked');
await run('run-two');
const secretRun = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
await run(secretRun);
liveGoneFaultTick();
cells = listChecklist(version).items.filter(i => i.id.startsWith('BROWSER-REPAIR-'));
check(cells.length === 1 && cells[0].body.includes('run-one') && cells[0].body.includes('run-two'), 'repeat did not join cell');
check(!JSON.stringify(cells).includes(secretRun), 'secret-looking run leaked');
liveGoneFaultTick();
check(listChecklist(version).items.filter(i => i.id.startsWith('BROWSER-REPAIR-')).length === 1, 'replay created duplicate');
`;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECIPE-FRICTION-REACHES-THE-BOARD', title: 'A failed browser recipe reaches the current board on the next pass',
  async run(ctx) {
    const result = spawnSync('bun', ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../../'), encoding: 'utf8', timeout: 120000 });
    if (result.status !== 0) return { ok: false, reason: 'recipe friction scene failed', diff: `${result.stdout}\n${result.stderr}` };
    ctx.recorder.event('recipe-friction-board', { seed: ctx.seed });
    return { ok: true };
  },
}];
