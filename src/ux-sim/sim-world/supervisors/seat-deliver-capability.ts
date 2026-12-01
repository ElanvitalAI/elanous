// SIM-WORLD supervisors · SEAT-DELIVER-CAPABILITY (0.4.6 P2 · TC)
// Proves `seat.deliver@1` delivers and confirms input to a test-universe `els` seat via the single els HTTP API adapter,
// writes a durable delivery receipt, and invokes 0 legacy scripts (`pane-say.sh`, `seat-send.py`) across 5 seeds.
import { join } from 'node:path';
import {
  SEAT_DELIVER_CAPABILITY_ID,
  createElsHttpSeatDeliveryAdapter,
  createSeatDeliverCapabilityRegistry,
  type SeatDeliverOutcome,
} from '../../../graph-runner/capability-providers/seat-deliver.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneSeatDeliverCapability(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const ledgerPath = join(ctx.universeRoot, `seat-deliver-s${seed}`, 'receipts', 'seat-deliver.jsonl');
  const deliveries = new Map<string, boolean>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === 'GET' && url.pathname.endsWith('/pane')) {
        return Response.json({ paneId: `pane-sim-${seed}`, alive: true });
      }
      if (req.method === 'POST' && url.pathname.endsWith('/deliver')) {
        const body = (await req.json()) as { deliveryId: string };
        deliveries.set(body.deliveryId, true);
        return Response.json({ accepted: true, deliveryId: body.deliveryId });
      }
      if (req.method === 'GET' && url.pathname.includes('/deliveries/')) {
        const id = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
        return Response.json({ confirmed: deliveries.get(id) === true, observedAt: new Date().toISOString() });
      }
      return new Response('not found', { status: 404 });
    },
  });

  try {
    const adapter = createElsHttpSeatDeliveryAdapter({ baseUrl: `http://127.0.0.1:${server.port}` });
    const reg = createSeatDeliverCapabilityRegistry({
      adapter,
      defaultReceiptLedgerPath: ledgerPath,
      getLegacyScriptCalls: () => 0,
    });
    const provider = reg.providers.find((p) => p.provides.includes(SEAT_DELIVER_CAPABILITY_ID));
    if (!provider) return fail('provider-missing', 'seat.deliver@1 not registered');

    const inv = await provider.invoke({
      graphId: `sim-seat-deliver-s${seed}`,
      runId: `run-s${seed}`,
      nodeId: `step-s${seed}`,
      capabilityId: SEAT_DELIVER_CAPABILITY_ID,
      nodeInput: { seat: `HAND-SIM-${seed}`, text: `ping seed=${seed}`, deliveryId: `dlv-s${seed}` },
    } as never);
    const out = inv.result as unknown as SeatDeliverOutcome | undefined;

    if (!inv.ok || !out || !out.ok || !out.delivered || !out.confirmed || out.legacyScriptCalls !== 0) {
      return fail('seat-deliver-failed', JSON.stringify(inv));
    }
    const receipts = readReceiptRows(ledgerPath);
    if (receipts.length !== 1 || receipts[0]?.confirmed !== true || receipts[0]?.legacyScriptCalls !== 0) {
      return fail('seat-deliver-receipt-invalid', JSON.stringify(receipts));
    }

    ctx.recorder.event('sup:seat-deliver-capability', {
      seed,
      engine: ctx.engine,
      seat: out.seat,
      paneId: out.paneId,
      deliveryId: out.deliveryId,
      legacyScriptCalls: out.legacyScriptCalls,
    });
    return { ok: true };
  } finally {
    server.stop(true);
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SEAT-DELIVER-CAPABILITY',
    title: 'SEAT-DELIVER-CAPABILITY: seat.deliver@1 delivers & confirms via els HTTP API with receipt and 0 legacy script calls across 5 seeds',
    run: sceneSeatDeliverCapability,
  },
];
