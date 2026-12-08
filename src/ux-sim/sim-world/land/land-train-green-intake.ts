import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { strict as assert } from 'node:assert';
import { appendFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerLandTrainCommand, serveLandTrain } from '../../../cli/land-train-cli.js';
import { REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import type { GreenPr } from '../../../land-graph/train/green-intake.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { livePaths, livePorts, resolveCars } from '../../../land-graph/train/live.js';
import { fileQueueStore, landTrainQueuePath } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-TO-QUEUE-INTAKE',
  title: 'Fresh GREEN receipts re-board through the train queue',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const cap = policy.intake.greenReadmitCap!;
    const dir = join(root, 'PREGATE-GREEN');
    const ledgerFile = join(root, 'train.jsonl');
    const env = { ...process.env, LAND_TRAIN_QUEUE: join(root, 'lane.queue'), ELANOUS_PREGATE_GREEN_DIR: dir };
    const file = landTrainQueuePath(root, env);
    const queue = fileQueueStore(file);
    const paths = { ...livePaths({ ...env, LAND_TRAIN_REPO: root }), seatState: root, stateRoot: root, ledgerFile, predictorFile: join(root, 'predictor.json') };
    mkdirSync(dir);

    const ledger = (row: Record<string, unknown>) => appendFileSync(ledgerFile, JSON.stringify(row) + '\n');
    const prs = new Map<number, GreenPr>();
    let now = Date.UTC(2026, 11, 7);
    let seq = 0;
    const publish = (pr: number, changes: Partial<GreenPr> = {}, receiptMatches = true) => {
      const head = (++seq).toString(16).padStart(12, '0').padEnd(40, 'a');
      const receipt = `${pr}-${head.slice(0, 12)}-fixture`;
      const actual = { head, draft: false, roundCap: false, state: 'OPEN', ...changes };
      if (!receiptMatches) actual.head = 'b'.repeat(40);
      prs.set(pr, actual);
      writePregateReceipt(join(dir, receipt), { pr, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(dir, receipt, 'receipt.json'), now / 1000, now / 1000);
      return head;
    };
    const github = {
      listPrs: async () => [...prs].filter(([, pr]) => pr.state === 'OPEN').filter(([number]) => number !== 1).map(([number]) => ({ number })),
      prNow: async (pr: number) => prs.get(pr) ?? null,
      heads: (numbers: readonly number[]) => new Map(numbers.flatMap(n => prs.has(n) ? [[n, prs.get(n)!.head] as const] : [])),
      head: (pr: number) => prs.get(pr)?.head ?? null,
      view: (pr: number) => {
        const row = prs.get(pr);
        return { ok: !!row, stdout: Buffer.from(JSON.stringify(row && { ...row, head: { sha: row.head }, state: row.state.toLowerCase() })) };
      },
    };
    const status = async (): Promise<number> => {
      const output: string[] = [];
      const program = new Command();
      registerLandTrainCommand(program.command('land'), { paths: () => paths, github, now: () => now, env,
        print: line => output.push(line) });
      await program.parseAsync(['land', 'train', 'status', '--json'], { from: 'user' });
      assert.equal(output.length, 1);
      return JSON.parse(output[0]!).greenOutsideQueue;
    };
    const counts: number[] = [];
    const ports = livePorts(policy, paths, () => {});
    const tick = policy.intake.idleSec * 1000;
    let published = 0;
    let passes = 0;
    let replacement = '';
    await serveLandTrain(policy, paths, {
      queue, ledger: ports.ledger, now: () => now,
      // GitHub's queue-pick metadata can lag the intake head read. A transient miss leaves the line visible.
      resolve: numbers => resolveCars(numbers, paths, { ...defaultLandDeps(), prNow: async () => null }, () => {}),
      runTrain: cars => runLandTrain(cars, ports, policy, { root }),
      stop() {
        if (!passes) return false;
        const lines = queue.snapshot().trimEnd().split('\n');
        assert.equal(lines.length, 1);
        assert.match(lines[0]!, new RegExp(`^1\\|p1 green-intake head=${replacement.slice(0, 12)} receipt=`));
        assert.ok(now - published <= tick && now - published <= 60_000);
        ctx.recorder.event('green-intake-serve', { receiptToQueueMs: now - published, lines: lines.length });
        return passes === 2;
      },
    }, { async wait(ms) {
      assert.equal(ms, tick);
      if (passes++ === 0) {
        assert.equal(queue.snapshot(), '');
      } else {
        writeFileSync(file, '1|p1 prior receipt with no head\n');
      }
      published = now;
      replacement = publish(1);
      if (passes === 1) counts.push(await status());
      now += ms;
    } }, github, env);
    counts.push(await status());
    assert.deepEqual(counts, [1, 0]);
    writePregateReceipt(join(dir, `1-${replacement.slice(0, 12)}-same`),
      { pr: 1, head: replacement, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(dir, `1-${replacement.slice(0, 12)}-same`, 'receipt.json'), now / 1000, now / 1000);
    publish(2, {}, false);
    publish(3, { draft: true });
    publish(4);
    const results = join(root, 'review-results');
    mkdirSync(results);
    for (let round = 0; round <= REVIEW_CAP_R5_LIMIT; round++) {
      writeFileSync(join(results, `review-4-${round}.json`), JSON.stringify({
        pr: 4, reviewed: true, headCommit: round.toString(16).padStart(40, '0'),
      }));
    }

    let runs = 0;
    let waits = 0;
    const cardAttempts: number[] = [];
    const card = (to: string, _body: string, subject: string) => {
      cardAttempts.push(now);
      if (cardAttempts.length === 1) throw new Error('owner mail unavailable');
      ledger({ event: 'card', to, subject });
    };
    await serveLandTrain(policy, paths, {
      queue, ledger, card, now: () => now,
      async resolve(numbers) {
        return { skipped: [], cars: numbers.map(pr => ({ pr, head: prs.get(pr)!.head, files: ['fixture.ts'], changedLines: 1, priorRefusals: 0, receipt: dir })) };
      },
      async runTrain(cars) {
        runs++;
        return runLandTrain(cars, {
          now: () => now, main: async () => 'fixture-main', ledger, predictor: () => ({ cars: {}, paths: {} }),
          build: async () => { throw new Error('a stale car must divert before build'); },
          check: async () => { throw new Error('a stale car must divert before check'); },
          land: async () => { throw new Error('a stale car must divert before land'); },
          freshness: { inspect: async () => ({ base: 'fixture-base', behind: 0, ageH: 0, conflict: true }), divert: () => {},
            pretsc: async () => { throw new Error('a conflicting car must divert before pre-tsc'); } },
        }, policy, { root });
      },
      stop: () => waits > cap + 2,
    }, { async wait(ms) {
        // Advance the scene clock one tick and publish the repair worker's GREEN receipt.
        assert.ok(ms <= 60_000);
        now += ms;
        if (!waits) publish(5, { state: 'MERGED' });
        if (++waits <= cap + 1) publish(1);
    } }, github, env);

    const rows = readFileSync(ledgerFile, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(runs, cap + 1);
    assert.equal(rows.filter(r => r.event === 'train.stale-divert').length, cap + 1);
    assert.match(queue.snapshot(), /^1\|p1 green-intake head=[a-f0-9]+ receipt=[^·]+ · parked: repair-lane head=[a-f0-9]{40} \(conflict\)\n$/);
    const skip = rows.filter(r => r.event === 'train.green-intake-skip').map(r => r.why);
    for (const why of ['stale-head', 'draft', 'round-cap', 'landed', 'repeat-cap', 'in-queue']) assert.ok(skip.includes(why), why);
    assert.equal(rows.filter(r => r.event === 'train.human' && r.why === 'repeat-cap').length, 1);
    assert.equal(rows.filter(r => r.event === 'train.green-intake-card-failed').length, 1);
    assert.equal(cardAttempts.length, 2);
    assert.equal(cardAttempts[1]! - cardAttempts[0]!, tick);
    assert.equal(rows.filter(r => r.event === 'card' && r.to === 'TRAIN-MANAGER').length, 1);
    ctx.recorder.event('green-intake', { greenOutsideQueue: counts, skips: skip, reAdmitted: cap, ownerCards: 1 });
    return { ok: true };
  },
}];
