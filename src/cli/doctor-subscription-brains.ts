// ACP-PARITY-DOCTOR (내부 문서 `ACP-PARITY` row 45) — `elanous doctor` shows whether a Claude or
// Antigravity subscription can be this machine's brain (`--model claude:…` / `agy:…`), without a model call:
// installed? signed in? a plan or an API key? how much of the subscription window is left?
// Sources are the vendor CLIs' own status commands: `claude auth status --json` (sign-in + method) and
// `claude -p /usage` · `agy -p /usage` (windows; agy keeps its login inside the CLI, so a readable
// `/usage` is the sign-in evidence).
// SUB-ONBOARDING-ZERO-FRICTION: rows in the 대표 subscription priority (codex → claude → agy); Claude counts as installed with the
// Claude Code binary bundled in elanous (no separate `claude` install); every not-ready row names `elanous login <service>`.
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { ACP_LLM_BACKENDS, SUBSCRIPTION_BRAIN_REF, type AcpLlmBackendId, type SubscriptionWindow } from '../llm/acp-llm/backends.js';
import { claudeStatusPlan, detectVendor, findOnPath, installedOnPath, isWsl, loadSubscriptionSignInPolicy, vendorBinary } from '../onboarding/subscription-sign-in.js';

type BrainCli = AcpLlmBackendId | 'codex' | 'grok' | 'glm' | 'openrouter';

export interface AgyInstructorGrant {
  configured: boolean;
  keyPresent: boolean;
  source: 'env:GEMINI_API_KEY' | 'none';
  ignoredSources: ('env:GOOGLE_API_KEY')[];
}

export interface SubscriptionBrain {
  cli: BrainCli;
  product: string;
  installed: boolean;
  /** agy: whether the CLI is on PATH (false when found only in ~/.local/bin). */
  onPath?: boolean;
  /** agy: whether the Windows native Antigravity app (%LOCALAPPDATA%\Programs\Antigravity) is present (null = unconfirmed). */
  nativeAppInstalled?: boolean | null;
  /** agy: instructor grant detection (presence/source only — never secret values). */
  instructorGrant?: AgyInstructorGrant;
  /** Detected CLI version when available. */
  version?: string;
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
  onPath?: (cli: AcpLlmBackendId) => boolean;
  nativeAppInstalled?: (cli: AcpLlmBackendId) => boolean | null | undefined;
  instructorGrant?: () => AgyInstructorGrant | undefined;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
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

function windowsPathCandidates(localAppData: string): string[] {
  const candidates = [localAppData];
  const drive = localAppData.match(/^([A-Za-z]):[\\/](.*)$/);
  if (drive) {
    const rest = drive[2]!.replace(/\\/g, '/');
    candidates.push(`/mnt/${drive[1]!.toLowerCase()}/${rest}`);
  }
  return candidates;
}

export function windowsAntigravityAppInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  const localAppData = env.LOCALAPPDATA?.trim();
  if (!localAppData) return false;
  return windowsPathCandidates(localAppData).some((root) =>
    existsSync(join(root, 'Programs', 'Antigravity'))
    || existsSync(join(root, 'Programs', 'Antigravity', 'Antigravity.exe')),
  );
}

/** Detect the Antigravity instructor grant without reading, storing, or logging any secret value. */
export function detectAgyInstructorGrant(env: NodeJS.ProcessEnv = process.env): AgyInstructorGrant | undefined {
  const home = env.HOME?.trim() || homedir();
  const settingsPath = join(home, '.gemini', 'antigravity-cli', 'settings.json');
  let configured = false;
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
    configured = parsed?.modelProvider === 'gemini';
  } catch { /* absent or unreadable */ }
  const keyPresent = Boolean(env.GEMINI_API_KEY?.trim());
  const ignoredSources: ('env:GOOGLE_API_KEY')[] = env.GOOGLE_API_KEY?.trim() ? ['env:GOOGLE_API_KEY'] : [];
  if (!configured && !keyPresent && ignoredSources.length === 0) return undefined;
  return {
    configured,
    keyPresent,
    source: keyPresent ? 'env:GEMINI_API_KEY' : 'none',
    ignoredSources,
  };
}

