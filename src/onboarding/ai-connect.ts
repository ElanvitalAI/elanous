// AI-CONNECT-DETECT · AI-CONNECT-KEY (OP 12-10 · 대표 19:1x/19:3x/19:4x) — `eln ai`: what AI this person already has, and the
// shortest way to one more. 🔗 graphs/policies/ai-connect.yaml (providers are data) · seat-state design AI-CONNECT-EASY-1210.
//
// One list, any number (대표 20:2x «사람이 몇 개를 넣을지 모른다»): a row per provider in the policy order. A row found on this PC is
// ✓ with where it was found; every other row offers [Sign in] (when the provider has one) and [Enter key]. [Continue] works with
// any number found — 0 → the no-AI choices (never a dead end; the features that need no AI stay open). Nothing is ever forced:
// no question is asked about a row the person did not press. A key entered from a row belongs to that row; a key pasted without a
// row is told by its prefix. Two accounts of one provider are kept side by side.
// Detection reads presence only — a file exists, a variable/vault id is set, a status command says «signed in» — never a value.
// Sign-in itself is the existing official flow (`eln login chatgpt|claude|google` · subscription-sign-in.ts); keys reuse the probe
// (provider-probe.ts) and the vault (secrets) — no new engine.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { untilLocal } from '../kit/compute-grant/client.js';

export type LoginState = 'signed-in' | 'api-key' | 'out' | 'unknown' | 'not-installed';

export interface AiConnectProvider {
  id: string; label: string; signIn?: string; installUrl?: string; installTool?: string; keyOnly: boolean;
  loginFiles: string[]; keychain?: Partial<Record<string, string>>;
  keyEnv: string; ignoredEnv: string[]; keyFiles: string[]; keyProvider: string; keyPrefixes: string[]; keyUrl: string; keyBilling: string;
  keyToTool?: string; keyCheck: boolean; keyStore?: string;
  /** doctor --onboarding tool ids for this provider (onboarding-tools.yaml) — «installed here, sign in only» (AI-CONNECT-TOOLS-HERE). */
  tools: string[];
}
export interface NoLlmOption { id: string; title: string; how: string; facts?: string; url?: string }
export interface SpecialCodePolicy { label: string; sub: string; gives: Record<string, string[]> }
export interface AiConnectPolicy {
  providers: AiConnectProvider[];
  specialCode: SpecialCodePolicy;
  noLlm: { worksWithoutAi: string[]; localMinMemoryGb: number; options: NoLlmOption[]; local?: NoLlmOption };
}

export interface ConnectionSource { kind: 'subscription' | 'key' | 'code'; where: string }
export type RowAction = 'sign-in' | 'key' | 'code' | 'install';
/** A tool of this provider the doctor found on this side — installed, sign-in from its credential file (null = not checked). Presence
 *  only: never connects a row by itself (a ✓ needs a sign-in or a key) — the screen draws «Codex CLI is here — sign in only». */
export interface ToolHere { tool: string; label: string; signedIn: boolean | null }
export interface ProviderConnection {
  id: string; label: string; connected: boolean; sources: ConnectionSource[]; notes?: string[];
  /** Tools of this provider installed here (doctor --onboarding · AI-CONNECT-TOOLS-HERE) — absent when none. */
  tools?: ToolHere[];
  /** The buttons a row that is not ✓ shows (a ✓ row shows none — «+ add another account» lives in Settings). */
  actions: RowAction[]; keyUrl: string; installUrl?: string;
}
export interface ConnectPlan {
  /** How many rows are ✓. */
  found: number; ready: boolean;
  /** Questions the person must answer before [Continue] — always 0: the list asks nothing, rows are pressed by choice. */
  questions: number;
  /** Where [Continue] goes: ready (≥1 found) · no-ai (0 found → the choices below). */
  continueTo: 'ready' | 'no-ai';
  lines: string[];
  options?: NoLlmOption[];
}
export interface ConnectReport {
  providers: ProviderConnection[]; connected: string[];
  /** What to call this computer on screen: «Mac» on macOS, «PC» elsewhere (12-10 minih: «found on this PC» on a Mac). */
  device: 'Mac' | 'PC';
  /** The last row: a special code (class · company · event) — ✓ when a code on this device gives an LLM. */
  code: ProviderConnection;
  plan: ConnectPlan;
}
/** A code redeemed on this device that gives an LLM (compute-grant seats.json) — how it arrives and who gave it. */
export interface CodeSeat { from: string; until: string; via: 'relay' | 'key' }

