// HOST-SOURCE-ONE-LEDGER (P0 · 대표 12-09 23:0x–23:2x «수호자가 원장을 안 보고 박힌 host 이름을 쓴다 · 하나에서 읽어가게 · API/CLI ·
// 자료구조에 영향 없이 · VM 까지 합쳐서 어떤 공급자든 같이 보이게»). The ONE read door for hosts: `host@1` rows — a physical host, a
// cloud VM, a spot worker and a pod are the same row shape (provider · lifecycle · region · cost · providerRef · expiry). Readers call
// hostList / hostGet (and the `eln host list|get --json` door built on them) — never the world ledger file, a host-* policy, els
// hosts.json, the RES catalog or a host-name literal. Storage sits behind HostSourceAdapter (today: the world ledger through
// resourceFacts · a file or SQLite store later) so a schema change behind it never reaches a reader.
// 세 얼굴: 관측 = the world ledger rows the guardian writes (writeHost · its only write door) / 판단 근거 = row fields only (health ·
// roles · state · lifecycle) — no name pattern / 수복과 인계 = a row the door cannot classify reads provider «unknown» and the
// guardian's reconcile tags it (cloud:<p> · billing:<x>) — the reader never guesses.
// Design: ~/elanous-hq/seat-state/OP/HOST-SOURCE-ONE-LEDGER-1209.md (SCQA · reader map · migration order).

import { capabilityView, type Evidence } from '../host-readiness/capability.js';
export type HostProvider = string; // local · gcp · aws · azure · oracle · runpod · … (cloud:<p> tag) · unknown = untagged row
export type HostLifecycle = 'owned' | 'on-demand' | 'spot' | 'pod' | 'unknown';
export type HostHealthWord = 'healthy' | 'degraded' | 'unhealthy' | 'reserved' | 'unknown';
export interface HostRow extends ReturnType<typeof capabilityView> {
  readonly v: 'host@1';
  readonly id: string;
  readonly provider: HostProvider;
  readonly lifecycle: HostLifecycle;
  readonly region: string | null;
  readonly providerRef: string | null;
  readonly costPerHourUsd: number | null;
  readonly health: HostHealthWord;
  /** The guardian's registry word (ready · onboarding · degraded · down · retired …) — null when the row has none. */
  readonly registryHealth: string | null;
  readonly state: 'active' | 'retired' | 'removed';
  readonly hq: boolean;
  /** Paid and approved to take work now (a paid row not approved is a stopped / unapproved VM — a lease can start it). */
  readonly serving: boolean;
  readonly expiresAt: string | null;
  readonly idleSince: string | null;
  /** ledger = the guardian's world ledger · policy / default = a seed the ledger has not adopted (never a candidate for new work). */
  readonly source: 'ledger' | 'policy' | 'default';
  readonly updatedAt: string | null;
  readonly maintenance?: { readonly phase: 'draining' | 'maintenance'; readonly reason: string | null; readonly windowEnd: string | null };
}
export interface HostFilter { readonly provider?: string; readonly lifecycle?: HostLifecycle; readonly role?: string; readonly all?: boolean; readonly ledgerOnly?: boolean }
/** Storage behind the door — the only thing that knows where rows live. */
export interface HostSourceAdapter { rows(): readonly HostRow[] }

/** The subset of a resource fact the adapter reads (kit/resource-facts types · kept structural so the door owns its own schema). */
export interface FactLike extends Evidence {
  readonly host: string; readonly roles: readonly string[]; readonly paid: boolean; readonly paidApproved: boolean; readonly hq: boolean;
  readonly health: string; readonly source: string; readonly preemptible?: boolean; readonly tags?: readonly string[];
  readonly state?: 'active' | 'retired' | 'removed'; readonly registryHealth?: string; readonly loadAt?: string | null;
  readonly guardian?: Readonly<Record<string, unknown>>;
  readonly maintenance?: HostRow['maintenance'];
}
const tagValue = (tags: readonly string[], key: string): string | null => tags.find((t) => t.startsWith(`${key}:`))?.slice(key.length + 1) || null;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const HEALTH: ReadonlySet<string> = new Set(['healthy', 'degraded', 'unhealthy', 'reserved']);