function isExecutableFile(path: string): boolean {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
}

function resolveCliBinary(cli: AcpLlmBackendId, env: NodeJS.ProcessEnv, isolatedEnv: boolean): string | null {
  if (!isolatedEnv) return vendorBinary(cli, env);
  const onPath = findOnPath(cli, env);
  if (onPath) return onPath;
  const home = env.HOME?.trim();
  if (home) {
    const localBin = join(home, '.local', 'bin', cli);
    if (isExecutableFile(localBin)) return localBin;
  }
  return null;
}

function defaultRun(name: string, args: readonly string[], sourceEnv: NodeJS.ProcessEnv = process.env, isolatedEnv = false): Promise<string> {
  // `claude` may be the binary bundled with elanous; `agy` may sit in ~/.local/bin off PATH.
  const command = name === 'claude' || name === 'agy' ? resolveCliBinary(name, sourceEnv, isolatedEnv) ?? name : name;
  const env = { ...sourceEnv };
  // The subscription view: a billing key in the env would make the CLI report API billing instead.
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) delete env[key];
  const isAgyUsage = name === 'agy' && args.includes('/usage');
  const timeoutMs = loadSubscriptionSignInPolicy().timeouts.status;
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    let child;
    try {
      // Close stdin immediately so unauthenticated `agy -p /usage` cannot hang waiting for a pasted OAuth code.
      child = spawn(command, [...args], { env, cwd: tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(error);
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      finish(() => {
        const combined = [stdout, stderr].filter(Boolean).join('\n');
        if (isAgyUsage && looksUnauthenticatedAgyOutput(combined)) resolve(combined);
        else if (stdout) resolve(stdout);
        else reject(new Error(`${name} timed out after ${timeoutMs}ms`));
      });
    }, timeoutMs);
    const onChunk = (target: 'stdout' | 'stderr', chunk: Buffer | string) => {
      const text = String(chunk);
      if (target === 'stdout' && stdout.length < (1 << 20)) stdout += text;
      if (target === 'stderr' && stderr.length < (1 << 20)) stderr += text;
      const combined = [stdout, stderr].filter(Boolean).join('\n');
      if (isAgyUsage && looksUnauthenticatedAgyOutput(combined)) {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        finish(() => resolve(combined));
      }
    };
    child.stdout?.on('data', (d) => onChunk('stdout', d));
    child.stderr?.on('data', (d) => onChunk('stderr', d));
    child.once('error', (error) => finish(() => reject(error)));
    child.once('close', (code) => {
      finish(() => {
        const combined = [stdout, stderr].filter(Boolean).join('\n');
        if (isAgyUsage && looksUnauthenticatedAgyOutput(combined)) resolve(combined);
        else if (stdout) resolve(stdout);
        else if (code !== 0) reject(new Error(`${name} exited with code ${code ?? 'null'}`));
        else resolve(stdout);
      });
    });
  });
}

function defaultInstalled(cli: AcpLlmBackendId, env: NodeJS.ProcessEnv = process.env, isolatedEnv = false): boolean {
  // The vendor CLI itself (`claude` — the person's own or the one bundled with elanous · `agy`), not the ACP adapter.
  return resolveCliBinary(cli, env, isolatedEnv) !== null || installedOnPath(cli, env);
}

function defaultOnPath(cli: AcpLlmBackendId, env: NodeJS.ProcessEnv = process.env): boolean {
  return installedOnPath(cli, env);
}

