// A landed change whose text carries the title of its cell and not its id left the cell without its change, and a cell without a change is never
// measured: 1,044 built cells stood so on 1 January 2027. The scene a cell names as its proof, and brought by exactly one change, says whose work it is.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pipelineCellsByPr, readSweepRows, sweepMainCellLinks, type SweepDeps } from '../../../land-graph/main-cell-link.js';
import { gitIn, landedWithScenes, scenesBrought } from '../../../land-graph/landed-scenes.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cell = (id: string, ...scenes: string[]): ChecklistItem => ({ id, title: `The work of ${id}`, status: 'yellow', owner: 'TC', evidence: '', updatedAt: '2026-12-25T00:00:00Z', updatedBy: 'OP',
  contract: { schema: 'goal-contract@1', core: scenes.map((ref, n) => ({ id: `C${n + 1}`, claim: 'works', security4: 'none', proof: { kind: 'sim', ref, status: 'new' } })), edges: [], universe: [] } }) as unknown as ChecklistItem;
const items = [cell('OWN-ONE', 'land/OWN-ONE'), cell('SHARED-LEFT', 'land/SHARED'), cell('SHARED-RIGHT', 'land/SHARED'), cell('ONLY-SCENE', 'land/ONLY-SCENE'),
  cell('HALF-BUILT', 'land/HALF-HERE', 'land/HALF-LATER'), cell('NAMED-ELSEWHERE', 'land/NAMED'), cell('OTHER-CELL', 'land/OTHER'), cell('OLD-SCENE', 'land/OLD'),
  cell('ASKED-LATER', 'land/ASKED-LATER'), cell('NOT-DATED', 'land/NOT-DATED'), cell('ELSEWHERE-SCENE', 'land/ELSEWHERE')];
// A cell that was written down after the change landed asks for something the change did not build.
const madeAt = (id: string): string | undefined => (id === 'NOT-DATED' ? undefined : id === 'ASKED-LATER' ? '2999-01-01T00:00:00Z' : '2000-01-01T00:00:00Z');

