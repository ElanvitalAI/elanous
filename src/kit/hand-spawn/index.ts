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
import { CODEX_PROVIDER, validHost, validSeat, type HandSpawnPolicy, type HandsModels, type ModelPlan, type SpawnRuntime } from './policy.js';

export * from './policy.js';
export * from './federation.js';

/** The first free seat name `<prefix><n>` (n from 1, zero-padded to `pad`) not in `taken` (upper-case). Pure. */
export function nextHandName(prefix: string, pad: number, taken: ReadonlySet<string>): string {
  for (let n = 1; n < 10_000; n++) { const name = `${prefix}${String(n).padStart(pad, '0')}`; if (!taken.has(name)) return name; }
  throw new Error(`no free seat name under ${prefix}`);
}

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
  readonly cliVersion?: string;
  readonly versionAfterEof?: boolean;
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
  /** The same remote target resolver used by els new --host. */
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
  else if (!input.hostDeclared) refusals.push(`host ${input.host} is not registered as an els remote target`);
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

/** `eln fleet hand-seat` answers this when the ledger has no room. */
export const HAND_SEAT_FULL = 75;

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
  /** HOST-MEMORY-LEDGER: what HQ says of the memory seats of this host · absent = the host has none, and the tab starts as before. */
  readonly bodySeats?: string;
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
  if (plan.provider === 'auto') {
    const { accountHome, loadClaudeHandsPolicy } = require('../claude-hands/index.js') as typeof import('../claude-hands/index.js');
    const fuel = loadClaudeHandsPolicy();
    if (plan.modelId.split(':')[0] === fuel.participation?.payer) {
      if (!input.account || !fuel.accounts[input.account]?.hands) throw new Error('ACP hand requires an eligible login');
      pin.push(`CLAUDE_CONFIG_DIR=${accountHome(input.account, fuel, input.home)}`);
    }
  }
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
    ...(plan.runtime === 'eln' ? ['clean_env+=("ELANOUS_ELS_PANE=${ELANOUS_ELS_PANE:-}" "ELANOUS_ELS_WS=${ELANOUS_ELS_WS:-}")'] : []),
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
  if (input.bodySeats) {
    // `exec` keeps this shell's process number, so the seat taken for it lives as long as the agent. Only «full» stops the launch.
    const ask = `${input.home}/.local/share/elanous/bin/eln fleet hand-seat --kind ${plan.runtime} --mb ${policy.memoryMb[plan.runtime]}`;
    lines.push(`s=$("\${clean_env[@]}" ${q(`ELANOUS_BODY_SEATS=${input.bodySeats}`)} ${ask} --owner ${q(seat)} --pid $$ 2>/dev/null)`,
      `if [ $? -eq ${HAND_SEAT_FULL} ]; then printf 'refused no memory seat on this host: %s\\n' "$s" > "$GATE"; exit 78; fi`);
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
