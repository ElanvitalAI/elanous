// kit/provider-pick — resolve(capability): the first available (provider, source) in policy order → a handle, or guidance.
// Order: the policy's source order (own-key → seat → subscription by default) across the capability's providers in file order.
// Nothing here reads a value: own-key asks the KeyStore has() · seat reads the seats file's entries (job names, no token) · a
// subscription is a detector the caller injects (e.g. Codex / Higgsfield signed in).
import { readSeats } from '../compute-grant/client.js';
import type { KeyStore } from './key-store.js';
import type { Locale, ProviderPickPolicy, Resolution } from './model.js';

export interface ResolveCtx {
  policy: ProviderPickPolicy;
  keys: KeyStore;
  /** the device seats file (client.ts seatsFile · the Elanous desktop's or Atelier's — or the device-common one) */
  seatsFile: string;
  /** vendor sign-in detectors · missing = not signed in */
  subscriptions?: Record<string, () => Promise<boolean>>;
  locale?: Locale;
  /** a person's explicit pick for this capability (Settings) — tried first, alone */
  pinned?: { provider: string; source?: string };
  /** (provider, source) pairs already tried and failed — skipped, so the next call is the fallback */
  exclude?: readonly { provider: string; source: string }[];
  now?: () => number;
}

export async function resolve(capability: string, ctx: ResolveCtx): Promise<Resolution> {
  // own keys only — a name like «toString» must not reach Object.prototype (r1 · #46484)
  const cap = Object.hasOwn(ctx.policy.capabilities, capability) ? ctx.policy.capabilities[capability] : undefined;
  const guidance = cap?.guidance[ctx.locale ?? 'en'] ?? '';
  if (!cap) return { none: true, guidance };
  const now = (ctx.now ?? Date.now)();
  const seats = (() => { try { return readSeats(ctx.seatsFile); } catch { return []; } })()
    .filter((s) => !s.until || Date.parse(s.until) > now);
  const providers = ctx.pinned ? cap.providers.filter((p) => p.id === ctx.pinned!.provider) : cap.providers;
  for (const source of ctx.policy.order) {
    if (ctx.pinned?.source && ctx.pinned.source !== source) continue;
    for (const p of providers) {
      if (!p.sources.includes(source)) continue;
      if (ctx.exclude?.some((x) => x.provider === p.id && x.source === source)) continue;
      if (source === 'own-key' && p.keyRef && await ctx.keys.has(p.keyRef)) return { provider: p.id, source, handle: { source, keyRef: p.keyRef } };
      if (source === 'seat') {
        for (const job of p.seatJobs) {
          const seat = seats.find((s) => s.jobs.includes(job));
          if (seat) return { provider: p.id, source, handle: { source, seatsFile: ctx.seatsFile, seat: seat.seat, relay: seat.relay, job } };
        }
      }
      if (source === 'subscription') {
        const detect = ctx.subscriptions?.[p.id];
        if (detect && await detect().catch(() => false)) return { provider: p.id, source, handle: { source, vendor: p.id } };
      }
    }
  }
  return { none: true, guidance };
}
