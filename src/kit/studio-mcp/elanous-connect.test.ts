import { buildStudioMcpBundle } from '../../../apps/desktop/scripts/build-main.js';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { reloadUserConfig } from '../../user-config.js';
import { seatsFile } from '../compute-grant/client.js';
import { resolveStudioMcpServer } from './locate.js';
import * as studio from './connect.js';

let configDir: string;
let path: string;
beforeEach(() => {
  // macOS 의 tmpdir(/var/folders · /var/tmp)은 /private 로 가는 링크다 — 자식 프로세스의 process.cwd() 는 실경로를 돌려주므로 기대값도 실경로로 맞춘다.
  configDir = realpathSync(mkdtempSync(join(tmpdir(), 'studio-connect-')));
  path = join(configDir, 'config.json');
});
afterEach(() => rmSync(configDir, { recursive: true, force: true }));

test('one managed stdio entry, four grants, exact restore including CRLF', async () => {
  const original = '{ "custom": true, "mcp": {"servers":[{"id":"existing","command":["other"]}]} }\r\n';
  writeFileSync(path, original);
  expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: true, changed: true });
  expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: true, changed: false });
  const servers = reloadUserConfig(path).mcp?.servers;
  expect(servers?.map(row => row.id)).toEqual(['existing', studio.studioServerKey]);
  expect(servers?.at(-1)).toMatchObject({
    enabled: true, transport: 'stdio', command: [process.execPath, expect.stringMatching(/entry\.ts$/), '--seats', seatsFile(configDir)],
    authorizedTools: ['gen3d', 'open.in_atelier', 'booth.place', 'panel.generate'],
  });
  expect(await studio.disconnectElanousStudio({ configDir })).toMatchObject({ restored: true });
  expect(readFileSync(path, 'utf8')).toBe(original);
});

for (const scope of ['global', 'server']) {
  test(`reconnect refuses disabled MCP (${scope}) without writing and succeeds after re-enable`, async () => {
    expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: true, changed: true });
    const edited = JSON.parse(readFileSync(path, 'utf8'));
    const target = scope === 'global' ? edited.mcp : edited.mcp.servers[0];
    target.enabled = false;
    const disabled = JSON.stringify(edited) + '\r\n';
    writeFileSync(path, disabled);
    expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: false, code: 'mcp-disabled' });
    expect(readFileSync(path, 'utf8')).toBe(disabled);

    target.enabled = true;
    const enabled = JSON.stringify(edited);
    writeFileSync(path, enabled);
    expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: true, changed: false });
    expect(readFileSync(path, 'utf8')).toBe(enabled);
  });
}

test('manual id is never adopted', async () => {
  const original = JSON.stringify({ mcp: { servers: [{ id: studio.studioServerKey, command: ['manual'] }] } });
  writeFileSync(path, original);
  expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: false, code: 'server-key-taken' });
  expect(await studio.disconnectElanousStudio({ configDir })).toMatchObject({ restored: false });
  expect(readFileSync(path, 'utf8')).toBe(original);
});

test('missing server refuses before creating any files', async () => {
  expect(await studio.connectElanousStudio({ configDir, locate: { execPath: process.execPath, repoRoot: configDir } }))
    .toMatchObject({ ok: false, code: 'server-missing' });
  expect(readdirSync(configDir)).toEqual([]);
});

test('a new config disappears on undo, later user edits are protected', async () => {
  await studio.connectElanousStudio({ configDir });
  expect((await studio.disconnectElanousStudio({ configDir })).restored).toBe(true);
  expect(existsSync(path)).toBe(false);
  await studio.connectElanousStudio({ configDir });
  const edited = JSON.parse(readFileSync(path, 'utf8'));
  edited.custom = 'keep';
  const other = { id: 'other', command: ['custom'] };
  edited.mcp.servers.push(other);
  writeFileSync(path, JSON.stringify(edited));
  expect((await studio.disconnectElanousStudio({ configDir })).restored).toBe(true);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ ...edited, stateGeneration: 2, mcp: { servers: [other] } });
});

