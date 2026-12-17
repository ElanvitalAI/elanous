import { expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { studioFixture } from '../../ux-sim/sim-world/desktop/atelier-mcp-surface-min.js';
import * as studio from './connect.js';
import { codexMcpStatePath } from '../compute-grant/codex-mcp-setup.js';

test('Codex status follows the shared registration through the real kit and restores exact bytes', () => studioFixture(async ({ path, desktopDeps, atelierDeps }) => {
  const original = await readFile(path);
  expect(await studio.codexStatus(desktopDeps)).toEqual({ status: 'disconnected' });
  expect(await studio.connectCodex('elanous-desktop', desktopDeps)).toEqual({
    ok: true, changed: true, owners: ['elanous-desktop'],
  });
  expect(await studio.connectCodex('atelier', atelierDeps)).toEqual({
    ok: true, changed: false, owners: ['elanous-desktop', 'atelier'],
  });
  expect(await studio.codexStatus({ kitDeps: desktopDeps.kitDeps })).toEqual({
    status: 'connected', activeOwner: 'elanous-desktop', owners: ['elanous-desktop', 'atelier'],
  });
  expect(await studio.disconnectCodex('elanous-desktop', desktopDeps)).toEqual({
    restored: false, owners: ['atelier'],
  });
  expect(await studio.codexStatus(atelierDeps)).toEqual({
    status: 'connected', activeOwner: 'atelier', owners: ['atelier'],
  });
  expect(await studio.disconnectCodex('atelier', atelierDeps)).toEqual({
    restored: true, owners: [],
  });
  expect(await studio.codexStatus(desktopDeps)).toEqual({ status: 'disconnected' });
  expect(await readFile(path)).toEqual(original);
}));

test('codexStatus reports the second owner as active when it takes over the registered command', () => studioFixture(async ({ desktopCommand, desktopDeps, atelierDeps }) => {
  expect(await studio.connectCodex('elanous-desktop', desktopDeps)).toEqual({
    ok: true, changed: true, owners: ['elanous-desktop'],
  });
  expect(await studio.connectCodex('atelier', atelierDeps)).toEqual({
    ok: true, changed: false, owners: ['elanous-desktop', 'atelier'],
  });
  expect(await studio.codexStatus({ kitDeps: atelierDeps.kitDeps })).toEqual({
    status: 'connected', activeOwner: 'elanous-desktop', owners: ['elanous-desktop', 'atelier'],
  });
  await rm(desktopCommand);
  expect(await studio.connectCodex('atelier', atelierDeps)).toEqual({
    ok: true, changed: true, owners: ['elanous-desktop', 'atelier'],
  });
  expect(await studio.codexStatus({ kitDeps: atelierDeps.kitDeps })).toEqual({
    status: 'connected', activeOwner: 'atelier', owners: ['elanous-desktop', 'atelier'],
  });
}));

test('without the owner sidecar (an older install) a two-owner takeover reports unknown instead of the first owner', () => studioFixture(async ({ desktopCommand, desktopDeps, atelierDeps }) => {
  expect((await studio.connectCodex('elanous-desktop', desktopDeps)).ok).toBe(true);
  expect((await studio.connectCodex('atelier', atelierDeps)).ok).toBe(true);
  await rm(desktopCommand);
  expect(await studio.connectCodex('atelier', atelierDeps)).toEqual({
    ok: true, changed: true, owners: ['elanous-desktop', 'atelier'],
  });
  const sidecar = codexMcpStatePath(studio.studioServerKey, atelierDeps.kitDeps).replace(/\.json$/, '') + '.owners.json';
  await rm(sidecar, { force: true });
  expect(await studio.codexStatus({ kitDeps: atelierDeps.kitDeps })).toEqual({
    status: 'connected', activeOwner: 'unknown', owners: ['elanous-desktop', 'atelier'],
  });
}));

test('without the owner sidecar an older desktop registration joined by Atelier with the same executable reports unknown', () => studioFixture(async ({ desktopCommand, desktopDeps, atelierDeps }) => {
  expect((await studio.connectCodex('elanous-desktop', desktopDeps)).ok).toBe(true);
  const sidecar = codexMcpStatePath(studio.studioServerKey, desktopDeps.kitDeps).replace(/\.json$/, '') + '.owners.json';
  await rm(sidecar, { force: true });
  expect((await studio.connectCodex('atelier', { ...atelierDeps, command: desktopCommand })).ok).toBe(true);
  expect(await studio.codexStatus({ kitDeps: atelierDeps.kitDeps })).toEqual({
    status: 'connected', activeOwner: 'unknown', owners: ['elanous-desktop', 'atelier'],
  });
}));

const cfg = (command?: string) => {
  if (command === undefined) return '';
  const { startMarker, endMarker } = studio.managedMarkers();
  return `${startMarker}\n[mcp_servers.${studio.studioServerKey}]\ncommand = ${JSON.stringify(command)}\n${endMarker}\n`;
};

test('activeOwner follows one rule across sidecar, owner count, executable, and recorded active owner', () => {
  type Owner = 'elanous-desktop' | 'atelier';
  const D: Owner = 'elanous-desktop';
  const At: Owner = 'atelier';
  const rows: { name: string; config?: string; owners: Owner[]; commands: Partial<Record<Owner, string>>; requested?: Partial<Record<Owner, string>>; ledgerActive?: Owner; kitActive?: Owner; expect: Owner | 'unknown' }[] = [
    { name: 'one owner · no sidecar', config: 'A', owners: [D], commands: {}, expect: D },
    { name: 'one owner · sidecar', config: 'A', owners: [D], commands: { [D]: 'A' }, expect: D },
    { name: 'two owners · no sidecar', config: 'A', owners: [D, At], commands: {}, expect: 'unknown' },
    { name: 'two owners · one unrecorded · same executable', config: 'A', owners: [D, At], commands: { [D]: 'A' }, expect: 'unknown' },
    { name: 'two owners · second only requested (declined, different executable)', config: 'A', owners: [D, At], commands: { [D]: 'A' }, requested: { [At]: 'B' }, expect: D },
    { name: 'two owners · different executables · config A', config: 'A', owners: [D, At], commands: { [D]: 'A', [At]: 'B' }, expect: D },
    { name: 'two owners · different executables · config B', config: 'B', owners: [D, At], commands: { [D]: 'A', [At]: 'B' }, expect: At },
    { name: 'two owners · same executable · no recorded active', config: 'A', owners: [D, At], commands: { [D]: 'A', [At]: 'A' }, expect: 'unknown' },
    { name: 'two owners · same executable · ledger active D', config: 'A', owners: [D, At], commands: { [D]: 'A', [At]: 'A' }, ledgerActive: D, expect: D },
    { name: 'two owners · same executable · kit active At', config: 'A', owners: [D, At], commands: { [D]: 'A', [At]: 'A' }, kitActive: At, expect: At },
    { name: 'two owners · ledger active whose record differs from config', config: 'A', owners: [D, At], commands: { [D]: 'B', [At]: 'B' }, ledgerActive: D, expect: 'unknown' },
    { name: 'two owners · no record equals config', config: 'C', owners: [D, At], commands: { [D]: 'A', [At]: 'B' }, expect: 'unknown' },
    { name: 'two owners · no registered command', config: undefined, owners: [D, At], commands: { [D]: 'A', [At]: 'B' }, expect: 'unknown' },
  ];
  for (const row of rows) {
    const got = studio.resolveActiveOwner(cfg(row.config), { owners: row.owners, ...(row.kitActive ? { activeOwner: row.kitActive } : {}) },
      { v: 1, commands: row.commands, ...(row.requested ? { requested: row.requested } : {}), ...(row.ledgerActive ? { activeOwner: row.ledgerActive } : {}) });
    expect([row.name, got]).toEqual([row.name, row.expect]);
  }
});

test('a reconnect the kit declines (changed:false, another command in place) keeps the earlier record and the active owner', () => studioFixture(async ({ desktopCommand, desktopDeps, atelierDeps }) => {
  expect((await studio.connectCodex('elanous-desktop', desktopDeps)).ok).toBe(true);
  expect((await studio.connectCodex('atelier', { ...atelierDeps, command: desktopCommand })).ok).toBe(true);
  const other = await studio.connectCodex('elanous-desktop', { ...desktopDeps, command: `${desktopCommand}-other` });
  expect(other).toEqual({ ok: true, changed: false, owners: ['elanous-desktop', 'atelier'] });
  expect(await studio.codexStatus({ kitDeps: desktopDeps.kitDeps })).toEqual({
    status: 'connected', activeOwner: 'elanous-desktop', owners: ['elanous-desktop', 'atelier'],
  });
}));

test('a person-owned table with the same key returns server-key-taken in en/ko without overwriting config.toml', () => studioFixture(async ({ path, atelierDeps }) => {
  const manual = Buffer.from(`[mcp_servers.${studio.studioServerKey}]\r\ncommand = "manual.exe"\r\n`);
  await writeFile(path, manual);
  expect(await studio.codexStatus(atelierDeps)).toEqual({ status: 'manual-config' });

  const en = await studio.connectCodex('atelier', { ...atelierDeps, locale: 'en' });
  expect(en).toEqual({
    ok: false,
    code: 'server-key-taken',
    message: studio.connectRefusalMessage('server-key-taken', 'en'),
    owners: [],
  });
  expect(en.ok ? '' : en.message).not.toContain('\n');

  const ko = await studio.connectCodex('atelier', { ...atelierDeps, locale: 'ko' });
  expect(ko).toEqual({
    ok: false,
    code: 'server-key-taken',
    message: studio.connectRefusalMessage('server-key-taken', 'ko'),
    owners: [],
  });
  expect(ko.ok ? '' : ko.message).not.toContain('\n');
  expect(await readFile(path)).toEqual(manual);
}));

test('the public API uses the two app owners and the Electron Node launch spec without secrets', () => {
  expect(studio.studioMcpPolicy.owners).toEqual(['elanous-desktop', 'atelier']);
  const command = join(process.cwd(), 'app');
  const entry = join(process.cwd(), 'entry.js');
  const seatsPath = join(process.cwd(), 'seats.json');
  expect(studio.studioServerSpec(command, entry)).toEqual({
    command,
    args: [entry],
    env: { ELECTRON_RUN_AS_NODE: '1' },
    tool_timeout_sec: studio.studioMcpPolicy.tool_timeout_sec,
  });
  expect(studio.studioServerSpec(command, entry, { seatsPath })).toEqual({
    command,
    args: [entry, '--seats', seatsPath],
    env: { ELECTRON_RUN_AS_NODE: '1' },
    tool_timeout_sec: studio.studioMcpPolicy.tool_timeout_sec,
  });
  const seatsPathB = join(process.cwd(), 'atelier-seats.json');
  expect(studio.studioServerSpec(command, entry, { seatsPaths: [seatsPath, seatsPathB, seatsPath] })).toEqual({
    command,
    args: [entry, '--seats', seatsPath, '--seats', seatsPathB],
    env: { ELECTRON_RUN_AS_NODE: '1' },
    tool_timeout_sec: studio.studioMcpPolicy.tool_timeout_sec,
  });
});

function readArgs(config: string): string[] {
  const { startMarker, endMarker } = studio.managedMarkers();
  const body = config.slice(config.indexOf(startMarker) + startMarker.length, config.indexOf(endMarker));
  const match = /^\s*args\s*=\s*(\[.*\])\s*$/m.exec(body);
  if (!match?.[1]) throw new Error('missing args line');
  return JSON.parse(match[1]) as string[];
}

test('second owner keeps first command, adds its --seats, leaving removes only its --seats, last owner restores exact bytes', () => studioFixture(async ({ cwd, path, desktopCommand, desktopDeps, atelierDeps }) => {
  const original = await readFile(path);
  const desktopSeats = join(cwd, 'desktop-user-data', 'compute-grant', 'seats.json');
  const atelierSeats = join(cwd, 'atelier-user-data', 'compute-grant', 'seats.json');
  const atelierEntry = join(cwd, 'atelier-app', 'entry.js');

  expect(await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: desktopSeats })).toEqual({
    ok: true, changed: true, owners: ['elanous-desktop'],
  });
  expect(await studio.connectCodex('atelier', { ...atelierDeps, entry: atelierEntry, seatsPath: atelierSeats })).toEqual({
    ok: true, changed: true, owners: ['elanous-desktop', 'atelier'],
  });
  expect(await studio.codexStatus({ kitDeps: desktopDeps.kitDeps })).toEqual({
    status: 'connected', activeOwner: 'elanous-desktop', owners: ['elanous-desktop', 'atelier'],
  });
  const afterBoth = await readFile(path, 'utf8');
  expect(afterBoth).toContain(`command = ${JSON.stringify(desktopCommand)}`);
  expect(readArgs(afterBoth)).toEqual([desktopDeps.entry, '--seats', desktopSeats, '--seats', atelierSeats]);

  // Re-registering with the same seats path is idempotent (changed: false, order fixed).
  expect(await studio.connectCodex('atelier', { ...atelierDeps, entry: atelierEntry, seatsPath: atelierSeats })).toEqual({
    ok: true, changed: false, owners: ['elanous-desktop', 'atelier'],
  });

  // First owner leaves → only its --seats is removed; Atelier's --seats remains.
  expect(await studio.disconnectCodex('elanous-desktop', desktopDeps)).toEqual({
    restored: false, owners: ['atelier'],
  });
  expect(readArgs(await readFile(path, 'utf8'))).toEqual([desktopDeps.entry, '--seats', atelierSeats]);

  // Last owner leaves → config.toml restored byte-for-byte (BOM + CRLF).
  expect(await studio.disconnectCodex('atelier', atelierDeps)).toEqual({
    restored: true, owners: [],
  });
  expect(await readFile(path)).toEqual(original);
}));

