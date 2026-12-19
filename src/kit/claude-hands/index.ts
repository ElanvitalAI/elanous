// CLAUDE-SUBSCRIPTION-HANDS (대표 11-30 06:5x «서브에이전트도 섞어 달라 · 3번째 Claude 구독 … 구독 소진이 필요 · 자연스럽게
// 보드의 일을 배정받으려면?») — a Claude subscription as an ordinary pool hand. Pure (no IO but the one policy read).
// Policy: graphs/policies/claude-hands.yaml (the S/C/Q/A and every number live there).
//
//   ① accountHome / claudeHandLaunch — the account's CLAUDE_CONFIG_DIR and the pane command the seat door runs
//                                       (`env CLAUDE_CONFIG_DIR=<home> claude <args> --model <model>`) · the coordinators'
//                                       own account (hands: false) is refused
//   ② claudeFingerprint               — the usage tags a Claude hand's claim rows carry (runtime claude-code · model)
//   ③ fuelSampleFromEvent             — the CLI's own `rate_limit_event` (stream-json · unifiedWindows) → one fuel sample
//   ④ planClaudeHands                 — per account: how many Claude hands now (pace the seven_day window to its reset ·
//                                       never past stop_at · never overage · five_hour hold · stale = hold)
//   ⑤ claudeCellHints                 — which ready cells to hint to idle Claude hands (difficulty tier from facts ⊕ id globs)
//
// 세 얼굴: 관측 = plan rows (account · live → target · reason · fuel line) · 판단 근거 = fuel samples ⊕ cellDifficulty facts ⊕
//          the YAML · 수복과 인계 = stop → 0 new Claude cells (open hands finish · the ritual closes them) · unknown → start.
import { loadMix, usageCurveFactor, type MixPolicy } from '../resource-facts/llm-mix.js';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { llmPackView, readPolicyDoc } from '../resource-facts/llm-pack.js';
import { cellDifficulty, type DifficultyTier } from '../../seat/model-by-difficulty.js';
import { globMatch } from '../seat-area/index.js';

const HOUR = 3_600_000; // not-policy: one hour in ms
const MINUTE = 60_000; // not-policy: one minute in ms

// ── policy ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ClaudeHandsPolicy {
  readonly participation?: Pick<MixPolicy, 'usageCurve'> & { readonly payer: string };
  readonly runtime: string;
  readonly launch: { readonly command: string; readonly args: readonly string[]; readonly model: string };
  readonly homeRule: { readonly default: string; readonly named: string };
  /** hands = feeds pool hands · review = may run Claude ACP reviews (review mix pool) · resetHint = weekday hint of the
   *  seven_day reset (the CLI's rate_limit_event resetsAt is canonical). */
  readonly accounts: Readonly<Record<string, { readonly hands: boolean; readonly review: boolean; readonly resetHint: Weekday | null }>>;
  readonly route: { readonly tiers: readonly DifficultyTier[]; readonly cells: readonly string[]; readonly dispatchKinds: readonly string[]; readonly perHand: number };
  readonly fuel: { readonly stopAt: number; readonly neverOverage: boolean; readonly fiveHourHold: number; readonly paceBand: number; readonly sampleMinGapMin: number; readonly sampleMaxAgeMin: number };
  readonly scale: { readonly min: number; readonly max: number; readonly step: number; readonly start: number };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const ACCOUNT = /^[a-z0-9][a-z0-9-]{0,31}$/u;
const TIERS: readonly DifficultyTier[] = ['hard', 'medium', 'easy'];
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type Weekday = typeof WEEKDAYS[number];

