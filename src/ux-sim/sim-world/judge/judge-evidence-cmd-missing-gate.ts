import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick } from '../../../judge-butler/body.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { createFileCapsuleSignSink, readCapsuleReceipts } from '../../../kit/loop-scale-out/capsule-executor.js';
import { loadScaleState } from '../../../kit/loop-scale-out/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { judgeQueueItems, scaleDispatchAndExecute } from '../../../loop-agent/v3/scale-dispatch.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-EVIDENCE-CMD-MISSING-GATE',
  title: 'Block cells without evidence commands before capsule admission and return them once',
  async run(ctx) {
    const agent = lintAgentDir(join(repo, 'graphs/loop-agents/judge-butler'), { triggersDir: join(repo, 'graphs/triggers') }).compiled;
    if (!agent?.scale) throw new Error('Judge-butler scale policy unavailable');
    const now = new Date('2026-12-03T12:00:00Z');
    const registry = new WorkerRegistryStore(join(ctx.universeRoot, 'workers.sqlite'), () => now);
    try {
      const cells: CellIn[] = [
        { id: 'NO-COMMAND-E4', status: 'yellow', owner: 'TC', title: 'Missing evidence', doneCriterion: 'Confirm the result' },
        { id: 'WITH-COMMAND-E4', status: 'yellow', owner: 'TC', title: 'Runnable evidence', doneCriterion: 'Completion evidence: bun test src/judge-butler/judge-door-guard.sim.test.ts' },
      ];
      const requests: { to: string; body: string }[] = [];
      const tick = (at: Date) => runTick({
        now: at, version: '0.4.5', cells, prFacts: new Map(), holds: [], blocks: [], hands: [],
      }, {
        memory: fileMemory(ctx.universeRoot),
        merged: new Set(),
        readCell: id => cells.find(cell => cell.id === id) ?? null,
        freshFacts: () => new Map(),
        sign: () => { throw new Error('Unexpected board signature'); },
        expireHolds: () => [],
        answerHand: () => null,
        escalateHand: () => null,
        post: (_key, to, body) => requests.push({ to, body }),
      });
      const ledgerPath = join(ctx.universeRoot, 'capsule-receipts.jsonl');
      const executed: string[] = [];
      const signSink = createFileCapsuleSignSink({
        signerId: 'SIM-JUDGE', stateRoot: ctx.universeRoot, agentId: agent.id,
      });
      const pass = async (at: Date) => {
        const report = await tick(at);
        const nowMs = at.getTime();
        const dispatch = await scaleDispatchAndExecute({
          agent, registry, nowMs, incoming: () => judgeQueueItems(report, nowMs, 120_000),
          hosts: () => [{ name: 'sim-host', freeSlots: 4, healthy: true }],
          budgetGate: { authorize: () => ({ ok: true }) },
          supplyLanes: () => null, kindCaps: () => ({}), postCard: () => {},
          reconcile: true, now: () => nowMs,
          runner: { run: async ({ lease, invocation }) => {
            executed.push(lease.item.cell);
            return { ok: true, exitCode: 0, summary: `Synthetic ${invocation.door} execution` };
          } },
          signSink,
          ledgerPath,
        });
        return { report, dispatch };
      };
      const first = await pass(now);
      const second = await pass(new Date(now.getTime() + 60_000));
      const ledger = loadScaleState(registry, agent.id);
      const receipts = readCapsuleReceipts(ledgerPath);
      const signedPath = join(ctx.universeRoot, 'loop-agents', agent.id, 'signed-capsules.jsonl');
      const signed = readFileSync(signedPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const returns = requests.filter(({ body }) => body.startsWith('Evidence command missing for '));
      const cases = fileMemory(ctx.universeRoot).cases().filter(row => row.kind === 'evidence-command-return');
      const duplicateReturns = returns.length - new Set(returns.map(({ to, body }) => `${to}:${body}`)).size;
      const coverage = [first.report, second.report].map(({ capsuleEvidence: kpi }) =>
        kpi?.candidates ? kpi.withCommand / kpi.candidates : null);
      ctx.recorder.event('admission:observed', {
        first: first.report, second: second.report, ledger, receipts, executed, signed, returns, cases, duplicateReturns, coverage,
      });
      if (duplicateReturns !== 0 || JSON.stringify(returns.map(row => row.to).sort()) !== '["BRD","TC"]' ||
          returns.some(row => !row.body.startsWith('Evidence command missing for NO-COMMAND-E4.')) ||
          first.report.scaleQueue?.some(row => row.cell === 'NO-COMMAND-E4') ||
          second.report.scaleQueue?.some(row => row.cell === 'NO-COMMAND-E4') ||
          executed.includes('NO-COMMAND-E4')) {
        return { ok: false, diff: 'The missing-command cell must stay out of capsules and reach its owner and BRD once each' };
      }
      const receipt = receipts[0];
      if (executed.join(',') !== 'WITH-COMMAND-E4' || signed.length !== 1 ||
          signed[0]?.cell !== 'WITH-COMMAND-E4' || signed[0]?.signerId !== 'SIM-JUDGE' ||
          signed[0]?.workKind !== 'e4-run' || signed[0]?.shardKey !== receipt?.shardKey ||
          receipts.length !== 1 || receipt?.cell !== 'WITH-COMMAND-E4' ||
          receipt.workKind !== 'e4-run' || !receipt.signed ||
          first.dispatch.leased !== 1 || second.dispatch.leased !== 0) {
        return { ok: false, diff: 'Only the command-bearing cell must execute and sign one E4 capsule across both ticks' };
      }
      if (coverage.some(rate => rate !== 0.5) ||
          [first.report, second.report].some(({ capsuleEvidence: kpi }) =>
            kpi?.candidates !== 2 || kpi.withCommand !== 1 || kpi.blocked !== 1) ||
          JSON.stringify(cases.map(row => row.extra?.to).sort()) !== '["BRD","TC"]' ||
          cases.some(row => row.subject !== 'NO-COMMAND-E4' || !row.why.startsWith('Evidence command missing for NO-COMMAND-E4.')) ||
          ledger?.committed.length !== 1 || ledger.committed[0] !== receipt.shardKey) {
        return { ok: false, diff: 'The ledger and capsule receipt must agree on two candidates, one blocked cell and one admission' };
      }
      return { ok: true };
    } finally {
      registry.close();
    }
  },
}];