test('registering the same seats path for both owners emits one --seats and keeps it until the last owner leaves', () => studioFixture(async ({ cwd, path, desktopDeps, atelierDeps }) => {
  const original = await readFile(path);
  const sharedSeats = join(cwd, 'shared', 'seats.json');

  expect(await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: sharedSeats })).toEqual({
    ok: true, changed: true, owners: ['elanous-desktop'],
  });
  expect(await studio.connectCodex('atelier', { ...atelierDeps, seatsPath: sharedSeats })).toEqual({
    ok: true, changed: false, owners: ['elanous-desktop', 'atelier'],
  });
  expect(readArgs(await readFile(path, 'utf8'))).toEqual([desktopDeps.entry, '--seats', sharedSeats]);

  // Desktop leaves → shared path stays because Atelier still uses it.
  expect(await studio.disconnectCodex('elanous-desktop', desktopDeps)).toEqual({
    restored: false, owners: ['atelier'],
  });
  expect(readArgs(await readFile(path, 'utf8'))).toEqual([desktopDeps.entry, '--seats', sharedSeats]);

  // Atelier leaves → byte-for-byte restore.
  expect(await studio.disconnectCodex('atelier', atelierDeps)).toEqual({
    restored: true, owners: [],
  });
  expect(await readFile(path)).toEqual(original);
}));

