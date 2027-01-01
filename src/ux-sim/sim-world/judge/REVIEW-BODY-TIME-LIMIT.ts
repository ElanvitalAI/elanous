// Remote review expiration at the production dispatch door, with a synthetic SSH watchdog.
import { join } from 'node:path';
import { dispatchReview } from '../../../agent-substrate/review-body.js';
import { loadReviewPlacementPolicy } from '../../../agent-substrate/review-placement.js';
import { pinFixedReviewColumn } from '../../../kit/review-mix/fixed-column.fixture.js';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { recordSlotCapacityPolicy, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-BODY-TIME-LIMIT',
  title: 'Remote reviews have enough time and report expiration accurately',
  async run(ctx) {
    const restore = pinFixedReviewColumn();
    const priorLedger = process.env.RESOURCE_FACTS_LEDGER;
    const ledgerPath = process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(ctx.universeRoot);
    try {
    const hosts = ['body-a', 'body-b'];
    for (const host of hosts) {
      writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason: 'Synthetic review body', addTags: ['role:review'] }, { ledgerPath });
      recordSlotCapacityPolicy({ kind: 'host', host, capacity: 3 }, new Date(), ledgerPath);
    }
    writeHostFacts(hosts.map((host, load1) => ({ host, reachable: true, load1, ncpu: 16, memAvailGb: 256, diskFreeMb: 60000 })), new Date(), ledgerPath);
    const policy = { ...loadReviewPlacementPolicy(), localSlots: {} };
    let now = Date.now();
    const windows: number[] = [];
    const workSeconds: number[] = [];
    const reasons: string[] = [];
    let output = '';
    const stateRoot = join(ctx.universeRoot, 'state');
    const stage = fileReviewLedgerStore(stateRoot);
    const stagePolicy = loadReviewStagePolicy().policy!;
    const head = 'c'.repeat(40);
    if (!requestReview({ store: stage, policy: stagePolicy }, { pr: 51842, head, actor: 'REVIEW-LOOP', via: 'review-loop' }, new Date(now)).ok) throw new Error('fixture request row was not written');
    const recordTimeout = (run: string) => {
      const row = recordReviewResult({ store: stage, policy: stagePolicy }, {
        pr: 51842, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'gemini-acp', reviewed: false,
        verdict: null, failureReason: 'time limit', runId: run,
      }, new Date(now));
      if (!row.ok) throw new Error(`fixture timeout row was not written: ${row.reason}`);
    };
    const code = await dispatchReview(['self', 'review', '51842', '--acp', '--acp-backend', 'gemini'], { NODE_ENV: 'test' }, stateRoot, {
      localHost: 'origin', hosts: () => ({ localCap: 0, hosts: [
        { host: 'body-a', cap: 1, load1: 0, ncpu: 4 },
        { host: 'body-b', cap: 1, load1: 1, ncpu: 4 },
      ] }),
      isHq: () => true, claimLocalAcp: () => () => {},
      brainChoices: () => host => ({ ok: true, role: 'review', host, id: host, account: host,
        provider: '', model: '', billing: 'subscription', why: 'fixture', skipped: [], failoverLeft: 0 }),
      ssh: (_host, command, opts) => {
        if (command.includes('setsid')) {
          const match = command.match(/"\$started" ([0-9.]+);/u);
          if (!match) throw new Error('Remote supervisor work budget missing');
          const budget = Number(match[1]);
          windows.push(opts.timeoutMs!);
          workSeconds.push(budget);
          now += budget * 1000;
          const run = `time-limit-${workSeconds.length}`;
          if (workSeconds.length > 1) {
            const requested = requestReview({ store: stage, policy: stagePolicy }, { pr: 51842, head, actor: 'REVIEW-LOOP', via: 'review-loop' }, new Date(now));
            if (!requested.ok) throw new Error(`fixture retry request was not written: ${requested.reason}`);
          }
          recordTimeout(run);
          return { rc: 124 };
        }
        return { rc: 0 };
      },
      sleep: async () => false, now: () => now, callId: () => String(windows.length),
      localFiles: () => null, takeFiles: () => {}, seedOutbox: () => null, overCapAllow: () => [],
      mergeOutbox: async () => ({ appended: {}, jud: [] }),
      out: data => { output = data.toString(); },
      log: (event, data) => { if (event === 'body-infra') reasons.push(String(data.why)); },
    }, async () => { throw new Error('unexpected local review'); }, policy);
    const result = output ? JSON.parse(output) : null;
    const abandonmentMin = Number(loadCard('review-loop').policies?.no_result_min);
    const observed = { code, windows, workSeconds, reasons, failureReason: result?.failureReason, limit: policy.loopBodyLimitSec, abandonmentMin };
    ctx.recorder.event('review-body-time-limit', observed);
    const ok = code === 75 && windows.length === 2 && windows.every(ms => ms < 900000)
      && workSeconds.length === 2 && workSeconds.every(seconds => seconds > 317 && seconds < 900)
      && abandonmentMin === 15 && policy.loopBodyLimitSec! < 900 && policy.loopBodyLimitSec! < abandonmentMin * 60000 / 1000
      && reasons.length === 2 && reasons.every(r => r === 'time limit')
      && result?.failureReason === 'time limit';
    return ok ? { ok: true } : { ok: false, diff: `Expected two supervisor work budgets above 317s, limit below 900s and time limit failures; observed ${JSON.stringify(observed)}`, reason: 'remote timeout contract not proved' };
    } finally {
      if (priorLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = priorLedger;
      restore();
    }
  },
}];
