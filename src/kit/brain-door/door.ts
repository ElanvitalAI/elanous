// kit/brain-door/door — the ONE door every consumer asks for a brain (GUARDIAN-BRAIN-ROUTER · 대표 12-04 06:48 «훨씬 더 스마트한
// 브레인 · 구독 잔량 확인 및 로테이션 등 스마트 라우팅» ⊕ «함대가 LLM 문제까지 크게 고민 없이»).
//
// S: an Elan, a fleet child, a hand and a reviewer each walked their own chain and learned that a brain could not think only by
//    failing on it — again and again (demo organ run, aws2, 12-03: agy not signed in · Claude at its limit until 12-09).
// C: the facts existed (usage windows · caps · pace · route health · sign-in) but not per host, and failures were not fed back.
// Q: given the consumer's own ordered chain, which brain can think on THIS host now, which window should pay, and why not the rest?
// A: `brainFor` (pure · LLM-free): candidates (the consumer's chain — never invented here) → filters (tried in this run · not
//    signed in on the host · held by a failure of its class · window at cap · account policy veto) → order (billing: subscription
//    before credit · inside one rotation group (same provider ⊕ model, different accounts) the window that should be spent first:
//    mix.yaml pace state, then the soonest reset). The first survivor wins; none = a refusal with every reason, flagged all-out.
//    `classifyBrainError` turns a failure text into its hold class (policy patterns first — «tool unavailable» / «no artifact» are
//    failures — then the router's classifier) and its reset time.
//
// 세 얼굴: 관측 = the choice carries `skipped` (every candidate with its reason) ⊕ `why` · 판단 근거 = brain-door.yaml ⊕ the facts
//          passed in (ledger book · usage snapshot · caps · pace · veto · route health) · 수복과 인계 = a failure re-asked with the
//          error moves to the next brain (failover cap per run) · all-out → the live layer raises one card.
import { codexRefusedAccount, hostCouldNotRead } from '../resource-facts/codex-account-refusal.js';
import { classifyFailure } from '../../llm-route/router.js';
import { parseResetAt } from '../../llm/quota-reset.js';
import { ALL_MODELS, cellKey, brainFaults, successRates, successSince, UNREAD_LOGIN, type BrainBook, type BrainCell, type LoginUsage } from './ledger.js';
import { curveFactorFor, requireMix, type MixPolicy } from '../resource-facts/llm-mix.js';
import type { BrainDoorPolicy, HoldClass, PaceOrderState } from './policy.js';

export type Billing = 'subscription' | 'credit';
export interface BrainCandidate {
  /** Route id (LLM catalog or router route). */
  readonly id: string;
  /** Usage-snapshot provider that pays (codex · claude · agy · grok · zai · openrouter). */
  readonly provider: string;
  /** Accounts the route draws from ([] = the provider as a whole — the fullest window counts). */
  readonly accounts: readonly string[];
  readonly billing: Billing;
  readonly model: string;
  /** Sign-in check that says whether this brain can think on a host (null = none — native OAuth / key). */
  readonly signin: 'claude' | 'agy' | null;
  /** The vendor quota pool this model burns (catalog pools) — another pool of the same login never decides for it. */
  readonly pool?: string | null;
  /** Where the brain thinks when that is not the asking host (an HQ relay session) — its sign-in and holds are read there. */
  readonly host?: string;
  /** The account of this route thinks only as an HQ relay session (policy roles.<r>.relay_only): never on a login of the asking host. */
  readonly relayOnly?: boolean;
  /** Route id of the health book / account policy when `id` names a door variant of it. */
  readonly route?: string;
  /** The caller checks this brain's sign-in on the host itself (`BrainAsk.admit`), so recorded sign-in facts do not decide. */
  readonly probed?: boolean;
  /** Catalog facts of the model: its family (policy `fit.families`) and its context window in tokens. */
  readonly family?: string;
  readonly context?: number | null;
  /** Why this step names no brain (an alias that resolves to nothing) — always skipped, with the reason. */
  readonly unresolved?: string;
}
/** What the work needs of its brain (내부 문서 `BRAIN-DOOR`). `work`, `contextTokens`, `vision`, `fast` and `notAuthor` decide;
 *  `difficulty`, `body` and `tokens` are recorded with the answer. */
export interface BrainNeeds {
  readonly difficulty?: 'high' | 'medium' | 'low'; readonly work?: 'implement' | 'write' | 'judge'; readonly contextTokens?: number;
  readonly fast?: boolean; readonly vision?: boolean; /** the usage provider that wrote the work under review — it does not judge itself */ readonly notAuthor?: string; readonly body?: string; readonly tokens?: number;
  /** the goal names a security class (money · secret · delete · permission · customer): a family with `never: [guarded]` does not take it */ readonly guarded?: boolean;
}
export interface UsageRowIn { readonly provider: string; readonly account: string; readonly usedPercent: number | null; readonly resetsAt?: number; readonly leftUsd?: number; readonly status: string;
  /** used percent of the running five-hour window, when the vendor tells it apart from the week */ readonly shortPercent?: number;
  /** when the window was measured (ms) — absent = unknown, it clears no hold */ readonly observedAtMs?: number; readonly fullSinceMs?: number }
