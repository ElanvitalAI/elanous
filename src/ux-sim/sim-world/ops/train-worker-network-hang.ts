import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { serializeLease } from '../../../hq/lease.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue } from '../../../land-graph/train/queue.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-WORKER-NETWORK-HANG',
  title: 'Train worker recovers from a disconnected network scan',
  async run(ctx) {
    const root = ctx.universeRoot;
    const state = join(root, 'state');
    const green = join(root, 'green');
    const bin = join(root, 'bin');
    const queue = join(root, 'queue');
    const fifo = join(root, 'network');
    const marker = join(root, 'gh-pid');
    const policyFile = join(root, 'land-train.yaml');
    mkdirSync(join(state, 'land-graph'), { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(state, 'config.json'), JSON.stringify({ hq: { arbiter: 'local', hostName: 'sim-holder' } }));
    mkdirSync(join(root, '.elanous-hq'), { recursive: true });
    const now = Math.floor(Date.now() / 1000);
    writeFileSync(join(root, '.elanous-hq', 'lease.json'), serializeLease({ holder: 'sim-holder', generation: 1, acquiredAt: now, renewedAt: now, ttlSeconds: 300 }));
    const source = loadLandTrainPolicyFile();
    writeFileSync(policyFile, source.replace(/stall_sec:\s*\d+/, 'stall_sec: 2'));
    writeFileSync(queue, '91|operator-memo\n');
    const head = 'a'.repeat(40);
    writePregateReceipt(join(green, `92-${head.slice(0, 12)}-fixture`), { pr: 92, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
    const gh = join(bin, 'gh');
    // Opening a FIFO without a writer never resolves, like a disconnected network read.
    writeFileSync(gh, `#!/bin/sh\necho $$ > '${marker}'\nexec cat '${fifo}'\n`, { mode: 0o755 });
    try {
      const result = await simCli(['--test', state, '--config-dir', state, 'land', 'train', 'serve'], {
        mode: 'spawn', stateRoot: state, configRoot: state, allowPaths: [['land', 'train', 'serve']], timeoutMs: 45000,
        env: { HOME: root, GH_REPO: 'fixture/fixture', LAND_GRAPH_GH: gh, PATH: `${bin}:${process.env.PATH}`,
          LAND_TRAIN_REPO: root, LAND_TRAIN_QUEUE: queue, ELANOUS_PREGATE_GREEN_DIR: green, ELANOUS_LAND_TRAIN_POLICY: policyFile },
      });
      assert.ok(existsSync(marker), `the real scan must enter the disconnected device: ${result.exitCode} ${result.stderr} ${result.stdout} ledger=${readFileSync(join(state, "land-graph", "train.jsonl"), "utf8")}`);
      assert.equal(result.exitCode, 75, result.stderr);
      assert.equal(readFileSync(queue, 'utf8'), '91|operator-memo\n');
      const rows = readFileSync(join(state, 'land-graph', 'train.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const stalls = rows.filter(row => row.event === 'train.serve-stall');
      assert.equal(stalls.length, 1);
      assert.equal(stalls[0].stage, 'intake');
      assert.equal(stalls[0].stallSec, 2);
      assert.equal(stalls[0].quietSec, 2);

      // An empty, healthy scan is not a stall and makes no queue changes.
      const policy = parseLandTrainPolicy(source.replace(/stall_sec:\s*\d+/, 'stall_sec: 2'));
      const healthyRows: Record<string, unknown>[] = [];
      const healthy = await serveQueue({
        queue: { read: () => [], take: () => { throw new Error('empty queue'); }, requeue: () => { throw new Error('empty queue'); } },
        ledger: row => healthyRows.push(row), greenIntake: async () => undefined,
        resolve: async () => ({ cars: [], skipped: [] }), runTrain: async () => { throw new Error('empty queue'); },
        wait: async () => {}, stop: () => true, onStall: () => { throw new Error('healthy scan stalled'); },
      }, policy);
      assert.equal(healthy.trains, 0);
      assert.equal(healthyRows.filter(row => row.event === 'train.serve-stall').length, 0);
      ctx.recorder.event('train.network-hang', { exitCode: 75, stallSec: 2, queueLines: 1, stalls: 1 });
      return { ok: true };
    } finally {
      if (existsSync(marker)) {
        const pid = Number(readFileSync(marker, 'utf8').trim());
        if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ } }
      }
    }
  },
}];
