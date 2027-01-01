// ACP-NATIVE-LLM — what differs between ACP backends when one is used as a plain
// LLM, declared as data. The provider/pool code reads only these fields; adding a
// backend is adding an entry, not a branch.
//
// Principle (대표 12-03): run the vendor's own CLI/ACP adapter under the user's own
// login. Never lift an OAuth token out of it to call an API directly.
//
// Captured 2026-12-03 on agy 1.5.20 and claude-agent-acp 0.81.2:
//   agy    — no switch turns its tools off. `_meta.antigravity.systemPrompt.append`
//            appends to its own ~21.6k-token system prompt. A refused tool permission
//            ends the turn with no text, so one «answer now» follow-up is needed.
//   claude — `_meta.systemPrompt` (string) replaces the Claude Code preset and
//            `_meta.disableBuiltInTools: true` removes built-in tools; user MCP
//            servers still load unless `strictMcpConfig` with no servers is set.
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { agyBinPolicy } from '../../acp/agy-bin-policy.js';
import type { AcpBackendSpec } from '../../acp/backend-registry.js';
import { catalogRouteModelId } from '../../kit/resource-facts/llm-catalog.js';

export type AcpLlmBackendId = 'agy' | 'claude';

/** CHAIN-CUT-USER-CONFIG — acp-hand-runner reaches acp/client → agent-mission/backends → user-config, and user-config reads this
 *  file for ACP tier refs. The agy spec loads lazily (as before) through a non-literal specifier so that read does not close the
 *  cycle; acp-llm-seams.test.ts checks the path still resolves to the runner's AGY_ACP_HAND_SPEC. */
export const ACP_HAND_RUNNER_MODULE: string = '../../acp/acp-hand-runner.js';

export interface AcpLlmBackendProfile {
  id: AcpLlmBackendId;
  /** Human name used in error text (English, user-facing). */
  product: string;
  /** What the user runs to sign in (user-facing). */
  loginHint: string;
  /** Where the executable is looked for by the cheap «installed?» check (no spawn). `~` = home. */
  bin: { command: string; extra: readonly string[]; npmPackage?: string };
  /** The ACP executable. Resolved lazily so importing this file spawns nothing. */
  spec: () => Promise<AcpBackendSpec>;
  /** Where the system prompt goes in `session/new` `_meta`: dotted path · `replace` = whole prompt, `append` = after the vendor prompt. */
  systemPrompt: { path: readonly string[]; mode: 'replace' | 'append' };
  /** Extra `_meta` merged into every `session/new` (tools off, no user MCP, no persistence). */
  sessionMeta: Record<string, unknown>;
  /** Arguments that make the program keep its conversations in a folder of its own beside the usual one. Absent = it has one store. */
  storeArgs?: (name: string) => readonly string[];
  /** How the vendor's own tools are kept out of a call. `native` = removed by `sessionMeta`; `deny` = refused at permission time (+ preamble). */
  toolsOff: 'native' | 'deny';
  /** A model version the session does not list still runs when `session/new` names it in `_meta` at `path`. `id` = the names this is done for. */
  unlistedModel?: { readonly path: readonly string[]; readonly id: RegExp };
  /** After a refused tool request the turn may end with no text; ask once more for the answer. */
  reaskAfterEmptyDeny: boolean;
  /** Model id suffixes the backend uses for effort tiers (agy: `gemini-4-neon-high`). Empty = no effort suffix. */
  effortSuffixes: readonly string[];
  /** ACP-PARITY-EFFORT — effort as a session config option (claude-agent-acp 0.114: configId `effort`, category
   *  `thought_level`, values low·medium·high·xhigh·max — captured 12-03). Absent = effort lives in the model id or nowhere. */
  effortOption?: { configId: string; values: readonly string[] };
  /** ACP-LLM-PR2-MCP-TOOLS — how the backend takes the caller's tools as an MCP server (captured 12-03). */
  mcp: {
    /** Transports in order of preference; the first one the backend can take is used (`http` needs `mcpCapabilities.http`; `stdio` every ACP agent takes). */
    transports: readonly ('http' | 'stdio')[];
    /** The backend takes http servers without advertising it (measured). A version that does not read the list over http gets
     *  stdio on the second try; when that is not read either, the call fails as `tools_unattached` — never an answer without tools. */
    httpUnadvertised?: boolean;
    /** How one of our MCP tools shows up in a permission request / tool_call update. `{server}` `{tool}` are filled in. */
    toolLabel: { from: 'title' | 'claudeToolName'; template: string };
    /** Extra `_meta` merged into `session/new` when our tools are served (claude: pre-allow them so no permission round trip). */
    sessionMeta: Record<string, unknown>;
    /** ACP-MCP-TOOL-LOSS — the backend connects to our server and reads `tools/list` before it answers session/new·resume·fork.
     *  Then a session whose open ends with the list unread has no tools of ours, and the provider re-attaches instead of
     *  prompting it. false = the backend connects later (or it is not known): nothing is checked before the prompt. */
    listsOnSessionOpen: boolean;
  };
  /** ACP-LLM-PR2-SESSION — what continuing a conversation needs. */
  session: {
    /** A forked session must be resumed before its first prompt (claude-agent-acp 0.81.2: prompt on a bare fork → «Internal error»). */
    forkNeedsResume: boolean;
  };
  /** How the vendor CLI reports subscription windows (a status command, not a model call) and how to read it. */
  usage: { command: string; args: readonly string[]; parse: (text: string, now: Date) => SubscriptionWindow[] };
}

