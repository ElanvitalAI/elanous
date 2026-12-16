import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync as realRenameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import {
  claudeDesktopConfigPath,
  claudeDesktopPolicy,
  claudeRefusalMessage,
  claudeStatus,
  connectClaude,
  disconnectClaude,
  resolveClaudeDesktop,
  type ClaudeDesktopDeps,
} from './claude-desktop.js';
import { studioServerKey, studioServerSpec } from './connect.js';

function withTempDir<T>(prefix: string, fn: (dir: string) => Promise<T> | T): Promise<T> | T {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  try {
    const res = fn(dir);
    if (res && typeof (res as Promise<T>).finally === 'function') {
      return (res as Promise<T>).finally(cleanup);
    }
    cleanup();
    return res;
  } catch (err) {
    cleanup();
    throw err;
  }
}

test('resolves Claude Desktop config path for macOS, Windows standard, and Windows Store (MSIX)', () => {
  // macOS
  const mac = resolveClaudeDesktop({
    platform: 'darwin',
    home: '/Users/student',
    env: {},
    fs: {
      existsSync: (p) => p === '/Applications/Claude.app',
      isDirectory: () => false,
      readdirSync: () => [],
    },
  });
  expect(mac.installed).toBe(true);
  expect(mac.flavor).toBe('darwin');
  expect(mac.configPath).toBe('/Users/student/Library/Application Support/Claude/claude_desktop_config.json');

  // Windows standard (%APPDATA%\Claude)
  const winEnv = {
    USERPROFILE: 'C:\\Users\\student',
    APPDATA: 'C:\\Users\\student\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\student\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
  };
  const winStd = resolveClaudeDesktop({
    platform: 'win32',
    home: 'C:\\Users\\student',
    env: winEnv,
    fs: {
      existsSync: (p) => p === 'C:\\Users\\student\\AppData\\Local\\AnthropicClaude\\claude.exe',
      isDirectory: () => false,
      readdirSync: () => [],
    },
  });
  expect(winStd.installed).toBe(true);
  expect(winStd.flavor).toBe('win32');
  expect(winStd.configPath).toBe('C:\\Users\\student\\AppData\\Roaming\\Claude\\claude_desktop_config.json');
  expect(claudeDesktopConfigPath({
    platform: 'win32',
    home: 'C:\\Users\\student',
    env: winEnv,
    fs: {
      existsSync: () => false,
      isDirectory: () => false,
      readdirSync: () => [],
    },
  })).toBe('C:\\Users\\student\\AppData\\Roaming\\Claude\\claude_desktop_config.json');

  // Windows Store (MSIX): %LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude\ wins when LocalCache exists
  const packagesDir = 'C:\\Users\\student\\AppData\\Local\\Packages';
  const pkgDir = `${packagesDir}\\Claude_pzs8sxrjxfjjc`;
  const msixConfigDir = `${pkgDir}\\LocalCache\\Roaming\\Claude`;
  const winMsix = resolveClaudeDesktop({
    platform: 'win32',
    home: 'C:\\Users\\student',
    env: winEnv,
    fs: {
      existsSync: (p) => p === packagesDir || p === pkgDir || p === msixConfigDir,
      isDirectory: (p) => p === packagesDir || p === pkgDir || p === msixConfigDir,
      readdirSync: (p) => (p === packagesDir ? ['Microsoft.WindowsNotepad_8wekyb3d8bbwe', 'Claude_pzs8sxrjxfjjc'] : []),
    },
  });
  expect(winMsix.installed).toBe(true);
  expect(winMsix.flavor).toBe('msix');
  expect(winMsix.configPath).toBe(`${msixConfigDir}\\claude_desktop_config.json`);
});

test('absent Claude Desktop reports not-installed and connect refuses without creating files', () => withTempDir('claude-absent-', async (home) => {
  const kitDeps: ClaudeDesktopDeps = {
    home,
    systemRoot: home,
    platform: 'darwin',
    env: { HOME: home },
  };
  expect(await claudeStatus({ kitDeps })).toEqual({ status: 'not-installed' });
  const res = await connectClaude('atelier', {
    kitDeps,
    command: process.execPath,
    entry: join(home, 'entry.ts'),
    locale: 'ko',
  });
  expect(res).toEqual({
    ok: false,
    code: 'not-installed',
    message: claudeRefusalMessage('not-installed', 'ko'),
    owners: [],
  });
  const cfgPath = claudeDesktopConfigPath(kitDeps)!;
  expect(existsSync(cfgPath)).toBe(false);
}));

