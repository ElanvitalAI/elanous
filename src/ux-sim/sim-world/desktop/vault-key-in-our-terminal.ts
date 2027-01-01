// The service, its web terminal, and the CLI are separate real processes. Only
// provider executables and the home/config/state roots are synthetic.
// Exercise the actual vault boot, PTY and CLI in a separate service process with an isolated home.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const vaultKey = 'sk-ant-simulated-vault-only';
const repo = resolve(import.meta.dir, '../../../..');

async function service(root: string): Promise<void> {
  const { setElanousConfigDir } = await import('../../../elanous-config-dir.js');
  const { setTestStateRoot } = await import('../../../nexus/paths.js');
  const { runNexus } = await import('../../../nexus/index.js');
  const { nexusBrainBoot } = await import('../../../nexus/boot-vault-keys.js');
  const { createWebtermSpawn } = await import('../../../nexus/webterm/pty.js');
  setElanousConfigDir(join(root, 'cfg'));
  setTestStateRoot(join(root, 'state'));
  const boot = await nexusBrainBoot();
  assert.ok(boot.vault.includes('ANTHROPIC_API_KEY'), 'vault boot did not fill provider key');
  const nexus = await runNexus({
    detachForTesting: true, skipHttpServer: true, skipRuntimeApi: true, noAuth: true, skipSupervisor: true, mcpEnabled: false,
    skipRestoreFromPending: true, skipEnvMigration: true, registerDaemonTab: false, registerSettingsTab: false,
    skipPushcutChannel: true, skipPwaChannel: true, skipTelegramChannel: true, skipDiscordChannel: true,
    skipTerminalChannel: true, skipIntentPrediction: true, skipHeadlessSetupCheckForTesting: true,
    warmCapturedEnvForTesting: () => {}, doctorContractKick: { configDir: root, spawnDetached: async () => {} },
    cleanGhostTailscaleServeFn: async () => {}, toolCwd: root,
  });
  assert.ok(nexus, 'service failed to start');
  try {
    assert.equal(process.env.ANTHROPIC_API_KEY, vaultKey, 'service did not load its vault');
    const terminal = createWebtermSpawn({ shell: '/bin/bash', shellArgs: ['--noprofile', '--norc', '-i'], cwd: root })({ id: 'fixture' });
    let output = '';
    terminal.onData((chunk) => { output += chunk; });
    const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(join(repo, 'bin/elanous.mjs'))} --test=${JSON.stringify(join(root, 'state'))} --config-dir ${JSON.stringify(join(root, 'cfg'))} ai --json`;
    try {
      async function run(line: string, id: string) {
        output = '';
        terminal.write(`${line}; printf '\\nSCENE_${id}_DONE:%s\\n' "$?"\n`);
        const deadline = Date.now() + 90_000;
        while (!/SCENE_\w+_DONE:\d/.test(output)) {
          assert.ok(Date.now() < deadline, `terminal command ${id} timed out: ${output.slice(-3000)}`);
          await Bun.sleep(50);
        }
        assert.ok(output.includes(`SCENE_${id}_DONE:0`), `terminal command ${id} failed: ${output.slice(-3000)}`);
        const match = output.match(/\{[\s\S]*\}/);
        assert.ok(match, `terminal command ${id} did not return JSON`);
        const result = JSON.parse(match[0]) as { providers: { id: string; toolKey?: string }[] };
        return result.providers.find((p) => p.id === 'claude')?.toolKey;
      }
      assert.equal(await run(command, 'VAULT'), 'off', 'C1: vault key was treated as personal sign-in');
      assert.equal(await run(`export ANTHROPIC_API_KEY=sk-ant-personal-fixture; ${command}`, 'EXPORT'), 'signed-in', 'E1: terminal export not signed-in');
      terminal.write('exit\n');
    } finally { terminal.kill(); }
    // A newly opened shell sources a person's shell file, not the service vault.
    writeFileSync(join(root, 'home', '.bashrc'), 'export ANTHROPIC_API_KEY=sk-ant-personal-shell\n');
    const shell = createWebtermSpawn({ shell: '/bin/bash', shellArgs: ['--noprofile', '-i'], cwd: root })({ id: 'shell-file' });
    let out = '';
    shell.onData((chunk) => { out += chunk; });
    try {
      shell.write(`${command}; printf '\\nSCENE_SHELL_DONE:%s\\n' "$?"\n`);
      const deadline = Date.now() + 90_000;
      while (!out.includes('SCENE_SHELL_DONE:0')) { assert.ok(Date.now() < deadline, 'shell-file command failed or timed out'); await Bun.sleep(50); }
      const match = out.match(/\{[\s\S]*\}/); assert.ok(match, 'shell-file command did not return JSON');
      const result = JSON.parse(match[0]) as { providers: { id: string; toolKey?: string }[] };
      assert.equal(result.providers.find((p) => p.id === 'claude')?.toolKey, 'signed-in', 'E1: shell-file export not signed-in');
    } finally { shell.kill(); }
    console.log('SCENE_SERVICE_OK');
  } finally { await nexus.release(); }
}

if (import.meta.main && process.argv[2] === '--scene-service') {
  await service(process.argv[3]!);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VAULT-KEY-IN-OUR-TERMINAL', title: 'Vault keys are not personal sign-ins in opened terminals',
  async run(ctx) {
    const root = join(ctx.universeRoot, `vault-terminal-${ctx.seed}`);
    for (const dir of ['home/.claude', 'bin', 'cfg', 'state', 'cache', 'codex']) mkdirSync(join(root, dir), { recursive: true });
    const claude = join(root, 'bin', 'claude');
    writeFileSync(claude, '#!/bin/sh\necho \'{"loggedIn":false}\'\n'); chmodSync(claude, 0o755);
    const keyFile = join(root, 'key.txt'); writeFileSync(keyFile, `${vaultKey}\n`);
    const env = { HOME: join(root, 'home'), PATH: `${join(root, 'bin')}:/usr/bin:/bin`, SHELL: '/bin/bash',
      ELANOUS_KEY_CACHE_DIR: join(root, 'cache'), CODEX_HOME: join(root, 'codex'), ELANOUS_SKIP_LOGIN_ENV: '1' };
    const saved = await simCli(['secret', 'set', 'ANTHROPIC_API_KEY', '--stdin'], { mode: 'spawn',
      allowPaths: [['secret', 'set']], stateRoot: join(root, 'state'), configRoot: join(root, 'cfg'), cwd: root,
      env, stdinFile: keyFile, timeoutMs: 90_000 });
    assert.equal(saved.exitCode, 0, 'vault fixture could not be saved');
    const child = Bun.spawn([process.execPath, import.meta.path, '--scene-service', root], {
      cwd: root, env: { ...env, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', TMPDIR: root }, stdout: 'pipe', stderr: 'pipe',
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    clearTimeout(timer);
    assert.equal(code, 0, `real service failed: ${stderr.slice(-4000)} ${stdout.slice(-1000)}`);
    assert.ok(stdout.includes('SCENE_SERVICE_OK'), 'service did not finish terminal checks');
    ctx.recorder.event('vault-terminal.real-service', { service: true, inherited: 'not-signed-in', terminalExport: 'signed-in', shellFile: 'signed-in' });
    return { ok: true };
  },
}, {
  id: 'VAULT-KEY-IN-OUR-TERMINAL-PTY',
  title: 'Vault keys in opened terminals are not personal sign-ins (ELS PTY)',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'vault-terminal');
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    const repo = resolve('.');
    const service = join(root, 'service.ts');
    const cli = join(repo, 'bin/elanous.mjs');
    // This is the service process: a real vault read at boot followed by real Elanous PTYs.
    writeFileSync(service, `
import { setSecretAsync } from ${JSON.stringify(join(repo, 'src/nexus/config/secrets/index.ts'))};
import { hydrateEnvFromVault, liveVaultKeyDeps } from ${JSON.stringify(join(repo, 'src/nexus/boot-vault-keys.ts'))};
import { startPty } from ${JSON.stringify(join(repo, 'src/pty-shell/registry.ts'))};
import { startElsServer } from ${JSON.stringify(join(repo, 'src/els/server.ts'))};
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
const root = ${JSON.stringify(root)};
const socketRoot = ${JSON.stringify(join('/tmp', `vk-${process.pid}-${ctx.seed}-${ctx.engine === 'legacy' ? 'l' : 'g'}`))};
mkdirSync(socketRoot, { recursive: true });
process.env.ELANOUS_STATE_DIR = socketRoot;
await setSecretAsync('ANTHROPIC_API_KEY', 'synthetic-vault-value');
await hydrateEnvFromVault(await liveVaultKeyDeps());
if (!process.env.ANTHROPIC_API_KEY) throw new Error('vault did not load');
const command = ${JSON.stringify(`${process.execPath} ${cli} ai --json`)};
const server = await startElsServer({ stateRoot: socketRoot, stall: false, mailWake: false,
  spawn: (args, cwd, title, env) => {
    const h = startPty({ cmd: args[0], args: args.slice(1), workdir: cwd, kind: 'shell', nickname: title, env: { ...env }, cols: 120, rows: 30 });
    return { id: h.id, isAlive: () => h.isAlive(), write: (s) => h.write(s), renderScreen: (o) => h.renderScreen(o), onExit: (cb) => { h.onExit(cb); }, kill: () => h.kill() };
  } });
if ('exitCode' in server) throw new Error(server.message);
try {
  async function terminal(prefix, output) {
    const result = server.core.newPane({ ws: 'test', cwd: root, command: ['/bin/zsh', '-f'] });
    if (result.exitCode !== 0) throw new Error(result.message);
    const pane = JSON.parse(result.message).pane;
    const sent = server.core.personInput(pane, 'test -n "$ANTHROPIC_API_KEY" || exit 93; ' + prefix + command + ' > ' + root + '/' + output + '; echo $? > ' + root + '/' + output + '.status; exit\\n');
    if (sent.exitCode !== 0) throw new Error('terminal input failed: ' + sent.message);
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const status = root + '/' + output + '.status';
      if (existsSync(status)) { if (readFileSync(status, 'utf8').trim() !== '0') throw new Error('CLI failed'); return; }
      await Bun.sleep(100);
    }
    throw new Error('terminal timed out');
  }
  await terminal('', 'inherited.json');
  await terminal('export ANTHROPIC_API_KEY=synthetic-personal-value; ', 'personal.json');
  writeFileSync(${JSON.stringify(join(home, '.zshrc'))}, 'export ANTHROPIC_API_KEY=synthetic-profile-value\\n');
  await terminal('', 'profile.json');
} finally { await server.close(); rmSync(socketRoot, { recursive: true, force: true }); }
`);
    const env: Record<string, string> = {
      HOME: home, USER: 'sim', LOGNAME: 'sim', PATH: '/usr/bin:/bin', SHELL: '/usr/bin/zsh',
      ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_KEY_CACHE_DIR: join(root, 'cache'), ELANOUS_SKIP_LOGIN_ENV: '1', TMPDIR: root, NODE_ENV: 'test',
    };
    const child = Bun.spawn([process.execPath, service], { cwd: repo, env, stdout: 'pipe', stderr: 'pipe' });
    const timeout = setTimeout(() => child.kill(), 150_000);
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    clearTimeout(timeout);
    if (code !== 0) return { ok: false, reason: 'service or terminal failed', diff: `exit ${code}: ${stderr.slice(-2000)} ${stdout.slice(-1000)}` };
    const row = (name: string) => {
      const report = JSON.parse(readFileSync(join(root, name), 'utf8')) as { providers: Array<{ id: string; toolKey?: string; sources: Array<{ where: string }> }> };
      return report.providers.find((p) => p.id === 'claude');
    };
    const inherited = row('inherited.json');
    const personal = row('personal.json');
    const profile = row('profile.json');
    const checks = [
      { name: 'C1 inherited vault is not personal sign-in', ok: inherited?.toolKey === 'off' && inherited.sources.some((s) => s.where === 'ANTHROPIC_API_KEY (vault)') },
      { name: 'E1 personal terminal export is signed-in', ok: personal?.toolKey === 'signed-in' && personal.sources.some((s) => s.where === 'ANTHROPIC_API_KEY (environment)') },
      { name: 'E1 shell profile is signed-in', ok: profile?.toolKey === 'signed-in' },
    ];
    ctx.recorder.event('vault-terminal.checks', { checks, inherited, personal, profile });
    const failed = checks.find((check) => !check.ok);
    return failed ? { ok: false, reason: failed.name, diff: JSON.stringify({ inherited, personal, profile }) } : { ok: true };
  },
}];