export interface DoorFacts {
  /** LLM-CURVE-BYPASS-PATHS: the usage-curve policy (absent = live mix.yaml · null = no curve). */
  readonly curvePolicy?: Pick<MixPolicy, 'usageCurve' | 'payers'> | null;
  readonly book: BrainBook;
  /** when the newest install on this host ended (ms) · absent = none on file */ readonly installedAtMs?: number;
  readonly usage: readonly UsageRowIn[];
  /** Vendor accounts measured through their own login (absent = none said: `usage` ⊕ `usageHost` decide). */
  readonly logins?: readonly LoginUsage[];
  /** The host whose logins `usage` measured (absent = not said: it speaks for every host). */
  readonly usageHost?: string;
  /** `<usage provider>:<account>` → cap % (accounts.yaml subscription_cap_percent · null = prepaid) · `<usage provider>:*` = the vendor's own
   *  stop line — absent = defaultCapPct. */
  readonly caps: Readonly<Record<string, number | null>>;
  readonly defaultCapPct: number;
  /** `<usage provider>:<account>` → pace state ⊕ window end (llm/mix.yaml pacing). */
  readonly pace: Readonly<Record<string, { readonly state: PaceOrderState; readonly endMs: number | null; /** used ÷ elapsed share (> 1 = too fast) */ readonly ratio?: number | null }>>;
  /** Account policy veto (credits budget · floor · skipped accounts) — a reason, or null. */
  veto?(c: BrainCandidate, host: string): string | null;
  /** Somebody asked for this account to come last among the accounts of its own model (`eln policy override … --action demote`). It opens nothing. */
  demoted?(c: BrainCandidate): boolean;
  /** Why nobody may use this vendor account (a ban on the account itself, by its short hash), or null. A null login = nobody knows whose it is. */
  loginBan?(provider: string, login: string | null): string | null;
  /** The router's own route health for this id (llm-route-state.json) — a reason when down, or null. */
  routeDown?(id: string): string | null;
  /** Live OAuth lease account on `host` for `provider` (a live lease is login evidence for that account on that host). */
  leasedAccount?(host: string, provider: string): string | null;
}
export interface Tried { readonly id: string; readonly error?: string }
export interface BrainAsk {
  readonly role: string;
  readonly host: string;
  readonly candidates: readonly BrainCandidate[];
  /** Brains this run already tried (in order) — the failover state the consumer carries. */
  readonly tried?: readonly Tried[];
  readonly nowMs: number;
  readonly needs?: BrainNeeds;
  /** `<usage provider>:<account>` → runs already sent there whose use the snapshot does not show yet (one tick places many). */
  readonly running?: Readonly<Record<string, number>>;
  /** `<usage provider>` → its goals running now in the body asked for (`needs.body`), on every host · `<usage provider>@<host>` → those on that host */
  readonly inBody?: Readonly<Record<string, number>>;
  /** The caller's last check on the brain about to be picked (its binary, login and door on the host) — a reason = the next one.
   *  Asked in order and only until one passes. */
  readonly admit?: (c: BrainCandidate) => string | null;
}
export interface Skip { readonly id: string; readonly why: string }
export type BrainChoice =
  | { readonly ok: true; readonly role: string; readonly host: string; readonly id: string; readonly provider: string; readonly model: string;
      readonly billing: Billing; readonly account: string | null; readonly why: string; readonly skipped: readonly Skip[]; readonly failoverLeft: number; /** the brains that would follow, in order */ readonly next?: readonly string[]; readonly pace?: number | null; readonly needs?: BrainNeeds }
  | { readonly ok: false; readonly role: string; readonly host: string; readonly refused: string; readonly skipped: readonly Skip[]; readonly allOut: boolean; readonly needs?: BrainNeeds };

/** Pure: is this window burning faster than it lasts? Unmeasured = no. */
export const overPace = (ratio: number | null | undefined): boolean => (ratio ?? 0) > 1;

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z';

/** Pure: a failure text → hold class ⊕ reset time (policy patterns first, then the router classifier). */
export function classifyBrainError(text: string, policy: BrainDoorPolicy, now: Date): { class: HoldClass; resetAt: string | null } {
  let cls: HoldClass | null = null;
  // The refusal quotes the ban's own words, and those can hold a number that reads as an error code (12-23: «20,401» → sign-in fault).
  // A server that could not read the owner's numbers refuses for itself: that says nothing about the account (12-25 19:09: one spot's refusals
  // held `default` for the whole fleet for eight hours, and with Gemini full no brain was left).
  if (codexRefusedAccount(text)) return { class: hostCouldNotRead(text) ? 'unknown' : 'policy', resetAt: null };
  if (policy.patterns.unknown?.some(r => r.test(text))) return { class: 'unknown', resetAt: null };
  for (const [c, res] of Object.entries(policy.patterns) as [HoldClass, RegExp[]][]) if (res.some(r => r.test(text))) { cls = c; break; }
  if (!cls) {
    const fallback = classifyFailure(text);
    // The router also recognizes generic quota vocabulary. Account holds require the policy's evidence patterns.
    cls = fallback === 'quota' ? 'unknown' : fallback;
  }
  // «not signed in» is a sign-in fault (host-scoped auth), even though the router reads it as auth too
  if (cls === 'unusable' && /not signed in|sign[ -]?in required|not logged in/iu.test(text)) cls = 'auth';
  const reset = cls === 'quota' || cls === 'overload' ? parseResetAt(text, now) ?? null : null;
  return { class: cls, resetAt: reset };
}

// The words a brain call itself ends with: a status, a refusal, a sign-in or a broken line, as our clients and the vendors' CLIs write them.
const CALL_ENDS = [
  '(?:LLM|Codex) API [45]\\d\\d\\b', '(?:HTTP )?(?:401 Unauthorized|402 Payment Required|403 Forbidden|429 Too Many Requests|5\\d\\d (?:Internal|Bad Gateway|Service|Gateway|Overloaded))',
  // The status alone in front, as a vendor writes it: «529 overloaded_error: …», «429 rate limit». «429 tokens» is about the work.
  '(?:API Error: )?(?:401|402|403|429|5\\d\\d)[ :]+(?:\\{|[Tt]oo many requests|[Ss]ervice unavailable|Service Unavailable|[\\w-]*(?:_error|[Oo]verloaded|unavailable|[Uu]nauthori[sz]ed|[Ff]orbidden|[Rr]ate[ _-]?limit)\\b)', '(?:overloaded|rate_limit|authentication|permission|billing|api)_error\\b',
  'Codex account refused: ', '(?:brain supply: )?no brain supplied for ', '(?:supervisor )?brain-call-failed(?:: | \\()', 'brain relay (?:payer-at-cap|saturated|cooling-down|draining|unreachable|relay-down|session-lost|stream-broken)\\b',
  '[A-Z][\\w ]{0,30} (?:is not signed in on this machine|sign-in expired)', "You've hit your (?:usage )?limit", 'insufficient_quota', 'server_is_overloaded',
  'stream idle timeout after', 'fetch failed', 'socket hang up', 'The socket connection was closed', '(?:getaddrinfo|connect|read) E[A-Z]+\\b',
  'tools? (?:unavailable|(?:is|are) not available)', 'produced no artifacts?\\b', 'empty (?:reply|answer|response)\\b',
].join('|');
const CALL_END = new RegExp(`(?:^| · |\\n|(?:last reply|Error|aborted|stopped|failed): )((?:${CALL_ENDS})[\\s\\S]*)$`, 'u');

