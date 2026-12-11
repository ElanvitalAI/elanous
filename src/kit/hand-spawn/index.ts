// HAND-SPAWN-CLI (0.4.4 P0 · owner GUARDIAN · 대표 12-02 «터미널을 직접 컨트롤하지 않은 상황에서도 손탭을 알아서 띄워서 진행 가능?») —
// the pure half of `eln hand spawn` / `eln hand stop`. No IO here: the live half (src/kit/hand-spawn/live.ts) feeds the facts.
//
// S: 12-02 every remote hand tab was opened by five ad-hoc scripts (new-hand · codex-hand · move-hand · vm-hand · bind-row) — each
//    wrote the seat folder, the HQ wrapper, a launch line, `els new --host` and the registry row its own way.
// C: the same day a Claude hand ran on «usage credits» (an old keychain login), codex needed its pinned build and one account home
//    per hand, an API key in the environment would bill the API, agy needs a GUI session — and no script refused anything.
// Q: one place that decides «may this hand start here», writes the same files every time, and says why when it refuses?
// A: `preflight` (one line per refusal · nothing opened) ⊕ `hostCap` (cores · memory per agent body) ⊕ `launchScript` (strip the
//    key env · pinned codex · account home · in-tab gate file) ⊕ `federationWithHand` (seats ⊕ spaces.<space>, comments kept) ⊕
//    `firstClaim` — numbers and words in graphs/policies/hand-spawn.yaml.
// 세 얼굴: 관측 = the spawn result (refusals · notes · steps) · 판단 근거 = hand-spawn.yaml ⊕ llm/hands.yaml ⊕ the host probe ·
//          수복과 인계 = refusals carry the fix in their one line; the live half undoes what it wrote when a later step fails.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, parseDocument, isMap, isSeq } from 'yaml';
import { catalogRoute, loadLlmCatalog } from '../resource-facts/llm-catalog.js';

export const HAND_SPAWN_POLICY_FILE = join(import.meta.dir, '../../../graphs/policies/hand-spawn.yaml');
export const LLM_HANDS_FILE = join(import.meta.dir, '../../../graphs/policies/llm/hands.yaml');
export const LLM_ACCOUNTS_FILE = join(import.meta.dir, '../../../graphs/policies/llm/accounts.yaml');

