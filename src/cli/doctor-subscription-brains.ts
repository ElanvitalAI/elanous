// ACP-PARITY-DOCTOR (내부 문서 `ACP-PARITY` row 45) — `elanous doctor` shows whether a Claude or
// Antigravity subscription can be this machine's brain (`--model claude:…` / `agy:…`), without a model call:
// installed? signed in? a plan or an API key? how much of the subscription window is left?
// Sources are the vendor CLIs' own status commands: `claude auth status --json` (sign-in + method) and
// `claude -p /usage` · `agy -p /usage` (windows; agy keeps its login inside the CLI, so a readable
// `/usage` is the sign-in evidence).
// SUB-ONBOARDING-ZERO-FRICTION: rows in the 대표 subscription priority (codex → claude → agy); Claude counts as installed with the
// Claude Code binary bundled in elanous (no separate `claude` install); every not-ready row names `elanous login <service>`.
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { debug } from '../debug/log.js';
import { ACP_LLM_BACKENDS, SUBSCRIPTION_BRAIN_REF, type AcpLlmBackendId, type SubscriptionWindow } from '../llm/acp-llm/backends.js';
import { claudeStatusPlan, detectVendor, loadSubscriptionSignInPolicy, vendorBinary } from '../onboarding/subscription-sign-in.js';

type BrainCli = AcpLlmBackendId | 'codex' | 'grok' | 'glm' | 'openrouter';

export interface SubscriptionBrain {
  cli: BrainCli;
  product: string;
  installed: boolean;
  /** null = could not tell (no status answer). */
  signedIn: boolean | null;
  /** claude only: a Claude plan, or an API-key login (which is not a subscription). */
  plan: 'subscription' | 'api_key' | null;
  windows: SubscriptionWindow[];
  /** The model ref to use it as a brain. */
  ref: string;
}

export interface SubscriptionBrainDeps {
  installed?: (cli: AcpLlmBackendId) => boolean;
  /** Run a CLI status command; rejects or returns '' when it cannot answer. */
  run?: (command: string, args: readonly string[]) => Promise<string>;
  now?: () => Date;
  /** ChatGPT/Codex sign-in (elanous's own OAuth) — the runtime's own check by default. */
  codexSignedIn?: () => boolean | Promise<boolean>;
  /** Grok: a SuperGrok / X Premium+ sign-in (~/.grok/auth.json) — an XAI_API_KEY does not count. */
  grokSignedIn?: () => boolean | Promise<boolean>;
  /** GLM plan key / OpenRouter key present. */
  keyPresent?: (vendor: 'glm' | 'openrouter') => boolean | Promise<boolean>;
}

const BRAIN_REF = SUBSCRIPTION_BRAIN_REF;

function defaultRun(name: string, args: readonly string[]): Promise<string> {
  // `claude` may be the binary bundled with elanous; `agy` may sit in ~/.local/bin off PATH.
  const command = name === 'claude' || name === 'agy' ? vendorBinary(name) ?? name : name;
  const env = { ...process.env };
  // The subscription view: a billing key in the env would make the CLI report API billing instead.
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) delete env[key];
  return new Promise((resolve, reject) => {
    execFile(command, [...args], { env, cwd: tmpdir(), timeout: loadSubscriptionSignInPolicy().timeouts.status, maxBuffer: 1 << 20 }, (error, stdout) => {
      if (error && !stdout) reject(error); else resolve(String(stdout));
    });
  });
}

function defaultInstalled(cli: AcpLlmBackendId): boolean {
  // The vendor CLI itself (`claude` — the person's own or the one bundled with elanous · `agy`), not the ACP adapter.
  return vendorBinary(cli) !== null;
}

async function defaultCodexSignedIn(): Promise<boolean> {
  try { return (await import('../llm.js')).codexOAuthAvailable(); } catch { return false; }
}

async function probeOne(cli: AcpLlmBackendId, deps: Required<SubscriptionBrainDeps>): Promise<SubscriptionBrain> {
  const profile = ACP_LLM_BACKENDS[cli];
  const base = { cli, product: profile.product, ref: BRAIN_REF[cli] };
  if (!deps.installed(cli)) return { ...base, installed: false, signedIn: null, plan: null, windows: [] };
  let signedIn: boolean | null = null;
  let plan: SubscriptionBrain['plan'] = null;
  if (cli === 'claude') {
    try {
      const status = JSON.parse(await deps.run('claude', ['auth', 'status', '--json'])) as Record<string, unknown>;
      if (typeof status.loggedIn === 'boolean') signedIn = status.loggedIn;
      if (signedIn) plan = claudeStatusPlan(status);
    } catch { /* unknown */ }
  }
  let windows: SubscriptionWindow[] = [];
  if (signedIn !== false && plan !== 'api_key') {
    try {
      windows = profile.usage.parse(await deps.run(profile.usage.command, profile.usage.args), deps.now());
      if (cli === 'agy') signedIn = windows.length > 0 ? true : signedIn;
    } catch { /* no windows */ }
  }
  return { ...base, installed: true, signedIn, plan, windows };
}