test('connect adds only elanous-studio from studioServerSpec, preserves other keys, servers, CRLF byte-for-byte, and contains zero secrets', () => withTempDir('claude-preserve-', async (home) => {
  const appData = join(home, 'AppData', 'Roaming');
  const localAppData = join(home, 'AppData', 'Local');
  const claudeDir = join(appData, 'Claude');
  mkdirSync(claudeDir, { recursive: true });
  const cfgPath = join(claudeDir, claudeDesktopPolicy.config_filename);

  const otherBlock = '    "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem"] }';
  const prefsLine = '  "preferences": { "theme": "dark", "fontSize": 14 },';
  const originalText = [
    '{',
    prefsLine,
    '  "mcpServers": {',
    otherBlock,
    '  }',
    '}',
    '',
  ].join('\r\n');
  const original = Buffer.from(originalText, 'utf8');
  writeFileSync(cfgPath, original);

  const kitDeps: ClaudeDesktopDeps = {
    home,
    systemRoot: home,
    platform: 'win32',
    env: {
      USERPROFILE: home,
      APPDATA: appData,
      LOCALAPPDATA: localAppData,
      ProgramFiles: join(home, 'Program Files'),
    },
  };
  const command = process.execPath;
  const entry = join(home, 'studio-mcp', 'entry.ts');
  const seatsPath = join(home, 'userData', 'seats.json');
  const expectedSpec = studioServerSpec(command, entry, { seatsPath });

  expect(await claudeStatus({ kitDeps })).toEqual({ status: 'disconnected' });
  const connected = await connectClaude('atelier', { kitDeps, command, entry, seatsPath });
  expect(connected).toEqual({ ok: true, changed: true, owners: ['atelier'] });
  expect(await claudeStatus({ kitDeps })).toEqual({
    status: 'connected',
    activeOwner: 'atelier',
    owners: ['atelier'],
  });

  const writtenText = readFileSync(cfgPath, 'utf8');
  // CRLF preserved across the whole file (no bare LF)
  expect(writtenText.includes('\r\n')).toBe(true);
  expect(writtenText.replaceAll('\r\n', '')).not.toContain('\n');
  // Other keys and other server preserved byte-for-byte
  expect(writtenText).toContain(prefsLine);
  expect(writtenText).toContain(otherBlock);

  const parsed = JSON.parse(writtenText) as {
    preferences: Record<string, unknown>;
    mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
  };
  expect(parsed.preferences).toEqual({ theme: 'dark', fontSize: 14 });
  expect(Object.keys(parsed.mcpServers)).toEqual(['filesystem', studioServerKey]);
  expect(parsed.mcpServers[studioServerKey]).toEqual({
    command: expectedSpec.command,
    args: expectedSpec.args,
    env: expectedSpec.env,
  });

  // Zero keys, tokens, or credit strings written
  for (const forbidden of ['apiKey', 'api_key', 'token', 'Bearer', 'sk-', 'msy_', 'egs_', 'credit', 'secret']) {
    expect(writtenText.toLowerCase()).not.toContain(forbidden.toLowerCase());
  }

  // Disconnect removes only our entry and restores exact original bytes
  const disconnected = await disconnectClaude('atelier', { kitDeps });
  expect(disconnected).toEqual({ ok: true, restored: true, owners: [] });
  expect(await claudeStatus({ kitDeps })).toEqual({ status: 'disconnected' });
  expect(readFileSync(cfgPath).equals(original)).toBe(true);
}));

test('connect creates missing config file and disconnect deletes it if nothing else remains, or keeps newly added servers', () => withTempDir('claude-created-', async (home) => {
  const appPath = join(home, 'Applications', 'Claude.app');
  mkdirSync(appPath, { recursive: true });
  const kitDeps: ClaudeDesktopDeps = {
    home,
    systemRoot: home,
    platform: 'darwin',
    env: { HOME: home },
  };
  const cfgPath = claudeDesktopConfigPath(kitDeps)!;
  expect(existsSync(cfgPath)).toBe(false);
  expect(await claudeStatus({ kitDeps })).toEqual({ status: 'disconnected' });

  const command = process.execPath;
  const entry = join(home, 'entry.ts');
  expect(await connectClaude('atelier', { kitDeps, command, entry })).toEqual({
    ok: true,
    changed: true,
    owners: ['atelier'],
  });
  expect(existsSync(cfgPath)).toBe(true);
  expect(await disconnectClaude('atelier', { kitDeps })).toEqual({ ok: true, restored: true, owners: [] });
  expect(existsSync(cfgPath)).toBe(false);

  // If user adds another server after we created the file, disconnect removes only ours and keeps the user's server
  expect((await connectClaude('atelier', { kitDeps, command, entry })).ok).toBe(true);
  const current = JSON.parse(readFileSync(cfgPath, 'utf8')) as { mcpServers: Record<string, unknown> };
  current.mcpServers['user-tool'] = { command: 'node', args: ['tool.js'] };
  writeFileSync(cfgPath, `${JSON.stringify(current, null, 2)}\n`);
  expect(await disconnectClaude('atelier', { kitDeps })).toEqual({ ok: true, restored: true, owners: [] });
  expect(existsSync(cfgPath)).toBe(true);
  const after = JSON.parse(readFileSync(cfgPath, 'utf8')) as { mcpServers: Record<string, unknown> };
  expect(Object.keys(after.mcpServers)).toEqual(['user-tool']);
}));

test('someone else using the same server key is refused in en/ko without modifying the file', () => withTempDir('claude-taken-', async (home) => {
  const claudeDir = join(home, 'Library', 'Application Support', 'Claude');
  mkdirSync(claudeDir, { recursive: true });
  const cfgPath = join(claudeDir, claudeDesktopPolicy.config_filename);
  const manual = Buffer.from(`{\r\n  "mcpServers": {\r\n    "${studioServerKey}": { "command": "custom-server" }\r\n  }\r\n}\r\n`);
  writeFileSync(cfgPath, manual);

  const kitDeps: ClaudeDesktopDeps = {
    home,
    systemRoot: home,
    platform: 'darwin',
    env: { HOME: home },
  };
  expect(await claudeStatus({ kitDeps })).toEqual({ status: 'manual-config' });

  const en = await connectClaude('atelier', { kitDeps, command: process.execPath, entry: join(home, 'entry.ts'), locale: 'en' });
  expect(en).toEqual({
    ok: false,
    code: 'server-key-taken',
    message: claudeRefusalMessage('server-key-taken', 'en'),
    owners: [],
  });
  const ko = await connectClaude('atelier', { kitDeps, command: process.execPath, entry: join(home, 'entry.ts'), locale: 'ko' });
  expect(ko).toEqual({
    ok: false,
    code: 'server-key-taken',
    message: claudeRefusalMessage('server-key-taken', 'ko'),
    owners: [],
  });
  expect(readFileSync(cfgPath).equals(manual)).toBe(true);
}));