export type SpawnRuntime = 'codex' | 'claude' | 'agy' | 'eln';
const RUNTIMES: readonly SpawnRuntime[] = ['codex', 'claude', 'agy', 'eln'];
/** The provider id of the codex subscription in llm/hands.yaml models (eln's own provider name). */
export const CODEX_PROVIDER = 'openai-codex';
const SEAT_RE = /^HAND-[A-Z0-9][A-Z0-9-]{0,40}$/;
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const ACCOUNT_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ModelWord { readonly runtime: SpawnRuntime; readonly runtimes: readonly SpawnRuntime[]; readonly hands?: string; readonly prefix: string; readonly pad: number }
export interface HandSpawnPolicy {
  readonly models: Readonly<Record<string, ModelWord>>;
  readonly memoryMb: Readonly<Record<SpawnRuntime, number>>;
  readonly hostCap: { readonly perCore: number; readonly memoryShare: number; readonly max: number; readonly match: readonly string[]; readonly hosts: Readonly<Record<string, { readonly max?: number }>> };
  readonly space: string;
  readonly codex: { readonly stripEnv: readonly string[]; readonly pinVersion: string; readonly pinBin: string; readonly mirror: string; readonly homeDefault: string; readonly homeNamed: string; readonly args: readonly string[];
    /** The hand's own CODEX_HOME (in its seat folder) and the account-home entries linked into it. */
    readonly seatHome: string; readonly seatHomeLinks: readonly string[] };
  readonly claude: { readonly stripEnv: readonly string[]; readonly authMethods: readonly string[]; readonly apiProviders: readonly string[]; readonly subscriptions: readonly string[]; readonly homeDefault: string; readonly homeNamed: string };
  /** binFrom = where the binary is picked: `body-login` = the one agy resolver's candidates (AGY-BIN-GATEKEEPER) — never a path here. */
  readonly agy: { readonly binFrom: 'body-login'; readonly model: string; readonly args: readonly string[]; readonly guiSession: boolean; readonly trustFile: string };
  readonly eln: { readonly stripEnv: readonly string[] };
  /** HAND-ENV-VIA-ELN-SECRET: vault items supplied to the host from HQ before launch (eln secret supply · values never printed). */
  readonly secrets: { readonly ttl: string; readonly items: Readonly<Record<SpawnRuntime, readonly string[]>> };
  readonly firstTurn: { readonly gateWaitSec: number; readonly gatePollSec: number; readonly screenAfterSec: number; readonly refuseScreen: readonly string[]; readonly claimWaitMin: number; readonly claimPollSec: number };
  readonly retry: { readonly attempts: number; readonly backoffSec: readonly number[]; readonly transient: readonly string[] };
  readonly prompt: string;
  readonly brief: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** runtimes.agy: no binary path in this file — the host probe walks the one agy resolver's candidates (AGY-TAB-BIN-RESOLVER). */
function agyBinFrom(ag: Record<string, unknown>): 'body-login' {
  if ('bin' in ag) throw new Error('hand-spawn policy: runtimes.agy.bin is retired — say bin_from: body-login (the resolver picks the vendor build first, skips Gatekeeper-held copies)');
  if (ag.bin_from !== 'body-login') throw new Error('hand-spawn policy: runtimes.agy.bin_from must be body-login');
  return 'body-login';
}

/** Parse graphs/policies/hand-spawn.yaml. A missing or invalid value throws with its key — no invented numbers. */
export function parseHandSpawnPolicy(doc: unknown): HandSpawnPolicy {
  if (!isObj(doc) || doc.version !== 1) throw new Error('hand-spawn policy: version must be 1');
  const at = (o: unknown, path: string): Obj => { if (!isObj(o)) throw new Error(`hand-spawn policy: ${path} must be a map`); return o; };
  const num = (o: Obj, k: string, path: string, min = 0, max = Infinity): number => {
    const v = o[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`hand-spawn policy: ${path}.${k} must be a number in [${min}, ${max}]`); return v;
  };
  const str = (o: Obj, k: string, path: string): string => { const v = o[k]; if (typeof v !== 'string' || !v.trim()) throw new Error(`hand-spawn policy: ${path}.${k} must be a non-empty string`); return v; };
  const strs = (o: Obj, k: string, path: string, names = false): string[] => {
    const v = o[k]; if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && x.trim())) throw new Error(`hand-spawn policy: ${path}.${k} must be a list of strings`);
    if (names && !v.every((x) => ENV_NAME.test(x as string))) throw new Error(`hand-spawn policy: ${path}.${k} must list environment variable names`);
    return v as string[];
  };
  const models: Record<string, ModelWord> = {};
  for (const [word, raw] of Object.entries(at(doc.models, 'models'))) {
    const m = at(raw, `models.${word}`); const name = at(m.name, `models.${word}.name`);
    const runtime = m.runtime as SpawnRuntime;
    if (!RUNTIMES.includes(runtime)) throw new Error(`hand-spawn policy: models.${word}.runtime must be one of ${RUNTIMES.join(', ')}`);
    const runtimes = m.runtimes === undefined ? [runtime] : m.runtimes;
    if (!Array.isArray(runtimes) || !runtimes.includes(runtime) || !runtimes.every((r) => RUNTIMES.includes(r as SpawnRuntime))) throw new Error(`hand-spawn policy: models.${word}.runtimes must list bodies and include runtime`);
    if (runtimes.some((r) => r === 'codex' || r === 'eln') && typeof m.hands !== 'string') throw new Error(`hand-spawn policy: models.${word}.hands must name a llm/hands.yaml model`);
    const prefix = str(name, 'prefix', `models.${word}.name`);
    if (!/^HAND-[A-Z0-9-]*$/.test(prefix)) throw new Error(`hand-spawn policy: models.${word}.name.prefix must start with HAND-`);
    models[word] = { runtime, runtimes: runtimes as SpawnRuntime[], ...(typeof m.hands === 'string' ? { hands: m.hands } : {}), prefix, pad: num(name, 'pad', `models.${word}.name`, 1, 4) };
  }
  if (!Object.keys(models).length) throw new Error('hand-spawn policy: models is empty');
  const mem = at(doc.memory_mb, 'memory_mb');
  const cap = at(doc.host_cap, 'host_cap');
  const capHosts: Record<string, { max?: number }> = {};
  for (const [h, raw] of Object.entries(isObj(cap.hosts) ? cap.hosts : {})) { const r = at(raw, `host_cap.hosts.${h}`); capHosts[h] = r.max === undefined ? {} : { max: num(r, 'max', `host_cap.hosts.${h}`, 0) }; }
  const rt = at(doc.runtimes, 'runtimes');
  const cx = at(rt.codex, 'runtimes.codex'); const pin = at(cx.pin, 'runtimes.codex.pin'); const homes = at(cx.homes, 'runtimes.codex.homes'); const sh = at(cx.seat_home, 'runtimes.codex.seat_home');
  const seatHome = str(sh, 'dir', 'runtimes.codex.seat_home');
  if (!/^[A-Za-z0-9._-]+$/.test(seatHome)) throw new Error('hand-spawn policy: runtimes.codex.seat_home.dir must be one folder name');
  const seatHomeLinks = strs(sh, 'links', 'runtimes.codex.seat_home');
  if (!seatHomeLinks.includes('auth.json') || !seatHomeLinks.every((l) => /^[A-Za-z0-9._-]+$/.test(l))) throw new Error('hand-spawn policy: runtimes.codex.seat_home.links must be file names and include auth.json');
  const cl = at(rt.claude, 'runtimes.claude'); const clHomes = at(cl.homes, 'runtimes.claude.homes');
  const ag = at(rt.agy, 'runtimes.agy'); const el = at(rt.eln, 'runtimes.eln');
  const ft = at(doc.first_turn, 'first_turn');
  const rr = at(doc.retry, 'retry'); const en = at(rr.els_new, 'retry.els_new');
  const backoff = en.backoff_sec;
  if (!Array.isArray(backoff) || !backoff.every((n) => typeof n === 'number' && n >= 0)) throw new Error('hand-spawn policy: retry.els_new.backoff_sec must be a list of seconds');
  const pinBin = str(pin, 'bin', 'runtimes.codex.pin');
  if (!pinBin.includes('{version}')) throw new Error('hand-spawn policy: runtimes.codex.pin.bin must contain {version}');
  return {
    models,
    memoryMb: { codex: num(mem, 'codex', 'memory_mb', 1), claude: num(mem, 'claude', 'memory_mb', 1), agy: num(mem, 'agy', 'memory_mb', 1), eln: num(mem, 'eln', 'memory_mb', 1) },
    hostCap: { perCore: num(cap, 'per_core', 'host_cap', 0), memoryShare: num(cap, 'memory_share', 'host_cap', 0, 1), max: num(cap, 'max', 'host_cap', 0), match: strs(cap, 'match', 'host_cap'), hosts: capHosts },
    space: str(doc, 'space', ''),
    codex: { stripEnv: strs(cx, 'strip_env', 'runtimes.codex', true), pinVersion: str(pin, 'version', 'runtimes.codex.pin'), pinBin, mirror: str(homes, 'mirror', 'runtimes.codex.homes'),
      homeDefault: str(homes, 'default', 'runtimes.codex.homes'), homeNamed: str(homes, 'named', 'runtimes.codex.homes'), args: strs(cx, 'args', 'runtimes.codex'), seatHome, seatHomeLinks },
    claude: { stripEnv: strs(cl, 'strip_env', 'runtimes.claude', true), authMethods: strs(cl, 'auth_methods', 'runtimes.claude'), apiProviders: strs(cl, 'api_providers', 'runtimes.claude'),
      subscriptions: strs(cl, 'subscriptions', 'runtimes.claude'), homeDefault: str(clHomes, 'default', 'runtimes.claude.homes'), homeNamed: str(clHomes, 'named', 'runtimes.claude.homes') },
    agy: { binFrom: agyBinFrom(ag), model: str(ag, 'model', 'runtimes.agy'), args: strs(ag, 'args', 'runtimes.agy'), guiSession: ag.gui_session === true, trustFile: str(ag, 'trust_file', 'runtimes.agy') },
    eln: { stripEnv: strs(el, 'strip_env', 'runtimes.eln', true) },
    secrets: (() => {
      const sc = isObj(doc.secrets) ? doc.secrets : { ttl: '12h', items: {} };
      const it = isObj(sc.items) ? sc.items : {};
      const list = (r: SpawnRuntime): string[] => { const v = it[r]; if (v === undefined) return []; if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && /^[A-Za-z0-9._:-]+$/.test(x))) throw new Error(`hand-spawn policy: secrets.items.${r} must list vault item names`); return v as string[]; };
      if (typeof sc.ttl !== 'string' || !/^\d+[mhd]$/.test(sc.ttl)) throw new Error('hand-spawn policy: secrets.ttl must be like 30m · 12h');
      return { ttl: sc.ttl, items: { codex: list('codex'), claude: list('claude'), agy: list('agy'), eln: list('eln') } };
    })(),
    firstTurn: { gateWaitSec: num(ft, 'gate_wait_sec', 'first_turn', 1), gatePollSec: num(ft, 'gate_poll_sec', 'first_turn', 1), screenAfterSec: num(ft, 'screen_after_sec', 'first_turn', 0),
      refuseScreen: strs(ft, 'refuse_screen', 'first_turn'), claimWaitMin: num(ft, 'claim_wait_min', 'first_turn', 0), claimPollSec: num(ft, 'claim_poll_sec', 'first_turn', 1) },
    retry: { attempts: num(en, 'attempts', 'retry.els_new', 1, 10), backoffSec: backoff as number[], transient: strs(rr, 'transient', 'retry') },
    prompt: str(doc, 'prompt', ''),
    brief: str(doc, 'brief', ''),
  };
}

