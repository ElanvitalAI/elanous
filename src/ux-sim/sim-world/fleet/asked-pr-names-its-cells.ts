// ASKED-PR-NAMES-ITS-CELLS. S: a goal asked by hand gives the board cells it is about (--measures). C: on 12-26 HQ opened its pull requests with the
// first line of the goal where the cell belongs, so none was bound to a cell, and the train refused the ones that changed scenes only.
// Real: the ask door, the ledger, the ship ticket, HQ's fetch and push between git repositories, the reader that binds a pull request to its
// cells and the proof rule of the train. Synthetic: the body's commit, the ssh hop and GitHub's answer.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveShipToHq, readLedger, sendShipHere, takeShipTicketsFromLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { measuresOn } from '../../../kit/fleet-conductor/measures.js';
import { prCellBinding } from '../../../land-graph/cell-link.js';
import { proofAsks } from '../../../land-graph/train/proof-only.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './asked-goal-terms.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const SCENE = 'src/ux-sim/sim-world/fleet/one.ts', PRODUCT = 'src/kit/one.ts';
/** Two cells for each goal: the door refuses a cell that another goal already measures. */
const cellsOf = (name: string): string[] => [`${name}-ONE-CELL`, `${name}-TWO-CELL`];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASKED-PR-NAMES-ITS-CELLS', title: 'The pull request of an asked goal names the cells it was asked for, and says «tests only» when it asked for scenes and its commit holds only scenes',
  async run(ctx) {
    const root = ctx.universeRoot, origin = join(root, 'origin.git'), hq = join(root, 'hq'), host = join(root, 'host'), hop = join(root, 'hop');
    mkdirSync(root, { recursive: true }); git(root, 'init', '-q', '--bare', '-b', 'main', origin); git(root, 'clone', '-q', origin, host); git(host, 'checkout', '-q', '-B', 'main');
    const put = (file: string, text: string) => { mkdirSync(dirname(join(host, file)), { recursive: true }); writeFileSync(join(host, file), text); git(host, 'add', '-A'); };
    put('README.md', 'base\n'); git(host, 'commit', '-qm', 'base'); git(host, 'push', '-q', 'origin', 'main'); git(root, 'clone', '-q', origin, hq);
    writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
    const w = await world(join(root, 'world')), policy = w.deps(0).policy, opened: string[] = [];
    const gh = (args: readonly string[]) => {
      if (args[1] === 'create') opened.push(args[args.indexOf('--body') + 1]!);
      return { ok: true, status: 0, stdout: Buffer.from(args[1] === 'create' ? `https://github.com/example/repo/pull/${opened.length + 6}` : '[]'), stderr: Buffer.from('') };
    };
    const ship = async (name: string, heading: string, files: string[], measured = true) => {
      const CELLS = cellsOf(name);
      const run = await w.ask(name, measured ? { measures: measuresOn(CELLS, 'sim', CELLS.map(id => ({ id, status: 'yellow' }))) } : {}, heading), branch = `capsule/${name}`;
      if (!w.goal(run)) throw Error(`the ask door answered: ${JSON.stringify(run)}`);
      git(host, 'checkout', '-q', '-B', branch, 'main'); for (const f of files) put(f, `${name}\n`); git(host, 'commit', '-qm', name);
      const deps = { ...w.deps(3), ports: { shipToHq: (input: Parameters<NonNullable<ConductorPorts['shipToHq']>>[0]) =>
        liveShipToHq(input, { ...policy, placement: { ...policy.placement, remoteRepo: host }, ship: { ...policy.ship, cwd: hq, gitSsh: hop } }, hq, gh as never) } } as unknown as ConductorDeps;
      const l = readLedger(deps), g = l.goals[w.goal(run).id]!; g.status = 'ship'; g.host = 'one'; g.ship = { host: 'one', branch, tries: 0, at: g.at } as GoalRow['ship'];
      const sent = await sendShipHere(deps, takeShipTicketsFromLedger(deps, l).find(j => j.goalId === g.id)!), body = opened.at(-1) ?? '';
      const bound = CELLS.filter(id => JSON.stringify(prCellBinding({ title: '', body }, CELLS.map(x => ({ id: x })) as never)).includes(id));
      return { sent: sent.ok ? 'open' : sent.detail, bound, scenesOnly: proofAsks({ body, names: CELLS, cells: CELLS.map(id => ({ id, kind: 'code', owner: null })), exemptKinds: [], exemptIds: /^NONE$/ }) === null };
    };
    // A goal says on a line of its own that it asks for scenes only, and its heading names the scene: that sentence is what the pull request says (#65171). Without a heading there is no pull request.
    const got = {
      scenes: await ship('SCENES', '# The scene fleet/ONE looks at what it promises\n\nAsks for: scenes only', [SCENE]),
      product: await ship('MIXED', '# The scene fleet/ONE looks at what it promises\n\nAsks for: scenes only', [SCENE, PRODUCT]),
      repair: await ship('REPAIR', '# The faults a review named are gone', [SCENE]),
      plain: await ship('PLAIN', 'Implement PLAIN', [SCENE], false),
    };
    ctx.recorder.event('asked-pr', got);
    const want = { scenes: { sent: 'open', bound: cellsOf('SCENES'), scenesOnly: true }, product: { sent: 'open', bound: cellsOf('MIXED'), scenesOnly: false }, repair: { sent: 'open', bound: cellsOf('REPAIR'), scenesOnly: false }, plain: { sent: 'Goal heading is missing; pull request creation refused.', bound: [], scenesOnly: false } };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : simWorldFailure(JSON.stringify({ got, want }));
  },
}];