export interface AiConnectDeps {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  exists: (path: string) => boolean;
  /** The provider's own sign-in status (status command) — `not-installed` when its CLI is absent. */
  loginState: (provider: AiConnectProvider) => Promise<LoginState>;
  /** macOS: a keychain item with this service name exists (no value read). */
  keychainHas?: (service: string) => boolean;
  /** Vault ids (names only). */
  vaultIds: () => Promise<string[]>;
  /** Names set in the person's login shell (posix rc files) — names only. */
  shellEnvNames?: () => Promise<string[]>;
  totalMemoryGb: () => number;
  /** Codes on this device that give an LLM (live: compute-grant seats) — none when absent. */
  codeSeats?: () => CodeSeat[];
  /** The doctor --onboarding tool rows on this side (installed · signed in — presence only) — none when absent. */
  toolsHere?: () => Promise<{ tool: string; label: string; installed: boolean; signedIn: boolean | null }[]>;
  now?: () => Date;
}

const POLICY_PATH = join(import.meta.dir, '../../graphs/policies/ai-connect.yaml');
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const s = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);

export function loadAiConnectPolicy(text = readFileSync(POLICY_PATH, 'utf8')): AiConnectPolicy {
  const doc = (parseYaml(text) ?? {}) as { providers?: unknown; no_llm?: Record<string, unknown>; special_code?: Record<string, unknown> };
  if (!Array.isArray(doc.providers)) throw new Error('ai-connect.yaml: providers must be a list');
  const providers = doc.providers.map((raw, i): AiConnectProvider => {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (typeof p.id !== 'string' || typeof p.key_env !== 'string') throw new Error(`ai-connect.yaml: providers[${i}] needs id and key_env`);
    return {
      id: p.id, label: s(p.label, p.id), ...(typeof p.sign_in === 'string' ? { signIn: p.sign_in } : {}), keyOnly: p.key_only === true,
      ...(typeof p.install_url === 'string' ? { installUrl: p.install_url } : {}),
      ...(typeof p.install_tool === 'string' ? { installTool: p.install_tool } : {}),
      loginFiles: strs(p.login_files), ...(p.keychain && typeof p.keychain === 'object' ? { keychain: p.keychain as Record<string, string> } : {}),
      keyEnv: p.key_env, ignoredEnv: strs(p.ignored_env), keyFiles: strs(p.key_files), keyProvider: s(p.key_provider, p.id), keyPrefixes: strs(p.key_prefixes),
      keyUrl: s(p.key_url), keyBilling: s(p.key_billing, 'billed per use'), ...(typeof p.key_to_tool === 'string' ? { keyToTool: p.key_to_tool } : {}),
      keyCheck: p.key_check !== false, ...(typeof p.key_store === 'string' ? { keyStore: p.key_store } : {}), tools: strs(p.tools),
    };
  });
  const n = doc.no_llm ?? {};
  const opt = (o: unknown): NoLlmOption => {
    const x = (o ?? {}) as Record<string, unknown>;
    return { id: s(x.id), title: s(x.title), how: s(x.how), ...(typeof x.facts === 'string' ? { facts: x.facts } : {}), ...(typeof x.url === 'string' ? { url: x.url } : {}) };
  };
  const sc = doc.special_code ?? {};
  const gives: Record<string, string[]> = {};
  if (sc.gives && typeof sc.gives === 'object') for (const [k, v] of Object.entries(sc.gives as Record<string, unknown>)) gives[k] = strs(v);
  return {
    providers,
    specialCode: { label: s(sc.label, 'Special code'), sub: s(sc.sub), gives },
    noLlm: {
      worksWithoutAi: strs(n.works_without_ai), localMinMemoryGb: typeof n.local_min_memory_gb === 'number' ? n.local_min_memory_gb : 16,
      options: Array.isArray(n.options) ? n.options.map(opt) : [], ...(n.local ? { local: opt(n.local) } : {}),
    },
  };
}

