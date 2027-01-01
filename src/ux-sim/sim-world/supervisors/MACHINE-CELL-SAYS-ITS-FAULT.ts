// 12-31: machines filled the board with cells that name no fault (7,315 open after a week). Such a cell is refused and counted under its writer.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { addItem, addItems, listChecklist, setItem } from './src/release-loop/checklist.ts';
import { Database } from 'bun:sqlite';
import { Command } from 'commander';
import { registerReleaseCommands } from './src/cli/release-cli.ts';
import { writeFileSync } from 'node:fs';
import { bindingOf, liveBindingContext } from './src/land-graph/pr-binding.ts';
import { proofView } from './src/kit/grid/green-needs.ts';
import { join } from 'node:path';
import { machineCellLacks } from './src/kit/principles-lint/index.ts';
const failures = [], V = '9.9.8', root = process.argv[1];
setElanousConfigDir(root, 'programmatic');
process.env.ELANOUS_TRACK = 'OP';
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': observed ' + JSON.stringify(seen)); };
const eln = async (...args) => { const p = new Command().exitOverride(); registerReleaseCommands(p); const lines = [], log = console.log; console.log = l => lines.push(l);
  try { await p.parseAsync(['release', 'checklist', ...args], { from: 'user' }); } finally { console.log = log; } return lines.join('\n'); };
const proof = ref => ({ kind: 'sim', ref: 'supervisors/' + ref, status: 'new' });
const contract = (id, edge = 'the ' + id.toLowerCase() + ' lamp stays on after a restart') => ({ contract: 'goal-contract@1', goal: id, sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'the ' + id.toLowerCase() + ' lamp is on', security4: 'none', proof: proof(id) }],
  edges: [{ id: 'E1', case: edge, expect: 'pinned', proof: proof(id) }], universe: [{ id: 'U1', universe: 'test', event: 'the ' + id.toLowerCase() + ' switch is pressed', proof: proof(id) }] });
const by = generator => ({ by: 'generator', generator, purpose: 'work' });
const cell = (id, more = {}) => ({ id, title: 'the lamp of ' + id, body: 'The lamp was off at 03:10 on server four: «no current»', doneCriterion: 'the lamp is on after a restart', dispatchKind: 'code', contract: contract(id), origin: by('watcher'), ...more });
const add = input => { try { addItem(V, input); return ''; } catch (error) { return String(error?.message ?? error); } };
const at = id => listChecklist(V).items.find(i => i.id === id);
const refusals = async () => JSON.parse(await eln('makers', '--hours', '1', '--refused', '--json')).rows;

want('a cell that says its fault', add(cell('GOOD')) === '' && at('GOOD')?.maker === 'watcher', at('GOOD'));
const silent = add(cell('SILENT', { body: undefined }));
want('no fault', /watcher does not say what was seen/.test(silent) && !at('SILENT'), silent);
want('a filler sentence is no fault', /does not say what was seen/.test(add(cell('FILLER', { body: 'Missing failure evidence: no test identifier found in the cell body or failure record.' }))) && !at('FILLER'), at('FILLER'));
want('no good end', /what is true when it is good again/.test(add(cell('NO-END', { doneCriterion: ' ' }))) && !at('NO-END'), at('NO-END'));
add(cell('SILENT', { body: undefined }));
let rows = await refusals();
want('the refusals stand under the writer, one offered twice is one', rows.length === 3 && rows.every(r => r.maker === 'watcher') && rows.find(r => r.id === 'SILENT')?.times === 2, rows);
const count = async () => JSON.parse(await eln('makers', '--hours', '1', '--json')).rows.find(r => r.maker === 'watcher');
want('and are counted beside what it made', (await count())?.refused === 3 && (await count())?.made === 1, await count());

