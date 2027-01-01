// 12-31: the board turned machines' cells away and nobody knew, because the writers swallow the error or note it where nobody looks. The door counts them now.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { addItem, addItems, listChecklist } from './src/release-loop/checklist.ts';
import { recordBrowserRecipeFriction } from './src/browser-shared/browser-recipe-friction.ts';
import { projectRecipeFriction } from './src/release-loop/recipe-friction-board.ts';
import { runOpsHeal } from './src/ops/heal-cli.ts';
import { boardVersion as rawBoardVersion } from './src/release-loop/board-version.ts';
import { machineRefusals } from './src/release-loop/feature-store.ts';
import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const failures = [], V = '9.9.8', root = process.argv[1];
setElanousConfigDir(root, 'programmatic');
process.env.ELANOUS_TRACK = 'OP';
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': observed ' + JSON.stringify(seen)); };
const proof = ref => ({ kind: 'sim', ref: 'supervisors/' + ref, status: 'new' });
const contract = id => ({ contract: 'goal-contract@1', goal: id, sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'the ' + id.toLowerCase() + ' lamp is on', security4: 'none', proof: proof(id) }],
  edges: [{ id: 'E1', case: 'the ' + id.toLowerCase() + ' lamp stays on after a restart', expect: 'pinned', proof: proof(id) }], universe: [{ id: 'U1', universe: 'test', event: 'the ' + id.toLowerCase() + ' switch is pressed', proof: proof(id) }] });
const cell = (id, more = {}) => ({ id, title: 'the lamp of ' + id, body: 'The lamp was off at 03:10 on server four: «no current»', doneCriterion: 'the lamp is on after a restart', dispatchKind: 'code', contract: contract(id), origin: { by: 'generator', generator: 'watcher', purpose: 'work' }, ...more });
const add = (input, v = V) => { try { addItem(v, input); return ''; } catch (error) { return String(error?.message ?? error); } };
const at = id => listChecklist(V).items.find(i => i.id === id);
const book = () => machineRefusals('2000-01-01'), of = id => book().find(r => r.id === id);

// a writer that swallows the error, whatever the door has against the cell
const waits = add(cell('WAITS', { predecessors: ['NOT-THERE'] }));
want('an unknown predecessor is counted with the reason', /NOT-THERE/.test(waits) && of('WAITS')?.maker === 'watcher' && of('WAITS').why.includes('NOT-THERE') && !at('WAITS'), [waits, book()]);
add(cell('WAITS', { predecessors: ['NOT-THERE'] }));
want('offered twice it is one line with two times', book().length === 1 && of('WAITS').times === 2, book());
const broken = add(cell('BROKEN', { contract: { contract: 'goal-contract@1', core: 'nothing' } }));
want('a promise that cannot be read is counted', !!broken && !!of('BROKEN') && !at('BROKEN'), [broken, book()]);

// a list falls as a whole: the good row beside the bad one is lost too, and says so
const list = addItems(V, [cell('BESIDE'), cell('BAD', { predecessors: ['NOT-THERE'] })]);
want('a refused list counts every row', list.errors.length === 1 && !at('BESIDE') && !!of('BAD') && /row 2/.test(of('BESIDE')?.why ?? ''), [list.errors, book()]);
const n = book().length;
addItems(V, [cell('DRY', { predecessors: ['NOT-THERE'] })], { dryRun: true });
want('a dry run counts nothing', book().length === n, book());

// no refusal: the failure has its cell
want('a good cell', add(cell('GOOD')) === '' && !!at('GOOD'), at('GOOD'));
want('a cell that stands already', add(cell('GOOD')) !== '' && add(cell('GOOD'), '9.9.9') !== '' && !of('GOOD'), book());
want('a person is not counted', add(cell('BY-HAND', { predecessors: ['NOT-THERE'], origin: { by: 'hand', via: 'cli' } })) !== '' && !of('BY-HAND'), book());

// two writers whose cells never came: one swallowed the error, one said it only to the terminal
recordBrowserRecipeFriction(root, 'run-1', 'order lunch', 'failed');
const made = projectRecipeFriction(root, V);
want('a stopped browser recipe has its cell', made.failed === 0 && listChecklist(V).items.some(i => i.id.startsWith('BROWSER-REPAIR-')), [made, book().slice(0, 3)]);

const cards = join(root, 'seat-state', 'OPS', 'tb'); mkdirSync(cards, { recursive: true, mode: 0o700 });
writeFileSync(join(cards, 'lamp-off.yaml'), 'signal: lamp-off\nowner: OP\ndiagnose:\n  - { action: host.load.read }\nrepair:\n  - { action: hitl.request, risk: hitl }\nverify:\n  - { action: host.load.read }\nescalate: { after: 1, message: the lamp is off again }\n');
const log = console.log, err = console.error, heard = []; console.log = console.error = line => heard.push(String(line));
try { for (let n = 0; n < 3; n++) await runOpsHeal('lamp-off'); } finally { console.log = log; console.error = err; }
want('a repair card that did not help three times has its cell', listChecklist(rawBoardVersion()).items.some(i => i.id === 'HEAL-CARD-IMPROVE-LAMP-OFF'), [heard.at(-1), book().slice(0, 2)]);

// the book of the refusals is what fails: the writer still hears the first reason
const db = new Database(join(root, 'release', 'features.sqlite'));
db.run("CREATE TRIGGER book_closed BEFORE INSERT ON machine_refusals BEGIN SELECT RAISE(ABORT, 'the book is closed'); END"); db.close();
const said = add(cell('NO-BOOK', { predecessors: ['NOT-THERE'] }));
want('the first reason goes on to the writer', /NOT-THERE/.test(said) && !/closed/.test(said), said);
console.log(failures.join('\u2028'));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-REFUSED-CELL-IS-COUNTED',
  title: 'Every cell of a machine that the board turns away is counted under its writer with the reason',
  async run(ctx) {
    const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    const said = (r.stdout ?? '').trim();
    ctx.recorder.event('refused-cells', { status: r.status, said });
    if (r.status !== 0) return { ok: false, reason: 'the run stopped', diff: `${r.stderr ?? ''}`.slice(-1500) };
    return said ? { ok: false, reason: said.split('\u2028')[0]!, diff: said } : { ok: true };
  },
}];