export function loadHandSpawnPolicy(path = HAND_SPAWN_POLICY_FILE): HandSpawnPolicy { return parseHandSpawnPolicy(parse(readFileSync(path, 'utf8'))); }

// ── the model word → what runs ──────────────────────────────────────────────────────────────────────────────────────────

export interface HandsModels {
  readonly models: Readonly<Record<string, { readonly provider: string; readonly model: string }>>;
  readonly claude?: { readonly command: string; readonly args: readonly string[]; readonly model?: string };
}

/** llm/hands.yaml → the model rows and the Claude launch (the one source of model ids). */
export function handsModelsFrom(doc: unknown): HandsModels {
  const d = isObj(doc) ? doc : {};
  const models: Record<string, { provider: string; model: string }> = {};
  for (const [id, raw] of Object.entries(isObj(d.models) ? d.models : {})) if (isObj(raw) && typeof raw.provider === 'string' && typeof raw.model === 'string') models[id] = { provider: raw.provider, model: raw.model };
  const launch = isObj(d.claude_code) && isObj(d.claude_code.launch) ? d.claude_code.launch : undefined;
  const claude = launch && typeof launch.command === 'string'
    ? { command: launch.command, args: Array.isArray(launch.args) ? launch.args.filter((a): a is string => typeof a === 'string') : [], ...(typeof launch.model === 'string' ? { model: launch.model } : {}) }
    : undefined;
  return { models, ...(claude ? { claude } : {}) };
}

export function loadHandsModels(path = LLM_HANDS_FILE): HandsModels {
  const doc = parse(readFileSync(path, 'utf8')) as unknown;
  const hands = handsModelsFrom(doc);
  const rows = isObj(doc) && isObj(doc.models) ? doc.models : {};
  const routed = Object.entries(rows).filter(([, raw]) => isObj(raw) && typeof raw.route === 'string');
  if (!routed.length) return hands;
  const catalog = loadLlmCatalog();
  const models = { ...hands.models };
  for (const [id, raw] of routed) {
    const route = catalogRoute((raw as { route: string }).route, catalog);
    models[id] = { provider: route.provider, model: route.modelId };
  }
  return { ...hands, models };
}

/** llm/accounts.yaml providers.openai-codex.order (the codex account list, in order). */
export function codexAccountOrder(doc: unknown): string[] {
  const p = isObj(doc) && isObj(doc.providers) && isObj(doc.providers['openai-codex']) ? doc.providers['openai-codex'] : undefined;
  const order = p && Array.isArray(p.order) ? p.order.filter((a): a is string => typeof a === 'string' && ACCOUNT_RE.test(a)) : [];
  return order.length ? order : Object.keys(p && isObj(p.accounts) ? p.accounts : {}).filter((a) => ACCOUNT_RE.test(a));
}

export function loadCodexAccountOrder(path = LLM_ACCOUNTS_FILE): string[] { return existsSync(path) ? codexAccountOrder(parse(readFileSync(path, 'utf8'))) : []; }

export interface ModelPlan {
  readonly word: string;
  readonly runtime: SpawnRuntime;
  /** The model id the hand runs (codex -m · eln --model · agy --model · claude --model). */
  readonly modelId: string;
  /** eln only: --provider. */
  readonly provider?: string;
  readonly prefix: string;
  readonly pad: number;
}

/** Resolve `--model <word>` against hand-spawn.yaml ⊕ llm/hands.yaml. Throws one line naming the fix. */
export function resolveModel(word: string, policy: HandSpawnPolicy, hands: HandsModels, runtimeOverride?: string): ModelPlan {
  const w = policy.models[word];
  if (!w) throw new Error(`unknown --model ${word} (hand-spawn.yaml models: ${Object.keys(policy.models).join(' · ')})`);
  const runtime = (runtimeOverride ?? w.runtime) as SpawnRuntime;
  if (!w.runtimes.includes(runtime)) throw new Error(`--model ${word} runs on ${w.runtimes.join(' · ')}, not --runtime ${runtimeOverride}`);
  const base = { word, runtime, prefix: w.prefix, pad: w.pad };
  if (runtime === 'agy') return { ...base, modelId: policy.agy.model };
  if (runtime === 'claude') {
    if (!hands.claude) throw new Error('llm/hands.yaml claude_code.launch is missing — no Claude launch to run');
    return { ...base, modelId: hands.claude.model ?? '' };
  }
  const row = hands.models[w.hands!];
  if (!row) throw new Error(`llm/hands.yaml models.${w.hands} is missing (hand-spawn.yaml models.${word}.hands)`);
  return runtime === 'eln' ? { ...base, modelId: row.model, provider: row.provider } : { ...base, modelId: row.model };
}