/** One subscription window as the vendor reports it. */
export interface SubscriptionWindow {
  /** Vendor's pool name (agy: «Gemini Models» / «Claude and GPT models» · claude: «all models» / «Fable»). */
  pool: string;
  window: 'five_hour' | 'week' | 'other';
  remainingPct: number;
  /** ISO time the window resets (absent when the vendor reports none or a placeholder). */
  resetAt?: string;
}

/** `agy -p /usage` (1.5.20, captured 12-03): TSV «pool · <Weekly|Five Hour> Limit Remaining · N% · ISO reset». Epoch-zero reset = not started. */
export function parseAgyUsage(text: string): SubscriptionWindow[] {
  const out: SubscriptionWindow[] = [];
  for (const line of text.split('\n')) {
    const cols = line.split('\t').map((c) => c.trim());
    if (cols.length < 4) continue;
    const pct = Number(cols[2]!.replace('%', ''));
    if (!Number.isFinite(pct)) continue;
    const label = cols[1]!.toLowerCase();
    const reset = Date.parse(cols[3]!);
    out.push({
      pool: cols[0]!,
      window: label.startsWith('weekly') ? 'week' : label.startsWith('five hour') ? 'five_hour' : 'other',
      remainingPct: pct,
      ...(Number.isFinite(reset) && reset > 0 ? { resetAt: new Date(reset).toISOString() } : {}),
    });
  }
  return out;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Wall-clock time in an IANA zone → ISO (UTC). */
export function zonedTimeToIso(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): string | undefined {
  try {
    const guess = Date.UTC(year, month, day, hour, minute);
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
      .formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
    const shown = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
    return new Date(guess - (shown - guess)).toISOString();
  } catch { return undefined; }
}

/** `claude -p /usage` (captured 12-03): «Current week (all models): 38% used · resets Dec 9 at 11am (Asia/Seoul)» · (12-22) «Current session:
 *  19% used · 2h 34m of 5h · resets …» and «… 39% used · day 3 of 7 · resets …». The session names no pool: it closes every model. */
export function parseClaudeUsage(text: string, now: Date): SubscriptionWindow[] {
  const out: SubscriptionWindow[] = [];
  const re = /^Current (week|session|5-hour|five[- ]hour)(?:[^(:]*\(([^)]+)\))?[^:]*:\s*(\d+(?:\.\d+)?)% used(?:(?:\s*·\s*(?!resets)[^·]+)?\s*·\s*resets\s+([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm))?\s*\(([^)]+)\))?/i;
  for (const line of text.split('\n')) {
    const m = re.exec(line.trim());
    if (!m) continue;
    const kind = m[1]!.toLowerCase();
    const window = kind === 'week' ? 'week' : 'five_hour';
    let resetAt: string | undefined;
    const mon = m[4] ? MONTHS.indexOf(m[4].toLowerCase()) : -1;
    if (mon >= 0 && m[5] && m[9]) {
      let hour = m[6] ? Number(m[6]) % 12 : 0;
      if (m[8]?.toLowerCase() === 'pm') hour += 12;
      const minute = m[7] ? Number(m[7]) : 0;
      let year = now.getUTCFullYear();
      resetAt = zonedTimeToIso(year, mon, Number(m[5]), hour, minute, m[9]);
      // «Jan 2» read in December is next year.
      if (resetAt && Date.parse(resetAt) < now.getTime() - 86_400_000) { year++; resetAt = zonedTimeToIso(year, mon, Number(m[5]), hour, minute, m[9]); }
    }
    out.push({ pool: m[2]?.trim() ?? 'all models', window, remainingPct: Math.max(0, 100 - Number(m[3])), ...(resetAt ? { resetAt } : {}) });
  }
  return out;
}

