import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promoteHq, type PromoteRunner } from '../../../hq/promote.js';
import { renderStandbyServicePlist, renderStandbyServiceSystemdUnit, standbyHqServiceSpecs } from '../../../hq/standby-services.js';
import { homeTestInstanceRoot, prodInstanceRoot, resolveInstance } from '../../../instance/resolve.js';
import type { SimWorldScenario } from '../types.js';

const fixtureSecret = 'simulated-vault-value';
const inlineSecret = 'source-fixture-value';
const host = 'host-a';
const tag = 'mirror-fixture';
const sourceHome = '/home/host-b';
const publicKey = 'public-route';
const repoRoot = join(import.meta.dir, '../../../..');

function fixture(home: string, inline = false) {
  const login = prodInstanceRoot(home);
  const [linux] = standbyHqServiceSpecs({ home, platform: 'linux' });
  const [mac] = standbyHqServiceSpecs({ home, platform: 'darwin' });
  if (!linux || !mac) throw new Error('standby service specification missing');
  const target = linux.stateDir;
  const mirror = target + '-mirror';
  const redacted = join(mirror, 'config.redacted.json');
  const config = join(target, 'config.json');
  mkdirSync(join(mirror, 'release'), { recursive: true });
  new Database(join(mirror, 'release', 'features.sqlite')).close();
  writeFileSync(join(mirror, '.mirror-applied'), `${Math.floor(Date.now() / 1000)} ${tag}\n`);
  writeFileSync(join(mirror, 'federation.yaml'), 'version: 1\n');
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'elanous'), '#!/bin/sh\n[ "$1 $2" = "federation lint" ]\n', { mode: 0o700 });
  const source = join(home, 'source-config.json');
  writeFileSync(source, JSON.stringify({
    telegram: {
      enabled: true,
      channels: [{ name: 'main', botUsername: 'fixture_bot' }],
      ...(inline ? { botToken: inlineSecret } : {}),
    },
    ...(inline ? {} : { tabs: { 'telegram:1': { tokenRef: 'ref:secret:fixture' } } }),
    repoPath: sourceHome + '/repo',
    workspaceKey: publicKey,
  }));
  const identity = join(home, 'fixture-identity');
  const recipient = join(home, 'fixture-recipient');
  const archive = join(home, 'config-secrets.json.age');
  if (inline) {
    const generated = spawnSync('age-keygen', ['-o', identity]);
    const publicKey = spawnSync('age-keygen', ['-y', identity]);
    if (generated.status !== 0 || publicKey.status !== 0) throw new Error('fixture vault identity generation failed');
    writeFileSync(recipient, publicKey.stdout);
  }
  const produced = spawnSync(process.execPath, [
    join(repoRoot, 'scripts/hq-config-redacted.ts'), source, '--out', redacted,
    ...(inline ? ['--vault-out', archive, recipient] : []),
  ], { env: { ...process.env, HOME: sourceHome } });
  if (produced.status !== 0) throw new Error('fixture config production failed');
  const mirrorText = readFileSync(redacted, 'utf8');
  if (mirrorText.includes(inlineSecret) || mirrorText.includes(fixtureSecret)) {
    throw new Error('fixture mirror contains a secret');
  }
  const env = { ...process.env, ...linux.environment, PATH: `${bin}:${process.env.PATH}` };
  const hqConfig = join(home, '.elanous-hqcfg');
  mkdirSync(hqConfig);
  writeFileSync(join(hqConfig, 'config.json'), JSON.stringify({ hq: { hostName: host } }));
  const secrets = join(target, 'secrets.json');
  mkdirSync(target);
  if (inline) {
    const restored = spawnSync(process.execPath, [join(repoRoot, 'scripts/hq-config-vault-restore.ts'), archive, identity, target], { env });
    if (restored.status !== 0) throw new Error('fixture vault restore failed');
  } else {
    writeFileSync(secrets, JSON.stringify({ version: 1, secrets: { fixture: fixtureSecret } }), { mode: 0o600 });
  }
  const runner: PromoteRunner = {
    lease: () => ({ holder: host, generation: 1, expired: false }),
    run(_host, script) {
      if (script.startsWith('HQ_PROMOTE_MAX_AGE_SECONDS=') || script.startsWith('HQ_PROMOTE_MIRROR_TAG=') || script.startsWith('HQ_PROMOTE_HOST=')) {
        const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', env });
        return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
      }
      const stdout = script.includes('hq promote --help') ? `host=${host}`
        : script.includes('nexus run') ? 'health=200 port=31416 pid=1 listener_pid=1'
          : script.includes('port=31416 available') ? 'port=31416 available'
            : script.includes('steward mode rescue') ? '{"mode":"rescue"}' : '{}';
      return { status: 0, stdout, stderr: '' };
    },
  };
  return { login, linux, mac, target, env, redacted, config, runner, mirrorText, inline };
}