test('write failure on read-only file and injected EBUSY fails cleanly, then retry succeeds', () => withTempDir('claude-write-fail-', async (home) => {
  const claudeDir = join(home, 'Library', 'Application Support', 'Claude');
  mkdirSync(claudeDir, { recursive: true });
  const cfgPath = join(claudeDir, claudeDesktopPolicy.config_filename);
  const original = Buffer.from('{\r\n  "mcpServers": {\r\n    "docs": { "command": "node" }\r\n  }\r\n}\r\n');
  writeFileSync(cfgPath, original);

  const command = process.execPath;
  const entry = join(home, 'entry.ts');

  // 1. Read-only file
  chmodSync(cfgPath, 0o444);
  try {
    const kitDeps: ClaudeDesktopDeps = {
      home,
      systemRoot: home,
      platform: 'darwin',
      env: { HOME: home },
    };
    const ro = await connectClaude('atelier', { kitDeps, command, entry, locale: 'ko' });
    expect(ro).toEqual({
      ok: false,
      code: 'config-error',
      message: claudeRefusalMessage('config-error', 'ko'),
      owners: [],
    });
    expect(readFileSync(cfgPath).equals(original)).toBe(true);
  } finally {
    chmodSync(cfgPath, 0o644);
  }

  // 2. Injected EBUSY on rename
  let failRename = true;
  let renameAttempts = 0;
  const busyDeps: ClaudeDesktopDeps = {
    home,
    systemRoot: home,
    platform: 'darwin',
    env: { HOME: home },
    wait: () => {},
    fs: {
      renameSync: (from, to) => {
        renameAttempts++;
        if (failRename) {
          const err = new Error('EBUSY: resource busy or locked') as NodeJS.ErrnoException;
          err.code = 'EBUSY';
          throw err;
        }
        return realRenameSync(from, to);
      },
    },
  };
  const busy = await connectClaude('atelier', { kitDeps: busyDeps, command, entry, locale: 'en' });
  expect(busy).toEqual({
    ok: false,
    code: 'config-error',
    message: claudeRefusalMessage('config-error', 'en'),
    owners: [],
  });
  expect(renameAttempts).toBeGreaterThan(1);
  expect(readFileSync(cfgPath).equals(original)).toBe(true);

  // Retry succeeds once EBUSY clears
  failRename = false;
  const retried = await connectClaude('atelier', { kitDeps: busyDeps, command, entry, locale: 'en' });
  expect(retried).toEqual({ ok: true, changed: true, owners: ['atelier'] });
  expect(await claudeStatus({ kitDeps: busyDeps })).toEqual({
    status: 'connected',
    activeOwner: 'atelier',
    owners: ['atelier'],
  });
  await disconnectClaude('atelier', { kitDeps: busyDeps });
  expect(readFileSync(cfgPath).equals(original)).toBe(true);
}));

test('preserves BOM, empty objects, configs without mcpServers, MSIX priority, multi-owner sharing, and rejects corrupt JSON', () => withTempDir('claude-edges-', async (home) => {
  const command = process.execPath;
  const entry = join(home, 'entry.ts');

  // 1. Config without mcpServers + UTF-8 BOM + CRLF
  const claudeDir = join(home, 'Library', 'Application Support', 'Claude');
  mkdirSync(claudeDir, { recursive: true });
  const cfgPath = join(claudeDir, claudeDesktopPolicy.config_filename);
  const noMcp = Buffer.from('\uFEFF{\r\n  "theme": "dark"\r\n}\r\n', 'utf8');
  writeFileSync(cfgPath, noMcp);
  const macDeps: ClaudeDesktopDeps = { home, systemRoot: home, platform: 'darwin', env: { HOME: home } };
  expect((await connectClaude('atelier', { kitDeps: macDeps, command, entry })).ok).toBe(true);
  expect(readFileSync(cfgPath, 'utf8').startsWith('\uFEFF')).toBe(true);
  expect(await disconnectClaude('atelier', { kitDeps: macDeps })).toEqual({ ok: true, restored: true, owners: [] });
  expect(readFileSync(cfgPath).equals(noMcp)).toBe(true);

  // 2. Empty object with interior whitespace
  const emptyObj = Buffer.from('{\r\n}\r\n', 'utf8');
  writeFileSync(cfgPath, emptyObj);
  expect((await connectClaude('atelier', { kitDeps: macDeps, command, entry })).ok).toBe(true);
  expect((await disconnectClaude('atelier', { kitDeps: macDeps })).ok).toBe(true);
  expect(readFileSync(cfgPath).equals(emptyObj)).toBe(true);

  // 3. Multi-owner sharing (elanous-desktop + atelier) with seats merge
  const seatsPath = join(home, 'seats.json');
  const withOther = Buffer.from('{\n  "mcpServers": {\n    "docs": { "command": "node" }\n  }\n}\n');
  writeFileSync(cfgPath, withOther);
  expect(await connectClaude('elanous-desktop', { kitDeps: macDeps, command, entry })).toEqual({
    ok: true,
    changed: true,
    owners: ['elanous-desktop'],
  });
  expect(await connectClaude('atelier', { kitDeps: macDeps, command, entry, seatsPath })).toEqual({
    ok: true,
    changed: true,
    owners: ['elanous-desktop', 'atelier'],
  });
  expect(await claudeStatus({ kitDeps: macDeps })).toEqual({
    status: 'connected',
    activeOwner: 'elanous-desktop',
    owners: ['elanous-desktop', 'atelier'],
  });
  expect(await disconnectClaude('elanous-desktop', { kitDeps: macDeps })).toEqual({
    ok: true,
    restored: false,
    owners: ['atelier'],
  });
  const afterFirstLeave = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
    mcpServers: Record<string, { args: string[] }>;
  };
  expect(afterFirstLeave.mcpServers[studioServerKey]?.args).toEqual([entry, '--seats', seatsPath]);
  expect(await disconnectClaude('atelier', { kitDeps: macDeps })).toEqual({
    ok: true,
    restored: true,
    owners: [],
  });
  expect(readFileSync(cfgPath).equals(withOther)).toBe(true);

  // 4. Corrupt JSON fails cleanly without overwriting
  const corrupt = Buffer.from('{ not valid json');
  writeFileSync(cfgPath, corrupt);
  expect(await claudeStatus({ kitDeps: macDeps })).toEqual({ status: 'config-error' });
  expect((await connectClaude('atelier', { kitDeps: macDeps, command, entry })).ok).toBe(false);
  expect(readFileSync(cfgPath).equals(corrupt)).toBe(true);

  // 5. Windows MSIX wins over standard %APPDATA%\Claude on disk
  const winRoot = join(home, 'win');
  const appData = join(winRoot, 'AppData', 'Roaming');
  const localAppData = join(winRoot, 'AppData', 'Local');
  const stdDir = join(appData, 'Claude');
  const msixDir = join(localAppData, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude');
  mkdirSync(stdDir, { recursive: true });
  mkdirSync(msixDir, { recursive: true });
  const stdCfg = join(stdDir, claudeDesktopPolicy.config_filename);
  const msixCfg = join(msixDir, claudeDesktopPolicy.config_filename);
  const stdOriginal = Buffer.from('{\r\n  "mcpServers": { "legacy": { "command": "node" } }\r\n}\r\n');
  const msixOriginal = Buffer.from('{\r\n  "mcpServers": {\r\n    "store-tool": { "command": "npx" }\r\n  }\r\n}\r\n');
  writeFileSync(stdCfg, stdOriginal);
  writeFileSync(msixCfg, msixOriginal);
  const winDeps: ClaudeDesktopDeps = {
    home: winRoot,
    systemRoot: winRoot,
    platform: 'win32',
    env: { USERPROFILE: winRoot, APPDATA: appData, LOCALAPPDATA: localAppData, ProgramFiles: join(winRoot, 'Program Files') },
  };
  expect(claudeDesktopConfigPath(winDeps)).toBe(msixCfg);
  expect((await connectClaude('atelier', { kitDeps: winDeps, command, entry })).ok).toBe(true);
  expect(readFileSync(stdCfg).equals(stdOriginal)).toBe(true);
  const msixParsed = JSON.parse(readFileSync(msixCfg, 'utf8')) as { mcpServers: Record<string, unknown> };
  expect(Object.keys(msixParsed.mcpServers)).toEqual(['store-tool', studioServerKey]);
  expect((await disconnectClaude('atelier', { kitDeps: winDeps })).ok).toBe(true);
  expect(readFileSync(msixCfg).equals(msixOriginal)).toBe(true);
}));