const PURE_LLM_PREAMBLE = [
  'You are being used as a plain language model through an API.',
  'You have no tools: do not call any tool, do not read or write files, do not run commands, do not browse.',
  'Answer only from the text of the request. When the request asks for JSON, reply with the JSON only.',
].join(' ');

/** Preamble when the caller's tools are served over MCP: only those, nothing of the vendor's own. */
const MCP_TOOLS_PREAMBLE = [
  'You are being used as a language model through an API.',
  'The only tools you may use are the functions of the MCP server named "elanous"; they are run by the caller.',
  'Do not use any other tool: do not read or write files, do not run commands, do not browse.',
  'When the request asks for JSON, reply with the JSON only.',
].join(' ');

export const ACP_LLM_BACKENDS: Readonly<Record<AcpLlmBackendId, AcpLlmBackendProfile>> = {
  agy: {
    id: 'agy',
    product: 'Antigravity',
    loginHint: 'run `agy` once in a terminal and sign in with Google',
    bin: { command: 'agy', extra: agyBinPolicy().candidates },
    spec: async () => ((await import(ACP_HAND_RUNNER_MODULE)) as { AGY_ACP_HAND_SPEC: AcpBackendSpec }).AGY_ACP_HAND_SPEC,
    systemPrompt: { path: ['antigravity', 'systemPrompt', 'append'], mode: 'append' },
    sessionMeta: {},
    toolsOff: 'deny',
    reaskAfterEmptyDeny: true,
    effortSuffixes: ['low', 'medium', 'high', 'xhigh'],
    // Captured 12-25 (agy 1.5.25): http servers work although mcpCapabilities.http is not advertised, and tools/list is read
    // before session/new answers. A stdio relay that starts late (seconds on a busy computer) is dropped in silence: the model
    // then runs without our tools. A stdio relay also outlives its closed session (183 left on HQ), and a resumed session keeps
    // calling that old one. Permission is asked as «Run mcp_<server>_<tool>».
    mcp: { transports: ['http', 'stdio'], httpUnadvertised: true, toolLabel: { from: 'title', template: 'Run mcp_{server}_{tool}' }, sessionMeta: {}, listsOnSessionOpen: true },
    session: { forkNeedsResume: false },
    usage: { command: 'agy', args: ['-p', '/usage'], parse: (text) => parseAgyUsage(text) },
    // Tried 12-29 (agy 1.5.25, HQ): a new empty folder answers a question under the same sign-in, and nothing is written to the usual one.
    storeArgs: (name) => [`--app_data_dir=${name}`],
  },
  claude: {
    id: 'claude',
    product: 'Claude Code',
    loginHint: 'run `claude` in a terminal and use /login',
    bin: { command: 'claude-agent-acp', extra: ['~/.local/bin/claude-agent-acp'], npmPackage: '@agentclientprotocol/claude-agent-acp' },
    spec: async () => (await import('../../acp/backend-registry.js')).getAcpBackend('claude', { skipEnvGate: true }),
    systemPrompt: { path: ['systemPrompt'], mode: 'replace' },
    // persistSession: the vendor keeps the transcript (under the private empty cwd) so a closed or
    // other-process session can be resumed instead of re-sent (ACP-LLM-PR2-SESSION).
    sessionMeta: {
      disableBuiltInTools: true,
      claudeCode: { options: { strictMcpConfig: true, mcpServers: {}, persistSession: true } },
    },
    // Captured 12-25 (claude-agent-acp 0.114.0): the session lists «Sonnet 5.5» only, and this option runs claude-sonnet-5-6 (the
    // API records name it). Without it the default model (opus) answered under the asked name.
    unlistedModel: { path: ['claudeCode', 'options', 'model'], id: /^claude-[a-z]+-\d/ },
    toolsOff: 'native',
    reaskAfterEmptyDeny: false,
    effortSuffixes: [],
    effortOption: { configId: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'] },
    // claude-agent-acp 0.81.2: mcpCapabilities http/sse; tools appear as mcp__<server>__<tool>; allowedTools skips the permission ask.
    mcp: {
      transports: ['http', 'stdio'],
      toolLabel: { from: 'claudeToolName', template: 'mcp__{server}__{tool}' },
      sessionMeta: { claudeCode: { options: { allowedTools: ['mcp__{server}'] } } },
      // Captured 12-04 (claude-agent-acp 0.114.0 · Claude Code 2.1.333): server/discover → initialize → tools/list all reach the
      // bridge before session/new answers. A bridge that does not answer in time (12 s in the capture) → Claude Code starts the
      // session without the server, silently: every tool call is «No such tool available» (eln OP 12-04 05:57 · 06:01 · 06:08Z).
      listsOnSessionOpen: true,
    },
    session: { forkNeedsResume: true },
    usage: { command: 'claude', args: ['-p', '/usage'], parse: parseClaudeUsage },
  },
};

/** The default model ref a signed-in subscription CLI is used as (the brain onboarding saves · `llm detect` offers · doctor names).
 *  No model id here (LLM-CATALOG-LITERALS): claude = the balanced step of this file's ACP tier ladder (`claude:sonnet`);
 *  agy = the id the catalog's `gemini-acp` route sends (graphs/policies/llm/catalog.yaml). Read on access, so importing
 *  this file reads no YAML. */
export const SUBSCRIPTION_BRAIN_REF: Readonly<Record<AcpLlmBackendId, string>> = Object.freeze({
  get claude(): string { return `claude:${ACP_TIER_LADDER.claude.balanced}`; },
  get agy(): string { return `agy:${catalogRouteModelId('gemini-acp')}`; },
});

/** Claude Code `auth status` methods that mean a Claude plan (captured 12-03: a Max login = `claude.ai`; a plan session token =
 *  `oauth_token`). Anything else — `api_key`, Console, or a method we have not seen — is not counted as a subscription. */
export const CLAUDE_PLAN_AUTH_METHODS: readonly string[] = ['claude.ai', 'oauth_token'];

/** The brain ref for a detected subscription CLI only when its sign-in is confirmed (review #42234: an installed CLI or an unknown
 *  login is not a brain). */
export function confirmedSubscriptionRef(agent: { cli: AcpLlmBackendId; loggedIn: boolean | null; method?: string } | undefined): string | null {
  if (!agent || agent.loggedIn !== true) return null;
  if (agent.cli === 'claude' && !CLAUDE_PLAN_AUTH_METHODS.includes(agent.method ?? '')) return null;
  return SUBSCRIPTION_BRAIN_REF[agent.cli];
}

export function isAcpLlmBackendId(value: string): value is AcpLlmBackendId {
  return Object.prototype.hasOwnProperty.call(ACP_LLM_BACKENDS, value);
}

/** `agy:gemini-4-neon-high` / `claude:claude-opus-5-5` / `agy` → backend + model (undefined = backend default). Null when not an ACP model ref. */
export function parseAcpModelRef(ref: string | undefined): { backend: AcpLlmBackendId; model?: string } | null {
  if (!ref) return null;
  const colon = ref.indexOf(':');
  const head = (colon < 0 ? '' : ref.slice(0, colon)).trim().toLowerCase();
  if (!isAcpLlmBackendId(head)) return null;
  const model = ref.slice(colon + 1).trim();
  return model ? { backend: head, model } : { backend: head };
}

function fillServer(value: unknown, server: string): unknown {
  if (typeof value === 'string') return value.replaceAll('{server}', server);
  if (Array.isArray(value)) return value.map((v) => fillServer(v, server));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillServer(v, server)]));
  return value;
}

