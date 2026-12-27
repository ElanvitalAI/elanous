import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, sendShipHere, takeShipTickets, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { proofAsks } from '../../../land-graph/train/proof-only.js';
import { loadMissionHarvestPolicy } from '../../../kit/fleet-conductor/mission-harvest.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REST-PIECE-NAMES-ITS-PRODUCT-ON-MAIN', title: 'A remaining piece names its landed product',
  async run({ universeRoot }) {
    const dir = join(universeRoot, 'rest-piece'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-26T14:00:00Z');
    const goal = (id: string, status: GoalRow['status']): GoalRow => ({ id, status, version: '0.4.29', kind: 'implement', world: 'fleet', priority: 'P0', title: id, done: 'A product is present', route: 'goal', why: '', attempts: 0, at: now.toISOString(), triedHosts: [] });
    const parent = { ...goal('PARENT', 'done'), pr: 123 };
    const child = { ...goal('PARENT-REST-SCENE', 'ship'), ship: { host: 'h1', branch: 'fleet/scene' } };
    const ledger = () => writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { PARENT: parent, [child.id]: child }, batches: {}, pregates: {} }));
    ledger();
    let merged = true, files: string[] | null = ['src/product.ts'], body = '';
    const ports = { mergedOnMain: () => merged, mergedFiles: () => files, shipToHq: (input: { body: string }) => { body = input.body; return { ok: true as const, pr: 456, head: 'a'.repeat(40) }; } } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
    const [job] = await takeShipTickets(d);
    if (!job) return { ok: false, diff: 'ship ticket missing' };
    const send = async () => { body = ''; await sendShipHere(d, job); return body; };
    const expected = 'Changes: tests only — the product change of PARENT is on main since #123.';
    if (!(await send()).split('\n').includes(expected)) return { ok: false, diff: 'merged product PR line missing: expected #123' };
    if (!(await send()).split('\n').includes(expected)) return { ok: false, diff: 'retry lost product line' };
    const facts = { names: [child.id], cells: [{ id: child.id, kind: 'implement', owner: null }], exemptKinds: [], exemptIds: /$a/u };
    if (proofAsks({ ...facts, body })) return { ok: false, diff: 'landing refuses a named product' };
    for (const mode of ['open', 'unread', 'tests', 'docs', 'scene', 'empty', 'throw'] as const) {
      merged = mode !== 'open'; files = mode === 'unread' ? null : mode === 'empty' ? [] : mode === 'tests' ? ['test/a.test.ts'] : mode === 'docs' ? ['docs/guide.md'] : mode === 'scene' ? ['src/ux-sim/worlds/packs/fleet/a.yaml'] : ['src/product.ts'];
      const broken = mode === 'throw'; ports.mergedFiles = () => { if (broken) throw new Error('unread'); return files; };
      const got = await send();
      if (got.includes('Changes: tests only')) return { ok: false, diff: `${mode} incorrectly named product` };
      if (!proofAsks({ ...facts, body: got })) return { ok: false, diff: `${mode} no longer refused by landing` };
    }
    const proofFiles = [
      'test/a.test.ts', 'tests/integration.go', 'pkg/__tests__/case.js', 'src/a_test.go', 'src/test_parser.py',
      'src/a-test.py', 'src/a.spec.ts', 'src/a.e2e.ts', 'src/a.scene.ts', 'src/scenes/scene.yaml',
      'src/ux-sim/worlds/packs/fleet/a.yaml', 'scripts/ratchets/check.ts', 'docs/guide.yaml', 'documentation/design.html',
      'README.md', 'manual.rst', 'notes.txt', 'guide.adoc', 'src/fixtures/data.json',
    ];
    merged = true;
    ports.mergedFiles = () => files;
    for (const path of proofFiles) {
      files = [path];
      const got = await send();
      if (got.includes('Changes: tests only')) return { ok: false, diff: `proof file misclassified: ${path}` };
      if (!proofAsks({ ...facts, body: got })) return { ok: false, diff: `proof file not refused: ${path}` };
    }
    files = ['src/a_test.go', 'src/product.go'];
    if (!(await send()).split('\n').includes(expected)) return { ok: false, diff: 'mixed proof and product files not named' };
    const missionDeps = { ...d, missionHarvest: loadMissionHarvestPolicy() };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { PARENT: parent, [child.id]: { ...child, ship: { ...child.ship, mission: { seat: 'OP' } } } }, batches: {}, pregates: {} }));
    const [missionJob] = await takeShipTickets(missionDeps);
    if (!missionJob?.mission) return { ok: false, diff: 'mission ship ticket missing' };
    body = ''; await sendShipHere(missionDeps, missionJob);
    if (!body.split('\n').includes(expected)) return { ok: false, diff: 'mission ship missing verified parent PR line' };
    files = ['src/a_test.go']; body = ''; await sendShipHere(missionDeps, missionJob);
    if (body.includes('Changes: tests only') || !proofAsks({ ...facts, body })) return { ok: false, diff: 'mission ship incorrectly names proof-only parent' };
    merged = false; files = ['src/product.go']; body = ''; await sendShipHere(missionDeps, missionJob);
    if (body.includes('Changes: tests only') || !proofAsks({ ...facts, body })) return { ok: false, diff: 'mission ship incorrectly names open parent' };
    return { ok: true };
  },
}];
