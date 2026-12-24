// MKT-VTS-ORDER-CONTRACT (0.4.13 P2) — tests KIS VTS paper-order contract:
// decision lock, VTS fixture order roundtrip, and strict refusal of real KIS secrets & real host.
import { describe, expect, test } from 'bun:test';
import {
  createKisVtsFixtureTransport,
  executeKisVtsOrder,
  loadKisVtsOrderPolicy,
} from './kis-vts-order-contract.js';

const VTS_CREDS = [
  'cred:kis-vts.app_key',
  'cred:kis-vts.app_secret',
  'cred:kis-vts.account_no',
];

describe('MKT-VTS-ORDER-CONTRACT — cred:kis-vts.* isolation & fixture roundtrip', () => {
  test('shipped YAML defaults to open_decision_id: null and refuses fail-closed with 0 transport calls', async () => {
    const policy = loadKisVtsOrderPolicy();
    expect(policy.openDecisionId).toBeNull();
    const transport = createKisVtsFixtureTransport();

    const res = await executeKisVtsOrder(
      {
        clientOrderId: 'ord-locked',
        symbol: '005930',
        side: 'buy',
        quantity: 1,
        price: 75_000,
        credentialRefs: VTS_CREDS,
      },
      policy,
      transport,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('contract-locked-pending-decision');
    expect(transport.submitted).toEqual([]);
  });

  test('opened contract completes VTS fixture order roundtrip with cred:kis-vts.* only', async () => {
    const policy = { ...loadKisVtsOrderPolicy(), openDecisionId: 'DEC-KIS-VTS-Q4-OPEN' };
    const transport = createKisVtsFixtureTransport();

    const res = await executeKisVtsOrder(
      {
        clientOrderId: 'ord-001',
        symbol: '005930',
        side: 'buy',
        quantity: 2,
        price: 75_000,
        credentialRefs: VTS_CREDS,
      },
      policy,
      transport,
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.contractId).toBe('kis-vts.order@1');
      expect(res.decisionId).toBe('DEC-KIS-VTS-Q4-OPEN');
      expect(res.orderId).toBe('VTS-ord-001-1');
      expect(res.trId).toBe('VTTC0802U');
      expect(res.host).toBe('openapivts.koreainvestment.com:29443');
    }
    expect(transport.submitted.length).toBe(1);
  });

  test('calling with real KIS credentials or real KIS host is strictly refused (0 transport calls)', async () => {
    const policy = { ...loadKisVtsOrderPolicy(), openDecisionId: 'DEC-KIS-VTS-Q4-OPEN' };
    const transport = createKisVtsFixtureTransport();

    // Real KIS credential ref -> refused!
    const realCredAttempt = await executeKisVtsOrder(
      {
        clientOrderId: 'ord-real-cred',
        symbol: '005930',
        side: 'buy',
        quantity: 1,
        price: 75_000,
        credentialRefs: ['cred:kis.app_key', 'cred:kis.app_secret', 'cred:kis-vts.account_no'],
      },
      policy,
      transport,
    );
    expect(realCredAttempt.ok).toBe(false);
    if (!realCredAttempt.ok) expect(realCredAttempt.code).toBe('forbidden-real-credential');

    // Real KIS host -> refused!
    const realHostAttempt = await executeKisVtsOrder(
      {
        clientOrderId: 'ord-real-host',
        symbol: '005930',
        side: 'sell',
        quantity: 1,
        price: 75_000,
        host: 'openapi.koreainvestment.com:9443',
        credentialRefs: VTS_CREDS,
      },
      policy,
      transport,
    );
    expect(realHostAttempt.ok).toBe(false);
    if (!realHostAttempt.ok) expect(realHostAttempt.code).toBe('forbidden-real-host');

    expect(transport.submitted).toEqual([]);
  });
});

test('invalid paper order identity and side never reach transport', async () => {
  const policy = { ...loadKisVtsOrderPolicy(), openDecisionId: 'DEC-KIS-VTS-Q4-OPEN' };
  const transport = createKisVtsFixtureTransport();
  const order = { clientOrderId: 'event-1', symbol: '005930', side: 'buy' as const, quantity: 1, price: 100, credentialRefs: VTS_CREDS };
  for (const bad of [{ ...order, clientOrderId: '  ' }, { ...order, side: 'unknown' as 'buy' }]) {
    const result = await executeKisVtsOrder(bad, policy, transport);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('invalid-order-input');
  }
  expect(transport.submitted).toEqual([]);
});
