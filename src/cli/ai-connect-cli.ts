// AI-CONNECT-DETECT · AI-CONNECT-KEY (OP 12-10 · 대표 19:3x/20:1x) — `eln ai`: the one door the terminal and the desktop «Connect
// your AI» screen share. 🔗 src/onboarding/ai-connect.ts (engine) · graphs/policies/ai-connect.yaml (providers · no-AI choices)
//   eln ai [--json]               the list: a row per provider — ✓ found here (presence only) or its sign-in / key commands
//   eln ai login <codex|claude|agy>  the vendor's official sign-in (existing `eln login chatgpt|claude|google`), then re-detect
//   eln ai code <CODE>                 the last row: a class · company · event code — redeemed here, the rows it gives show «via code»
//   eln ai key [--provider <id>]  one hidden paste → provider from the prefix → one tiny real call → vault → its CLI
// Every probe is a dependency: the scenes run the real command on synthetic machines.
import type { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, totalmem } from 'node:os';
import { withoutVaultKeys } from '../nexus/boot-vault-keys.js';
import { claudeToolState, legacyClaudeWired, orphanedClaudeHelper, wiredClaudeVaultId, wireProviderTool, undoProviderTool, declineClaudeTool, legacyToolProviders, undoLegacyTool, assertToolStatesReadable, CLAUDE_QUESTION, type ProviderToolWiringDeps } from '../onboarding/provider-tool-wiring.js';
import { codexToolState, codexAuthAbsent, codexConnectedWith, declineCodexTool, recordCodexTool, withCodexLock, declineCodexToolAfterUndo, CODEX_QUESTION } from '../onboarding/provider-tool-wiring.js';
import {
  connectKey, detectConnections, formatConnectReport, loadAiConnectPolicy, GlmCacheError,
  type AiConnectDeps, type AiConnectProvider, type CodeSeat, type ConnectReport, type KeyConnectDeps, type LoginState,
} from '../onboarding/ai-connect.js';

export interface ConnectCliDeps {
  detect?: () => AiConnectDeps;
  key?: () => KeyConnectDeps;
  /** Redeem a special code on this device (default: compute-grant redeemOnDevice). */
  redeem?: (code: string, out: (line: string) => void) => Promise<{ ok: boolean; message?: string }>;
  /** The vendor's official sign-in (default: the existing `eln login <name>` flow). */
  signIn?: (name: string) => Promise<{ ok: boolean } | null | void>;
  out?: (line: string) => void;
  setExitCode?: (code: number) => void;
  toolWiring?: ProviderToolWiringDeps;
  loginState?: (provider: AiConnectProvider) => Promise<LoginState>;
  /** Names set in the person's login shell (default: read it; none in a made-up home). */
  shellNames?: () => Promise<string[]>;
  getSecret?: (id: string) => Promise<string | undefined>;
  vaultIds?: () => Promise<string[]>;
  err?: (line: string) => void;
  secretOut?: (value: string) => void;
}

function run(cmd: string, args: string[], input?: string): { code: number; stdout: string } | null {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000, windowsHide: true, ...(input !== undefined ? { input } : {}) });
  return r.error ? null : { code: r.status ?? 1, stdout: `${r.stdout ?? ''}` };
}

