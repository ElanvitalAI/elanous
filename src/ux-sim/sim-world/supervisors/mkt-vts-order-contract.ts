// SIM-WORLD supervisors · MKT-VTS-ORDER-CONTRACT (0.4.13 P2):
// Verifies across seeds 1-5 on legacy & graph engines:
//   1. Default policy (open_decision_id: null) fails closed
//   2. Opened policy completes 1 VTS fixture order roundtrip using cred:kis-vts.*
//   3. Real KIS secret (`cred:kis.app_key`) and real KIS host are strictly refused with 0 submissions
import {
  createKisVtsFixtureTransport,
  executeKisVtsOrder,
  loadKisVtsOrderPolicy,
} from '../../../domains/kis-vts-order-contract.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMktVtsOrderContract(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const defaultPolicy = loadKisVtsOrderPolicy();
  const vtsCreds = ['cred:kis-vts.app_key', 'cred:kis-vts.app_secret', 'cred:kis-vts.account_no'];
  const transport = createKisVtsFixtureTransport();

  // 1) Locked by default
  const locked = await executeKisVtsOrder(
    { clientOrderId: `locked-s${ctx.seed}`, symbol: '005930', side: 'buy', quantity: 1, price: 75_000, credentialRefs: vtsCreds },
    defaultPolicy,
    transport,
  );
  if (locked.ok || locked.code !== 'contract-locked-pending-decision') {
    return fail('default-policy-should-be-locked', locked);
  }

  // 2) Opened with decision ID -> fixture VTS roundtrip succeeds
  const openPolicy = { ...defaultPolicy, openDecisionId: `DEC-VTS-SIM-S${ctx.seed}` };
  const okOrder = await executeKisVtsOrder(
    { clientOrderId: `vts-s${ctx.seed}`, symbol: '005930', side: 'buy', quantity: ctx.seed, price: 75_000, credentialRefs: vtsCreds },
    openPolicy,
    transport,
  );
  if (!okOrder.ok || okOrder.trId !== 'VTTC0802U') {
    return fail('vts-fixture-order-failed', okOrder);
  }

  // 3) Real KIS secret -> strictly refused
  const realSecretRefused = await executeKisVtsOrder(
    {
      clientOrderId: `real-cred-s${ctx.seed}`,
      symbol: '005930',
      side: 'buy',
      quantity: 1,
      price: 75_000,
      credentialRefs: ['cred:kis.app_key', 'cred:kis.app_secret', 'cred:kis-vts.account_no'],
    },
    openPolicy,
    transport,
  );
  if (realSecretRefused.ok || realSecretRefused.code !== 'forbidden-real-credential') {
    return fail('real-credential-not-refused', realSecretRefused);
  }

  // 4) Real KIS host -> strictly refused
  const realHostRefused = await executeKisVtsOrder(
    {
      clientOrderId: `real-host-s${ctx.seed}`,
      symbol: '005930',
      side: 'sell',
      quantity: 1,
      price: 75_000,
      host: 'openapi.koreainvestment.com:9443',
      credentialRefs: vtsCreds,
    },
    openPolicy,
    transport,
  );
  if (realHostRefused.ok || realHostRefused.code !== 'forbidden-real-host') {
    return fail('real-host-not-refused', realHostRefused);
  }

  if (transport.submitted.length !== 1) {
    return fail('unexpected-transport-submissions', transport.submitted);
  }

  ctx.recorder.event('sim:mkt-vts-order-contract', {
    seed: ctx.seed,
    engine: ctx.engine,
    orderId: okOrder.orderId,
    submittedCount: transport.submitted.length,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MKT-VTS-ORDER-CONTRACT',
    title: 'MKT-VTS-ORDER-CONTRACT proves VTS fixture roundtrip with cred:kis-vts.* and refuses real KIS secret/host',
    run: runMktVtsOrderContract,
  },
];
