import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { Database } from 'bun:sqlite';
import { simCli } from '../../in-process-cli.js';
import { runFinanceRulesOnPaperChecks } from './finance-rules-on-paper.js';
import { createKisVtsFixtureTransport, executeKisVtsOrder, loadKisVtsOrderPolicy } from '../../../domains/kis-vts-order-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-FINANCE-RULES-ON-PAPER-E1',
  title: 'A day limit or a loss limit stops paper rules until reopened',
  async run(ctx) {
    // Preserve every old-scene check first, in the same isolated universe and through its shipped entry point.
    const graph = await runFinanceRulesOnPaperChecks(ctx);
    const entry = (parse(readFileSync(graph, 'utf8')) as { entry: string }).entry;
    const rule = { symbol: 'ABC', side: 'buy', quantity: 2, when: 'at-or-below', price: 100 };
    const expectEqual = (part: string, observed: unknown, expected: unknown) => {
      assert.equal(observed, expected, `${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const expectMatch = (part: string, observed: string, pattern: RegExp, expected = pattern.toString()) => {
      assert.match(observed, pattern, `${part}: expected ${expected}, observed ${JSON.stringify(observed)}`);
    };
    // The old scene deliberately ends with a stopped ledger; reopen through the shipped entry before E1's independent limit checks.
    const reset = await simCli(['graph', 'run', graph, '--json', '--input', JSON.stringify({ action: 'reopen' })], {
      allowPaths: [['graph', 'run']], stateRoot: ctx.universeRoot,
    });
    expectEqual('E1 setup reopen exit code', reset.exitCode, 0);
    const runCli = async (payload: unknown, expectOk = true) => {
      const cli = await simCli(['graph', 'run', graph, '--json', '--input', JSON.stringify(payload)], {
        allowPaths: [['graph', 'run']],
        stateRoot: ctx.universeRoot,
      });
      if (expectOk) expectEqual('CLI exit code', cli.exitCode, 0);
      else expectEqual('stopped paper rule exit code', cli.exitCode === 0, false);
      const parsed = JSON.parse(cli.stdout) as { status: string; nodes: Array<{ nodeId: string; status: string; output?: string; error?: string }> };
      return { ...parsed, stderr: cli.stderr };
    };

    // 1. Daily limit stops rules on cap and keeps them stopped across days until reopened.
    const day1 = '2026-12-25', day2 = '2026-12-26';
    const d1 = await runCli({ rule, event: { id: `d1-${ctx.seed}`, symbol: 'ABC', price: 90, day: day1 }, limits: { dailyOrderLimit: 1 } });
    expectEqual('daily-limit first event status', d1.status, 'done');
    const d1Out = JSON.parse(d1.nodes.find(n => n.nodeId === entry)?.output ?? '{}') as { result: { matched: boolean; replayed: boolean } };
    expectEqual('daily-limit first event matched', d1Out.result.matched, true);
    expectEqual('daily-limit first event replay flag', d1Out.result.replayed, false);

    // Duplicate event replay remains intact.
    const d1Replay = await runCli({ rule, event: { id: `d1-${ctx.seed}`, symbol: 'ABC', price: 90, day: day1 }, limits: { dailyOrderLimit: 1 } });
    expectEqual('daily-limit duplicate status', d1Replay.status, 'done');
    const d1ReplayOut = JSON.parse(d1Replay.nodes.find(n => n.nodeId === entry)?.output ?? '{}') as { result: { replayed: boolean } };
    expectEqual('daily-limit duplicate replay flag', d1ReplayOut.result.replayed, true);

    // Second event on day1 and next-day event on day2 are both stopped.
    const d2SameDay = await runCli({ rule, event: { id: `d2-${ctx.seed}`, symbol: 'ABC', price: 90, day: day1 }, limits: { dailyOrderLimit: 1 } }, false);
    expectEqual('daily-limit same-day status', d2SameDay.status, 'failed');
    expectMatch('daily-limit same-day reason', `${JSON.stringify(d2SameDay)}\n${d2SameDay.stderr}`, /daily_limit/);

    const d2NextDay = await runCli({ rule, event: { id: `d3-${ctx.seed}`, symbol: 'ABC', price: 90, day: day2 }, limits: { dailyOrderLimit: 1 } }, false);
    expectEqual('daily-limit next-day status', d2NextDay.status, 'failed');
    expectMatch('daily-limit next-day reason', `${JSON.stringify(d2NextDay)}\n${d2NextDay.stderr}`, /daily_limit/);

    // Explicit reopen via the shipped entry point resumes execution.
    const reopen1 = await runCli({ action: 'reopen' });
    expectEqual('daily-limit reopen status', reopen1.status, 'done');
    const reopen1Out = JSON.parse(reopen1.nodes.find(n => n.nodeId === entry)?.output ?? '{}') as { result: { reopened: boolean; stopped: boolean } };
    expectEqual('daily-limit reopened flag', reopen1Out.result.reopened, true);
    expectEqual('daily-limit stopped flag after reopen', reopen1Out.result.stopped, false);

    // Recheck the legacy complete hypothetical decision after the daily stop and reopen.
    const postDay = await runCli({ rule, event: { id: `post-day-${ctx.seed}`, symbol: 'ABC', price: 90, day: day2 } });
    const postDayResult = JSON.parse(postDay.nodes.find(n => n.nodeId === entry)?.output ?? '{}').result;
    const expectedDay = { matched: true, order: { eventId: `post-day-${ctx.seed}`, symbol: 'ABC', side: 'buy', quantity: 2, assumedPrice: 90, hypotheticalNotional: 180, status: 'hypothetical' }, replayed: false };
    assert.deepEqual(postDayResult, expectedDay, `post-day decision: expected ${JSON.stringify(expectedDay)}, observed ${JSON.stringify(postDayResult)}`);

    // 2. Loss limit stops rules on cap and keeps them stopped until explicitly reopened.
    const l1 = await runCli({ rule, event: { id: `l1-${ctx.seed}`, symbol: 'ABC', price: 90, day: day2, loss: 100 }, limits: { lossLimit: 100 } });
    expectEqual('loss-limit first event status', l1.status, 'done');
    const l2 = await runCli({ rule, event: { id: `l2-${ctx.seed}`, symbol: 'ABC', price: 90, day: '2026-12-27', loss: 0 }, limits: { lossLimit: 100 } }, false);
    expectEqual('loss-limit blocked status', l2.status, 'failed');
    expectMatch('loss-limit blocked reason', `${JSON.stringify(l2)}\n${l2.stderr}`, /loss_limit/);

    const reopen2 = await runCli({ action: 'reopen' });
    expectEqual('loss-limit reopen status', reopen2.status, 'done');
    const l3 = await runCli({ rule, event: { id: `l3-${ctx.seed}`, symbol: 'ABC', price: 90, day: '2026-12-27', loss: 10 }, limits: { lossLimit: 100 } });
    expectEqual('loss-limit post-reopen status', l3.status, 'done');

    const postLossResult = JSON.parse(l3.nodes.find(n => n.nodeId === entry)?.output ?? '{}').result;
    const expectedLoss = { matched: true, order: { eventId: `l3-${ctx.seed}`, symbol: 'ABC', side: 'buy', quantity: 2, assumedPrice: 90, hypotheticalNotional: 180, status: 'hypothetical' }, replayed: false };
    assert.deepEqual(postLossResult, expectedLoss, `post-loss decision: expected ${JSON.stringify(expectedLoss)}, observed ${JSON.stringify(postLossResult)}`);
    const skipped = await runCli({ rule, event: { id: `post-loss-skip-${ctx.seed}`, symbol: 'ABC', price: 101, day: '2026-12-27' } });
    const skippedResult = JSON.parse(skipped.nodes.find(n => n.nodeId === entry)?.output ?? '{}').result;
    const expectedSkipped = { matched: false, order: null, replayed: false };
    assert.deepEqual(skippedResult, expectedSkipped, `post-loss skipped decision: expected ${JSON.stringify(expectedSkipped)}, observed ${JSON.stringify(skippedResult)}`);
    const replay = await runCli({ rule, event: { id: `l3-${ctx.seed}`, symbol: 'ABC', price: 90, day: '2026-12-27', loss: 10 }, limits: { lossLimit: 100 } });
    const replayResult = JSON.parse(replay.nodes.find(n => n.nodeId === entry)?.output ?? '{}').result;
    expectEqual('post-loss duplicate event replay', replayResult.replayed, true);

    const ledger = new Database(join(ctx.universeRoot, 'finance/paper-rules.sqlite'), { readonly: true });
    expectEqual('old plus E1 distinct decision count', (ledger.query('SELECT count(*) AS n FROM decisions').get() as { n: number }).n, 10);
    ledger.close();

    // Run each legacy promise again after each independently induced stop and reopen.
    // New event IDs keep the old ledger intact and make the count independent of earlier runs.
    const legacyAfter = async (phase: 'day' | 'loss', date: string, nextDate: string) => {
      const id = (name: string) => `legacy-after-${phase}-${name}-${ctx.seed}`;
      const input = (name: string, price: number, day = date) => ({ rule, event: { id: id(name), symbol: 'ABC', price, day } });
      const result = (state: Awaited<ReturnType<typeof runCli>>) => JSON.parse(state.nodes.find(n => n.nodeId === entry)?.output ?? '{}').result;
      const deep = (name: string, observed: unknown, expected: unknown) =>
        assert.deepEqual(observed, expected, `${phase} ${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      const cli = await runCli(input('cli', 90));
      expectEqual(`${phase} legacy CLI status`, cli.status, 'done');
      expectMatch(`${phase} legacy CLI hypothetical notional`, cli.nodes.find(n => n.nodeId === entry)?.output ?? '', /hypotheticalNotional.*180/);
      const matched = await runCli(input('matched', 90));
      expectEqual(`${phase} legacy matched status`, matched.status, 'done');
      deep('legacy matched decision', result(matched), { matched: true, order: { eventId: id('matched'), symbol: 'ABC', side: 'buy', quantity: 2, assumedPrice: 90, hypotheticalNotional: 180, status: 'hypothetical' }, replayed: false });
      const skipped = await runCli(input('skipped', 101));
      deep('legacy skipped decision', result(skipped), { matched: false, order: null, replayed: false });
      const replay = await runCli(input('matched', 90));
      expectEqual(`${phase} legacy duplicate event replay`, result(replay).replayed, true);
      const db = new Database(join(ctx.universeRoot, 'finance/paper-rules.sqlite'), { readonly: true });
      try {
        const row = db.query('SELECT count(*) AS n FROM decisions WHERE event_id IN (?, ?, ?)').get(id('cli'), id('matched'), id('skipped')) as { n: number };
        expectEqual(`${phase} legacy distinct decision count`, row.n, 3);
      } finally { db.close(); }
      const policy = { ...loadKisVtsOrderPolicy(), openDecisionId: 'DEC-KIS-VTS-Q4-OPEN' };
      const transport = createKisVtsFixtureTransport();
      const order = { clientOrderId: 'event-1', symbol: '005930', side: 'buy' as const, quantity: 1, price: 100,
        credentialRefs: ['cred:kis-vts.app_key', 'cred:kis-vts.app_secret', 'cred:kis-vts.account_no'] };
      const invalidId = await executeKisVtsOrder({ ...order, clientOrderId: ' ' }, policy, transport);
      const invalidSide = await executeKisVtsOrder({ ...order, side: 'unknown' as 'buy' }, policy, transport);
      expectEqual(`${phase} legacy empty event identity refused`, invalidId.ok, false);
      expectEqual(`${phase} legacy unknown side refused`, invalidSide.ok, false);
      expectEqual(`${phase} legacy invalid paper submissions`, transport.submitted.length, 0);
      // Use a fresh date for the one-order cap; previous matched orders must not affect it.
      const dayLimit = await runCli({ ...input('limit', 90, nextDate), limits: { dailyOrderLimit: 1 } });
      expectEqual(`${phase} legacy daily-limit first status`, dayLimit.status, 'done');
      const dayBlocked = await runCli({ ...input('day-blocked', 90, nextDate), limits: { dailyOrderLimit: 1 } }, false);
      expectEqual(`${phase} legacy daily-limit blocked status`, dayBlocked.status, 'failed');
      const opened = await runCli({ action: 'reopen' });
      expectEqual(`${phase} legacy explicit reopen status`, opened.status, 'done');
      const lossLimit = await runCli({ rule, event: { id: id('loss'), symbol: 'ABC', price: 90, day: nextDate, loss: 100 }, limits: { lossLimit: 100 } });
      expectEqual(`${phase} legacy post-reopen status`, lossLimit.status, 'done');
      const lossBlocked = await runCli({ rule, event: { id: id('loss-blocked'), symbol: 'ABC', price: 90, day: nextDate, loss: 0 }, limits: { lossLimit: 100 } }, false);
      expectEqual(`${phase} legacy loss-limit blocked status`, lossBlocked.status, 'failed');
    };
    // l3 already follows a loss limit and reopening; independently create a daily stop too.
    const setupDay = await runCli({ rule, event: { id: `legacy-day-setup-${ctx.seed}`, symbol: 'ABC', price: 90, day: '2031-01-01' }, limits: { dailyOrderLimit: 1 } });
    expectEqual('legacy day setup status', setupDay.status, 'done');
    const setupDayBlocked = await runCli({ rule, event: { id: `legacy-day-blocked-${ctx.seed}`, symbol: 'ABC', price: 90, day: '2031-01-01' }, limits: { dailyOrderLimit: 1 } }, false);
    expectEqual('legacy day setup blocked status', setupDayBlocked.status, 'failed');
    expectEqual('legacy day setup reopen status', (await runCli({ action: 'reopen' })).status, 'done');
    await legacyAfter('day', '2031-01-02', '2031-01-03');
    // legacyAfter ends at a loss stop: reopen it and repeat every legacy promise.
    expectEqual('legacy loss setup reopen status', (await runCli({ action: 'reopen' })).status, 'done');
    await legacyAfter('loss', '2031-01-04', '2031-01-05');

    ctx.recorder.event('finance.paper-limits', { seed: ctx.seed, ok: true });
    return { ok: true };
  },
}];
