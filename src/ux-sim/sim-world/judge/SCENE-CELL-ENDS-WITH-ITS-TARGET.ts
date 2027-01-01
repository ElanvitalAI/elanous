// SCENE-CELL-ENDS-WITH-ITS-TARGET (DIRECTOR 12-31): «write a scene for X» is a work order. No scene can show it, so 821 such cells stood open.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { recordCellProofs } from './src/kit/cell-proof/door.ts';
import { readProofRecords, speakingProofs } from './src/kit/cell-proof/index.ts';
import { proveAsk, proveCell } from './src/kit/cell-proof/prove.ts';
import { addItem, listChecklist, setItem } from './src/release-loop/checklist.ts';
import { closeTargetCells } from './src/release-loop/target-cells.ts';
const root = process.argv[1], repo = join(root, 'repo'), V = '9.9.9', failures = [];
const want = (what, yes, seen) => { if (!yes) failures.push(what + ': expected true, observed ' + JSON.stringify(seen)); };
mkdirSync(repo, { recursive: true }); setElanousConfigDir(root);
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }).trim();
const put = (path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
const land = subject => { git('add', '.'); git('commit', '-qm', subject); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD')); return git('rev-parse', 'HEAD'); };
const names = ['KEEP-A', 'KEEP-B', 'KEEP-C', 'KEEP-D', 'KEEP-E'], file = n => 'src/ux-sim/sim-world/supervisors/' + n.toLowerCase() + '.ts', product = n => 'src/kit/' + n.toLowerCase() + '.ts';
git('init', '-q', '-b', 'main');
for (const n of names) put(product(n), 'loses\n'); land('before');
names.forEach((n, i) => { put(product(n), 'keeps\n'); put(file(n), "if (kept !== 1) throw new Error('C1 one item is kept');\n"); put('src/ux-sim/worlds/packs/supervisors/' + n + '.yaml', 'schema: 1\nworld: supervisors\nscenarios:\n  - id: ' + n + '\n    module: ' + file(n) + '\n'); land('One item is kept (#' + (110 + i) + ')'); });
const contract = (n, claim) => { const proof = { kind: 'sim', ref: 'supervisors/' + n, status: 'new' }; return { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim, security4: 'none', proof }], edges: [{ id: 'E1', case: 'A second item of ' + n + ' is kept too', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'Two items of ' + n + ' arrive', proof: { ...proof, kind: 'synthetic', ref: 'eln sim run supervisors/' + n } }] }; };
const claims = { 'KEEP-E': 'The payment of a customer is kept' }, at = id => listChecklist(V).items.find(c => c.id === id);
for (const [i, n] of names.entries()) addItem(V, { id: n, title: n, doneCriterion: claims[n] ?? 'One item of ' + n + ' is kept', contract: contract(n, claims[n] ?? 'One item of ' + n + ' is kept') }), setItem(V, n, { evidence: 'PR merged #' + (110 + i) }, 'test');
const author = (hex, target, scene = 'supervisors/' + target) => { const id = 'SCENE-AUTHOR-' + hex.repeat(8); addItem(V, { id, title: 'Author ' + scene + ' for ' + target, doneCriterion: 'Prove ' + target + ' at the real entry', source: 'judge-scene-author ' + target + ' ' + scene, contract: contract('GOAL-' + id + '-PROOF', 'Prove ' + target + ' at the real entry ' + hex) }); return id; };
const looks = 'SCENE-LOOKS-KEEP-A'; addItem(V, { id: looks, title: 'The scene of KEEP-A looks at the whole promise', doneCriterion: 'The scene looks at every core row', source: 'green-verify@1 · test', contract: contract('KEEP-A', 'The scene looks at every core row of KEEP-A') }); setItem(V, looks, { evidence: 'an earlier line' }, 'test');
const cells = { a: author('A1', 'KEEP-A'), b: author('B1', 'KEEP-B'), c: author('C1', 'KEEP-C'), d: author('D1', 'KEEP-D'), e: author('E1', 'KEEP-E'), other: author('A2', 'KEEP-A', 'supervisors/KEEP-B'), lost: author('F1', 'KEEP-Z') };
const plain = 'SCENE-LOOKS-KEEP-B'; addItem(V, { id: plain, title: 'A person wrote this one', doneCriterion: 'Somebody looks at KEEP-B', source: 'a person', contract: contract('KEEP-B', 'Somebody looks at KEEP-B') });