function unitKind(f: ReturnType<typeof fixture>, root = f.target, env: NodeJS.ProcessEnv = f.env) {
  return resolveInstance({ prodRoot: f.login, explicitFlagRoot: root, stampedStateDir: f.target }, env).kind;
}

function promote(f: ReturnType<typeof fixture>) {
  return promoteHq(host, true, f.runner);
}

function observeBootstrap(f: ReturnType<typeof fixture>) {
  if (!existsSync(f.config)) return false;
  const config = JSON.parse(readFileSync(f.config, 'utf8'));
  // Resolve the installed reference through the real Telegram consumer in the synthetic HQ process.
  const result = spawnSync(process.execPath, ['-e', `
    import { resolveChannelBotToken } from './src/channel-bot-token.ts';
    import { readFileSync } from 'node:fs';
    const cfg = JSON.parse(readFileSync(process.env.ELANOUS_CONFIG_DIR + '/config.json', 'utf8'));
    const resolved = resolveChannelBotToken('telegram', cfg);
    console.log(resolved.source === '${f.inline ? 'botToken' : 'tokenRef'}' && resolved.token === ${JSON.stringify(f.inline ? inlineSecret : fixtureSecret)});
  `], { cwd: repoRoot, encoding: 'utf8', env: f.env });
  return config.telegram?.enabled === true && config.telegram?.channels?.[0]?.botUsername === 'fixture_bot'
    && result.status === 0 && result.stdout.trim() === 'true'
    && (f.inline || !readFileSync(f.config, 'utf8').includes(fixtureSecret));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DR-STANDBY-UNIT-PROD-UNIVERSE-CONFIG',
    title: 'Standby unit production identity and Telegram bootstrap',
    async run(ctx) {
      const f = fixture(ctx.universeRoot, true);
      mkdirSync(f.login);
      const linux = unitKind(f);
      const result = promote(f);
      const copy = result.ok && observeBootstrap(f);
      const systemd = renderStandbyServiceSystemdUnit(f.linux).includes('Environment=ELANOUS_HQ_UNIVERSE=hqstate');
      const plist = renderStandbyServicePlist(f.mac).includes('<key>ELANOUS_HQ_UNIVERSE</key>');
      ctx.recorder.event('standby-unit-config', { linux, copy, systemd, plist, failedStep: result.ok ? null : result.lines.at(-1)?.step });
      return linux === 'prod' && copy && systemd && plist
        ? { ok: true } : { ok: false, diff: 'standby unit identity or Telegram bootstrap failed' };
    },
  },
  {
    id: 'DR-STANDBY-UNIT-PROD-UNIVERSE-CONFIG-EDGES',
    title: 'Explicit test, existing target config, login home and missing config',
    async run(ctx) {
      const f = fixture(ctx.universeRoot);
      mkdirSync(f.login);
      const loginConfig = join(f.login, 'config.json');
      writeFileSync(loginConfig, '{"owner":"login"}');
      const targetConfig = JSON.stringify({
        telegram: { enabled: false, botToken: 'target-fixture-token', localOnly: true }, owner: 'target', workspaceKey: 'old-route', repoPath: join(ctx.universeRoot, 'host-repo'),
      }, null, 2) + '\n';
      writeFileSync(f.config, targetConfig);
      const installedTarget = promote(f);
      const installedText = readFileSync(f.config, 'utf8');
      const installedTargetConfig = JSON.parse(installedText);
      const targetPreserved = installedTarget.ok && installedTargetConfig.telegram?.enabled === false
        && installedTargetConfig.telegram?.botToken === 'target-fixture-token'
        && installedTargetConfig.telegram?.localOnly === true
        && installedTargetConfig.workspaceKey === 'old-route';
      const targetOnly = installedTarget.ok && installedTargetConfig.owner === 'target';
      const hostLocal = installedTarget.ok && installedTargetConfig.repoPath === join(ctx.universeRoot, 'host-repo');
      writeFileSync(f.config, '{"telegram":{"enabled":false},"owner":"target"}');
      unlinkSync(f.redacted);
      if (existsSync(f.redacted + '.home')) unlinkSync(f.redacted + '.home');
      const installed = promote(f);
      const installedConfig = JSON.parse(readFileSync(f.config, 'utf8'));
      const preserved = installed.ok && installedConfig.telegram?.enabled === false && installedConfig.owner === 'target'
        && installed.lines.some(line => line.step === 'config-redacted-missing' && line.status === 'failed');
      unlinkSync(f.config);
      const sentinel = join(f.target, 'keep-before-swap');
      writeFileSync(sentinel, 'original');
      const missing = promote(f);
      const rejected = !missing.ok && missing.lines.at(-1)?.measurement.startsWith('config-missing-both')
        && !existsSync(f.config) && readFileSync(sentinel, 'utf8') === 'original';
      const testRoot = unitKind(f, homeTestInstanceRoot(ctx.universeRoot));
      const explicitTest = unitKind(f, f.target, { ...f.env, ELANOUS_STATE_DIR_SOURCE: 'test' });
      const loginUntouched = readFileSync(loginConfig, 'utf8') === '{"owner":"login"}';
      ctx.recorder.event('standby-unit-edges', { targetPreserved, targetOnly, hostLocal, preserved, rejected, testRoot, explicitTest, loginUntouched, failedStep: installed.ok ? null : installed.lines.at(-1)?.step });
      return targetPreserved && targetOnly && hostLocal && preserved && rejected && testRoot === 'test' && explicitTest === 'test' && loginUntouched
        ? { ok: true } : { ok: false, diff: 'standby isolation, preservation or missing-config refusal failed' };
    },
  },
  {
    id: 'DR-STANDBY-UNIT-PROD-UNIVERSE-CONFIG-EVENT',
    title: 'Linux promotion event and macOS linked-home regression',
    async run(ctx) {
      const f = fixture(ctx.universeRoot);
      mkdirSync(f.login);
      const result = promote(f);
      const linux = unitKind(f);
      const copy = result.ok && observeBootstrap(f);
      const macHome = join(ctx.universeRoot, 'mac');
      mkdirSync(macHome);
      const [spec] = standbyHqServiceSpecs({ home: macHome, platform: 'darwin' });
      if (!spec) return { ok: false, diff: 'macOS standby unit missing' };
      mkdirSync(spec.stateDir);
      symlinkSync(spec.stateDir, prodInstanceRoot(macHome));
      const mac = resolveInstance({ prodRoot: prodInstanceRoot(macHome), explicitFlagRoot: spec.stateDir }, process.env).kind;
      const publicConfig = JSON.parse(f.mirrorText);
      const installedConfig = existsSync(f.config) ? JSON.parse(readFileSync(f.config, 'utf8')) : {};
      const pathsPreserved = publicConfig.repoPath === sourceHome + '/repo' && publicConfig.workspaceKey === publicKey
        && installedConfig.repoPath === join(ctx.universeRoot, 'repo') && installedConfig.workspaceKey === publicKey
        && installedConfig.tabs?.['telegram:1']?.tokenRef === 'ref:secret:fixture';
      ctx.recorder.event('standby-promotion', { linux, mac, copy, pathsPreserved, failedStep: result.ok ? null : result.lines.at(-1)?.step });
      return linux === 'prod' && mac === 'prod' && copy && pathsPreserved
        ? { ok: true } : { ok: false, diff: 'promotion did not bootstrap the production standby' };
    },
  },
];
