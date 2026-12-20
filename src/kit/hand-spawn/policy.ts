import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { catalogRoute, loadLlmCatalog } from '../resource-facts/llm-catalog.js';
import { withOpsValues } from '../ops-values/reader.js';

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
  readonly hostCap: { readonly gateReserve: number; readonly maxAgeMs: number; readonly breachMs: number; readonly perCore: number; readonly memoryShare: number; readonly max: number; readonly match: readonly string[]; readonly hosts: Readonly<Record<string, { readonly max?: number }>> };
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
    hostCap: {
      gateReserve: Math.min(1, num(cap, 'gate_reserve', 'host_cap')),
      maxAgeMs: Math.min(60, Math.max(1, num(cap, 'facts_max_age_min', 'host_cap'))) * 60_000,
      breachMs: Math.min(24 * 60, Math.max(1, num(cap, 'breach_min', 'host_cap'))) * 60_000,
      perCore: num(cap, 'per_core', 'host_cap', 0), memoryShare: num(cap, 'memory_share', 'host_cap', 0, 1), max: num(cap, 'max', 'host_cap', 0), match: strs(cap, 'match', 'host_cap'), hosts: capHosts },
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

/** CAPACITY-OPS-VALUES: the parsed YAML with the ledger overlay (`eln ops-value set hand-spawn.yaml#host_cap.max …`) — host_cap moves without a PR. */
export function readHandSpawnDoc(path = HAND_SPAWN_POLICY_FILE): unknown { return withOpsValues('hand-spawn.yaml', parse(readFileSync(path, 'utf8'))); }
export function loadHandSpawnPolicy(path = HAND_SPAWN_POLICY_FILE): HandSpawnPolicy { return parseHandSpawnPolicy(readHandSpawnDoc(path)); }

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
  if (isObj(doc) && isObj(doc.active_pool) && Array.isArray(doc.active_pool.acp)) {
    for (const route of doc.active_pool.acp) routed.push([route, { route }]);
  }
  if (!routed.length) return hands;
  const catalog = loadLlmCatalog();
  const models = { ...hands.models };
  for (const [id, raw] of routed) {
    const route = catalogRoute((raw as { route: string }).route, catalog);
    models[id] = route.channel === 'acp'
      ? { provider: 'auto', model: `${route.provider}:${route.modelId}` }
      : { provider: route.provider, model: route.modelId };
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

export function validSeat(seat: string): boolean { return SEAT_RE.test(seat); }
export function validHost(host: string): boolean { return HOST_RE.test(host); }
export function validAccount(account: string): boolean { return ACCOUNT_RE.test(account); }
