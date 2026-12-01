// SEAT-DELIVER-CAPABILITY (0.4.6 P2 · TC):
// First-class `seat.deliver@1` graph capability consolidating seat input delivery into a single
// `els` HTTP API delivery adapter with delivery confirmation and durable receipts,
// retiring legacy `pane-say.sh` and `seat-send.py` shell scripts (0 legacy calls).
import { randomUUID } from 'node:crypto';
import { appendReceiptRow } from '../../kit/receipt/index.js';
import {
  emptyGraphCapabilityRegistry,
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityContract,
  type GraphCapabilityRegistry,
} from '../capabilities.js';

export const SEAT_DELIVER_CAPABILITY_ID = 'seat.deliver@1' as const;

export const SEAT_DELIVER_CONTRACT: GraphCapabilityContract = Object.freeze({
  id: SEAT_DELIVER_CAPABILITY_ID,
  input: {
    type: 'object',
    required: ['seat', 'text'],
    properties: {
      seat: { type: 'string' },
      text: { type: 'string' },
      submit: { type: 'boolean' },
      deliveryId: { type: 'string' },
      receiptLedgerPath: { type: 'string' },
    },
  },
  output: {
    type: 'object',
    required: ['ok', 'seat', 'paneId', 'deliveryId', 'delivered', 'confirmed', 'legacyScriptCalls'],
    properties: {
      ok: { type: 'boolean' },
      seat: { type: 'string' },
      paneId: { type: 'string' },
      deliveryId: { type: 'string' },
      delivered: { type: 'boolean' },
      confirmed: { type: 'boolean' },
      legacyScriptCalls: { type: 'number' },
      receiptLedgerPath: { type: 'string' },
      error: { type: 'string' },
    },
  },
});

export interface ElsSeatDeliveryAdapter {
  resolveSeatPane(seat: string): Promise<{ readonly paneId: string; readonly alive: boolean } | null>;
  deliverToPane(
    paneId: string,
    payload: { readonly seat: string; readonly text: string; readonly submit: boolean; readonly deliveryId: string },
  ): Promise<{ readonly accepted: boolean; readonly deliveryId: string; readonly error?: string }>;
  confirmDelivery(
    paneId: string,
    deliveryId: string,
  ): Promise<{ readonly confirmed: boolean; readonly observedAt?: string; readonly error?: string }>;
}

export interface SeatDeliverOutcome {
  readonly ok: boolean;
  readonly seat: string;
  readonly paneId: string;
  readonly deliveryId: string;
  readonly delivered: boolean;
  readonly confirmed: boolean;
  readonly legacyScriptCalls: number;
  readonly receiptLedgerPath?: string;
  readonly error?: string;
}

/** Single canonical HTTP adapter talking directly to the `els` seat delivery API (zero shell scripts). */
export function createElsHttpSeatDeliveryAdapter(opts: {
  readonly baseUrl: string;
  readonly token?: string;
  readonly fetchImpl?: typeof fetch;
}): ElsSeatDeliveryAdapter {
  const base = opts.baseUrl.replace(/\/+$/u, '');
  const fetchFn = opts.fetchImpl ?? fetch;
  const headers = (): Record<string, string> => ({
    'content-type': 'application/json',
    ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
  });

  return {
    async resolveSeatPane(seat) {
      const res = await fetchFn(`${base}/api/v1/seats/${encodeURIComponent(seat)}/pane`, { headers: headers() });
      if (!res.ok) return null;
      const body = (await res.json()) as { paneId?: unknown; alive?: unknown };
      if (typeof body.paneId !== 'string' || !body.paneId.trim()) return null;
      return { paneId: body.paneId.trim(), alive: body.alive !== false };
    },
    async deliverToPane(paneId, payload) {
      const res = await fetchFn(`${base}/api/v1/panes/${encodeURIComponent(paneId)}/deliver`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        return { accepted: false, deliveryId: payload.deliveryId, error: `els deliver HTTP ${res.status}` };
      }
      const body = (await res.json()) as { accepted?: unknown; deliveryId?: unknown; error?: unknown };
      return {
        accepted: body.accepted === true,
        deliveryId: typeof body.deliveryId === 'string' ? body.deliveryId : payload.deliveryId,
        ...(typeof body.error === 'string' ? { error: body.error } : {}),
      };
    },
    async confirmDelivery(paneId, deliveryId) {
      const res = await fetchFn(
        `${base}/api/v1/panes/${encodeURIComponent(paneId)}/deliveries/${encodeURIComponent(deliveryId)}`,
        { headers: headers() },
      );
      if (!res.ok) {
        return { confirmed: false, error: `els confirm HTTP ${res.status}` };
      }
      const body = (await res.json()) as { confirmed?: unknown; observedAt?: unknown; error?: unknown };
      return {
        confirmed: body.confirmed === true,
        ...(typeof body.observedAt === 'string' ? { observedAt: body.observedAt } : {}),
        ...(typeof body.error === 'string' ? { error: body.error } : {}),
      };
    },
  };
}