const expandHome = (p: string, home: string) => p.replace(/^~(?=$|[\\/])/, home);
/** `OPENAI_API_KEY` and its extra accounts (`OPENAI_API_KEY_2`, `OPENAI_API_KEY_WORK`) — a second account of one provider is allowed. */
export const keyIdMatches = (id: string, keyEnv: string) => id === keyEnv || new RegExp(`^${keyEnv}_[A-Z0-9_]+$`).test(id);

/** The provider a pasted key belongs to — the longest matching prefix wins (`sk-ant-` before `sk-`). null = not recognised. */
export function classifyKey(key: string, policy: AiConnectPolicy): AiConnectProvider | null {
  const k = key.trim();
  let best: { p: AiConnectProvider; len: number } | null = null;
  for (const p of policy.providers) for (const pre of p.keyPrefixes) if (k.startsWith(pre) && (!best || pre.length > best.len)) best = { p, len: pre.length };
  return best?.p ?? null;
}

async function detectOne(p: AiConnectProvider, deps: AiConnectDeps, vault: string[], shell: string[], here: ToolHere[]): Promise<ProviderConnection> {
  const sources: ConnectionSource[] = [];
  const notes: string[] = [];
  let installUrl: string | undefined;
  if (!p.keyOnly) {
    const state = await deps.loginState(p).catch((): LoginState => 'unknown');
    if (state === 'not-installed' && !here.some((tool) => tool.tool === p.installTool)) installUrl = p.installUrl;
    if (state === 'signed-in') sources.push({ kind: 'subscription', where: 'signed in' });
    else if (state === 'api-key') sources.push({ kind: 'key', where: 'signed in with an API key' });
    // a credential file / keychain item is the vendor's own sign-in kept on disk — counted when the status could not be asked
    if (state === 'unknown' || state === 'not-installed') {
      const file = p.loginFiles.map((f) => expandHome(f, deps.home)).find((f) => deps.exists(f));
      if (file) sources.push({ kind: 'subscription', where: `sign-in saved (${file.replace(deps.home, '~')})` });
      const item = p.keychain?.[deps.platform];
      if (!file && item && deps.keychainHas?.(item)) sources.push({ kind: 'subscription', where: 'sign-in saved (keychain)' });
    }
  }
  const envKeys = Object.keys(deps.env).filter((k) => keyIdMatches(k, p.keyEnv) && !!deps.env[k]);
  for (const k of envKeys) sources.push({ kind: 'key', where: `${k} (environment)` });
  for (const k of vault.filter((id) => keyIdMatches(id, p.keyEnv) && !envKeys.includes(id))) sources.push({ kind: 'key', where: `${k} (vault)` });
  for (const k of shell.filter((id) => keyIdMatches(id, p.keyEnv) && !envKeys.includes(id) && !vault.includes(id))) sources.push({ kind: 'key', where: `${k} (shell profile)` });
  for (const f of p.keyFiles.map((x) => expandHome(x, deps.home))) if (deps.exists(f)) sources.push({ kind: 'key', where: `key saved (${f.replace(deps.home, '~')})` });
  for (const k of p.ignoredEnv) if (deps.env[k] || shell.includes(k)) notes.push(`${k} is set, but ${p.label} does not read it — use ${p.keyEnv}`);
  if (sources.length > 0) installUrl = undefined;
  const actions: RowAction[] = installUrl ? ['install'] : [...(p.signIn ? ['sign-in' as const] : []), 'key'];
  const tools = here.filter((t) => p.tools.includes(t.tool));
  return { id: p.id, label: p.label, connected: sources.length > 0, sources, ...(notes.length ? { notes } : {}), ...(tools.length ? { tools } : {}), actions, keyUrl: p.keyUrl, ...(installUrl ? { installUrl } : {}) };
}

