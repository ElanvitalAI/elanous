// SUB-ONBOARDING-ZERO-FRICTION (12-03 17:0x) — a person with only one subscription (Claude · ChatGPT · Google) gets a verified brain
// from `elanous onboarding sign-in`, with no API key. Three personas run against fake vendor CLIs (shell scripts on a private PATH that
// keep their «login» in a state file, the way the real CLIs keep theirs); the official installer is a fake script too.
// Expectations are literals, not product constants.
import { GLM_MODEL } from '../src/kit/resource-facts/glm-model.js';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claudeStatusPlan, defaultAttached, findOnPath, ready, isWsl, loadSubscriptionSignInPolicy, runSubscriptionSignIn, wslBrowserCommand,
  type Brain, type SignInDeps, type SubscriptionSignInPolicy,
} from '../src/onboarding/subscription-sign-in';
import { formatNodeLts, latestLtsFromIndex, nodeInstallCommand, nodeInstallResultLine } from '../src/cli/doctor-node-lts';
import { acpSubscriptionBrain, configuredFirstRunProvider, ensureConfigWritten, runFirstRun } from '../src/onboarding/first-run';
import { CodexDeviceCodeExpiredError, isCodexDeviceCodeExpired, withNewCodeOnExpiry } from '../src/oauth/codex-login-assist';
import { pollDeviceCode } from '../src/oauth/codex';
import { FIRST_RUN_PROVIDER_SETUP_MENU_CHOICES, runFirstRunProviderSetup } from '../src/cli/setup-keys';
import { nexusDaemonLiveHint } from '../src/cli/nexus-daemon-hint';
import { nonInteractiveSubscriptionCheck, signInAnswers } from '../src/onboarding/subscription-sign-in-cli';
import { liveModelsFromWire, modelLine, searchModels } from '../src/onboarding/openrouter-live-picker';
import { decideProviderForConfig } from '../src/llm';
import { resolveUsableLlm } from '../src/llm/usable-llm';
import type { DetectedProvider } from '../src/llm/provider-detect';
import type { UserConfig } from '../src/user-config/types';

const REFS = { claude: 'claude:sonnet', agy: 'agy:gemini-4-hydrogen-high' } as const;
const CODEX_MODEL = 'gpt-test-codex';

let dir: string;
let bin: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sub-onboarding-'));
  bin = join(dir, 'bin');
  mkdirSync(bin);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function script(name: string, body: string): void {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

/** Fake Claude Code: `auth status --json` reads the login file · `auth login --claudeai` writes a Max plan login. */
function fakeClaude(initial: string | null): void {
  if (initial) writeFileSync(join(dir, 'claude-login.json'), initial);
  script('claude', [
    `S="${dir}/claude-login.json"`,
    'if [ "$1 $2" = "auth status" ]; then if [ -f "$S" ]; then cat "$S"; else echo \'{"loggedIn":false}\'; fi; exit 0; fi',
    `if [ "$1 $2 $3" = "auth login --claudeai" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}' > "$S"; echo "$BROWSER" > "${dir}/claude-browser"; exit 0; fi`,
    'exit 3',
  ].join('\n'));
}

/** Fake Antigravity: `-p /usage` answers only after a sign-in · bare `agy` = the interactive sign-in. */
const agyBody = () => [
  `S="${dir}/agy-login"`,
  'if [ "$1 $2" = "-p /usage" ]; then if [ -f "$S" ]; then printf \'Gemini Models\\tFive Hour Limit Remaining\\t100%%\\t2026-12-03T08:02:10Z\\n\'; exit 0; fi; echo "not signed in" >&2; exit 1; fi',
  'if [ $# -eq 0 ]; then touch "$S"; exit 0; fi',
  'exit 3',
].join('\n');

function deps(over: Partial<SignInDeps> & { codexIn?: boolean; grokIn?: boolean; keys?: Partial<Record<'glm' | 'openrouter', boolean>> } = {}) {
  const lines: string[] = [];
  const saved: Brain[] = [];
  const verified: string[] = [];
  const asked: string[] = [];
  let codexIn = over.codexIn ?? false;
  const keys: Partial<Record<'glm' | 'openrouter', boolean>> = { ...over.keys };
  const stored: Array<[string, string]> = [];
  // The fake CLIs live first on PATH; the system dirs only give them sh/cat/touch (no real vendor CLI is installed there).
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir };
  const basePolicy = loadSubscriptionSignInPolicy();
  const policy: SubscriptionSignInPolicy = {
    ...basePolicy,
    // The «official installer» here drops the fake agy into the private PATH.
    agy: {
      ...basePolicy.agy,
      install: `cat > ${bin}/agy <<'EOF'\n#!/bin/sh\n${agyBody()}\nEOF\nchmod +x ${bin}/agy`,
      platforms: ['linux-x64', 'darwin-arm64'],
    },
  };
  const d: SignInDeps = {
    env, policy, platform: 'linux', arch: 'x64', wsl: false,
    print: (l) => lines.push(l),
    confirm: async (q) => { asked.push(q); return true; },
    choose: async (_states, pre) => pre,
    // Only the fake CLIs count as installed (never the host's own claude / agy / grok / codex).
    binary: (v) => findOnPath(v, { PATH: bin }),
    codexSignedIn: () => codexIn,
    // The host's own Grok / GLM / OpenRouter logins must not leak into a persona.
    grokSignedIn: () => over.grokIn ?? false,
    keyPresent: (v) => keys[v] === true,
    storeKey: async (v, key) => { stored.push([v, key]); keys[v] = true; },
    codexSignIn: async () => { codexIn = true; return true; },
    verify: async (b) => { verified.push(b.model); return { ok: true }; },
    save: (b) => { saved.push(b); },
    ...over,
  };
  return { d, lines, saved, verified, asked, stored };
}