/** Pure: the part of a body's report that is the answer of its brain call, or null. A report also holds the body's own words and the names of
 *  tests, and those say «refuses», «limit reached» or «overload» about the work (12-24: a test name held an account for the whole fleet). */
export function brainCallError(report: string): string | null {
  return CALL_END.exec(report.replace(/«[^»]*(?:»|$)/gu, '«…»'))?.[1]?.trim() ?? null;
}

/** Pure: is this (provider, account) held on this host now, and why. */
export function holdOf(book: BrainBook, policy: BrainDoorPolicy, host: string, provider: string, account: string, nowMs: number): string | null {
  return holdsOf(book, policy, host, provider, account, nowMs)[0]?.reason ?? null;
}

// BRAIN-CHOICE-READS-ITS-ROWS: the status table asks once per host × account over every host's failures, so a time is parsed once per row.
const failedAt = new WeakMap<BrainCell['failures'][number], number>();
const msOf = (f: BrainCell['failures'][number]): number => {
  let ms = failedAt.get(f);
  if (ms === undefined) { ms = Date.parse(f.at); failedAt.set(f, ms); }
  return ms;
};

/** Pure: EVERY live hold of (provider, account) on this host, newest first, with its class — holdOf is the first one's reason.
 *  REVIEW-ROUTE-HONORS-MIX (OP 12-17): a release must see an older non-quota hold under a newer quota one. */
export function holdsOf(book: BrainBook, policy: BrainDoorPolicy, host: string, provider: string, account: string, nowMs: number, usage: DoorFacts | null = null): { cls: string; reason: string; cell: string }[] {
  const out: { cls: string; reason: string; cell: string }[] = [];   // cell = the account the hold was written for ('*' = the provider as a whole)
  const accounts = account === '*' ? ['*'] : [account, '*'];
  const local: BrainCell[] = accounts.map(a => book.get(cellKey(host, provider, a))).filter((c): c is BrainCell => !!c);
  const anyHost: BrainCell[] = [...book.values()].filter(c => c.provider === provider && (account === '*' || accounts.includes(c.account)));
  const staleMs = policy.staleAfterMin * 60_000;
  const max = (xs: (string | null | undefined)[]) => Math.max(-Infinity, ...xs.map(x => (x ? Date.parse(x) : -Infinity)));
  const localOk = max(local.map(c => c.lastOkAt));
  const anyOk = max(anyHost.map(c => c.lastOkAt));
  // REVIEW-ROUTE-HONORS-MIX (OP 12-17 · #47115 r1 m2): for a QUOTA failure a provider-wide ('*') question counts only provider-wide
  // successes — a named account's room clears that account's question (and the account-less '*' quota row FOR it), never the provider
  // as a whole. Quota always ends (its reset or hold_min), so this never makes a '*' question wait forever; other classes keep «any ok».
  const anyStarOk = max(anyHost.filter(c => c.account === '*').map(c => c.lastOkAt));
  const own = book.get(cellKey(host, provider, account));
  const ownLogin = account !== '*' && account !== 'default' && own?.signin?.signedIn === true;
  // The vendor account signed in here (hosts share a provider, not an account): its own faults hold it, its own room releases it.
  const me = usage?.logins ? payingLogin(usage, book, host, provider, account) : null;
  const mine = me ? usage!.logins!.find(l => l.provider === provider && l.login === me) : undefined;
  const measuredAt = me ? loginRoomAt(mine, usage!, policy, nowMs) : usage && !otherLogin(usage, policy, host, provider) ? roomMeasuredAt(usage, policy, provider, account, nowMs) : -Infinity;
  // sign-in: a fresh «not signed in» on this host with no newer success here
  for (const c of local) {
    if (!c.signin || c.signin.signedIn) continue;
    const at = Date.parse(c.signin.at);
    if (nowMs - at <= staleMs && at > localOk) out.push({ cls: 'signin', reason: `not signed in on ${host}${c.account === '*' ? '' : ` as ${c.account}`} (checked ${iso(at)})`, cell: c.account });
  }
  const localSignedInAt = max(local.map(c => (c.signin?.signedIn ? c.signin.at : null)));
  const fails = [
    ...local.flatMap(c => c.failures.filter(f => policy.hostScoped.has(f.class as HoldClass)).map(f => ({ f, okAt: Math.max(localOk, f.class === 'auth' || f.class === 'expired' ? localSignedInAt : -Infinity), scope: host, cell: c.account }))),
    // a '*' quota row needs a '*' success · a NAMED account's quota row is answered by that account's own success (#47115 r1c should)
    ...anyHost.flatMap(c => {
      let quotaOk: number | undefined;
      const okFor = (cls: string): number => account !== '*' || cls !== 'quota' ? anyOk
        : quotaOk ??= c.account === '*' ? anyStarOk : max(anyHost.filter(x => x.account === c.account).map(x => x.lastOkAt));
      const localHash = local.find(x => x.signin?.signedIn && x.signin.loginHash)?.signin?.loginHash;
      return c.failures.filter(f => {
        if (policy.hostScoped.has(f.class as HoldClass)) return false;
        if (f.class !== 'quota' || c.account !== '*') return true;
        if (f.loginHash && localHash) return f.loginHash === localHash;
        if (me && f.login) return me === f.login;
        // Old rows have no identity field and retain legacy semantics; explicit or partially known identities are host-scoped.
        return f.loginHash !== undefined || localHash ? c.host === host : true;
      }).map(f => ({
        f,
        okAt: f.class === 'quota' && c.account === '*' && (f.loginHash || (account === '*' && localHash))
          ? max(anyHost.filter(x => f.loginHash
            ? (x.account === '*' && x.signin?.loginHash === f.loginHash) || (account !== '*' && x.account === account && (x.signin?.loginHash ? x.signin.loginHash === f.loginHash : x.host === host))
            : x.account === '*' && x.host === c.host).map(x => x.lastOkAt))
          : okFor(f.class),
        scope: 'account',
        cell: c.account,
      }));
    }),
  ].filter(({ f, okAt, cell }) => {
    // A failure that a later answer closed holds nothing and is no part of a flap (one class has one okAt there). One answer proves no
    // room on an account that may go on with paid credits: only its measured window does.
    if (!(msOf(f) > okAt) && !(f.class === 'quota' && me && f.login)) return false;
    if (me && f.login && f.login !== me) return false;
    // A failure that names no account names its reset: the one whose measured window ends then had it, not this one (12-22: held every host).
    if (f.class === 'quota' && mine && !f.login && cell === '*' && f.resetAt) {
      const endsThen = (l: LoginUsage) => l.windows.some(w => w.resetsAt === Date.parse(f.resetAt!));
      if (!endsThen(mine) && usage!.logins!.some(l => l.provider === provider && l.login !== me && endsThen(l))) return false;
    }
    // Older ledger rows may already have recorded an observation error as quota.
    if (policy.holdMin[f.class as HoldClass] === 0) return false;
    const error = f.error;
    return !(f.class === 'quota' && error && policy.patterns.unknown?.some(r => r.test(error)));
  }).sort((a, b) => msOf(b.f) - msOf(a.f));
  for (const { f, okAt, scope, cell } of fails) {
    // A quota failure that names no account is the host's default login's: it does not hold an account with its own login here.
    if (f.class === 'quota' && cell === '*' && ownLogin) continue;
    const at = msOf(f);
    const cls = f.class as HoldClass;
    // A measured window with room, taken long enough after the failure that a short window cannot be the one that closed, ends it.
    if (cls === 'quota' && measuredAt >= at + (mine && mine.windows.some(w => w.window === 'five_hour') ? 0 : (policy.roomClearsAfterMin ?? Infinity) * 60_000)) continue;
    const recent = fails.filter(x => x.f.class === f.class && at - msOf(x.f) <= policy.flap.windowMin * 60_000 && msOf(x.f) <= at && msOf(x.f) > okAt).length;
    const base = policy.holdMin[cls] ?? null;
    let until: number;
    if (cls === 'quota' || cls === 'overload') {
      const r = f.resetAt ? Date.parse(f.resetAt) : NaN;
      until = Number.isFinite(r) ? r : at + (base ?? 0) * 60_000;
    } else if (base === null) until = Infinity;
    else until = at + base * 60_000 * (recent >= policy.flap.count ? 2 ** Math.min(policy.flap.maxDoublings, recent - policy.flap.count + 1) : 1);
    if (nowMs < until) {
      const err = f.error ? ` — ${f.error.slice(0, 120)}` : '';
      out.push({ cls, reason: `${cls} ${scope === 'account' ? 'on the account' : `on ${host}`} since ${iso(at)}${until === Infinity ? ' (until a sign-in or a success)' : ` until ${iso(until)}`}${err}`, cell });
    }
  }
  return out;
}