export async function probeSubscriptionBrains(deps: SubscriptionBrainDeps = {}): Promise<SubscriptionBrain[]> {
  const full: Required<SubscriptionBrainDeps> = {
    installed: deps.installed ?? defaultInstalled, run: deps.run ?? defaultRun, now: deps.now ?? (() => new Date()),
    codexSignedIn: deps.codexSignedIn ?? defaultCodexSignedIn,
    grokSignedIn: deps.grokSignedIn ?? (async () => { try { return (await import('../grok/credential.js')).resolveGrokCredential()?.kind === 'subscription'; } catch { return false; } }),
    keyPresent: deps.keyPresent ?? (async (v) => (await detectVendor(v)).signedIn === true),
  };
  const codex: SubscriptionBrain = {
    cli: 'codex', product: 'ChatGPT (Codex)', installed: true, signedIn: await full.codexSignedIn(), plan: null, windows: [], ref: 'openai-codex',
  };
  // 12-03 order: codex → claude → agy → grok → glm → openrouter (the same list as `elanous onboarding sign-in`).
  const row = (cli: 'grok' | 'glm' | 'openrouter', product: string, signedIn: boolean, installed = true): SubscriptionBrain =>
    ({ cli, product, installed, signedIn, plan: null, windows: [], ref: cli });
  const [grokIn, glmIn, orIn] = await Promise.all([full.grokSignedIn(), full.keyPresent('glm'), full.keyPresent('openrouter')]);
  const brains = [codex, ...await Promise.all((['claude', 'agy'] as const).map((cli) => probeOne(cli, full))),
    row('grok', 'Grok (SuperGrok / X Premium+)', grokIn === true), row('glm', 'Z.ai GLM Coding Plan', glmIn === true),
    row('openrouter', 'OpenRouter (pay-as-you-go)', orIn === true)];
  debug.log('doctor.subscription-brains', 'probed', {
    brains: brains.map((b) => ({ cli: b.cli, installed: b.installed, signedIn: b.signedIn, plan: b.plan, windows: b.windows.length })),
  });
  return brains;
}

function windowText(w: SubscriptionWindow): string {
  const label = w.window === 'five_hour' ? '5h' : w.window === 'week' ? 'week' : 'window';
  return `${w.pool} ${label} ${Math.round(w.remainingPct)}% left`;
}

/** English lines (product surface). Every not-ready state names the exact next command. */
export function formatSubscriptionBrains(brains: readonly SubscriptionBrain[]): string[] {
  const login: Readonly<Record<BrainCli, string>> = {
    codex: 'run `elanous login chatgpt`',
    claude: 'run `elanous login claude` and sign in with your Claude account',
    agy: 'run `elanous login google` and sign in with Google',
    grok: 'run `elanous login grok` and sign in with your X account (SuperGrok / X Premium+)',
    glm: 'run `elanous login glm` and paste your GLM Coding Plan key',
    openrouter: 'run `elanous login openrouter` (pay-as-you-go key, then pick a model)',
  };
  return ['Subscription brains (no API key):', ...brains.map((b) => {
    if (b.cli === 'codex') return b.signedIn ? '  codex · ready (subscription) · use: elanous --provider openai-codex' : `  codex · not signed in — optional: ${login.codex}`;
    if (b.cli === 'grok') return b.signedIn ? '  grok · ready (subscription) · use: elanous --provider grok' : `  grok · not signed in — optional: ${login.grok}`;
    if (b.cli === 'glm') return b.signedIn ? '  glm · ready (GLM Coding Plan key) · use: elanous --provider glm' : `  glm · no key — optional: ${login.glm}`;
    if (b.cli === 'openrouter') return b.signedIn ? '  openrouter · key found (pay-as-you-go, billed per use) · to use it: `elanous login openrouter` and pick a model' : `  openrouter · no key — optional: ${login.openrouter}`;
    if (!b.installed) return `  ${b.cli} · not installed — optional: ${login[b.cli]} (installs it)`;
    if (b.plan === 'api_key') return `  ${b.cli} · signed in with an API key, not a Claude subscription — ${login[b.cli]} to use your plan`;
    if (b.signedIn === false) return `  ${b.cli} · not signed in — ${login[b.cli]}`;
    if (b.cli === 'claude' && b.signedIn === true && b.plan === null) return `  claude · signed in, plan not confirmed — ${login.claude} to use your Pro/Max plan`;
    const quota = b.windows.length ? ` · ${b.windows.map(windowText).join(' · ')}` : '';
    if (b.signedIn === null) return `  ${b.cli} · installed · sign-in not confirmed — if a turn fails, ${login[b.cli]}${quota}`;
    return `  ${b.cli} · ready (subscription)${quota} · use: elanous --model ${b.ref}`;
  })];
}