const run = (d: SignInDeps, vendor?: 'codex' | 'claude' | 'agy') => runSubscriptionSignIn({ ...(vendor ? { vendor } : {}), codexModel: CODEX_MODEL, refs: REFS }, d);

describe('policy', () => {
  test('the shipped YAML: codex → claude → agy → grok → glm → openrouter, timeouts, official installers, Node minimum', () => {
    const p = loadSubscriptionSignInPolicy();
    expect(p.order).toEqual(['codex', 'claude', 'agy', 'grok', 'glm', 'openrouter']);
    expect(p.grok).toEqual({ install: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash', loginArgs: ['login'], deviceLoginArgs: ['login', '--device-auth'] });
    expect(p.timeouts).toEqual({ status: 20000, install: 900000, login: 900000, verify: 120000 });
    expect(p.claude).toEqual({ install: 'curl -fsSL https://claude.ai/install.sh | bash', loginArgs: ['auth', 'login', '--claudeai'] });
    expect(p.agy.install).toBe('curl -fsSL https://antigravity.google/cli/install.sh | bash');
    expect(p.agy.platforms).toEqual(['darwin-arm64', 'darwin-x64', 'linux-x64']);
    expect(p.node).toEqual({ indexUrl: 'https://nodejs.org/dist/index.json', minimumMajor: 22 });
  });
});

describe('three personas, one browser sign-in each', () => {
  test('only Claude (installed, signed out) → Claude Code sign-in on the plan → claude:sonnet', async () => {
    fakeClaude(null);
    const { d, lines, saved, verified } = deps({ choose: async () => 'claude' });
    const r = await run(d);
    expect(r.ok).toBe(true);
    expect(saved).toEqual([{ vendor: 'claude', provider: 'auto', model: 'claude:sonnet' }]);
    expect(verified).toEqual(['claude:sonnet']);
    expect(lines.at(-1)).toBe("✓ Your Claude subscription (Claude Pro/Max) is Elanous's brain (claude:sonnet). Start with: elanous");
    expect(JSON.parse(readFileSync(join(dir, 'claude-login.json'), 'utf8')).authMethod).toBe('claude.ai');
  });

  test('only ChatGPT → elanous OAuth sign-in → openai-codex (the preselected first choice)', async () => {
    const { d, saved, lines } = deps();
    const r = await run(d);
    expect(r.ok).toBe(true);
    expect(saved).toEqual([{ vendor: 'codex', provider: 'openai-codex', model: 'gpt-test-codex' }]);
  });

  test('only Google → official installer (asked once) → Antigravity sign-in → agy brain', async () => {
    const { d, saved, asked, lines } = deps({ choose: async () => 'agy' });
    const r = await run(d);
    expect(r.ok).toBe(true);
    expect(asked).toEqual(['Install it now?']);
    expect(existsSync(join(dir, 'agy-login'))).toBe(true);
    expect(saved).toEqual([{ vendor: 'agy', provider: 'auto', model: 'agy:gemini-4-hydrogen-high' }]);
    expect(lines).toContain('Antigravity opens now: choose «Google OAuth», sign in with Google (on SSH: open the printed link and paste the code back),');
  });

  test('already signed in (non-interactive) → no prompt, the first ready one in priority order', async () => {
    fakeClaude('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro"}');
    script('agy', agyBody());
    writeFileSync(join(dir, 'agy-login'), '');
    const { d, saved, lines } = deps({ confirm: undefined, choose: undefined });
    expect((await run(d)).ok).toBe(true);
    expect(saved.map((b) => b.model)).toEqual(['claude:sonnet']);
    expect(lines).toContain('  Claude subscription (Claude Pro/Max): signed in (pro)');
    expect(lines).toContain('  Google AI subscription (Gemini via Antigravity): signed in');
    expect(lines).toContain('  OpenRouter (pay-as-you-go): no key yet');
  });
});

describe('frictions of 12-03', () => {
  test('Claude signed in to Anthropic Console (API billing) → named, switch asked once, plan sign-in, API key kept out of the child', async () => {
    fakeClaude('{"loggedIn":true,"authMethod":"api_key"}');
    const { d, asked, saved, lines } = deps({ env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, ANTHROPIC_API_KEY: 'sk-test' } });
    expect((await run(d, 'claude')).ok).toBe(true);
    expect(lines).toContain('Claude Code is signed in with an Anthropic Console account — that bills per use, not your Claude plan.');
    expect(asked).toEqual(['Switch to your Claude subscription account now?']);
    expect(saved.map((b) => b.model)).toEqual(['claude:sonnet']);
  });

  test('non-interactive with nothing signed in prints the exact next step and saves nothing', async () => {
    fakeClaude(null);
    const { d, saved, lines } = deps({ confirm: undefined, choose: undefined });
    const r = await run(d, 'claude');
    expect([r.ok, r.reason, saved.length]).toEqual([false, 'not-signed-in', 0]);
    expect(lines.at(-1)).toBe('Claude subscription (Claude Pro/Max): not signed in. Run `elanous login claude` and sign in with the Claude account that has your Pro/Max plan (not an Anthropic Console account). Check with `elanous doctor`.');
  });

  test('a brain that does not answer → one more sign-in offered, then the exact fix', async () => {
    fakeClaude('{"loggedIn":true,"authMethod":"claude.ai"}');
    const { d, saved, lines, asked } = deps({ verify: async () => ({ ok: false, error: 'timeout' }) });
    const r = await run(d, 'claude');
    expect([r.ok, r.reason, saved.length]).toEqual([false, 'verify-failed', 0]);
    expect(asked).toEqual(['Claude subscription (Claude Pro/Max) did not answer (timeout). Sign in again now?']);
    expect(lines.at(-1)).toBe('✘ Claude subscription (Claude Pro/Max) did not answer (timeout). Run `elanous login claude` and sign in with the Claude account that has your Pro/Max plan (not an Anthropic Console account). Check with `elanous doctor`.');
  });

  test('Antigravity on Linux ARM: no build → says so and names the other two', async () => {
    const { d, lines } = deps({ arch: 'arm64' });
    const r = await run(d, 'agy');
    expect(r.reason).toBe('unsupported');
    expect(lines.at(-1)).toBe('Antigravity has no build for linux-arm64. Use ChatGPT or Claude on this machine (`elanous onboarding sign-in chatgpt` / `claude`).');
  });

  test('WSL: the vendor sign-in gets a BROWSER that opens the Windows browser', async () => {
    fakeClaude(null);
    const { d, lines } = deps({ wsl: true });
    expect((await run(d, 'claude')).ok).toBe(true);
    expect(lines).toContain('  (WSL: the sign-in page opens in your Windows browser.)');
    const browser = readFileSync(join(dir, 'claude-browser'), 'utf8').trim();
    expect(readFileSync(browser, 'utf8')).toContain('powershell.exe -NoProfile -NonInteractive -Command "Start-Process');
    expect(isWsl({ WSL_DISTRO_NAME: 'Ubuntu' }, () => '')).toBe(true);
    expect(isWsl({}, () => 'Linux version 6.6.87.2-microsoft-standard-WSL2')).toBe(process.platform === 'linux');
    expect(wslBrowserCommand({ PATH: bin })).toContain('open-in-windows');
  });
});

describe('a saved subscription brain is a usable route everywhere', () => {
  const cfg = (llm: Record<string, unknown>) => ({ llm, onboarding: { completed: false } } as unknown as UserConfig);

  test('provider auto + claude:sonnet is the selected route (doctor · start · setup status read this)', () => {
    const mode = process.env.ELANOUS_LLM_MODE;
    process.env.ELANOUS_LLM_MODE = 'real';
    try {
    const decision = decideProviderForConfig(cfg({ provider: 'auto', model: 'claude:sonnet' }));
    expect([decision.provider, decision.model, decision.auth]).toEqual(['acp:claude', 'claude:sonnet', 'oauth']);
    expect(resolveUsableLlm({ config: cfg({ provider: 'auto', model: 'claude:sonnet' }) })).toEqual({
      usable: true, provider: 'acp:claude', via: 'login', why: 'LLM via login (acp:claude)',
    });
    } finally { if (mode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = mode; }
  });

  test('first run: a saved brain already chats; a detected Claude plan becomes the brain with no menu (codex first)', async () => {
    // A saved brain chats only while its CLI is here and signed in (review #42234).
    expect(await configuredFirstRunProvider(cfg({ provider: 'auto', model: 'agy:gemini-4-hydrogen-high' }), { acpBrainReady: async () => true })).toBe('auto');
    expect(await configuredFirstRunProvider(cfg({ provider: 'auto', model: 'agy:gemini-4-hydrogen-high' }), { acpBrainReady: async () => false })).toBeUndefined();
    const claude = { provider: 'claude-code', auth: 'agent-cli', source: 'claude-auth-status', available: true, rank: 50,
      agent: { cli: 'claude', loggedIn: true, method: 'claude.ai', via: 'x' } } as DetectedProvider;
    const agy = { provider: 'antigravity', auth: 'agent-cli', source: 'agy-install', available: true, rank: 60,
      agent: { cli: 'agy', loggedIn: null, via: 'install-dir' } } as DetectedProvider;
    expect(acpSubscriptionBrain([agy, claude])).toBe('claude:sonnet');
    // agy with an unknown login is not a brain; a confirmed one is (review #42234).
    expect(acpSubscriptionBrain([{ ...claude, agent: { ...claude.agent!, method: 'api_key' } }, agy])).toBeUndefined();
    expect(acpSubscriptionBrain([{ ...agy, agent: { cli: 'agy', loggedIn: true, via: 'x' } } as DetectedProvider])).toBe('agy:gemini-4-hydrogen-high');
    const saved: UserConfig[] = [];
    const lines: string[] = [];
    const verified: string[] = [];
    const r = await runFirstRun({ config: cfg({ provider: 'auto', apiKey: 'sk-kept-for-openai' }), path: join(dir, 'c.json'), detectProviders: async () => [claude],
      isTTY: false, locale: 'en', print: (l) => lines.push(l), saveConfig: (c) => saved.push(c),
      verifyBrain: async (ref) => { verified.push(ref); return true; } });
    expect(r).toEqual({ outcome: 'ready', provider: 'claude:sonnet', inputs: 0 });
    expect(verified).toEqual(['claude:sonnet']);
    // The brain is saved after the real turn; a key saved for another provider stays (review #42234).
    expect(saved.map((c) => [c.llm.provider, c.llm.model, c.llm.apiKey, c.onboarding.ready])).toEqual([['auto', 'claude:sonnet', 'sk-kept-for-openai', true]]);
    expect(lines).toEqual(['detected: claude-code subscription → claude:sonnet']);
    // No answer → nothing saved as ready.
    const none: UserConfig[] = [];
    const r2 = await runFirstRun({ config: cfg({ provider: 'auto' }), path: join(dir, 'c2.json'), detectProviders: async () => [claude],
      isTTY: false, locale: 'en', print: () => {}, saveConfig: (c) => none.push(c), verifyBrain: async () => false });
    expect(r2.outcome).toBe('needs-llm');
    expect(none.filter((c) => c.onboarding?.ready === true)).toEqual([]);
  });
});

describe('Node.js LTS in doctor', () => {
  test('the newest LTS is read from the official index; the install is the official one per OS', () => {
    const index = [{ version: 'v27.1.0', lts: false }, { version: 'v26.2.0', lts: 'Kestrel' }, { version: 'v24.9.0', lts: 'Krypton' }];
    expect(latestLtsFromIndex(index)).toEqual({ version: 'v26.2.0', major: 26, codename: 'Kestrel' });
    expect(nodeInstallCommand(26, 'linux', 'debian', false)).toBe('curl -fsSL https://deb.nodesource.com/setup_26.x | sudo -E bash - && sudo apt-get install -y nodejs');
    expect(nodeInstallCommand(26, 'linux', 'fedora', false)).toBe('curl -fsSL https://rpm.nodesource.com/setup_26.x | sudo bash - && sudo dnf install -y nodejs');
    expect(nodeInstallCommand(26, 'darwin', 'darwin', true)).toBe('brew install node');
    expect(nodeInstallCommand(26, 'darwin', 'darwin', false, 'v26.2.0')).toBe('curl -fsSLo /tmp/node.pkg https://nodejs.org/dist/v26.2.0/node-v26.2.0.pkg && sudo installer -pkg /tmp/node.pkg -target /');
    expect(formatNodeLts({ installed: 'v20.1.0', latestLts: { version: 'v26.2.0', major: 26, codename: 'Kestrel' }, minimumMajor: 22, outdated: true,
      install: 'brew install node' })).toEqual([
      'Node.js: v20.1.0 — older than the latest LTS v26.2.0 (Kestrel) · needed by some tools (installers, MCP servers) · install: brew install node  (or run `elanous doctor --fix`)',
    ]);
    expect(formatNodeLts({ installed: 'v26.2.0', latestLts: { version: 'v26.2.0', major: 26, codename: 'Kestrel' }, minimumMajor: 22, outdated: false, install: null }))
      .toEqual(['Node.js: v26.2.0 · up to date (latest LTS v26.2.0 (Kestrel))']);
  });
});

// ── Windows 11 + WSL recording (12-03): four frictions ─────────────────────────
describe('Windows recording: Codex code expiry · config written · Claude in the first menu · WSL browser', () => {
  test('an expired Codex code offers a new code instead of ending signed out', async () => {
    expect(isCodexDeviceCodeExpired(new Error('codex login timed out after 900s — user did not complete sign-in'))).toBe(true);
    expect(isCodexDeviceCodeExpired(new Error('codex deviceauth poll failed: status=400 error=expired_token'))).toBe(true);
    expect(isCodexDeviceCodeExpired(new Error('codex deviceauth poll failed: status=500 error=n/a'))).toBe(false);
    let tries = 0;
    const asked: string[] = [];
    const printed: string[] = [];
    const ok = await withNewCodeOnExpiry(async () => {
      tries += 1;
      if (tries === 1) throw new CodexDeviceCodeExpiredError('codex login timed out after 900s — user did not complete sign-in');
      return 'signed-in';
    }, async (q) => { asked.push(q); return ''; }, (l) => printed.push(l));
    expect([ok, tries]).toEqual(['signed-in', 2]);
    expect(asked).toEqual(['Get a new code? (Y/n): ']);
    expect(printed).toEqual(['The sign-in code expired before the sign-in finished.']);
    await expect(withNewCodeOnExpiry(async () => { throw new CodexDeviceCodeExpiredError('x expired_token'); }, async () => 'n', () => {}))
      .rejects.toThrow('x expired_token');
  });

  test('the server saying expired_token is a typed expiry', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ error: 'expired_token' }), { status: 400 })) as unknown as typeof fetch;
    await expect(pollDeviceCode('d1', 'CODE-1', { fetchImpl })).rejects.toMatchObject({ name: 'CodexDeviceCodeExpiredError' });
  });

  test('first-run menu: ChatGPT · Claude · Google first; an expired code re-asks; on WSL the Windows browser opens', async () => {
    // (No codex CLI here: Elanous's own device flow.)
    expect(FIRST_RUN_PROVIDER_SETUP_MENU_CHOICES).toBe('1 ChatGPT Plus/Pro (Codex) · 2 Claude Pro/Max · 3 Google AI Pro/Ultra (Gemini) · 4 SuperGrok / X Premium+ (Grok) · 5 Z.ai GLM Coding Plan · 6 OpenRouter (pay-as-you-go key) · 7 Another API key · Enter to skip');
    const answers = ['1', ''];
    const printed: string[] = [];
    const opened: string[] = [];
    let logins = 0;
    const result = await runFirstRunProviderSetup({ ask: async () => answers.shift() ?? '', print: (l) => printed.push(l) }, {
      config: { llm: { provider: 'auto' } } as unknown as UserConfig,
      isHeadless: () => true,
      isWsl: () => true,
      codexCli: () => null,
      openInWindowsBrowser: (url) => { opened.push(url); return true; },
      loginWithCodex: (async (o: { onProgress?: (e: { type: string; loginUrl?: string; userCode?: string }) => void }) => {
        logins += 1;
        o.onProgress?.({ type: 'user_code', loginUrl: 'https://auth.example.test/codex/device', userCode: 'ABCD-1234' });
        if (logins === 1) throw new CodexDeviceCodeExpiredError('codex login timed out after 900s — user did not complete sign-in');
        return {} as never;
      }) as never,
    });
    expect(result).toBe('openai-codex');
    expect(logins).toBe(2);
    expect(opened).toEqual(['https://auth.example.test/codex/device', 'https://auth.example.test/codex/device']);
    expect(printed).toContain('Opened the sign-in page in your Windows browser — enter the code shown here.');
    expect(printed).toContain('The sign-in code expired before the sign-in finished.');
    expect(printed.at(-1)).toBe('Codex login complete');
  });

  test('first-run menu 2 = Claude subscription → first run saves the verified brain, no API-key prompt', async () => {
    const setup = await runFirstRunProviderSetup({ ask: async () => '2', print: () => {} }, {
      config: { llm: { provider: 'auto' } } as unknown as UserConfig,
      loginWithCodex: (async () => { throw new Error('not this path'); }) as never,
      subscriptionSignIn: async (opts, d) => {
        expect(opts.vendor).toBe('claude');
        await d!.save!({ vendor: 'claude', provider: 'auto', model: 'claude:sonnet' });
        return { ok: true, states: [] };
      },
    });
    expect(setup).toEqual({ provider: 'auto', model: 'claude:sonnet', solar: false, signedIn: true });
    const saved: UserConfig[] = [];
    const r = await runFirstRun({
      config: { llm: { provider: 'auto' }, onboarding: { completed: false } } as unknown as UserConfig,
      path: join(dir, 'c.json'), isTTY: true, locale: 'en', detectProviders: async () => [], print: () => {},
      setupWhenNoProvider: async () => setup, saveConfig: (c) => saved.push(c),
      promptSecret: async () => { throw new Error('no API-key prompt on a subscription brain'); },
    });
    expect(r).toEqual({ outcome: 'ready', provider: 'auto', inputs: 1 });
    expect(saved.at(-1)!.llm).toMatchObject({ provider: 'auto', model: 'claude:sonnet' });
    expect(saved.at(-1)!.onboarding.ready).toBe(true);
  });

  test('first run writes the config file itself (the chat screen\'s next turn no longer says «No config yet»)', async () => {
    const cfg = { llm: { provider: 'auto' } } as unknown as UserConfig;
    const writes: string[] = [];
    expect(ensureConfigWritten(cfg, join(dir, 'missing.json'), { save: (_c, p) => writes.push(p) })).toBe(true);
    expect(writes).toEqual([join(dir, 'missing.json')]);
    writeFileSync(join(dir, 'present.json'), '{}');
    expect(ensureConfigWritten(cfg, join(dir, 'present.json'), { save: (_c, p) => writes.push(p) })).toBe(false);
    expect(writes.length).toBe(1);
  });

  test('the first line a new user sees has no internal words', async () => {
    expect(nexusDaemonLiveHint()).toBe('[elanous] Elanous is also running in the background — open the web app with `elanous nexus pwa show`');
  });
});

