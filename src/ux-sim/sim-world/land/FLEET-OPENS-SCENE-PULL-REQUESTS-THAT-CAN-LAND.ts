import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveShipToHq, readLedger, sendShipHere, takeShipTicketsFromLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { measuresOn } from '../../../kit/fleet-conductor/measures.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';
import { world } from '../fleet/asked-goal-terms.js';
import { simWorldScenarios as repair } from './PROOF-ONLY-ENDS-IN-ONE-REPAIR.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const id = 'FLEET-OPENS-SCENE-PULL-REQUESTS-THAT-CAN-LAND';
const reason = 'The opened scene-only pull request does not name the cell and what its scene proves';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Scene-only pull requests tell the truth and a proof-only refusal receives one repair', async run(ctx) {
  try {
    const repairResult = await repair[0]!.run(ctx);
    if (!repairResult.ok) return repairResult;
    const root = join(ctx.universeRoot, 'ship'), origin = join(root, 'origin.git'), host = join(root, 'host'), hq = join(root, 'hq'), hop = join(root, 'hop');
    mkdirSync(root, { recursive: true });
    git(root, 'init', '-q', '--bare', '-b', 'main', origin); git(root, 'clone', '-q', origin, host);
    const put = (file: string, text: string) => { mkdirSync(dirname(join(host, file)), { recursive: true }); writeFileSync(join(host, file), text); git(host, 'add', file); };
    put('README.md', 'base\n'); git(host, 'commit', '-qm', 'base'); git(host, 'push', '-q', 'origin', 'main'); git(root, 'clone', '-q', origin, hq);
    writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
    const w = await world(join(root, 'world')), policy = w.deps(0).policy, bodies: string[] = [];
    const gh = (args: readonly string[]) => {
      if (args[1] === 'create') bodies.push(args[args.indexOf('--body') + 1]!);
      return { ok: true, status: 0, stdout: Buffer.from(args[1] === 'create' ? `https://github.com/example/repo/pull/${bodies.length + 6}` : '[]'), stderr: Buffer.from('') };
    };
    async function ship(name: string, heading: string) {
      const cell = `${name}-CELL`, run = await w.ask(name, { measures: measuresOn([cell], 'sim', [{ id: cell, status: 'yellow' }]) }, `# ${heading}\n칸: ${cell}`);
      if (!w.goal(run)) throw new Error(`ask refused: ${run}`);
      const branch = `capsule/${name}`; git(host, 'checkout', '-q', '-B', branch, 'main');
      put(`src/ux-sim/sim-world/land/${name}.ts`, `${name}\n`); git(host, 'commit', '-qm', name);
      const deps = { ...w.deps(3), ports: { shipToHq: (input: Parameters<NonNullable<ConductorPorts['shipToHq']>>[0]) => liveShipToHq(input, { ...policy, placement: { ...policy.placement, remoteRepo: host }, ship: { ...policy.ship, cwd: hq, gitSsh: hop } }, hq, gh as never) } } as unknown as ConductorDeps;
      const ledger = readLedger(deps), goal = ledger.goals[w.goal(run).id]!; goal.status = 'ship'; goal.host = 'one'; goal.ship = { host: 'one', branch, tries: 0, at: goal.at } as GoalRow['ship'];
      const result = await sendShipHere(deps, takeShipTicketsFromLedger(deps, ledger).find(ticket => ticket.goalId === goal.id)!);
      if (!result.ok) throw new Error(`ship failed: ${result.detail}`);
      const body = bodies.at(-1); if (body === undefined) throw new Error('pull request body was not read');
      const lines = body.split(/\r?\n/u).filter(line => line.startsWith('Changes: tests only —'));
      const refusal = proofOnly([{ path: `src/ux-sim/sim-world/land/${name}.ts`, removed: '' }], { kinds: [{ name: 'tests', paths: [/^src\/ux-sim\/sim-world\//] }] as never, extra: /^src\/ux-sim\/sim-world\//, exemptKinds: [], exemptIds: /^$/, body, names: [cell], cells: [{ id: cell, kind: 'code', owner: 'TC' }] });
      return { lines, refusal };
    }
    const scene = await ship('SCENE', 'The scene land/EXAMPLE looks at the flow.\nAsks for: scenes only');
    const proof = await ship('PROOF', 'Author the proof scene land/PROOF that checks the result.\nAsks for: scenes only');
    const product = await ship('PRODUCT', 'Implement the product and add a scene.');
    const mixed = await ship('MIXED', 'Asks for: scenes only\nAlso repair the product.');
    ctx.recorder.event('fleet-scene-pr', { scene, proof, product, mixed, repair: 'one repair through goal flow' });
    const expected = ['Changes: tests only — SCENE-CELL: The scene land/EXAMPLE looks at the flow.'];
    const expectedProof = ['Changes: tests only — PROOF-CELL: Author the proof scene land/PROOF that checks the result.'];
    if (scene.refusal !== null || proof.refusal !== null || product.lines.length !== 0 || !product.refusal || mixed.lines.length !== 0 || !mixed.refusal) return simWorldFailure(JSON.stringify({ scene, proof, product, mixed }), 'Landing did not judge the pull request body');
    if (JSON.stringify(scene.lines) !== JSON.stringify(expected) || JSON.stringify(proof.lines) !== JSON.stringify(expectedProof)) return simWorldFailure(JSON.stringify({ got: scene.lines, expected, proofGot: proof.lines, expectedProof }), reason);
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e)); }
} }];