test('an edited managed command is refused with guidance', async () => {
  await studio.connectElanousStudio({ configDir });
  const edited = JSON.parse(readFileSync(path, 'utf8'));
  edited.mcp.servers[0].command = ['mine'];
  writeFileSync(path, JSON.stringify(edited));
  expect(await studio.disconnectElanousStudio({ configDir, locale: 'ko' }))
    .toMatchObject({ restored: false, code: 'server-edited', message: expect.stringContaining(studio.studioServerKey) });
  expect(readFileSync(path, 'utf8')).toBe(JSON.stringify(edited));
});

test('packaged process without Bun uses the same executable and arguments as Codex', async () => {
  const execPath = join(configDir, 'product.exe');
  const resourcesPath = join(configDir, 'resources');
  mkdirSync(join(resourcesPath, 'studio-mcp'), { recursive: true });
  writeFileSync(execPath, '');
  await buildStudioMcpBundle(join(resourcesPath, 'studio-mcp'));
  const located = resolveStudioMcpServer({ execPath, resourcesPath });
  if ('missing' in located) throw new Error('Codex fixture missing');
  const spec = studio.studioServerSpec(located.command, located.entry, { seatsPath: seatsFile(configDir) });
  const program = `
    import { connectElanousStudio } from ${JSON.stringify(join(import.meta.dirname, 'connect.ts'))};
    Object.defineProperty(process, 'execPath', { value: ${JSON.stringify(execPath)} });
    Object.defineProperty(process, 'resourcesPath', { value: ${JSON.stringify(resourcesPath)} });
    Object.defineProperty(process, 'versions', { value: { ...process.versions, bun: undefined } });
    console.log(JSON.stringify(await connectElanousStudio({ configDir: process.cwd() })));
  `;
  const child = Bun.spawn([process.execPath, '--eval', program], {
    cwd: configDir, env: { PATH: '', HOME: configDir, USERPROFILE: configDir }, stdout: 'pipe', stderr: 'inherit',
  });
  expect(await child.exited).toBe(0);
  expect(JSON.parse(await new Response(child.stdout).text())).toMatchObject({ ok: true });
  expect(JSON.parse(readFileSync(path, 'utf8')).mcp.servers[0].env).toEqual(spec.env);
  expect(reloadUserConfig(path).mcp?.servers[0]).toMatchObject({ env: spec.env });
  expect(JSON.parse(readFileSync(path, 'utf8')).mcp.servers[0].command).toEqual([spec.command, ...spec.args]);
});

for (const stage of ['backup-temp', 'backup', 'ledger-temp', 'ledger', 'config']) {
  test(`retry after interruption at ${stage} restores original bytes`, async () => {
    const original = '{ "custom": true }\r\n';
    writeFileSync(path, original);
    let stopped = false;
    const result = await studio.connectElanousStudio({ configDir, afterWrite(step) {
      if (step === stage) { stopped = true; throw new Error('interrupted'); }
    } });
    expect(stopped).toBe(true);
    expect(result.ok).toBe(false);
    const interrupted = readFileSync(path, 'utf8');
    expect((await studio.connectElanousStudio({ configDir })).ok).toBe(true);
    expect([original, readFileSync(path, 'utf8')]).toContain(interrupted);
    expect((await studio.disconnectElanousStudio({ configDir })).restored).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(readdirSync(configDir)).toEqual(['config.json']);
  });
}

test('retry clears legacy empty ownership reservations before committing', async () => {
  const original = '{ "custom": true }\r\n';
  writeFileSync(path, original);
  const ledger = join(configDir, `.eln-mcp-${studio.studioServerKey}.json`);
  writeFileSync(ledger, '');
  writeFileSync(ledger + '.bak', '');
  expect((await studio.connectElanousStudio({ configDir })).ok).toBe(true);
  expect((await studio.disconnectElanousStudio({ configDir })).restored).toBe(true);
  expect(readFileSync(path, 'utf8')).toBe(original);
});

