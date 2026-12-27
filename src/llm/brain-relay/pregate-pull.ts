// SPOT-PULL-PREGATE-RECEIPT — HQ brain-relay handlers for detached pregate pull (long-poll envelope + receipt upload).
// Reuses the same tailnet peer + active non-HQ fleet host authorization boundary as mission-shipping.ts.
import { resourceFacts } from '../../kit/resource-facts/index.js';
import {
  acceptPullReceipt,
  isValidPullHost,
  loadPregatePullPolicy,
  longPollPullEnvelope,
  type PregatePullReceiptUpload,
} from '../../kit/gate-desk/pull.js';
import { collectFrom, readPeers, type CollectDeps } from './collect-peer.js';
import type { BrainRelayDeps } from './server.js';

const refuse = (code: string, status: number, detail?: string) => ({ ok: false as const, code, status, ...(detail ? { detail } : {}) });

function defaultStateRoot(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { elanousStateDir } = require('../../instance/cli-bin.js') as typeof import('../../instance/cli-bin.js');
  return elanousStateDir();
}

function defaultSettle(stateRoot: string, upload: PregatePullReceiptUpload): string | undefined {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { settlePullPregateJob } = require('../../kit/gate-desk/live.js') as typeof import('../../kit/gate-desk/live.js');
  return settlePullPregateJob(stateRoot, upload.jobKey, upload.attempt)?.status;
}

export interface PregatePullHandlerDeps {
  readonly stateRoot?: () => string;
  readonly peers?: typeof readPeers;
  readonly hosts?: () => readonly (Pick<ReturnType<typeof resourceFacts>['hosts'][number], 'host' | 'state' | 'hq'> &
    Partial<Pick<ReturnType<typeof resourceFacts>['hosts'][number], 'tags' | 'preemptible'>>)[];
  readonly spots?: CollectDeps['spots'];
  readonly settle?: (stateRoot: string, upload: PregatePullReceiptUpload) => string | undefined;
  readonly now?: () => number;
  readonly healSpot?: typeof import('../../worker/spot-park.js').healSpot;
}

export function makePregatePullHandlers(deps: PregatePullHandlerDeps = {}): Pick<Required<BrainRelayDeps>, 'spotNotice' | 'pullPregateEnvelope' | 'uploadPregateReceipt'> {
  const verifyPeerHost = async (peer: string, host: unknown, signal: AbortSignal, requireOnline = false): Promise<{ ok: true; host: string } | { ok: false; code: string; status: number }> => {
    if (typeof host !== 'string' || !isValidPullHost(host)) return refuse('invalid-host', 400);
    const peers = await (deps.peers ?? readPeers)(signal);
    if (!peers.some(p => p.hostName === host && p.ips.includes(peer) && (!requireOnline || p.online))) return refuse('pregate-peer-mismatch', 403);
    const hosts = deps.hosts?.() ?? resourceFacts().hosts;
    if (!hosts.some(h => h.host === host && h.state === 'active' && h.hq !== true)) return refuse('pregate-peer-mismatch', 403);
    return { ok: true, host };
  };

  return {
    async spotNotice(peer, body, signal, own) {
      const checked = await verifyPeerHost(peer, body.host, signal, true);
      if (!checked.ok) return checked;
      const { isSpotFact } = await import('../../kit/resource-facts/spot-fact.js');
      if (!(deps.hosts?.() ?? resourceFacts().hosts).some(h => h.host === checked.host && isSpotFact(h))) return refuse('not-spot', 403);
      // The spot's own readiness check: same door, same identity checks, no work is taken back.
      if (body.signal === 'test') return { ok: true };
      if ((body.signal !== 'interrupt' && body.signal !== 'rebalance') || typeof body.time !== 'string' || !Number.isFinite(Date.parse(body.time))) return refuse('invalid-notice', 400);
      if (own) {
        // The machine's word alone moves and stops nothing. A reclaim makes HQ ask the cloud about this machine on its next pass
        // (askLeavingSpots). Advice gives it no new work for a time, and it ends by itself: such a machine often runs on for hours.
        const { adviseLeaving, sayLeaving } = await import('../../worker/spot-park.js');
        const root = (deps.stateRoot ?? defaultStateRoot)(), now = (deps.now ?? Date.now)();
        if (body.signal === 'interrupt') sayLeaving(root, checked.host, now + own.askMs);
        else adviseLeaving(root, checked.host, body.time, now, now + own.adviceMs);
        return { ok: true };
      }
      const { healSpot } = await import('../../worker/spot-park.js');
      await (deps.healSpot ?? healSpot)((deps.stateRoot ?? defaultStateRoot)(), checked.host, body.signal, body.time,
        { provider: body.provider === 'gcp' ? 'gcp' : 'aws' });
      return { ok: true };
    },
    async pullPregateEnvelope(peer, body, signal) {
      const checked = await verifyPeerHost(peer, body.host, signal);
      if (!checked.ok) return checked;
      const policy = loadPregatePullPolicy();
      const maxWaitMs = policy.longPollSec * 1000; // not-policy: unit conversion
      const requested = typeof body.waitMs === 'number' && Number.isFinite(body.waitMs) ? Math.floor(body.waitMs) : maxWaitMs;
      const waitMs = Math.max(0, Math.min(maxWaitMs, requested));
      const root = (deps.stateRoot ?? defaultStateRoot)();
      const res = await longPollPullEnvelope(root, checked.host, {
        waitMs,
        presenceTtlMs: policy.presenceSec * 1000, // not-policy: unit conversion
        signal,
        ...(deps.now ? { now: deps.now } : {}),
      });
      return { ok: true, envelope: res.envelope };
    },

    async uploadPregateReceipt(peer, body, signal) {
      // A finished gate's receipt is taken back like a finished mission: identity only (collect-peer.ts). Handing out work above still asks for an active host.
      if (typeof body.host !== 'string' || !isValidPullHost(body.host)) return refuse('invalid-host', 400);
      const from = await collectFrom(peer, body.host, deps, signal);
      if (!from.ok) return refuse(`pregate-${from.code}`, from.status, from.detail);
      const root = (deps.stateRoot ?? defaultStateRoot)();
      let settledStatus: string | undefined;
      const accepted = acceptPullReceipt(root, body, {
        ...(deps.now ? { now: deps.now } : {}),
        onAccepted: (upload) => { settledStatus = (deps.settle ?? defaultSettle)(root, upload); },
      });
      if (!accepted.ok) return accepted;
      return { ok: true, already: accepted.already, collected: accepted.collected, ...(settledStatus ? { status: settledStatus } : {}) };
    },
  };
}