/** The list's footer as data: how many are ✓, where [Continue] goes, and the no-AI choices when nothing is found. */
export function planConnect(providers: readonly ProviderConnection[], policy: AiConnectPolicy, memoryGb: number): ConnectPlan {
  const on = providers.filter((p) => p.connected);
  if (on.length) {
    return { found: on.length, ready: true, questions: 0, continueTo: 'ready', lines: [
      on.length === 1 ? `Ready — ${on[0]!.label} is connected; the smart router uses it for every role.`
        : `Ready — ${on.length} connected (${on.map((p) => p.label).join(', ')}); the smart router splits the roles between them.`,
      'Add more any time: `eln ai login <provider>` or `eln ai key` (a second account of the same provider is fine).',
    ] };
  }
  const options = [...policy.noLlm.options, ...(policy.noLlm.local && memoryGb >= policy.noLlm.localMinMemoryGb ? [policy.noLlm.local] : [])];
  return { found: 0, ready: false, questions: 0, continueTo: 'no-ai', options, lines: [
    'No AI connected yet — that is fine. Ways in:',
    ...options.map((o, i) => `  ${i + 1}  ${o.title} — ${o.how}${o.facts ? ` (${o.facts})` : ''}${o.url ? ` · ${o.url}` : ''}`),
    `Works now without AI: ${policy.noLlm.worksWithoutAi.join(' · ')}.`,
  ] };
}

export async function detectConnections(deps: AiConnectDeps, policy: AiConnectPolicy = loadAiConnectPolicy()): Promise<ConnectReport> {
  const vault = await deps.vaultIds().catch(() => [] as string[]);
  const shell = deps.platform === 'win32' ? [] : await (deps.shellEnvNames?.() ?? Promise.resolve([] as string[])).catch(() => [] as string[]);
  const here: ToolHere[] = (await (deps.toolsHere?.() ?? Promise.resolve([])).catch(() => []))
    .filter((t) => t.installed).map((t) => ({ tool: t.tool, label: t.label, signedIn: t.signedIn }));
  const providers: ProviderConnection[] = [];
  for (const p of policy.providers) providers.push(await detectOne(p, deps, vault, shell, here));
  // a special code gives some rows: those rows are ✓ «via code» (the others stay as they are)
  const now = (deps.now ?? (() => new Date()))();
  const seats = (deps.codeSeats?.() ?? []).filter((c) => !c.until || new Date(c.until) > now);
  // DESKTOP-CODE-BRAIN-PROVIDER — ✓ means the Elanous brain can use it: a relay seat (a seat token for the tools) is shown as a
  // source but never turns a row ✓ (no false ✓ · the brain has no relay route yet — DESKTOP-CODE-RELAY-BRAIN)
  for (const c of seats) {
    for (const id of policy.specialCode.gives[c.via] ?? []) {
      const row = providers.find((p) => p.id === id);
      if (!row) continue;
      row.sources.push({ kind: 'code', where: c.via === 'relay' ? `via code · ${c.from} · for your AI tools only (not Elanous AI yet)` : `via code · ${c.from} · until ${untilLocal(c.until)}` });
      if (c.via !== 'relay') row.connected = true;
    }
  }
  const code: ProviderConnection = {
    id: 'code', label: policy.specialCode.label, connected: seats.some((c) => c.via !== 'relay'),
    sources: seats.map((c) => ({ kind: 'code' as const, where: c.via === 'relay' ? `${c.from} · for your AI tools only (not Elanous AI yet)` : `${c.from} · until ${untilLocal(c.until)}` })), actions: ['code'], keyUrl: '',
  };
  return { providers, connected: providers.filter((p) => p.connected).map((p) => p.id), device: deps.platform === 'darwin' ? 'Mac' : 'PC', code,
    plan: planConnect(providers, policy, deps.totalMemoryGb()) };
}

/** Human lines = the list screen: every row in order — ✓ with where it was found, or the commands its buttons run. Never a ✗:
 *  a row nobody pressed is a choice, not a problem. Then the footer. */
