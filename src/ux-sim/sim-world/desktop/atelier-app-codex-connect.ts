import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createClassCodeSession } from '../../../../apps/desktop/src/atelier-app/first-run.js';
import { createEngineSettings } from '../../../../apps/desktop/src/atelier-app/settings-window.js';
import { codexConfigPath } from '../../../kit/compute-grant/codex-setup.js';
import { memoryKeyStore } from '../../../kit/provider-pick/key-store.js';
import { codexStatus, studioServerKey, connectRefusalMessage } from '../../../kit/studio-mcp/connect.js';
import { createDesktopStudioMcpPort, createStudioMcpPort } from '../../../kit/studio-mcp/desktop-port.js';
import { resolveStudioMcpServer } from '../../../kit/studio-mcp/locate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-APP-CODEX-CONNECT',
  title: 'Connect, share, retry and restore Codex from settings',
  async run(ctx) {
    const failures: string[] = [];
    function check(name: string, actual: unknown, expected: unknown) {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name);
    }
    const home = ctx.universeRoot;
    const userData = join(home, 'userData');
    const codex = { home, platform: process.platform, env: { CODEX_HOME: join(home, 'codex') } };
    mkdirSync(userData, { recursive: true });
    mkdirSync(codex.env.CODEX_HOME, { recursive: true });
    const path = codexConfigPath(home, codex.env);
    const original = Buffer.from(`# 누리온 ${ctx.seed}\r\n\r\n[features]\r\n`);
    writeFileSync(path, original);
    const located = resolveStudioMcpServer({
      execPath: process.execPath, repoRoot: resolve(import.meta.dir, '../../../..'), bunPath: process.execPath,
    });
    if ('missing' in located) return { ok: false, diff: 'Development server missing' };
    const codes = createClassCodeSession({ userData, home, locale: 'ko' });
    const settings = createEngineSettings({
      userData, codes, keys: memoryKeyStore(), locale: 'ko',
      codex: createStudioMcpPort('atelier', { located, codex, seatsPath: codes.seatsPath }),
    });
    const desktop = createDesktopStudioMcpPort({ located, codex });
    const state = async () => (await settings.snapshot()).codex;
    const connect = () => settings.act('codexConnect', '', null);
    const disconnect = () => settings.act('codexDisconnect', '', null);
    check('initial', (await state()).state, 'disconnected');
    await connect();
    check('connected', (await state()).state, 'connected');
    const config = Bun.TOML.parse(readFileSync(path, 'utf8')) as { mcp_servers?: Record<string, { args: string[] }> };
    check('session args', config.mcp_servers?.[studioServerKey]?.args, [located.entry, '--seats', codes.seatsPath]);
    check('desktop joins', (await desktop.connect()).ok, true);
    check('shared', (await state()).state, 'connected-with-other');
    await disconnect();
    check('atelier left', (await state()).state, 'disconnected');
    const remaining = await codexStatus({ kitDeps: codex });
    check('desktop remains', remaining.status === 'connected' && remaining.owners, ['elanous-desktop']);
    await desktop.disconnect();
    check('shared restore', readFileSync(path).equals(original), true);
    // Block the atomic config write even on Windows and when chmod is ineffective.
    const blocker = `${path}.${process.pid}.eln-tmp`;
    mkdirSync(blocker);
    try {
      await connect();
      const failed = await state();
      check('write failed', failed.state, 'failed');
      check('localized refusal', failed.message, connectRefusalMessage('config-error', 'ko'));
      check('original preserved', readFileSync(path).equals(original), true);
    } finally { rmdirSync(blocker); }
    await connect();
    check('retry', (await state()).state, 'connected');
    await disconnect();
    check('last owner left', (await state()).state, 'disconnected');
    check('exact restoration', readFileSync(path).equals(original), true);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
