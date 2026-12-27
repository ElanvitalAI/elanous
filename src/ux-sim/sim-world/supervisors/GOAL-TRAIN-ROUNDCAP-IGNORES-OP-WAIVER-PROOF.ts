import { Command } from 'commander';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';
import { readOpReviewOverCapAllow } from '../../../agent-substrate/review-transfer.js';
import { registerLandTrainCommand } from '../../../cli/land-train-cli.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { opCoreWaiverFile } from '../../../land-graph/op-core-waiver.js';
import { loadReviewHoldPolicy } from '../../../land-graph/review-hold.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { liveGreenSource, type GreenGitHub, type LivePaths } from '../../../land-graph/train/live.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRAIN-ROUNDCAP-IGNORES-OP-WAIVER-PROOF',
  title: 'Train status preserves the OP core refusal behind a GREEN skip',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, String(ctx.seed));
    const dir = join(stateRoot, 'review-results');
    mkdirSync(dir, { recursive: true });
    const paths: LivePaths = { stateRoot, seatState: stateRoot, repo: stateRoot, tools: stateRoot,
      ledgerFile: join(stateRoot, 'train.jsonl'), landLock: join(stateRoot, 'land.lock'),
      predictorFile: join(stateRoot, 'predictor.json'), knowhowFile: join(stateRoot, 'knowhow.md') };
    const env = { NODE_ENV: 'test' as const, ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_PREGATE_GREEN_DIR: join(stateRoot, 'green'), LAND_TRAIN_QUEUE: join(stateRoot, 'lane.queue'),
      ELANOUS_TRAFFIC_SIGNAL: join(stateRoot, 'traffic.json') };
    const head = 'a'.repeat(40);
    const old = 'b'.repeat(40);
    const failAt = '2026-12-19T15:00:00.000Z';
    const expected = new Map([
      [48090, 'missing stamp: opwaiver-core-48090-aaaaaaaaaaaa.json'],
      [48626, 'stamp on bbbbbbbbbbbb does not carry to this PR-own diff'],
      [48627, `a FAIL on aaaaaaaaaaaa at ${failAt} is not before the stamp`],
    ]);
    writeFileSync(env.ELANOUS_TRAFFIC_SIGNAL, JSON.stringify({ reviewOverCapAllow: [...expected.keys()] }));
    const prs = readOpReviewOverCapAllow(env)!.map(number => ({ number, head, state: 'OPEN', draft: false,
      title: 'Queue changes', files: ['src/land-graph/train/live.ts'], labels: [] }));
    const github: GreenGitHub = {
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      heads: ns => new Map(ns.map(n => [n, head])), head: () => head,
      view: () => ({ ok: true, stdout: Buffer.from(JSON.stringify({ head: { sha: head }, state: 'open', draft: false })) }),
    };
    const source = liveGreenSource(paths, github, env);
    const model = resourceFacts().review.primary;
    const host = resourceFacts().hosts[0]!.host;
    for (const { number: pr } of prs) {
      const receipt = { pr, head, host, status: 'LIGHT_PASS_NOT_FULL_GATE', security: { status: 'OK', candidates: [] } };
      writePregateReceipt(join(source.dir, `${pr}-${head.slice(0, 12)}-${host}`), receipt, receipt);
      const save = (name: string, data: object) => writeFileSync(join(dir, name), JSON.stringify({ pr, reviewed: true, ...data }));
      const text = 'Concurrent updates overwrite the queue';
      const rounds = Array.from({ length: REVIEW_CAP_R5_LIMIT }, (_, i) => (i + 1).toString(16).padEnd(40, '0'));
      if (pr === 48627) rounds.push(head);
      for (const h of rounds) save(`pr-${pr}-${h.slice(0, 12)}.json`, {
        headCommit: h, model, verdict: 'fail', modelVerdict: 'fail', at: failAt, mustFix: [text], shouldFix: [],
        securityFindings: [], findings: [{ text, class: 'core' }],
      });
      if (pr === 48090) continue;
      const stampHead = pr === 48626 ? old : head;
      save(opCoreWaiverFile(pr, stampHead), { headCommit: stampHead, verdict: 'pass', waiver: {
        scope: 'core-must', by: 'OP', approvedBy: loadReviewHoldPolicy().opCoreScope!.approvedByMarker,
        at: '2026-12-19T14:00:00.000Z', dispositions: [{ finding: 1, must: text, disposition: 'op-decision-split', evidence: 'QUEUE-FU' }],
      } });
    }
    const queue = fileQueueStore(env.LAND_TRAIN_QUEUE);
    const rows: Record<string, unknown>[] = [];
    await createGreenIntake({ ...source, queue, ledgerFile: paths.ledgerFile, ledger: row => {
      rows.push(row);
      appendFileSync(paths.ledgerFile, JSON.stringify(row) + '\n');
    } }, { cap: 3, tickMs: 1000, windowMs: 3600000 }).sweep();
    const status = async (...args: string[]) => {
      const land = new Command('land');
      let output = '';
      registerLandTrainCommand(land, { paths: () => paths, github, env, print: line => { output = line; } });
      await land.parseAsync(['train', 'status', ...args], { from: 'user' });
      return output;
    };
    const human = await status();
    const json = JSON.parse(await status('--json'));
    ctx.recorder.event('train.waiver-status', { rows, human, json });
    for (const [pr, reason] of expected) {
      const why = pr === 48627 ? 'review-fail' : 'round-cap';
      const matches = (r: Record<string, unknown>) => r.pr === pr && r.head === head.slice(0, 12) && r.why === why && r.opCoreRefused === reason;
      if (queue.snapshot().trim() || !rows.some(r => r.event === 'train.green-intake-skip' && matches(r))
        || !json.opCoreRefusals?.some(matches) || !human.includes(reason)) {
        return { ok: false, reason: `missing refusal for #${pr}`, diff: JSON.stringify({ rows, human, json }) };
      }
    }
    return { ok: true };
  },
}];