function deepMerge(into: Record<string, unknown>, from: Record<string, unknown>): Record<string, unknown> {
  for (const [k, v] of Object.entries(from)) {
    const cur = into[k];
    into[k] = v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object' && !Array.isArray(cur)
      ? deepMerge(cur as Record<string, unknown>, v as Record<string, unknown>) : v;
  }
  return into;
}

/** The label one of our MCP tools carries in a permission request / tool_call update on this backend. */
export function mcpToolLabel(profile: AcpLlmBackendProfile, server: string, tool: string): string {
  return profile.mcp.toolLabel.template.replaceAll('{server}', server).replaceAll('{tool}', tool);
}

/** Recognises our MCP tools in a permission request / tool_call label on this backend.
 *  A backend may rename our server to keep names unique when a continued session already
 *  holds one of that name (agy 1.5.22 on resume/load: `mcp_elanous_b5d263fa_MsgList`, captured
 *  gcp3 12-03) — a hex suffix after the server name is still ours. Only the declared tool names match. */
export function mcpToolMatcher(profile: AcpLlmBackendProfile, server: string, tools: Iterable<string>): McpToolMatcher {
  const names = new Set(tools);
  const esc = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const [head, tail] = profile.mcp.toolLabel.template.split('{tool}') as [string, string?];
  const shape = (serverPattern: string): RegExp => new RegExp(`^${esc(head!).replace(esc('{server}'), serverPattern)}(.+)${esc(tail ?? '')}$`);
  // Exact server name first, then a renamed one — a tool whose own name starts with hex digits stays matchable either way.
  const patterns = [shape(esc(server)), shape(`${esc(server)}_[0-9a-f]{4,}`)];
  const renamed = new RegExp(`^${esc(server)}_[0-9a-f]{4,}$`);
  return {
    has(label: string): boolean {
      return patterns.some((p) => { const m = p.exec(label); return !!m && names.has(m[1]!); });
    },
    // agy ≥ 1.5.27 names the call structurally (protocol.ts mcpCallOf) — same rule: our server (or its renamed twin) ⊕ a declared tool
    hasCall(call: { readonly server: string; readonly tool: string } | null | undefined): boolean {
      return !!call && names.has(call.tool) && (call.server === server || renamed.test(call.server));
    },
  };
}