test('user edits to config.toml between shared-seats registrations survive the last owner leaving', () => studioFixture(async ({ cwd, path, desktopDeps, atelierDeps }) => {
  const desktopSeats = join(cwd, 'desktop-seats.json');
  const atelierSeats = join(cwd, 'atelier-seats.json');

  expect((await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: desktopSeats })).ok).toBe(true);
  const userExtra = '\n[mcp_servers.person-tool]\ncommand = "person.exe"\n';
  await writeFile(path, `${await readFile(path, 'utf8')}${userExtra}`);

  expect((await studio.connectCodex('atelier', { ...atelierDeps, seatsPath: atelierSeats })).ok).toBe(true);
  expect(readArgs(await readFile(path, 'utf8'))).toEqual([desktopDeps.entry, '--seats', desktopSeats, '--seats', atelierSeats]);
  expect((await studio.disconnectCodex('elanous-desktop', desktopDeps)).restored).toBe(false);
  expect((await studio.disconnectCodex('atelier', atelierDeps)).restored).toBe(true);

  const finalConfig = await readFile(path, 'utf8');
  expect(finalConfig).toContain('[mcp_servers.person-tool]');
  expect(finalConfig).toContain('command = "person.exe"');
  expect(finalConfig).not.toContain(studio.studioServerKey);
}));