/** The first free seat name `<prefix><n>` (n from 1, zero-padded to `pad`) not in `taken` (upper-case). Pure. */
export function nextHandName(prefix: string, pad: number, taken: ReadonlySet<string>): string {
  for (let n = 1; n < 10_000; n++) { const name = `${prefix}${String(n).padStart(pad, '0')}`; if (!taken.has(name)) return name; }
  throw new Error(`no free seat name under ${prefix}`);
}

export function validSeat(seat: string): boolean { return SEAT_RE.test(seat); }
export function validHost(host: string): boolean { return HOST_RE.test(host); }
export function validAccount(account: string): boolean { return ACCOUNT_RE.test(account); }

/** Codex account candidates in the order to try. A named --account = only it · auto = the lowest live pace first (unknown pace
 *  after known · at_cap never · ties keep accounts.yaml order) — llm/mix.yaml «먼저 끝나는 창 먼저 · 섞어 쓰기». Pure. */
export function codexAccountCandidates(requested: string, order: readonly string[], paceById: Readonly<Record<string, { pace: number | null; state: string }>>): string[] {
  if (requested !== 'auto') return [requested];
  const paceOf = (a: string) => paceById[`openai-codex:${a}`] ?? (a === 'default' ? paceById['openai-codex'] : undefined);
  return order
    .map((a, i) => ({ a, i, p: paceOf(a) }))
    .filter((x) => x.p?.state !== 'at_cap')
    .sort((x, y) => {
      const px = x.p?.pace ?? null; const py = y.p?.pace ?? null;
      if (px === null && py === null) return x.i - y.i;
      if (px === null) return 1;
      if (py === null) return -1;
      return px - py || x.i - y.i;
    })
    .map((x) => x.a);
}

// ── the host probe (facts, never secrets) ───────────────────────────────────────────────────────────────────────────────

export interface ProbeFacts {
  readonly platform: 'darwin' | 'linux';
  readonly home: string;
  readonly cores: number;
  readonly memMb: number;
  /** The installed eln (the wrapper's REAL) is there. */
  readonly eln: boolean;
  /** Key variable NAMES set in the host's login shell environment (values never leave the host). */
  readonly shellKeyEnv: readonly string[];
  readonly claude?: {
    readonly bin: boolean;
    readonly loggedIn: boolean | null;
    readonly authMethod: string | null;
    readonly apiProvider: string | null;
    readonly subscriptionType: string | null;
    /** Key NAMES Claude's settings.json `env` would inject (strip_env cannot remove those). */
    readonly settingsKeyEnv: readonly string[];
    readonly apiKeyHelper: boolean;
  };
  readonly codex?: {
    readonly bin: boolean;
    readonly version: string | null;
    /** Per candidate account: its home has a ChatGPT login (tokens) · its auth.json carries an API key. */
    readonly accounts: Readonly<Record<string, { readonly home: boolean; readonly tokens: boolean; readonly apiKey: boolean }>>;
  };
  /** bin = a candidate answered · path = the one picked (body-login bin_candidates order) · held = candidates that did not answer
   *  within the launch timeout (Gatekeeper first launch) — skipped, never launched. */
  readonly agy?: { readonly bin: boolean; readonly path?: string | null; readonly held?: readonly string[]; readonly guiSession: boolean };
}

