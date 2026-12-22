import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { decideAcquire, serializeLease } from '../../../hq/lease.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue } from '../../../land-graph/train/queue.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-STALL-WATCHDOG-SCAN',
  title: 'A stalled GREEN scan is interrupted without losing the queue',
  async run(ctx) {
    const root = ctx.universeRoot;
    const state = join(root, 'state');
    const config = state;
    const green = join(root, 'green');
    const bin = join(root, 'bin');
    const queue = join(root, 'queue');
    const gh = join(bin, 'gh');
    const policyFile = join(root, 'land-train.yaml');
    const source = loadLandTrainPolicyFile();
    const policy = parseLandTrainPolicy(source);
    const stallSec = policy.intake.stallSec! / policy.intake.stallSec!;
    mkdirSync(config, { recursive: true });
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(state, 'land-graph'), { recursive: true });
    // a4e8b55e4c: serve must own a fresh HQ lease before it can enter the GREEN scan.
    writeFileSync(join(config, 'config.json'), JSON.stringify({ hq: { hostName: 'sim-train', arbiter: 'local' } }));
    mkdirSync(join(root, '.elanous-hq'), { recursive: true });
    const lease = decideAcquire(null, 'sim-train', Math.floor(Date.now() / 1000));
    assert.ok(lease.ok);
    writeFileSync(join(root, '.elanous-hq', 'lease.json'), serializeLease(lease.next));
    const fixturePolicy = parse(source) as { intake: { stall_sec: number; resolve: { mode: string } } };
    fixturePolicy.intake.stall_sec = stallSec;
    // df92d43dcb moved live intake into a child; this scene specifically exercises a synchronous scan.
    fixturePolicy.intake.resolve.mode = 'inline';
    writeFileSync(policyFile, stringify(fixturePolicy));
    writeFileSync(queue, '91|operator-memo\n');
    const head = 'a'.repeat(40);
    writePregateReceipt(join(green, `92-${head.slice(0, 12)}-fixture`), { pr: 92, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const marker = join(root, 'gh-called');
    writeFileSync(gh, `#!/bin/sh\ntouch '${marker}'\nsleep ${stallSec * 5}\n`, { mode: 0o755 });
    const result = await simCli(['--test', state, '--config-dir', config, 'land', 'train', 'serve'], {
      mode: 'spawn', stateRoot: state, configRoot: config, allowPaths: [['land', 'train', 'serve']],
      timeoutMs: stallSec * 20000,
      env: { HOME: root, GH_REPO: 'fixture/fixture', LAND_GRAPH_GH: gh, PATH: `${bin}:${process.env.PATH}`,
        LAND_TRAIN_REPO: root, LAND_TRAIN_QUEUE: queue, ELANOUS_PREGATE_GREEN_DIR: green, ELANOUS_LAND_TRAIN_POLICY: policyFile },
    });
    assert.equal(result.exitCode, 75, result.stderr);
    assert.ok(existsSync(marker), 'the GREEN sweep must enter the synthetic external read');
    assert.equal(readFileSync(queue, 'utf8'), '91|operator-memo\n');
    const ledger = join(state, 'land-graph', 'train.jsonl');
    assert.ok(existsSync(ledger), `missing ${ledger}; stdout=${result.stdout}; stderr=${result.stderr}`);
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.filter(row => row.event === 'train.serve-stall').length, 1);
    assert.equal(rows.find(row => row.event === 'train.serve-stall').stage, 'intake');
    let healthySweeps = 0;
    const healthyRows: Record<string, unknown>[] = [];
    policy.intake.stallSec = stallSec;
    const healthy = await serveQueue({
      queue: { read: () => [], take: () => {}, requeue: () => {} },
      ledger: row => healthyRows.push(row),
      greenIntake: async () => { healthySweeps++; return undefined; },
      resolve: async () => ({ cars: [], skipped: [] }),
      runTrain: async () => { throw new Error('empty queue must not run a train'); },
      wait: async () => {}, stop: () => true,
      onStall: () => { throw new Error('healthy scan must not stall'); },
    }, policy);
    assert.equal(healthySweeps, 2);
    assert.equal(healthy.trains, 0);
    assert.equal(healthyRows.filter(row => row.event === 'train.serve-stall').length, 0);
    ctx.recorder.event('train.serve-stall.scan', { exitCode: result.exitCode, rows: 1, queue: 'preserved', stallSec, healthy: 'unchanged' });
    return { ok: true };
  },
}];
