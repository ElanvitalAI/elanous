// ONE-UNREADABLE-SCENE-STOPS-ONLY-ITS-CELL: on 12-30 at 19:09 a pack landed whose file name had one wrong capital letter. The look at the yellow cells ended with
// the error of that scene, and nothing was prepared for any cell until the next morning. A scene that cannot be read is the matter of its own cell.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { proofView, readNeeds } from '../../../kit/grid/green-needs.js';
import { preparedOutcome, runGreenPrepare, type PrepareCell, type PreparePorts } from '../../../kit/grid/green-prepare.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';
import { liveHq } from './live-round.js';

const run: SimWorldScenario['run'] = async ctx => {
  const root = join(ctx.universeRoot, 'unreadable-scene'), repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]): string => { const r = spawnSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const put = (path: string, text: string): void => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  const cells = ['LAMP-A', 'LAMP-B', 'LAMP-C'], file = (name: string): string => `src/ux-sim/sim-world/supervisors/${name}.ts`;
  git('init', '-q', '-b', 'main'); put('README.txt', 'before\n'); git('add', '.'); git('commit', '-qm', 'before');
  cells.forEach((cell, i) => {
    put(file(cell.toLowerCase()), `export const ${cell.replace('-', '')} = ${i};\n`);
    put(`src/ux-sim/worlds/packs/supervisors/${cell}.yaml`, `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${cell}\n    module: ${file(cell === 'LAMP-B' ? 'lamp-B' : cell.toLowerCase())}\n`);
    git('add', '.'); git('commit', '-qm', `The scene of ${cell} (#${110 + i})`);
  });
  const main = git('rev-parse', 'HEAD');
  const words: Record<string, readonly [string, string, string]> = { 'LAMP-A': ['The kitchen lamp burns when somebody opens the door', 'The door is opened twice in one second', 'The door opens at night'],
    'LAMP-B': ['The stairs stay lit for one minute after the last step', 'A cat walks up the stairs', 'Somebody goes down to the cellar'], 'LAMP-C': ['The garden light goes out at sunrise', 'The sun rises behind thick clouds', 'The clock reaches the hour of sunrise'] };
  const contract = (cell: string): GoalContract => { const proof = { kind: 'sim', ref: `supervisors/${cell}`, status: 'exists' } as const; return { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: words[cell]![0], security4: 'none', proof }], edges: [{ id: 'E1', case: words[cell]![1], expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: words[cell]![2], proof }] } as unknown as GoalContract; };
  const board = cells.map((id, i) => ({ id, title: id, status: 'yellow', evidence: `PR merged #${110 + i}`, contract: contract(id) })) as unknown as Parameters<typeof readNeeds>[0]['board'];
  let seen: ReturnType<typeof readNeeds>;
  try { seen = readNeeds({ board, view: proofView({ board, repo, main, stampRoot: root }), organ: () => '', aside: {}, live: [], repo, main } as Parameters<typeof readNeeds>[0]); }
  catch (error) { return { ok: false, diff: `one scene ended the look at every cell: ${error instanceof Error ? error.message : String(error)}` }; }
  const said = seen.map(c => `${c.cell} ${c.need}`).join(', '), failures: string[] = [];
  if (said !== 'LAMP-A measure, LAMP-B trace, LAMP-C measure') failures.push(`the next step of each cell: expected LAMP-A measure, LAMP-B trace, LAMP-C measure, observed ${seen.map(c => `${c.cell} ${c.need} (${c.why})`).join(', ')}`);
  if (!/cannot be read on main: .*lamp-B\.ts/u.test(seen[1]?.why ?? '')) failures.push(`the cause names the file: expected lamp-B.ts, observed ${seen[1]?.why}`);
  // The look says how many it left out, and what still waits.
  const ports = (cells: () => readonly PrepareCell[], start = (): void => {}): PreparePorts => ({ now: () => 1_000, cells, elsewhere: () => [], does: ['trace'], others: ['measure'], start, said: () => 'runs' });
  const policy = { places: 1, cells: 10, turns: 3, bundleMs: 1_000_000, resultMs: 1_000_000 }, want = (label: string, expected: string, observed: string): void => { if (expected !== observed) failures.push(`${label}: expected ${expected}, observed ${observed}`); };
  const works = await runGreenPrepare(join(root, 'works'), ports(() => seen), policy);
  want('a round that prepares counts what it could not read', '1 running, 0 waiting, 1 unread, ok', `${works.running} running, ${works.waiting} waiting, ${works.unread} unread, ${preparedOutcome(works, false)}`);
  const shut = await runGreenPrepare(join(root, 'shut'), ports(() => seen), { ...policy, places: 0, shut: 'HQ is loaded' });
  want('a door that is shut on purpose waits', '0 running, 1 waiting, waits', `${shut.running} running, ${shut.waiting} waiting, ${preparedOutcome(shut, true)}`);
  const broken = await runGreenPrepare(join(root, 'broken'), ports(() => seen, () => { throw new Error('no body starts'); }), policy);
  want('no body started and a cell waits', '0 running, 1 waiting, error', `${broken.running} running, ${broken.waiting} waiting, ${preparedOutcome(broken, false)}`);
  // The whole round of HQ: preparing that ends with an error is no «ok», and the measuring beside it goes on.
  const desk = liveHq(root, 'hq', { a: 'red' }, ['a']), fault = await desk.round({ prepare: () => { throw new Error('the look ended'); } }), good = await desk.round();
  want('the round says the fault', 'error: no cell is prepared: the look ended', `${fault.outcome}: ${String(fault.error)}`);
  want('a round without a fault', 'ok', good.outcome);
  return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'ONE-UNREADABLE-SCENE-STOPS-ONLY-ITS-CELL', title: 'A scene that cannot be read on main stops only its own cell', run }];
