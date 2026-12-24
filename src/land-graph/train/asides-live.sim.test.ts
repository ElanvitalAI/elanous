import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { livePaths, livePorts } from './live.js';
import { parseLandTrainPolicy } from './plan.js';
import { serveQueue, trainAsidesPath } from './queue.js';

test('the serve graph writes its real aside snapshot through the live port', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-asides-'));
  try {
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train.jsonl') };
    const policy = parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8'));
    const ports = livePorts(policy, paths, () => {});
    await serveQueue({
      queue: { read: () => [], take: () => {}, requeue: () => {} },
      resolve: async () => ({ cars: [], skipped: [] }),
      runTrain: async () => { throw new Error('empty queue must not run a train'); },
      ledger: () => {}, wait: async () => {}, stop: () => true,
      now: () => 0, asides: ports.asides,
    }, policy);
    expect(JSON.parse(readFileSync(trainAsidesPath(root), 'utf8'))).toEqual({ at: '1970-01-01T00:00:00.000Z', called: null, waiting: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
