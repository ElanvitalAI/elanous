import { strict as assert } from 'node:assert';
import { appendFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake, type GreenPr } from '../../../land-graph/train/green-intake.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-INTAKE-ORPHAN-SWEEP',
  title: 'Old same-head GREEN orphans board; departed cars get a concrete next action',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const windowMs = policy.train.receiptMaxAgeMin * 60_000;
    const now = Date.now();
    const at = now - windowMs - 1000;
    const head = 'a'.repeat(40);
    const dir = join(root, 'green');
    const queueFile = join(root, 'queue');
    const ledgerFile = join(root, 'train.jsonl');
    const queue = fileQueueStore(queueFile);
    const prs = new Map<number, GreenPr>();
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      const receipt = join(dir, `${n}-${head.slice(0, 12)}-fixture`);
      writePregateReceipt(receipt, { pr: n, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(receipt, 'receipt.json'), at / 1000, at / 1000);
      prs.set(n, { head: n === 7 ? 'b'.repeat(40) : head, state: 'OPEN', draft: n === 6, roundCap: false });
    }
    const ledger = (row: Record<string, unknown>) => appendFileSync(ledgerFile, JSON.stringify(row) + '\n');
    for (const n of [4, 5]) ledger({ event: 'train.green-departure', pr: n, head, departed: now - 1000 });
    const state = join(root, 'state');
    const config = join(root, 'config');
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, 'config.json'), '{}');
    const slug = 'fixture/fixture';
    const gh = join(bin, 'gh');
    writeFileSync(gh, `#!/bin/sh\ncase "$*" in *"pr list"*) echo '[]';; *pulls/6*) echo '{"head":{"sha":"${head}"},"state":"open","draft":true}';; *pulls/7*) echo '{"head":{"sha":"${'b'.repeat(40)}"},"state":"open","draft":false}';; *) echo '{"head":{"sha":"${head}"},"state":"open","draft":false}';; esac\n`, { mode: 0o755 });
    const status = async () => {
      const result = await simCli(['--test', '--config-dir', config, 'land', 'train', 'status', '--json'], {
        mode: 'spawn', stateRoot: state, configRoot: config, allowPaths: [['land', 'train', 'status']],
        env: { HOME: root, GH_REPO: slug, LAND_GRAPH_GH: gh, PATH: `${bin}:${process.env.PATH}`, LAND_TRAIN_REPO: root,
          LAND_TRAIN_QUEUE: queueFile, ELANOUS_PREGATE_GREEN_DIR: dir },
      });
      assert.equal(result.exitCode, 0, result.stderr);
      return JSON.parse(result.stdout.trim().split('\n').at(-1)!).greenOutsideQueue;
    };
    assert.equal(await status(), 5);
    const intake = createGreenIntake({ dir, queue, ledger, ledgerFile, now: () => now,
      facts: async () => prs, readCurrent: n => prs.get(n) },
    { cap: policy.intake.greenReadmitCap!, tickMs: policy.intake.idleSec * 1000, windowMs });
    await intake.sweep();
    const lines = queue.snapshot().trim().split('\n');
    assert.deepEqual(lines.map(line => Number(line.split('|')[0])).sort(), [1, 2, 3]);
    const rows = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    for (const n of [4, 5]) assert.ok(rows.some(row => row.event === 'train.green-departure-action' && row.pr === n && row.next === 'run pregate for this PR and publish a new GREEN receipt'));
    assert.equal(await status(), 2);
    ctx.recorder.event('green-intake-orphan-sweep', { initialOutside: 5, admitted: [1, 2, 3], departureActions: [4, 5], remainingOutside: 2, excluded: [6, 7] });
    return { ok: true };
  },
}];