/** Parse the probe's marked JSON line. Anything malformed = null (never trusted as «ok»). */
export function parseProbe(stdout: string): ProbeFacts | null {
  const line = stdout.split('\n').reverse().find((l) => l.startsWith('HANDSPAWN-PROBE '));
  if (!line) return null;
  try {
    const f = JSON.parse(line.slice('HANDSPAWN-PROBE '.length)) as ProbeFacts;
    if ((f.platform !== 'darwin' && f.platform !== 'linux') || typeof f.home !== 'string' || !f.home.startsWith('/') || /[\s'"$`\\]/.test(f.home)) return null;
    if (typeof f.cores !== 'number' || typeof f.memMb !== 'number' || !Array.isArray(f.shellKeyEnv)) return null;
    return f;
  } catch { return null; }
}

// ── host capacity ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface HostHand { readonly seat: string; readonly runtime: SpawnRuntime }
export interface HostCapVerdict { readonly ok: boolean; readonly count: number; readonly cap: number; readonly memUsedMb: number; readonly memBudgetMb: number; readonly line: string }

/** Pure: may one more `runtime` hand sit on this host? */
export function hostCap(host: string, facts: Pick<ProbeFacts, 'cores' | 'memMb'>, hands: readonly HostHand[], runtime: SpawnRuntime, policy: Pick<HandSpawnPolicy, 'hostCap' | 'memoryMb'>): HostCapVerdict {
  const p = policy.hostCap;
  const hostMax = p.hosts[host]?.max;
  const cap = Math.min(hostMax ?? p.max, p.max, Math.floor(facts.cores * p.perCore));
  const memUsedMb = hands.reduce((n, h) => n + policy.memoryMb[h.runtime], 0);
  const memBudgetMb = Math.floor(facts.memMb * p.memoryShare);
  const want = policy.memoryMb[runtime];
  const countOk = hands.length + 1 <= cap;
  const memOk = memUsedMb + want <= memBudgetMb;
  const line = `${host}: hands ${hands.length}+1 / cap ${cap} (cores ${facts.cores} × ${p.perCore}${hostMax !== undefined ? ` · host max ${hostMax}` : ''}) · memory ${memUsedMb}+${want} / ${memBudgetMb} MB (${Math.round(p.memoryShare * 100)}% of ${facts.memMb})`;
  return { ok: countOk && memOk, count: hands.length, cap, memUsedMb, memBudgetMb, line };
}

/** Glob (`*` only) match of a seat against host_cap.match. */
export function matchesHand(seat: string, globs: readonly string[]): boolean {
  return globs.some((g) => new RegExp(`^${g.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(seat.toUpperCase()));
}

// ── preflight ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PreflightInput {
  readonly seat: string;
  readonly host: string;
  readonly plan: ModelPlan;
  /** codex: candidate accounts in order (codexAccountCandidates) · claude: the account (default or named) · others: ignored. */
  readonly accounts: readonly string[];
  /** The host is declared in federation.yaml hosts (or is this HQ's own reach). */
  readonly hostDeclared: boolean;
  /** Seat names already used (registry addresses ⊕ aliases ⊕ federation seats) — a spawn never takes over a seat. */
  readonly taken: ReadonlySet<string>;
  readonly facts: ProbeFacts | null;
  readonly probeError?: string;
  readonly hands: readonly HostHand[];
  /** SPOT-ONBOARD-ONE-DEFINITION: the host is a relay host by guardian-spot-workers.yaml onboard.done (why = the selector that matched) ·
   *  absent = permanent. Codex is never part of a relay host's onboarding, so a codex hand there is refused without «install codex». */
  readonly relayHost?: { readonly why: string };
}

export interface PreflightVerdict {
  readonly ok: boolean;
  readonly refusals: readonly string[];
  readonly notes: readonly string[];
  /** codex: the account that passed (the first candidate whose home is logged in without an API key). */
  readonly account?: string;
  readonly cap?: HostCapVerdict;
}

/** Every key-variable name the probe looks for (the union of the strip lists — a name in any list is a key somewhere). */
export function keyEnvNames(policy: HandSpawnPolicy): string[] {
  return [...new Set([...policy.codex.stripEnv, ...policy.claude.stripEnv, ...policy.eln.stripEnv])].sort();
}

/** Pure: may this hand start on this host? Every refusal is one line with its fix; nothing is opened when ok is false. */
export function preflight(input: PreflightInput, policy: HandSpawnPolicy): PreflightVerdict {
  const refusals: string[] = []; const notes: string[] = [];
  const { plan, facts } = input;
  if (!validSeat(input.seat)) refusals.push(`seat ${input.seat}: a hand seat is HAND-<A-Z0-9…>`);
  else if (input.taken.has(input.seat)) refusals.push(`seat ${input.seat} is already a seat or an alias (registry · federation.yaml) — pick another --name or let spawn name it`);
  if (!validHost(input.host)) refusals.push(`host ${input.host}: not a host name`);
  else if (!input.hostDeclared) refusals.push(`host ${input.host} is not declared in federation.yaml hosts — declare it (ssh name) first`);
  if (!facts) { refusals.push(`host ${input.host} probe failed${input.probeError ? `: ${input.probeError}` : ''} — ssh / python3 on the host`); return { ok: false, refusals, notes }; }
  if (!facts.eln) refusals.push(`host ${input.host}: no installed eln (~/.local/share/elanous/bin/eln) — the HQ wrapper needs it · install it first`);
  const cap = hostCap(input.host, facts, input.hands, plan.runtime, policy);
  if (!cap.ok) refusals.push(`host cap: ${cap.line}`);
  else notes.push(`host cap ok · ${cap.line}`);
  if (facts.shellKeyEnv.length) notes.push(`login env has ${facts.shellKeyEnv.join(' · ')} — removed at launch (env -i)`);
  let account: string | undefined;
  if (plan.runtime === 'claude') {
    const c = facts.claude;
    if (!c?.bin) refusals.push(`host ${input.host}: no claude CLI on PATH`);
    else {
      for (const key of c.settingsKeyEnv) refusals.push(`${key} (claude settings.json env) — remove the configured API key to use the subscription`);
      if (c.apiKeyHelper) refusals.push('claude settings.json apiKeyHelper is set — it bills an API key, not the subscription · remove it');
      if (c.loggedIn === false) refusals.push(`claude is not logged in on ${input.host} — /login in that host's GUI session`);
      if (c.authMethod !== null && !policy.claude.authMethods.includes(c.authMethod)) refusals.push(`claude auth method ${c.authMethod} — a subscription login (${policy.claude.authMethods.join(' · ')}) only`);
      if (c.apiProvider !== null && !policy.claude.apiProviders.includes(c.apiProvider)) refusals.push(`claude api provider ${c.apiProvider} — ${policy.claude.apiProviders.join(' · ')} only`);
      if (c.subscriptionType !== null && !policy.claude.subscriptions.includes(c.subscriptionType)) refusals.push(`claude subscription ${c.subscriptionType} — usage credits are not allowed (${policy.claude.subscriptions.join(' · ')} only)`);
      if (c.subscriptionType === null && c.loggedIn !== false) notes.push('claude subscription unreadable over ssh (keychain locked) — the in-tab gate checks it before the hand starts');
    }
    account = input.accounts[0] ?? 'default';
  }
  if (plan.runtime === 'codex' && input.relayHost) {
    // RCA-1211 R4: the «install the codex pin» prescription on a spot came from here — a relay host's brain is hq:<backend>
    refusals.push(`host ${input.host} is a relay host (onboard.done · ${input.relayHost.why}) — codex is never part of its onboarding · run the hand with the HQ relay brain (eln runtime · hq:<backend>) or on a permanent host`);
  } else if (plan.runtime === 'codex') {
    const c = facts.codex;
    if (!c?.bin) refusals.push(`codex pin ${policy.codex.pinVersion} missing on ${input.host} (${policy.codex.pinBin.replace('{version}', policy.codex.pinVersion)}) — CODEX-VERSION-PIN-ALL-HOSTS`);
    else if (!c.version || !c.version.includes(policy.codex.pinVersion)) refusals.push(`codex pin answers «${c.version ?? '?'}», not ${policy.codex.pinVersion} — reinstall the pin`);
    const why: string[] = [];
    for (const a of input.accounts) {
      const row = c?.accounts[a];
      if (!row?.home) { why.push(`${a}: no mirrored home`); continue; }
      if (!row.tokens) { why.push(`${a}: no ChatGPT login`); continue; }
      if (row.apiKey) { why.push(`${a}: auth.json carries an API key`); continue; }
      account = a; break;
    }
    if (!account) refusals.push(`no codex account usable on ${input.host}${why.length ? ` (${why.join(' · ')})` : ' (no candidate — every account at cap)'} — mirror the login (credential keeper) or pick --account`);
    else if (why.length) notes.push(`codex account ${account} (skipped ${why.join(' · ')})`);
  }
  if (plan.runtime === 'eln' && plan.provider === CODEX_PROVIDER && input.accounts.length) {
    // eln on the codex subscription, account pinned (ELANOUS_CODEX_ACCOUNT): its mirrored home must be logged in without an API key.
    const a = input.accounts[0]!; const row = facts.codex?.accounts[a];
    if (!row?.home || !row.tokens || row.apiKey) refusals.push(`codex account ${a} on ${input.host}: ${!row?.home ? 'no mirrored home' : !row.tokens ? 'no ChatGPT login' : 'auth.json carries an API key'} — mirror the login or leave --account out (eln picks by pace)`);
    else account = a;
  }
  if (plan.runtime === 'agy') {
    const held = facts.agy?.held ?? [];
    if (!facts.agy?.bin || !facts.agy.path) refusals.push(held.length
      ? `host ${input.host}: every agy copy there is Gatekeeper-held (${held.join(' · ')} did not answer --version) — approve it on ${input.host} or install the vendor build (~/.local/bin/agy · body-login.yaml vendor_install)`
      : `host ${input.host}: no agy among the body-login candidates — install the vendor build (~/.local/bin/agy · body-login.yaml vendor_install)`);
    else if (held.length) notes.push(`agy ${facts.agy.path} (skipped Gatekeeper-held ${held.join(' · ')})`);
    if (policy.agy.guiSession && !facts.agy?.guiSession) refusals.push(`host ${input.host}: no logged-in GUI session — agy drives a GUI app (log in on the host's screen first)`);
  }
  return { ok: refusals.length === 0, refusals, notes, ...(account ? { account } : {}), cap };
}

// ── what gets written on the host ───────────────────────────────────────────────────────────────────────────────────────

/** POSIX single-quote. */
export function shq(s: string): string { return `'${s.replace(/'/g, `'\\''`)}'`; }

export function fill(template: string, vars: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k]! : m));
}

export interface LaunchInput {
  readonly seat: string;
  readonly host: string;
  readonly dir: string;
  readonly home: string;
  readonly platform: 'darwin' | 'linux';
  readonly plan: ModelPlan;
  readonly account?: string;
  /** claude: hands.yaml claude_code.launch. */
  readonly claude?: HandsModels['claude'];
  /** agy: the binary the host probe picked (facts.agy.path) — required for an agy launch. */
  readonly agyBin?: string;
  /** HEAVY-OFFLOAD: the host is the HQ — this shim dir goes first after .hq-bin and ELANOUS_HOST_ROLE=hq is set, so the hand's
   *  heavy commands (bun test · tsc …) run on a remote host (graphs/policies/heavy-offload.yaml · bin/offload-shim). */
  readonly offloadShimDir?: string;
}

/** codex: the account home on the host (mirror/<default|named>). */
export function codexHome(home: string, account: string, policy: HandSpawnPolicy): string {
  return `${home}/${policy.codex.mirror}/${account === 'default' ? policy.codex.homeDefault : fill(policy.codex.homeNamed, { account })}`;
}

/** claude: CLAUDE_CONFIG_DIR for a named account (default = none: the CLI's own home). */
export function claudeConfigDir(home: string, account: string | undefined, policy: HandSpawnPolicy): string | undefined {
  return !account || account === 'default' ? undefined : `${home}/${fill(policy.claude.homeNamed, { account })}`;
}

export function gateFile(dir: string): string { return `${dir}/.hq-bin/spawn-gate`; }

/** The agent argv (without the env prefix) and the env assignments for one runtime. Pure. */
export function agentArgv(input: LaunchInput, policy: HandSpawnPolicy): { env: string[]; argv: string[] } {
  const { plan } = input;
  const prompt = fill(policy.prompt, { seat: input.seat, model: plan.word, host: input.host, account: input.account ? ` · 계정 ${input.account}` : '' }).trim();
  if (plan.runtime === 'codex') {
    const bin = `${input.home}/${fill(policy.codex.pinBin, { version: policy.codex.pinVersion })}`;
    return { env: [`CODEX_HOME=${input.dir}/${policy.codex.seatHome}`], argv: [bin, '-m', plan.modelId, ...policy.codex.args, prompt] };
  }
  if (plan.runtime === 'claude') {
    const c = input.claude ?? { command: 'claude', args: [] };
    const cfg = claudeConfigDir(input.home, input.account, policy);
    return { env: cfg ? [`CLAUDE_CONFIG_DIR=${cfg}`] : [], argv: [c.command, ...c.args, ...(plan.modelId ? ['--model', plan.modelId] : []), prompt] };
  }
  if (plan.runtime === 'agy') {
    if (!input.agyBin) throw new Error('hand-spawn: an agy launch needs the binary the host probe picked (facts.agy.path)');
    return { env: [], argv: [input.agyBin, ...policy.agy.args, '--model', plan.modelId, '-i', prompt] };
  }
  // eln on the codex subscription: an explicit account pins it (ELANOUS_CODEX_ACCOUNT ⊕ its mirrored home) · none = eln's own pick (mix.yaml pace).
  const pin = plan.provider === CODEX_PROVIDER && input.account ? [`ELANOUS_CODEX_ACCOUNT=${input.account}`, `ELANOUS_CODEX_ACCOUNT_HOME=${codexHome(input.home, input.account, policy)}`] : [];
  return { env: pin, argv: ['eln', '--provider', plan.provider ?? '', '--model', plan.modelId] };
}

/** The tab's launch script (seats/<SEAT>/.hq-bin/launch.sh). Pure. It writes the gate file («ok» or «refused …») before exec:
 *  the spawn reads that file to know the line ran — and, for Claude, that the keychain login is a subscription (the check
 *  ssh cannot make: a macOS keychain is locked outside the GUI session the els tab runs in). */
export function launchScript(input: LaunchInput, policy: HandSpawnPolicy): string {
  const { dir, seat, plan } = input;
  if (/[\s'"$`\\]/.test(dir)) throw new Error(`hand spawn: unsafe seat path ${dir}`);
  if (input.offloadShimDir && /[\s'"$`\\:]/.test(input.offloadShimDir)) throw new Error(`hand spawn: unsafe offload shim path ${input.offloadShimDir}`);
  const { env, argv } = agentArgv(input, policy);
  const gate = gateFile(dir);
  const q = (a: string) => (/^[A-Za-z0-9_./:@%+=,-]+$/.test(a) ? a : shq(a));
  const path = [`${dir}/.hq-bin`, ...(input.offloadShimDir ? [input.offloadShimDir] : []), `${input.home}/.local/share/elanous/bin`, `${input.home}/.local/bin`,
    ...(input.platform === 'darwin' ? ['/opt/homebrew/bin'] : []), `${input.home}/.bun/bin`, '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const fixedEnv = [`HOME=${input.home}`, `PATH=${path.join(':')}`, `ELANOUS_TRACK=${seat}`, `ELANOUS_HQ_ELN=${dir}/.hq-bin/eln`, ...(input.offloadShimDir ? ['ELANOUS_HOST_ROLE=hq'] : [])];
  const lines = [
    input.platform === 'linux' ? '#!/bin/bash -l' : '#!/bin/zsh -l',
    `# HAND-SPAWN-CLI — written by \`eln hand spawn\` (src/kit/hand-spawn) · ${seat}@${input.host} · ${plan.word}${input.account ? ` · ${input.account}` : ''}`,
    `clean_env=(/usr/bin/env -i ${fixedEnv.map(q).join(' ')} "TERM=\${TERM:-dumb}")`,
    `cd ${dir} || exit 1`,
    `GATE=${gate}`,
  ];
  if (plan.runtime === 'claude') {
    const subs = policy.claude.subscriptions.map((s) => s.replace(/[^a-z0-9_-]/gi, '')).join('|');
    lines.push(
      `s=$("\${clean_env[@]}" ${[...env, input.claude?.command ?? 'claude'].map(q).join(' ')} auth status --json 2>/dev/null | /usr/bin/tr -d '\\n')`,
      `if ! printf '%s' "$s" | grep -Eq '"subscriptionType" *: *"(${subs})"'; then`,
      `  printf 'refused claude login on this host is not a subscription (subscriptionType %s) — usage credits would bill · /login here in the GUI session\\n' "$(printf '%s' "$s" | sed -n 's/.*"subscriptionType" *: *\\([^,}]*\\).*/\\1/p')" > "$GATE"`,
      '  exit 78',
      'fi',
    );
  }
  lines.push(`printf 'ok %s\\n' "$(date +%s)" > "$GATE"`);
  lines.push(`exec "\${clean_env[@]}" ${[...env, ...argv].map(q).join(' ')}`);
  return `${lines.join('\n')}\n`;
}

/** The seat files each body reads first. Pure. */
export function seatFiles(seat: string, runtime: SpawnRuntime, policy: HandSpawnPolicy): Array<{ readonly name: string; readonly text: string }> {
  const text = fill(policy.brief, { seat });
  if (runtime === 'codex') return [{ name: 'AGENTS.md', text }];
  if (runtime === 'claude') return [{ name: 'CLAUDE.local.md', text }];
  if (runtime === 'agy') return [{ name: 'GEMINI.md', text }, { name: 'AGENTS.local.md', text }];
  return [];
}

// ── federation.yaml (comments kept) ─────────────────────────────────────────────────────────────────────────────────────

export interface FederationHandDecl { readonly runtime: SpawnRuntime; readonly host: string; readonly model?: string; readonly provider?: string }

// The declaration is a hand-kept file (aligned trailing comments · 대표 reads it): the hand's lines are inserted / removed as TEXT so
// every other byte stays as it was (12-02 live: a full re-serialisation moved each trailing comment onto its own line). Only when
// the layout is not the plain block form does it fall back to the YAML document (comments kept, layout normalised).

const indentOf = (l: string): number => l.length - l.trimStart().length;
const isContent = (l: string): boolean => l.trim() !== '' && !l.trim().startsWith('#');
const keyLine = (l: string, key: string, indent: number): boolean => indentOf(l) === indent && new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*(#.*)?$`).test(l);

/** [start, end) of the block under a key line at `indent` (its children = the following lines indented deeper · blank lines inside). */
function blockOf(lines: readonly string[], key: string, indent: number, from = 0, to = lines.length): { start: number; end: number } | null {
  const start = lines.findIndex((l, i) => i >= from && i < to && keyLine(l, key, indent));
  if (start < 0) return null;
  let end = start + 1;
  for (let i = start + 1; i < to; i++) { if (isContent(lines[i]!) && indentOf(lines[i]!) <= indent) break; if (isContent(lines[i]!)) end = i + 1; }
  return { start, end };
}

function textWithHand(text: string, seat: string, decl: FederationHandDecl, space: string): string | null {
  const lines = text.split('\n');
  const seats = blockOf(lines, 'seats', 0);
  const spaces = blockOf(lines, 'spaces', 0);
  if (!seats || !spaces) return null;
  const child = lines.slice(seats.start + 1, seats.end).find(isContent);
  const ind = child ? indentOf(child) : 2;
  const pad = (n: number) => ' '.repeat(ind * n);
  const sp = blockOf(lines, space, ind, spaces.start + 1, spaces.end);
  const list = sp ? blockOf(lines, 'seats', ind * 2, sp.start + 1, sp.end) : null;
  if (!list) return null;
  const items = lines.slice(list.start + 1, list.end).filter(isContent);
  if (!items.length || !items.every((l) => /^\s*- [A-Z0-9-]+\s*(#.*)?$/.test(l))) return null;
  const itemPad = ' '.repeat(indentOf(items[0]!));
  const out = [...lines];
  const listed = items.some((l) => new RegExp(`^\\s*- ${seat}\\s*(#.*)?$`).test(l));
  const edits: Array<{ at: number; add: string[] }> = [];
  if (!listed) edits.push({ at: list.end, add: [`${itemPad}- ${seat}`] });
  if (!lines.slice(seats.start + 1, seats.end).some((l) => keyLine(l, seat, ind))) {
    edits.push({ at: seats.end, add: [
      `${pad(1)}${seat}:`, `${pad(2)}runtime: ${decl.runtime}`, ...(decl.provider ? [`${pad(2)}provider: ${decl.provider}`] : []), ...(decl.model ? [`${pad(2)}model: ${decl.model}`] : []),
      `${pad(2)}host: ${decl.host}`, `${pad(2)}remote:`, `${pad(3)}allowed: true`, `${pad(3)}hosts:`, `${pad(4)}- ${decl.host}`,
    ] });
  }
  for (const e of edits.sort((a, b) => b.at - a.at)) out.splice(e.at, 0, ...e.add); // the later insert first — indexes hold
  return out.join('\n');
}

function docWithHand(text: string, seat: string, decl: FederationHandDecl, space: string): string {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`federation.yaml: ${doc.errors[0]!.message}`);
  if (!doc.hasIn(['seats', seat])) {
    doc.setIn(['seats', seat], doc.createNode({ runtime: decl.runtime, ...(decl.provider ? { provider: decl.provider } : {}), ...(decl.model ? { model: decl.model } : {}),
      host: decl.host, remote: { allowed: true, hosts: [decl.host] } }));
  }
  const list = doc.getIn(['spaces', space, 'seats']);
  if (isSeq(list)) { if (!list.items.some((i) => String((i as { value?: unknown }).value ?? i) === seat)) list.add(doc.createNode(seat)); }
  else if (!list) {
    const sp = doc.getIn(['spaces', space]);
    if (isMap(sp) || sp === undefined || sp === null) doc.setIn(['spaces', space, 'seats'], doc.createNode([seat]));
  }
  return String(doc);
}

const declaredAs = (text: string, seat: string, space: string): { row: unknown; listed: boolean } => {
  const d = parse(text) as { seats?: Record<string, unknown>; spaces?: Record<string, { seats?: unknown }> } | null;
  const list = d?.spaces?.[space]?.seats;
  return { row: d?.seats?.[seat], listed: Array.isArray(list) && list.includes(seat) };
};

/** Add the hand to seats ⊕ spaces.<space>.seats. Pure: text → text. Every other line is kept byte for byte (text insert); an
 *  existing seat row is kept. Falls back to the YAML document only for a layout the text insert does not know. */
export function federationWithHand(text: string, seat: string, decl: FederationHandDecl, space: string): string {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`federation.yaml: ${doc.errors[0]!.message}`);
  const viaText = textWithHand(text, seat, decl, space);
  if (viaText !== null) {
    try { const got = declaredAs(viaText, seat, space); if (got.row && got.listed && !parseDocument(viaText).errors.length) return viaText; } catch { /* fall back */ }
  }
  return docWithHand(text, seat, decl, space);
}

/** Remove the hand from seats ⊕ spaces.<space>.seats. Pure: its lines go, every other line stays (document fallback otherwise). */
export function federationWithoutHand(text: string, seat: string, space: string): string {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`federation.yaml: ${doc.errors[0]!.message}`);
  const lines = text.split('\n');
  const seats = blockOf(lines, 'seats', 0);
  const spaces = blockOf(lines, 'spaces', 0);
  if (seats && spaces) {
    const child = lines.slice(seats.start + 1, seats.end).find(isContent);
    const ind = child ? indentOf(child) : 2;
    const row = blockOf(lines, seat, ind, seats.start + 1, seats.end);
    const sp = blockOf(lines, space, ind, spaces.start + 1, spaces.end);
    const list = sp ? blockOf(lines, 'seats', ind * 2, sp.start + 1, sp.end) : null;
    const item = list ? lines.findIndex((l, i) => i > list.start && i < list.end && new RegExp(`^\\s*- ${seat}\\s*(#.*)?$`).test(l)) : -1;
    const drop = new Set<number>([...(item >= 0 ? [item] : []), ...(row ? Array.from({ length: row.end - row.start }, (_, k) => row.start + k) : [])]);
    const out = lines.filter((_, i) => !drop.has(i)).join('\n');
    try { const got = declaredAs(out, seat, space); if (!got.row && !got.listed && !parseDocument(out).errors.length) return out; } catch { /* fall back */ }
  }
  if (doc.hasIn(['seats', seat])) doc.deleteIn(['seats', seat]);
  const list = doc.getIn(['spaces', space, 'seats']);
  if (isSeq(list)) { const i = list.items.findIndex((x) => String((x as { value?: unknown }).value ?? x) === seat); if (i >= 0) list.delete(i); }
  return String(doc);
}

/** The federation seat runtime word for a spawn runtime (federation.yaml says claude · codex · agy · eln). */
export function federationDecl(plan: ModelPlan, host: string): FederationHandDecl {
  return { runtime: plan.runtime, host, ...(plan.modelId ? { model: plan.modelId } : {}), ...(plan.provider ? { provider: plan.provider } : {}) };
}

/** The registry runtime for a spawn runtime (seat-registry runtimes: eln · claude-code · codex · agy = none). */
export function registryRuntime(runtime: SpawnRuntime): 'eln' | 'claude-code' | 'codex' | null {
  return runtime === 'claude' ? 'claude-code' : runtime === 'codex' ? 'codex' : runtime === 'eln' ? 'eln' : null;
}

/** New lint errors after the write (messages present after, absent before). Pure. */
export function newLintErrors(before: readonly { level: string; message: string }[], after: readonly { level: string; message: string }[]): string[] {
  const had = new Set(before.filter((f) => f.level === 'error').map((f) => f.message));
  return after.filter((f) => f.level === 'error' && !had.has(f.message)).map((f) => f.message);
}

// ── retry · first claim ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A dropped remote els / ssh (retried) vs anything else (stops at once). Pure. */
export function isTransient(message: string, policy: Pick<HandSpawnPolicy, 'retry'>): boolean {
  const m = message.toLowerCase();
  return policy.retry.transient.some((t) => m.includes(t.toLowerCase()));
}

/** Backoff before attempt n (n ≥ 2): the listed seconds, the last repeated. */
export function backoffSec(attempt: number, policy: Pick<HandSpawnPolicy, 'retry'>): number {
  const b = policy.retry.backoffSec; return b.length ? b[Math.min(attempt - 2, b.length - 1)]! : 0;
}

/** The first `claimed` work event of the seat at or after sinceMs. Pure. */
export function firstClaim(events: readonly { ts: string; seat: string; cell: string; event: string }[], seat: string, sinceMs: number): { cell: string; ts: string } | null {
  const e = events.find((x) => x.event === 'claimed' && x.seat.toUpperCase() === seat && Date.parse(x.ts) >= sinceMs);
  return e ? { cell: e.cell, ts: e.ts } : null;
}

/** The seat's open cell: its last claimed cell with no later blocked / done / released row. Pure. */
export function openCellOf(events: readonly { ts: string; seat: string; cell: string; event: string }[], seat: string): string | null {
  let open: string | null = null;
  for (const e of events) {
    if (e.seat.toUpperCase() !== seat) continue;
    if (e.event === 'claimed') open = e.cell;
    else if (open === e.cell && (e.event === 'blocked' || e.event === 'done' || e.event === 'released' || e.event === 'pr-opened')) open = null;
  }
  return open;
}
