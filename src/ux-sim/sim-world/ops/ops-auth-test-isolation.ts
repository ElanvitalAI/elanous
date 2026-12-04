import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

const storeModule = resolve(import.meta.dir, '../../../oauth/store.ts');
const cli = resolve(import.meta.dir, '../../../../bin/elanous.mjs');
const productionBytes = '{"fixture":"production-auth"}\n';

const ready = 'SIM_AUTH_CLI_PRELOAD_READY';

export function runAuthCommand(root: string, codexHome: string, command: 'usage' | 'setup', preload: string, isolatedTmp = false) {
  if (codexHome === '/tmp' && !isolatedTmp) throw new Error('CLI infrastructure failure: literal /tmp requires filesystem isolation');
  const localRoot = isolatedTmp ? '/tmp/scene' : root;
  const args = command === 'usage' ? ['provider', 'codex', 'usage'] : ['setup', '--non-interactive'];
  const cliArgs = ['--preload', isolatedTmp ? `${localRoot}/fake-codex.ts` : preload, cli, `--test=${localRoot}/cli-test`, ...args];
  const executable = isolatedTmp ? 'proot' : process.execPath;
  if (isolatedTmp) mkdirSync(join(root, 'private-tmp', 'scene'), { recursive: true });
  const processArgs = isolatedTmp
    ? ['-b', `${join(root, 'private-tmp')}:/tmp`, '-b', `${root}:${localRoot}`, '-w', localRoot, process.execPath, ...cliArgs]
    : cliArgs;
  const env = { PATH: process.env.PATH ?? '', HOME: `${localRoot}/home`, XDG_CONFIG_HOME: `${localRoot}/xdg`, ELANOUS_TEST_RUNNER: '1', FORCE_COLOR: '1', CODEX_HOME: codexHome, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH ?? '' } as unknown as NodeJS.ProcessEnv;
  const result = spawnSync(executable, processArgs, { cwd: root, env, encoding: 'utf8', timeout: 30000 });
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  if (result.error || result.signal || result.status === null || !output.includes(ready) || /(?:error: (?:Cannot find module|Failed to resolve|Module not found)|SyntaxError:|ReferenceError:)/i.test(output)) {
    throw new Error(`CLI infrastructure failure: ${result.error?.message ?? result.signal ?? 'preload not initialized'}; ${output.slice(0, 1000)}`);
  }
  const red = output.split('\n').some(line => /codex|home/i.test(line) && /error|invalid|unsafe|not found|does not exist|🔴/i.test(line) && /(?:\x1b\[(?:1;)?31m|🔴|\bred\b)/i.test(line));
  return { exit: result.status, red, output: output.replace(ready, '') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-AUTH-TEST-ISOLATION',
  title: 'Preserve production auth and reject unsafe Codex homes',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = join(root, 'home');
    const production = join(home, '.codex');
    const testHome = join(root, 'test-codex');
    mkdirSync(production, { recursive: true });
    mkdirSync(testHome, { recursive: true });
    writeFileSync(join(production, 'auth.json'), productionBytes);
    writeFileSync(join(testHome, 'auth.json'), '{}\n');
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? '', HOME: home, XDG_CONFIG_HOME: join(root, 'xdg'), ELANOUS_TEST_RUNNER: '1', FORCE_COLOR: '1' } as unknown as NodeJS.ProcessEnv;
    const preload = join(root, 'fake-codex.ts');
    const appServer = resolve(import.meta.dir, '../../../acp/codex-app-server-client.ts');
    writeFileSync(preload, `import { mock } from 'bun:test';\nconst real = await import(${JSON.stringify(appServer)});\nmock.module(${JSON.stringify(appServer)}, () => ({ ...real, spawnCodexAppServer: () => ({ child: { kill() {} }, client: { request: async () => ({ rateLimits: {} }), close() {} } }) }));\nconsole.error('SIM_AUTH_CLI_PRELOAD_READY');\n`);
    const script = `import { saveTokens } from ${JSON.stringify(storeModule)};
const tokens = { accessToken: 'fake-access', refreshToken: 'fake-refresh', idToken: 'fake-id', expiresAt: null };
try { const state = saveTokens('openai-codex', tokens, { codexHome: process.env.CODEX_HOME, replaceDifferentCodexAccount: true }, process.env.STORE); console.log('mirror=' + state.codexMirrorResult); } catch (error) { if (error instanceof Error && error.message.startsWith('⛔ 테스트가 실제 ~/.codex/auth.json 을 덮으려 했다')) { console.log('rejected'); process.exitCode = 1; } else { console.error(error); process.exitCode = 2; } }`;
    const invoke = (codexHome: string) => spawnSync(process.execPath, ['-e', script], {
      cwd: root, env: { ...env, CODEX_HOME: codexHome, STORE: join(root, 'test-store', 'auth.json') }, encoding: 'utf8', timeout: 30000,
    });
    const normal = invoke(testHome);
    const normalPreserved = readFileSync(join(production, 'auth.json'), 'utf8') === productionBytes;
    ctx.recorder.event('auth-isolation.normal', { exit: normal.status, mirror: normal.stdout.trim(), productionPreserved: normalPreserved });
    const linked = join(root, 'linked-codex');
    symlinkSync(production, linked, 'dir');
    const bypass = invoke(linked);
    if (bypass.status === 2) ctx.recorder.event('auth-isolation.symlink-error', { error: bypass.stderr.trim() });
    const linkPreserved = readFileSync(join(production, 'auth.json'), 'utf8') === productionBytes;
    ctx.recorder.event('auth-isolation.symlink', { exit: bypass.status, result: bypass.stdout.trim(), productionPreserved: linkPreserved });
    const fileLinkHome = join(root, 'file-link-codex');
    mkdirSync(fileLinkHome, { recursive: true });
    symlinkSync(join(production, 'auth.json'), join(fileLinkHome, 'auth.json'));
    const fileBypass = invoke(fileLinkHome);
    const fileLinkPreserved = readFileSync(join(production, 'auth.json'), 'utf8') === productionBytes;
    ctx.recorder.event('auth-isolation.file-symlink', { exit: fileBypass.status, result: fileBypass.stdout.trim(), productionPreserved: fileLinkPreserved });
    const failures: string[] = [];
    if (normal.status !== 0 || normal.stdout.trim() !== 'mirror=written' || !normalPreserved) failures.push('isolated write must succeed without changing production auth');
    if (bypass.status !== 1 || bypass.stdout.trim() !== 'rejected' || !linkPreserved) failures.push('directory symlink write must be rejected without changing production auth');
    if (fileBypass.status !== 1 || fileBypass.stdout.trim() !== 'rejected' || !fileLinkPreserved) failures.push('file symlink write must be rejected without changing production auth');
    if (!testHome.startsWith('/tmp/')) return { ok: false, diff: 'scene universe is not beneath /tmp', reason: 'unsafe test universe' };
    const knownFailures: string[] = [];
    for (const [name, codexHome] of [['tmp-child', testHome], ['missing', join(root, 'missing')], ['tmp', '/tmp']] as const) {
      for (const command of ['usage', 'setup'] as const) {
        const result = runAuthCommand(root, codexHome, command, preload, name === 'tmp');
        ctx.recorder.event('auth-isolation.command', { command, home: name, ...result });
        const expectedHeader = command === 'usage' ? 'provider   codex' : 'Setup: external command check';
        if (result.exit === 0 && !result.red && result.output.includes(expectedHeader)) knownFailures.push(`${command} ${name} exit=0 red=false`);
        else if (result.exit === 0 || !result.red) failures.push(`${command} ${name}: unexpected exit ${result.exit} red=${result.red}`);
      }
    }
    if (failures.length) return { ok: false, diff: failures.join('; '), reason: 'unexpected CLI behavior' };
    if (knownFailures.length) return { ok: false, diff: knownFailures.join('; '), reason: knownFailures.join('; ') };
    return { ok: true };
  },
}];
