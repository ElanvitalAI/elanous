import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { liveConnectDeps, liveKeyDeps, registerAiConnectCommand } from '../../../cli/ai-connect-cli.js';
import { loadAiConnectPolicy } from '../../../onboarding/ai-connect.js';
import { codexToolState } from '../../../onboarding/provider-tool-wiring.js';
import { getElanousConfigDirOverride, setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODEX-KEY-ASKS-FIRST', title: 'Codex pasted key needs permission',
  async run(ctx) {
    const root = ctx.universeRoot, home = join(root, 'home'), bin = join(root, 'bin'), instance = join(root, 'instance');
    const calls = join(root, 'calls'), status = join(root, 'status'), auth = join(home, '.codex', 'auth.json');
    mkdirSync(bin, { recursive: true }); mkdirSync(join(home, '.codex'), { recursive: true });
    writeFileSync(join(bin, 'codex'), `#!/bin/sh\necho "$*" >> '${calls}'\nif [ "$1 $2" = 'login status' ]; then\n  case "$(cat '${status}')" in out) echo 'Not logged in' >&2; exit 1;; chatgpt) echo 'Logged in using ChatGPT'; exit 0;; key) echo 'Logged in using an API key'; exit 0;; *) exit 1;; esac\nfi\nif [ "$1 $2" = 'login --with-api-key' ]; then read key; printf '{"OPENAI_API_KEY":"%s"}\\n' "$key" > '${auth}'; echo key > '${status}'; exit 0; fi\nif [ "$1" = logout ]; then rm -f '${auth}'; echo out > '${status}'; exit 0; fi\nexit 1\n`);
    chmodSync(join(bin, 'codex'), 0o755);
    const oldPath = process.env.PATH; process.env.PATH = `${bin}:/usr/bin:/bin`;
    const wiring = { home, root: instance, env: {} };
    const provider = loadAiConnectPolicy().providers.find(p => p.id === 'codex')!;
    const key = 'simulated-key';
    let answer = false, asked = 0;
    const deps = liveKeyDeps(() => {}, { wiring, interactive: false, confirm: async () => { asked++; return answer; } });
    const count = (line: string) => existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter(s => s === line).length : 0;
    let code = 0;
    const command = async (action: string) => {
      code = 0; const cmd = new Command().exitOverride();
      registerAiConnectCommand(cmd, { toolWiring: wiring, vaultIds: async () => ['OPENAI_API_KEY'], getSecret: async () => key, out: () => {}, setExitCode: n => { code = n; } });
      await cmd.parseAsync(['node', 'eln', 'ai', 'tool', 'codex', action]); return code;
    };
    const previousConfig = getElanousConfigDirOverride();
    mkdirSync(instance, { recursive: true });
    setElanousConfigDir(instance);
    const store = join(instance, 'auth.json');
    const report = async () => {
      const lines: string[] = [];
      const cmd = new Command().exitOverride();
      registerAiConnectCommand(cmd, { out: line => lines.push(line), detect: () => ({ ...liveConnectDeps(),
        env: {}, home, exists: existsSync, vaultIds: async () => [], shellEnvNames: async () => [],
        toolsHere: async () => [], codeSeats: () => [], legacyTools: () => [], toolKey: () => 'off',
      }) });
      await cmd.parseAsync(['node', 'eln', 'ai', '--json']);
      return JSON.parse(lines.join('')) as { providers: Array<{ id: string; label: string; connected: boolean }> };
    };
    const checkRows = async (elanous: boolean, cli: boolean) => {
      const rows = (await report()).providers;
      assert.deepEqual(rows.filter(r => r.id === 'chatgpt-elanous' || r.id === 'codex-cli').map(r => [r.label, r.connected]), [
        ['ChatGPT sign-in (Elanous)', elanous], ['Codex CLI sign-in', cli],
      ]);
    };
    try {
      const login = async (succeeds: boolean) => {
        let exitCode = 0; let service = '';
        const cmd = new Command().exitOverride();
        registerAiConnectCommand(cmd, {
          signIn: async name => {
            service = name;
            if (succeeds) writeFileSync(store, JSON.stringify({ providers: { 'openai-codex': { tokens: { accessToken: 'synthetic', refreshToken: 'synthetic', expiresAt: null }, lastRefresh: '' } } }));
          },
          detect: () => ({ ...liveConnectDeps(), env: {}, home, exists: existsSync, vaultIds: async () => [], shellEnvNames: async () => [],
            toolsHere: async () => [], codeSeats: () => [], legacyTools: () => [], toolKey: () => 'off' }),
          out: () => {}, setExitCode: n => { exitCode = n; },
        });
        await cmd.parseAsync(['node', 'eln', 'ai', 'login', 'codex']);
        assert.equal(service, 'chatgpt');
        return exitCode;
      };
      writeFileSync(store, JSON.stringify({ providers: {} }));
      writeFileSync(status, 'chatgpt');
      assert.equal(await login(false), 1); // A separate Codex CLI sign-in cannot make Elanous login succeed.
      writeFileSync(status, 'out');
      assert.equal(await login(true), 0); // No key or Codex CLI sign-in is needed.
      await checkRows(true, false);
      writeFileSync(store, JSON.stringify({ providers: { 'openai-codex': { tokens: { accessToken: 'synthetic', refreshToken: 'synthetic', expiresAt: null }, lastRefresh: '' } } }));
      writeFileSync(status, 'out');
      await checkRows(true, false);
      writeFileSync(status, 'chatgpt');
      await checkRows(true, true);
      writeFileSync(store, JSON.stringify({ providers: {} }));
      await checkRows(false, true);
      writeFileSync(status, 'out');
      await checkRows(false, false);
      writeFileSync(store, JSON.stringify({ providers: { 'openai-codex': { tokens: { accessToken: 'synthetic', refreshToken: 'synthetic', expiresAt: null }, lastRefresh: '' } } }));
      for (const s of ['chatgpt', 'unknown']) {
        writeFileSync(status, s); await deps.wireTool!(provider, key, 'OPENAI_API_KEY');
        assert.equal(count('login --with-api-key'), 0); assert.equal(asked, 0);
      }
      writeFileSync(status, 'out');
      await deps.wireTool!(provider, key, 'OPENAI_API_KEY');
      await deps.wireTool!(provider, key, 'OPENAI_API_KEY');
      assert.equal(asked, 1); assert.equal(count('login --with-api-key'), 0);
      assert.equal(codexToolState('out', wiring), 'declined');
      assert.equal(await command('on'), 0); assert.equal(count('login --with-api-key'), 1);
      assert.equal(codexToolState('api-key', wiring), 'on');
      writeFileSync(auth, '{"OPENAI_API_KEY":"another-key"}\n');
      assert.equal(await command('off'), 1); assert.equal(count('logout'), 0);
      writeFileSync(auth, '{"OPENAI_API_KEY":"simulated-key"}\n');
      assert.equal(await command('off'), 0); assert.equal(count('logout'), 1);
      assert.equal(codexToolState('out', wiring), 'declined');
      await checkRows(true, false);
      rmSync(join(instance, 'ai-connect-codex.json'));
      answer = true;
      await deps.wireTool!(provider, key, 'OPENAI_API_KEY');
      assert.equal(asked, 2); assert.equal(count('login --with-api-key'), 2);
      assert.equal(codexToolState('api-key', wiring), 'on');
      ctx.recorder.event('codex.consent', { declinedRemembered: true, signedInAfterYes: true, safeUndo: true });
      return { ok: true };
    } finally { process.env.PATH = oldPath; if (previousConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(previousConfig); }
  },
}];