/** Pure: one fact (+ the guardian's price for it, if any) → one host@1 row. Provider / lifecycle come from row fields and tags only. */
export function hostRowOf(f: FactLike, costPerHourUsd: number | null = null): HostRow {
  const tags = f.tags ?? [];
  const g = f.guardian ?? {};
  const raw = tagValue(tags, 'billing');
  const billing = raw === 'ondemand' || raw === 'fixed' ? 'on-demand' : raw;
  const lifecycle: HostLifecycle = billing === 'pod' || billing === 'spot' || billing === 'owned' || billing === 'on-demand' ? billing
    : f.preemptible ? 'spot' : !f.paid ? 'owned' : f.paid ? 'on-demand' : 'unknown';
  const provider = tagValue(tags, 'cloud') ?? tagValue(tags, 'provider') ?? str(g.provider) ?? (lifecycle === 'owned' ? 'local' : 'unknown');
  return {
    v: 'host@1', id: f.host, provider, lifecycle, region: tagValue(tags, 'region') ?? str(g.region), providerRef: str(g.instanceId) ?? str(g.providerRef),
    costPerHourUsd, health: (HEALTH.has(f.health) ? f.health : 'unknown') as HostHealthWord, registryHealth: f.registryHealth ?? null,
    state: f.state ?? 'active', ...capabilityView(f),
    hq: f.hq, serving: !f.paid || f.paidApproved, expiresAt: str(g.leaseEndsAt) ?? str(g.expiresAt), idleSince: str(g.idleSince),
    source: f.source === 'ledger' || f.source === 'policy' ? f.source : 'default', updatedAt: f.loadAt ?? null,
    ...(f.maintenance ? { maintenance: f.maintenance } : {}),
  };
}

/** Pure: the door's filter. Default = active rows; ledgerOnly drops seeds the guardian never adopted. */
export function filterHosts(rows: readonly HostRow[], q: HostFilter = {}): HostRow[] {
  return rows.filter((r) => (q.all || r.state === 'active') && (!q.ledgerOnly || r.source === 'ledger')
    && (!q.provider || r.provider === q.provider) && (!q.lifecycle || r.lifecycle === q.lifecycle)
    && (!q.role || r.roles.includes(q.role)))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Pure: the guardian's lease candidates for one lane (GUARDIAN-SCALE-CANDIDATES-LEDGER-1209) — a ledger row (never a code seed or a
 * policy-only row) · active · paid on-demand (a spot / pod worker is the spot fleet's, an owned host is already room) · not serving
 * yet (a serving VM is already in the lane's room — leasing it would count its slots twice) · the lane's role (or burst) · not
 * unhealthy / reserved / down · priced (an unpriced row cannot pass the monthly budget). Every drop is counted for the refusal line.
 */
export function leaseCandidatesFor(rows: readonly HostRow[], role: string, held: ReadonlySet<string> = new Set()): { candidates: HostRow[]; dropped: Record<string, number> } {
  const dropped: Record<string, number> = {};
  const drop = (why: string) => { dropped[why] = (dropped[why] ?? 0) + 1; return false; };
  const candidates = rows.filter((r) => {
    if (r.state !== 'active' || r.hq) return false;
    if (!(r.grants.includes(role) || r.grants.includes('burst'))) return false;
    if (r.lifecycle !== 'on-demand') return false;
    if (r.source !== 'ledger') return drop('원장 미등록(시드)');
    if (r.serving) return drop('이미 room');
    if (r.health === 'unhealthy' || r.health === 'reserved' || r.registryHealth === 'down') return drop('건강 아님');
    if (held.has(r.id)) return drop('보류');
    if (r.costPerHourUsd === null) return drop('요금 모름');
    return true;
  });
  return { candidates, dropped };
}

let adapter: HostSourceAdapter | null = null;
/** Tests / a future store swap the storage here — readers never see it. */
export function setHostSourceAdapter(a: HostSourceAdapter | null): void { adapter = a; }

/** Today's adapter: the world ledger through resourceFacts ⊕ the guardian's price rows (RES host catalog — prices only, never membership). */
export function worldLedgerAdapter(): HostSourceAdapter {
  return {
    rows: () => {
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      let price = new Map<string, number>();
      try {
        const burst = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
        const cap = require('../../res-graphs/capacity.js') as typeof import('../../res-graphs/capacity.js');
        const { seatStateRoot } = require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js');
        price = new Map(cap.loadCatalog(burst.resRoot(seatStateRoot())).filter((h) => h.ratePerHourUsd > 0).map((h) => [h.host, h.ratePerHourUsd]));
      } catch { /* no price rows → every paid row reads «요금 모름» (refused, never guessed) */ }
      return rf.resourceFacts().hosts.map((f) => hostRowOf(f as FactLike, price.get(f.host) ?? null));
    },
  };
}

/** The read door. */
export function hostList(q: HostFilter = {}): HostRow[] { return filterHosts((adapter ?? worldLedgerAdapter()).rows(), q); }
export function hostGet(id: string): HostRow | null { return (adapter ?? worldLedgerAdapter()).rows().find((r) => r.id === id) ?? null; }
