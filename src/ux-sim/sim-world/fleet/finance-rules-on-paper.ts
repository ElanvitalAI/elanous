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
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINANCE-RULES-ON-PAPER', title: 'Invalid paper orders are refused',
  async run(ctx) {
    const plugin = await installPlugin(resolve(import.meta.dir, '../../../../plugins/finance'), { root: ctx.universeRoot, yes: true });
    const graph = join(plugin.path, 'graph/paper-rule.yaml');
    const entry = (parse(readFileSync(graph, 'utf8')) as { entry: string }).entry;
    const rule = { symbol: 'ABC', side: 'buy', quantity: 2, when: 'at-or-below', price: 100 };
    const run = async (id: string, price: number, runId = id) => runGraph(graph, { runId, quiet: true,
      input: { rule, event: { id, symbol: 'ABC', price } },
      deps: { root: ctx.universeRoot, log: () => {}, capabilityProviders: createFinancePaperRegistry(ctx.universeRoot) } });
    const cli = await simCli(['graph', 'run', graph, '--json', '--input', JSON.stringify({ rule, event: { id: `cli-${ctx.seed}`, symbol: 'ABC', price: 90 } })], { allowPaths: [['graph', 'run']], stateRoot: ctx.universeRoot });
    assert.equal(cli.exitCode, 0, cli.stderr);
    const cliState = JSON.parse(cli.stdout);
    assert.equal(cliState.status, 'done');
    assert.match(cliState.nodes.find((n: { nodeId: string }) => n.nodeId === entry).output, /hypotheticalNotional.*180/);
    const matched = await run(`matched-${ctx.seed}`, 90);
    assert.equal(matched.status, 'done');
    const text = matched.nodes.find(n => n.nodeId === entry)?.output;
    const out = (typeof text === 'string' ? JSON.parse(text) : text) as { result: unknown };
    assert.deepEqual(out.result, { matched: true, order: { eventId: `matched-${ctx.seed}`, symbol: 'ABC', side: 'buy', quantity: 2,
      assumedPrice: 90, hypotheticalNotional: 180, status: 'hypothetical' }, replayed: false });
    const skipped = await run(`skipped-${ctx.seed}`, 101);
    const skippedText = skipped.nodes.find(n => n.nodeId === entry)?.output;
    const skippedOut = (typeof skippedText === 'string' ? JSON.parse(skippedText) : skippedText) as { result: unknown };
    assert.deepEqual(skippedOut.result, { matched: false, order: null, replayed: false });
    const replay = await run(`matched-${ctx.seed}`, 90, `replay-${ctx.seed}`);
    const replayText = replay.nodes.find(n => n.nodeId === entry)?.output;
    const replayOut = (typeof replayText === 'string' ? JSON.parse(replayText) : replayText) as { result: { replayed: boolean } };
    assert.equal(replayOut.result.replayed, true, 'same event reuses its decision');
    const ledger = new Database(join(ctx.universeRoot, 'finance/paper-rules.sqlite'), { readonly: true });
    assert.deepEqual(ledger.query('SELECT count(*) AS n FROM decisions').get(), { n: 3 }, 'one record per distinct event');
    ledger.close();
    const policy = { ...loadKisVtsOrderPolicy(), openDecisionId: 'DEC-KIS-VTS-Q4-OPEN' };
    const transport = createKisVtsFixtureTransport();
    const order = { clientOrderId: 'event-1', symbol: '005930', side: 'buy' as const, quantity: 1, price: 100,
      credentialRefs: ['cred:kis-vts.app_key', 'cred:kis-vts.app_secret', 'cred:kis-vts.account_no'] };
    const invalidId = await executeKisVtsOrder({ ...order, clientOrderId: ' ' }, policy, transport);
    const invalidSide = await executeKisVtsOrder({ ...order, side: 'unknown' as 'buy' }, policy, transport);
    assert.equal(invalidId.ok, false, 'empty event identity refused');
    assert.equal(invalidSide.ok, false, 'unknown side refused');
    assert.equal(transport.submitted.length, 0, 'no invalid paper orders submitted');
    ctx.recorder.event('paper.invalid-refused', { count: transport.submitted.length });
    return { ok: true };
  },
}];
