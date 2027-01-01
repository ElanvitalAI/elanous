import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exercise } from './corefix-49909.js';
import { simWorldScenarios } from '../supervisors/goal-land-repair-55153-proof.js';
import { runSimWorlds } from '../kernel.js';
import { prepareStaticReview } from '../../../worker/subagent-static-review.js';
import type { ReviewSnapshotPool } from '../../../worker/subagent-static-review.js';
import { createSubagentFleetDriver, type SubagentPort } from '../../../worker/fleet-subagent.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet-policy.js';
import type { WorkerOwnEvent } from '../../../worker/contract.js';

const id = 'GOAL-LAND-REPAIR-55153-PROOF';
const modulePath = 'src/ux-sim/sim-world/supervisors/goal-land-repair-55153-proof.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/goal-land-repair-55153-proof.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/goal-land-repair-55153-proof.json';

test('registered supervisors scene loads and exercises the static-review fleet entrypoint', async () => {
  expect(simWorldScenarios.map((scenario) => scenario.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1, world: 'supervisors', scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-repair-55153-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root,
      runId: 'land-repair-55153-proof', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map((row) => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);

test('a failed snapshot read cannot become a passing review after a retry', async () => {
  const targetSha = 'a'.repeat(40);
  const rows: Record<string, unknown>[] = [];
  let calls = 0;
  let releases = 0;
  const scope = await prepareStaticReview({ verb: 'review', targetSha }, {
    async acquire() {
      return { targetSha, readOnly: true, sharedHit: false,
        async readGit() { if (++calls === 1) throw new Error('snapshot read failed'); return 'source'; },
        async release() { releases++; },
      };
    },
  }, row => rows.push(row));
  await expect(scope.dispatchTool('SnapshotRead', { operation: 'show', path: 'a.ts' })).rejects.toThrow('snapshot read failed');
  expect(await scope.dispatchTool('SnapshotRead', { operation: 'show', path: 'b.ts' })).toBe('source');
  await scope.release();
  const result = scope.finish(true, '{"verdict":"pass","findings":[]}');
  expect(result.ok).toBe(false);
  expect(JSON.parse(result.text)).toMatchObject({ event: 'review.receipt', reviewed: false, verdict: 'incomplete' });
  expect(releases).toBe(1);
  expect(rows.at(-1)).toMatchObject({ event: 'review.receipt', reviewed: false, verdict: 'incomplete' });
});

test('a rejected snapshot release leaves an incomplete receipt on the real fleet path', async () => {
  const result = await exercise('release');
  expect(result.result?.ok).toBe(false);
  const receipt = result.events.find((event) => event.event === 'review.receipt');
  expect(receipt).toMatchObject({ reviewed: false, verdict: 'incomplete' });
});

test('a failed snapshot read cannot become a passing review after a retry', async () => {
  const sha = 'a'.repeat(40);
  let reads = 0;
  let releases = 0;
  const events: WorkerOwnEvent[] = [];
  const pool: ReviewSnapshotPool = {
    async acquire(targetSha) {
      return { targetSha, readOnly: true, sharedHit: false,
        async readGit() { if (++reads === 1) throw new Error('snapshot unavailable'); return 'source'; },
        async release() { releases++; } };
    },
  };
  const port: SubagentPort = {
    supportsStaticReview: true,
    spawn({ staticReview }) {
      const done = (async () => {
        try { await staticReview!.dispatchTool('SnapshotRead', { operation: 'tree' }); } catch {}
        await staticReview!.dispatchTool('SnapshotRead', { operation: 'tree' });
        return { ok: true, text: '{"verdict":"pass","findings":[]}' };
      })();
      return { id: 'review', done };
    },
    steer: () => '', abort: () => false,
  };
  const driver = createSubagentFleetDriver(port, { read: () => [], write: () => {} }, pool);
  const policy = loadWorkerFleetPolicy();
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const handle = await driver.spawn({ owner: 'fixture', goal: 'Review snapshot', params: { staticReview: { verb: 'review', targetSha: sha } } },
    policy.drivers.subagent, event => { events.push(event); if (event.kind === 'result') finish(); }, policy);
  await finished;
  const result = await driver.collect!(handle.ref, policy.drivers.subagent, 'done');
  expect(reads).toBe(2);
  expect(releases).toBe(1);
  expect(events.some(event => event.kind === 'output' && event.text.includes('snapshot.read_failed'))).toBe(true);
  expect(result.result?.ok).toBe(false);
  expect(JSON.parse(result.result!.summary)).toMatchObject({ targetSha: sha, reviewed: false, verdict: 'incomplete' });
});