/** Parse the whole claude-hands.yaml object. A missing or invalid value throws with its path — no invented numbers. */
export function parseClaudeHandsPolicy(doc: unknown): ClaudeHandsPolicy {
  const v = isObj(doc) ? doc : {};
  const bad = (path: string): never => { throw new Error(`claude-hands policy: invalid ${path}`); };
  const obj = (o: unknown, path: string): Obj => (isObj(o) ? o : bad(path));
  const str = (o: Obj, k: string, path: string): string => (typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string).trim() : bad(`${path}.${k}`));
  const num = (o: Obj, k: string, path: string, min: number, max = Infinity): number => {
    const n = o[k];
    return typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max ? n : bad(`${path}.${k}`);
  };
  const strs = (o: Obj, k: string, path: string): string[] => (Array.isArray(o[k]) && (o[k] as unknown[]).every((s) => typeof s === 'string' && s.trim()) ? (o[k] as string[]).map((s) => s.trim()) : bad(`${path}.${k}`));
  if (v.version !== 1) bad('version');
  const launch = obj(v.launch, 'launch');
  const rule = obj(v.home_rule, 'home_rule');
  const named = str(rule, 'named', 'home_rule');
  if (!named.includes('{account}')) bad('home_rule.named ({account} missing)');
  const accountsRaw = obj(v.accounts, 'accounts');
  const accounts: Record<string, { hands: boolean; review: boolean; resetHint: Weekday | null }> = {};
  for (const [name, row] of Object.entries(accountsRaw)) {
    if (!ACCOUNT.test(name)) bad(`accounts.${name} (name)`);
    const r = obj(row, `accounts.${name}`);
    if (typeof r.hands !== 'boolean') bad(`accounts.${name}.hands`);
    if (r.review !== undefined && typeof r.review !== 'boolean') bad(`accounts.${name}.review`);
    if (r.reset_hint !== undefined && r.reset_hint !== null && !(WEEKDAYS as readonly unknown[]).includes(r.reset_hint)) bad(`accounts.${name}.reset_hint`);
    accounts[name] = { hands: r.hands as boolean, review: r.review === true, resetHint: (r.reset_hint ?? null) as Weekday | null };
  }
  if (accounts.default?.hands) bad('accounts.default.hands (the coordinators\' own login is never a hand\'s)');
  const route = obj(v.route, 'route');
  const tiers = strs(route, 'tiers', 'route');
  if (!tiers.every((t) => (TIERS as readonly string[]).includes(t))) bad('route.tiers');
  const fuel = obj(v.fuel, 'fuel');
  if (typeof fuel.never_overage !== 'boolean') bad('fuel.never_overage');
  const scale = obj(v.scale, 'scale');
  const policy: ClaudeHandsPolicy = {
    runtime: str(v, 'runtime', 'policy'),
    launch: { command: str(launch, 'command', 'launch'), args: strs(launch, 'args', 'launch'), model: str(launch, 'model', 'launch') },
    homeRule: { default: str(rule, 'default', 'home_rule'), named },
    accounts,
    route: { tiers: tiers as DifficultyTier[], cells: strs(route, 'cells', 'route'), dispatchKinds: strs(route, 'dispatch_kinds', 'route'), perHand: num(route, 'per_hand', 'route', 1) },
    fuel: {
      stopAt: num(fuel, 'stop_at', 'fuel', 0, 1), neverOverage: fuel.never_overage as boolean, fiveHourHold: num(fuel, 'five_hour_hold', 'fuel', 0, 1),
      paceBand: num(fuel, 'pace_band', 'fuel', 0, 1), sampleMinGapMin: num(fuel, 'sample_min_gap_min', 'fuel', 1), sampleMaxAgeMin: num(fuel, 'sample_max_age_min', 'fuel', 1),
    },
    scale: { min: num(scale, 'min', 'scale', 0), max: num(scale, 'max', 'scale', 0), step: num(scale, 'step', 'scale', 1), start: num(scale, 'start', 'scale', 0) },
  };
  if (policy.scale.min > policy.scale.max) bad('scale.min above scale.max');
  if (policy.scale.start > policy.scale.max) bad('scale.start above scale.max');
  if (policy.fuel.sampleMinGapMin > policy.fuel.sampleMaxAgeMin) bad('fuel.sample_min_gap_min above fuel.sample_max_age_min');
  return policy;
}

/** The Claude hand runtime of the LLM routing policy pack (graphs/policies/llm/hands.yaml claude_code ⊕ accounts.yaml claude ·
 *  LLM-ROUTING-POLICY-PACK 12-01). claude-hands.yaml is a one-release alias of it. */