want('a person may be short', add(cell('BY-HAND', { body: undefined, origin: { by: 'hand', via: 'cli' } })) === '' && !!at('BY-HAND'), at('BY-HAND'));
for (const [id, title] of [['PAYS', 'the refund of a customer is lost'], ['SECRET', 'a secret stands in the log'], ['GONE', 'a deletion took one folder too many']]) {
  want('never dropped: ' + title, add(cell(id, { title, body: undefined })) === '' && at(id)?.dispatchKind === 'decision' && /A card for a person/.test(at(id)?.body ?? ''), at(id));
}
for (const [id, title] of [['PAID-TWICE', 'a payment is taken twice'], ['KEY-IN-LOG', 'a secret key stands in the log'], ['LOST', 'a member data file is deleted']]) {
  want('nor when it names no proof and no promise: ' + title, add(cell(id, { title, body: undefined, doneProof: undefined, contract: undefined })) === '' && at(id)?.dispatchKind === 'decision' && at(id)?.doneProof?.command === 'eln release checklist history ' + id, at(id));
}
want('a promise that names a secret in its row alone is a card too', add(cell('ROW-ONLY', { body: undefined, contract: { ...contract('ROW-ONLY'), core: contract('ROW-ONLY').core.map(r => ({ ...r, security4: 'secret' })) } })) === '' && at('ROW-ONLY')?.dispatchKind === 'decision', at('ROW-ONLY'));
want('a card is no refusal', (await refusals()).length === 3, await refusals());

const same = 'the lamp of the hall goes out when the door is shut';
for (const id of ['HALL-1', 'HALL-2']) { const no = add(cell(id, { contract: contract(id, same) })); want('two may share a row', no === '' && !!at(id), no); }
const again = () => listChecklist(V).history.filter(h => h.id === 'HALL-1' && h.field === 'seen-again');
setItem(V, 'HALL-1', { evidence: 'landed as #41001' }, 'OP');
const reads = () => { const board = listChecklist(V).items, binds = liveBindingContext(root, board); return JSON.stringify([proofView({ board, repo: process.cwd(), main: 'HEAD', stampRoot: root }).of(at('HALL-1')).prs,
  ['1777', '1001'].map(n => { const b = bindingOf(Number('4' + n), { title: 'x', body: 'y' }, binds); return b && { ...b, pr: n }; })]); };