const run: SimWorldScenario['run'] = async ctx => {
  const repo = join(ctx.universeRoot, 'repo');
  const git = (...args: string[]): string => {
    const r = spawnSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@sim.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', timeout: 30_000 }); // wait-reason: one local git call
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const pack = (...ids: string[]): string => `schema: 1\nworld: land\nscenarios:\n${ids.map(id => `  - { id: ${id}, module: src/ux-sim/sim-world/land/${id}.ts }`).join('\n')}\n`;
  const land = (number: number, text: string, files: Record<string, string>): void => {
    for (const [file, content] of Object.entries(files)) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), content); }
    git('add', '-A'); git('commit', '-q', '-m', `${text.split('\n')[0]} (#${number})`, '-m', text.split('\n').slice(1).join('\n') || '-');
  };
  const packs = 'src/ux-sim/worlds/packs/land';
  mkdirSync(repo, { recursive: true }); git('init', '-q', '-b', 'main');
  land(1, 'The beginning', { [`${packs}/old.yaml`]: pack('OLD') });
  land(2, '# A title without the id\nCell: # A title without the id', { [`${packs}/own.yaml`]: pack('OWN-ONE'), 'src/own.ts': '1' });
  land(3, 'Two cells name this scene', { [`${packs}/shared.yaml`]: pack('SHARED'), 'src/shared.ts': '1' });
  land(4, 'Only the scene came', { [`${packs}/only.yaml`]: pack('ONLY-SCENE'), 'src/ux-sim/sim-world/land/ONLY-SCENE.ts': '1', 'src/only.test.ts': '1' });
  land(5, 'One of two scenes came', { [`${packs}/half.yaml`]: pack('HALF-HERE'), 'src/half.ts': '1' });
  land(6, 'The work of somebody else\nCell: OTHER-CELL', { [`${packs}/named.yaml`]: pack('NAMED'), 'src/named.ts': '1' });
  land(7, 'An old pack gets one more line', { [`${packs}/old.yaml`]: pack('OLD', 'SOMETHING-NEW'), 'src/old.ts': '1' });
  land(8, 'A change before its follow-up was asked for', { [`${packs}/later.yaml`]: pack('ASKED-LATER'), 'src/later.ts': '1' });
  land(9, 'A cell without a date', { [`${packs}/dated.yaml`]: pack('NOT-DATED'), 'src/dated.ts': '1' });
  land(10, 'The work of a cell that stands on another board\nCell: GONE-TO-ANOTHER-BOARD', { [`${packs}/gone.yaml`]: pack('ELSEWHERE'), 'src/gone.ts': '1' });
  const read = gitIn(repo), landed = landedWithScenes(read, '2000-01-01T00:00:00Z', 'main');
  if (landed.map(p => p.number).join() !== '1,2,3,4,5,6,7,8,9,10') return simWorldFailure(`the history names every change that touched a pack: observed ${landed.map(p => p.number).join()}`);
  const last = scenesBrought(read, git('rev-parse', 'HEAD~3'), [`${packs}/old.yaml`, 'src/old.ts']);
  if (last?.join() !== 'land/SOMETHING-NEW') return simWorldFailure(`a scene that stood in the pack before is not brought again: observed ${JSON.stringify(last)}`);
  if (scenesBrought(read, 'f'.repeat(40), [`${packs}/own.yaml`]) !== null) return simWorldFailure('a commit that cannot be read says nothing about scenes');

  const sweep = async (name: string, more: Partial<SweepDeps>): Promise<{ attached: string[]; rows: string[]; board: ChecklistItem[] }> => {
    const attached: string[] = [], board = items.map(i => ({ ...i })), stateRoot = join(ctx.universeRoot, name);
    const report = await sweepMainCellLinks({ now: () => new Date(), stateRoot, since: '2000-01-01T00:00:00Z', checklist: () => ({ version: '9.9.9', items: board }), listMerged: () => landed,
      attach: (_v, id, pr) => { attached.push(`${id} #${pr}`); board.find(i => i.id === id)!.evidence = `#${pr}`; }, madeAt, doneWhen: () => null, post() {}, ...more });
    if (report.error) throw new Error(report.error);
    return { attached, rows: readSweepRows(stateRoot).map(r => `${r.pr} ${r.action} ${r.cells.join()}${r.basis ? `:${r.basis}` : ''}`), board };
  };
  const all = await sweep('all', {});
  if (JSON.stringify(all.attached) !== JSON.stringify(['OWN-ONE #2', 'OTHER-CELL #6'])) return simWorldFailure(`only the change that brought the cell's own scene and its product is written on it: observed ${JSON.stringify(all.attached)}`);
  if (!all.rows.includes('2 attach OWN-ONE:scene')) return simWorldFailure(`the row says that the scene named the cell: observed ${JSON.stringify(all.rows)}`);
  if (all.board.some(i => i.status !== 'yellow')) return simWorldFailure('a link turns no cell green');
  const unread = await sweep('unread', { listMerged: () => [{ ...landed[1]!, scenes: null }] });
  if (unread.attached.length || unread.rows[0] !== '2 attach-failed ') return simWorldFailure(`scenes that could not be read leave the change to be looked at again: observed ${JSON.stringify(unread.rows)}`);
  // The late links: only those by scene, no more than asked for, and nothing else of the window is written.
  const many = Array.from({ length: 3 }, (_, n) => ({ ...landed[1]!, number: 100 + n, scenes: [`land/LATE-${n}`] }));
  const late = many.map((_, n) => cell(`LATE-${n}`, `land/LATE-${n}`)), wrote: string[] = [];
  const back = (stateRoot: string) => sweepMainCellLinks({ now: () => new Date(), stateRoot, since: '2000-01-01T00:00:00Z', byScene: 2, listMerged: () => [landed[5]!, landed[3]!, ...many],
    checklist: () => ({ version: '9.9.9', items: [...items, ...late] }), attach: (_v, id, pr) => { wrote.push(`${id} #${pr}`); late.find(i => i.id === id)!.evidence = `#${pr}`; }, madeAt, doneWhen: () => null, post: (_t, body) => { wrote.push(body); } });
  const home = join(ctx.universeRoot, 'late');
  await back(home);
  if (JSON.stringify(wrote) !== JSON.stringify(['LATE-0 #100', 'LATE-1 #101'])) return simWorldFailure(`the late links stop at the number asked for and write nothing else: observed ${JSON.stringify(wrote)}`);
  await back(home);
  if (wrote.slice(2).join() !== 'LATE-2 #102') return simWorldFailure(`the next round goes on where the first ended: observed ${JSON.stringify(wrote)}`);
  // A number that a hand wrote on a cell binds nothing; the late link of that cell does, and writes the number no second time.
  const hand = { ...cell('BY-HAND', 'land/BY-HAND'), evidence: '#200' }, other = cell('NOT-ASKED', 'land/NOT-ASKED'), second: string[] = [], handHome = join(ctx.universeRoot, 'hand');
  for (let round = 0; round < 2; round++) await sweepMainCellLinks({ now: () => new Date(), stateRoot: handHome, since: '2000-01-01T00:00:00Z', byScene: 9, only: ['BY-HAND'], checklist: () => ({ version: '9.9.9', items: [hand, other] }),
    listMerged: () => [{ ...landed[1]!, number: 200, scenes: ['land/BY-HAND'] }, { ...landed[1]!, number: 201, scenes: ['land/NOT-ASKED'] }], attach: (_v, id, pr) => { second.push(`${id} #${pr}`); }, madeAt, doneWhen: () => null, post() {} });
  const links = readSweepRows(handHome);
  if (second.length || links.length !== 1 || pipelineCellsByPr(links).get(200)?.join() !== 'BY-HAND') return simWorldFailure(`a cell with a number by hand gets its link once, and only the cells asked for: observed ${JSON.stringify({ second, links })}`);
  const ledger = readFileSync(join(home, 'land-graph', 'cell-link.jsonl'), 'utf8').trim().split('\n').length;
  return ledger === 3 ? { ok: true } : simWorldFailure(`one row for each late link: observed ${ledger}`);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'A-LANDED-SCENE-FINDS-ITS-CELL', title: 'A landed change whose text names no cell is written on the cell whose scene it brought', run },
];
