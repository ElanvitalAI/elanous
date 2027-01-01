// ONLY-TYPE-SCENES-BOOK-A-PLACE (12-31): every scene took one of the server's few type-check places before it ran, so scenes that check no types ended as
// «not measured: no room for a type check» while another one ran. Here all places are taken and stay taken.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { withTypeCheckSlot } from '../../simkit/type-check-slot.js';
import { runSimKit } from '../../simkit/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONLY-TYPE-SCENES-BOOK-A-PLACE',
  title: 'A scene that checks no types runs on a server whose type-check places are all taken',
  async run(ctx) {
    const packRoot = join(ctx.universeRoot, 'packs-of-the-scene'), dir = join(packRoot, 'packs', 'gate');
    mkdirSync(dir, { recursive: true });
    const row = (id: string, more: object) => ({ id, module: 'src/ux-sim/sim-world/gate/none.ts', ...more });
    writeFileSync(join(dir, 'both.yaml'), JSON.stringify({ schema: 1, world: 'gate',
      scenarios: [row('ORDINARY', {}), row('SAYS-NO', { typeCheck: false }), row('SAYS-TYPES', { typeCheck: true })] }));
    const policy = { ...loadTscRadiusPolicy().slots, dir: join(ctx.universeRoot, 'places'), pollSec: 0.01 };
    const ports = fileSlotPorts(policy, () => {}, true);
    ports.memory = () => ({ totalGb: 64, availableGb: 64 });
    ports.cores = () => 8;
    const typeCheckSlot = { policy, ports, waitMs: 20 };
    const ran: string[] = [];
    const run = (tag: string) => runSimKit({ ref: 'gate/both', seeds: [1, 2], packRoot, parent: join(ctx.universeRoot, tag), isolate: 'inline', sourceHead: null, typeCheckSlot,
      runWorlds: async options => {
        const scene = options.only!, seed = options.seed!, runId = options.runId!;
        ran.push(`${tag} ${scene} ${seed}`);
        return { ok: true, runId, summaryPath: '', events: [], scenarios: [{ scenario: scene, engine: 'graph', verdict: 'pass', diffFirstLine: null, wallMs: 1, dir: ctx.universeRoot }] } as never;
      } });

    const full = await withTypeCheckSlot(() => run('full'), { ...typeCheckSlot, owner: 'another type check' });
    assert.equal(full.status, 'measured', 'the other type check did not get its place');
    if (full.status !== 'measured') throw new Error('unreachable');
    const status = (rows: readonly { scene: string; seed: number; status: string }[]) => Object.fromEntries(rows.map(r => [`${r.scene} ${r.seed}`, r.status]).sort());
    assert.deepEqual(status(full.value.receipt.runs), { 'ORDINARY 1': 'pass', 'ORDINARY 2': 'pass', 'SAYS-NO 1': 'pass', 'SAYS-NO 2': 'pass',
      'SAYS-TYPES 1': 'not-measured', 'SAYS-TYPES 2': 'not-measured' });
    assert.ok(!ran.some(r => r.includes('SAYS-TYPES')), 'a type check ran without a place');

    // With room again the scene that says it checks types runs too, and gives its place back.
    const free = await run('free');
    assert.equal(free.receipt.verdict, 'green', JSON.stringify(free.receipt.why));
    const next = await withTypeCheckSlot(async () => true, { ...typeCheckSlot, owner: 'next' });
    assert.equal(next.status, 'measured', 'the place was not given back');
    ctx.recorder.event('places', { full: status(full.value.receipt.runs), free: status(free.receipt.runs) });
    return { ok: true };
  },
}];
