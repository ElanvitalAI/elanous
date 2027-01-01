// RESOURCE-FACTS-FROM-LEDGER — the shape of every resource fact (hosts · LLM accounts · caps · review routing · expiries).
// S: CEO 11-27 10:4x «수호자가 원장으로 관리해야 할 것들을 고정값으로 쓰는 게 큰 문제» — host lists in 9 places (they differ;
//    one even routes tsc to the HQ host), review engine pinned to one model in 3 places, caps and expiry dates as literals.
// C: a fact changed in the world (a host goes bad, a reviewer falls back, a cap moves) needed a code change in every copy.
// Q: what is the one shape callers read, and where does each value come from?
// A: `ResourceFacts` below, resolved by `resourceFacts()` in three layers — world registry (lease ledger `world-actor` rows,
//    guardian-owned) over one policy file under state (OP/RES/guardian edit it) over code defaults (last resort, logged).
//    Faces: observe = every fact carries its `source`; judge = `pickHost` (route.ts) explains each skip; heal = an OP/RES
//    ledger line or a policy edit takes effect within the cache TTL — no code change, no restart.

/** What a host may be used for. A purpose (route.ts) maps onto one role. */
export const HOST_ROLES = ['test', 'gate', 'review', 'hand', 'burst', 'test-shard'] as const;
export type HostRole = typeof HOST_ROLES[number];

/** Health as the registry declares it. Only `healthy` (and `unknown`) hosts are routed. */
export const HOST_HEALTH = ['healthy', 'unhealthy', 'reserved', 'unknown'] as const;
export type HostHealth = typeof HOST_HEALTH[number];

export type FactSource = 'ledger' | 'policy' | 'default';

export interface SpotProfile { tailnetIp: string | null; ramGiB?: number }

export interface HostFact {
  readonly spotProfile?: SpotProfile;
  readonly host: string;
  readonly roles: readonly HostRole[];
  /** A paid VM (cloud). Never routed unless `paidApproved`. */
  readonly paid: boolean;
  readonly paidApproved: boolean;
  /** The HQ canonical host — never runs heavy work (HQ_HEAVY_FORBIDDEN), whatever its roles say. */
  readonly hq: boolean;
  readonly health: HostHealth;
  /** Lower = preferred among equally loaded hosts. */
  readonly priority: number;
  readonly ncpu: number | null;
  readonly diskFreeMb?: number | null;
  /** DISK-HOLD-STILL-INSTALLS: reserved for nothing but a low disk (homeostasis or the hand tree pass). New work stays away; an install may still fit. */
  readonly heldForDisk?: true;
  /** HOST-ROOM-HEALS: HEAL sends these kinds of new work elsewhere until `until` (src/guardian/host-room.ts). */
  readonly roomHold?: { readonly stage: string; readonly stops: readonly string[]; readonly until: string; readonly why: string };
  /** The guardian's last 1-min load for the host (world registry meta.load1) and when it measured it (meta.factsAt) · absent = unmeasured. */
  readonly load1?: number | null;
  /** BUSY-CORES-NOT-LOAD: the cores in use at the same reading (Linux) · absent = unmeasured. */
  readonly cpuUsed?: number | null;
  /** Set when the host's `cpu_by_use` knob put `cpuUsed` in `load1`: the load average it replaced. */
  readonly loadAverage?: number;
  readonly factsAt?: string;
  readonly loadAt?: string | null;
  /** Rejected load samples, including the actor id even when another actor supplied a usable reading. */
  readonly loadIssues?: readonly string[];
  /** The guardian's last free-RAM reading for the host (meta.memAvailGb · GB) · absent = unmeasured. */
  readonly memAvailGb?: number | null;
  /** Why the health is what it is (ledger reason / policy note). */
  readonly note: string | null;
  /** Active maintenance from the registry owner, including indefinite exclusions. */
  readonly maintenance?: { readonly phase: 'draining' | 'maintenance'; readonly reason: string | null; readonly windowEnd: string | null };
  /** SPOT-IMPLEMENT-ROLE: a disposable worker the cloud may take back (the guardian's spot row) · absent = permanent. Callers that
   *  place work with credentials read this fact — never a host-name pattern (a spot host gets no copied codex login). */
  readonly preemptible?: boolean;
  readonly source: FactSource;
  /** HOSTS-FROM-REGISTRY-TAGS: effective tags (declared ⊕ role:<legacy role> ⊕ implications · graphs/policies/host-registry.yaml).
   *  Set by resolveFacts on every host; optional only so hand-built facts (tests · sims) stay valid. */
  readonly tags?: readonly string[];
  /** Registry lifecycle — only `active` hosts appear in `ResourceFacts.hosts` (retired/removed are in `retiredHosts`). */
  readonly state?: 'active' | 'retired' | 'removed';
  /** Registry health (GUARDIAN · ready|degraded|down|sanitizing|onboarding|retired) — explicit, else mapped from `health`. */
  readonly registryHealth?: string;
  /** GUARDIAN-only registry fields (heartbeat · sanitize · golden image · capacity) — absent until GUARDIAN writes them. */
  readonly guardian?: Readonly<Record<string, unknown>>;
  /** SPOT-BOOT-REPO-MISSING-QUARANTINE: one boot-time repository push probe. `missing` means the remote answered
   *  `repository does not exist`; absent means the probe has not run. A missing probe is not a placement candidate. */
  readonly bootPush?: 'ok' | 'missing' | 'unprobed';
  /** Consecutive `repository does not exist` push failures observed for this host. */
  readonly repoMissingStreak?: number;
  /** HOST-READINESS-GATE: GUARDIAN's last readiness verdict for the host (world registry meta.readiness · kit/host-readiness) ·
   *  absent = never measured. Placement lanes admit only `ready` (route.ts eligibility · graphs/policies/host-readiness.yaml gate). */
  readonly capability?: unknown;
  /** What the fleet can still start here, by body, as placement answered GUARDIAN (kit/fleet-conductor/body-room). */
  readonly bodyRoom?: import('../fleet-conductor/body-room.js').HostBodyRoom;
  readonly readiness?: import('../host-readiness/index.js').ReadinessRow;
  /** HOST-READINESS-GATE (OP 12-19): when GUARDIAN's registry last changed this host's health (meta.registryHealthAt) · absent = unknown. */
  readonly registryHealthAt?: string;
  readonly registryHealthRevision?: number;
  /** When the world registry first recorded this host · absent = unknown (treated as new). */
  readonly registeredAt?: string;
}