test('last owner leaving removes config.toml again when it was absent before shared-seats registrations', () => studioFixture(async ({ cwd, path, desktopDeps, atelierDeps }) => {
  await rm(path);
  const desktopSeats = join(cwd, 'desktop-seats.json');
  const atelierSeats = join(cwd, 'atelier-seats.json');
  expect((await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: desktopSeats })).ok).toBe(true);
  expect((await studio.connectCodex('atelier', { ...atelierDeps, seatsPath: atelierSeats })).ok).toBe(true);
  expect(await studio.disconnectCodex('elanous-desktop', desktopDeps)).toEqual({ restored: false, owners: ['atelier'] });
  expect(await studio.disconnectCodex('atelier', atelierDeps)).toEqual({ restored: true, owners: [] });
  await expect(readFile(path)).rejects.toThrow();
}));

// Occupy the atomic writer's staging path. Works even with elevated permissions on Windows.
const staging = (path: string) => `${path}.${process.pid}.eln-tmp`;
const ledgerPath = (state: string) => state.replace(/\.json$/, '.owners.json');

for (const failure of ['args', 'ledger', 'reconnect'] as const) {
  test(`failed ${failure} restores shared config, kit owners and ledger`, () => studioFixture(async ({ cwd, path, desktopDeps, atelierDeps }) => {
    const state = codexMcpStatePath(studio.studioServerKey, desktopDeps.kitDeps);
    const ledger = ledgerPath(state);
    expect((await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: join(cwd, 'old') })).ok).toBe(true);
    const before = await Promise.all([readFile(path), readFile(state), readFile(ledger)]);
    await mkdir(staging(failure === 'args' ? path : ledger));
    const reconnect = failure === 'reconnect';
    const result = await studio.connectCodex(reconnect ? 'elanous-desktop' : 'atelier', {
      ...atelierDeps, seatsPath: join(cwd, 'new'),
    });
    expect(result).toEqual({
      ok: false, code: 'config-error', message: studio.connectRefusalMessage('config-error'), owners: ['elanous-desktop'],
    });
    expect(await Promise.all([readFile(path), readFile(state), readFile(ledger)])).toEqual(before);
  }));
}

test('first owner ledger failure restores original bytes and removes kit state', () => studioFixture(async ({ path, atelierDeps }) => {
  const state = codexMcpStatePath(studio.studioServerKey, atelierDeps.kitDeps);
  const original = await readFile(path);
  await mkdir(staging(ledgerPath(state)));
  expect(await studio.connectCodex('atelier', atelierDeps)).toMatchObject({ ok: false, code: 'config-error', owners: [] });
  expect(await readFile(path)).toEqual(original);
  await expect(readFile(state)).rejects.toMatchObject({ code: 'ENOENT' });
}));

test('failed rollback reports inconsistent when kit cannot restore config', () => studioFixture(async ({ path, atelierDeps }) => {
  const state = codexMcpStatePath(studio.studioServerKey, atelierDeps.kitDeps);
  await mkdir(staging(ledgerPath(state)));
  const result = await studio.connectCodex('atelier', {
    ...atelierDeps,
    get seatsPath() {
      // Block undo only after apply has committed the first registration.
      if (existsSync(state)) mkdirSync(staging(path), { recursive: true });
      return undefined;
    },
  });
  expect(result).toMatchObject({ ok: false, code: 'config-error', inconsistent: true });
  expect(await studio.codexStatus(atelierDeps)).toMatchObject({ status: 'connected' });
}));

test('failed ledger removal warns after last owner disconnects', () => studioFixture(async ({ path, atelierDeps }) => {
  const original = await readFile(path);
  expect((await studio.connectCodex('atelier', atelierDeps)).ok).toBe(true);
  const ledger = ledgerPath(codexMcpStatePath(studio.studioServerKey, atelierDeps.kitDeps));
  await rm(ledger);
  await mkdir(ledger);
  expect(await studio.disconnectCodex('atelier', atelierDeps)).toEqual({ restored: true, owners: [], warning: 'ledger-not-written' });
  expect(await readFile(path)).toEqual(original);
  expect(await studio.codexStatus(atelierDeps)).toEqual({ status: 'disconnected' });
}));

