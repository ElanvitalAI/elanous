// Runtime evidence for the paths affected by the main type repairs. This does not replace semantic type checking.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { BrowserContract, parseContractPolicy } from '../../../browser-contract/contract.js';
import { setBrowserContract } from '../../../tool-runtime/browser-contract-runtimes.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { authorizeEpisodeCall, recordEpisodeCall, type CostReceipt } from '../../../kit/provider-pick/resolve.js';
import { buildImplementReport } from '../../../self-implement/off-diff-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-5FA9E92F0DD1-PROOF',
  title: 'Main type recovery paths remain intact',
  async run(ctx) {
    const root = ctx.universeRoot;
    const calls: string[] = [];
    const policy = parseContractPolicy();
    const body = Object.values(policy.bodies).find(b => b.kind === 'tools' && b.session === 'machine');
    if (!body || body.kind !== 'tools') return simWorldFailure('Expected a machine tools body, found none.');
    setBrowserContract(new BrowserContract(policy, {
      present: name => name === body.id, visitDriver: async () => null,
      now: () => 1700000000000, shotPath: () => join(root, 'shot.png'), configDir: () => root,
      runTool: async tool => { calls.push(tool); return { ok: true }; },
    }));
    try {
      const path = join(root, 'browser-proof.yaml');
      writeFileSync(path, `apiVersion: elanous.dev/graph/v2
graph: { id: browser-proof, version: 1.0.0, layer: flow, purpose: Browser action }
entry: click
nodes:
  - id: click
    type: store
    requires: web.browser@1
    with: { action: click, args: { selector: '#submit' } }
edges:
  - { from: click, on: outcome, map: { done: done, failed: failed, needs-human: failed } }
terminal: [done, failed]
`);
      writeFileSync(join(root, 'recipes.yaml'), '{}');
      const state = await runGraph(path, { runId: 'proof-browser', deps: { root }, quiet: true });
      const receipts = new StepLedger(root, parseWorldPolicy()).list();
      if (state.status !== 'done' || calls.length !== 1 || receipts.length !== 1 || receipts[0]?.status !== 'ok') {
        return simWorldFailure(`Browser expected done, one call and one ok receipt; got ${JSON.stringify({ status: state.status, calls, receipts })}.`);
      }
      const rows: CostReceipt[] = [];
      const ledger = {
        reserve: async (row: CostReceipt) => { rows.push(row); },
        finish: async (id: string, actual: number | null, artifactId: string) => {
          const row = rows.find(item => item.callId === id);
          if (!row) throw new Error('Missing reservation');
          Object.assign(row, { actual, artifactId });
        },
      };
      const receipt: CostReceipt = { callId: 'call-1', episodeId: 'episode-1', provider: 'fixture', model: 'fixture', source: 'seat', estimate: 0.75, actual: 0.5, version: '1', artifactId: 'artifact-1', ledger };
      const request = { ...receipt, budget: { limit: 2, spent: 0 }, shotApproved: true, card: async () => false };
      const decision = await authorizeEpisodeCall(request);
      await recordEpisodeCall(receipt);
      const denied = await authorizeEpisodeCall({ ...request, ledger: null });
      if (!decision.allowed || denied.allowed || denied.reason !== 'ledger' || rows.length !== 1 || rows[0]?.actual !== 0.5) {
        return simWorldFailure(`Cost expected authorized, one receipt at 0.5 and missing-ledger denial; got ${JSON.stringify({ decision, denied, rows })}.`);
      }
      const report = buildImplementReport('RESULT: 1 pass · 0 fail', { changed: false, toolCalls: 1, reached: true, timedOut: false });
      if (!report.summary.includes('1 pass') || !report.abortReason) return simWorldFailure(`Expected child summary and classified abort, got ${JSON.stringify(report)}.`);
      ctx.recorder.event('recovery-paths', { browser: state.status, calls: calls.length, receipts: receipts.length, cost: rows[0]?.actual, missingLedger: denied.reason, childSummary: report.summary.includes('1 pass') });
      return { ok: true };
    } finally { setBrowserContract(null); }
  },
}];