test('R1: disconnect refuses when user edited our entry, preserves edit, allows key-reordered entry, and drops unused ledger fields', () => withTempDir('claude-r1-', async (home) => {
  const claudeDir = join(home, 'Library', 'Application Support', 'Claude');
  mkdirSync(claudeDir, { recursive: true });
  const cfgPath = join(claudeDir, claudeDesktopPolicy.config_filename);
  const statePath = join(claudeDir, `${claudeDesktopPolicy.state_file_prefix}${studioServerKey}.json`);
  const original = Buffer.from('{\n  "mcpServers": {\n    "docs": { "command": "node" }\n  }\n}\n');
  writeFileSync(cfgPath, original);

  const kitDeps: ClaudeDesktopDeps = { home, systemRoot: home, platform: 'darwin', env: { HOME: home } };
  const command = process.execPath;
  const entry = join(home, 'entry.ts');

  expect((await connectClaude('atelier', { kitDeps, command, entry })).ok).toBe(true);
  const ledger = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>;
  expect(typeof ledger.entrySha).toBe('string');
  expect(ledger.written).toBeUndefined();
  expect(typeof ledger.original === 'object' && ledger.original !== null && 'sha' in ledger.original).toBe(false);

  // User manually edits our entry -> disconnect refuses without deleting or overwriting their edit.
  const current = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
    mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
  };
  current.mcpServers[studioServerKey] = {
    ...current.mcpServers[studioServerKey]!,
    env: { ...(current.mcpServers[studioServerKey]!.env ?? {}), CUSTOM_USER_FLAG: 'keep-me' },
  };
  const editedBytes = Buffer.from(`${JSON.stringify(current, null, 2)}\n`);
  writeFileSync(cfgPath, editedBytes);

  const discKo = await disconnectClaude('atelier', { kitDeps, locale: 'ko' });
  expect(discKo).toEqual({
    ok: false,
    code: 'server-edited',
    message: claudeRefusalMessage('server-edited', 'ko'),
    owners: ['atelier'],
  });
  expect(discKo.ok ? '' : discKo.message).not.toContain(studioServerKey);
  expect(readFileSync(cfgPath).equals(editedBytes)).toBe(true);

  const discEn = await disconnectClaude('atelier', { kitDeps, locale: 'en' });
  expect(discEn).toEqual({
    ok: false,
    code: 'server-edited',
    message: claudeRefusalMessage('server-edited', 'en'),
    owners: ['atelier'],
  });
  expect(discEn.ok ? '' : discEn.message).not.toContain(studioServerKey);

  // Reconnect also refuses without clobbering the user's manual edit.
  const reconn = await connectClaude('atelier', { kitDeps, command, entry, locale: 'ko' });
  expect(reconn.ok).toBe(false);
  expect(reconn.ok ? '' : reconn.code).toBe('server-key-taken');
  expect(readFileSync(cfgPath).equals(editedBytes)).toBe(true);

  // Reordering keys of our exact entry keeps the canonical hash identical, so disconnect succeeds.
  const spec = studioServerSpec(command, entry);
  const reordered = {
    mcpServers: {
      docs: { command: 'node' },
      [studioServerKey]: { env: spec.env, args: spec.args, command: spec.command },
    },
  };
  writeFileSync(cfgPath, `${JSON.stringify(reordered, null, 2)}\n`);
  expect(await disconnectClaude('atelier', { kitDeps })).toEqual({ ok: true, restored: true, owners: [] });
  const after = JSON.parse(readFileSync(cfgPath, 'utf8')) as { mcpServers: Record<string, unknown> };
  expect(Object.keys(after.mcpServers)).toEqual(['docs']);

  // Multi-owner disconnect also refuses with server-edited when user edited our entry.
  expect((await connectClaude('elanous-desktop', { kitDeps, command, entry })).ok).toBe(true);
  expect((await connectClaude('atelier', { kitDeps, command, entry, seatsPath: join(home, 'seats.json') })).ok).toBe(true);
  const multiEdited = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
    mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
  };
  multiEdited.mcpServers[studioServerKey] = {
    ...multiEdited.mcpServers[studioServerKey]!,
    args: [...multiEdited.mcpServers[studioServerKey]!.args, '--user-extra'],
  };
  const multiEditedBytes = Buffer.from(`${JSON.stringify(multiEdited, null, 2)}\n`);
  writeFileSync(cfgPath, multiEditedBytes);
  const multiDisc = await disconnectClaude('elanous-desktop', { kitDeps, locale: 'ko' });
  expect(multiDisc).toEqual({
    ok: false,
    code: 'server-edited',
    message: claudeRefusalMessage('server-edited', 'ko'),
    owners: ['elanous-desktop', 'atelier'],
  });
  expect(readFileSync(cfgPath).equals(multiEditedBytes)).toBe(true);
}));

