import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir } from '../elanous-config-dir.js';
import { selectBackendFromConfig } from '../nexus/config/secrets/index.js';
import {
  assertReadOnlyBrokerRequest,
  connectFinanceAccount,
  createReadOnlyFinanceConnection,
  disconnectFinanceAccount,
  getFinanceAccountsStatus,
  ReadOnlyOrderRefusedError,
} from './finance-accounts-read-only.js';

const CANARY_KIS_KEY = 'CANARY-KIS-APP-KEY-9f12a';
const CANARY_KIS_SECRET = 'CANARY-KIS-APP-SECRET-7c34b';
const CANARY_KIS_ACCOUNT = '12345678-01';
const CANARY_TOSS_ID = 'CANARY-TOSS-CLIENT-ID-4d89e';
const CANARY_TOSS_SECRET = 'CANARY-TOSS-CLIENT-SECRET-2a61f';
const CANARY_TOSS_SEQ = 'TOSS-ACC-998877';

let tempRoot = '';

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'finance-accounts-ro-'));
  setElanousConfigDir(tempRoot);
  selectBackendFromConfig();
});

afterEach(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

function createBrokerFixtureFetcher(seenHosts: string[], seenUrls: string[], seenBodies: string[]) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(url);
    seenHosts.push(parsed.host);
    seenUrls.push(url);
    if (init?.body) seenBodies.push(String(init.body));

    if (parsed.host === 'openapi.koreainvestment.com:9443') {
      if (parsed.pathname === '/oauth2/tokenP') {
        return new Response(JSON.stringify({ access_token: 'KIS-TOKEN-CANARY-1111', expires_in: 3600 }), { status: 200 });
      }
      if (parsed.pathname === '/uapi/domestic-stock/v1/trading/inquire-balance') {
        return new Response(JSON.stringify({
          rt_cd: '0',
          output1: [
            { pdno: '005930', prdt_name: 'Samsung Electronics', hldg_qty: '10', pchs_avg_pric: '70000', prpr: '75000', evlu_amt: '750000', evlu_pfls_amt: '50000' },
          ],
        }), { status: 200 });
      }
      if (parsed.pathname === '/uapi/domestic-stock/v1/trading/inquire-daily-ccld') {
        return new Response(JSON.stringify({
          rt_cd: '0',
          output1: [
            { odno: 'KIS-ORD-1', pdno: '005930', prdt_name: 'Samsung Electronics', sll_buy_dvsn_cd: '02', tot_ccld_qty: '5', avg_prvs: '72000', ord_dt: '20261224', ord_tmd: '093000' },
          ],
        }), { status: 200 });
      }
    }

    if (parsed.host === 'openapi.tossinvest.com') {
      if (parsed.pathname === '/oauth2/token') {
        return new Response(JSON.stringify({ access_token: 'TOSS-TOKEN-CANARY-2222', expires_in: 3600 }), { status: 200 });
      }
      if (parsed.pathname === `/api/v1/accounts/${encodeURIComponent(CANARY_TOSS_SEQ)}/holdings`) {
        return new Response(JSON.stringify({
          result: [
            { symbol: 'AAPL', name: 'Apple Inc.', quantity: 3, averagePrice: 180, currentPrice: 200, marketValue: 600, unrealizedPnl: 60, currency: 'USD' },
          ],
        }), { status: 200 });
      }
      if (parsed.pathname === `/api/v1/accounts/${encodeURIComponent(CANARY_TOSS_SEQ)}/trades`) {
        return new Response(JSON.stringify({
          result: [
            { tradeId: 'TOSS-TRD-1', symbol: 'AAPL', name: 'Apple Inc.', side: 'buy', quantity: 3, price: 180, executedAt: '2026-12-23T15:00:00Z', currency: 'USD' },
          ],
        }), { status: 200 });
      }
    }

    return new Response(JSON.stringify({ error: 'unexpected endpoint' }), { status: 404 });
  }) as typeof fetch;
}

