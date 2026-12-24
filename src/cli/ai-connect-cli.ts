// AI-CONNECT-DETECT · AI-CONNECT-KEY (OP 12-10 · 대표 19:3x/20:1x) — `eln ai`: the one door the terminal and the desktop «Connect
// your AI» screen share. 🔗 src/onboarding/ai-connect.ts (engine) · graphs/policies/ai-connect.yaml (providers · no-AI choices)
//   eln ai [--json]               the list: a row per provider — ✓ found here (presence only) or its sign-in / key commands
//   eln ai login <codex|claude|agy>  the vendor's official sign-in (existing `eln login chatgpt|claude|google`), then re-detect
//   eln ai code <CODE>                 the last row: a class · company · event code — redeemed here, the rows it gives show «via code»
//   eln ai key [--provider <id>]  one hidden paste → provider from the prefix → one tiny real call → vault → its CLI
// Every probe is a dependency: the scenes run the real command on synthetic machines.
import type { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, totalmem } from 'node:os';
import {
  connectKey, detectConnections, formatConnectReport, loadAiConnectPolicy,
  type AiConnectDeps, type AiConnectProvider, type CodeSeat, type ConnectReport, type KeyConnectDeps, type LoginState,
} from '../onboarding/ai-connect.js';

export interface ConnectCliDeps {
  detect?: () => AiConnectDeps;
  key?: () => KeyConnectDeps;
  /** Redeem a special code on this device (default: compute-grant redeemOnDevice). */
  redeem?: (code: string, out: (line: string) => void) => Promise<{ ok: boolean; message?: string }>;
  /** The vendor's official sign-in (default: the existing `eln login <name>` flow). */
  signIn?: (name: string) => Promise<void>;
  out?: (line: string) => void;
  setExitCode?: (code: number) => void;
}

function run(cmd: string, args: string[], input?: string): { code: number; stdout: string } | null {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000, windowsHide: true, ...(input !== undefined ? { input } : {}) });
  return r.error ? null : { code: r.status ?? 1, stdout: `${r.stdout ?? ''}` };
}

async function liveLoginState(p: AiConnectProvider): Promise<LoginState> {
  const kit = await import('../onboarding/subscription-sign-in.js');
  if (p.id === 'codex') {
    const bin = kit.findOnPath('codex');
    if (bin) {
      const r = run(bin, ['login', 'status']);
      const s = kit.parseCodexLoginStatus(`${r?.stdout ?? ''}`, r?.code ?? null);
      if (s !== 'out') return s === 'chatgpt' ? 'signed-in' : 'api-key';
    }
    // Elanous' own ChatGPT sign-in (`eln login chatgpt`) counts too
    return (await kit.detectVendor('codex')).signedIn ? 'signed-in' : kit.installedOnPath('codex') ? 'out' : 'not-installed';
  }
  if (p.id === 'grok') {
    const v = await kit.detectVendor('grok');
    return v.signedIn ? 'signed-in' : v.installed ? 'out' : 'not-installed';
  }
  if (p.id === 'claude' || p.id === 'agy') {
    const v = await kit.detectVendor(p.id);
    if (!v.installed) return 'not-installed';
    if (v.signedIn === true) return v.plan === 'api_key' ? 'api-key' : 'signed-in';
    return v.signedIn === false ? 'out' : 'unknown';
  }
  return 'unknown';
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
  return {
    platform: process.platform, env: process.env, home: homedir(), exists: (p) => existsSync(p),
    loginState: liveLoginState,
    // macOS keychain: presence of the item only (`-w` would print the secret — never used)
    keychainHas: (service) => run('security', ['find-generic-password', '-s', service])?.code === 0,
    vaultIds: async () => (await import('../nexus/config/secrets/index.js')).listSecretIdsAsync(),
    shellEnvNames: async () => Object.keys(await (await import('./secret-shell-keys.js')).defaultReadShellEnv()),
    totalMemoryGb: () => totalmem() / 1024 ** 3,
    codeSeats: liveCodeSeats,
    // the doctor's own rows on this side — one answer for «what is installed here» (AI-CONNECT-TOOLS-HERE · 12-10 minih: doctor knew
    // Codex CLI · Claude Code · agy were installed, `eln ai` showed nothing)
    toolsHere: async () => {
      const d = await import('./doctor-onboarding.js');
      return d.buildOnboardingReport(d.liveOnboardingDeps()).tools;
    },
  };
}

