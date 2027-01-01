import { grokVersionReady, loadGrokCliPolicy } from '../grok/cli-policy.js';
// SUB-ONBOARDING-ZERO-FRICTION (대표 12-03 17:0x) — a person with only a subscription (ChatGPT · Claude Pro/Max · Google AI) gets a
// working brain from one browser sign-in: detect → (install the official CLI, asked once) → official sign-in → one real tiny turn →
// save the brain. Policy values: graphs/policies/subscription-sign-in.yaml.
//
// Credentials stay with the vendor: Claude Code / Antigravity keep their own login (elanous runs their sign-in, never reads or copies
// a token — ToS: no proxying, no pooling); ChatGPT uses elanous's own OAuth (`elanous login openai-codex`).
// Claude needs no separate install: the Claude Code binary ships inside elanous (claude-agent-acp → @anthropic-ai/claude-agent-sdk-<os>-<arch>)
// and both answers a turn and runs `auth login` (verified 12-03: bundled 2.1.333 `-p` answered on a Max login; `auth login --claudeai` present).
//
// 대표 12-03 18:0x/18:1x — six first-class ways in, in this order: ChatGPT (codex) → Claude → Google (agy) → Grok (SuperGrok / X
// Premium+, the native grok path, never XAI_API_KEY) → Z.ai GLM Coding Plan (plan key) → OpenRouter (pay-as-you-go key, chosen
// explicitly, ends with a model picker that shows prices). When nothing is found, the person is asked which they have.
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, chmodSync, constants, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { userHomeDir } from '../instance/resolve.js';
import { CLAUDE_PLAN_AUTH_METHODS } from '../llm/acp-llm/backends.js';
import { GROK_MODEL } from '../config.js';
import { ZAI_CODING_MODELS } from '../llm/zai-coding-plan.js';
import { OPENROUTER_MODEL_PICKS } from './openrouter-model-picker.js';
import { windowsPathHits } from '../platform/win-where.js';
import { fetchOpenRouterModels, pickLiveModel, type LiveModel } from './openrouter-live-picker.js';

export type { LiveModel } from './openrouter-live-picker.js';

export type SubscriptionVendor = 'codex' | 'claude' | 'agy' | 'grok' | 'glm' | 'openrouter';
/** The two that sign in with a pasted key instead of a browser. */
export type KeyVendor = 'glm' | 'openrouter';
const isKeyVendor = (v: SubscriptionVendor): v is KeyVendor => v === 'glm' || v === 'openrouter';

export interface SubscriptionSignInPolicy {
  order: SubscriptionVendor[];
  timeouts: { status: number; install: number; login: number; verify: number };
  claude: { install: string; loginArgs: string[] };
  agy: { install: string; platforms: string[]; ptyOutputSettleMs: number };
  grok: { install: string; loginArgs: string[]; deviceLoginArgs: string[] };
  glm: { keyUrl: string; models: string[] };
  openrouter: { keyUrl: string; modelsUrl: string; recommended: string[]; listMax: number };
  /** One line per way in: which plans qualify, and where to get the cheapest one. */
  plans: Record<SubscriptionVendor, { hint: string; cheapest: string; url: string }>;
  node: { indexUrl: string; minimumMajor: number };
}

/** Code defaults = the shipped YAML (used when the file cannot be read). */
const DEFAULT_POLICY: SubscriptionSignInPolicy = {
  order: ['codex', 'claude', 'agy', 'grok', 'glm', 'openrouter'],
  timeouts: { status: 20_000, install: 900_000, login: 900_000, verify: 120_000 },
  claude: { install: 'curl -fsSL https://claude.ai/install.sh | bash', loginArgs: ['auth', 'login', '--claudeai'] },
  agy: { install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', platforms: ['darwin-arm64', 'darwin-x64', 'linux-x64'], ptyOutputSettleMs: 100 },
  grok: { install: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash', loginArgs: ['login'], deviceLoginArgs: ['login', '--device-auth'] },
  // The plan's models come from the GLM path itself (zai-coding-plan.ts) — no model names here.
  glm: { keyUrl: 'https://z.ai/manage-apikey/apikey-list', models: [...ZAI_CODING_MODELS] },
  // Use the same curated picks as onboarding, checked against the live list.
  openrouter: { keyUrl: 'https://openrouter.ai/keys', modelsUrl: 'https://openrouter.ai/api/v1/models', recommended: OPENROUTER_MODEL_PICKS.map((pick) => pick.id), listMax: 20 },
  plans: {
    codex: { hint: 'ChatGPT Plus, Pro, Business or Enterprise', cheapest: 'ChatGPT Plus', url: 'https://chatgpt.com/pricing' },
    claude: { hint: 'Claude Pro or Max', cheapest: 'Claude Pro', url: 'https://claude.com/pricing' },
    agy: { hint: 'Google AI Pro or Ultra', cheapest: 'Google AI Pro', url: 'https://one.google.com/about/google-ai-plans' },
    grok: { hint: 'SuperGrok or X Premium+', cheapest: 'SuperGrok', url: 'https://x.ai/grok' },
    glm: { hint: 'Z.ai GLM Coding Plan (Lite, Pro or Max)', cheapest: 'GLM Coding Lite', url: 'https://z.ai/subscribe' },
    openrouter: { hint: 'pay-as-you-go: an API key with credits, billed per use', cheapest: 'credits you top up', url: 'https://openrouter.ai/keys' },
  },
  node: { indexUrl: 'https://nodejs.org/dist/index.json', minimumMajor: 22 },
};

export const SUBSCRIPTION_SIGN_IN_POLICY_PATH = fileURLToPath(new URL('../../graphs/policies/subscription-sign-in.yaml', import.meta.url));

const VENDORS: readonly SubscriptionVendor[] = ['codex', 'claude', 'agy', 'grok', 'glm', 'openrouter'];
const posInt = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : fallback);
const str = (v: unknown, fallback: string): string => (typeof v === 'string' && v.trim() ? v : fallback);
const strList = (v: unknown, fallback: string[]): string[] => (Array.isArray(v) && v.every((x) => typeof x === 'string') && v.length ? v as string[] : fallback);

export function loadSubscriptionSignInPolicy(path = SUBSCRIPTION_SIGN_IN_POLICY_PATH): SubscriptionSignInPolicy {
  try {
    const raw = parseYaml(readFileSync(path, 'utf8')) as Record<string, any>;
    const order = strList(raw?.order, DEFAULT_POLICY.order).filter((v): v is SubscriptionVendor => (VENDORS as readonly string[]).includes(v));
    const t = raw?.timeouts_ms ?? {};
    return {
      order: order.length ? order : DEFAULT_POLICY.order,
      timeouts: {
        status: posInt(t.status, DEFAULT_POLICY.timeouts.status), install: posInt(t.install, DEFAULT_POLICY.timeouts.install),
        login: posInt(t.login, DEFAULT_POLICY.timeouts.login), verify: posInt(t.verify, DEFAULT_POLICY.timeouts.verify),
      },
      claude: { install: str(raw?.vendors?.claude?.install, DEFAULT_POLICY.claude.install), loginArgs: strList(raw?.vendors?.claude?.login_args, DEFAULT_POLICY.claude.loginArgs) },
      agy: {
        install: str(raw?.vendors?.agy?.install, DEFAULT_POLICY.agy.install),
        platforms: strList(raw?.vendors?.agy?.platforms, DEFAULT_POLICY.agy.platforms),
        ptyOutputSettleMs: posInt(raw?.vendors?.agy?.pty_output_settle_ms, DEFAULT_POLICY.agy.ptyOutputSettleMs),
      },
      grok: {
        install: str(raw?.vendors?.grok?.install, DEFAULT_POLICY.grok.install),
        loginArgs: strList(raw?.vendors?.grok?.login_args, DEFAULT_POLICY.grok.loginArgs),
        deviceLoginArgs: strList(raw?.vendors?.grok?.device_login_args, DEFAULT_POLICY.grok.deviceLoginArgs),
      },
      glm: { keyUrl: str(raw?.vendors?.glm?.key_url, DEFAULT_POLICY.glm.keyUrl), models: DEFAULT_POLICY.glm.models },
      openrouter: {
        keyUrl: str(raw?.vendors?.openrouter?.key_url, DEFAULT_POLICY.openrouter.keyUrl),
        modelsUrl: str(raw?.vendors?.openrouter?.models_url, DEFAULT_POLICY.openrouter.modelsUrl),
        recommended: DEFAULT_POLICY.openrouter.recommended,
        listMax: posInt(raw?.vendors?.openrouter?.list_max, DEFAULT_POLICY.openrouter.listMax),
      },
      plans: Object.fromEntries(VENDORS.map((v) => {
        const row = raw?.plans?.[v] ?? {};
        const d = DEFAULT_POLICY.plans[v];
        return [v, { hint: str(row.hint, d.hint), cheapest: str(row.cheapest, d.cheapest), url: str(row.url, d.url) }];
      })) as SubscriptionSignInPolicy['plans'],
      node: { indexUrl: str(raw?.node?.index_url, DEFAULT_POLICY.node.indexUrl), minimumMajor: posInt(raw?.node?.minimum_major, DEFAULT_POLICY.node.minimumMajor) },
    };
  } catch (error) {
    debug.log('onboarding.sign-in', 'policy-default', { path, message: (error as Error)?.message ?? String(error) }, { level: 'warn' });
    return DEFAULT_POLICY;
  }
}

// ── where the CLIs are ──────────────────────────────────────────────

function executable(path: string): boolean {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
}

type Exists = (path: string) => boolean;

/** Whether `name` is installed, for lists and status lines: on Windows also as `eln.cmd`. Not every answer can be started: see findOnPath. */
export function installedOnPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: Exists = existsSync): boolean {
  return platform === 'win32' ? windowsPathHits(name, env, exists).length > 0 : findOnPath(name, env, platform) !== null;
}

