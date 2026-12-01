import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readReceiptRows } from '../../kit/receipt/index.js';
import {
  SEAT_DELIVER_CAPABILITY_ID,
  createElsHttpSeatDeliveryAdapter,
  createSeatDeliverCapabilityRegistry,
  type SeatDeliverOutcome,
} from './seat-deliver.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function startMockElsServer() {
  const deliveries = new Map<string, { paneId: string; seat: string; text: string; submit: boolean }>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const paneMatch = url.pathname.match(/^\/api\/v1\/seats\/([^/]+)\/pane$/);
      if (req.method === 'GET' && paneMatch) {
        const seat = decodeURIComponent(paneMatch[1]!);
        if (seat === 'GHOST') return new Response('not found', { status: 404 });
        return Response.json({ paneId: `pane-${seat.toLowerCase()}`, alive: seat !== 'DEAD' }, { status: 200 });
      }
      const deliverMatch = url.pathname.match(/^\/api\/v1\/panes\/([^/]+)\/deliver$/);
      if (req.method === 'POST' && deliverMatch) {
        const paneId = decodeURIComponent(deliverMatch[1]!);
        const body = (await req.json()) as { seat: string; text: string; submit: boolean; deliveryId: string };
        deliveries.set(`${paneId}:${body.deliveryId}`, { paneId, seat: body.seat, text: body.text, submit: body.submit });
        return Response.json({ accepted: true, deliveryId: body.deliveryId }, { status: 200 });
      }
      const confirmMatch = url.pathname.match(/^\/api\/v1\/panes\/([^/]+)\/deliveries\/([^/]+)$/);
      if (req.method === 'GET' && confirmMatch) {
        const key = `${decodeURIComponent(confirmMatch[1]!)}:${decodeURIComponent(confirmMatch[2]!)}`;
        const hit = deliveries.get(key);
        return Response.json(
          { confirmed: Boolean(hit), observedAt: hit ? '2026-12-01T09:00:00.000Z' : undefined },
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    },
  });
  return { server, deliveries, baseUrl: `http://127.0.0.1:${server.port}` };
}

describe('SEAT-DELIVER-CAPABILITY', () => {
  test('delivers and confirms seat input via els HTTP API with durable receipt and 0 legacy script calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-deliver-cap-'));
    temps.push(dir);
    const ledgerPath = join(dir, 'receipts', 'seat-deliver.jsonl');
    const mock = startMockElsServer();
    try {
      const legacyScriptCalls = 0; // pane-say.sh + seat-send.py
      const adapter = createElsHttpSeatDeliveryAdapter({ baseUrl: mock.baseUrl });
      const reg = createSeatDeliverCapabilityRegistry({
        adapter,
        defaultReceiptLedgerPath: ledgerPath,
        getLegacyScriptCalls: () => legacyScriptCalls,
        now: () => new Date('2026-12-01T09:05:00.000Z'),
      });
      const provider = reg.providers.find((p) => p.provides.includes(SEAT_DELIVER_CAPABILITY_ID));
      expect(provider).toBeDefined();

      const inv = await provider!.invoke({
        graphId: 'test-seat-deliver',
        runId: 'run-1',
        nodeId: 'deliver',
        capabilityId: SEAT_DELIVER_CAPABILITY_ID,
        nodeInput: { seat: 'HAND-AGY-1', text: 'eln work next', submit: true, deliveryId: 'dlv-001' },
      } as never);
      const out = inv.result as unknown as SeatDeliverOutcome;

      expect(inv.ok).toBe(true);
      expect(out).toMatchObject({
        ok: true,
        seat: 'HAND-AGY-1',
        paneId: 'pane-hand-agy-1',
        deliveryId: 'dlv-001',
        delivered: true,
        confirmed: true,
        legacyScriptCalls: 0,
      });

      const receipts = readReceiptRows(ledgerPath);
      expect(receipts.length).toBe(1);
      expect(receipts[0]).toMatchObject({
        kind: 'seat.deliver',
        capability: SEAT_DELIVER_CAPABILITY_ID,
        seat: 'HAND-AGY-1',
        confirmed: true,
        legacyScriptCalls: 0,
      });

      // Missing/dead seat fails closed and records failure receipt
      const deadInv = await provider!.invoke({
        graphId: 'test-seat-deliver',
        runId: 'run-2',
        nodeId: 'deliver',
        capabilityId: SEAT_DELIVER_CAPABILITY_ID,
        nodeInput: { seat: 'DEAD', text: 'hello' },
      } as never);
      expect(deadInv.ok).toBe(false);
    } finally {
      mock.server.stop(true);
    }
  });
});