/** Pure: the vendor account signed in on `host` under this name (null = never probed there). */
function loginAt(book: BrainBook, host: string, provider: string, account: string): string | null {
  return book.get(cellKey(host, provider, account))?.login ?? (account === '*' || account === 'default' ? book.get(cellKey(host, provider, '*'))?.login ?? null : null);
}
/** Pure: the vendor account that pays on this host — its recorded sign-in, else (on the host the snapshot was taken on) the login measured there. */
function payingLogin(facts: DoorFacts, book: BrainBook, host: string, provider: string, account: string): string | null {
  const told = loginAt(book, host, provider, account);
  if (told === UNREAD_LOGIN) return null; // not the snapshot's either: it was read from the same file, earlier
  return told ?? (host === facts.usageHost ? facts.logins?.find(x => x.provider === provider && x.account === (account === '*' ? 'default' : account))?.login ?? null : null);
}
const allModels = (l: LoginUsage) => l.windows.filter(w => w.pool === ALL_MODELS);
/** Pure: the windows of one vendor account as usage rows (each judged against the provider's cap and curve). */
const loginRows = (l: LoginUsage): UsageRowIn[] => allModels(l).map(w => ({ provider: l.provider, account: w.pool, usedPercent: w.usedPercent, ...(w.resetsAt !== null ? { resetsAt: w.resetsAt } : {}), status: 'ok', observedAtMs: l.observedAtMs }));
/** Pure: when this account's own login last showed room in every window (−∞ = never, or not now). */
function loginRoomAt(l: LoginUsage | undefined, facts: DoorFacts, policy: BrainDoorPolicy, nowMs: number): number {
  return l ? roomMeasuredAt({ ...facts, usage: loginRows(l) }, policy, l.provider, '*', nowMs) : -Infinity;
}

export interface PaidSuspect { readonly provider: string; /** the vendor account's short name, or the account name */ readonly account: string; readonly hosts: readonly string[]; readonly why: string }
/** Pure: accounts that answered after they were measured full — something other than the subscription is paying (대표 12-22 confirmed on
 *  a Claude account: week 100 %, answers fine, extra credits). An answer that names no account accuses nobody. */