for (const warning of ['args-not-updated', 'ledger-not-written'] as const) {
  test(`shared disconnect warns on ${warning} and keeps the other owner`, () => studioFixture(async ({ cwd, path, desktopDeps, atelierDeps }) => {
    const state = codexMcpStatePath(studio.studioServerKey, desktopDeps.kitDeps);
    expect((await studio.connectCodex('elanous-desktop', desktopDeps)).ok).toBe(true);
    expect((await studio.connectCodex('atelier', { ...atelierDeps, seatsPath: join(cwd, 'new') })).ok).toBe(true);
    await mkdir(staging(warning === 'args-not-updated' ? path : ledgerPath(state)));
    expect(await studio.disconnectCodex('atelier', atelierDeps)).toEqual({ restored: false, owners: ['elanous-desktop'], warning });
    expect(await studio.codexStatus(desktopDeps)).toMatchObject({ status: 'connected', owners: ['elanous-desktop'] });
  }));
}

test('migrates an old .owners.json without seatsPaths when a second owner joins', () => studioFixture(async ({ cwd, path, desktopCommand, desktopDeps, atelierDeps }) => {
  const original = await readFile(path);
  const state = codexMcpStatePath(studio.studioServerKey, desktopDeps.kitDeps);
  const ledger = ledgerPath(state);
  const desktopSeats = join(cwd, 'desktop-legacy', 'seats.json');
  const atelierSeats = join(cwd, 'atelier-new', 'seats.json');

  expect((await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: desktopSeats })).ok).toBe(true);
  // Rewrite .owners.json to the pre-SHARED-SEATS shape (no seatsPaths field).
  await writeFile(ledger, `${JSON.stringify({
    v: 1,
    activeOwner: 'elanous-desktop',
    commands: { 'elanous-desktop': desktopCommand },
  })}\n`);

  expect(await studio.connectCodex('atelier', { ...atelierDeps, seatsPath: atelierSeats })).toEqual({
    ok: true, changed: true, owners: ['elanous-desktop', 'atelier'],
  });
  expect(readArgs(await readFile(path, 'utf8'))).toEqual([desktopDeps.entry, '--seats', desktopSeats, '--seats', atelierSeats]);
  const migrated = JSON.parse(await readFile(ledger, 'utf8')) as studio.OwnerLedger;
  expect(migrated.seatsPaths).toEqual({ 'elanous-desktop': desktopSeats, atelier: atelierSeats });

  // First owner leaves → migrated desktop --seats is removed and atelier --seats remains.
  expect(await studio.disconnectCodex('elanous-desktop', desktopDeps)).toEqual({
    restored: false, owners: ['atelier'],
  });
  expect(readArgs(await readFile(path, 'utf8'))).toEqual([desktopDeps.entry, '--seats', atelierSeats]);

  // Last owner leaves → original config.toml restored byte-for-byte.
  expect(await studio.disconnectCodex('atelier', atelierDeps)).toEqual({
    restored: true, owners: [],
  });
  expect(await readFile(path)).toEqual(original);
}));

test('Windows CRLF config.toml leaves no stray carriage return inside or after the managed block', () => studioFixture(async ({ cwd, path, desktopCommand, desktopDeps, atelierDeps }) => {
  const desktopSeats = join(cwd, 'desktop-crlf', 'seats.json');
  const atelierSeats = join(cwd, 'atelier-crlf', 'seats.json');

  expect((await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: desktopSeats })).ok).toBe(true);
  // Simulate a Windows editor resaving the entire config.toml with CRLF and appending a user table.
  const firstWritten = await readFile(path, 'utf8');
  const crlfResaved = `${firstWritten.replace(/\r?\n/g, '\r\n')}\r\n[mcp_servers.person-tool]\r\ncommand = "person.exe"\r\n`;
  await writeFile(path, crlfResaved);

  expect(await studio.connectCodex('atelier', { ...atelierDeps, seatsPath: atelierSeats })).toEqual({
    ok: true, changed: true, owners: ['elanous-desktop', 'atelier'],
  });
  const afterBoth = await readFile(path, 'utf8');
  expect(afterBoth).not.toMatch(/\r(?!\n)/);
  expect(afterBoth).toContain(`command = ${JSON.stringify(desktopCommand)}\nargs = `);
  expect(readArgs(afterBoth)).toEqual([desktopDeps.entry, '--seats', desktopSeats, '--seats', atelierSeats]);
  expect(await studio.codexStatus({ kitDeps: desktopDeps.kitDeps })).toEqual({
    status: 'connected', activeOwner: 'elanous-desktop', owners: ['elanous-desktop', 'atelier'],
  });

  expect(await studio.disconnectCodex('elanous-desktop', desktopDeps)).toEqual({
    restored: false, owners: ['atelier'],
  });
  const afterDesktopLeaves = await readFile(path, 'utf8');
  expect(afterDesktopLeaves).not.toMatch(/\r(?!\n)/);
  expect(readArgs(afterDesktopLeaves)).toEqual([desktopDeps.entry, '--seats', atelierSeats]);

  expect(await studio.disconnectCodex('atelier', atelierDeps)).toEqual({
    restored: true, owners: [],
  });
  const finalWithUserTable = await readFile(path, 'utf8');
  expect(finalWithUserTable).not.toMatch(/\r(?!\n)/);
  expect(finalWithUserTable).not.toContain(studio.studioServerKey);
  expect(finalWithUserTable).toContain('\uFEFF# Codex fixture\r\nmodel = "fixture"\r\n');
  expect(finalWithUserTable).toContain('[mcp_servers.person-tool]\r\ncommand = "person.exe"\r\n');
  expect(finalWithUserTable).not.toContain('\r\n\r\n\n\r\n');

  // Case B: CRLF-resaved file with an edit above the managed block and nothing after endMarker leaves no stray \r\n.
  await writeFile(path, '\uFEFF# Codex fixture\r\nmodel = "fixture"\r\n');
  expect((await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: desktopSeats })).ok).toBe(true);
  const editedCrlf = (await readFile(path, 'utf8')).replace('model = "fixture"', 'model = "edited"').replace(/\r?\n/g, '\r\n');
  await writeFile(path, editedCrlf);
  expect(await studio.disconnectCodex('elanous-desktop', desktopDeps)).toEqual({
    restored: true, owners: [],
  });
  expect(await readFile(path, 'utf8')).toBe('\uFEFF# Codex fixture\r\nmodel = "edited"\r\n');
}));

