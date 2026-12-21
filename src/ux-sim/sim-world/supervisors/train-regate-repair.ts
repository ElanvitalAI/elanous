import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveLandTrain } from '../../../cli/land-train-cli.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { loadLandTrainPolicyFile, resolveCars } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { queueDropFile, queueDropReader } from '../../../land-graph/train/queue-drop.js';
import { regateWorld } from '../land/GOAL-TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRAIN-REVIEW-FAIL-OUT-TO-REPAIR-PROOF',
  title: 'A single refusal hands core work to fleet while the following cars land',
  async run(ctx) {
    const { paths, d, head } = await regateWorld(ctx.universeRoot, 1);
    const root = paths.stateRoot;
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const desk = liveDeskStore(root);
    const rehome = rehomeDesk(desk, loadJobKinds(), policy.intake.window, () => ({ stranded: false, why: '' }));
    mkdirSync(join(root, 'review-results'), { recursive: true });
    const review = (pr: number, findings: { text: string; class: string }[]) =>
      writeFileSync(join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({
        pr, headCommit: head, reviewed: true, verdict: 'FAIL', findings, mustFix: findings.map(f => f.text),
      }));
    const edge = { text: 'Rename the helper', class: 'edge' };
    review(1, [{ text: 'Drops concurrent writes', class: 'core' }, edge]);
    const file = join(root, 'lane.queue');
    const queue = fileQueueStore(file);
    writeFileSync(file, '1|first\n2|green\n3|green\n4|green\n');
    const rows: Record<string, unknown>[] = [];
    const ledger = (e: Record<string, unknown>) => { rows.push(e); };
    const resolve = () => resolveCars([1], paths, d, undefined, undefined, { ledger, rehome });
    const green = (pr: number) => ({ pr, head: String(pr).repeat(40), files: [`src/${pr}.ts`],
      receipt: 'GREEN', changedLines: 1, priorRefusals: 0 });
    const result = await serveLandTrain(policy, paths, {
      queue, ledger, stop: () => true,
      async resolve(prs) {
        const bad = prs.includes(1) ? await resolve() : { skipped: [] };
        return { cars: prs.filter(pr => pr !== 1).map(green), skipped: bad.skipped };
      },
      runTrain: cars => runLandTrain(cars, {
        now: Date.now, ledger, main: async () => head, predictor: () => ({ cars: {}, paths: {} }),
        build: async (_, bundle) => ({ commit: head, merged: [...bundle], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'combined pass' }),
        land: async () => ({ landed: true, detail: 'fixture merge' }),
      }, policy, { root }),
    }, { wait: async () => {} }, { listPrs: d.listPrs, prNow: d.prNow, heads: () => new Map([[1, head]]),
      head: () => head, view: () => ({ ok: false, stdout: Buffer.alloc(0) }) }, { ...process.env, LAND_TRAIN_QUEUE: file });
    ctx.recorder.event('train:repair', { rows, result });
    assert.deepEqual(result.landed, [2, 3, 4]);
    assert.equal(result.trains, 1);
    if (queue.read().length) return { ok: false, diff: 'Failed head remained queued after the first verdict' };
    assert.equal(rows.filter(r => r.event === 'train.receipt-regate').length, 1);
    assert.equal(rows.filter(r => r.event === 'train.queue-drop').length, 1);
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const goals = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).goals;
    assert.deepEqual(Object.keys(goals), ['LAND-REPAIR-1']);
    assert.equal(goals['LAND-REPAIR-1'].repairHead, head);
    assert.match(goals['LAND-REPAIR-1'].goal, /Drops concurrent writes/);
    assert.doesNotMatch(goals['LAND-REPAIR-1'].goal, /Rename the helper/);
    assert.match(readFileSync(join(desk.root, 'events.jsonl'), 'utf8'), /review-edge-rejected.*Rename the helper/);
    review(5, [edge]);
    assert.equal(rehome.submit(5, head, 're-gate', { train: true }).terminal, false);
    for (const name of ['changed-tsc', 'focused', 'infra-error']) {
      const failureTail = name + ' diagnostic';
      writeFileSync(join(root, 'receipt.json'), JSON.stringify({ pr: 1, head, failureTail }));
      const red = { head, dir: root, rawDir: root, host: 'sim', focused: ['a.test.ts'], red: { failed: [{ name, exit: 1 }] } };
      const redResult = await resolveCars([1], paths, { ...d, receipt: () => red }, undefined, undefined, { ledger });
      const repair = redResult.skipped[0]?.repair;
      if (name === 'infra-error') assert.equal(repair, undefined);
      else {
        assert.equal(repair?.cls, name === 'focused' ? 'baseline-failing-focused' : 'tsc');
        assert.ok(repair?.core.includes(failureTail));
      }
    }
    let current = head;
    const info = () => ({ head: current, state: 'OPEN', draft: false, roundCap: false });
    const intake = createGreenIntake({ queue, dir: paths.greenDir!, ledgerFile: paths.ledgerFile, ledger,
      facts: async () => new Map([[1, info()]]), readCurrent: info, dropped: queueDropReader(queueDropFile(file)) },
      { cap: policy.intake.greenReadmitCap!, windowMs: policy.train.receiptMaxAgeMin * 60000, tickMs: 0 });
    for (current of [head, 'a'.repeat(40)]) {
      const receipt = join(paths.greenDir!, '1-' + current.slice(0, 12) + '-sim');
      mkdirSync(receipt);
      writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr: 1, head: current, status: 'LIGHT_PASS_NOT_FULL_GATE' }));
      await intake.sweep(new Set(), new Map());
      assert.deepEqual(queue.read().map(q => q.pr), current === head ? [] : [1]);
    }
    return { ok: true };
  },
}];