test('R2: Windows resolution ignores empty MSIX remnant folders and prefers existing config files in policy order', () => withTempDir('claude-r2-', async (home) => {
  expect(claudeDesktopPolicy.win32_resolution_order).toEqual([
    'msix-config-file',
    'standard-config-file',
    'msix-config-dir',
    'standard-config-dir',
  ]);

  const appData = join(home, 'AppData', 'Roaming');
  const localAppData = join(home, 'AppData', 'Local');
  const emptyPkg = join(localAppData, 'Packages', 'Claude_pzs8sxrjxfjjc');
  mkdirSync(emptyPkg, { recursive: true });

  const winDeps: ClaudeDesktopDeps = {
    home,
    systemRoot: home,
    platform: 'win32',
    env: { USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, ProgramFiles: join(home, 'Program Files') },
  };

  // Empty remnant Packages\Claude_* folder alone is NOT evidence of installation.
  const emptyOnly = resolveClaudeDesktop(winDeps);
  expect(emptyOnly.installed).toBe(false);
  expect(emptyOnly.flavor).toBe('none');

  // Empty remnant + standard %APPDATA%\Claude\claude_desktop_config.json -> writes to standard!
  const stdDir = join(appData, 'Claude');
  mkdirSync(stdDir, { recursive: true });
  const stdCfg = join(stdDir, claudeDesktopPolicy.config_filename);
  const stdOriginal = Buffer.from('{\r\n  "mcpServers": {\r\n    "std-server": { "command": "node" }\r\n  }\r\n}\r\n');
  writeFileSync(stdCfg, stdOriginal);

  const withStdFile = resolveClaudeDesktop(winDeps);
  expect(withStdFile.installed).toBe(true);
  expect(withStdFile.flavor).toBe('win32');
  expect(withStdFile.configPath).toBe(stdCfg);

  const command = process.execPath;
  const entry = join(home, 'entry.ts');
  expect((await connectClaude('atelier', { kitDeps: winDeps, command, entry })).ok).toBe(true);
  const stdParsed = JSON.parse(readFileSync(stdCfg, 'utf8')) as { mcpServers: Record<string, unknown> };
  expect(Object.keys(stdParsed.mcpServers)).toEqual(['std-server', studioServerKey]);
  expect(readdirSync(emptyPkg)).toEqual([]);
  expect((await disconnectClaude('atelier', { kitDeps: winDeps })).ok).toBe(true);
  expect(readFileSync(stdCfg).equals(stdOriginal)).toBe(true);

  // MSIX LocalCache dir without config file + standard config file -> standard config file still wins.
  const msixDir = join(emptyPkg, 'LocalCache', 'Roaming', 'Claude');
  mkdirSync(msixDir, { recursive: true });
  const msixDirVsStdFile = resolveClaudeDesktop(winDeps);
  expect(msixDirVsStdFile.flavor).toBe('win32');
  expect(msixDirVsStdFile.configPath).toBe(stdCfg);

  // MSIX config file + standard config file -> MSIX config file wins.
  const msixCfg = join(msixDir, claudeDesktopPolicy.config_filename);
  writeFileSync(msixCfg, '{}');
  const bothFiles = resolveClaudeDesktop(winDeps);
  expect(bothFiles.flavor).toBe('msix');
  expect(bothFiles.configPath).toBe(msixCfg);

  // Remove both files (both dirs remain) -> MSIX LocalCache dir wins over standard dir.
  rmSync(msixCfg);
  rmSync(stdCfg);
  const bothDirs = resolveClaudeDesktop(winDeps);
  expect(bothDirs.installed).toBe(true);
  expect(bothDirs.flavor).toBe('msix');
  expect(bothDirs.configPath).toBe(msixCfg);
}));

test('E1: all Claude refusal messages in ko/en avoid exposing the internal server key', () => {
  for (const code of ['not-installed', 'server-key-taken', 'server-edited', 'config-error'] as const) {
    for (const locale of ['ko', 'en'] as const) {
      const msg = claudeRefusalMessage(code, locale);
      expect(msg.length).toBeGreaterThan(0);
      expect(msg).not.toContain(studioServerKey);
      expect(msg).not.toContain('{key}');
    }
  }
});

test('E2: EBUSY and EPERM rename failures leave no extra files in the Claude config directory', () => withTempDir('claude-e2-', async (home) => {
  const claudeDir = join(home, 'Library', 'Application Support', 'Claude');
  mkdirSync(claudeDir, { recursive: true });
  const cfgPath = join(claudeDir, claudeDesktopPolicy.config_filename);
  const original = Buffer.from('{\n  "mcpServers": {}\n}\n');
  writeFileSync(cfgPath, original);

  for (const errCode of ['EBUSY', 'EPERM'] as const) {
    const failDeps: ClaudeDesktopDeps = {
      home,
      systemRoot: home,
      platform: 'darwin',
      env: { HOME: home },
      wait: () => {},
      fs: {
        renameSync: () => {
          const err = new Error(`${errCode}: simulated lock`) as NodeJS.ErrnoException;
          err.code = errCode;
          throw err;
        },
      },
    };
    const res = await connectClaude('atelier', {
      kitDeps: failDeps,
      command: process.execPath,
      entry: join(home, 'entry.ts'),
      locale: 'ko',
    });
    expect(res.ok).toBe(false);
    expect(res.ok ? '' : res.code).toBe('config-error');
    expect(readFileSync(cfgPath).equals(original)).toBe(true);
    expect(readdirSync(claudeDir)).toEqual([claudeDesktopPolicy.config_filename]);
  }
}));