function defaultNativeAppInstalled(cli: AcpLlmBackendId, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean | null | undefined {
  if (cli !== 'agy') return undefined;
  const wsl = isWsl(env);
  if (platform !== 'win32' && !env.LOCALAPPDATA?.trim() && !wsl) return undefined;
  if (!env.LOCALAPPDATA?.trim()) return null;
  return windowsAntigravityAppInstalled(env);
}

function parseCliVersion(raw: string): string | undefined {
  const match = raw.trim().match(/\b\d+\.\d+\.\d+(?:-[\w.]+)?\b/);
  return match?.[0];
}

function looksUnauthenticatedAgyOutput(raw: string): boolean {
  return /accounts\.google\.com\/o\/oauth2|sign in|not signed in|oauth|paste.*code/i.test(raw);
}

async function defaultCodexSignedIn(): Promise<boolean> {
  try { return (await import('../llm.js')).codexOAuthAvailable(); } catch { return false; }
}

type FullDeps = {
  installed: (cli: AcpLlmBackendId) => boolean;
  onPath: (cli: AcpLlmBackendId) => boolean | undefined;
  nativeAppInstalled: (cli: AcpLlmBackendId) => boolean | null | undefined;
  instructorGrant: () => AgyInstructorGrant | undefined;
  run: (command: string, args: readonly string[]) => Promise<string>;
  now: () => Date;
  codexSignedIn: () => boolean | Promise<boolean>;
  grokSignedIn: () => boolean | Promise<boolean>;
  keyPresent: (vendor: 'glm' | 'openrouter') => boolean | Promise<boolean>;
};

async function probeOne(cli: AcpLlmBackendId, deps: FullDeps): Promise<SubscriptionBrain> {
  const profile = ACP_LLM_BACKENDS[cli];
  const base = { cli, product: profile.product, ref: BRAIN_REF[cli] };
  const cliInstalled = deps.installed(cli);
  const nativeAppInstalled = deps.nativeAppInstalled(cli);
  const instructorGrant = cli === 'agy' ? deps.instructorGrant() : undefined;
  if (!cliInstalled) {
    return {
      ...base,
      installed: false,
      ...(nativeAppInstalled !== undefined ? { nativeAppInstalled } : {}),
      ...(instructorGrant !== undefined ? { instructorGrant } : {}),
      signedIn: null,
      plan: null,
      windows: [],
    };
  }
  const onPath = deps.onPath(cli);
  let signedIn: boolean | null = null;
  let plan: SubscriptionBrain['plan'] = null;
  let version: string | undefined;
  if (cli === 'claude') {
    try {
      const status = JSON.parse(await deps.run('claude', ['auth', 'status', '--json'])) as Record<string, unknown>;
      if (typeof status.loggedIn === 'boolean') signedIn = status.loggedIn;
      if (signedIn) plan = claudeStatusPlan(status);
    } catch { /* unknown */ }
  }
  if (cli === 'agy') {
    try {
      version = parseCliVersion(await deps.run('agy', ['--version']));
    } catch { /* optional */ }
  }
  let windows: SubscriptionWindow[] = [];
  if (signedIn !== false && plan !== 'api_key') {
    try {
      const rawUsage = await deps.run(profile.usage.command, profile.usage.args);
      windows = profile.usage.parse(rawUsage, deps.now());
      if (cli === 'agy') {
        if (windows.length > 0) signedIn = true;
        else if (looksUnauthenticatedAgyOutput(rawUsage)) signedIn = false;
      }
    } catch { /* no windows */ }
  }
  return {
    ...base,
    installed: true,
    ...(onPath !== undefined ? { onPath } : {}),
    ...(nativeAppInstalled !== undefined ? { nativeAppInstalled } : {}),
    ...(instructorGrant !== undefined ? { instructorGrant } : {}),
    ...(version ? { version } : {}),
    signedIn,
    plan,
    windows,
  };
}

export async function probeSubscriptionBrains(deps: SubscriptionBrainDeps = {}): Promise<SubscriptionBrain[]> {
  const env = deps.env ?? process.env;
  const isolatedEnv = deps.env !== undefined;
  const platform = deps.platform ?? process.platform;
  const full: FullDeps = {
    installed: deps.installed ?? ((cli) => defaultInstalled(cli, env, isolatedEnv)),
    onPath: deps.onPath ?? ((cli) => (deps.installed ? undefined : defaultOnPath(cli, env))),
    nativeAppInstalled: deps.nativeAppInstalled ?? ((cli) => defaultNativeAppInstalled(cli, env, platform)),
    instructorGrant: deps.instructorGrant ?? (() => (deps.installed && !deps.env ? undefined : detectAgyInstructorGrant(env))),
    run: deps.run ?? ((command, args) => defaultRun(command, args, env, isolatedEnv)),
    now: deps.now ?? (() => new Date()),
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
  return ['Subscription brains (no API key):', ...brains.flatMap((b) => {
    if (b.cli === 'codex') return [b.signedIn ? '  codex · ready (subscription) · use: elanous --provider openai-codex' : `  codex · not signed in — optional: ${login.codex}`];
    if (b.cli === 'grok') return [b.signedIn ? '  grok · ready (subscription) · use: elanous --provider grok' : `  grok · not signed in — optional: ${login.grok}`];
    if (b.cli === 'glm') return [b.signedIn ? '  glm · ready (GLM Coding Plan key) · use: elanous --provider glm' : `  glm · no key — optional: ${login.glm}`];
    if (b.cli === 'openrouter') return [b.signedIn ? '  openrouter · key found (pay-as-you-go, billed per use) · to use it: `elanous login openrouter` and pick a model' : `  openrouter · no key — optional: ${login.openrouter}`];
    const lines: string[] = [];
    const ver = b.cli === 'agy' && b.version ? ` (v${b.version})` : '';
    const pathNote = b.cli === 'agy' && b.onPath === false ? ' · off PATH (add ~/.local/bin to PATH: export PATH="$HOME/.local/bin:$PATH")' : '';
    if (!b.installed) {
      lines.push(`  ${b.cli} · not installed — optional: ${login[b.cli]} (installs it)`);
    } else if (b.plan === 'api_key') {
      lines.push(`  ${b.cli} · signed in with an API key, not a Claude subscription — ${login[b.cli]} to use your plan`);
    } else if (b.signedIn === false) {
      if (b.cli === 'agy') {
        lines.push(`  agy${ver} · not signed in${pathNote} — sign in with a personal Google account — Workspace (school/company domain) accounts are not eligible · in WSL paste the code from the URL · ${login.agy} · instructor grant: ~/.gemini/antigravity-cli/settings.json modelProvider=gemini + GEMINI_API_KEY (GOOGLE_API_KEY and .env are ignored)`);
      } else {
        lines.push(`  ${b.cli} · not signed in — ${login[b.cli]}`);
      }
    } else if (b.cli === 'claude' && b.signedIn === true && b.plan === null) {
      lines.push(`  claude · signed in, plan not confirmed — ${login.claude} to use your Pro/Max plan`);
    } else {
      const quota = b.windows.length ? ` · ${b.windows.map(windowText).join(' · ')}` : '';
      if (b.signedIn === null) lines.push(`  ${b.cli}${ver} · installed${pathNote} · sign-in not confirmed — if a turn fails, ${login[b.cli]}${quota}`);
      else lines.push(`  ${b.cli}${ver} · ready (subscription)${pathNote}${quota} · use: elanous --model ${b.ref}`);
    }
    if (b.cli === 'agy' && b.nativeAppInstalled !== undefined) {
      lines.push(
        b.nativeAppInstalled === true
          ? '  agy (native app) · installed (%LOCALAPPDATA%\\Programs\\Antigravity)'
          : b.nativeAppInstalled === null
            ? '  agy (native app) · not confirmed (LOCALAPPDATA not set)'
            : '  agy (native app) · not installed (%LOCALAPPDATA%\\Programs\\Antigravity)',
      );
    }
    if (b.cli === 'agy' && b.instructorGrant) {
      const g = b.instructorGrant;
      const parts = [
        g.configured ? 'settings.json modelProvider=gemini' : 'settings.json modelProvider!=gemini',
        g.keyPresent ? `key present (${g.source})` : 'key missing (GEMINI_API_KEY)',
        ...(g.ignoredSources.length ? [`ignored: ${g.ignoredSources.join(', ')}`] : []),
      ];
      lines.push(`  agy (instructor grant) · ${parts.join(' · ')}`);
    }
    return lines;
  })];
}
