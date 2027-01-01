// 12-31: 13,028 cells in a week and nobody could say which machine made them; the board kept only the seat, and most machines write as OP.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { addItem, listChecklist } from './src/release-loop/checklist.ts';
import * as features from './src/release-loop/feature-store.ts';
import { repairCellDeps } from './src/cli/land-graph-cli.ts';
import { holeCard } from './src/kit/cell-proof/door.ts';
import { liveCellAdd, loadGoalSizePolicy } from './src/kit/fleet-conductor/core-edge-split.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerReleaseCommands } from './src/cli/release-cli.ts';
const failures = [], V = '9.9.8', W = '9.9.9', root = process.argv[1];
setElanousConfigDir(root, 'programmatic');
process.env.ELANOUS_TRACK = 'OP';
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': observed ' + JSON.stringify(seen)); };
const maker = (id, v = V) => listChecklist(v).items.find(i => i.id === id)?.maker;
const eln = async (...args) => { const p = new Command().exitOverride(); registerReleaseCommands(p); const lines = [], log = console.log, err = console.error; console.log = l => lines.push(l); console.error = l => lines.push(l);
  try { await p.parseAsync(['release', 'checklist', ...args], { from: 'user' }); } finally { console.log = log; console.error = err; } return lines.join('\n'); };
const proof = { kind: 'sim', ref: 'supervisors/X', status: 'new' };
const contract = goal => ({ contract: 'goal-contract@1', goal, sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'the ' + goal + ' lamp is on', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'the ' + goal + ' lamp stays on', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'the ' + goal + ' switch is pressed', proof }] });
const file = goal => { const f = join(root, goal + '.json'); writeFileSync(f, JSON.stringify(contract(goal))); return f; };
const begin = new Date(Date.now() - 1000).toISOString();

await eln('add', 'BY-HAND', 'a person writes this', '--version', V, '--contract', file('BY-HAND'));
want('a person', maker('BY-HAND') === 'hand:OP', maker('BY-HAND'));
await eln('add', 'BY-COMMAND', 'a machine writes this by the command', '--version', V, '--body', 'The lamp was off', '--done', 'the lamp is on', '--made-by', 'autopsy', '--contract', file('BY-COMMAND'));
want('a machine that uses the command', maker('BY-COMMAND') === 'autopsy', maker('BY-COMMAND'));
repairCellDeps().repairCell.add(V, { id: 'LAND-REPAIR-1', title: 'land repair', body: 'The gate is red', doneCriterion: 'the gate is green', contract: contract('repair') });
want('the landing line', maker('LAND-REPAIR-1') === 'land-repair', maker('LAND-REPAIR-1'));
addItem(V, holeCard('SOME-CELL', ['supervisors/X'], [{ row: 'E1', text: 'a payment that is taken twice is not looked at' }]));
want('the card of the judge', maker('FU-EDGE-SOME-CELL') === 'judge-hole-card', maker('FU-EDGE-SOME-CELL'));
const old = more => { try { addItem(V, { id: 'FU-EDGE-OLD', title: 'the lamp at night', body: 'the lamp was off at 03:10', doneCriterion: 'the lamp is on', doneProof: { universe: 'test', command: 'x' }, origin: { by: 'generator', generator: 'judge-follow-up', purpose: 'work' }, ...more }); return ''; } catch (error) { return String(error.message); } };
want('the old follow-up maker makes no cell any more, and no decision card', /makes no cells any more/.test(old({})) && /makes no cells any more/.test(old({ dispatchKind: 'decision' })) && !maker('FU-EDGE-OLD'), maker('FU-EDGE-OLD'));
want('but what it says about a payment is not lost', old({ body: 'a payment was taken twice' }) === '' && maker('FU-EDGE-OLD') === 'door-for-judge-follow-up', maker('FU-EDGE-OLD'));
addItem(V, { id: 'NO-NAME', title: 'a writer in the code that says nothing' });
want('a writer without a name shows as one', maker('NO-NAME') === 'unnamed:OP', maker('NO-NAME'));
const piece = { id: 'FIRST-E9', maker: 'fleet-edge', version: V, priority: 'P1', title: 'the edge of a goal', done: 'the lamp is on at night', source: 'edge of FIRST', edge: 'E9', contract: contract('FIRST-E9') };
let said = [];
liveCellAdd(piece, loadGoalSizePolicy(), { spawn: (_bin, args) => { said = args; return { status: 0, out: '' }; }, writeTemp: name => name });
want('the fleet names itself on the command', said[said.indexOf('--made-by') + 1] === 'fleet-edge', said);

features.moveMany(['LAND-REPAIR-1', 'BY-HAND'], V, W, 'OP', undefined, undefined, 'the next board');
want('the name goes along to the next board', maker('LAND-REPAIR-1', W) === 'land-repair' && maker('BY-HAND', W) === 'hand:OP', [maker('LAND-REPAIR-1', W), maker('BY-HAND', W)]);
const counts = JSON.parse(await eln('makers', '--hours', '1', '--json')).rows, of = m => counts.find(r => r.maker === m);
want('the count by maker', of('land-repair')?.made === 1 && of('land-repair')?.open === 1 && of('hand:OP')?.made === 1 && of('unnamed:OP')?.made === 1 && features.makerCounts(begin, begin).length === 0, counts);
console.log(failures.join('\u2028'));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EVERY-CELL-SAYS-WHO-MADE-IT',
  title: 'A cell keeps the name of the machine that made it, on every later board, and the makers are counted',
  async run(ctx) {
    const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    const said = (r.stdout ?? '').trim();
    ctx.recorder.event('makers', { status: r.status, said });
    if (r.status !== 0) return { ok: false, reason: 'the run stopped', diff: `${r.stderr ?? ''}`.slice(-1500) };
    return said ? { ok: false, reason: said.split('\u2028')[0]!, diff: said } : { ok: true };
  },
}];
