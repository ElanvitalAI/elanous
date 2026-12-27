// The service, its web terminal, and the CLI are separate real processes. Only
// provider executables and the home/config/state roots are synthetic.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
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
}];