test('E3: concurrent config save between read and write retries once preserving external change, then fails if still changing', () => withTempDir('claude-e3-', async (home) => {
  const claudeDir = join(home, 'Library', 'Application Support', 'Claude');
  mkdirSync(claudeDir, { recursive: true });
  const cfgPath = join(claudeDir, claudeDesktopPolicy.config_filename);
  const command = process.execPath;
  const entry = join(home, 'entry.ts');

  // 1. Single concurrent save during connect -> re-read + apply preserves both Claude's save and our entry.
  writeFileSync(cfgPath, '{\n  "mcpServers": {}\n}\n');
  let injectedOnce = false;
  const retryOnceDeps: ClaudeDesktopDeps = {
    home,
    systemRoot: home,
    platform: 'darwin',
    env: { HOME: home },
    fs: {
      readFileSync: (p, enc) => {
        const text = readFileSync(p, enc);
        if (p === cfgPath && !injectedOnce) {
          injectedOnce = true;
          writeFileSync(cfgPath, '{\n  "claudeConcurrentSave": true,\n  "mcpServers": {}\n}\n');
        }
        return text;
      },
    },
  };
  const retried = await connectClaude('atelier', { kitDeps: retryOnceDeps, command, entry });
  expect(retried).toEqual({ ok: true, changed: true, owners: ['atelier'] });
  const merged = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
    claudeConcurrentSave?: boolean;
    mcpServers: Record<string, unknown>;
  };
  expect(merged.claudeConcurrentSave).toBe(true);
  expect(Object.hasOwn(merged.mcpServers, studioServerKey)).toBe(true);

  // 2. Disconnect with a concurrent save adding another server -> preserves the concurrently added server.
  let injectedDisconnectOnce = false;
  const discRetryDeps: ClaudeDesktopDeps = {
    home,
    systemRoot: home,
    platform: 'darwin',
    env: { HOME: home },
    fs: {
      readFileSync: (p, enc) => {
        const text = readFileSync(p, enc);
        if (p === cfgPath && !injectedDisconnectOnce) {
          injectedDisconnectOnce = true;
          const cur = JSON.parse(text) as { claudeConcurrentSave?: boolean; mcpServers: Record<string, unknown> };
          cur.mcpServers['added-by-claude'] = { command: 'npx' };
          writeFileSync(cfgPath, `${JSON.stringify(cur, null, 2)}\n`);
        }
        return text;
      },
    },
  };
  expect(await disconnectClaude('atelier', { kitDeps: discRetryDeps })).toEqual({ ok: true, restored: true, owners: [] });
  const afterDisc = JSON.parse(readFileSync(cfgPath, 'utf8')) as { mcpServers: Record<string, unknown> };
  expect(Object.keys(afterDisc.mcpServers)).toEqual(['added-by-claude']);

  // 3. Continuous concurrent saves during connect -> refuses with config-error without overwriting Claude's latest save.
  writeFileSync(cfgPath, '{\n  "seq": 0,\n  "mcpServers": {}\n}\n');
  let seq = 0;
  const alwaysChangingDeps: ClaudeDesktopDeps = {
    home,
    systemRoot: home,
    platform: 'darwin',
    env: { HOME: home },
    fs: {
      readFileSync: (p, enc) => {
        const text = readFileSync(p, enc);
        if (p === cfgPath) {
          seq++;
          writeFileSync(cfgPath, `{\n  "seq": ${seq},\n  "mcpServers": {}\n}\n`);
        }
        return text;
      },
    },
  };
  const failed = await connectClaude('atelier', { kitDeps: alwaysChangingDeps, command, entry, locale: 'ko' });
  expect(failed).toEqual({
    ok: false,
    code: 'config-error',
    message: claudeRefusalMessage('config-error', 'ko'),
    owners: [],
  });
  const latest = JSON.parse(readFileSync(cfgPath, 'utf8')) as { seq: number; mcpServers: Record<string, unknown> };
  expect(latest.seq).toBeGreaterThan(1);
  expect(Object.hasOwn(latest.mcpServers, studioServerKey)).toBe(false);
}));

test('E4: isolated Windows env without APPDATA/LOCALAPPDATA falls back to os.homedir() Windows defaults', () => {
  const osHome = homedir();
  const joinPath = /^[A-Za-z]:[\\/]|^\\\\/.test(osHome) ? win32.join : join;
  const expectedStdCfg = joinPath(osHome, 'AppData', 'Roaming', 'Claude', claudeDesktopPolicy.config_filename);
  const expectedPackages = joinPath(osHome, 'AppData', 'Local', 'Packages');
  const expectedMsixPkg = joinPath(expectedPackages, 'Claude_fallback');
  const expectedMsixDir = joinPath(expectedMsixPkg, 'LocalCache', 'Roaming', 'Claude');
  const expectedMsixCfg = joinPath(expectedMsixDir, claudeDesktopPolicy.config_filename);

  // Empty env and blank APPDATA/LOCALAPPDATA both fall back to os.homedir()
  for (const env of [{}, { APPDATA: '', LOCALAPPDATA: '', USERPROFILE: '', HOME: '' }] as const) {
    const std = resolveClaudeDesktop({
      platform: 'win32',
      env,
      fs: {
        existsSync: (p) => p === expectedStdCfg,
        isDirectory: () => false,
        readdirSync: () => [],
      },
    });
    expect(std.installed).toBe(true);
    expect(std.flavor).toBe('win32');
    expect(std.configPath).toBe(expectedStdCfg);

    const msix = resolveClaudeDesktop({
      platform: 'win32',
      env,
      fs: {
        existsSync: (p) => p === expectedPackages || p === expectedMsixPkg || p === expectedMsixDir || p === expectedMsixCfg,
        isDirectory: (p) => p === expectedPackages || p === expectedMsixPkg || p === expectedMsixDir,
        readdirSync: (p) => (p === expectedPackages ? ['Claude_fallback'] : []),
      },
    });
    expect(msix.installed).toBe(true);
    expect(msix.flavor).toBe('msix');
    expect(msix.configPath).toBe(expectedMsixCfg);
  }
});