export function formatConnectReport(r: ConnectReport): string[] {
  const lines = [`Connect your AI — ${r.plan.found} found on this ${r.device} (values stay hidden)`];
  for (const p of r.providers) {
    if (p.connected) lines.push(`  ✓ ${p.label.padEnd(22)} ${p.sources.map((x) => x.where).join(' · ')}`);
    else {
      // a tool of this provider is already here: say so — only the sign-in is left (AI-CONNECT-TOOLS-HERE)
      const here = p.tools?.length ? `${p.tools.map((t) => t.label).join(' · ')} here — sign in only:  ` : '';
      lines.push(`    ${p.label.padEnd(22)} ${here}${p.actions.map((a) => (a === 'install' ? p.installUrl : a === 'sign-in' ? `eln ai login ${p.id}` : `eln ai key --provider ${p.id}`)).join('  ·  ')}`);
    }
    for (const n of p.notes ?? []) lines.push(`      note: ${n}`);
  }
  lines.push(r.code.connected ? `  ✓ ${r.code.label.padEnd(22)} ${r.code.sources.map((x) => x.where).join(' · ')}` : `    ${r.code.label.padEnd(22)} eln ai code <CODE>`);
  return [...lines, ...r.plan.lines];
}

export interface KeyConnectDeps {
  /** One hidden line (the paste). */
  promptSecret: (message: string) => Promise<string | undefined>;
  /** Ask which provider when the prefix is not recognised — returns a provider id or undefined. */
  chooseProvider?: (choices: readonly AiConnectProvider[]) => Promise<string | undefined>;
  /** One tiny real call with this key (value never shown). */
  validate: (provider: AiConnectProvider, key: string) => Promise<boolean>;
  /** Vault id ⊕ the provider (a provider with `key_store` also keeps it where its own path reads it, e.g. the GLM key cache). */
  storeKey: (id: string, key: string, provider: AiConnectProvider) => Promise<void>;
  vaultIds: () => Promise<string[]>;
  /** Connect the provider's CLI with the key (e.g. Codex `--with-api-key`) — a line saying what happened, or null when nothing to do. */
  wireTool?: (provider: AiConnectProvider, key: string) => Promise<string | null>;
  print: (line: string) => void;
}

/** `eln ai key`: one paste → provider from the prefix → check → vault (a free id when that provider already has a key —
 *  a second account is kept, never overwritten) → its CLI. Returns how many questions were asked. */
export async function connectKey(deps: KeyConnectDeps, policy: AiConnectPolicy = loadAiConnectPolicy(), forced?: string):
  Promise<{ ok: boolean; provider?: string; storedAs?: string; questions: number; reason?: string }> {
  let questions = 1;
  const key = (await deps.promptSecret('Paste your API key (hidden): '))?.trim();
  if (!key) return { ok: false, questions, reason: 'no key pasted' };
  let p = forced ? policy.providers.find((x) => x.id === forced) ?? null : classifyKey(key, policy);
  if (!p) {
    if (!deps.chooseProvider) return { ok: false, questions, reason: 'the key prefix is not one we know — run again with --provider <id>' };
    questions++;
    const id = await deps.chooseProvider(policy.providers);
    p = policy.providers.find((x) => x.id === id) ?? null;
    if (!p) return { ok: false, questions, reason: 'no provider chosen' };
  }
  if (p.keyCheck) {
    deps.print(`${p.label} key — checking it with one tiny call…`);
    if (!(await deps.validate(p, key).catch(() => false))) {
      return { ok: false, provider: p.id, questions, reason: `the key did not answer — check it at ${p.keyUrl}` };
    }
  } else deps.print(`${p.label} key — it will be checked on first use`);
  // An unreadable vault is not an empty vault: assuming otherwise can overwrite a person's existing key.
  let ids: string[];
  try { ids = await deps.vaultIds(); } catch {
    return { ok: false, provider: p.id, questions, reason: 'could not read the vault; key was not saved' };
  }
  let id = p.keyEnv;
  for (let n = 2; ids.includes(id); n++) id = `${p.keyEnv}_${n}`;
  try { await deps.storeKey(id, key, p); } catch {
    throw new Error('could not save the key in the vault');
  }
  deps.print(`✓ ${p.label} connected — saved in the vault as ${id} · ${p.keyBilling}`);
  const wired = await deps.wireTool?.(p, key).catch((e) => `could not connect the CLI: ${String((e as Error)?.message ?? e).replaceAll(key, '[key]')}`);
  if (wired) deps.print(wired);
  return { ok: true, provider: p.id, storedAs: id, questions };
}