/** Our MCP tools as a backend names them — by label (title / claude tool name) or by a structured call (agy ≥ 1.5.27). */
export interface McpToolMatcher {
  has(label: string): boolean;
  hasCall(call: { readonly server: string; readonly tool: string } | null | undefined): boolean;
}

/** ACP-TOOL-CALL-NAMES — the caller's instructions name its tools bare (`RunShell` · `MsgPost`), but a backend that
 *  prefixes MCP tools (claude: `mcp__elanous__RunShell`) only runs the prefixed name: a bare call is «No such tool
 *  available» (eln OP 12-05: 18 such failures in 3 h). One line maps the names; null when the backend calls tools bare. */
export function toolCallNameNote(profile: AcpLlmBackendProfile, mcpServer: string): string | null {
  if (profile.mcp.toolLabel.from !== 'claudeToolName') return null;
  const example = mcpToolLabel(profile, mcpServer, 'RunShell');
  return `Tool names: every tool named in these instructions is served by the MCP server "${mcpServer}" — call it by its full name (RunShell → ${example}); a bare name is not available.`;
}

/** The `session/new` `_meta` for one call: the backend's fixed meta plus the system prompt at its declared path.
 *  `mcpServer` = the name our tools are served under (native tool calling) — adds the backend's MCP meta and the tools preamble. */
