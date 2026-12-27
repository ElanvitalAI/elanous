// Partial evidence: invalid VTS orders must not reach the paper transport.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { Database } from 'bun:sqlite';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { simCli } from '../../in-process-cli.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { createFinancePaperRegistry } from '../../../graph-runner/capability-providers/finance-paper.js';
import { createKisVtsFixtureTransport, executeKisVtsOrder, loadKisVtsOrderPolicy } from '../../../domains/kis-vts-order-contract.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

/** The baseline checks are shared by the E1 edge scene and remain the source scene's checks. */
export async function runFinanceRulesOnPaperChecks(ctx: SimWorldScenarioContext): Promise<string> {
    const expectEqual = (part: string, observed: unknown, expected: unknown) => {
      assert.equal(observed, expected, `${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const expectDeepEqual = (part: string, observed: unknown, expected: unknown) => {
      assert.deepEqual(observed, expected, `${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const expectMatch = (part: string, observed: string, pattern: RegExp) => {
      assert.match(observed, pattern, `${part}: expected ${pattern.toString()}, observed ${JSON.stringify(observed)}`);
    };
    const plugin = await installPlugin(resolve(import.meta.dir, '../../../../plugins/finance'), { root: ctx.universeRoot, yes: true });
    const graph = join(plugin.path, 'graph/paper-rule.yaml');
    const entry = (parse(readFileSync(graph, 'utf8')) as { entry: string }).entry;
    const rule = { symbol: 'ABC', side: 'buy', quantity: 2, when: 'at-or-below', price: 100 };
    const run = async (id: string, price: number, runId = id) => runGraph(graph, { runId, quiet: true,
      input: { rule, event: { id, symbol: 'ABC', price } },
      deps: { root: ctx.universeRoot, log: () => {}, capabilityProviders: createFinancePaperRegistry(ctx.universeRoot) } });
    const cli = await simCli(['graph', 'run', graph, '--json', '--input', JSON.stringify({ rule, event: { id: `cli-${ctx.seed}`, symbol: 'ABC', price: 90 } })], { allowPaths: [['graph', 'run']], stateRoot: ctx.universeRoot });
    expectEqual('CLI exit code', cli.exitCode, 0);
    const cliState = JSON.parse(cli.stdout);
    expectEqual('CLI graph status', cliState.status, 'done');
    expectMatch('CLI hypothetical notional', cliState.nodes.find((n: { nodeId: string }) => n.nodeId === entry).output, /hypotheticalNotional.*180/);
    const matched = await run(`matched-${ctx.seed}`, 90);
    expectEqual('matched graph status', matched.status, 'done');
    const text = matched.nodes.find(n => n.nodeId === entry)?.output;
    const out = (typeof text === 'string' ? JSON.parse(text) : text) as { result: unknown };
    expectDeepEqual('matched decision', out.result, { matched: true, order: { eventId: `matched-${ctx.seed}`, symbol: 'ABC', side: 'buy', quantity: 2,
      assumedPrice: 90, hypotheticalNotional: 180, status: 'hypothetical' }, replayed: false });
    const skipped = await run(`skipped-${ctx.seed}`, 101);
    const skippedText = skipped.nodes.find(n => n.nodeId === entry)?.output;
    const skippedOut = (typeof skippedText === 'string' ? JSON.parse(skippedText) : skippedText) as { result: unknown };
    expectDeepEqual('skipped decision', skippedOut.result, { matched: false, order: null, replayed: false });
    const replay = await run(`matched-${ctx.seed}`, 90, `replay-${ctx.seed}`);
    const replayText = replay.nodes.find(n => n.nodeId === entry)?.output;
    const replayOut = (typeof replayText === 'string' ? JSON.parse(replayText) : replayText) as { result: { replayed: boolean } };
    expectEqual('duplicate event replay', replayOut.result.replayed, true);
    const ledger = new Database(join(ctx.universeRoot, 'finance/paper-rules.sqlite'), { readonly: true });
    expectDeepEqual('distinct decision count', ledger.query('SELECT count(*) AS n FROM decisions').get(), { n: 3 });
    ledger.close();
    const policy = { ...loadKisVtsOrderPolicy(), openDecisionId: 'DEC-KIS-VTS-Q4-OPEN' };
    const transport = createKisVtsFixtureTransport();
    const order = { clientOrderId: 'event-1', symbol: '005930', side: 'buy' as const, quantity: 1, price: 100,
      credentialRefs: ['cred:kis-vts.app_key', 'cred:kis-vts.app_secret', 'cred:kis-vts.account_no'] };
    const invalidId = await executeKisVtsOrder({ ...order, clientOrderId: ' ' }, policy, transport);
    const invalidSide = await executeKisVtsOrder({ ...order, side: 'unknown' as 'buy' }, policy, transport);
    expectEqual('empty event identity refused', invalidId.ok, false);
    expectEqual('unknown side refused', invalidSide.ok, false);
    expectEqual('invalid paper submissions', transport.submitted.length, 0);
    // Daily limit and loss limit durably stop rules until explicitly reopened.
    const day1 = '2026-12-28', day2 = '2026-12-29';
    const limited = await runGraph(graph, {
      runId: `limit-1-${ctx.seed}`, quiet: true,
      input: { rule, event: { id: `limit-1-${ctx.seed}`, symbol: 'ABC', price: 90, day: day1 }, limits: { dailyOrderLimit: 1 } },
      deps: { root: ctx.universeRoot, log: () => {}, capabilityProviders: createFinancePaperRegistry(ctx.universeRoot) },
    });
    expectEqual('daily-limit first run status', limited.status, 'done');
    const blockedDay = await runGraph(graph, {
      runId: `limit-2-${ctx.seed}`, quiet: true,
      input: { rule, event: { id: `limit-2-${ctx.seed}`, symbol: 'ABC', price: 90, day: day2 }, limits: { dailyOrderLimit: 1 } },
      deps: { root: ctx.universeRoot, log: () => {}, capabilityProviders: createFinancePaperRegistry(ctx.universeRoot) },
    });
    expectEqual('daily-limit blocked status', blockedDay.status, 'failed');
    const reopened = await runGraph(graph, {
      runId: `reopen-${ctx.seed}`, quiet: true,
      input: { action: 'reopen' },
      deps: { root: ctx.universeRoot, log: () => {}, capabilityProviders: createFinancePaperRegistry(ctx.universeRoot) },
    });
    expectEqual('explicit reopen status', reopened.status, 'done');
    const afterReopen = await runGraph(graph, {
      runId: `after-reopen-${ctx.seed}`, quiet: true,
      input: { rule, event: { id: `after-reopen-${ctx.seed}`, symbol: 'ABC', price: 90, day: day2, loss: 100 }, limits: { lossLimit: 100 } },
      deps: { root: ctx.universeRoot, log: () => {}, capabilityProviders: createFinancePaperRegistry(ctx.universeRoot) },
    });
    expectEqual('post-reopen status', afterReopen.status, 'done');
    const blockedLoss = await runGraph(graph, {
      runId: `blocked-loss-${ctx.seed}`, quiet: true,
      input: { rule, event: { id: `blocked-loss-${ctx.seed}`, symbol: 'ABC', price: 90, day: day2, loss: 0 }, limits: { lossLimit: 100 } },
      deps: { root: ctx.universeRoot, log: () => {}, capabilityProviders: createFinancePaperRegistry(ctx.universeRoot) },
    });
    expectEqual('loss-limit blocked status', blockedLoss.status, 'failed');
    ctx.recorder.event('paper.invalid-refused', { count: transport.submitted.length });
    return graph;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINANCE-RULES-ON-PAPER', title: 'Invalid paper orders are refused',
  async run(ctx) {
    await runFinanceRulesOnPaperChecks(ctx);
    return { ok: true };
  },
}];