export interface LlmAccountFact {
  /** `<provider>:<account>` (e.g. `openai-codex:team`). */
  readonly id: string;
  readonly provider: string;
  readonly account: string;
  /** 0..100, null = unknown. */
  readonly usedPercent: number | null;
  readonly source: FactSource;
}

export interface ReviewPolicy {
  /** The reviewer asked first (a model id or family, matched case-insensitively as a substring). */
  readonly primary: string;
  /** Who reviews after `fallbackAfterFailures` overload failures on the same head (CEO 11-11). */
  readonly fallback: string | null;
  readonly fallbackAfterFailures: number;
  /** The fallback is skipped when its own usage is at/over this percent. */
  readonly fallbackMaxUsedPercent: number;
  /** Families never accepted as a review (CEO: no GLM). */
  readonly forbidden: readonly string[];
  /** Families asked between primary and fallback while healthy (e.g. Claude ACP). */
  readonly also: readonly string[];
  /** The fallback is also taken at once when every primary route is unavailable (at cap · no credentials · unhealthy). */
  readonly fallbackWhenPrimaryUnavailable: boolean;
}

/** One LLM route = one provider account × model (LLM-ROUTE-ONE-SOURCE: the router's table lives here, nowhere else). */
export interface LlmRouteFact {
  readonly provider: string;
  /** Usage-snapshot accounts this route draws from; the fullest one counts. */
  readonly accounts: readonly string[];
  readonly engine: string;
  readonly model: string;
  readonly cost: 'subscription' | 'credits' | 'paid';
  readonly env?: Readonly<Record<string, string>>;
  readonly owner?: string;
}
/** A use's candidate order and rules (review is not here — it is derived from `review` above). */
export interface LlmUseFact {
  readonly order: readonly string[];
  readonly pick?: 'first' | 'cheapest';
  readonly whenAllDown?: 'cheapest' | 'wait';
  readonly forbidEngines?: readonly string[];
}
export interface LlmRouting {
  readonly routes: Readonly<Record<string, LlmRouteFact>>;
  readonly uses: Readonly<Record<string, LlmUseFact>>;
  /** Who gets the 🚨 line when a use falls back. */
  readonly alarmTo: string;
}