export function paidSuspects(facts: DoorFacts, policy: BrainDoorPolicy, nowMs: number): PaidSuspect[] {
  const skew = (policy.clockSkewSec ?? 0) * 1000;
  const judge = (provider: string, account: string, fullSinceMs: number | undefined, resets: readonly (number | null | undefined)[], mine: (c: BrainCell) => boolean): PaidSuspect[] => {
    const end = Math.max(...resets.map(r => r ?? Infinity));
    if (fullSinceMs === undefined || nowMs >= end) return [];
    const ok = [...facts.book.values()].filter(c => c.provider === provider && mine(c) && c.lastOkAt !== null && Date.parse(c.lastOkAt) > fullSinceMs + skew);
    if (!ok.length) return [];
    const last = Math.max(...ok.map(c => Date.parse(c.lastOkAt!)));
    return [{ provider, account, hosts: [...new Set(ok.map(c => c.host))].sort(), why: `paid extra usage suspected: ${provider}:${account} answered at ${iso(last)} with its window full since ${iso(fullSinceMs)}${end === Infinity ? '' : ` (resets ${iso(end)})`}` }];
  };
  const measured = new Set((facts.logins ?? []).map(l => l.provider));
  return [
    ...(facts.logins ?? []).flatMap(l => judge(l.provider, l.login, l.fullSinceMs, allModels(l).filter(w => w.usedPercent >= 100).map(w => w.resetsAt), c => c.lastOkLogin === l.login)),
    ...facts.usage.filter(u => !measured.has(u.provider)).flatMap(u => judge(u.provider, u.account, u.fullSinceMs, [u.resetsAt], c => c.account === u.account)),
  ];
}

/** Pure: does the usage snapshot measure another host's login of this provider (so it says nothing about `host`)? */
function otherLogin(facts: DoorFacts, policy: BrainDoorPolicy, host: string, provider: string): boolean {
  return !facts.logins && !!facts.usageHost && facts.usageHost !== host && Object.values(policy.providers).some(p => p.usage === provider && p.hostLogin);
}

/** Pure: the used % at which this account takes no more work (null = prepaid): its own line, else its vendor's (`<provider>:*`), else the default. */
export function capOf(facts: Pick<DoorFacts, 'caps' | 'defaultCapPct'>, provider: string, account: string): number | null {
  for (const key of [`${provider}:${account}`, `${provider}:*`]) if (key in facts.caps) return facts.caps[key]!;
  return facts.defaultCapPct;
}

/** Pure: when every window of (provider, account) was last measured with room (−∞ = never, or one is at its cap). A pool name reads
 *  that pool · '*' and `default` read every row of the provider · another account needs its own row. */
function roomMeasuredAt(facts: DoorFacts, policy: BrainDoorPolicy, provider: string, account: string, nowMs: number): number {
  const all = facts.usage.filter(u => u.provider === provider);
  const named = all.filter(u => u.account === account);
  const rows = named.length ? named : account === '*' || account === 'default' ? all : [];
  if (!rows.length) return -Infinity;
  const latest = nowMs + (policy.clockSkewSec ?? 0) * 1000;
  return Math.min(...rows.map(r => {
    const cap = capOf(facts, provider, r.account) ?? facts.defaultCapPct;
    return r.status === 'ok' && r.usedPercent !== null && r.usedPercent < cap && r.observedAtMs !== undefined && r.observedAtMs <= latest ? r.observedAtMs : -Infinity;
  }));
}

/** Pure: is there any evidence that this brain is signed in on `host` (a sign-in fact or a success)? */
function signinKnown(book: BrainBook, host: string, provider: string, accounts: readonly string[]): boolean {
  return [...accounts, '*'].some(a => { const c = book.get(cellKey(host, provider, a)); return !!c && (c.signin?.signedIn === true || c.lastOkAt !== null); });
}

/** Pure: the vendor sends usage rows but none carries this pool's name (it was renamed) — what was looked for and what is there. */
export function renamedPool(c: BrainCandidate, usage: readonly UsageRowIn[]): { readonly provider: string; readonly pool: string; readonly rows: readonly string[] } | null {
  const rows = c.pool ? usage.filter(u => u.provider === c.provider).map(u => u.account) : [];
  return rows.length && !rows.includes(c.pool!) ? { provider: c.provider, pool: c.pool!, rows: [...new Set(rows)] } : null;
}

/** Pure: the window verdict of a candidate's accounts — at cap → reason; else the pace sort key. */
function windowOf(c: BrainCandidate, facts: DoorFacts): { atCap: string | null; /** the fullest window that pays */ used: number | null; account: string | null; paceRank: number; endMs: number; ratio: number | null; order: readonly PaceOrderState[] } {
  const all = facts.usage.filter(u => u.provider === c.provider);
  const own = all.filter(u => c.pool ? u.account === c.pool : c.accounts.length === 0 || c.accounts.includes(u.account));
  // A pool no row is named after (the vendor renamed it): any of the vendor's windows may be the one that pays, so every one of them counts.
  const rows = (own.length || !c.pool ? own : all).filter(u => u.status === 'ok');
  for (const r of rows) {
    if (typeof r.leftUsd === 'number') { if (r.leftUsd <= 0) return { atCap: `${c.provider}:${r.account} balance empty`, used: r.usedPercent, account: r.account, paceRank: 0, ratio: null, endMs: Infinity, order: [] }; continue; }
    const key = `${c.provider}:${r.account}`;
    const cap = capOf(facts, c.provider, r.account);
    if (cap !== null && cap !== undefined && r.usedPercent !== null && r.usedPercent >= cap) {
      return { atCap: `${key} ${r.usedPercent}% used ≥ cap ${cap}%${typeof r.resetsAt === 'number' ? ` (resets ${iso(r.resetsAt)})` : ''}`, used: r.usedPercent, account: r.account, paceRank: 0, ratio: null, endMs: Infinity, order: [] };
    }
    // LLM-CURVE-BYPASS-PATHS: the usage curve can turn a payer off below its fixed cap (claude · grok at 80 %).
    if (curveFactorFor(c.provider, r.usedPercent, facts.curvePolicy === undefined ? requireMix() : facts.curvePolicy) <= 0) {
      return { atCap: `${key} ${r.usedPercent}% used — usage curve ×0 (mix.yaml usage_curve)`, used: r.usedPercent, account: r.account, paceRank: 0, ratio: null, endMs: Infinity, order: [] };
    }
  }
  const account = c.accounts.length === 1 ? c.accounts[0]! : null;
  const p = c.pool ?? account ? facts.pace[`${c.provider}:${c.pool ?? account}`] : undefined;
  const used = rows.flatMap(r => typeof r.leftUsd !== 'number' && r.usedPercent !== null ? [r.usedPercent] : []);
  return { atCap: null, used: used.length ? Math.max(...used) : null, account, ratio: p?.ratio ?? null, paceRank: -1, endMs: p?.endMs ?? Infinity, order: p ? [p.state] : ['unknown'] };
}

