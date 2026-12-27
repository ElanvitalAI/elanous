import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { selectBackendFromConfig } from '../../../nexus/config/secrets/index.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { createFinanceAccountsRegistry } from '../../../graph-runner/capability-providers/finance-accounts.js';
import {
  connectFinanceAccount,
  createReadOnlyFinanceConnection,
  type CombinedAccountsView,
} from '../../../domains/finance-accounts-read-only.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINANCE-ACCOUNTS-READ-ONLY',
  title: 'A person connects their own Korea Investment and Toss accounts and sees holdings and trades together',
  async run(ctx) {
    setElanousConfigDir(ctx.universeRoot);
    selectBackendFromConfig();

    const plugin = await installPlugin(resolve(import.meta.dir, '../../../../plugins/finance'), {
      root: ctx.universeRoot,
      yes: true,
    });
    const graph = join(plugin.path, 'graph/accounts-read-only.yaml');
    const entry = (parse(readFileSync(graph, 'utf8')) as { entry: string }).entry;

    const kisAppKey = `CANARY-KIS-KEY-${ctx.seed}`;
    const kisAppSecret = `CANARY-KIS-SECRET-${ctx.seed}`;
    const kisAccount = '12345678-01';
    const tossClientId = `CANARY-TOSS-ID-${ctx.seed}`;
    const tossClientSecret = `CANARY-TOSS-SECRET-${ctx.seed}`;
    const tossAccountSeq = `TOSS-SEQ-${ctx.seed}999`;
    const kisToken = `CANARY-KIS-TOKEN-${ctx.seed}`;
    const tossToken = `CANARY-TOSS-TOKEN-${ctx.seed}`;

    const capturedLogs: string[] = [];
    const log = (event: string, meta?: Readonly<Record<string, unknown>>) => {
      capturedLogs.push(JSON.stringify({ event, meta }));
    };

    // C1 + C2: Connect Korea Investment and Toss accounts; keys stay in local vault only.
    const kisConnected = await connectFinanceAccount(
      { broker: 'kis', credentials: { appKey: kisAppKey, appSecret: kisAppSecret, account: kisAccount } },
      { log },
    );
    const tossConnected = await connectFinanceAccount(
      { broker: 'toss', credentials: { clientId: tossClientId, clientSecret: tossClientSecret, accountSeq: tossAccountSeq } },
      { log },
    );
    assert.equal(kisConnected.connected, true);
    assert.equal(kisConnected.readOnly, true);
    assert.equal(tossConnected.connected, true);
    assert.equal(tossConnected.readOnly, true);

    const vaultPath = join(ctx.universeRoot, 'secrets.json');
    assert.equal(statSync(vaultPath).mode & 0o777, 0o600, 'vault file must be owner-only 0600');
    const vaultRaw = readFileSync(vaultPath, 'utf8');
    assert.ok(vaultRaw.includes(kisAppKey), 'KIS key stored in local vault');
    assert.ok(vaultRaw.includes(tossClientSecret), 'Toss secret stored in local vault');

    // Real CLI path: status check reads metadata only without touching secrets.
    const statusCli = await simCli(
      ['graph', 'run', graph, '--json', '--input', JSON.stringify({ action: 'status' })],
      { allowPaths: [['graph', 'run']], stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot },
    );
    assert.equal(statusCli.exitCode, 0, statusCli.stderr);
    const statusState = JSON.parse(statusCli.stdout) as { status: string; nodes: Array<{ nodeId: string; output: string }> };
    assert.equal(statusState.status, 'done');

    // Fake outside broker HTTP endpoints only; no real network calls.
    const seenHosts: string[] = [];
    const seenUrls: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const parsed = new URL(url);
      seenHosts.push(parsed.host);
      seenUrls.push(url);

      if (parsed.host === 'openapi.koreainvestment.com:9443') {
        if (parsed.pathname === '/oauth2/tokenP') {
          return new Response(JSON.stringify({ access_token: kisToken, expires_in: 3600 }), { status: 200 });
        }
        if (parsed.pathname === '/uapi/domestic-stock/v1/trading/inquire-balance') {
          return new Response(JSON.stringify({
            rt_cd: '0',
            output1: [{
              pdno: '005930', prdt_name: 'Samsung Electronics',
              hldg_qty: '10', pchs_avg_pric: '70000', prpr: '75000', evlu_amt: '750000', evlu_pfls_amt: '50000',
            }],
          }), { status: 200 });
        }
        if (parsed.pathname === '/uapi/domestic-stock/v1/trading/inquire-daily-ccld') {
          return new Response(JSON.stringify({
            rt_cd: '0',
            output1: [{
              odno: `KIS-TRD-${ctx.seed}`, pdno: '005930', prdt_name: 'Samsung Electronics',
              sll_buy_dvsn_cd: '02', tot_ccld_qty: '5', avg_prvs: '72000', ord_dt: '20261224', ord_tmd: '093000',
            }],
          }), { status: 200 });
        }
      }

      if (parsed.host === 'openapi.tossinvest.com') {
        if (parsed.pathname === '/oauth2/token') {
          return new Response(JSON.stringify({ access_token: tossToken, expires_in: 3600 }), { status: 200 });
        }
        if (parsed.pathname === `/api/v1/accounts/${encodeURIComponent(tossAccountSeq)}/holdings`) {
          return new Response(JSON.stringify({
            result: [{
              symbol: 'AAPL', name: 'Apple Inc.',
              quantity: 3, averagePrice: 180, currentPrice: 200, marketValue: 600, unrealizedPnl: 60, currency: 'USD',
            }],
          }), { status: 200 });
        }
        if (parsed.pathname === `/api/v1/accounts/${encodeURIComponent(tossAccountSeq)}/trades`) {
          return new Response(JSON.stringify({
            result: [{
              tradeId: `TOSS-TRD-${ctx.seed}`, symbol: 'AAPL', name: 'Apple Inc.',
              side: 'buy', quantity: 3, price: 180, executedAt: '2026-12-23T15:00:00Z', currency: 'USD',
            }],
          }), { status: 200 });
        }
      }

      return new Response(JSON.stringify({ error: 'unexpected endpoint' }), { status: 404 });
    }) as typeof fetch;

    const readRun = await runGraph(graph, {
      runId: `read-${ctx.seed}`,
      quiet: true,
      input: { action: 'read' },
      deps: {
        root: ctx.universeRoot,
        log: (msg) => capturedLogs.push(msg),
        capabilityProviders: createFinanceAccountsRegistry(ctx.universeRoot, {
          fetcher,
          now: () => new Date('2026-12-25T00:00:00Z'),
          log,
        }),
      },
    });
    assert.equal(readRun.status, 'done');
    const rawOutput = readRun.nodes.find((n) => n.nodeId === entry)?.output;
    const parsedOutput = (typeof rawOutput === 'string' ? JSON.parse(rawOutput) : rawOutput) as { result: CombinedAccountsView };
    const view = parsedOutput.result;

    // C1: Both KIS and Toss holdings and trades are shown together.
    assert.equal(view.readOnly, true);
    assert.deepEqual(view.accounts.map((a) => a.broker), ['kis', 'toss']);
    assert.deepEqual(view.holdings.map((h) => [h.broker, h.symbol, h.quantity]), [
      ['kis', '005930', 10],
      ['toss', 'AAPL', 3],
    ]);
    assert.deepEqual(view.trades.map((t) => [t.broker, t.symbol, t.side]), [
      ['kis', '005930', 'buy'],
      ['toss', 'AAPL', 'buy'],
    ]);
    assert.deepEqual(view.totalsByCurrency, {
      KRW: { marketValue: 750000, unrealizedPnl: 50000 },
      USD: { marketValue: 600, unrealizedPnl: 60 },
    });

    // C2: Keys/tokens never reach any non-broker server, log, or AI text.
    const serializedAll = JSON.stringify({ statusCli, view, capturedLogs });
    for (const secret of [kisAppKey, kisAppSecret, tossClientId, tossClientSecret, kisToken, tossToken]) {
      assert.ok(!serializedAll.includes(secret), `secret leaked into output or logs: ${secret.slice(0, 10)}`);
      assert.ok(!view.summaryText.includes(secret), 'secret leaked into AI summary text');
    }
    assert.deepEqual(
      [...new Set(seenHosts)].sort(),
      ['openapi.koreainvestment.com:9443', 'openapi.tossinvest.com'],
      'keys only sent to official broker endpoints',
    );
    assert.ok(seenUrls.every((u) => !u.includes(kisAppKey) && !u.includes(tossClientSecret)), 'secrets never in URL query');

    // E1: Order calls through this connection (both graph CLI and connection API) are refused.
    const orderCli = await simCli(
      ['graph', 'run', graph, '--json', '--input', JSON.stringify({ action: 'order', order: { broker: 'kis', symbol: '005930', side: 'buy', quantity: 1 } })],
      { allowPaths: [['graph', 'run']], stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot },
    );
    assert.notEqual(orderCli.exitCode, 0, 'order call via graph must not exit 0');
    const orderState = JSON.parse(orderCli.stdout) as { status: string; nodes: Array<{ nodeId: string; error?: string; output?: string }> };
    assert.equal(orderState.status, 'failed', 'order call via graph must be refused');
    assert.match(`${JSON.stringify(orderState)}\n${orderCli.stderr}`, /refuses every order-placement call/i);

    const directConn = createReadOnlyFinanceConnection({ fetcher, log });
    const refused = await directConn.placeOrder({ broker: 'toss', symbol: 'AAPL', side: 'buy', quantity: 1 });
    assert.deepEqual(refused, {
      ok: false,
      refused: true,
      code: 'read-only-order-refused',
      reason: 'Read-only account connection refuses every order-placement call.',
    });
    assert.ok(!seenUrls.some((u) => /order/i.test(u)), 'no order endpoint was ever called');

    ctx.recorder.event('finance.accounts.read_only', {
      brokers: view.accounts.map((a) => a.broker),
      holdings: view.holdings.length,
      trades: view.trades.length,
      orderRefused: refused.refused,
    });
    return { ok: true };
  },
}];