export const claudeHandsPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'llm', 'hands.yaml');
/** No path = the pack (kit/resource-facts/llm-pack claude-hands view) · a path = that file (an `alias_of` file = the pack). */
export function loadClaudeHandsPolicy(path?: string): ClaudeHandsPolicy {
  const hands = parseClaudeHandsPolicy(path ? readPolicyDoc(path, 'claude-hands') : llmPackView('claude-hands'));
  const mix = loadMix().policy;
  const payer = mix?.payers['claude-hand'];
  return mix?.usageCurve && payer ? { ...hands, participation: { usageCurve: mix.usageCurve, payer } } : hands;
}

// ── ① account homes ⊕ the pane command ────────────────────────────────────────────────────────────────────────────

/** The account's CLAUDE_CONFIG_DIR: `default` = home_rule.default · a named account = home_rule.named with {account}. `~` = home. */
export function accountHome(account: string, policy: ClaudeHandsPolicy, home = homedir()): string {
  if (!ACCOUNT.test(account)) throw new Error(`claude-hands: bad account name ${JSON.stringify(account)}`);
  const raw = account === 'default' ? policy.homeRule.default : policy.homeRule.named.replaceAll('{account}', account);
  return raw.replace(/^~(?=\/|$)/u, home);
}

/** The accounts whose subscription may run Claude ACP reviews (policy order) — the review mix's Claude pool. */
export const reviewAccounts = (policy: ClaudeHandsPolicy): string[] => Object.entries(policy.accounts).filter(([, a]) => a.review).map(([n]) => n);

/** The accounts whose subscription feeds hands (policy order). */
export const handAccounts = (policy: ClaudeHandsPolicy): string[] => Object.entries(policy.accounts).filter(([, a]) => a.hands).map(([n]) => n);

/** The pane command for a Claude hand on `account` (the seat door's `command` — `env` sets the home without a new els field). */
export function claudeHandLaunch(account: string, policy: ClaudeHandsPolicy, home = homedir()): { command: string[]; configDir: string } | { error: string } {
  const row = policy.accounts[account];
  if (!row) return { error: `account ${account} is not in claude-hands.yaml accounts` };
  if (!row.hands) return { error: `account ${account} is not a hands account (hands: false)` };
  const configDir = accountHome(account, policy, home);
  return { command: ['env', `CLAUDE_CONFIG_DIR=${configDir}`, policy.launch.command, ...policy.launch.args, '--model', policy.launch.model], configDir };
}

// ── ② the fingerprint ─────────────────────────────────────────────────────────────────────────────────────────────

/** The usage tags a Claude hand's work events carry (fed-state work events · WorkUsage runtime / model). */
export const claudeFingerprint = (policy: ClaudeHandsPolicy): { runtime: string; model: string } => ({ runtime: policy.runtime, model: `${policy.launch.command}/${policy.launch.model}` });

// ── ③ fuel samples (the CLI's rate_limit_event) ───────────────────────────────────────────────────────────────────

export type FuelWindowName = 'five_hour' | 'seven_day';
export interface FuelWindow { readonly used: number; readonly resetsAt: number; readonly status: string }
export interface FuelSample {
  readonly account: string;
  readonly at: number;
  readonly windows: Partial<Record<FuelWindowName, FuelWindow>>;
  readonly overage: boolean;
  readonly status: string;
}

const secOrMs = (n: number): number => (n < 1e12 ? n * 1000 : n);

/** One `{"type":"rate_limit_event","rate_limit_info":{…}}` line of `claude -p --output-format stream-json --verbose` → a sample.
 *  Shape measured 11-30 07:0x (CLI 2.1.332): status · resetsAt (s) · rateLimitType · isUsingOverage · unifiedWindows.<w>
 *  {utilization 0–1 · resetsAt · status}. Not that shape → null (unknown, never a guess). */
export function fuelSampleFromEvent(event: unknown, account: string, at: number): FuelSample | null {
  if (!isObj(event) || event.type !== 'rate_limit_event' || !isObj(event.rate_limit_info)) return null;
  const info = event.rate_limit_info;
  const windows: Partial<Record<FuelWindowName, FuelWindow>> = {};
  const uw = isObj(info.unifiedWindows) ? info.unifiedWindows : {};
  for (const name of ['five_hour', 'seven_day'] as const) {
    const w = uw[name];
    if (isObj(w) && typeof w.utilization === 'number' && Number.isFinite(w.utilization) && typeof w.resetsAt === 'number') {
      windows[name] = { used: Math.max(0, w.utilization), resetsAt: secOrMs(w.resetsAt), status: typeof w.status === 'string' ? w.status : 'unknown' };
    }
  }
  // The top-level window (rateLimitType) without unifiedWindows: its status and reset are known, its utilization is not.
  if (!Object.keys(windows).length && typeof info.rateLimitType !== 'string') return null;
  return { account, at, windows, overage: info.isUsingOverage === true, status: typeof info.status === 'string' ? info.status : 'unknown' };
}