export function buildSessionMeta(profile: AcpLlmBackendProfile, system: string, mcpServer?: string, unlistedModel?: string): Record<string, unknown> {
  const meta = structuredClone(profile.sessionMeta) as Record<string, unknown>;
  if (unlistedModel && profile.unlistedModel) {
    const named: Record<string, unknown> = {};
    profile.unlistedModel.path.reduce<Record<string, unknown>>((node, key, i, all) => (node[key] = i === all.length - 1 ? unlistedModel : {}) as Record<string, unknown>, named);
    deepMerge(meta, named);
  }
  if (mcpServer) deepMerge(meta, fillServer(profile.mcp.sessionMeta, mcpServer) as Record<string, unknown>);
  const preamble = mcpServer ? MCP_TOOLS_PREAMBLE.replace('"elanous"', `"${mcpServer}"`) : PURE_LLM_PREAMBLE;
  const base = profile.toolsOff === 'deny' || !system ? [preamble, system].filter(Boolean).join('\n\n') : system;
  const prompt = mcpServer ? [base, toolCallNameNote(profile, mcpServer)].filter(Boolean).join('\n\n') : base;
  let node = meta;
  profile.systemPrompt.path.forEach((key, index) => {
    if (index === profile.systemPrompt.path.length - 1) { node[key] = prompt; return; }
    const next = node[key];
    node[key] = next && typeof next === 'object' ? next : {};
    node = node[key] as Record<string, unknown>;
  });
  return meta;
}

/** ACP-PARITY-MODEL-REFS — a model tier on an ACP route stays on that subscription.
 *  agy keeps the model family and moves the effort suffix; claude moves between the
 *  adapter's own aliases (its session model selector: haiku · sonnet · opus). */
const ACP_TIER_LADDER: Readonly<Record<AcpLlmBackendId, Readonly<Record<'budget' | 'balanced' | 'better' | 'best' | 'loaded', string>>>> = {
  agy: { budget: 'low', balanced: 'medium', better: 'high', best: 'high', loaded: 'xhigh' },
  claude: { budget: 'haiku', balanced: 'sonnet', better: 'sonnet', best: 'opus', loaded: 'opus' },
};

/** The ref a tier names on the same ACP route (`agy:gemini-4-hydrogen-high` + budget → `agy:gemini-4-hydrogen-low`).
 *  An HQ relay ref (`hq:agy`) names no model, HQ's policy does, so every tier is that same ref. Null when `ref` is neither. */
export function acpModelForTier(ref: string | undefined, tier: 'budget' | 'balanced' | 'better' | 'best' | 'loaded'): string | null {
  if (/^hq:[a-z][a-z0-9-]{0,31}$/.test(ref ?? '')) return ref!;
  const parsed = parseAcpModelRef(ref);
  if (!parsed) return null;
  const step = ACP_TIER_LADDER[parsed.backend][tier];
  if (parsed.backend === 'claude') return `claude:${step}`;
  const profile = ACP_LLM_BACKENDS[parsed.backend];
  const base = (parsed.model ?? '').replace(new RegExp(`-(${profile.effortSuffixes.join('|')})$`), '');
  return base ? `${parsed.backend}:${base}-${step}` : `${parsed.backend}:`;
}