/** Pure: BRAIN-SHARE-BEFORE-FULL — the used % of this brain's five-hour window, once it is high and the brain holds its share of the running work.
 *  12-25 19:34: every new body went to Gemini until its window closed; twelve of them ended at once and other brains started from zero. */
function mixedAt(c: BrainCandidate, facts: DoorFacts, inBody: BrainAsk['inBody'], policy: BrainDoorPolicy): number | null {
  const rule = policy.shortWindow, used = Math.max(-1, ...facts.usage.filter(u => u.provider === c.provider && (!c.pool || u.account === c.pool)).map(u => u.shortPercent ?? -1));
  if (!rule || used < rule.mixAtPercent) return null;
  const all = Object.entries(inBody ?? {}).reduce((n, [k, v]) => n + (k.includes('@') ? 0 : v), 0); // `<payer>@<host>` counts the same goals again
  return (inBody?.[c.provider] ?? 0) >= rule.share * (all + 1) ? used : null;
}

/** Pure: why this brain cannot do this work at all (null = it can). An unlisted family is not known to see or to be fast. */
export function unfitFor(c: BrainCandidate, needs: BrainNeeds | undefined, role: string, policy: BrainDoorPolicy): string | null {
  const traits = policy.fit?.families[c.family ?? ''];
  const work = [needs?.guarded ? 'guarded' : undefined, needs?.work, role].find(w => w && traits?.never.includes(w));
  if (work) return `${c.family} is never used for ${work === 'guarded' ? 'work that names a security class' : work}`;
  if (!needs) return null;
  if (needs.notAuthor && needs.notAuthor === c.provider) return `${c.provider} wrote this work — another vendor judges it`;
  if (needs.contextTokens && c.context && needs.contextTokens > c.context) return `needs ${needs.contextTokens} tokens of context, ${c.model} has ${c.context}`;
  if (needs.vision && !traits?.has.includes('vision')) return `needs vision, not known for ${c.family ?? c.model}`;
  return null;
}