/** One readable fuel line: `third · 7d 42% (reset 12-04T00:00Z) · 5h 10% · allowed`. */
export function fuelLine(s: FuelSample): string {
  const pct = (w?: FuelWindow) => (w ? `${Math.round(w.used * 100)}%` : '?');
  const seven = s.windows.seven_day;
  return `${s.account} · 7d ${pct(seven)}${seven ? ` (reset ${new Date(seven.resetsAt).toISOString().slice(5, 16)}Z)` : ''} · 5h ${pct(s.windows.five_hour)} · ${s.status}${s.overage ? ' · OVERAGE' : ''}`;
}

// ── ④ the plan ────────────────────────────────────────────────────────────────────────────────────────────────────

export type PlanReason = 'no-sample' | 'resample' | 'stale' | 'overage' | 'window-full' | 'stop-at' | 'five-hour-hold' | 'no-pace' | 'pace-under' | 'pace-over' | 'pace-ok' | 'no-seven-day';
export interface AccountPlan { readonly account: string; readonly live: number; readonly target: number; readonly reason: PlanReason; readonly line: string }
export interface ClaudeHandsPlan { readonly accounts: readonly AccountPlan[]; readonly live: number; readonly target: number }

const clamp = (n: number, p: ClaudeHandsPolicy): number => Math.max(p.scale.min, Math.min(p.scale.max, n));

/** Is this sample's verdict still about now? (a window whose reset has passed says nothing about the new one) */
const liveWindow = (w: FuelWindow | undefined, now: number): w is FuelWindow => !!w && w.resetsAt > now;

/** Both pools use the same active seven-day window and the hand runtime's payer. */
export function claudeParticipation(hands: ClaudeHandsPolicy, sample: FuelSample | null | undefined, now: number) {
  const seven = sample?.windows.seven_day;
  const policy = hands.participation;
  const factor = policy && liveWindow(seven, now) ? usageCurveFactor(policy, policy.payer, seven.used * 100) : 1;
  return { factor, stopped: factor < 0.1 };
}

function planAccount(account: string, live: number, samples: readonly FuelSample[], now: number, p: ClaudeHandsPolicy): AccountPlan {
  const mine = samples.filter((s) => s.account === account && s.at <= now).sort((a, b) => a.at - b.at);
  const latest = mine.at(-1);
  const { factor, stopped } = claudeParticipation(p, latest, now);
  // Scale the ceiling once. Scaling the current live count every tick would compound the reduction.
  const ceiling = Math.max(p.scale.min, Math.round(p.scale.max * factor));
  const out = (target: number, reason: PlanReason): AccountPlan => ({
    account, live, reason,
    target: reason === 'overage' || reason === 'window-full' || reason === 'stop-at' ? 0 : Math.min(ceiling, clamp(target, p)),
    line: latest ? fuelLine(latest) + (factor < 1 ? ` · curve ×${Number(factor.toFixed(3))}` : '') : `${account} · no sample`,
  });
  if (!latest) return out(Math.max(live, p.scale.start), 'no-sample');
  const seven = latest.windows.seven_day; const five = latest.windows.five_hour;
  // Stops first — they hold until the window that said so resets, stale or not.
  if (p.fuel.neverOverage && latest.overage && (liveWindow(seven, now) || liveWindow(five, now))) return out(0, 'overage');
  for (const w of [seven, five]) if (liveWindow(w, now) && w.status === 'rejected') return out(0, 'window-full');
  if (liveWindow(seven, now) && (seven.used >= p.fuel.stopAt || stopped)) return out(0, 'stop-at');
  if (!liveWindow(seven, now)) return out(live > 0 ? live : p.scale.start, live > 0 ? 'no-seven-day' : 'resample');
  if (now - latest.at > p.fuel.sampleMaxAgeMin * MINUTE) return live > 0 ? out(live, 'stale') : out(p.scale.start, 'resample');
  const hold = liveWindow(five, now) && five.used >= p.fuel.fiveHourHold;
  // Pace: the newest earlier sample of the same seven_day window at least sample_min_gap_min older.
  const prev = [...mine].reverse().find((s) => s.at <= latest.at - p.fuel.sampleMinGapMin * MINUTE && s.windows.seven_day?.resetsAt === seven.resetsAt);
  if (!prev) return hold ? out(live, 'five-hour-hold') : out(live > 0 ? live : p.scale.start, 'no-pace');
  const required = (p.fuel.stopAt - seven.used) / ((seven.resetsAt - now) / HOUR);
  const observed = (seven.used - prev.windows.seven_day!.used) / ((latest.at - prev.at) / HOUR);
  if (observed < required * (1 - p.fuel.paceBand)) return hold ? out(live, 'five-hour-hold') : out(live + p.scale.step, 'pace-under');
  if (observed > required * (1 + p.fuel.paceBand)) return out(live - p.scale.step, 'pace-over');
  return out(live, 'pace-ok');
}