/** The file to start for `name`, or null. Windows starts only `.exe` and `.com` without a shell, so a `.cmd` is no answer here. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: Exists = existsSync): string | null {
  if (platform === 'win32') return windowsPathHits(name, env, exists).find((path) => /\.(?:exe|com)$/i.test(path)) ?? null;
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (dir && executable(join(dir, name))) return join(dir, name);
  }
  return null;
}

/** A Windows npm shim is discoverable even though it must be launched through cmd.exe. */
export function findBatchOnPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: Exists = existsSync): string | null {
  if (platform !== 'win32') return null;
  return windowsPathHits(name, env, exists).find((path) => /\.(?:bat|cmd)$/i.test(path)) ?? null;
}

/** The Claude Code binary bundled with elanous (the platform package of @anthropic-ai/claude-agent-sdk), or null. */
export function bundledClaudeBinary(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  try {
    const sdk = createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk/package.json');
    const from = createRequire(sdk);
    const exe = platform === 'win32' ? '.exe' : '';
    const names = platform === 'linux'
      ? [`linux-${arch}`, `linux-${arch}-musl`]
      : [`${platform}-${arch}`];
    for (const name of names) {
      try {
        const bin = from.resolve(`@anthropic-ai/claude-agent-sdk-${name}/claude${exe}`);
        if (executable(bin)) return bin;
      } catch { /* next */ }
    }
  } catch { /* no SDK */ }
  return null;
}

/** The vendors whose own CLI does the sign-in. */
export type CliVendor = 'claude' | 'agy' | 'grok' | 'codex';

/** The binary to run for a vendor: the person's own CLI first (it may be newer), then known install places, then (claude) the bundled one. */
export function vendorBinary(vendor: CliVendor, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: Exists = existsSync): string | null {
  const home = env.HOME ?? homedir();
  const own = findOnPath(vendor, env, platform, exists)
    ?? (vendor === 'codex' && platform === 'win32' ? windowsPathHits('codex', env, exists).find((path) => /\\codex\.cmd$/i.test(path)) : undefined)
    ?? [join(home, '.local', 'bin', vendor), join(home, '.grok', 'bin', vendor), `/opt/homebrew/bin/${vendor}`, `/usr/local/bin/${vendor}`].find(executable)
    ?? null;
  return own ?? (vendor === 'claude' ? bundledClaudeBinary() : null);
}

// ── WSL: the browser is on the Windows side ─────────────────────────

export function isWsl(env: NodeJS.ProcessEnv = process.env, readVersion: () => string = () => readFileSync('/proc/version', 'utf8')): boolean {
  if (process.platform !== 'linux' && !env.WSL_DISTRO_NAME) return false;
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return true;
  try { return /microsoft/i.test(readVersion()); } catch { return false; }
}

/** A `BROWSER` for vendor CLIs on WSL: `wslview` when present, else a one-line script that hands the URL to Windows. */
export function wslBrowserCommand(env: NodeJS.ProcessEnv = process.env): string {
  const wslview = findOnPath('wslview', env);
  if (wslview) return wslview;
  const dir = mkdtempSync(join(tmpdir(), 'eln-wsl-browser-'));
  const script = join(dir, 'open-in-windows');
  // PowerShell single-quoted string: a ' in the URL is doubled. `&` and `%` in OAuth URLs stay literal (cmd.exe would expand them).
  // WSL interop runs from a Linux shell outside the native Windows child adapter. Clear PSModulePath in that shell.
  writeFileSync(script, `#!/bin/sh\nu=$(printf '%s' "$1" | sed "s/'/''/g")\nunset PSModulePath\nexec powershell.exe -NoProfile -NonInteractive -Command "Start-Process '$u'"\n`);
  chmodSync(script, 0o755);
  return script;
}