const own = reads();
const third = add(cell('HALL-3', { contract: contract('HALL-3', same), body: 'seen at 04:00 on server nine: Omitted post-landing test failure for PR #41777' }));
want('a third with the same row is a line at the first', /open cell HALL-1/.test(third) && !at('HALL-3') && again().some(h => h.to === 'HALL-3' && /^watcher: .*server nine/.test(h.reason ?? '')), [third, again()]);
want('the pull requests of the first cell are its own as before', at('HALL-1')?.evidence === 'landed as #41001', at('HALL-1')?.evidence);
want('the readers of pull requests see the same as before', reads() === own && /41001/.test(own) && !/41777/.test(own), [own, reads()]);
want('the history command shows it', /seen-again: .*HALL-3.*#41777/.test(await eln('history', 'HALL-1')), again());
add(cell('HALL-3', { contract: contract('HALL-3', same) }));
want('told twice it stays one line', again().length === 1, again());
want('and it is counted', (await refusals()).find(r => r.id === 'HALL-3')?.times === 2, await refusals());
const bulk = addItems(V, [cell('HALL-4', { contract: contract('HALL-4', same) }), cell('YARD')]);
want('in a list the others go on', !bulk.errors.length && !at('HALL-4') && !!at('YARD') && again().some(h => h.to === 'HALL-4'), bulk.errors);
for (const [id, more] of [['HALL-PAID', { body: 'a payment is taken twice when the door is shut' }], ['HALL-KEY', { contract: { ...contract('HALL-KEY', same), core: contract('HALL-KEY', same).core.map(r => ({ ...r, security4: 'secret' })) } }]]) want('a sensitive one is never joined: ' + id, add(cell(id, { contract: contract(id, same), ...more })) === '' && !!at(id) && !again().some(h => h.to === id), at(id));
const batch = [cell('AFTER', { contract: contract('AFTER'), predecessors: ['HALL-8', 'YARD'] }), cell('HALL-8', { contract: contract('HALL-8', same) })], list = join(root, 'batch.jsonl');
writeFileSync(list, batch.map(({ origin, doneCriterion, doneProof, dispatchKind, ...c }) => JSON.stringify({ ...c, done: doneCriterion })).join('\n'));
const plan = JSON.parse((await eln('add-bulk', '--version', V, '--made-by', 'watcher', '--file', list, '--dry-run', '--json')).split('\n').at(-1));
want('the dry run says which rows would be joined and writes nothing', plan.added?.length === 1 && plan.joined?.[0]?.id === 'HALL-8' && plan.joined[0].into === 'HALL-1' && !again().some(h => h.to === 'HALL-8') && !at('AFTER'), plan);
addItems(V, batch);
want('what waits for a joined row waits for the first cell', at('AFTER')?.predecessors?.join() === 'HALL-1,YARD' && !at('HALL-8') && again().some(h => h.to === 'HALL-8'), at('AFTER'));
const road = join(root, 'roadmap.md'); writeFileSync(road, '| K1 | The new menu | 🟡 |\n');
let seed = []; try { await eln('seed', '--version', V, '--from', road); } catch (error) { seed = (error.findings ?? []).map(f => f.rule); }
want('a plan that a person takes over is asked for no fault', (seed.length || at('K1')) && !seed.includes('machine-cell-says-its-fault'), seed);
want('a machine whose cells ended makes no card either', /makes no cells any more/.test(machineCellLacks({ origin: by('old-one'), dispatchKind: 'decision', body: 'seen', doneCriterion: 'good' }, { params: { ended: ['old-one'] } }) ?? ''), 'old-one');
const file = join(root, 'hall.json'); writeFileSync(file, JSON.stringify(contract('HALL-5', same)));
let said = ''; try { await eln('add', 'HALL-5', 'the hall again', '--version', V, '--made-by', 'autopsy', '--body', 'seen at 05:00', '--done', 'the lamp is on', '--contract', file); } catch (error) { said = String(error.message); }
want('a machine that uses the command is asked too', /open cell HALL-1/.test(said) && !at('HALL-5'), said);
want('the hand is refused as before', /The same edge is in/.test(add(cell('HALL-6', { contract: contract('HALL-6', same), origin: { by: 'hand', via: 'cli' } }))) && !at('HALL-6'), at('HALL-6'));
const ledger = new Database(join(root, 'release', 'features.sqlite')); ledger.run("UPDATE assignments SET status = 'done' WHERE feature_id IN ('HALL-1', 'HALL-2', 'HALL-PAID', 'HALL-KEY')"); ledger.close();
want('when the others are closed it is the only record and stands', add(cell('HALL-7', { contract: contract('HALL-7', same) })) === '' && !!at('HALL-7'), at('HALL-7'));
const stock = 'Inputs outside the reported failures keep their current results';
for (const id of ['STOCK-1', 'STOCK-2', 'STOCK-3']) want('a stock sentence joins nothing', add(cell(id, { contract: contract(id, stock) })) === '' && !!at(id), id);
const piece = add(cell('PIECE', { body: undefined, origin: by('fleet-rest') }));
want('what is left of a goal is a step of its cell now, so such a piece is asked like every other', piece !== '' && !at('PIECE'), [piece, at('PIECE')]);
console.log(failures.join('\u2028'));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MACHINE-CELL-SAYS-ITS-FAULT',
  title: 'A cell made by a machine names its fault and its good end, or it is refused and counted; a sensitive one becomes a card',
  async run(ctx) {
    const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    const said = (r.stdout ?? '').trim();
    ctx.recorder.event('machine-cells', { status: r.status, said });
    if (r.status !== 0) return { ok: false, reason: 'the run stopped', diff: `${r.stderr ?? ''}`.slice(-1500) };
    return said ? { ok: false, reason: said.split('\u2028')[0]!, diff: said } : { ok: true };
  },
}];