/** Usage caps and thresholds as fractions 0..1 unless the key says Percent. */
export interface Caps {
  /** New cells step a model tier down at this share (MODEL-BY-DIFFICULTY ACCOUNT_CAP · 연료관 exhausted). */
  readonly accountCap: number;
  /** 연료관 alerts OP at this share (before the cap). */
  readonly fuelLow: number;
  /** grok weekly window counts as exhausted at this used percent. */
  readonly grokWeeklyExhaustedPercent: number;
  /** Claude 5h window: move the shared OP/OPC seat off Claude past this used percent. */
  readonly claudeSwitchPercent: number;
  /** Codex default-account cap (percent). */
  readonly codexDefaultCapPercent: number;
  readonly [key: string]: number;
}

export interface ResourceFacts {
  /** Current HQ identity from the lease or federation declaration. */
  readonly activeHqHost?: string;
  /** Active hosts only (HOSTS-FROM-REGISTRY-TAGS: a retired / removed host disappears from every consumer). */
  readonly hosts: readonly HostFact[];
  /** Retired / removed hosts (kept for audit · cost · reconcile — never routed). */
  readonly retiredHosts?: readonly HostFact[];
  /** False when the world ledger could not be read; all caller-supplied hosts then fail closed. */
  readonly registryRead?: boolean;
  /** Age in minutes when serving last-known-good ledger facts after an unreadable ledger read. */
  readonly fallbackAgeMin?: number;
  /** Active policy reservations, including names awaiting registration. */
  readonly activeReservations?: readonly import('./availability.js').HostReservation[];
  readonly warmPoolQuotas: Readonly<Record<string, Readonly<Partial<Record<'lite' | 'standard', number>>>>>;
  readonly accounts: readonly LlmAccountFact[];
  /** Account names per provider (e.g. openai-codex → team · third · default). */
  readonly accountNames: Readonly<Record<string, readonly string[]>>;
  readonly review: ReviewPolicy;
  readonly llm: LlmRouting;
  readonly caps: Caps;
  /** Named expiries (ISO). A caller asks `expiryOf(name)` instead of carrying a date literal. */
  readonly expiries: Readonly<Record<string, string>>;
  /** Hosts for tsc-timeout re-runs, in order (land.graph.retryHosts). Empty = derive from `hostsFor('tsc')`. */
  readonly retryHosts: readonly string[];
  /** CODEX-CREDIT-ACCOUNTS — per provider, the only accounts allowed to spend paid credits once their subscription window
   *  is full (CEO 11-27 15:1x: team·third stop at 100 %, default goes on into credits). A provider with no entry = no
   *  restriction (every account with a measured balance, the old behavior). No code default: absent means absent. */
  readonly creditAccounts: Readonly<Record<string, readonly string[]>>;
  readonly resolvedAt: string;
  /** Which layers answered (and every warning: missing ledger, bad policy, default used). */
  readonly sources: readonly FactSource[];
  readonly warnings: readonly string[];
}

/** The policy file (under state) — every field optional; a missing field falls through to the code default. */
export interface PolicyFile {
  readonly warmPoolQuotas?: Readonly<Record<string, Readonly<Partial<Record<'lite' | 'standard', number>>>>>;
  readonly hosts?: Readonly<Record<string, Partial<Pick<HostFact, 'roles' | 'paid' | 'paidApproved' | 'hq' | 'health' | 'priority' | 'ncpu' | 'note' | 'spotProfile' | 'preemptible' | 'tags' | 'state' | 'registryHealth'>>>>;
  readonly accountNames?: Readonly<Record<string, readonly string[]>>;
  readonly review?: Partial<ReviewPolicy>;
  /** Routes / uses replace same-named defaults; alarmTo replaces the default. */
  readonly llm?: { readonly routes?: Readonly<Record<string, LlmRouteFact>>; readonly uses?: Readonly<Record<string, LlmUseFact>>; readonly alarmTo?: string };
  readonly caps?: Readonly<Record<string, number>>;
  readonly expiries?: Readonly<Record<string, string>>;
  readonly retryHosts?: readonly string[];
  readonly creditAccounts?: Readonly<Record<string, readonly string[]>>;
}