/** Open a URL in the Windows browser from WSL (used for elanous's own ChatGPT sign-in). */
export function openInWindowsBrowser(url: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const r = spawnSync(wslBrowserCommand(env), [url], { stdio: 'ignore', timeout: loadSubscriptionSignInPolicy().timeouts.status });
  return r.status === 0;
}

// ── state ───────────────────────────────────────────────────────────

export interface VendorState {
  vendor: SubscriptionVendor;
  /** The CLI (claude · agy) is present — always true for codex (elanous signs in itself). */
  installed: boolean;
  upgradeRequired?: boolean;
  /** This machine has no build of the CLI (agy on Linux ARM). */
  unsupported?: string;
  signedIn: boolean | null;
  /** claude only: a Claude plan, or an Anthropic Console (API billing) login. */
  plan?: 'subscription' | 'api_key';
  /** claude: «max» / «pro» (from the CLI's own status). */
  planName?: string;
}

export interface SignInDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  policy?: SubscriptionSignInPolicy;
  print?: (line: string) => void;
  /** Ask a yes/no question; absent = non-interactive (nothing is installed, no sign-in is started). */
  confirm?: (question: string, defaultYes?: boolean) => Promise<boolean>;
  /** Ask the person to pick one of the vendors (interactive only). */
  choose?: (states: VendorState[], preselected: SubscriptionVendor, nothingFound: boolean) => Promise<SubscriptionVendor | 'none' | null>;
  binary?: (vendor: CliVendor) => string | null;
  /** Grok: a SuperGrok / X Premium+ sign-in in ~/.grok/auth.json (an XAI_API_KEY is not a subscription). */
  grokSignedIn?: () => boolean | Promise<boolean>;
  /** GLM / OpenRouter: is a key already stored (or in the environment)? */
  keyPresent?: (vendor: KeyVendor) => boolean | Promise<boolean>;
  /** Hidden input for a pasted key (never echoed). */
  askSecret?: (prompt: string) => Promise<string | undefined>;
  /** Free text input (the model picker's search). */
  ask?: (prompt: string) => Promise<string>;
  /** Store a pasted key in elanous's credential store (OpenRouter slot · Z.ai key cache). */
  storeKey?: (vendor: KeyVendor, key: string) => Promise<void>;
  /** OpenRouter's live model list (official models API). */
  fetchModels?: () => Promise<LiveModel[]>;
  /** Answers-file choices for a run without a person: `openrouter.model` · `glm.model`. */
  preset?: { openrouterModel?: string; glmModel?: string };
  /** Run a status command and capture stdout. */
  capture?: (command: string, args: readonly string[], timeoutMs: number) => Promise<{ status: number | null; stdout: string }>;
  /** Run a command attached to this terminal (sign-in, installer); resolves the exit code. */
  attached?: (command: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<number | null>;
  /** Desktop Antigravity login: own the PTY and return when the login session ends. The status probe still verifies sign-in. */
  agyBrowserSignIn?: (command: string, env: NodeJS.ProcessEnv, timeoutMs: number, ptyOutputSettleMs: number) => Promise<number | null>;
  codexSignedIn?: () => boolean | Promise<boolean>;
  /** The `codex` CLI's own login state (`codex login status`): ChatGPT · an API key · signed out · no CLI. */
  codexCliStatus?: (bin: string) => Promise<'chatgpt' | 'apikey' | 'out'>;
  codexSignIn?: (print: (line: string) => void, wsl: boolean, confirm?: (question: string) => Promise<boolean>, pageOpened?: (url: string) => void) => Promise<boolean>;
  /** Our own ChatGPT sign-in gave its page to the browser itself (nothing is said when the browser could not be started). */
  pageOpened?: (url: string) => void;
  /** One real tiny turn on the brain. */
  verify?: (brain: Brain, timeoutMs: number) => Promise<{ ok: boolean; error?: string }>;
  save?: (brain: Brain) => void;
  wsl?: boolean;
}

export interface Brain { vendor: SubscriptionVendor; provider: 'auto' | 'openai-codex' | 'grok' | 'glm' | 'openrouter'; model: string }