async function promptHidden(message: string): Promise<string | undefined> {
  const { createSecretPrompt } = await import('../onboarding/secret-prompt.js');
  const v = await createSecretPrompt()(message);
  process.stdout.write('\n');
  return v;
}

export function liveKeyDeps(out: (line: string) => void): KeyConnectDeps {
  return {
    promptSecret: promptHidden,
    validate: async (p, key) => {
      const { getUserConfig } = await import('../user-config/read.js');
      const { getProviderForConfig } = await import('../llm.js');
      const { probeProvider } = await import('../llm/provider-probe.js');
      const config = getUserConfig();
      const provider = getProviderForConfig({ ...config, llm: { ...config.llm, provider: p.keyProvider as never, apiKey: key, model: undefined } });
      return (await probeProvider(provider, { timeoutMs: 20_000 })).success;
    },
    storeKey: async (id, key, p) => {
      await (await import('../nexus/config/secrets/index.js')).setSecretAsync(id, key);
      // GLM: also where the GLM path reads its plan key (the same writer `eln login glm` uses)
      if (p.keyStore === 'zai-cache') await (await import('../onboarding/subscription-sign-in.js')).defaultStoreKey('glm', key);
      // DESKTOP-CODE-BRAIN-PROVIDER — the configured provider with no usable route here yields the brain to this key's provider
      try {
        const { pointBrainAt, liveBrainRouteDeps } = await import('../onboarding/brain-route.js');
        out(pointBrainAt(p.keyProvider, await liveBrainRouteDeps(), { newKey: true }).detail);
      } catch (e) { out(`brain provider not changed: ${String((e as Error)?.message ?? e).replaceAll(key, '[key]')}`); }
    },
    vaultIds: async () => (await import('../nexus/config/secrets/index.js')).listSecretIdsAsync(),
    wireTool: async (p, key) => {
      if (p.keyToTool !== 'codex-api-key') return null;
      const { findOnPath, installedOnPath, parseCodexLoginStatus } = await import('../onboarding/subscription-sign-in.js');
      const bin = findOnPath('codex');
      const byHand = 'Codex CLI could not take the key — run `codex login --with-api-key` and paste it';
      if (!bin && installedOnPath('codex')) return byHand; // Windows: `codex.cmd` is not started from here
      if (!bin) return 'Codex CLI is not installed — it will use this key once installed (`eln ai key` again).';
      const st = run(bin, ['login', 'status']);
      if (parseCodexLoginStatus(st?.stdout ?? '', st?.code ?? null) === 'chatgpt') return 'Codex CLI stays signed in with ChatGPT — the key is kept in the vault for Elanous.';
      // official API-key sign-in: the key on stdin (never an argument)
      const r = run(bin, ['login', '--with-api-key'], `${key}\n`);
      return r?.code === 0 ? '✓ Codex CLI signed in with this key' : byHand;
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
      await (deps.signIn ?? (async (name: string) => { await (await import('../onboarding/subscription-sign-in-cli.js')).runSignInCommand(name); }))(p.signIn);
      const r = await detectConnections(detectDeps(), policy);
      if (!r.connected.includes(p.id)) setExitCode(1);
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
    .action(async (o: { provider?: string }) => {
      const r = await connectKey((deps.key ?? (() => liveKeyDeps(out)))(), loadAiConnectPolicy(), o.provider);
      if (!r.ok) { out(r.reason ?? 'not connected'); setExitCode(1); return; }
      const after = await detectConnections(detectDeps());
      for (const l of after.plan.lines) out(l);
    });
  return connect;
}
