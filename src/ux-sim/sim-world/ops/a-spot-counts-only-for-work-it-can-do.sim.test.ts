import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { lintSimPackOwners } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT as packRoot } from '../world-registry.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { emptyFleet, loadFleet, runSpotNode, saveFleet, type SpotCandidate, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const id = 'A-SPOT-COUNTS-ONLY-FOR-WORK-IT-CAN-DO';
test('spot capability scene has one owner', () => {
  expect(lintSimPackOwners(packRoot, new Set([join(packRoot, 'packs/ops/a-spot-counts-only-for-work-it-can-do.yaml')]))).toEqual([]);
}, 30_000);

test('idle high-risk spot covers its own demand but not implementation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-high-risk-'));
  const w = spotWorld(root);
  try {
    const d = w.deps();
    const offer = d.policy.offers.find(o => o.market === 'spot' && o.imageFamily)!;
    // source: #64734 — the existing scene's single-worker demand fixture.
    const worker: SpotWorker = { ...offer, offerId: offer.id, host: 'spot-one', instanceId: 'i-one', publicIp: null, tailnetIp: null,
      hourlyUsd: 0.1, state: 'ready', stage: 'high-risk', roles: ['gate', 'test', d.policy.onboard.hand!.role], launchedAt: d.now.toISOString(), stateAt: d.now.toISOString() };
    const dir = join(d.root, 'spot-workers');
    mkdirSync(dir, { recursive: true });
    const look = async (stage: string) => {
      saveFleet(d, { ...emptyFleet(), workers: [{ ...worker }] });
      writeFileSync(join(dir, 'facts.json'), JSON.stringify({ at: d.now.toISOString(), autoscale: null, monthSpendUsd: 0, spotMonthUsd: 0,
        runRateUsd: 0, hoursLeft: 400, load: { 'spot-one': 0 }, leases: [], placed: {}, desk: {}, provenImages: [offer.imageFamily],
        demand: { stageLocal: true, plan: [{ stage, forecast: 1, servable: 1, workers: 1 }], extra: 1, why: 'one worker' } }));
      await runSpotNode('guard', d);
      const candidates = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).candidates as SpotCandidate[];
      return { launch: candidates.find(c => c.action === 'launch') ?? null, stage: loadFleet(d.root).workers[0]!.stage };
    };
    const own = await look('high-risk');
    expect(own.launch).toBeNull();
    expect(own.stage).toBe('high-risk');
    const other = await look('impl');
    expect(other.launch).toMatchObject({ allowed: true, why: expect.stringContaining('spot 1 → want 2') });
    expect(other.stage).toBe('high-risk');
  } finally { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
});

test('guard leaves the impl slot open only until the worker can serve or is starting', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'spot-capability-'));
  try {
    const { rows } = await runSimWorldPackInProcess({ world: 'ops', seed: 1, engine: 'graph', only: id, runDir, packRoot,
      expectFile: join(packRoot, 'expect/ops/a-spot-counts-only-for-work-it-can-do.json'), expectBaseFile: null });
    expect(rows).toEqual([expect.objectContaining({ scenario: id, verdict: 'pass' })]);
    const events = readFileSync(join(rows[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(e => e.kind === 'spot-capability-look').map(e => e.data)).toMatchObject([
      { label: 'checks-only', launch: true, why: expect.stringContaining('spot 1 → want 2') },
      { label: 'hand', launch: false }, { label: 'starting', launch: false },
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30_000);
