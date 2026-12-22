// SEAT-IDENTITY-WITHOUT-SEAT-STATE — the one identity door: order, sources, guards · a real child process booting in a seat
// folder with no seat-state folder binds its mail · the manifest seat stamp is compare-and-set. Literal expectations (rule 11) ·
// test-universe seat names only.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { getPtyManifest, setPtyManifestDbPathForTesting, stampPtyManifestSeat, upsertPtyManifest } from '../pty-shell/pty-manifest.js';
import { resolveSeatIdentity, SEAT_IDENTITY_ORDER, seatOfElsPane, seatOfFolder, seatStateRoot } from './seat-identity.js';

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterEach(() => { setPtyManifestDbPathForTesting(null); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('the order is literal', () => {
  expect(SEAT_IDENTITY_ORDER).toEqual(['cwd:seats', 'env:ELANOUS_TRACK', 'env:ELANOUS_SEAT', 'registry:els-pane', 'env:COORD_ID']);
});

test('each source, first match wins · the seat-state folder is never read', () => {
  const home = '/nonexistent-home-seat-identity';
  const rows = [{ address: 'TEST-HAND-2', target: 'els:wt/tt/ptest2' }];
  const id = (cwd: string, env: Record<string, string>) => resolveSeatIdentity({ cwd, env, home, registry: () => rows });
  expect(id('/x/hq/seats/test-hand-1', { ELANOUS_TRACK: 'TEST-HAND-9' })).toEqual({ seat: 'TEST-HAND-1', source: 'cwd:seats' });
  expect(id('/x/seats/TEST-A/.claude/wt/y/seats/TEST-B/src', {})).toEqual({ seat: 'TEST-B', source: 'cwd:seats' });
  expect(id('/x/work', { ELANOUS_TRACK: 'test-hand-3', ELANOUS_SEAT: 'TEST-HAND-4' })).toEqual({ seat: 'TEST-HAND-3', source: 'env:ELANOUS_TRACK' });
  expect(id('/x/work', { ELANOUS_SEAT: 'TEST-HAND-4', ELANOUS_ELS_PANE: 'ptest2' })).toEqual({ seat: 'TEST-HAND-4', source: 'env:ELANOUS_SEAT' });
  expect(id('/x/work', { ELANOUS_ELS_PANE: 'ptest2', COORD_ID: 'TEST-HAND-5' })).toEqual({ seat: 'TEST-HAND-2', source: 'registry:els-pane' });
  expect(id('/x/work', { ELANOUS_ELS_PANE: 'pother', COORD_ID: 'TEST-HAND-5' })).toEqual({ seat: 'TEST-HAND-5', source: 'env:COORD_ID' });
  expect(id('/x/work', {})).toBeNull();
});

test('guards: a worker child pane is never a seat · a nested child does not inherit env identity · a bad name is none', () => {
  const home = '/nonexistent-home-seat-identity';
  expect(resolveSeatIdentity({ cwd: '/x/seats/TEST-HAND-1', env: { ELANOUS_ELS_PARENT_PANE: 'p1' }, home })).toBeNull();
  expect(resolveSeatIdentity({ cwd: '/x/work', env: { ELANOUS_TRACK: 'TEST-HAND-3', ELANOUS_NEST_DEPTH: '1' }, home })).toBeNull();
  expect(resolveSeatIdentity({ cwd: '/x/seats/TEST-HAND-1', env: { ELANOUS_NEST_DEPTH: '2' }, home })).toEqual({ seat: 'TEST-HAND-1', source: 'cwd:seats' });
  expect(resolveSeatIdentity({ cwd: '/x/work', env: { ELANOUS_TRACK: 'TEST-HAND-3', ELANOUS_NEST_DEPTH: '0' }, home })).toEqual({ seat: 'TEST-HAND-3', source: 'env:ELANOUS_TRACK' });
  expect(resolveSeatIdentity({ cwd: '/x/work', env: { ELANOUS_TRACK: '9bad' }, home })).toBeNull();
  expect(seatOfFolder('/x/seats/')).toBeNull();
  expect(seatOfElsPane('ptest2', [{ address: 'TEST-A', target: 'els:w/t/ptest2' }, { address: 'TEST-B', target: 'els:w2/t2/ptest2' }])).toBeNull();
});

test('the default registry is the seat-state root file seat-registry.json (not a seat folder)', () => {
  const home = tmp('seat-identity-reg-');
  mkdirSync(seatStateRoot(home), { recursive: true });
  writeFileSync(join(seatStateRoot(home), 'seat-registry.json'), JSON.stringify({ version: 1, seats: [
    { address: 'TEST-HAND-7', host: 'local', target: 'els:wa/ta/pa7', wake: 'els', replyBody: 'agent', optIn: true }] }));
  expect(resolveSeatIdentity({ cwd: '/x/work', env: { ELANOUS_ELS_PANE: 'pa7' }, home })).toEqual({ seat: 'TEST-HAND-7', source: 'registry:els-pane' });
  expect(existsSync(join(seatStateRoot(home), 'TEST-HAND-7'))).toBe(false);
});

test('real process: a TUI-side boot in seats/<SEAT> with no seat-state folder → seat · mail snapshot · watcher read · header', () => {
  const root = tmp('seat-identity-proc-');
  const home = join(root, 'home'); const cwd = join(dirname(seatStateRoot(home)), 'seats', 'TEST-HAND-8'); const msgPath = join(root, 'messages.db');
  mkdirSync(cwd, { recursive: true });
  const store = new MsgStore(msgPath);
  try { store.post({ from: 'TEST-STEWARD', to: 'TEST-HAND-8', kind: 'coord', body: 'pull TEST-CELL-1' }); } finally { store.close(); }
  const src = resolve(import.meta.dir, '..');
  const script = `
    const { detectSeatTui } = await import(${JSON.stringify(join(src, 'seat', 'seat-boot-preamble.ts'))});
    const { readSeatMailSnapshot, createSeatMailHeaderHook } = await import(${JSON.stringify(join(src, 'tui', 'seat-mail-boot.ts'))});
    const { readSeatMailMessages } = await import(${JSON.stringify(join(src, 'tui', 'seat-message-receipts.ts'))});
    const deps = { home: process.env.HOME, msgPath: ${JSON.stringify(msgPath)} };
    const read = readSeatMailMessages(process.cwd(), 0, deps);
    console.log(JSON.stringify({ detect: detectSeatTui(process.cwd(), { home: process.env.HOME }), snapshot: readSeatMailSnapshot(process.cwd(), deps),
      header: createSeatMailHeaderHook(process.cwd(), deps)(null, null), read: read && { seat: read.seat, bodies: read.messages.map(m => m.body) } }));`;
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: home, ELANOUS_STATE_DIR: join(root, 'state') };
  const run = Bun.spawnSync([process.execPath, '-e', script], { cwd, env, stdout: 'pipe', stderr: 'pipe' });
  const out = run.stdout.toString().trim().split('\n').at(-1) ?? '';
  expect({ code: run.exitCode, out: JSON.parse(out || 'null') }).toEqual({ code: 0, out: {
    detect: { seat: 'TEST-HAND-8', source: 'cwd' }, snapshot: { seat: 'TEST-HAND-8', unread: 1 }, header: 'TEST-HAND-8 · mail 1',
    read: { seat: 'TEST-HAND-8', bodies: ['pull TEST-CELL-1'] } } });
  expect(existsSync(join(seatStateRoot(home), 'TEST-HAND-8'))).toBe(false);
});

test('stampPtyManifestSeat: fills an empty seat on a live TUI row once · never renames a named row', () => {
  const root = tmp('seat-identity-manifest-');
  setPtyManifestDbPathForTesting(join(root, 'manifest.db'));
  upsertPtyManifest({ id: 'tui:test-1', kind: 'tui', cmd: 'elanous', workdir: '/x/seats/TEST-HAND-6', startedAt: 1, now: 1 });
  upsertPtyManifest({ id: 'tui:test-2', kind: 'tui', cmd: 'elanous', workdir: '/x/seats/TEST-HAND-5', seat: 'TEST-HAND-5', startedAt: 1, now: 1 });
  expect([stampPtyManifestSeat('tui:test-1', 'TEST-HAND-6'), stampPtyManifestSeat('tui:test-1', 'TEST-HAND-6'), stampPtyManifestSeat('tui:test-2', 'TEST-HAND-6'), stampPtyManifestSeat('tui:test-1', 'bad')])
    .toEqual([true, false, false, false]);
  expect([getPtyManifest('tui:test-1')?.seat, getPtyManifest('tui:test-2')?.seat]).toEqual(['TEST-HAND-6', 'TEST-HAND-5']);
});

// #43475 keeps inherited identities out of fake CLI sessions. A simulation must opt in
// with its own seat, home and state root; no normal identity source may supply it.
test('fake simulation seat is explicit, isolated, and never inherited by a child', () => {
  const base = tmp('seat-identity-sim-');
  const home = join(base, 'home');
  const cwd = join(base, 'seats', 'SIM-TEST');
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const env = { ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_SEAT: 'SIM-TEST',
    ELANOUS_TEST_SEAT_ROOT: base, HOME: home, ELANOUS_STATE_DIR: cwd,
    ELANOUS_CONFIG_DIR: cwd, ELANOUS_STATE_DIR_SOURCE: 'test', ELANOUS_NEST_DEPTH: '0',
    ELANOUS_TRACK: 'OP', ELANOUS_SEAT: 'TC', COORD_ID: 'UX', ELANOUS_ELS_PANE: 'real-pane' };
  const identify = (patch: Record<string, string | undefined> = {}, folder = cwd) =>
    resolveSeatIdentity({ cwd: folder, home, env: { ...env, ...patch },
      registry: () => { throw new Error('fake identity must not read the real registry'); } });
  expect(identify()).toEqual({ seat: 'SIM-TEST', source: 'cwd:seats' });
  for (const patch of [
    { ELANOUS_TEST_SEAT: undefined }, { ELANOUS_TEST_SEAT: 'OP' },
    { ELANOUS_TEST_SEAT_ROOT: undefined }, { ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    { HOME: base }, { ELANOUS_STATE_DIR: base }, { ELANOUS_CONFIG_DIR: base },
    { ELANOUS_NEST_DEPTH: '1' }, { ELANOUS_ELS_PARENT_PANE: 'parent' }, { ELANOUS_SEAT_PASSIVE: '1' },
  ]) expect(identify(patch)).toBeNull();
  expect(identify({}, join(base, 'seats', 'OP'))).toBeNull();
  expect(identify({}, join(cwd, 'child'))).toBeNull();
  const realRole = join(base, 'seats', 'OP');
  mkdirSync(realRole, { recursive: true });
  expect(identify({ ELANOUS_TEST_SEAT: 'OP', ELANOUS_STATE_DIR: realRole, ELANOUS_CONFIG_DIR: realRole }, realRole)).toBeNull();
  // Real mode still uses the original folder rule; the simulation marker grants no authority.
  expect(identify({ ELANOUS_LLM_MODE: 'real' }, base)).toEqual({ seat: 'OP', source: 'env:ELANOUS_TRACK' });
  rmSync(home, { recursive: true });
  symlinkSync(tmp('seat-identity-other-home-'), home, 'dir');
  expect(identify()).toBeNull();
});