// ── 12-03 18:0x–18:2x: Grok · GLM · OpenRouter · «nothing found» ─────────────────
const MODELS = [
  { id: 'qwen/qwen3.8-flash', name: 'Qwen3.8 Flash', inPerM: 0.1, outPerM: 0.4, context: 262144 },
  { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', inPerM: 0.2, outPerM: 0.8, context: 131072 },
  { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5', inPerM: 3, outPerM: 15, context: 1000000 },
];

describe('six ways in: grok · glm · openrouter personas and «nothing found»', () => {
  test('only Grok → official installer (asked once) → grok login → native grok brain, XAI_API_KEY never in the sign-in', async () => {
    let grokIn = false;
    const { d, saved, asked, lines } = deps({
      choose: async () => 'grok',
      grokSignedIn: () => grokIn,
      capture: async (_command, args) => { expect(args).toEqual(['--version']); return { status: 0, stdout: 'grok 1.0.112' }; },
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, XAI_API_KEY: 'xai-paid-key' },
      policy: { ...loadSubscriptionSignInPolicy(), grok: { install: `printf '#!/bin/sh\\necho "$XAI_API_KEY" > ${dir}/grok-env; exit 0\\n' > ${bin}/grok; chmod +x ${bin}/grok`, loginArgs: ['login'], deviceLoginArgs: ['login', '--device-auth'] } },
      attached: async (command, args, env, timeout) => {
        const code = await defaultAttached(command, args, env, timeout);
        if (command.endsWith('/grok')) grokIn = true;
        return code;
      },
    });
    const r = await runSubscriptionSignIn({ codexModel: CODEX_MODEL, refs: REFS, grokModel: 'grok-test' }, d);
    expect(r.ok).toBe(true);
    expect(asked).toEqual(['Install it now?']);
    expect(saved).toEqual([{ vendor: 'grok', provider: 'grok', model: 'grok-test' }]);
    expect(readFileSync(join(dir, 'grok-env'), 'utf8').trim()).toBe('');
    expect(lines.some((l) => l.startsWith('Signing in to Grok with your X account (SuperGrok / X Premium+)'))).toBe(true);
  });

  test('only GLM → paste the plan key (hidden, stored, never printed) → model picked → glm brain', async () => {
    const asks = ['2'];
    const { d, saved, stored, lines } = deps({ choose: async () => 'glm', askSecret: async () => 'zai-plan-key-123', ask: async () => asks.shift() ?? '' });
    const r = await runSubscriptionSignIn({ codexModel: CODEX_MODEL, refs: REFS }, d);
    expect(r.ok).toBe(true);
    expect(stored).toEqual([['glm', 'zai-plan-key-123']]);
    expect(saved).toEqual([{ vendor: 'glm', provider: 'glm', model: 'glm-5.3-flash' }]);
    expect(lines).toContain('Get your GLM Coding Plan key at https://z.ai/manage-apikey/apikey-list');
    expect(lines.join('\n')).not.toContain('zai-plan-key-123');
  });

  test('only OpenRouter → key → live list with prices → search → pick → openrouter brain; Enter never picks', async () => {
    const asks = ['', 'deepseek', '1'];
    const { d, saved, stored, lines } = deps({
      choose: async () => 'openrouter', askSecret: async () => 'sk-or-test', ask: async () => asks.shift() ?? 'q',
      fetchModels: async () => MODELS,
    });
    const r = await runSubscriptionSignIn({ codexModel: CODEX_MODEL, refs: REFS }, d);
    expect(r.ok).toBe(true);
    expect(stored).toEqual([['openrouter', 'sk-or-test']]);
    expect(saved).toEqual([{ vendor: 'openrouter', provider: 'openrouter', model: 'openrouter/deepseek/deepseek-v4.1-flash' }]);
    expect(lines).toContain('Recommended (good value for coding):');
    expect(lines).toContain('  2  qwen/qwen3.8-flash — $0.10 in / $0.40 out per 1M tokens · 262K context');
    expect(lines).toContain('Pick a model — nothing is chosen for you (OpenRouter bills per use).');
    expect(lines).toContain('Matches for «deepseek» (1):');
  });

  test('OpenRouter without a person needs openrouter.model from the answers file — never a silent paid pick', async () => {
    const none = deps({ confirm: undefined, choose: undefined, keys: { openrouter: true } });
    const r = await runSubscriptionSignIn({ vendor: 'openrouter', codexModel: CODEX_MODEL, refs: REFS }, none.d);
    expect([r.ok, r.reason, none.saved.length]).toEqual([false, 'no-model', 0]);
    const preset = deps({ confirm: undefined, choose: undefined, keys: { openrouter: true }, preset: { openrouterModel: 'openrouter/qwen/qwen3.8-flash' } });
    expect((await runSubscriptionSignIn({ vendor: 'openrouter', codexModel: CODEX_MODEL, refs: REFS }, preset.d)).ok).toBe(true);
    expect(preset.saved.map((b) => b.model)).toEqual(['openrouter/qwen/qwen3.8-flash']);
    // Found on the machine but not asked for: OpenRouter is never the automatic pick.
    const found = deps({ confirm: undefined, choose: undefined, keys: { openrouter: true } });
    expect((await runSubscriptionSignIn({ codexModel: CODEX_MODEL, refs: REFS }, found.d)).reason).toBe('none-signed-in');
  });

  test('nothing found → «which of these do you have?» · none → cheapest plans with links, API key only as the last explicit yes', async () => {
    const check: string[] = [];
    const { d, lines, asked, saved } = deps({
      choose: async (states, _pre, nothingFound) => { check.push(String(nothingFound)); return 'none'; },
      confirm: async (q, defaultYes) => { asked.push(`${q} [default ${defaultYes === false ? 'no' : 'yes'}]`); return false; },
    });
    const r = await runSubscriptionSignIn({ codexModel: CODEX_MODEL, refs: REFS }, d);
    expect([r.ok, r.reason, saved.length, check]).toEqual([false, 'no-subscription', 0, ['true']]);
    expect(lines).toEqual([
      'Any one of these works with Elanous — the lowest plan is enough:',
      '  ChatGPT (Codex): ChatGPT Plus — https://chatgpt.com/pricing',
      '  Claude: Claude Pro — https://claude.com/pricing',
      '  Google AI (Gemini): Google AI Pro — https://one.google.com/about/google-ai-plans',
      '  SuperGrok / X Premium+ (Grok): SuperGrok — https://x.ai/grok',
      '  Z.ai GLM Coding Plan: GLM Coding Lite — https://z.ai/subscribe',
      'Then run `elanous onboarding sign-in` again.',
    ]);
    expect(asked).toEqual(['Use an OpenRouter API key instead? It is pay-as-you-go (billed per use). [default no]']);
  });

  test('nothing found without a person: the same check list, the commands, no dead end', async () => {
    const { d, lines } = deps({ confirm: undefined, choose: undefined });
    const r = await runSubscriptionSignIn({ codexModel: CODEX_MODEL, refs: REFS }, d);
    expect(r.reason).toBe('none-signed-in');
    expect(lines).toEqual([
      'No subscription or key found on this machine. Which of these do you have?',
      '  1  ChatGPT (Codex) — ChatGPT Plus, Pro, Business or Enterprise',
      '  2  Claude — Claude Pro or Max',
      '  3  Google AI (Gemini) — Google AI Pro or Ultra',
      '  4  SuperGrok / X Premium+ (Grok) — SuperGrok or X Premium+',
      '  5  Z.ai GLM Coding Plan — Z.ai GLM Coding Plan (Lite, Pro or Max)',
      '  6  OpenRouter (pay-as-you-go) — pay-as-you-go: an API key with credits, billed per use',
      'Run `elanous onboarding sign-in` in a terminal and pick yours, or `elanous onboarding sign-in <chatgpt|claude|google|grok|glm|openrouter>`.',
    ]);
  });

  test('answers file fields and the live list parser', async () => {
    expect(signInAnswers({ subscription: 'openrouter', openrouter: { model: 'qwen/qwen3.8-flash' }, glm: { model: GLM_MODEL } }))
      .toEqual({ subscription: 'openrouter', openrouterModel: 'qwen/qwen3.8-flash', glmModel: GLM_MODEL });
    expect(liveModelsFromWire({ data: [{ id: 'a/b', name: 'A B', context_length: 8192, pricing: { prompt: '0.000001', completion: '0.000002' } }, { name: 'no id' }] }))
      .toEqual([{ id: 'a/b', name: 'A B', inPerM: 1, outPerM: 2, context: 8192 }]);
    expect(searchModels(MODELS, 'claude sonnet').map((m) => m.id)).toEqual(['anthropic/claude-sonnet-5.5']);
  });
});

describe('one ChatGPT approval serves Elanous and the codex command (Windows re-record 12-03)', () => {
  /** Fake codex CLI: `login` writes the shared ~/.codex login (what Elanous adopts) · `login status` reads it. */
  function fakeCodex(): void {
    script('codex', [
      `S="${dir}/codex-auth"`,
      'if [ "$1 $2" = "login status" ]; then if [ -f "$S" ]; then echo "Logged in using ChatGPT"; exit 0; fi; echo "Not logged in"; exit 1; fi',
      `if [ "$1" = "login" ]; then echo "$*" > "${dir}/codex-login-args"; touch "$S"; exit 0; fi`,
      'exit 3',
    ].join('\n'));
  }

  test('ChatGPT only, codex CLI present → one `codex login` → Elanous adopts it, both signed in', async () => {
    fakeCodex();
    let approvals = 0;
    const { d, saved, lines } = deps({
      choose: async () => 'codex',
      codexSignedIn: () => existsSync(join(dir, 'codex-auth')),
      codexSignIn: async () => { approvals += 100; return false; },
      attached: async (command, args, env, timeout) => {
        if (command.endsWith('/codex')) approvals += 1;
        return defaultAttached(command, args, env, timeout);
      },
    });
    const r = await runSubscriptionSignIn({ codexModel: CODEX_MODEL, refs: REFS }, d);
    expect(r.ok).toBe(true);
    expect(approvals).toBe(1);
    expect(saved).toEqual([{ vendor: 'codex', provider: 'openai-codex', model: 'gpt-test-codex' }]);
    expect(lines).toContain('Signing in to ChatGPT once — the `codex` command and Elanous will use the same account.');
    expect(lines.at(-1)).toBe('✓ The `codex` command is signed in with ChatGPT too.');
  });

  test('Elanous already signed in, codex command signed out → offered once, then both on one account', async () => {
    fakeCodex();
    const { d, asked, lines } = deps({ codexIn: true, choose: async () => 'codex' });
    expect((await runSubscriptionSignIn({ codexModel: CODEX_MODEL, refs: REFS }, d)).ok).toBe(true);
    expect(asked).toEqual(['The `codex` command is not signed in yet. Sign it in with the same ChatGPT account now (one approval)?']);
    expect(lines.at(-1)).toBe('✓ The `codex` command is signed in with ChatGPT too.');
  });

  test('first-run menu 1 with the codex CLI: its own login, Elanous adopts — no second device code', async () => {
    const runs: string[][] = [];
    const result = await runFirstRunProviderSetup({ ask: async () => '1', print: () => {} }, {
      config: { llm: { provider: 'auto' } } as unknown as UserConfig,
      codexCli: () => '/fake/bin/codex', isWsl: () => false, isHeadless: () => true,
      runCodexCliLogin: async (bin, args) => { runs.push([bin, ...args]); return 0; },
      codexSignedIn: () => true,
      loginWithCodex: (async () => { throw new Error('Elanous device flow must not run when the codex CLI signs in'); }) as never,
    });
    expect(result).toBe('openai-codex');
    expect(runs).toEqual([['/fake/bin/codex', 'login', '--device-auth']]);
  });
});

describe('`elanous onboarding --non-interactive` without a brain shows the same subscription check', () => {
  test('no brain → the list and the commands · a brain → nothing', async () => {
    const cfg = { llm: { provider: 'auto' } } as unknown as UserConfig;
    expect(await nonInteractiveSubscriptionCheck(cfg, { usable: () => false })).toEqual([
      'No LLM is set up yet.',
      'No subscription or key found on this machine. Which of these do you have?',
      '  1  ChatGPT (Codex) — ChatGPT Plus, Pro, Business or Enterprise',
      '  2  Claude — Claude Pro or Max',
      '  3  Google AI (Gemini) — Google AI Pro or Ultra',
      '  4  SuperGrok / X Premium+ (Grok) — SuperGrok or X Premium+',
      '  5  Z.ai GLM Coding Plan — Z.ai GLM Coding Plan (Lite, Pro or Max)',
      '  6  OpenRouter (pay-as-you-go) — pay-as-you-go: an API key with credits, billed per use',
      'Sign in with yours: `elanous onboarding sign-in <chatgpt|claude|google|grok|glm|openrouter>` (or put `"subscription": "<name>"` in the answers file).',
    ]);
    expect(await nonInteractiveSubscriptionCheck(cfg, { usable: () => true })).toEqual([]);
  });
});

describe('review #42234 must-fix', () => {
  test('Claude: only a confirmed plan method counts; an unknown or missing method is «not confirmed»', async () => {
    expect(claudeStatusPlan({ authMethod: 'claude.ai' })).toBe('subscription');
    expect(claudeStatusPlan({ authMethod: 'oauth_token' })).toBe('subscription');
    expect(claudeStatusPlan({ authMethod: 'console' })).toBe('api_key');
    expect(claudeStatusPlan({ authMethod: 'something-new' })).toBeNull();
    expect(claudeStatusPlan({})).toBeNull();
    expect(ready({ vendor: 'claude', installed: true, signedIn: true })).toBe(false);
    expect(ready({ vendor: 'claude', installed: true, signedIn: true, plan: 'subscription' })).toBe(true);
    fakeClaude('{"loggedIn":true}');
    const { d, lines, saved } = deps({ confirm: undefined, choose: undefined });
    expect((await runSubscriptionSignIn({ vendor: 'claude', codexModel: CODEX_MODEL, refs: REFS }, d)).reason).toBe('not-signed-in');
    expect(saved).toEqual([]);
    expect(lines.at(-1)!.startsWith('Claude subscription (Claude Pro/Max): signed in, but the plan is not confirmed.')).toBe(true);
  });

  test('macOS with an older Homebrew node upgrades it; the result line names a failure and the command', async () => {
    expect(nodeInstallCommand(26, 'darwin', 'darwin', true, 'v26.2.0', true)).toBe('brew upgrade node');
    expect(nodeInstallCommand(26, 'darwin', 'darwin', true, 'v26.2.0', false)).toBe('brew install node');
    expect(nodeInstallResultLine('brew upgrade node', 1)).toBe('Node.js install did not finish (exit 1). Run it yourself: brew upgrade node');
    expect(nodeInstallResultLine('brew upgrade node', 0)).toBe('Node.js install finished — open a new terminal so it is on PATH.');
  });

  test('a sub-cent OpenRouter price keeps its digits', async () => {
    expect(modelLine({ id: 'a/b', name: 'A', inPerM: 0.0042, outPerM: 0.0091 })).toBe('a/b — $0.0042 in / $0.0091 out per 1M tokens');
  });
});