// Only the npm Codex shim is allowed through cmd.exe. Neither arbitrary arguments nor shell metacharacters
// in its path may enter cmd's command line; user-entered answers stay on the attached stdin.
function launchCommand(command: string, args: readonly string[], env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  if (platform !== 'win32' || !/\.cmd$/i.test(command)) return { command, args: [...args], verbatim: false };
  const allowed = args.join(' ') === 'login' || args.join(' ') === 'login --device-auth' || args.join(' ') === 'login status';
  if (!win32.isAbsolute(command) || win32.basename(command).toLowerCase() !== 'codex.cmd'
    || /[&|<>^%!"\r\n]/.test(command) || !allowed || args.some((arg) => /\s/.test(arg))) return null;
  const root = Object.entries(env).find(([key]) => key.toLowerCase() === 'systemroot')?.[1];
  if (!root || !win32.isAbsolute(root)) return null;
  const interpreter = win32.join(root, 'System32', 'cmd.exe');
  return { command: interpreter, args: ['/d', '/s', '/v:off', '/c', `""${command}" ${args.join(' ')}"`], verbatim: true };
}

export function defaultCapture(command: string, args: readonly string[], timeoutMs: number, sourceEnv = process.env, platform: NodeJS.Platform = process.platform, captureStderr = false): Promise<{ status: number | null; stdout: string }> {
  const env = { ...sourceEnv };
  // The subscription view: a billing key in the env would make the CLI report API billing instead.
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) delete env[key];
  return new Promise((resolve) => {
    let stdout = '';
    let child;
    const launch = launchCommand(command, args, env, platform);
    if (!launch) { resolve({ status: null, stdout: '' }); return; }
    try { child = spawn(launch.command, launch.args, { env, cwd: tmpdir(), stdio: ['ignore', 'pipe', launch.verbatim || captureStderr ? 'pipe' : 'ignore'], windowsVerbatimArguments: launch.verbatim }); }
    catch { resolve({ status: null, stdout: '' }); return; }
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.stdout?.on('data', (d) => { stdout += String(d); });
    child.stderr?.on('data', (d) => { stdout += String(d); });
    child.once('error', () => { clearTimeout(timer); resolve({ status: null, stdout }); });
    child.once('close', (status) => { clearTimeout(timer); resolve({ status, stdout }); });
  });
}

/** Run a command on this terminal. Our own reader (a setup prompt's readline) stops reading while it runs, so the vendor's
 *  sign-in gets every key (a pasted code) and the terminal is in its normal mode. */
export function defaultAttached(command: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number, platform: NodeJS.Platform = process.platform): Promise<number | null> {
  const launch = launchCommand(command, args, env, platform);
  if (!launch) return Promise.resolve(null);
  const stdin = process.stdin;
  const wasPaused = stdin.isPaused();
  const wasRaw = stdin.isTTY === true && stdin.isRaw === true;
  stdin.pause();
  if (wasRaw) stdin.setRawMode(false);
  const restore = () => {
    if (wasRaw) stdin.setRawMode(true);
    if (!wasPaused) stdin.resume();
  };
  return new Promise((resolve) => {
    let child;
    try { child = spawn(launch.command, launch.args, { env, stdio: 'inherit', windowsVerbatimArguments: launch.verbatim }); }
    catch { restore(); resolve(null); return; }
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.once('error', () => { clearTimeout(timer); restore(); resolve(null); });
    child.once('close', (status) => { clearTimeout(timer); restore(); resolve(status); });
  });
}

async function defaultCodexSignedIn(): Promise<boolean> {
  try { return (await import('../llm.js')).codexOAuthAvailable(); } catch { return false; }
}

async function defaultCodexSignIn(print: (line: string) => void, wsl: boolean, confirm?: (question: string) => Promise<boolean>, pageOpened?: (url: string) => void): Promise<boolean> {
  const { browserUnavailableReason } = await import('../oauth/browser-availability.js');
  const noBrowser = wsl ? null : browserUnavailableReason();
  if (!noBrowser) {
    print('  Finish signing in to ChatGPT in your browser — this continues on its own.');
    try {
      const { loginWithCodexBrowser } = await import('../oauth/codex-browser-login.js');
      await loginWithCodexBrowser({ onPageOpened: pageOpened, ...(wsl ? { openBrowser: (url: string) => openInWindowsBrowser(url) } : {}) });
      return true;
    } catch { print('  The browser sign-in did not finish — continuing with a code.'); }
  }
  try {
    const { loginWithCodex } = await import('../oauth/codex.js');
    const { openCodePageOnWsl, withNewCodeOnExpiry } = await import('../oauth/codex-login-assist.js');
    const login = openCodePageOnWsl(loginWithCodex, wsl, (url) => openInWindowsBrowser(url), (line) => print(`  ${line}`));
    await withNewCodeOnExpiry(() => login({
      onProgress: (p) => {
        if (p.type !== 'user_code') return;
        print(`    1) Open in any browser: ${p.loginUrl}`);
        print(`    2) Enter the code:      ${p.userCode}`);
        print('  Waiting for you to sign in…');
      },
    }), confirm ? async (q) => ((await confirm(q.replace(/ \(Y\/n\): $/, ''))) ? 'y' : 'n') : undefined, (line) => print(`  ${line}`));
    return true;
  } catch (error) {
    print(`  ! ChatGPT sign-in failed: ${(error as Error)?.message ?? String(error)}`);
    return false;
  }
}

async function defaultVerify(brain: Brain, timeoutMs: number): Promise<{ ok: boolean; error?: string }> {
  const { getProviderForConfig } = await import('../llm.js');
  const { probeProvider } = await import('../llm/provider-probe.js');
  const { getUserConfig } = await import('../user-config.js');
  const { disposeAcpBrainPools } = await import('../llm/acp-llm/route.js');
  // Grok answers through the native grok path on the SuperGrok / X Premium+ sign-in — an API key in the environment is hidden
  // for the check, so a pass never means «it worked on paid XAI_API_KEY metering».
  const hidden: Record<string, string | undefined> = {};
  if (brain.vendor === 'grok') for (const key of ['XAI_API_KEY', 'GROK_CODE_XAI_API_KEY']) { hidden[key] = process.env[key]; delete process.env[key]; }
  try {
    const cfg = getUserConfig();
    const provider = getProviderForConfig({ ...cfg, llm: { ...cfg.llm, provider: brain.provider, model: brain.model } }, brain.model);
    const outcome = await probeProvider(provider, { timeoutMs });
    return outcome.success ? { ok: true } : { ok: false, error: outcome.error ?? 'no answer' };
  } catch (error) {
    return { ok: false, error: (error as Error)?.message ?? String(error) };
  } finally {
    for (const [key, value] of Object.entries(hidden)) if (value !== undefined) process.env[key] = value;
    await disposeAcpBrainPools().catch(() => {});
  }
}

async function defaultSave(brain: Brain): Promise<void> {
  const { getUserConfig, saveUserConfig, markOnboardingComplete, userConfigPath } = await import('../user-config.js');
  const path = userConfigPath();
  const cfg = getUserConfig(path);
  const roleLlm = brain.provider === 'openrouter'
    ? (await import('./openrouter-model-picker.js')).updateOpenRouterRoleDefaults(cfg.roleLlm, undefined, brain.model)
    : cfg.roleLlm;
  const next = markOnboardingComplete({
    ...cfg,
    // A key the person saved for another provider stays (review #42234); only the endpoint of the old provider is cleared.
    llm: { ...cfg.llm, provider: brain.provider, model: brain.model, baseUrl: undefined },
    roleLlm,
    onboarding: { ...cfg.onboarding, ready: true },
  });
  saveUserConfig(next, path);
}

/** `claude auth status --json` → a Claude plan, or Anthropic Console / API-key billing (captured 12-03: a Max login reads
 *  `authMethod: "claude.ai"`, `subscriptionType: "max"`; `oauth_token` = a plan session token). */
export function claudeStatusPlan(status: Record<string, unknown>): 'subscription' | 'api_key' | null {
  const method = typeof status.authMethod === 'string' ? status.authMethod : '';
  // Only a confirmed plan counts (review #42234): a missing or unseen method is «not confirmed», never a subscription.
  if (CLAUDE_PLAN_AUTH_METHODS.includes(method)) return 'subscription';
  if (method === 'api_key' || method === 'console' || method === 'apiKey') return 'api_key';
  return null;
}

/** `codex login status` → «Logged in using ChatGPT» / «… API key» / signed out (codex-cli 0.173, captured 12-03). */
export function parseCodexLoginStatus(text: string, status: number | null): 'chatgpt' | 'apikey' | 'out' {
  if (status === 0 && /logged in using chatgpt/i.test(text)) return 'chatgpt';
  if (status === 0 && /api key/i.test(text)) return 'apikey';
  return 'out';
}

async function defaultCodexCliStatus(bin: string, timeoutMs: number, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Promise<'chatgpt' | 'apikey' | 'out'> {
  const r = await defaultCapture(bin, ['login', 'status'], timeoutMs, env, platform);
  return parseCodexLoginStatus(r.stdout, r.status);
}

async function defaultGrokSignedIn(): Promise<boolean> {
  try { return (await import('../grok/credential.js')).resolveGrokCredential()?.kind === 'subscription'; } catch { return false; }
}

async function defaultKeyPresent(vendor: KeyVendor): Promise<boolean> {
  try {
    if (vendor === 'glm') return (await import('../llm/zai-coding-plan.js')).zaiCodingPlanAvailable();
    const { resolveProviderCredentialAsync } = await import('../llm/provider-credentials.js');
    const { getSecretAsync } = await import('../nexus/config/secrets/index.js');
    return (await resolveProviderCredentialAsync({ provider: 'openrouter' }, getSecretAsync)).source !== 'none';
  } catch { return false; }
}

export function glmKeyCachePath(): string {
  return join(process.env.ELANOUS_KEY_CACHE_DIR?.trim() || join(userHomeDir(), '.cache'), 'zai_api_key');
}

/** OpenRouter → its canonical credential slot · GLM → the Z.ai key cache (`~/.cache/zai_api_key`, 0600) the GLM path reads. */
export async function defaultStoreKey(vendor: KeyVendor, key: string): Promise<void> {
  if (vendor === 'openrouter') {
    const { setCredentialSlotAsync } = await import('../nexus/config/secrets/index.js');
    await setCredentialSlotAsync('cred:openrouter.api_key', key);
    return;
  }
  const { mkdirSync, openSync, writeSync, closeSync, renameSync, fchmodSync } = await import('node:fs');
  const target = glmKeyCachePath();
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const temp = `${target}.${process.pid}.tmp`;
  const fd = openSync(temp, 'w', 0o600);
  try { fchmodSync(fd, 0o600); writeSync(fd, `${key.trim()}\n`); } finally { closeSync(fd); }
  renameSync(temp, target);
  (await import('../config.js')).refreshKeyFromCache('ZAI_API_KEY');
}

export async function detectVendor(vendor: SubscriptionVendor, deps: SignInDeps = {}): Promise<VendorState> {
  const policy = deps.policy ?? loadSubscriptionSignInPolicy();
  if (vendor === 'codex') return { vendor, installed: true, signedIn: await (deps.codexSignedIn ?? defaultCodexSignedIn)() };
  if (isKeyVendor(vendor)) return { vendor, installed: true, signedIn: await (deps.keyPresent ?? defaultKeyPresent)(vendor) };
  if (vendor === 'grok') {
    const bin = (deps.binary ?? ((v) => vendorBinary(v, deps.env)))('grok');
    // The native grok path reads ~/.grok/auth.json itself, so a sign-in counts even before the CLI is (re)installed.
    const signedIn = await (deps.grokSignedIn ?? defaultGrokSignedIn)();
    const capture = deps.capture ?? ((command, args, timeoutMs) => defaultCapture(command, args, timeoutMs, deps.env));
    const version = bin ? await capture(bin, ['--version'], policy.timeouts.status) : null;
    const upgradeRequired = !!bin && (version?.status !== 0 || !grokVersionReady(version.stdout, loadGrokCliPolicy().minimumVersion));
    return { vendor, installed: bin !== null, signedIn, upgradeRequired };
  }
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const bin = (deps.binary ?? ((v) => vendorBinary(v, deps.env)))(vendor);
  const capture = deps.capture ?? ((command, args, timeoutMs) => defaultCapture(command, args, timeoutMs, deps.env));
  if (vendor === 'agy') {
    const unsupported = policy.agy.platforms.includes(`${platform}-${arch}`) ? undefined : `Antigravity has no build for ${platform}-${arch}`;
    if (!bin) return { vendor, installed: false, signedIn: null, ...(unsupported ? { unsupported } : {}) };
    // agy keeps its login inside the CLI; a readable `/usage` is the sign-in evidence (same as doctor).
    const usage = await capture(bin, ['-p', '/usage'], policy.timeouts.status);
    const signedIn = usage.status === 0 && /Limit Remaining/i.test(usage.stdout) ? true : null;
    return { vendor, installed: true, signedIn };
  }
  if (!bin) return { vendor, installed: false, signedIn: null };
  const status = await capture(bin, ['auth', 'status', '--json'], policy.timeouts.status);
  try {
    const s = JSON.parse(status.stdout) as Record<string, unknown>;
    const signedIn = typeof s.loggedIn === 'boolean' ? s.loggedIn : null;
    if (!signedIn) return { vendor, installed: true, signedIn };
    const plan = claudeStatusPlan(s);
    return { vendor, installed: true, signedIn, ...(plan ? { plan } : {}), ...(typeof s.subscriptionType === 'string' ? { planName: s.subscriptionType } : {}) };
  } catch {
    return { vendor, installed: true, signedIn: null };
  }
}

const PRODUCT: Readonly<Record<SubscriptionVendor, string>> = {
  codex: 'ChatGPT subscription (Codex)',
  claude: 'Claude subscription (Claude Pro/Max)',
  agy: 'Google AI subscription (Gemini via Antigravity)',
  grok: 'Grok subscription (SuperGrok / X Premium+)',
  glm: 'Z.ai GLM Coding Plan',
  openrouter: 'OpenRouter (pay-as-you-go)',
};

export const SIGN_IN_CHOICE_LABEL: Readonly<Record<SubscriptionVendor, string>> = {
  codex: 'Sign in with ChatGPT',
  claude: 'Sign in with Claude subscription',
  agy: 'Sign in with Google (Gemini)',
  grok: 'Sign in with Grok (SuperGrok / X Premium+)',
  glm: 'Use my Z.ai GLM Coding Plan key',
  openrouter: 'Use an OpenRouter key (pay-as-you-go)',
};

/** The «which of these do you have?» name for each way in. */
export const HAVE_LABEL: Readonly<Record<SubscriptionVendor, string>> = {
  codex: 'ChatGPT (Codex)',
  claude: 'Claude',
  agy: 'Google AI (Gemini)',
  grok: 'SuperGrok / X Premium+ (Grok)',
  glm: 'Z.ai GLM Coding Plan',
  openrouter: 'OpenRouter (pay-as-you-go)',
};

export const NOTHING_FOUND_LINE = 'No subscription or key found on this machine. Which of these do you have?';

/** The subscription check, one line per way in with the plans that qualify (product text). */
export function subscriptionCheckLines(policy: SubscriptionSignInPolicy, states: readonly VendorState[] = []): string[] {
  return policy.order.map((v, i) => {
    const s = states.find((x) => x.vendor === v);
    const mark = s && ready(s) ? '  (found on this machine)' : '';
    return `  ${i + 1}  ${HAVE_LABEL[v]} — ${policy.plans[v].hint}${mark}`;
  });
}

/** «None of these»: the cheapest plan that works for each, with its official page. */
export function cheapestPlanLines(policy: SubscriptionSignInPolicy): string[] {
  return [
    'Any one of these works with Elanous — the lowest plan is enough:',
    ...policy.order.filter((v) => v !== 'openrouter').map((v) => `  ${HAVE_LABEL[v]}: ${policy.plans[v].cheapest} — ${policy.plans[v].url}`),
    'Then run `elanous onboarding sign-in` again.',
  ];
}

export function describeVendorState(s: VendorState): string {
  if (s.unsupported && !s.installed) return `${PRODUCT[s.vendor]}: not available on this machine (${s.unsupported})`;
  if (s.upgradeRequired) return `${PRODUCT[s.vendor]}: CLI upgrade required — run onboarding sign-in`;
  if (!s.installed) return `${PRODUCT[s.vendor]}: not installed — installs on sign-in`;
  if (s.plan === 'api_key') return `${PRODUCT[s.vendor]}: signed in with an Anthropic Console account (API billing), not a Claude plan`;
  if (s.vendor === 'claude' && s.signedIn === true && !s.plan) return `${PRODUCT[s.vendor]}: signed in, but the plan is not confirmed`;
  if (isKeyVendor(s.vendor)) return `${PRODUCT[s.vendor]}: ${s.signedIn ? 'key found' : 'no key yet'}`;
  if (s.signedIn === true) return `${PRODUCT[s.vendor]}: signed in${s.planName ? ` (${s.planName})` : ''}`;
  if (s.signedIn === false) return `${PRODUCT[s.vendor]}: not signed in`;
  return `${PRODUCT[s.vendor]}: installed, sign-in not confirmed`;
}

/** A state that is a working subscription right now. */
export function ready(s: VendorState): boolean {
  // Claude: signed in to a confirmed plan · everyone else: signed in.
  return !s.upgradeRequired && (s.vendor !== 'grok' || s.installed) && s.signedIn === true && (s.vendor !== 'claude' || s.plan === 'subscription');
}

export interface BrainModels { codexModel: string; refs: Readonly<Record<'claude' | 'agy', string>>; grokModel?: string; glmModel?: string; openrouterModel?: string }

export function brainFor(vendor: SubscriptionVendor, m: BrainModels): Brain {
  if (vendor === 'codex') return { vendor, provider: 'openai-codex', model: m.codexModel };
  if (vendor === 'claude' || vendor === 'agy') return { vendor, provider: 'auto', model: m.refs[vendor] };
  if (vendor === 'grok') return { vendor, provider: 'grok', model: m.grokModel ?? GROK_MODEL };
  if (vendor === 'glm') return { vendor, provider: 'glm', model: m.glmModel ?? ZAI_CODING_MODELS[0] };
  return { vendor, provider: 'openrouter', model: `openrouter/${m.openrouterModel ?? ''}` };
}

/** The exact next step when a brain did not answer. */
export function fixLine(vendor: SubscriptionVendor): string {
  if (vendor === 'codex') return 'Run `elanous login chatgpt` and sign in with the ChatGPT account that has your plan, then `elanous onboarding sign-in` again.';
  if (vendor === 'claude') return 'Run `elanous login claude` and sign in with the Claude account that has your Pro/Max plan (not an Anthropic Console account). Check with `elanous doctor`.';
  if (vendor === 'grok') return 'Run `elanous login grok` and sign in with the X account that has SuperGrok or X Premium+ (an XAI_API_KEY is not used). Check with `elanous doctor`.';
  if (vendor === 'glm') return 'Run `elanous login glm` and paste the key of your Z.ai GLM Coding Plan (https://z.ai/manage-apikey/apikey-list).';
  if (vendor === 'openrouter') return 'Run `elanous login openrouter`, paste a key from https://openrouter.ai/keys (it needs credits) and pick a model.';
  return 'Run `agy`, sign in with Google, type /exit, then `elanous onboarding sign-in google`. Check with `elanous doctor`.';
}

export interface SignInResult { ok: boolean; brain?: Brain; states: VendorState[]; reason?: string }

export async function runSubscriptionSignIn(
  opts: { vendor?: SubscriptionVendor } & BrainModels,
  deps: SignInDeps = {},
): Promise<SignInResult> {
  const policy = deps.policy ?? loadSubscriptionSignInPolicy();
  const print = deps.print ?? ((line: string) => console.log(line));
  const env = deps.env ?? process.env;
  const wsl = deps.wsl ?? isWsl(env);
  const interactive = !!deps.confirm;
  const platform = deps.platform ?? process.platform;
  const binary = deps.binary ?? ((v: CliVendor) => vendorBinary(v, env, platform));
  const attached = deps.attached ?? ((command, args, childEnv, timeoutMs) => defaultAttached(command, args, childEnv, timeoutMs, platform));
  const states = await Promise.all(policy.order.map((v) => detectVendor(v, { ...deps, policy })));
  const byVendor = (v: SubscriptionVendor) => states.find((s) => s.vendor === v) ?? { vendor: v, installed: false, signedIn: null };
  // OpenRouter is paid: a key found on the machine is listed but never picked for the person.
  const firstReady = policy.order.find((v) => v !== 'openrouter' && ready(byVendor(v)));
  const nothingFound = !policy.order.some((v) => ready(byVendor(v)));
  if (!nothingFound) {
    print('Subscriptions on this machine:');
    for (const s of states) print(`  ${describeVendorState(s)}`);
  }
  debug.log('onboarding.sign-in', 'detected', { states: states.map((s) => ({ vendor: s.vendor, installed: s.installed, signedIn: s.signedIn, plan: s.plan ?? null })), wsl, nothingFound });

  // Which one: the asked vendor · else the person picks (the found one preselected) · else the first ready one (not OpenRouter).
  let vendor = opts.vendor;
  if (!vendor && interactive && deps.choose) {
    const picked = await deps.choose(states, firstReady ?? policy.order[0]!, nothingFound);
    if (picked === 'none') {
      for (const line of cheapestPlanLines(policy)) print(line);
      // An API key is the last, explicit option (default No): OpenRouter bills per use.
      if (!(await deps.confirm!('Use an OpenRouter API key instead? It is pay-as-you-go (billed per use).', false))) {
        return { ok: false, states, reason: 'no-subscription' };
      }
      vendor = 'openrouter';
    } else if (picked) vendor = picked;
  }
  if (!vendor) vendor = firstReady;
  if (!vendor) {
    print(NOTHING_FOUND_LINE);
    for (const line of subscriptionCheckLines(policy, states)) print(line);
    print('Run `elanous onboarding sign-in` in a terminal and pick yours, or `elanous onboarding sign-in <chatgpt|claude|google|grok|glm|openrouter>`.');
    return { ok: false, states, reason: 'none-signed-in' };
  }
  let state = byVendor(vendor);

  // 1) install the official CLI (claude · agy · grok) — show the exact command, ask once.
  if ((vendor === 'claude' || vendor === 'agy' || vendor === 'grok') && (!state.installed || state.upgradeRequired) && !ready(state)) {
    if (vendor === 'agy' && state.unsupported) {
      print(`${state.unsupported}. Use ChatGPT or Claude on this machine (\`elanous onboarding sign-in chatgpt\` / \`claude\`).`);
      return { ok: false, states, reason: 'unsupported' };
    }
    // Windows has no bash for the makers' installers: say it plainly and stop; the screen sends the person to the maker's page.
    if (platform === 'win32' && !state.upgradeRequired) {
      print(`Install ${PRODUCT[vendor]} first.`);
      return { ok: false, states, reason: 'needs-program' };
    }
    const command = vendor === 'claude' ? policy.claude.install : vendor === 'agy' ? policy.agy.install : policy.grok.install;
    print(state.upgradeRequired ? `${PRODUCT[vendor]} requires CLI ${loadGrokCliPolicy().minimumVersion} or newer. Upgrade command:` : `${PRODUCT[vendor]} needs its official command-line app. Install command:`);
    print(`  ${command}`);
    if (!interactive || !(await deps.confirm!('Install it now?'))) {
      print(`Not installed. Run the command above, then \`elanous onboarding sign-in ${vendor === 'agy' ? 'google' : vendor}\`.`);
      return { ok: false, states, reason: 'not-installed' };
    }
    const code = await attached('bash', ['-c', command], env, policy.timeouts.install);
    if (code !== 0 || !binary(vendor)) {
      print(`The installer did not finish (exit ${code ?? 'none'}). Run it yourself: ${command}`);
      return { ok: false, states, reason: 'install-failed' };
    }
    state = await detectVendor(vendor, { ...deps, policy });
    if (state.upgradeRequired) return { ok: false, states, reason: 'upgrade-required' };
  }

  // 2) sign in through the vendor's own flow (browser) · or a pasted key (GLM · OpenRouter).
  const v = vendor;
  const signIn = async (): Promise<SignInResult | null> => {
    if (!interactive) {
      print(`${describeVendorState(state)}. ${fixLine(v)}`);
      return { ok: false, states, reason: 'not-signed-in' };
    }
    if (isKeyVendor(v)) {
      const url = v === 'glm' ? policy.glm.keyUrl : policy.openrouter.keyUrl;
      print(v === 'glm' ? `Get your GLM Coding Plan key at ${url}` : `Create a key at ${url} (OpenRouter is pay-as-you-go: add credits first).`);
      const key = (await deps.askSecret?.(`Paste your ${v === 'glm' ? 'Z.ai' : 'OpenRouter'} key (hidden, Enter to stop): `))?.trim();
      if (!key) { print(`No key entered. ${fixLine(v)}`); return { ok: false, states, reason: 'no-key' }; }
      await (deps.storeKey ?? defaultStoreKey)(v, key);
      print('Key saved in Elanous (not shown).');
      state = { vendor: v, installed: true, signedIn: true };
      return null;
    }
    if (state.plan === 'api_key') {
      print('Claude Code is signed in with an Anthropic Console account — that bills per use, not your Claude plan.');
      if (!(await deps.confirm!('Switch to your Claude subscription account now?'))) {
        print(fixLine('claude'));
        return { ok: false, states, reason: 'api-key-login' };
      }
    }
    const childEnv: NodeJS.ProcessEnv = { ...env };
    // Sign-in must land on the plan, not on an API key in the environment.
    for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'XAI_API_KEY', 'GROK_CODE_XAI_API_KEY']) delete childEnv[key];
    if (wsl) childEnv.BROWSER = wslBrowserCommand(env);
    if (wsl) print('  (WSL: the sign-in page opens in your Windows browser.)');
    let ok = false;
    if (v === 'codex') {
      // One approval serves both (Windows re-record 12-03): when the `codex` CLI is here, its own official `codex login` signs in
      // and Elanous adopts that login (~/.codex/auth.json — already a co-equal source for the default account). Without the CLI,
      // Elanous's own sign-in writes the same file for a codex installed later.
      const codexBin = binary('codex');
      if (codexBin) {
        print('Signing in to ChatGPT once — the `codex` command and Elanous will use the same account.');
        const { browserUnavailableReason } = await import('../oauth/browser-availability.js');
        const headless = !wsl && browserUnavailableReason(env) !== null;
        ok = (await attached(codexBin, headless ? ['login', '--device-auth'] : ['login'], childEnv, policy.timeouts.login)) === 0;
      } else {
        ok = await (deps.codexSignIn ?? defaultCodexSignIn)(print, wsl, deps.confirm, deps.pageOpened);
      }
    } else if (v === 'claude') {
      print('Signing in to your Claude subscription — a browser page opens (on SSH: open the printed link and paste the code back).');
      ok = (await attached(binary('claude')!, policy.claude.loginArgs, childEnv, policy.timeouts.login)) === 0;
    } else if (v === 'grok') {
      // SSH / no screen: the device code (open the printed link anywhere); otherwise the browser sign-in.
      const { browserUnavailableReason } = await import('../oauth/browser-availability.js');
      const headless = !wsl && browserUnavailableReason(env) !== null;
      print('Signing in to Grok with your X account (SuperGrok / X Premium+)' + (headless ? ' — open the printed link on any device and enter the code.' : ' — a browser page opens.'));
      ok = (await attached(binary('grok')!, headless ? policy.grok.deviceLoginArgs : policy.grok.loginArgs, childEnv, policy.timeouts.login)) === 0;
    } else if (deps.agyBrowserSignIn) {
      print('Sign in with Google in the browser pane.');
      ok = (await deps.agyBrowserSignIn(binary('agy')!, childEnv, policy.timeouts.login, policy.agy.ptyOutputSettleMs)) === 0;
    } else {
      print('Antigravity opens now: choose «Google OAuth», sign in with Google (on SSH: open the printed link and paste the code back),');
      print('then type /exit to come back here.');
      await attached(binary('agy')!, [], childEnv, policy.timeouts.login);
      ok = true;
    }
    state = await detectVendor(v, { ...deps, policy });
    if (!ok || !ready(state)) {
      print(`Sign-in did not complete: ${describeVendorState(state)}. ${fixLine(v)}`);
      return { ok: false, states, reason: 'sign-in-failed' };
    }
    return null;
  };
  // Elanous already signed in to ChatGPT but the `codex` command is not (its login lives in its own store): one approval in
  // codex's own login brings both onto the same account (Elanous adopts the fresher ~/.codex login).
  if (v === 'codex' && ready(state) && interactive) {
    const codexBin = binary('codex');
    if (codexBin && (await (deps.codexCliStatus ?? ((b) => defaultCodexCliStatus(b, policy.timeouts.status, env, platform)))(codexBin)) !== 'chatgpt'
      && await deps.confirm!('The `codex` command is not signed in yet. Sign it in with the same ChatGPT account now (one approval)?')) {
      const childEnv: NodeJS.ProcessEnv = { ...env };
      if (wsl) childEnv.BROWSER = wslBrowserCommand(env);
      const { browserUnavailableReason } = await import('../oauth/browser-availability.js');
      const headless = !wsl && browserUnavailableReason(env) !== null;
      await attached(codexBin, headless ? ['login', '--device-auth'] : ['login'], childEnv, policy.timeouts.login);
    }
  }

  // OpenRouter is pay-as-you-go: a key found on the machine is used only after the person says so.
  if (v === 'openrouter' && ready(state) && interactive && !opts.vendor) {
    if (!(await deps.confirm!('Use the OpenRouter key found on this machine? It is pay-as-you-go (billed per use).', false))) {
      return { ok: false, states, reason: 'declined-paid' };
    }
  }
  if (!ready(state)) {
    const stopped = await signIn();
    if (stopped) return stopped;
  }

  // 3) the model: OpenRouter always asks (price shown, never chosen for the person) · GLM asks when its plan has several.
  const models: BrainModels = { ...opts };
  if (v === 'openrouter') {
    const preset = deps.preset?.openrouterModel?.replace(/^openrouter\//, '');
    if (preset) models.openrouterModel = preset;
    else if (!interactive || !deps.ask) {
      print('OpenRouter needs a model: set `openrouter.model` in the answers file (e.g. "qwen/qwen3.8-coder"), or run `elanous onboarding sign-in openrouter` in a terminal to pick one.');
      return { ok: false, states, reason: 'no-model' };
    } else {
      let list: LiveModel[] = [];
      try { list = await (deps.fetchModels ?? (() => fetchOpenRouterModels({ url: policy.openrouter.modelsUrl, timeoutMs: policy.timeouts.status })))(); }
      catch (error) { print(`Could not read OpenRouter's model list (${(error as Error)?.message ?? String(error)}).`); }
      if (!list.length) { print(`${fixLine('openrouter')}`); return { ok: false, states, reason: 'no-model-list' }; }
      print('Pick the OpenRouter model Elanous should use (prices are per 1M tokens, billed by OpenRouter):');
      const picked = await pickLiveModel(list, policy.openrouter.recommended, { ask: deps.ask, print }, policy.openrouter.listMax);
      if (!picked) { print('No model picked — nothing saved.'); return { ok: false, states, reason: 'no-model' }; }
      models.openrouterModel = picked.id;
    }
  }
  if (v === 'glm') {
    const preset = deps.preset?.glmModel;
    if (preset && policy.glm.models.includes(preset)) models.glmModel = preset;
    else if (interactive && deps.ask && policy.glm.models.length > 1) {
      for (;;) {
        policy.glm.models.forEach((m, i) => print(`  ${i + 1}  ${m}`));
        const answer = (await deps.ask(`GLM model (1-${policy.glm.models.length}): `)).trim();
        const n = Number(answer);
        if (Number.isInteger(n) && n >= 1 && n <= policy.glm.models.length) { models.glmModel = policy.glm.models[n - 1]; break; }
      }
    } else models.glmModel = policy.glm.models[0];
  }

  // 4) one real tiny turn, then save.
  const brain = brainFor(vendor, models);
  print(`Checking ${PRODUCT[vendor]} with one short message…`);
  let verified = await (deps.verify ?? defaultVerify)(brain, policy.timeouts.verify);
  debug.log('onboarding.sign-in', 'verified', { vendor, model: brain.model, ok: verified.ok, error: verified.error ?? null });
  // A login the status check believed in can still be refused (expired · another account): sign in once more, then retry once.
  if (!verified.ok && interactive && await deps.confirm!(`${PRODUCT[vendor]} did not answer (${verified.error ?? 'no answer'}). Sign in again now?`)) {
    const stopped = await signIn();
    if (stopped) return stopped;
    verified = await (deps.verify ?? defaultVerify)(brain, policy.timeouts.verify);
    debug.log('onboarding.sign-in', 'verified', { vendor, model: brain.model, ok: verified.ok, error: verified.error ?? null, retry: true });
  }
  if (!verified.ok) {
    print(`✘ ${PRODUCT[vendor]} did not answer (${verified.error ?? 'no answer'}). ${fixLine(vendor)}`);
    return { ok: false, brain, states, reason: 'verify-failed' };
  }
  await (deps.save ?? defaultSave)(brain);
  print(`✓ Your ${PRODUCT[vendor]} is Elanous's brain (${brain.model}). Start with: elanous`);
  if (vendor === 'codex') {
    const codexBin = binary('codex');
    if (codexBin) {
      const cli = await (deps.codexCliStatus ?? ((b) => defaultCodexCliStatus(b, policy.timeouts.status, env, platform)))(codexBin);
      print(cli === 'chatgpt' ? '✓ The `codex` command is signed in with ChatGPT too.' : 'The `codex` command is not signed in — run `codex login`.');
    }
  }
  return { ok: true, brain, states };
}

/** chatgpt · claude · google · grok · glm · openrouter (and the obvious aliases). */
export function parseVendorName(name: string | undefined): SubscriptionVendor | null | undefined {
  if (!name) return undefined;
  const n = name.trim().toLowerCase();
  if (['chatgpt', 'codex', 'openai-codex', 'openai'].includes(n)) return 'codex';
  if (['claude', 'anthropic', 'claude-code'].includes(n)) return 'claude';
  if (['google', 'gemini', 'agy', 'antigravity'].includes(n)) return 'agy';
  if (['grok', 'supergrok', 'xai', 'x'].includes(n)) return 'grok';
  if (['glm', 'zai', 'z.ai'].includes(n)) return 'glm';
  if (['openrouter'].includes(n)) return 'openrouter';
  return null;
}