function codexProbe(bin: string): LoginState {
  const r = spawnSync(bin, ['login', 'status'], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
  if (r.error || r.status === null) return 'unknown';
  const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim();
  if (r.status === 0 && /logged in using chatgpt/i.test(text)) return 'signed-in';
  if (r.status === 0 && /logged in using.*api key/i.test(text)) return 'api-key';
  if (r.status === 1 && /^not logged in[.!]?$/i.test(text)) return 'out';
  return 'unknown';
}
async function codexBin(): Promise<string | null> { const kit = await import('../onboarding/subscription-sign-in.js'); return kit.findOnPath('codex') ?? kit.findBatchOnPath('codex'); }

/** Names only. The desktop app does not start from a shell, so a key in ~/.zshrc is not in its environment. */
async function liveShellNames(): Promise<string[]> {
  if (process.platform === 'win32') return [];
  return Object.keys(await (await import('./secret-shell-keys.js')).defaultReadShellEnv(loadAiConnectPolicy().probeTimeoutMs));
}

export async function liveLoginState(p: AiConnectProvider, timeoutMs: number, unanswered: Set<string>): Promise<LoginState> {
  const kit = await import('../onboarding/subscription-sign-in.js');
  const capture = async (command: string, args: readonly string[]): Promise<{ status: number | null; stdout: string }> => {
    const answer = await kit.defaultCapture(command, args, timeoutMs, withoutVaultKeys() as NodeJS.ProcessEnv, process.platform, p.id === 'codex');
    if (answer.status === null) unanswered.add(p.id);
    return answer;
  };
  if (p.id === 'chatgpt-elanous') {
    const store = await import('../oauth/store.js');
    return store.listProviders().some((id) => (id === 'openai-codex' || id.startsWith('openai-codex:')) && store.oauthConnectionStatus(id).connected) ? 'signed-in' : 'out';
  }
  if (p.id === 'codex') {
    const bin = kit.findOnPath('codex') ?? kit.findBatchOnPath('codex');
    if (bin) {
      const r = await capture(bin, ['login', 'status']);
      const text = r.stdout.trim();
      if (r.status === 0 && /logged in using chatgpt/i.test(text)) return 'signed-in';
      if (r.status === 0 && /logged in using.*api key/i.test(text)) return 'api-key';
      if (r.status === 1 && /^not logged in[.!]?$/i.test(text)) return 'out';
      return 'unknown';
    }
    return kit.installedOnPath('codex') ? 'unknown' : 'not-installed';
  }
  if (p.id === 'grok') {
    const v = await kit.detectVendor('grok', { capture });
    return v.signedIn ? 'signed-in' : v.installed ? 'out' : 'not-installed';
  }
  if (p.id === 'claude' || p.id === 'agy') {
    const v = await kit.detectVendor(p.id, { capture });
    if (!v.installed) return 'not-installed';
    if (v.signedIn === true) return v.plan === 'api_key' ? 'api-key' : 'signed-in';
    return v.signedIn === false ? 'out' : 'unknown';
  }
  return 'unknown';
}

/** Which ChatGPT accounts the two sign-ins belong to — ids only. The Codex CLI's login is read where Elanous itself reads it. */
export async function liveChatgptAccounts(): Promise<{ elanous: string[]; cli: string | null }> {
  const store = await import('../oauth/store.js');
  const { extractChatGPTClaims } = await import('../oauth/jwt.js');
  const elanous = store.listProviders().filter((id) => (id === 'openai-codex' || id.startsWith('openai-codex:')) && store.oauthConnectionStatus(id).connected)
    .map((id) => { const own = store.loadTokens(id); return extractChatGPTClaims(own?.tokens?.accessToken ?? '')?.accountId ?? own?.accountUuid ?? ''; }).filter(Boolean);
  const cli = store.readCodexMirrorTokens();
  return { elanous, cli: cli && cli.expiresAt !== null ? extractChatGPTClaims(cli.accessToken)?.accountId ?? '' : null };
}

/** Codes on this device that give an LLM — compute-grant seats.json (tokens stay in that file; only who · until · how). */
function liveCodeSeats(): CodeSeat[] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readSeats, seatsFile } = require('../kit/compute-grant/client.js') as typeof import('../kit/compute-grant/client.js');
  const { isRelaySeat } = require('../kit/compute-grant/cli.js') as typeof import('../kit/compute-grant/cli.js');
  const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  return readSeats(seatsFile(effectiveInstanceRoot())).filter((s) => s.llm)
    .map((s) => ({ from: s.from, until: s.llm?.expiresAt ?? s.until, via: isRelaySeat(s) ? 'relay' as const : 'key' as const }));
}