test('path-changed reconnect with ledger write failure restores exact config bytes, kit state, and ledger', () => studioFixture(async ({ cwd, path, desktopDeps }) => {
  const original = await readFile(path);
  const state = codexMcpStatePath(studio.studioServerKey, desktopDeps.kitDeps);
  const ledger = ledgerPath(state);
  const oldSeats = join(cwd, 'v1', 'seats.json');
  const movedDir = join(cwd, 'v2');
  await mkdir(movedDir, { recursive: true });
  const movedCommand = join(movedDir, 'elanous-v2.exe');
  const movedEntry = join(movedDir, 'studio-mcp', 'entry.js');
  const newSeats = join(movedDir, 'seats.json');
  await writeFile(movedCommand, '');

  expect((await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: oldSeats })).ok).toBe(true);
  const before = await Promise.all([readFile(path), readFile(state), readFile(ledger)]);

  await mkdir(staging(ledger));
  const result = await studio.connectCodex('elanous-desktop', {
    kitDeps: desktopDeps.kitDeps,
    command: movedCommand,
    entry: movedEntry,
    seatsPath: newSeats,
  });
  expect(result).toEqual({
    ok: false,
    code: 'config-error',
    message: studio.connectRefusalMessage('config-error'),
    owners: ['elanous-desktop'],
  });
  expect('inconsistent' in result).toBe(false);
  expect(await Promise.all([readFile(path), readFile(state), readFile(ledger)])).toEqual(before);
  expect(readArgs(await readFile(path, 'utf8'))).toEqual([desktopDeps.entry, '--seats', oldSeats]);
  expect(await studio.codexStatus(desktopDeps)).toEqual({
    status: 'connected', activeOwner: 'elanous-desktop', owners: ['elanous-desktop'],
  });

  // Subsequent disconnect still restores exact original config bytes.
  await rm(staging(ledger), { recursive: true, force: true });
  expect(await studio.disconnectCodex('elanous-desktop', desktopDeps)).toEqual({
    restored: true, owners: [],
  });
  expect(await readFile(path)).toEqual(original);
}));

test('injected rollback failure during shared-owner connect reports inconsistent with drifted owners', () => studioFixture(async ({ cwd, desktopDeps, atelierDeps }) => {
  const state = codexMcpStatePath(studio.studioServerKey, desktopDeps.kitDeps);
  const desktopSeats = join(cwd, 'desktop-seats.json');
  const atelierSeats = join(cwd, 'atelier-seats.json');
  expect((await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: desktopSeats })).ok).toBe(true);

  const result = await studio.connectCodex('atelier', {
    ...atelierDeps,
    get seatsPath() {
      // Block kit state staging right after applyCodexMcpServer adds atelier so both args-state update and rollback undo fail.
      if (existsSync(state) && readFileSync(state, 'utf8').includes('atelier')) {
        mkdirSync(staging(state), { recursive: true });
      }
      return atelierSeats;
    },
  });
  expect(result).toEqual({
    ok: false,
    code: 'config-error',
    message: studio.connectRefusalMessage('config-error'),
    owners: ['elanous-desktop', 'atelier'],
    inconsistent: true,
  });
  expect(await studio.codexStatus(desktopDeps)).toMatchObject({
    status: 'connected',
    owners: ['elanous-desktop', 'atelier'],
  });
}));