describe('finance-accounts-read-only', () => {
  test('connects KIS and Toss in local vault and reads holdings and trades together without leaking secrets', async () => {
    const logs: string[] = [];
    const log = (event: string, meta?: Readonly<Record<string, unknown>>) => {
      logs.push(JSON.stringify({ event, meta }));
    };

    const kisConn = await connectFinanceAccount({
      broker: 'kis',
      credentials: { appKey: CANARY_KIS_KEY, appSecret: CANARY_KIS_SECRET, account: CANARY_KIS_ACCOUNT },
    }, { log });
    const tossConn = await connectFinanceAccount({
      broker: 'toss',
      credentials: { clientId: CANARY_TOSS_ID, clientSecret: CANARY_TOSS_SECRET, accountSeq: CANARY_TOSS_SEQ },
    }, { log });

    expect(kisConn).toMatchObject({ broker: 'kis', connected: true, readOnly: true, accountMask: '****7801' });
    expect(tossConn).toMatchObject({ broker: 'toss', connected: true, readOnly: true, accountMask: '****8877' });

    // Vault file exists locally with 0600 permissions.
    const secretsFile = join(tempRoot, 'secrets.json');
    expect(statSync(secretsFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(secretsFile, 'utf8')).toContain(CANARY_KIS_KEY);

    const status = await getFinanceAccountsStatus();
    expect(status.every((s) => s.connected && s.readOnly)).toBe(true);

    const seenHosts: string[] = [];
    const seenUrls: string[] = [];
    const seenBodies: string[] = [];
    const conn = createReadOnlyFinanceConnection({
      fetcher: createBrokerFixtureFetcher(seenHosts, seenUrls, seenBodies),
      now: () => new Date('2026-12-25T00:00:00Z'),
      log,
    });

    const view = await conn.readHoldingsAndTrades();
    expect(view.readOnly).toBe(true);
    expect(view.accounts).toHaveLength(2);
    expect(view.holdings).toHaveLength(2);
    expect(view.trades).toHaveLength(2);
    expect(view.totalsByCurrency).toEqual({
      KRW: { marketValue: 750000, unrealizedPnl: 50000 },
      USD: { marketValue: 600, unrealizedPnl: 60 },
    });

    // Keys and tokens never appear in logs, AI summaryText, or non-broker hosts.
    const allLogs = logs.join('\n');
    const serializedView = JSON.stringify(view);
    for (const secret of [CANARY_KIS_KEY, CANARY_KIS_SECRET, CANARY_TOSS_ID, CANARY_TOSS_SECRET, 'KIS-TOKEN-CANARY-1111', 'TOSS-TOKEN-CANARY-2222']) {
      expect(allLogs).not.toContain(secret);
      expect(serializedView).not.toContain(secret);
    }
    expect(new Set(seenHosts)).toEqual(new Set(['openapi.koreainvestment.com:9443', 'openapi.tossinvest.com']));
    expect(seenUrls.every((u) => !u.includes(CANARY_KIS_KEY) && !u.includes(CANARY_TOSS_SECRET))).toBe(true);

    // Repeated connect and disconnect stay consistent.
    await connectFinanceAccount({
      broker: 'kis',
      credentials: { appKey: CANARY_KIS_KEY, appSecret: CANARY_KIS_SECRET, account: '1234567801' },
    });
    const removed = await disconnectFinanceAccount('toss');
    expect(removed.disconnected).toBe(true);
    const afterDisconnect = await getFinanceAccountsStatus();
    expect(afterDisconnect.find((a) => a.broker === 'toss')?.connected).toBe(false);
    expect(afterDisconnect.find((a) => a.broker === 'kis')?.connected).toBe(true);
  });

  test('refuses every order-placement call and blocks order paths/TR-IDs', async () => {
    const calledUrls: string[] = [];
    const conn = createReadOnlyFinanceConnection({
      fetcher: (async (input: string | URL | Request) => {
        calledUrls.push(String(input));
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });

    for (const fn of [conn.placeOrder, conn.submitOrder, conn.executeOrder, conn.cancelOrder]) {
      const res = await fn({ broker: 'kis', symbol: '005930', side: 'buy', quantity: 1 });
      expect(res).toEqual({
        ok: false,
        refused: true,
        code: 'read-only-order-refused',
        reason: 'Read-only account connection refuses every order-placement call.',
      });
    }
    expect(calledUrls).toHaveLength(0);

    expect(() =>
      assertReadOnlyBrokerRequest('kis', 'https://openapi.koreainvestment.com:9443/uapi/domestic-stock/v1/trading/order-cash', 'TTTC0802U'),
    ).toThrow(ReadOnlyOrderRefusedError);
    expect(() =>
      assertReadOnlyBrokerRequest('toss', 'https://openapi.tossinvest.com/api/v1/orders'),
    ).toThrow(ReadOnlyOrderRefusedError);
    expect(() =>
      assertReadOnlyBrokerRequest('kis', 'https://evil.example.com/oauth2/tokenP'),
    ).toThrow('Unexpected Korea Investment host.');
  });

  test('handles empty holdings/trades and fails loudly on missing credentials or broker errors', async () => {
    const conn = createReadOnlyFinanceConnection({
      fetcher: async () => new Response('fail', { status: 500 }),
    });
    await expect(conn.readHoldingsAndTrades()).rejects.toThrow('No connected Korea Investment or Toss accounts in local vault');

    await connectFinanceAccount({
      broker: 'toss',
      credentials: { clientId: CANARY_TOSS_ID, clientSecret: CANARY_TOSS_SECRET, accountSeq: CANARY_TOSS_SEQ },
    });

    await expect(conn.readHoldingsAndTrades()).rejects.toThrow('toss request failed with HTTP 500');

    // 0 holdings and 0 trades is a valid empty response, not an error.
    const emptyConn = createReadOnlyFinanceConnection({
      fetcher: (async (input: string | URL | Request) => {
        const parsed = new URL(String(input));
        if (parsed.pathname === '/oauth2/token') {
          return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
        }
        return new Response(JSON.stringify({ result: [] }), { status: 200 });
      }) as typeof fetch,
    });
    const emptyView = await emptyConn.readHoldingsAndTrades({ brokers: ['toss'] });
    expect(emptyView.holdings).toEqual([]);
    expect(emptyView.trades).toEqual([]);
    expect(emptyView.totalsByCurrency).toEqual({});
  });

  test('keeps a minimal fetch failure explicit when the response has no HTTP status', async () => {
    await connectFinanceAccount({
      broker: 'toss',
      credentials: { clientId: CANARY_TOSS_ID, clientSecret: CANARY_TOSS_SECRET, accountSeq: CANARY_TOSS_SEQ },
    });
    const conn = createReadOnlyFinanceConnection({
      fetcher: async () => ({ ok: false, json: async () => ({}) }),
    });

    await expect(conn.readHoldingsAndTrades({ brokers: ['toss'] })).rejects.toThrow('toss request failed with HTTP unknown');
  });
});