/** The effort option value for a caller's reasoning effort (null = no option, or the backend has no matching level). */
export function effortOptionValue(profile: AcpLlmBackendProfile, effort: string | undefined): string | null {
  if (!effort || !profile.effortOption) return null;
  const level = effort === 'minimal' ? 'low' : effort;
  return profile.effortOption.values.includes(level) ? level : null;
}

/** Model id with the caller's effort when the backend encodes effort in the id and the caller named a base model. */
export function modelWithEffort(profile: AcpLlmBackendProfile, model: string, effort: string | undefined): string {
  if (!effort || profile.effortSuffixes.length === 0) return model;
  if (profile.effortSuffixes.some((s) => model.endsWith(`-${s}`))) return model;
  const tier = effort === 'max' ? 'xhigh' : effort === 'minimal' ? 'low' : effort;
  return profile.effortSuffixes.includes(tier) ? `${model}-${tier}` : model;
}

export { MCP_TOOLS_PREAMBLE, PURE_LLM_PREAMBLE };

export interface AcpBackendInstalledOpts {
  /** Module URL (or path) to resolve `node_modules/.bin` and `npmPackage` from (default `import.meta.url`). */
  readonly fromUrl?: string | URL;
}

function collectNodeModulesBinCandidates(startDir: string, command: string): string[] {
  const out: string[] = [];
  let cur = resolve(startDir);
  while (true) {
    out.push(join(cur, 'node_modules', '.bin', command));
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return out;
}

function resolveNpmPackageBin(npmPackage: string, command: string, fromUrl: string | URL): string | null {
  try {
    const pkgJsonPath = createRequire(fromUrl).resolve(`${npmPackage}/package.json`);
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as { bin?: string | Record<string, string> };
    const rel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[command];
    return rel ? resolve(dirname(pkgJsonPath), rel) : null;
  } catch {
    return null;
  }
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const installedCache = new Map<string, { at: number; ok: boolean }>();

/** @internal test seam */
export function _resetAcpBackendInstalledCacheForTest(): void {
  installedCache.clear();
}

/** Cheap «is the CLI here?» — PATH plus declared locations, plus ancestor node_modules/.bin (non-hoisted & hoisted) and npmPackage bin. No spawn; cached 60 s. */
export function acpBackendInstalled(
  profile: AcpLlmBackendProfile,
  env: Readonly<Record<string, string | undefined>> = process.env,
  opts: AcpBackendInstalledOpts = {},
): boolean {
  const useCache = env === process.env && opts.fromUrl === undefined;
  const cacheKey = `${profile.id}\0${profile.bin.command}\0${profile.bin.npmPackage ?? ''}`;
  if (useCache) {
    const hit = installedCache.get(cacheKey);
    if (hit && Date.now() - hit.at < 60_000) return hit.ok;
  }
  const rawFrom = opts.fromUrl ?? import.meta.url;
  const fromUrl = typeof rawFrom === 'string' && !rawFrom.startsWith('file:') ? pathToFileURL(resolve(rawFrom)) : rawFrom;
  const fromDir = dirname(fileURLToPath(fromUrl));
  const home = env.HOME ?? homedir();
  const pkgBin = profile.bin.npmPackage ? resolveNpmPackageBin(profile.bin.npmPackage, profile.bin.command, fromUrl) : null;
  const candidates = [
    ...(env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, profile.bin.command)),
    ...profile.bin.extra.map((p) => (p.startsWith('~/') ? join(home, p.slice(2)) : p)),
    ...collectNodeModulesBinCandidates(fromDir, profile.bin.command),
    ...(pkgBin ? [pkgBin] : []),
  ];
  const ok = candidates.some(isExecutableFile);
  if (useCache) installedCache.set(cacheKey, { at: Date.now(), ok });
  return ok;
}