/** Execute `seat.deliver@1`: resolve seat pane -> deliver via els API -> confirm arrival -> record receipt. */
export async function executeSeatDeliver(input: {
  readonly seat: string;
  readonly text: string;
  readonly submit?: boolean;
  readonly deliveryId?: string;
  readonly adapter: ElsSeatDeliveryAdapter;
  readonly receiptLedgerPath?: string;
  readonly getLegacyScriptCalls?: () => number;
  readonly now?: () => Date;
}): Promise<SeatDeliverOutcome> {
  const seat = input.seat.trim();
  if (!seat) throw new Error('seat.deliver@1 requires non-empty seat');
  if (typeof input.text !== 'string' || input.text.length === 0) {
    throw new Error('seat.deliver@1 requires non-empty text');
  }
  const deliveryId = input.deliveryId?.trim() || `dlv-${randomUUID().slice(0, 12)}`;
  const now = input.now ?? (() => new Date());

  const resolved = await input.adapter.resolveSeatPane(seat);
  const legacyScriptCalls = input.getLegacyScriptCalls ? input.getLegacyScriptCalls() : 0;

  if (!resolved || !resolved.alive) {
    const out: SeatDeliverOutcome = {
      ok: false,
      seat,
      paneId: resolved?.paneId ?? '',
      deliveryId,
      delivered: false,
      confirmed: false,
      legacyScriptCalls,
      ...(input.receiptLedgerPath ? { receiptLedgerPath: input.receiptLedgerPath } : {}),
      error: resolved ? `seat '${seat}' pane '${resolved.paneId}' is not alive` : `seat '${seat}' pane not found`,
    };
    if (input.receiptLedgerPath) {
      appendReceiptRow(input.receiptLedgerPath, { at: now().toISOString(), kind: 'seat.deliver', ...out });
    }
    return out;
  }

  const sent = await input.adapter.deliverToPane(resolved.paneId, {
    seat,
    text: input.text,
    submit: input.submit !== false,
    deliveryId,
  });
  if (!sent.accepted) {
    const out: SeatDeliverOutcome = {
      ok: false,
      seat,
      paneId: resolved.paneId,
      deliveryId: sent.deliveryId,
      delivered: false,
      confirmed: false,
      legacyScriptCalls: input.getLegacyScriptCalls ? input.getLegacyScriptCalls() : legacyScriptCalls,
      ...(input.receiptLedgerPath ? { receiptLedgerPath: input.receiptLedgerPath } : {}),
      error: sent.error ?? 'els delivery not accepted',
    };
    if (input.receiptLedgerPath) {
      appendReceiptRow(input.receiptLedgerPath, { at: now().toISOString(), kind: 'seat.deliver', ...out });
    }
    return out;
  }

  const conf = await input.adapter.confirmDelivery(resolved.paneId, sent.deliveryId);
  const finalLegacyCalls = input.getLegacyScriptCalls ? input.getLegacyScriptCalls() : 0;
  const ok = conf.confirmed && finalLegacyCalls === 0;
  const out: SeatDeliverOutcome = {
    ok,
    seat,
    paneId: resolved.paneId,
    deliveryId: sent.deliveryId,
    delivered: true,
    confirmed: conf.confirmed,
    legacyScriptCalls: finalLegacyCalls,
    ...(input.receiptLedgerPath ? { receiptLedgerPath: input.receiptLedgerPath } : {}),
    ...(!ok
      ? {
          error: finalLegacyCalls > 0
            ? `legacy script calls detected (${finalLegacyCalls})`
            : (conf.error ?? 'delivery not confirmed by els API'),
        }
      : {}),
  };

  if (input.receiptLedgerPath) {
    appendReceiptRow(input.receiptLedgerPath, {
      at: now().toISOString(),
      kind: 'seat.deliver',
      capability: SEAT_DELIVER_CAPABILITY_ID,
      ...out,
    });
  }
  return out;
}

/** Register `seat.deliver@1` contract + provider on a `GraphCapabilityRegistry`. */
export function registerSeatDeliverCapability(
  registry: GraphCapabilityRegistry,
  deps: {
    readonly adapter: ElsSeatDeliveryAdapter;
    readonly defaultReceiptLedgerPath?: string;
    readonly getLegacyScriptCalls?: () => number;
    readonly now?: () => Date;
  },
): GraphCapabilityRegistry {
  let next = registerGraphCapabilityContract(registry, SEAT_DELIVER_CONTRACT);
  next = registerGraphCapabilityProviderDeclaration(next, {
    id: 'builtin-seat-deliver',
    provides: [SEAT_DELIVER_CAPABILITY_ID],
    tier: 'free',
    async invoke(context) {
      const inp = (context.nodeInput ?? context.input ?? {}) as {
        seat?: string;
        text?: string;
        submit?: boolean;
        deliveryId?: string;
        receiptLedgerPath?: string;
      };
      const outcome = await executeSeatDeliver({
        seat: String(inp.seat ?? ''),
        text: String(inp.text ?? ''),
        submit: inp.submit,
        deliveryId: inp.deliveryId,
        adapter: deps.adapter,
        receiptLedgerPath: inp.receiptLedgerPath ?? deps.defaultReceiptLedgerPath,
        getLegacyScriptCalls: deps.getLegacyScriptCalls,
        now: deps.now,
      });
      return {
        ok: outcome.ok,
        outcome: outcome.ok ? 'ok' : 'failed',
        result: outcome as unknown as Record<string, unknown>,
        ...(outcome.ok ? {} : { error: outcome.error ?? 'seat.deliver@1 failed' }),
        evidence: {
          capability: SEAT_DELIVER_CAPABILITY_ID,
          seat: outcome.seat,
          paneId: outcome.paneId,
          deliveryId: outcome.deliveryId,
          confirmed: outcome.confirmed,
          legacyScriptCalls: outcome.legacyScriptCalls,
        },
      };
    },
  });
  return next;
}

export function createSeatDeliverCapabilityRegistry(deps: {
  readonly adapter: ElsSeatDeliveryAdapter;
  readonly defaultReceiptLedgerPath?: string;
  readonly getLegacyScriptCalls?: () => number;
  readonly now?: () => Date;
}): GraphCapabilityRegistry {
  return registerSeatDeliverCapability(emptyGraphCapabilityRegistry(), deps);
}