/** Pure: the brain for one ask. */
export function brainFor(ask: BrainAsk, facts: DoorFacts, policy: BrainDoorPolicy): BrainChoice {
  const { role, host, nowMs } = ask;
  const tried = ask.tried ?? [];
  const skipped: Skip[] = [];
  if (tried.length >= policy.failoverMaxPerRun) {
    return { ok: false, role, host, refused: `failover cap: ${tried.length} brains tried in this run (brain-door.yaml failover.max_per_run ${policy.failoverMaxPerRun}) — ${tried.map(t => `${t.id}${t.error ? `: ${t.error.slice(0, 80)}` : ''}`).join(' · ')}`, skipped, allOut: false };
  }
  const triedIds = new Set(tried.map(t => t.id));
  const ruleOf = policy.roles[role];
  type Live = { c: BrainCandidate; idx: number; account: string | null; pace: number; endMs: number; ratio: number | null; /** the pace once the runs already sent have used their share */ load: number | null; /** too full for a long job, and how full */ nearFull: number | null; /** its five-hour window fills up and it already has its share of the running work: how full */ mixed: number | null; /** no result lately: only when no other brain can take the work */ braked: string | null };
  const live: Live[] = [];
  const suspects = paidSuspects(facts, policy, nowMs);
  // How much more of the window is spoken for than the snapshot says (1 = nothing sent since).
  const reserved = (provider: string, account: string | null): number => {
    const runs = ask.running?.[`${provider}:${account}`] ?? 0;
    const used = facts.usage.find(u => u.provider === provider && u.account === account)?.usedPercent;
    return runs && used && policy.fit ? (used + runs * policy.fit.runPct) / used : 1;
  };
  ask.candidates.forEach((c, idx) => {
    if (triedIds.has(c.id)) { skipped.push({ id: c.id, why: 'already tried in this run' }); return; }
    if (c.unresolved) { skipped.push({ id: c.id, why: c.unresolved }); return; }
    if (c.relayOnly && !c.host) { skipped.push({ id: c.id, why: 'thinks only through the HQ relay (its login stays on HQ)' }); return; }
    const unfit = unfitFor(c, ask.needs, role, policy);
    if (unfit) { skipped.push({ id: c.id, why: unfit }); return; }
    let braked: string | null = null;
    // BRAKE-COUNTS-BRAIN-FAULTS (12-24: 135 runs without a result, none of them the fault of a login or a limit, held every server back 43 times).
    const after = policy.fit?.success.oneAtATimeAfter, out = ask.inBody?.[c.provider] ?? 0, here = ask.inBody?.[`${c.provider}@${host}`] ?? 0;
    if (ruleOf?.fit && after && out && ask.needs?.work && ask.needs.body) {
      const lost = brainFaults(facts.book, ask.needs.work, c.provider, ask.needs.body, nowMs - policy.fit!.success.windowDays * 86_400_000, host);
      if (here && lost.here >= after) { skipped.push({ id: c.id, why: `it gave no answer in ${lost.here} ${ask.needs.body} runs on this server: one goal at a time here until one gives a result, and ${here} is running` }); return; }
      if (lost.servers >= after) braked = `it gave no answer on ${lost.servers} servers since its last ${ask.needs.body} result: one goal at a time until one gives a result, and ${out} is running`;
    }
    const down = facts.routeDown?.(c.route ?? c.id) ?? null;
    if (down) { skipped.push({ id: c.id, why: `route health: ${down}` }); return; }
    const at = c.host ?? host;
    // Its account may be at 100% and go on with paid credits: no measured room, no work (12-22).
    if (ruleOf?.signinRequired && otherLogin(facts, policy, at, c.provider)) {
      skipped.push({ id: c.id, why: `the ${c.provider} account of ${at} is not measured — the usage snapshot is ${facts.usageHost}'s login` }); return;
    }
    const accts = c.accounts.length ? c.accounts : [c.pool ?? '*'];
    // Codex credentials are host- and account-specific: a provider-wide detection is not a login for a named account.
    // A live lease on the host is login evidence for that account; when a role does not require sign-in and the host has no
    // per-account codex sign-in records, only leases/records decide.
    const hasPerAccountSignin = c.provider === 'codex' && [...facts.book.values()].some(
      v => v.host === at && v.provider === 'codex' && v.account !== '*' && !!v.signin,
    );
    if (((c.accounts.length > 0 && hasPerAccountSignin) || ruleOf?.signinRequired) && c.provider === 'codex' && !(c.probed && ask.admit)) {
      const skewMs = (policy.clockSkewSec ?? 0) * 1000;
      const leased = facts.leasedAccount?.(at, c.provider) ?? null;
      const valid = accts.some(account => {
        if (leased === account) return true;
        const cell = facts.book.get(cellKey(at, c.provider, account));
        if (cell?.signin?.signedIn === false) return false;
        const fresh = (time: string | null | undefined) => {
          const age = time ? nowMs - Date.parse(time) : Infinity;
          return age >= -skewMs && age <= policy.staleAfterMin * 60_000;
        };
        return (cell?.signin?.signedIn === true && fresh(cell.signin.at)) || (account !== '*' && fresh(cell?.lastOkAt));
      });
      if (!valid) { skipped.push({ id: c.id, why: `codex account sign-in on ${at} unknown or not signed in` }); return; }
    }
    let paying = facts;
    const login = Object.values(policy.providers).some(p => p.usage === c.provider && p.hostLogin) ? payingLogin(facts, facts.book, at, c.provider, accts[0]!) : undefined;
    const banned = login === undefined ? null : facts.loginBan?.(c.provider, login);
    if (banned) { skipped.push({ id: c.id, why: banned }); return; }
    if (facts.logins && login !== undefined) {
      const l = facts.logins.find(x => x.provider === c.provider && x.login === login && nowMs - x.observedAtMs <= policy.staleAfterMin * 60_000);
      const rows = l ? loginRows(l) : [];
      // Its account may be at 100% and go on with paid credits: no measured room, no work (12-22).
      if (ruleOf?.signinRequired && !rows.length) { skipped.push({ id: c.id, why: `the ${c.provider} account of ${at} ${login ? `(${login}) ` : ''}is not measured` }); return; }
      if (rows.length) paying = { ...facts, usage: rows };
      else if (at !== facts.usageHost) paying = { ...facts, usage: [] };
      const s = suspects.find(x => x.provider === c.provider && x.account === login);
      if (s) { skipped.push({ id: c.id, why: s.why }); return; }
    } else if (c.accounts.length) {
      const named = c.accounts.map(a => suspects.find(x => x.provider === c.provider && x.account === a));
      if (named.every(Boolean)) { skipped.push({ id: c.id, why: named[0]!.why }); return; }
    }
    const holds = accts.map(a => holdsOf(facts.book, policy, at, c.provider, a, nowMs, facts)
      .find(h => !(c.probed && ask.admit && ['signin', 'auth', 'expired'].includes(h.cls)))?.reason ?? null);
    // the route is held when every account it can draw from is held (one free account is enough)
    if (holds.every(Boolean)) { skipped.push({ id: c.id, why: holds[0]! }); return; }
    if (ruleOf?.signinRequired && c.signin && !(c.probed && ask.admit) && !signinKnown(facts.book, at, c.provider, accts)) {
      skipped.push({ id: c.id, why: `sign-in on ${at} unknown — never measured there` }); return;
    }
    const w = windowOf(c, paying);
    if (w.atCap) { skipped.push({ id: c.id, why: w.atCap }); return; }
    const vetoed = facts.veto?.(c, at) ?? null;
    if (vetoed) { skipped.push({ id: c.id, why: `account policy: ${vetoed}` }); return; }
    const state = w.order[0] ?? 'unknown';
    const rank = policy.paceOrder.indexOf(state);
    live.push({ c, idx, account: w.account, pace: rank < 0 ? policy.paceOrder.length : rank, endMs: w.endMs, ratio: w.ratio, load: w.ratio === null ? null : w.ratio * reserved(c.provider, w.account), nearFull: ruleOf?.long && w.used !== null && w.used >= (policy.nearFullPercent ?? Infinity) ? w.used : null, mixed: ruleOf?.long ? mixedAt(c, paying, ask.inBody, policy) : null, braked });
  });
  const over = (l: Live): boolean => overPace(l.load);
  // rotation: inside a group (same provider ⊕ model) the window to spend first takes the group's first slot
  const groups = new Map<string, Live[]>();
  for (const l of live) { const k = `${l.c.provider}\u0000${l.c.model}`; groups.set(k, [...(groups.get(k) ?? []), l]); }
  const slotted: Live[] = [...live];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const slots = members.map(m => slotted.indexOf(m)).sort((a, b) => a - b);
    // Both windows burning too fast: the slower one, whatever resets first (12-22: `third` was drained ahead of `team`).
    // Runs already sent and not yet in the snapshot: the lighter account next, also when the other window resets first.
    const sent = members.some(m => m.load !== m.ratio);
    const best = [...members].sort((a, b) => a.pace - b.pace || (sent || (over(a) && over(b)) ? (a.load ?? 0) - (b.load ?? 0) : 0) || a.endMs - b.endMs || a.idx - b.idx);
    slots.forEach((s, i) => { slotted[s] = best[i]!; });
  }
  const billRank = (b: Billing) => { const i = policy.billingOrder.indexOf(b); return i < 0 ? policy.billingOrder.length : i; };
  // Fit (after the hard filters): the asked speed · a window with spare that resets soon (it would be lost) · then more spare · then the
  // measured success rate for this kind of work, only on enough runs and a real gap · else the listed order.
  const fit = ruleOf?.fit ? policy.fit : undefined;
  const rates = fit && ask.needs?.work ? successRates(facts.book, ask.needs.work, successSince(fit.success.windowDays, nowMs, facts.installedAtMs)) : null;
  const rate = (l: Live): number | null => { const s = rates?.get(l.c.provider); return s && s.runs >= fit!.success.minRuns ? s.ok / s.runs * 100 : null; };
  const spareSoon = (l: Live): number => Number(l.ratio !== null && l.ratio < 1 && l.endMs - nowMs <= fit!.nearResetHours * 3_600_000);
  const slow = (l: Live): number => Number(!!ask.needs?.fast && !fit!.families[l.c.family ?? '']?.has.includes('fast'));
  const byFit = (a: Live, b: Live): number => {
    if (!fit) return 0;
    const first = slow(a) - slow(b) || spareSoon(b) - spareSoon(a) || a.pace - b.pace;
    if (first) return first;
    const ra = rate(a), rb = rate(b);
    return ra !== null && rb !== null && Math.abs(ra - rb) >= fit.success.gapPct ? rb - ra : 0;
  };
  const ordered = slotted.map((l, i) => ({ l, i })).sort((a, b) => Number(a.l.braked !== null) - Number(b.l.braked !== null) || billRank(a.l.c.billing) - billRank(b.l.c.billing) || Number(a.l.nearFull !== null) - Number(b.l.nearFull !== null) || Number(a.l.mixed !== null) - Number(b.l.mixed !== null) || (ruleOf?.overPaceLast ? Number(over(a.l)) - Number(over(b.l)) : 0) || byFit(a.l, b.l) || a.i - b.i).map(x => x.l);
  // An account set to «demote» goes behind the others of its provider and model that stand as well as it does (same payment, brake and room);
  // the places of the group among the other brains stay as they are.
  const twins = new Map<string, number[]>();
  ordered.forEach((l, i) => { const k = [l.c.provider, l.c.model, l.c.billing, l.braked !== null, l.nearFull !== null, l.mixed !== null].join('\u0000'); twins.set(k, [...(twins.get(k) ?? []), i]); });
  for (const at of twins.values()) {
    const members = at.map(i => ordered[i]!), last = members.filter(l => facts.demoted?.(l.c));
    if (last.length && last.length < members.length) [...members.filter(l => !last.includes(l)), ...last].forEach((l, i) => { ordered[at[i]!] = l; });
  }
  while (ask.admit && ordered[0]) {
    const refused = ask.admit(ordered[0].c);
    if (!refused) break;
    skipped.push({ id: ordered.shift()!.c.id, why: refused });
  }
  // Every brain that can work here is on the brake: it goes on with some at once, so a broken one does not take every goal and a sound one is no stop.
  const max = policy.fit?.success.aloneMax ?? 1;
  while (ordered[0]?.braked && (ask.inBody?.[ordered[0].c.provider] ?? 0) >= max) { const l = ordered.shift()!; skipped.push({ id: l.c.id, why: `${l.braked} · no other brain can take this work, so ${max} at once` }); }
  const pick = ordered[0];
  if (!pick) {
    const supply = skipped.filter(s => s.why !== 'already tried in this run').length;
    return { ok: false, role, host, refused: `no brain can think on ${host} for ${role}: ${skipped.map(s => `${s.id} — ${s.why}`).join(' · ') || 'no candidates'}`, skipped, allOut: supply > 0, ...(ask.needs ? { needs: ask.needs } : {}) };
  }
  // 12-24 04:40: every other subscription was used up, the brake held the one that was left, and 13 servers with room stood still for 20 minutes.
  for (const l of ordered.slice(1)) skipped.push({ id: l.c.id, why: l.braked && !pick.braked ? l.braked : l.nearFull !== null && pick.nearFull === null ? `ranked after ${pick.c.id} (${l.nearFull}% used: long work goes to an emptier account)` : l.mixed !== null && pick.mixed === null ? `ranked after ${pick.c.id} (${l.mixed}% of its five-hour window used: part of the new work goes to other brains before it is empty)` : `ranked after ${pick.c.id}${policy.paceOrder[l.pace] && policy.paceOrder[l.pace] !== 'unknown' ? ` (${policy.paceOrder[l.pace]}${l.ratio !== null ? `, pace ${l.ratio}` : ''})` : ''}` });
  const rotated = live.some(l => l !== pick && l.idx < pick.idx && l.c.provider === pick.c.provider && l.c.model === pick.c.model && ordered.includes(l));
  const why = [
    `${pick.c.id} (${pick.c.provider}${pick.account ? `:${pick.account}` : ''} · ${pick.c.billing}) on ${host}`,
    fit ? [slotted[0] !== pick && live.length > 1 ? 'ranked by fit' : null, spareSoon(pick) ? `spare window resets ${iso(pick.endMs)}` : null,
      rate(pick) !== null ? `${Math.round(rate(pick)!)}% of ${rates!.get(pick.c.provider)!.runs} ${ask.needs!.work} runs${facts.installedAtMs !== undefined ? ' since the newest install' : ''}` : null].filter(Boolean).join(' · ') || null : null,
    pick.braked ? `no other brain can take this work (${pick.braked})` : null,
    pick.nearFull !== null ? `${pick.nearFull}% used, and no other subscription can take this long job` : null,
    rotated ? `rotation: ${policy.paceOrder[pick.pace] ?? 'unknown'} window${pick.ratio !== null ? ` at pace ${pick.ratio}` : ''}${Number.isFinite(pick.endMs) ? ` (resets ${iso(pick.endMs)})` : ''} spent first` : null,
    skipped.filter(s => !s.why.startsWith('ranked after')).length ? `${skipped.filter(s => !s.why.startsWith('ranked after')).length} skipped` : null,
  ].filter(Boolean).join(' · ');
  return { ok: true, role, host, id: pick.c.id, provider: pick.c.provider, model: pick.c.model, billing: pick.c.billing, account: pick.account,
    why, skipped, failoverLeft: policy.failoverMaxPerRun - tried.length - 1, next: ordered.slice(1).filter(l => !l.braked || pick.braked).map(l => l.c.id), pace: pick.ratio, ...(ask.needs ? { needs: ask.needs } : {}) };
}