test('installed bundle starts with the argv persisted for Nexus and lists the granted commands', async () => {
  const resourcesPath = join(configDir, 'resources');
  await buildStudioMcpBundle(join(resourcesPath, 'studio-mcp'));
  const token = 'egs_' + crypto.randomUUID();
  const seats = seatsFile(configDir);
  mkdirSync(dirname(seats), { recursive: true });
  writeFileSync(seats, JSON.stringify({ seats: [], pending: [], token }), { mode: 0o600 });
  const locate = { execPath: process.execPath, resourcesPath };
  expect((await studio.connectElanousStudio({ configDir, locate })).ok).toBe(true);
  const server = reloadUserConfig(path).mcp?.servers[0];
  if (server?.transport !== 'stdio') throw new Error('Expected stdio');
  expect(readFileSync(path, 'utf8').includes(token)).toBe(false);
  const child = Bun.spawn(server.command, {
    cwd: configDir, stdin: new Blob([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n']),
    stdout: 'pipe', stderr: 'pipe',
  });
  const [output, logs] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect((output + logs).includes(token)).toBe(false);
  expect(await child.exited).toBe(0);
  const names = JSON.parse(output).result.tools.map((tool: { name: string }) => tool.name);
  expect(names).toEqual(expect.arrayContaining(server.authorizedTools!));
});

test('disabled MCP and malformed config are left untouched', async () => {
  for (const [original, code] of [['{"mcp":{"enabled":false}}', 'mcp-disabled'], ['{', 'config-error']] as const) {
    writeFileSync(path, original);
    expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: false, code });
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(readdirSync(configDir)).toEqual(['config.json']);
  }
});

const symlinkSkipReason = (() => {
  if (process.platform !== 'win32') return null;
  const probeDir = mkdtempSync(join(tmpdir(), 'studio-symlink-probe-'));
  try {
    const target = join(probeDir, 'target.json');
    writeFileSync(target, '{}');
    symlinkSync(target, join(probeDir, 'link.json'), 'file');
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EPERM') return 'skipped on Windows: EPERM creating symlink';
    throw error;
  } finally {
    rmSync(probeDir, { recursive: true, force: true });
  }
})();

const symlinkTest = (name: string, fn: () => void | Promise<void>) => (
  symlinkSkipReason ? test.skip(`${name} (${symlinkSkipReason})`, fn) : test(name, fn)
);

symlinkTest('config.json symlink to another folder stays a symlink on connect, reconnect, and CRLF restore', async () => {
  const dotfilesDir = realpathSync(mkdtempSync(join(tmpdir(), 'studio-dotfiles-')));
  try {
    const target = join(dotfilesDir, 'elanous-config.json');
    const original = '{ "custom": true, "mcp": {"servers":[{"id":"existing","command":["other"]}]} }\r\n';
    writeFileSync(target, original);
    symlinkSync(target, path, process.platform === 'win32' ? 'file' : undefined);

    expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: true, changed: true });
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(realpathSync(path)).toBe(target);
    expect(reloadUserConfig(target).mcp?.servers.map(row => row.id)).toEqual(['existing', studio.studioServerKey]);
    expect(readdirSync(dotfilesDir)).toEqual(['elanous-config.json']);

    expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: true, changed: false });
    expect(lstatSync(path).isSymbolicLink()).toBe(true);

    expect(await studio.disconnectElanousStudio({ configDir })).toMatchObject({ restored: true });
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe(original);
    expect(readdirSync(configDir)).toEqual(['config.json']);
    expect(readdirSync(dotfilesDir)).toEqual(['elanous-config.json']);

    // User edits after connect also preserve the symlink when disconnecting.
    expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: true, changed: true });
    const edited = JSON.parse(readFileSync(target, 'utf8'));
    edited.custom = 'edited';
    writeFileSync(target, JSON.stringify(edited));
    expect(await studio.disconnectElanousStudio({ configDir })).toMatchObject({ restored: true });
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(target, 'utf8'))).toMatchObject({
      custom: 'edited',
      mcp: { servers: [{ id: 'existing', command: ['other'] }] },
    });
  } finally {
    rmSync(dotfilesDir, { recursive: true, force: true });
  }
});