const door = lines => recordCellProofs(lines, { repo, root, now: () => new Date(), cell: at, openFindings: () => [], register: () => { throw new Error('no follow-up is needed'); }, onBoard: id => !!at(id) });
const scene = tree => { const n = scene.of; const keeps = execFileSync('cat', [join(tree, product(n))], { encoding: 'utf8' }).startsWith('keeps'); return { status: keeps ? 'green' : 'red', firstRedLine: keeps ? '' : 'C1 one item is kept: expected 1, observed 0', runId: 'r', numbers: {} }; };
const prove = n => { scene.of = n; const c = at(n), ask = proveAsk({ id: n, contract: c.contract }, V, [Number(c.evidence.split('#')[1])], repo, git('rev-parse', 'refs/remotes/origin/main'), ref => ref === 'supervisors/' + n ? file(n) : null); if (typeof ask === 'string') throw new Error(ask);
  let clock = 0; const said = door([proveCell(ask, { repo, run: scene, now: () => clock += 100, wallMs: 60_000, host: 'server' })]); if (!said[0].stored) throw new Error(JSON.stringify(said)); };
const read = (n, hole) => { const kept = speakingProofs(readProofRecords(root)).get(n), rows = ['C1', 'E1', 'U1'].map(row => ({ row, seen: true, line: 'if (kept !== 1) throw', hole: row === 'C1' ? hole : 'none', text: row === 'C1' && hole !== 'none' ? 'nothing looks at the second item' : '' }));
  const said = door([{ kind: 'reading', cell: n, contractHash: kept.contractHash, proofCommit: kept.commit, readers: ['one', 'two'].map(conversation => ({ brain: 'reader', conversation, rows, goal: { covers: 'whole', text: '' } })) }]); if (!said[0].stored) throw new Error(JSON.stringify(said)); };
const round = (over = {}) => new Map(closeTargetCells(V, { repo, main: git('rev-parse', 'refs/remotes/origin/main'), stateRoot: root, now: () => new Date('2026-12-31T03:00:00Z'), dryRun: false, ...over }).map(x => [x.cell, x]));

let said = round();
want('nothing is measured: nothing ends', [...said.values()].every(x => !x.closed) && said.get(cells.a).why.includes('never measured'), [...said.values()]);
for (const n of ['KEEP-A', 'KEEP-B', 'KEEP-C', 'KEEP-E']) prove(n);
read('KEEP-A', 'none'); read('KEEP-B', 'critical'); read('KEEP-E', 'none');
said = round({ dryRun: true });
want('a look alone writes nothing', said.get(cells.a).closed && at(cells.a).status === 'yellow', [said.get(cells.a), at(cells.a).status]);
said = round();
for (const id of [cells.a, looks]) want(id + ' ends as done, not green, and names its target', at(id).status === 'done' && at(id).evidence.includes('its target is well on main · KEEP-A · scene proof of #110') && at(id).evidence.includes('not a green cell'), at(id));
want('what stood in the cell before is kept', at(looks).evidence.startsWith('an earlier line\n'), at(looks).evidence);
const stays = (id, why, what) => want(what, at(id).status === 'yellow' && why.test(said.get(id)?.why ?? ''), [at(id).status, said.get(id)]);
stays(cells.b, /critical gap/, 'a target with a critical gap ends nothing');
stays(cells.c, /not read yet/, 'a target nobody read ends nothing');
stays(cells.d, /never measured/, 'a target that was never measured ends nothing');
stays(cells.e, /a person reads it/, 'the payment of a customer is for a person, though it is proven and read');
stays(cells.other, /by another scene/, 'the scene that was ordered is not the one that proves the target');
stays(cells.lost, /not on this board/, 'a target that is not there ends nothing');
want('a cell that no maker of ours made is not looked at', !said.has(plain) && at(plain).status === 'yellow', said.get(plain));
want('the targets themselves keep their colour', names.every(n => at(n).status === 'yellow'), names.map(n => at(n).status));
setItem(V, looks, { status: 'yellow' }, 'a person'); said = round(); stays(looks, /opened it again/, 'a cell that a person opened again stays open');
read('KEEP-C', 'none'); put(file('KEEP-C'), 'throw new Error("another scene");\n'); land('The scene of C changes (#120)'); said = round();
stays(cells.c, /scene changed/, 'a scene that changed since its reading ends nothing');
console.log(failures.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const said = r.status === 0 ? r.stdout.trim() : `the round stopped: ${r.stderr.replace(/\s+/gu, ' ').slice(-1500)}`;
  return said ? { ok: false, diff: said } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SCENE-CELL-ENDS-WITH-ITS-TARGET', title: 'A cell that orders the scene of another cell ends as done when that scene is green on main and read', run }];
