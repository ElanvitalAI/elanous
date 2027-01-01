import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { recordCellProofs } from '../../../kit/cell-proof/door.js';
import { cellProofRound, contractHash, readProofRecords } from '../../../kit/cell-proof/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { makePartListChunk, PART_LIST_PATH } from '../../../kit/grid/part-lists.js';
import { seePiece } from '../../../kit/grid/captain-live.js';
import { chunkOf } from '../fleet/grid-borrows.js';
import { runGreenPrepare, readPrepareBook, type PrepareCell } from '../../../kit/grid/green-prepare.js';
import { needOf } from '../../../kit/grid/green-needs.js';
import { greenState } from '../../../kit/grid/green-state.js';
import { simWorldScenarios as previous } from './undo-measures-run-by-themselves-rest-c0.js';
import { simWorldScenarios as stale } from '../judge/STALE-RECORD-IS-MEASURED-AGAIN.js';
import type { SimWorldScenario } from '../types.js';
export { simWorldDevices } from './build-sim-device.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNDO-MEASURES-RUN-BY-THEMSELVES-REST-E1',
  title: 'Running preparation waits and stale undo records count absent servers',
  devices: ['TWO-TIER-CLOCK-POLICY'],
  async run(ctx) {
    const cell: PrepareCell = { cell: 'CELL-A', promise: 'promise-a', organ: 'judge', need: 'rescene', why: 'refused', mark: 'mark-a' };
    const starts: string[] = [];
    const ports = { now: () => 1000, cells: () => [cell], elsewhere: () => [], does: ['rescene'] as const, others: [], start: (id: string) => { starts.push(id); }, said: () => 'runs' as const };
    const policy = { places: 2, cells: 1, turns: 2, bundleMs: 60000, resultMs: 60000 };
    const root = join(ctx.universeRoot, 'e1-prepare');
    await runGreenPrepare(root, ports, policy);
    const second = await runGreenPrepare(root, ports, policy);
    const book = readPrepareBook(root);
    if (starts.length !== 1 || second.running !== 1 || book.bundles.length !== 1 || book.bundles[0]?.cells.join(',') !== 'CELL-A') return { ok: false, diff: `running cell must wait without a second goal: ${JSON.stringify({ starts, second, book })}` };
    const list = makePartListChunk({ batch: 'list', captain: 'one', base: '0'.repeat(40), places: 1, cells: [{ cell: 'CELL-B', rows: [['C1', 'The door opens']] }], size: 1 });
    let world!: Awaited<ReturnType<typeof chunkOf>>;
    world = await chunkOf(ctx.universeRoot, 'retry-list', { pieces: 1, hosts: 2, want: 2, tries: 2, work: () => list.envelopes[0]!, see: (c, e, h, j, cuts) => seePiece(world.book.dir, world.repo(world.book.at), c, e, h, j, cuts), writes: (_e, n): Record<string, string> => n === 0 ? { 'missing-list.txt': 'no table' } : { [PART_LIST_PATH]: JSON.stringify({ cells: [{ cell: 'CELL-B', parts: [{ row: 'C1', part: 'opens', kind: 'promise', event: 'open', expect: 'opens' }] }] }) } });
    await world.run();
    const entries = (await import('node:fs')).readFileSync(join(world.book.dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { settled: string; seen?: { state: string }[]; place?: string });
    if (world.w.here.length !== 1 || world.w.bodies.length !== 1 || !entries.some(e => e.settled === 'again' && e.place === 'here') || !entries.some(e => e.settled === 'said' && e.seen?.[0]?.state === 'said' && e.place !== 'here')) return { ok: false, diff: `missing list must be retried once elsewhere and produce a readable list: ${JSON.stringify({ here: world.w.here, bodies: world.w.bodies, entries })}` };
    const sceneGap = greenState({ main: 'main', unavailable: [], cells: [{ id: 'CELL-C', status: 'yellow', organ: 'judge', guarded: false, copied: false, rows: [{ id: 'C1', scene: 'supervisors/C', onMain: true, prs: [], parts: [{ measured: true, proven: false, stale: false, greenWithout: true }] }] }] }, 1000);
    const sceneBranch = sceneGap.cells[0];
    if (sceneBranch?.branch !== 'fix-scene' || !sceneBranch.why.includes('scene stays green without the line')) return { ok: false, diff: `an unmeasuring scene must be routed to scene repair: ${JSON.stringify(sceneBranch)}` };
    const repo = join(ctx.universeRoot, 'scene-goal-repo'), state = join(ctx.universeRoot, 'scene-goal-state'); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }).trim();
    const put = (file: string, text: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
    git('init', '-q'); put('src/kit/door.ts', 'export const door = false;\n'); put('src/ux-sim/sim-world/supervisors/c.ts', 'export const scene = true;\n'); put('src/ux-sim/worlds/packs/supervisors/c.yaml', 'schema: 1\nworld: supervisors\nscenarios:\n  - id: C\n    module: src/ux-sim/sim-world/supervisors/c.ts\n'); git('add', '.'); git('commit', '-qm', 'before'); const parent = git('rev-parse', 'HEAD');
    put('src/kit/door.ts', 'export const door = true;\n'); git('add', '.'); git('commit', '-qm', 'Door (#1001)'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    const ref = 'supervisors/C', proof = { kind: 'sim', ref, status: 'exists' } as const;
    const contract: GoalContract = { contract: 'goal-contract@1', repairs_red: 'the door stayed shut on 12-24', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'The door opens', security4: 'none', proof }], edges: [] };
    const green = { scene: ref, green: true, crash: false, line: '', seconds: 1 };
    const answer = { kind: 'proof', v: 1, cell: 'CELL-C', version: '9.9.9', contractHash: contractHash(contract), pr: 1001, commit: main, parent, main, scenes: [ref], reverted: ['src/kit/door.ts'], kept: [], outcome: 'scene-does-not-measure', cause: 'stays green', with: [green], without: [green], onmain: [green], seconds: 1 };
    const registered: { id: string; title: string; doneCriterion?: string }[] = []; const board = { repo, root: state, now: () => new Date('2026-12-25T00:00:00Z'), cell: () => ({ id: 'CELL-C', contract }), register: (item: { id: string; title: string; doneCriterion?: string }) => { registered.push(item); }, onBoard: (id: string) => registered.some(item => item.id === id) };
    const stored = [recordCellProofs([answer], board), recordCellProofs([answer], board)], kept = readProofRecords(state).filter(r => r.kind === 'proof');
    if (stored.some(r => !r[0]?.stored) || registered.length || kept.length !== 2 || kept.some(r => r.outcome !== 'scene-does-not-measure')) return { ok: false, diff: `a dull proof is a stored line and no cell: ${JSON.stringify({ stored, registered, kept })}` };
    const need = needOf({ id: 'CELL-C', prs: [1001], landed: [1001], unbound: [], own: true, scenes: [ref], missing: [], state: cellProofRound(repo, main, () => state)('CELL-C', contract, [1001], () => true), product: true, live: false });
    if (need[0] !== 'fix-scene' || need[1] !== 'its scene stays green without the product change') return { ok: false, diff: `the grid must count the cell under the repair of its scene: ${JSON.stringify(need)}` };
    const refused: string[] = [];
    const broken = recordCellProofs([{ ...answer, without: [{ ...green, crash: true }] }], { ...board, root: join(ctx.universeRoot, 'broken-store') });
    if (broken[0]?.stored !== false || registered.length) refused.push('broken measurement was accepted');
    if (refused.length) return { ok: false, diff: refused.join('; ') };
    const old = previous.find(s => s.id === 'UNDO-MEASURES-RUN-BY-THEMSELVES-REST-C0');
    if (!old) return { ok: false, diff: 'prior supervisor scene missing' };
    const oldResult = await old.run(ctx);
    if (!oldResult.ok) return { ok: false, diff: `prior supervisor scene: ${oldResult.diff ?? oldResult.reason ?? 'unknown'}` };
    const noServer = stale.find(s => s.id === 'STALE-RECORD-IS-MEASURED-AGAIN');
    if (!noServer) return { ok: false, diff: 'stale record scene missing' };
    const result = await noServer.run(ctx);
    if (!result.ok) return { ok: false, diff: `stale undo remeasurement: ${result.diff ?? result.reason ?? 'unknown'}` };
    ctx.recorder.event('undo.e1.partial', { starts: starts.length, running: second.running, prior: oldResult.ok, stale: result.ok });
    return { ok: true };
  },
}];