symlinkTest('symlinked config folder gives the same state with no duplicate entry across link and real paths', async () => {
  const linkRoot = realpathSync(mkdtempSync(join(tmpdir(), 'studio-dirlink-')));
  try {
    const linkDir = join(linkRoot, 'elanous-link');
    symlinkSync(configDir, linkDir, process.platform === 'win32' ? 'dir' : undefined);
    const original = '{ "custom": true, "mcp": {"servers":[{"id":"existing","command":["other"]}]} }\r\n';
    writeFileSync(path, original);

    expect(await studio.connectElanousStudio({ configDir: linkDir })).toMatchObject({ ok: true, changed: true });
    expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: true, changed: false });
    const serversFromLink = reloadUserConfig(path).mcp?.servers;
    expect(serversFromLink?.map(row => row.id)).toEqual(['existing', studio.studioServerKey]);
    expect(serversFromLink?.at(-1)).toMatchObject({
      command: [process.execPath, expect.stringMatching(/entry\.ts$/), '--seats', seatsFile(configDir)],
    });
    expect(await studio.disconnectElanousStudio({ configDir })).toMatchObject({ restored: true });
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(lstatSync(linkDir).isSymbolicLink()).toBe(true);

    expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: true, changed: true });
    expect(await studio.connectElanousStudio({ configDir: linkDir })).toMatchObject({ ok: true, changed: false });
    expect(reloadUserConfig(path).mcp?.servers.map(row => row.id)).toEqual(['existing', studio.studioServerKey]);
    expect(await studio.disconnectElanousStudio({ configDir: linkDir })).toMatchObject({ restored: true });
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(lstatSync(linkDir).isSymbolicLink()).toBe(true);
  } finally {
    rmSync(linkRoot, { recursive: true, force: true });
  }
});

symlinkTest('dangling config.json symlink refuses with config-error before creating any file or folder', async () => {
  const missingRoot = realpathSync(mkdtempSync(join(tmpdir(), 'studio-missing-')));
  try {
    const missingTarget = join(missingRoot, 'nested', 'missing-config.json');
    symlinkSync(missingTarget, path, process.platform === 'win32' ? 'file' : undefined);

    expect(await studio.connectElanousStudio({ configDir })).toMatchObject({ ok: false, code: 'config-error' });
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(missingRoot, 'nested'))).toBe(false);
    expect(readdirSync(configDir)).toEqual(['config.json']);
    expect(readdirSync(missingRoot)).toEqual([]);

    expect(await studio.disconnectElanousStudio({ configDir })).toMatchObject({ restored: false });
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readdirSync(configDir)).toEqual(['config.json']);

    const danglingDir = join(missingRoot, 'dangling-config-dir');
    symlinkSync(join(missingRoot, 'absent-dir'), danglingDir, process.platform === 'win32' ? 'dir' : undefined);
    expect(await studio.connectElanousStudio({ configDir: danglingDir })).toMatchObject({ ok: false, code: 'config-error' });
    expect(lstatSync(danglingDir).isSymbolicLink()).toBe(true);
    expect(existsSync(join(missingRoot, 'absent-dir'))).toBe(false);
    expect(readdirSync(missingRoot)).toEqual(['dangling-config-dir']);
  } finally {
    rmSync(missingRoot, { recursive: true, force: true });
  }
});