export function liveConnectDeps(): AiConnectDeps {
  const policy = loadAiConnectPolicy();
  const unanswered = new Set<string>();
  return {
    unanswered,
    legacyTools: () => [...new Set([...legacyToolProviders(), ...(orphanedClaudeHelper() ? ['claude'] : [])])],
    toolKey: (p, login, shell) => p.id === 'codex' ? codexToolState(login) : toolStatus(login, {}, shell),
    platform: process.platform, env: withoutVaultKeys(), home: homedir(), exists: (p) => existsSync(p),
    loginState: (p) => liveLoginState(p, policy.probeTimeoutMs, unanswered),
    chatgptLoginState: () => liveLoginState({ ...policy.providers.find((p) => p.id === 'codex')!, id: 'chatgpt-elanous' }, policy.probeTimeoutMs, unanswered),
    chatgptAccounts: liveChatgptAccounts,
    // macOS keychain: presence of the item only (`-w` would print the secret — never used)
    keychainHas: (service) => run('security', ['find-generic-password', '-s', service])?.code === 0,
    vaultIds: async () => (await import('../nexus/config/secrets/index.js')).listSecretIdsAsync(),
    shellEnvNames: liveShellNames,
    totalMemoryGb: () => totalmem() / 1024 ** 3,
    codeSeats: liveCodeSeats,
    // the doctor's own rows on this side — one answer for «what is installed here» (AI-CONNECT-TOOLS-HERE · 12-10 minih: doctor knew
    // Codex CLI · Claude Code · agy were installed, `eln ai` showed nothing)
    toolsHere: async () => {
      const d = await import('./doctor-onboarding.js');
      return d.onboardingToolRows(policy.providers.flatMap((p) => [...p.tools, ...(p.installTool ? [p.installTool] : [])]), d.liveOnboardingDeps(policy.probeTimeoutMs));
    },
  };
}

async function promptHidden(message: string): Promise<string | undefined> {
  const { createSecretPrompt } = await import('../onboarding/secret-prompt.js');
  const v = await createSecretPrompt()(message);
  process.stdout.write('\n');
  return v;
}

