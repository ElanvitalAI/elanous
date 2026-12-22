import { spawnSync } from 'node:child_process';
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadSimWorldPack, runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { runSimKit } from '../../simkit/run.js';
import { ADMISSION_THROW_FLAG } from './goal-land-repair-48812-proof.js';

const id = 'GOAL-CLEAR-FU-48812-PROOF';
const landId = 'GOAL-LAND-REPAIR-48812-PROOF';
const modulePath = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-48812-PROOF.ts';
const expectFile = join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-CLEAR-FU-48812-PROOF.json');

function git(args: string[]): string {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(' ')} failed`);
  return result.stdout;
}

test('CLEAR-FU-48812: unbound green head is the finding; this checkout head, a clean repo, and a live fetch/retry are the fix', async () => {
  const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.filter(row => row.id === id)).toEqual([{ id, module: modulePath }]);
  const head = git(['rev-parse', 'HEAD']).trim();
  const before = git(['status', '--porcelain']);
  const parent = mkdtempSync(join(tmpdir(), 'clear-fu-48812-'));
  const prior = process.env[ADMISSION_THROW_FLAG];
  try {
    const unbound = await runSimKit({
      ref: `supervisors/${landId}`,
      seeds: [1], engine: 'legacy', isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: null,
    });
    expect(unbound.receipt.verdict).toBe('green');
    expect(unbound.receipt.sourceHead).toBeNull();
    expect(unbound.receipt.sourceHead).not.toBe(head);

    process.env[ADMISSION_THROW_FLAG] = '1';
    const thrown = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'legacy', only: landId, runDir: join(parent, 'throw'),
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/goal-land-repair-48812-proof.json'),
      expectBaseFile: null,
    });
    expect(thrown.rows.map(row => row.verdict)).toEqual(['infra-error']);
    delete process.env[ADMISSION_THROW_FLAG];

    const bound = await runSimKit({
      ref: `supervisors/${id}`,
      seeds: [1], engine: 'both', isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: head,
    });
    expect(git(['status', '--porcelain'])).toBe(before);
    expect(bound.receipt.sourceHead).toBe(head);
    expect(bound.receipt.verdict).toBe('green');
    expect(bound.receipt.why).toEqual([]);
    expect(bound.receipt.scenes).toEqual([id]);
    const events = bound.receipt.runs.flatMap(row => {
      const root = dirname(row.summaryPath);
      const files = readdirSync(root)
        .filter(name => statSync(join(root, name)).isDirectory())
        .map(name => join(root, name, 'events.jsonl'))
        .filter(file => existsSync(file));
      return files.flatMap(file => readFileSync(file, 'utf8').split('\n').filter(Boolean)
        .map(line => JSON.parse(line) as { kind?: string; data?: { shadowMerges?: number; failedFetch?: string[]; retry?: string[] } }));
    });
    const order = events.find(row => row.kind === 'clear-fu-48812.order');
    expect(order?.data?.failedFetch).toEqual(['fetch', 'outbox-retained']);
    expect(order?.data?.retry).toEqual(['fetch', 'outbox-merged', 'remove']);
    expect(order?.data?.shadowMerges).toBe(0);
  } finally {
    if (prior === undefined) delete process.env[ADMISSION_THROW_FLAG];
    else process.env[ADMISSION_THROW_FLAG] = prior;
    rmSync(parent, { recursive: true, force: true });
  }
}, 180000);