const symlinkSkipReason = (() => {
  if (process.platform !== 'win32') return null;
  const probeDir = mkdtempSync(join(tmpdir(), 'codex-symlink-probe-'));
  try {
    const target = join(probeDir, 'target.toml');
    writeFileSync(target, '');
    symlinkSync(target, join(probeDir, 'link.toml'), 'file');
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

symlinkTest('symlinked Codex config.toml stays a symlink across connect, shared connect, and exact restore', () => studioFixture(async ({ cwd, codexHome, path, desktopDeps, atelierDeps }) => {
  const original = await readFile(path);
  const dotfilesDir = join(cwd, 'dotfiles');
  await mkdir(dotfilesDir, { recursive: true });
  const target = join(dotfilesDir, 'codex-config.toml');
  await writeFile(target, original);
  await rm(path);
  symlinkSync(target, path, process.platform === 'win32' ? 'file' : undefined);

  const desktopSeats = join(cwd, 'desktop-seats.json');
  const atelierSeats = join(cwd, 'atelier-seats.json');

  expect(await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: desktopSeats })).toEqual({
    ok: true, changed: true, owners: ['elanous-desktop'],
  });
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expect(realpathSync(path)).toBe(realpathSync(target));
  expect(await readFile(target, 'utf8')).toContain(`[mcp_servers.${studio.studioServerKey}]`);
  expect(readdirSync(dotfilesDir)).toEqual(['codex-config.toml']);

  expect(await studio.connectCodex('elanous-desktop', { ...desktopDeps, seatsPath: desktopSeats })).toEqual({
    ok: true, changed: false, owners: ['elanous-desktop'],
  });
  expect(lstatSync(path).isSymbolicLink()).toBe(true);

  expect(await studio.connectCodex('atelier', { ...atelierDeps, seatsPath: atelierSeats })).toEqual({
    ok: true, changed: true, owners: ['elanous-desktop', 'atelier'],
  });
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expect(readArgs(await readFile(target, 'utf8'))).toEqual([desktopDeps.entry, '--seats', desktopSeats, '--seats', atelierSeats]);

  expect(await studio.disconnectCodex('elanous-desktop', desktopDeps)).toEqual({
    restored: false, owners: ['atelier'],
  });
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expect(readArgs(await readFile(target, 'utf8'))).toEqual([desktopDeps.entry, '--seats', atelierSeats]);

  expect(await studio.disconnectCodex('atelier', atelierDeps)).toEqual({
    restored: true, owners: [],
  });
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expect(await readFile(target)).toEqual(original);
  expect(readdirSync(dotfilesDir)).toEqual(['codex-config.toml']);
  expect(readdirSync(codexHome)).toEqual(['config.toml']);
}));

symlinkTest('dangling Codex config.toml symlink refuses with config-error without creating any file', () => studioFixture(async ({ cwd, codexHome, path, atelierDeps }) => {
  await rm(path);
  const missingTarget = join(cwd, 'missing-dotfiles', 'config.toml');
  symlinkSync(missingTarget, path, process.platform === 'win32' ? 'file' : undefined);

  expect(await studio.connectCodex('atelier', atelierDeps)).toEqual({
    ok: false,
    code: 'config-error',
    message: studio.connectRefusalMessage('config-error', 'en'),
    owners: [],
  });
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expect(existsSync(join(cwd, 'missing-dotfiles'))).toBe(false);
  expect(readdirSync(codexHome)).toEqual(['config.toml']);
}));

symlinkTest('symlinked CODEX_HOME gives the same state across link and real paths', () => studioFixture(async ({ cwd, codexHome, path, atelierDeps }) => {
  const original = await readFile(path);
  const codexLink = join(cwd, 'codex-link');
  symlinkSync(codexHome, codexLink, process.platform === 'win32' ? 'dir' : undefined);
  const linkDeps = {
    ...atelierDeps,
    kitDeps: { ...atelierDeps.kitDeps, env: { ...atelierDeps.kitDeps.env, CODEX_HOME: codexLink } },
  };

  expect(await studio.connectCodex('atelier', linkDeps)).toEqual({ ok: true, changed: true, owners: ['atelier'] });
  expect(await studio.connectCodex('atelier', atelierDeps)).toEqual({ ok: true, changed: false, owners: ['atelier'] });
  expect(await studio.codexStatus(atelierDeps)).toEqual({ status: 'connected', activeOwner: 'atelier', owners: ['atelier'] });
  expect(await studio.disconnectCodex('atelier', atelierDeps)).toEqual({ restored: true, owners: [] });
  expect(await readFile(path)).toEqual(original);
  expect(lstatSync(codexLink).isSymbolicLink()).toBe(true);

  expect(await studio.connectCodex('atelier', atelierDeps)).toEqual({ ok: true, changed: true, owners: ['atelier'] });
  expect(await studio.connectCodex('atelier', linkDeps)).toEqual({ ok: true, changed: false, owners: ['atelier'] });
  expect(await studio.codexStatus(linkDeps)).toEqual({ status: 'connected', activeOwner: 'atelier', owners: ['atelier'] });
  expect(await studio.disconnectCodex('atelier', linkDeps)).toEqual({ restored: true, owners: [] });
  expect(await readFile(path)).toEqual(original);
  expect(lstatSync(codexLink).isSymbolicLink()).toBe(true);
}));

test('disconnect propagates undo failure without reporting a ledger warning', () => studioFixture(async ({ path, desktopDeps }) => {
  expect((await studio.connectCodex('elanous-desktop', desktopDeps)).ok).toBe(true);
  const state = codexMcpStatePath(studio.studioServerKey, desktopDeps.kitDeps);
  const ledger = ledgerPath(state);
  const before = await Promise.all([readFile(path), readFile(state), readFile(ledger)]);
  // Force undo's atomic config write to fail, before state or ledger removal.
  mkdirSync(staging(path), { recursive: true });
  await expect(studio.disconnectCodex('elanous-desktop', desktopDeps)).rejects.toThrow();
  expect(await Promise.all([readFile(path), readFile(state), readFile(ledger)])).toEqual(before);
}));

test('corrupt existing owner ledger refuses a second registration without changing config or state', () => studioFixture(async ({ path, desktopDeps, atelierDeps }) => {
  expect((await studio.connectCodex('elanous-desktop', desktopDeps)).ok).toBe(true);
  const state = codexMcpStatePath(studio.studioServerKey, desktopDeps.kitDeps);
  const ledger = state.replace(/\.json$/, '') + '.owners.json';
  const configBefore = await readFile(path);
  const stateBefore = await readFile(state);
  await writeFile(ledger, '{broken');
  const result = await studio.connectCodex('atelier', atelierDeps);
  expect(result.ok).toBe(false);
  expect(await readFile(path)).toEqual(configBefore);
  expect(await readFile(state)).toEqual(stateBefore);
  expect(await readFile(ledger, 'utf8')).toBe('{broken');
}));

test('separate processes concurrently register seats and preserve them across restarts', async () => {
  for (let round = 0; round < 12; round++) await studioFixture(async ({ path, desktopDeps, atelierDeps }) => {
    const original = readFileSync(path, 'utf8');
    const root = mkdtempSync(join(tmpdir(), 'studio-workers-'));
    const modulePath = new URL('./connect.ts', import.meta.url).href;
    const script = `
      import { existsSync, writeFileSync } from 'node:fs';
      import { connectCodex, disconnectCodex } from ${JSON.stringify(modulePath)};
      const [mode, owner, data, ready, gate] = process.argv.slice(1);
      const deps = JSON.parse(data);
      if (mode === 'connect') {
        writeFileSync(ready, 'ready');
        const deadline = Date.now() + 15000;
        while (!existsSync(gate)) {
          if (Date.now() >= deadline) throw new Error('worker gate timed out');
          await Bun.sleep(1);
        }
      }
      const result = mode === 'connect' ? await connectCodex(owner, deps) : await disconnectCodex(owner, deps);
      console.log(JSON.stringify(result));
    `;
    const seatsDesktop = join(root, 'desktop-seats.json');
    const seatsAtelier = join(root, 'atelier-seats.json');
    const d = { ...desktopDeps, seatsPath: seatsDesktop };
    const a = { ...atelierDeps, seatsPath: seatsAtelier };
    const gate = join(root, 'go');
    const launch = (mode: string, owner: string, deps: unknown) => Bun.spawn([process.execPath, '-e', script, mode, owner, JSON.stringify(deps), join(root, `${owner}.ready`), gate], { stdout: 'pipe', stderr: 'pipe' });
    const collect = async (p: ReturnType<typeof launch>) => {
      const [out, err, exit] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      expect([exit, err]).toEqual([0, '']);
      return JSON.parse(out.trim());
    };
    try {
      const p1 = launch('connect', 'elanous-desktop', d);
      const p2 = launch('connect', 'atelier', a);
      const until = Date.now() + 10000;
      while ((!existsSync(join(root, 'elanous-desktop.ready')) || !existsSync(join(root, 'atelier.ready'))) && Date.now() < until) await Bun.sleep(5);
      expect(existsSync(join(root, 'elanous-desktop.ready')) && existsSync(join(root, 'atelier.ready'))).toBe(true);
      writeFileSync(gate, 'go');
      const results = await Promise.all([collect(p1), collect(p2)]);
      expect(results.map(r => r.ok)).toEqual([true, true]);
      const config = Bun.TOML.parse(readFileSync(path, 'utf8')) as any;
      const args = config.mcp_servers[studio.studioServerKey].args;
      expect(args.filter((x: string) => x === seatsDesktop)).toHaveLength(1);
      expect(args.filter((x: string) => x === seatsAtelier)).toHaveLength(1);
      expect((await studio.codexStatus({ kitDeps: d.kitDeps }) as any).owners.sort()).toEqual(['atelier', 'elanous-desktop']);
      // New processes act on state left by the prior processes, not in-memory state.
      expect((await collect(launch('disconnect', 'elanous-desktop', d))).owners).toEqual(['atelier']);
      const surviving = (Bun.TOML.parse(readFileSync(path, 'utf8')) as any).mcp_servers[studio.studioServerKey].args;
      expect(surviving).toContain(seatsAtelier);
      expect(surviving).not.toContain(seatsDesktop);
      expect((await collect(launch('disconnect', 'atelier', a))).restored).toBe(true);
      expect(readFileSync(path, 'utf8')).toBe(original);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}, 60000);

test('first connection creates the default Codex home before locking', () => studioFixture(async ({ cwd, desktopDeps }) => {
  const codexHome = join(cwd, '.codex');
  desktopDeps = { ...desktopDeps, kitDeps: { ...desktopDeps.kitDeps, env: {} } };
  expect(await studio.disconnectCodex('elanous-desktop', desktopDeps)).toEqual({ restored: false, owners: [] });
  expect(existsSync(codexHome)).toBe(false);
  expect((await studio.connectCodex('elanous-desktop', desktopDeps)).ok).toBe(true);
  expect((await studio.disconnectCodex('elanous-desktop', desktopDeps)).restored).toBe(true);
}));