export function toolStatus(login: LoginState, wiring: ProviderToolWiringDeps, shell: readonly string[] = []): string {
  try { if (legacyToolProviders(wiring).includes('claude')) return 'unknown'; } catch { return 'unknown'; }
  const state = claudeToolState(wiring);
  if (state === 'on' || state === 'own' || state === 'unknown') return state;
  // the person's own variable is a sign-in; the vault key `eln ai` loads at its start is not
  const env = withoutVaultKeys(wiring.env ?? process.env);
  if (['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].some((name) => env[name] || shell.includes(name))) return 'signed-in';
  if (login === 'signed-in' || login === 'api-key') return 'signed-in';
  if (login === 'not-installed') return 'not-installed';
  if (login !== 'out') return 'unknown';
  return state;
}

export interface LiveKeyOptions {
  wiring?: ProviderToolWiringDeps;
  loginState?: (provider: AiConnectProvider) => Promise<LoginState>;
  shellNames?: () => Promise<string[]>;
  confirm?: (question: string) => Promise<boolean>;
  interactive?: boolean;
}
export function liveKeyDeps(out: (line: string) => void, options: LiveKeyOptions = {}): KeyConnectDeps {
  return {
    promptSecret: promptHidden,
    beforeStore: (p) => { if (['claude', 'agy', 'grok'].includes(p.id)) assertToolStatesReadable(options.wiring); },
    // A configured helper alone does not prove which credential a tool actually uses.
    activeVaultId: () => null,
    ...(options.interactive ?? (process.stdin.isTTY && process.stdout.isTTY) ? { chooseSecond: async (_p: AiConnectProvider, id: string | null, names: readonly string[]) => {
      const { createInterface } = await import('node:readline/promises');
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = (await rl.question(`${id ? `The key in use is ${id}.` : 'The key in use is unknown.'} Enter the name to replace (${names.join(', ')}) or type beside: `)).trim();
        return answer.toLowerCase() === 'beside' ? 'beside' : names.find((name) => name.toLowerCase() === answer.toLowerCase());
      } finally { rl.close(); }
    } } : {}),
    validate: async (p, key) => {
      const { getUserConfig } = await import('../user-config/read.js');
      const { getProviderForConfig } = await import('../llm.js');
      const { probeProvider } = await import('../llm/provider-probe.js');
      const config = getUserConfig();
      const provider = getProviderForConfig({ ...config, llm: { ...config.llm, provider: p.keyProvider as never, apiKey: key, model: undefined } });
      return (await probeProvider(provider, { timeoutMs: 20_000 })).success;
    },
    storeKey: async (id, key, p, choice) => {
      const vault = await import('../nexus/config/secrets/index.js');
      if (choice === 'replace') {
        const before = (await vault.getSecretAsync(id))?.trim();
        const kit = await import('../onboarding/subscription-sign-in.js');
        // The terminal reads GLM from its key cache, never from the vault: the replaced key is replaced there too. A cache that
        // holds another key (only `_2` was replaced) is left as it is.
        let cached = false;
        if (p.id === 'glm' && before) {
          try {
            cached = existsSync(kit.glmKeyCachePath()) && readFileSync(kit.glmKeyCachePath(), 'utf8').trim() === before;
            if (cached) await kit.defaultStoreKey('glm', key);
          } catch { throw new GlmCacheError(); }
        }
        try { await vault.setSecretAsync(id, key); } catch (e) {
          if (cached) await kit.defaultStoreKey('glm', before!).catch(() => {}); // both places keep the old key
          throw e;
        }
        return p.id === 'codex' && before && codexConnectedWith(before, options.wiring)
          ? 'Codex CLI still uses the old key; to use the new one there: eln ai tool codex off, then eln ai tool codex on.' : undefined;
      }
      await vault.setSecretAsync(id, key);
      if (choice) return; // A second key must not reconnect a tool or change the brain route.
      // GLM: also where the GLM path reads its plan key (the same writer `eln login glm` uses)
      if (p.id === 'glm' && p.keyStore === 'zai-cache') await (await import('../onboarding/subscription-sign-in.js')).defaultStoreKey('glm', key);
      // DESKTOP-CODE-BRAIN-PROVIDER — the configured provider with no usable route here yields the brain to this key's provider
      try {
        const { pointBrainAt, liveBrainRouteDeps } = await import('../onboarding/brain-route.js');
        out(pointBrainAt(p.keyProvider, await liveBrainRouteDeps(), { newKey: true }).detail);
      } catch (e) { out(`brain provider not changed: ${String((e as Error)?.message ?? e).replaceAll(key, '[key]')}`); }
    },
    vaultIds: async () => (await import('../nexus/config/secrets/index.js')).listSecretIdsAsync(),
    wireTool: async (p, key, vaultId) => {
      if (p.id === 'agy' || p.id === 'grok') return `${p.id} reads a key from its environment or its own file; Elanous keeps this key in the vault and leaves that step to you.`;
      if (p.id === 'claude') {
        const wiring = options.wiring ?? {};
        assertToolStatesReadable(wiring);
        if (legacyToolProviders(wiring).includes('claude')) return 'An older Claude Code connection exists — undo it before changing the connection.';
        if (claudeToolState(wiring) === 'on') return wireProviderTool('claude', vaultId, wiring);
        const login = await (options.loginState ?? ((provider) => liveLoginState(provider, loadAiConnectPolicy().probeTimeoutMs, new Set())))(p).catch((): LoginState => 'unknown');
        const state = toolStatus(login, wiring, await (options.shellNames ?? (options.wiring ? async () => [] : liveShellNames))());
        if (state === 'signed-in') return 'Claude Code stays signed in — the key is kept in the vault for Elanous.';
        if (state === 'not-installed') return 'Claude Code is not installed — the key is kept in the vault for Elanous.';
        if (state === 'own') return 'Claude Code has its own apiKeyHelper — nothing changed.';
        if (state === 'unknown') return orphanedClaudeHelper(wiring) ? 'Claude Code has an older Elanous connection without a record — undo it first.' : 'Claude Code sign-in or settings could not be read — nothing changed.';
        if (state === 'declined') return 'Claude Code stays unchanged — the key is kept in the vault for Elanous.';
        const confirm = options.confirm ?? ((options.interactive ?? (process.stdin.isTTY && process.stdout.isTTY)) ? async (question: string) => {
          const { createInterface } = await import('node:readline/promises');
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          try { return /^(y|yes)$/i.test((await rl.question(`${question} [y/N] `)).trim()); } finally { rl.close(); }
        } : undefined);
        if (!confirm) return 'Claude Code stays unchanged — the key is kept in the vault for Elanous.';
        if (!(await confirm(CLAUDE_QUESTION))) { declineClaudeTool(wiring); return 'Claude Code stays unchanged — the key is kept in the vault for Elanous.'; }
        return wireProviderTool('claude', vaultId, wiring);
      }
      if (p.keyToTool !== 'codex-api-key') return null;
      const wiring = options.wiring ?? {};
      const bin = await codexBin();
      if (!bin) return 'Codex CLI stays unchanged — the key is kept in the vault for Elanous.';
      const state = codexToolState(codexProbe(bin), wiring);
      if (state !== 'off') return 'Codex CLI stays unchanged — the key is kept in the vault for Elanous.';
      const confirm = options.confirm ?? ((options.interactive ?? (process.stdin.isTTY && process.stdout.isTTY)) ? async (question: string) => {
        const { createInterface } = await import('node:readline/promises');
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try { return /^(y|yes)$/i.test((await rl.question(`${question} [y/N] `)).trim()); } finally { rl.close(); }
      } : undefined);
      if (!confirm) return 'Codex CLI stays unchanged — the key is kept in the vault for Elanous.';
      const yes = await confirm(CODEX_QUESTION);
      return withCodexLock(wiring, () => {
        if (codexToolState(codexProbe(bin), wiring) !== 'off' || !codexAuthAbsent(wiring)) return 'Codex CLI stays unchanged.';
        if (!yes) { declineCodexTool(wiring); return 'Codex CLI stays unchanged.'; }
        const r = run(bin, ['login', '--with-api-key'], `${key}\n`);
        if (r?.code !== 0) return 'Codex CLI sign-in failed.';
        recordCodexTool(key, wiring);
        return 'Codex CLI signed in with this key.';
      });
    },
    print: out,
  };
}

export function registerAiConnectCommand(program: Command, deps: ConnectCliDeps = {}): Command {
  const out = deps.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const setExitCode = deps.setExitCode ?? ((c: number) => { process.exitCode = c; });
  const detectDeps = () => (deps.detect ?? liveConnectDeps)();
  const show = (r: ConnectReport, o: { json?: boolean }) => {
    if (o.json) out(JSON.stringify(r, null, 2));
    else for (const l of formatConnectReport(r)) out(l);
  };
  const connect = program.command('ai')
    .description('Connect your AI: a row per provider — what this computer already has (no value read) · sign in once · or enter a key')
    .option('--json', 'machine-readable (the desktop «Connect your AI» screen reads this)')
    .action(async (o: { json?: boolean }) => { show(await detectConnections(detectDeps()), o); });

  connect.command('login <provider>').description('Sign in with the provider\'s official flow (codex · claude · agy · grok), then check again')
    .option('--json')
    .action(async (id: string, _o: { json?: boolean }, cmd: Command) => {
      const o = cmd.optsWithGlobals() as { json?: boolean }; // `--json` may land on `connect` itself
      const policy = loadAiConnectPolicy();
      const p = policy.providers.find((x) => x.id === id || x.signIn === id);
      if (!p?.signIn) { out(`Sign-in is for: ${policy.providers.filter((x) => x.signIn).map((x) => x.id).join(', ')} — for a key: eln ai key`); setExitCode(2); return; }
      const signed = await (deps.signIn ?? (async (name: string) => (await import('../onboarding/subscription-sign-in-cli.js')).runSignInCommand(name)))(p.signIn);
      const r = await detectConnections(detectDeps(), policy);
      // With the Codex CLI here the sign-in goes through that CLI. Its row counts only when this sign-in succeeded: an older CLI login says nothing about it.
      const signedIn = p.id === 'codex' ? ['chatgpt-elanous', ...(signed && signed.ok ? ['codex-cli'] : [])] : [p.id];
      if (!signedIn.some((row) => r.connected.includes(row))) setExitCode(1);
      show(r, o);
    });

  connect.command('code <code>').description('The last row: a class · company · event code — redeemed on this device; the rows it gives show «via code» (✓ only for what Elanous AI can use)')
    .option('--json')
    .action(async (code: string, _o: { json?: boolean }, cmd: Command) => {
      const o = cmd.optsWithGlobals() as { json?: boolean };
      const redeem = deps.redeem ?? (async (c: string, say: (l: string) => void) => {
        const { redeemOnDevice } = await import('../kit/compute-grant/cli.js');
        const r = await redeemOnDevice(c, { out: say });
        return r.ok ? { ok: true } : { ok: false, message: r.message };
      });
      const r = await redeem(code, o.json ? () => {} : out);
      if (!r.ok) { out(r.message ?? 'the code was not accepted'); setExitCode(1); return; }
      show(await detectConnections(detectDeps()), o);
    });

  connect.command('key').description('Paste one API key: the provider is told from the key, checked with one tiny call and saved to the vault')
    .option('--provider <id>', 'the row the key is for (codex · claude · agy · grok · glm · openrouter) — otherwise told from the key prefix')
    .option('--second <choice>', 'choose a vault key name to replace or keep the new key beside it')
    .action(async (o: { provider?: string; second?: string }) => {
      const r = await connectKey((deps.key ?? (() => liveKeyDeps(out)))(), loadAiConnectPolicy(), o.provider, o.second);
      if (!r.ok) { out(r.reason ?? 'not connected'); setExitCode(r.choiceNeeded ? 3 : 1); return; }
      const after = await detectConnections(detectDeps());
      for (const l of after.plan.lines) out(l);
    });
  const getSecret = deps.getSecret ?? (async (id: string) => (await import('../nexus/config/secrets/index.js')).getSecretAsync(id));
  const vaultIds = deps.vaultIds ?? (async () => (await import('../nexus/config/secrets/index.js')).listSecretIdsAsync());
  const login = async (id: string): Promise<LoginState> => {
    const p = loadAiConnectPolicy().providers.find((item) => item.id === id);
    if (!p) return 'unknown';
    return (deps.loginState ?? ((provider) => liveLoginState(provider, loadAiConnectPolicy().probeTimeoutMs, new Set())))(p).catch(() => 'unknown');
  };
  connect.command('tool <provider> [action]').option('--json').action(async (provider: string, action: string | undefined, o: { json?: boolean }) => {
    const say = (state: string, message: string) => out(o.json ? JSON.stringify({ state, question: provider === 'codex' ? CODEX_QUESTION : CLAUDE_QUESTION, message }) : `${state} — ${message}`);
    if (!['claude', 'codex', 'agy', 'grok'].includes(provider) || (action && !['on', 'off', 'no'].includes(action))) { out('Use: eln ai tool <claude|codex|agy|grok> [on|off|no]'); setExitCode(1); return; }
    try {
      const wiring = deps.toolWiring ?? {};
      if (provider === 'codex') {
        const bin = await codexBin();
        if (!bin) { say('unknown', 'Codex CLI is unavailable.'); if (action) setExitCode(1); return; }
        if (!action) { say(codexToolState(codexProbe(bin), wiring), CODEX_QUESTION); return; }
        if (action === 'no') {
          withCodexLock(wiring, () => { if (codexToolState(codexProbe(bin), wiring) !== 'off') throw new Error('Codex CLI was not changed.'); declineCodexTool(wiring); });
          say('declined', 'Codex CLI stays unchanged.'); return;
        }
        if (action === 'off') {
          withCodexLock(wiring, () => {
            if (codexToolState(codexProbe(bin), wiring) !== 'on') throw new Error('Codex authentication changed or is unknown; nothing changed.');
            if (run(bin, ['logout'])?.code !== 0) throw new Error('Codex sign-out failed.');
            // Preserve the no answer after undo.
            declineCodexToolAfterUndo(wiring);
          });
          say('declined', 'Codex CLI signed out.'); return;
        }
        const ids = (await vaultIds()).filter((id) => /^OPENAI_API_KEY(?:_\d+)?$/.test(id));
        const id = ids.includes('OPENAI_API_KEY') ? 'OPENAI_API_KEY' : ids.sort()[0];
        const key = id ? await getSecret(id) : undefined;
        if (!key) throw new Error('No Codex key is saved in the vault.');
        withCodexLock(wiring, () => {
          const state = codexToolState(codexProbe(bin), wiring);
          if ((state !== 'off' && state !== 'declined') || !codexAuthAbsent(wiring)) throw new Error('Codex authentication changed or is unknown; nothing changed.');
          if (run(bin, ['login', '--with-api-key'], `${key}\n`)?.code !== 0) throw new Error('Codex sign-in failed.');
          recordCodexTool(key, wiring);
        });
        say('on', 'Codex CLI signed in with the saved key.'); return;
      }
      assertToolStatesReadable(wiring);
      const legacy = legacyToolProviders(wiring).includes(provider);
      if (action === 'off') {
        const own = provider === 'claude' && claudeToolState(wiring) === 'own';
        const prefix = provider === 'agy' ? 'GEMINI_API_KEY' : provider === 'grok' ? 'XAI_API_KEY' : 'ANTHROPIC_API_KEY';
        const values = legacy ? (await Promise.all((await vaultIds()).filter((id) => id === prefix || id.startsWith(`${prefix}_`)).map((id) => getSecret(id).catch(() => undefined)))).filter((v): v is string => !!v) : [];
        const oldChanged = legacy ? undoLegacyTool(provider, wiring, values) : false;
        const changed = provider === 'claude' ? undoProviderTool('claude', wiring) : false;
        if (legacy && provider === 'claude') declineClaudeTool(wiring);
        const result = provider === 'claude' ? claudeToolState(wiring) : 'off';
        say(result, own ? 'Your own helper was left in place.' : oldChanged || changed ? 'Tool connection undone.' : 'No tool connection needed undo.'); return;
      }
      if (provider !== 'claude') { say('off', legacy ? 'An older connection can be undone.' : 'No file is changed for this tool.'); if (action === 'on') setExitCode(1); return; }
      if (legacy && action === 'on') throw new Error('Undo the older Claude Code connection first.');
      if (action === 'no') { declineClaudeTool(wiring); say('declined', 'Claude Code stays unchanged.'); return; }
      const state = toolStatus(await login('claude'), wiring, await (deps.shellNames ?? (deps.toolWiring ? async () => [] : liveShellNames))());
      if (!action) { say(state, CLAUDE_QUESTION); return; }
      if (state !== 'off' && state !== 'declined') { say(state, orphanedClaudeHelper(wiring) ? 'Claude Code has an older Elanous connection without a record — undo it first.' : 'Claude Code was not changed.'); setExitCode(1); return; }
      const ids = (await vaultIds()).filter((id) => /^ANTHROPIC_API_KEY(?:_\d+)?$/.test(id));
      const id = ids.includes('ANTHROPIC_API_KEY') ? 'ANTHROPIC_API_KEY' : ids.sort()[0];
      if (!id) throw new Error('No Claude key is saved in the vault.');
      const message = wireProviderTool('claude', id, wiring) ?? 'Claude Code was not changed.';
      const now = claudeToolState(wiring); say(now, message); if (now !== 'on') setExitCode(1);
    } catch (e) { out((e as Error).message); setExitCode(1); }
  });
  connect.command('key-helper <name>').allowExcessArguments(false).action(async (name: string) => {
    const id = name === 'ANTHROPIC_API_KEY' ? wiredClaudeVaultId(deps.toolWiring) ?? (legacyClaudeWired(deps.toolWiring) ? name : null) : null;
    const value = id ? await getSecret(id).catch(() => undefined) : undefined;
    if (!value) { (deps.err ?? ((line) => process.stderr.write(`${line}\n`)))('Claude Code key is not available.'); setExitCode(1); return; }
    (deps.secretOut ?? ((secret) => process.stdout.write(`${secret}\n`)))(value);
  });
  return connect;
}