test('C1/U1: Windows with no config file prefers installed standard Claude over leftover MSIX LocalCache dir, while MSIX-only stays MSIX', () => withTempDir('claude-win-remnant-', async (home) => {
  const command = process.execPath;
  const entry = join(home, 'entry.ts');

  // 1. Leftover MSIX LocalCache config dir + standard config dir + installed standard Claude (no config files anywhere) -> standard wins.
  const appData = join(home, 'AppData', 'Roaming');
  const localAppData = join(home, 'AppData', 'Local');
  const msixDir = join(localAppData, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude');
  const stdDir = join(appData, 'Claude');
  const stdExeDir = join(localAppData, 'AnthropicClaude');
  const stdExe = join(stdExeDir, 'claude.exe');
  mkdirSync(msixDir, { recursive: true });
  mkdirSync(stdDir, { recursive: true });
  mkdirSync(stdExeDir, { recursive: true });
  writeFileSync(stdExe, '');

  const stdCfg = join(stdDir, claudeDesktopPolicy.config_filename);
  const msixCfg = join(msixDir, claudeDesktopPolicy.config_filename);
  const winDeps: ClaudeDesktopDeps = {
    home,
    systemRoot: home,
    platform: 'win32',
    env: { USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, ProgramFiles: join(home, 'Program Files') },
  };

  const withStdDir = resolveClaudeDesktop(winDeps);
  expect(withStdDir.installed).toBe(true);
  expect(withStdDir.flavor).toBe('win32');
  expect(withStdDir.step).toBe('standard-config-dir');
  expect(withStdDir.configPath).toBe(stdCfg);
  expect(withStdDir.installPath).toBe(stdExe);

  expect(await connectClaude('atelier', { kitDeps: winDeps, command, entry })).toEqual({
    ok: true,
    changed: true,
    owners: ['atelier'],
  });
  expect(existsSync(stdCfg)).toBe(true);
  expect(existsSync(msixCfg)).toBe(false);
  const stdWritten = JSON.parse(readFileSync(stdCfg, 'utf8')) as { mcpServers: Record<string, unknown> };
  expect(Object.keys(stdWritten.mcpServers)).toEqual([studioServerKey]);
  expect(await disconnectClaude('atelier', { kitDeps: winDeps })).toEqual({ ok: true, restored: true, owners: [] });
  expect(existsSync(stdCfg)).toBe(false);

  // 2. Leftover MSIX LocalCache config dir + installed standard Claude BEFORE %APPDATA%\Claude exists -> still resolves to standard.
  rmSync(stdDir, { recursive: true, force: true });
  const freshStd = resolveClaudeDesktop(winDeps);
  expect(freshStd.installed).toBe(true);
  expect(freshStd.flavor).toBe('win32');
  expect(freshStd.step).toBe('standard-install');
  expect(freshStd.configPath).toBe(stdCfg);
  expect(freshStd.installPath).toBe(stdExe);
  expect((await connectClaude('atelier', { kitDeps: winDeps, command, entry })).ok).toBe(true);
  expect(existsSync(stdCfg)).toBe(true);
  expect(existsSync(msixCfg)).toBe(false);
  expect((await disconnectClaude('atelier', { kitDeps: winDeps })).ok).toBe(true);
  expect(existsSync(stdCfg)).toBe(false);

  // 3. MSIX-only machine (no config file, no standard exe, with or without WindowsApps alias) -> stays MSIX.
  rmSync(stdExe, { force: true });
  rmSync(stdDir, { recursive: true, force: true });
  const msixOnlyNoAlias = resolveClaudeDesktop(winDeps);
  expect(msixOnlyNoAlias.installed).toBe(true);
  expect(msixOnlyNoAlias.flavor).toBe('msix');
  expect(msixOnlyNoAlias.step).toBe('msix-config-dir');
  expect(msixOnlyNoAlias.configPath).toBe(msixCfg);

  const winAppsDir = join(localAppData, 'Microsoft', 'WindowsApps');
  mkdirSync(winAppsDir, { recursive: true });
  writeFileSync(join(winAppsDir, 'Claude.exe'), '');
  const msixOnlyWithAlias = resolveClaudeDesktop(winDeps);
  expect(msixOnlyWithAlias.installed).toBe(true);
  expect(msixOnlyWithAlias.flavor).toBe('msix');
  expect(msixOnlyWithAlias.step).toBe('msix-config-dir');
  expect(msixOnlyWithAlias.configPath).toBe(msixCfg);
  expect((await connectClaude('atelier', { kitDeps: winDeps, command, entry })).ok).toBe(true);
  expect(existsSync(msixCfg)).toBe(true);
  expect(existsSync(stdCfg)).toBe(false);
  expect((await disconnectClaude('atelier', { kitDeps: winDeps })).ok).toBe(true);
  expect(existsSync(msixCfg)).toBe(false);
}));

test('r2-1: Windows App Execution Alias (existsSync=false, statSync=EACCES, lstatSync=symlink) counts as MSIX install', () => {
  const winEnv = {
    USERPROFILE: 'C:\\Users\\student',
    APPDATA: 'C:\\Users\\student\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\student\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
  };
  const packagesDir = 'C:\\Users\\student\\AppData\\Local\\Packages';
  const pkgDir = `${packagesDir}\\Claude_pzs8sxrjxfjjc`;
  const msixConfigDir = `${pkgDir}\\LocalCache\\Roaming\\Claude`;
  const msixCfg = `${msixConfigDir}\\${claudeDesktopPolicy.config_filename}`;
  const stdConfigDir = 'C:\\Users\\student\\AppData\\Roaming\\Claude';
  const stdExe = 'C:\\Users\\student\\AppData\\Local\\AnthropicClaude\\claude.exe';
  const msixAlias = 'C:\\Users\\student\\AppData\\Local\\Microsoft\\WindowsApps\\Claude.exe';

  const makeErrno = (code: string, path: string): NodeJS.ErrnoException => {
    const err = new Error(`${code}: ${path}`) as NodeJS.ErrnoException;
    err.code = code;
    return err;
  };

  // Real Windows App Execution Alias: existsSync=false, statSync throws EACCES, lstatSync returns symlink.
  // Even when a leftover standard claude.exe and %APPDATA%\Claude exist, MSIX must NOT be skipped.
  const dirs = new Set([packagesDir, pkgDir, msixConfigDir, stdConfigDir]);
  const resolved = resolveClaudeDesktop({
    platform: 'win32',
    home: 'C:\\Users\\student',
    env: winEnv,
    fs: {
      existsSync: (p) => dirs.has(p) || p === stdExe,
      statSync: (p) => {
        if (p === msixAlias) throw makeErrno('EACCES', p);
        if (dirs.has(p)) return { isDirectory: () => true };
        if (p === stdExe) return { isDirectory: () => false };
        throw makeErrno('ENOENT', p);
      },
      lstatSync: (p) => {
        if (p === msixAlias) return { isSymbolicLink: () => true };
        if (dirs.has(p) || p === stdExe) return { isSymbolicLink: () => false };
        throw makeErrno('ENOENT', p);
      },
      isDirectory: (p) => dirs.has(p),
      readdirSync: (p) => (p === packagesDir ? ['Claude_pzs8sxrjxfjjc'] : []),
    },
  });

  expect(resolved.installed).toBe(true);
  expect(resolved.flavor).toBe('msix');
  expect(resolved.step).toBe('msix-config-dir');
  expect(resolved.configDir).toBe(msixConfigDir);
  expect(resolved.configPath).toBe(msixCfg);

  // r2d M1: the alias fallback is only for MSIX alias candidates. A broken symlink (stat ENOENT) at the standard
  // install path, or an EACCES entry that is not a link, is not an install — no config is created for a missing Claude.
  const brokenStd = resolveClaudeDesktop({
    platform: 'win32',
    home: 'C:\\Users\\student',
    env: winEnv,
    fs: {
      existsSync: () => false,
      statSync: (p) => { throw makeErrno(p === stdExe ? 'EACCES' : 'ENOENT', p); },
      lstatSync: (p) => {
        if (p === stdExe) return { isSymbolicLink: () => true };
        throw makeErrno('ENOENT', p);
      },
      isDirectory: () => false,
      readdirSync: () => [],
    },
  });
  expect(brokenStd.installed).toBe(false);
  expect(brokenStd.installPath ?? null).toBeNull();

  const brokenMsixAlias = resolveClaudeDesktop({
    platform: 'win32',
    home: 'C:\\Users\\student',
    env: winEnv,
    fs: {
      existsSync: () => false,
      statSync: (p) => { throw makeErrno('ENOENT', p); },
      lstatSync: (p) => {
        if (p === msixAlias) return { isSymbolicLink: () => true };
        throw makeErrno('ENOENT', p);
      },
      isDirectory: () => false,
      readdirSync: () => [],
    },
  });
  expect(brokenMsixAlias.installed).toBe(false);

  const brokenMac = resolveClaudeDesktop({
    platform: 'darwin',
    home: '/Users/student',
    env: {},
    fs: {
      existsSync: () => false,
      statSync: (p) => { throw makeErrno('ENOENT', p); },
      lstatSync: () => ({ isSymbolicLink: () => true }),
      isDirectory: () => false,
      readdirSync: () => [],
    },
  });
  expect(brokenMac.installed).toBe(false);
  expect(brokenMac.installPath ?? null).toBeNull();
});

test('r2-2: MSIX-only machine before first launch (Packages\\Claude_* without LocalCache\\Roaming\\Claude) resolves consistently to MSIX', () => withTempDir('claude-msix-first-launch-', async (home) => {
  const appData = join(home, 'AppData', 'Roaming');
  const localAppData = join(home, 'AppData', 'Local');
  const pkgDir = join(localAppData, 'Packages', 'Claude_pzs8sxrjxfjjc');
  const msixConfigDir = join(pkgDir, 'LocalCache', 'Roaming', 'Claude');
  const msixCfg = join(msixConfigDir, claudeDesktopPolicy.config_filename);
  const msixState = join(msixConfigDir, `${claudeDesktopPolicy.state_file_prefix}${studioServerKey}.json`);
  const stdCfg = join(appData, 'Claude', claudeDesktopPolicy.config_filename);
  const winAppsDir = join(localAppData, 'Microsoft', 'WindowsApps');
  const msixAlias = join(winAppsDir, 'Claude.exe');

  mkdirSync(pkgDir, { recursive: true });
  mkdirSync(winAppsDir, { recursive: true });
  writeFileSync(msixAlias, '');

  const winDeps: ClaudeDesktopDeps = {
    home,
    systemRoot: home,
    platform: 'win32',
    env: { USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, ProgramFiles: join(home, 'Program Files') },
  };

  const resolved = resolveClaudeDesktop(winDeps);
  expect(resolved.installed).toBe(true);
  expect(resolved.flavor).toBe('msix');
  expect(resolved.step).toBe('msix-install');
  expect(resolved.configDir).toBe(msixConfigDir);
  expect(resolved.configPath).toBe(msixCfg);
  expect(resolved.statePath).toBe(msixState);
  expect(resolved.installPath).toBe(msixAlias);

  const command = process.execPath;
  const entry = join(home, 'entry.ts');
  expect(await connectClaude('atelier', { kitDeps: winDeps, command, entry })).toEqual({
    ok: true,
    changed: true,
    owners: ['atelier'],
  });
  expect(existsSync(msixCfg)).toBe(true);
  expect(existsSync(stdCfg)).toBe(false);
  expect(await disconnectClaude('atelier', { kitDeps: winDeps })).toEqual({ ok: true, restored: true, owners: [] });
  expect(existsSync(msixCfg)).toBe(false);

  // Without any Packages\Claude_* directory, msix-install still keeps flavor='msix' and never falls back to standard path.
  rmSync(pkgDir, { recursive: true, force: true });
  const aliasWithoutPkg = resolveClaudeDesktop(winDeps);
  expect(aliasWithoutPkg.installed).toBe(true);
  expect(aliasWithoutPkg.flavor).toBe('msix');
  expect(aliasWithoutPkg.step).toBe('msix-install');
  expect(aliasWithoutPkg.configDir).toBeNull();
  expect(aliasWithoutPkg.configPath).toBeNull();
  expect(aliasWithoutPkg.statePath).toBeNull();
  expect(aliasWithoutPkg.installPath).toBe(msixAlias);
}));
