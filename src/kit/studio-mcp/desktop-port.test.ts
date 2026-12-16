import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexStatus, studioServerKey } from './connect.js';
import { claudeDesktopPolicy, claudeDesktopConfigPath } from './claude-desktop.js';
import { createClaudeStudioMcpPort, createElanousStudioPort, createDesktopStudioMcpPort, createStudioMcpPort } from './desktop-port.js';

test('desktop first, then atelier, then only atelier and exact restoration', async () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-port-'));
  try {
    const codex = { home, platform: process.platform, env: { CODEX_HOME: home } };
    const deps = { codex, located: { command: process.execPath, entry: join(home, 'entry.ts') } };
    const path = join(home, 'config.toml');
    const original = '# original\r\n';
    writeFileSync(path, original);
    const desktop = createDesktopStudioMcpPort(deps);
    const atelier = createStudioMcpPort('atelier', deps);
    expect(await desktop.connect()).toEqual({ ok: true });
    expect(await atelier.status()).toEqual({ state: 'disconnected' });
    expect(await atelier.connect()).toEqual({ ok: true });
    expect(await atelier.status()).toEqual({ state: 'connected-with-other' });
    await desktop.disconnect();
    expect(await codexStatus({ kitDeps: codex })).toMatchObject({ owners: ['atelier'] });
    expect(await atelier.status()).toEqual({ state: 'connected' });
    await atelier.disconnect();
    expect(readFileSync(path, 'utf8')).toBe(original);
    writeFileSync(path, `[mcp_servers.${studioServerKey}]\n`);
    expect(await atelier.status()).toEqual({ state: 'failed', reason: 'manual-config' });
    expect((await atelier.connect()).ok).toBe(false);
    expect(await atelier.status()).toEqual({ state: 'failed', reason: 'server-key-taken' });
    codex.env.CODEX_HOME = join(home, 'absent');
    expect(await createStudioMcpPort('atelier', deps).status()).toEqual({ state: 'failed', reason: 'codex-missing' });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('an unwritable config reports failure until retry succeeds', async () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-retry-'));
  try {
    const codex = { home, platform: process.platform, env: { CODEX_HOME: home } };
    const port = createStudioMcpPort('atelier', {
      codex, located: { command: process.execPath, entry: join(home, 'entry.ts') },
    });
    const path = join(home, 'config.toml');
    mkdirSync(path);
    expect((await port.connect()).ok).toBe(false);
    rmdirSync(path);
    expect(await port.status()).toEqual({ state: 'failed', reason: 'config-error' });
    expect((await port.connect()).ok).toBe(true);
    expect(await port.status()).toEqual({ state: 'connected' });
    await port.disconnect();
    expect(await port.status()).toEqual({ state: 'disconnected' });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('Claude desktop port covers not-installed, disconnected, connected, failed, retry, and byte-exact restore', async () => {
  const home = mkdtempSync(join(tmpdir(), 'studio-claude-port-'));
  try {
    const claude = {
      home,
      systemRoot: home,
      platform: 'darwin' as const,
      env: { HOME: home },
    };
    const located = { command: process.execPath, entry: join(home, 'entry.ts') };
    const port = createClaudeStudioMcpPort('atelier', { claude, located, locale: 'ko' });

    // ① not-installed
    expect(port.downloadUrl).toBe(claudeDesktopPolicy.download_url);
    expect(await port.status()).toEqual({ state: 'not-installed' });
    expect(await port.registered()).toBe(false);
    expect((await port.connect()).ok).toBe(false);
    expect(await port.status()).toEqual({ state: 'not-installed' });

    // ② installed -> disconnected
    const cfgPath = claudeDesktopConfigPath(claude)!;
    mkdirSync(join(home, 'Library', 'Application Support', 'Claude'), { recursive: true });
    const original = Buffer.from('{\r\n  "mcpServers": {\r\n    "other": { "command": "npx" }\r\n  }\r\n}\r\n');
    writeFileSync(cfgPath, original);
    expect(await port.status()).toEqual({ state: 'disconnected' });

    // ③ connect -> connected
    expect(await port.connect()).toEqual({ ok: true });
    expect(await port.status()).toEqual({ state: 'connected' });
    expect(await port.registered()).toBe(true);

    // disconnect -> disconnected + byte-exact restore
    await port.disconnect();
    expect(await port.status()).toEqual({ state: 'disconnected' });
    expect(await port.registered()).toBe(false);
    expect(readFileSync(cfgPath).equals(original)).toBe(true);

    // ④ write failure -> failed remembered until retry succeeds
    const blocker = `${cfgPath}.${process.pid}.eln-tmp`;
    mkdirSync(blocker);
    expect((await port.connect()).ok).toBe(false);
    rmdirSync(blocker);
    expect(await port.status()).toEqual({ state: 'failed', reason: 'config-error' });
    expect(await port.connect()).toEqual({ ok: true });
    expect(await port.status()).toEqual({ state: 'connected' });
    await port.disconnect();
    expect(readFileSync(cfgPath).equals(original)).toBe(true);

    // manual entry under same key -> failed (manual-config / server-key-taken)
    writeFileSync(cfgPath, `{\n  "mcpServers": {\n    "${studioServerKey}": { "command": "manual" }\n  }\n}\n`);
    expect(await port.status()).toEqual({ state: 'failed', reason: 'manual-config' });
    expect((await port.connect()).ok).toBe(false);
    expect(await port.status()).toEqual({ state: 'failed', reason: 'server-key-taken' });

    // R1: user edits our entry after connect -> disconnect refuses with server-edited, clears once removed
    writeFileSync(cfgPath, original);
    expect(await port.connect()).toEqual({ ok: true });
    const edited = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
      mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string> }>;
    };
    edited.mcpServers[studioServerKey] = { ...edited.mcpServers[studioServerKey]!, args: ['--custom'] };
    const editedBytes = Buffer.from(`${JSON.stringify(edited, null, 2)}\n`);
    writeFileSync(cfgPath, editedBytes);
    await expect(port.disconnect()).rejects.toThrow();
    expect(await port.status()).toEqual({ state: 'failed', reason: 'server-edited' });
    expect(readFileSync(cfgPath).equals(editedBytes)).toBe(true);
    writeFileSync(cfgPath, original);
    expect(await port.status()).toEqual({ state: 'disconnected' });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('Elanous installation, disabled feature and managed registration are re-read in order', async () => {
  const configDir = mkdtempSync(join(realpathSync(tmpdir()), 'elanous-port-'));
  try {
    const path = join(configDir, 'config.json');
    const port = createElanousStudioPort({ configDir });
    expect(port.status()).toBe('missing');
    await port.connect();
    expect(port.status()).toBe('missing');
    const fresh = createElanousStudioPort({ configDir }, () => true);
    expect(fresh.status()).toBe('disconnected');
    const disabled = '{"mcp":{"enabled":false}}';
    writeFileSync(path, disabled);
    expect(createElanousStudioPort({ configDir }, () => false).status()).toBe('missing');
    expect(port.status()).toBe('disabled');
    expect(await port.connect()).toEqual({ state: 'disabled' });
    expect(readFileSync(path, 'utf8')).toBe(disabled);
    writeFileSync(path, '{}');
    expect(port.status()).toBe('disconnected');
    expect(await port.connect()).toEqual({ state: 'connected' });
    const bytes = readFileSync(path, 'utf8');
    const config = JSON.parse(bytes);
    config.mcp.servers[0].enabled = false;
    writeFileSync(path, JSON.stringify(config));
    expect(port.status()).toBe('disabled');
    writeFileSync(path, bytes);
    expect(await port.disconnect()).toEqual({ state: 'disconnected' });
    expect(readFileSync(path, 'utf8')).toBe('{}');
    writeFileSync(path, JSON.stringify({ mcp: { servers: [{ id: studioServerKey }] } }));
    expect(port.status()).toBe('disconnected');
  } finally { rmSync(configDir, { recursive: true, force: true }); }
});

test('a failed disconnect stays visible and retryable after the user turns MCP off in Elanous', async () => {
  const configDir = mkdtempSync(join(realpathSync(tmpdir()), 'elanous-port-off-'));
  try {
    const path = join(configDir, 'config.json');
    const staged = join(configDir, `.eln-mcp-${studioServerKey}.json.bak.tmp`);
    writeFileSync(path, '{}');
    const port = createElanousStudioPort({ configDir }, () => true);
    expect(await port.connect()).toEqual({ state: 'connected' });
    mkdirSync(staged);
    expect(await port.disconnect()).toEqual({ state: 'disconnectFailed' });
    // The removal guide can lead the user to switch MCP off while the managed row is still there.
    const config = JSON.parse(readFileSync(path, 'utf8'));
    config.mcp.enabled = false;
    writeFileSync(path, JSON.stringify(config));
    expect(port.status()).toBe('disconnectFailed');
    rmdirSync(staged);
    expect(await port.disconnect()).toEqual({ state: 'disabled' });
    const after = JSON.parse(readFileSync(path, 'utf8'));
    expect(after.mcp.enabled).toBe(false);
    expect((after.mcp.servers ?? []).filter((row: { id?: string }) => row?.id === studioServerKey)).toHaveLength(0);
    expect(port.status()).toBe('disabled');
  } finally { rmSync(configDir, { recursive: true, force: true }); }
});