/** How many Claude hands per hands account now. `live` = open Claude hands per account (absent = 0). */
export function planClaudeHands(input: { policy: ClaudeHandsPolicy; samples: readonly FuelSample[]; live: Readonly<Record<string, number>>; now: number }): ClaudeHandsPlan {
  const accounts = handAccounts(input.policy).map((a) => planAccount(a, input.live[a] ?? 0, input.samples, input.now, input.policy));
  return { accounts, live: accounts.reduce((n, a) => n + a.live, 0), target: accounts.reduce((n, a) => n + a.target, 0) };
}

// ── ⑤ routing hints ───────────────────────────────────────────────────────────────────────────────────────────────

export interface RouteCell {
  readonly id: string;
  readonly status: string;
  readonly priority?: string;
  readonly dispatchKind?: string;
  /** The cell's target paths (kit/seat-area cellAreaPaths). */
  readonly paths: readonly string[];
  readonly priorAttempts?: number;
  readonly staleBase?: boolean;
  /** A live writer holds it (never hinted over). */
  readonly writer?: string;
  /** Already hinted to a seat (a live pull hint). */
  readonly hintedTo?: string;
}
export interface ClaudeHint { readonly cell: string; readonly seat: string; readonly why: string }

const PRIORITY_RANK: Readonly<Record<string, number>> = { P0: 0, P1: 1, P2: 2 }; // not-policy: the board's priority order

/** Cells to hint to idle Claude hands (one `addPullHints` call with these entries). Round robin, per_hand each. */
export function claudeCellHints(input: { policy: ClaudeHandsPolicy; cells: readonly RouteCell[]; idleClaudeHands: readonly string[] }): ClaudeHint[] {
  const p = input.policy.route;
  const picked = input.cells
    .filter((c) => c.status === 'yellow' && !c.writer && !c.hintedTo && (c.dispatchKind === undefined || p.dispatchKinds.includes(c.dispatchKind)))
    .map((c) => {
      const d = cellDifficulty({ cellId: c.id, paths: c.paths, ...(c.priorAttempts !== undefined ? { priorAttempts: c.priorAttempts } : {}), ...(c.staleBase !== undefined ? { staleBase: c.staleBase } : {}) });
      const byId = p.cells.find((g) => globMatch(g, c.id, { segments: false }));
      return { c, d, why: byId ? `cell ${byId}` : p.tiers.includes(d.tier) ? `${d.tier} (${d.reasons.join(', ')})` : '' };
    })
    .filter((x) => x.why)
    .sort((a, b) => (PRIORITY_RANK[a.c.priority ?? ''] ?? 3) - (PRIORITY_RANK[b.c.priority ?? ''] ?? 3) || b.d.score - a.d.score || a.c.id.localeCompare(b.c.id));
  const hands = [...input.idleClaudeHands].map((s) => s.trim().toUpperCase()).filter(Boolean);
  const out: ClaudeHint[] = [];
  for (let i = 0; i < picked.length && out.length < hands.length * p.perHand; i++) out.push({ cell: picked[i]!.c.id, seat: hands[out.length % hands.length]!, why: picked[i]!.why });
  return out;
}
