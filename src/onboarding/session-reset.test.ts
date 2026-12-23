import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, undoClassLlm } from '../kit/compute-grant/codex-setup.js';
import { resetCodexClassSession } from './session-reset.js';

const setup = { provider: 'fixture', apiBase: 'https://example.test', providerId: 'class', profile: 'class', envKey: 'CLASS_TEST', model: 'class-model', wireApi: 'responses', key: 'synthetic-secret' };
for (const platform of ['win32', 'linux'] as const) test(`${platform}: preview, cancel and remove only managed class settings`, async () => {
  const home = mkdtempSync(join(tmpdir(), 'session-reset-'));
  try {
    const deps = { home, platform, env: {}, protect: () => {} };
    mkdirSync(join(home, '.codex'));
    const cfg = codexConfigPath(home), env = codexEnvPath(home);
    writeFileSync(cfg, 'model = "personal"\n');
    writeFileSync(env, 'PERSONAL=yes\n');
    expect((await applyClassLlm(setup, deps, 'grant-fixture')).ok).toBe(true);
    writeFileSync(cfg, readFileSync(cfg, 'utf8') + '\n# personal edit\n');
    writeFileSync(env, readFileSync(env, 'utf8') + '\nPERSONAL_EDIT=yes\n');
    const lines: string[] = [];
    const before = readFileSync(env, 'utf8');
    expect(await resetCodexClassSession(deps, { out: x => lines.push(x), confirm: async () => false })).toBe('cancelled');
    expect(readFileSync(env, 'utf8')).toBe(before);
    expect(lines[0]).toBe('Partial reset preview: remove Elanous-managed class settings and key from:');
    expect(await resetCodexClassSession(deps, { out: x => lines.push(x), confirm: async () => true })).toBe('partial');
    expect(readFileSync(env, 'utf8')).toContain('PERSONAL_EDIT=yes');
    expect(readFileSync(env, 'utf8')).not.toContain('synthetic-secret');
    expect(readFileSync(cfg, 'utf8')).toContain('# personal edit');
    expect(readFileSync(cfg, 'utf8')).not.toContain('class-model');
    expect(await resetCodexClassSession(deps, { out: () => {}, confirm: async () => true })).toBe('partial');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('seat failure is reported and the next seat is still returned', async () => {
  const home = mkdtempSync(join(tmpdir(), 'session-reset-seats-'));
  try {
    const deps = { home, platform: 'linux' as const, env: {} };
    const seatsPath = join(home, 'seats.json');
    const seat = (id: string) => ({ seat: id, grant: `grant-${id}`, relay: 'https://relay.test', token: `token-${id}`, from: 'class', jobs: [], until: '2030-01-01', redeemedAt: '2027-01-01' });
    writeFileSync(seatsPath, JSON.stringify({ seats: [seat('first'), seat('second')], pending: [] }));
    const lines: string[] = [];
    const result = await resetCodexClassSession(deps, { out: x => lines.push(x), confirm: async () => true }, {
      seatsPath, fetch: async (_url, init) => (init?.headers as Record<string, string>).authorization === 'Bearer token-first'
        ? Response.json({ error: { message: 'unavailable' } }, { status: 503 }) : Response.json({}),
    });
    expect(result).toBe('failed');
    expect(JSON.parse(readFileSync(seatsPath, 'utf8')).seats.map((s: { seat: string }) => s.seat)).toEqual(['first']);
    expect(lines).toContain('Some class seats or settings could not be released; retry the reset.');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('both seat ledgers are previewed and an unreadable device ledger prevents all removal', async () => {
  const home = mkdtempSync(join(tmpdir(), 'session-reset-ledgers-'));
  try {
    const primary = join(home, 'seats.json'), device = join(home, 'device-seats.json');
    writeFileSync(primary, JSON.stringify({ seats: [], pending: [] }));
    writeFileSync(device, '{broken');
    const lines: string[] = [];
    const deps = { home, platform: 'linux' as const, env: {} };
    expect(await resetCodexClassSession(deps, { out: x => lines.push(x), confirm: async () => { throw Error('must not ask'); } }, { seatsPath: primary, additionalSeatsPaths: [device] })).toBe('failed');
    expect(lines).toEqual(['Could not read class seat state; nothing was removed.']);
    writeFileSync(device, JSON.stringify({ seats: [], pending: [] }));
    lines.length = 0;
    expect(await resetCodexClassSession(deps, { out: x => lines.push(x), confirm: async () => false }, { seatsPath: primary, additionalSeatsPaths: [device] })).toBe('cancelled');
    expect(lines).toContain(`  ${primary} (0 class seat(s) to release)`);
    expect(lines).toContain(`  ${device} (0 class seat(s) to release)`);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a remaining managed brain key is not reported as cleaned up', async () => {
  const home = mkdtempSync(join(tmpdir(), 'session-reset-brain-'));
  try {
    const seatsPath = join(home, 'seats.json');
    writeFileSync(join(home, 'brain.json'), JSON.stringify({ entries: [{ grant: 'class', vaultId: 'OPENROUTER_API_KEY', sha256: 'fixture' }] }));
    const lines: string[] = [];
    expect(await resetCodexClassSession({ home, platform: 'linux', env: {} }, { out: x => lines.push(x), confirm: async () => true }, { seatsPath })).toBe('failed');
    expect(lines).toContain('Class session state remains or could not be checked; retry the reset.');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('corrupt seat state stops before confirmation or removal', async () => {
  const home = mkdtempSync(join(tmpdir(), 'session-reset-corrupt-'));
  try {
    const seatsPath = join(home, 'seats.json');
    writeFileSync(seatsPath, '{broken');
    const lines: string[] = [];
    expect(await resetCodexClassSession({ home, platform: 'linux', env: {} }, { out: x => lines.push(x), confirm: async () => { throw Error('must not ask'); } }, { seatsPath })).toBe('failed');
    expect(lines).toEqual(['Could not read class seat state; nothing was removed.']);
    expect(readFileSync(seatsPath, 'utf8')).toBe('{broken');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('managed key uses recorded name even when the caller supplies a stale name', async () => {
  const home = mkdtempSync(join(tmpdir(), 'session-reset-name-'));
  try {
    const deps = { home, platform: 'linux' as const, env: {} };
    expect((await applyClassLlm(setup, deps)).ok).toBe(true);
    const env = codexEnvPath(home);
    writeFileSync(env, readFileSync(env, 'utf8') + '\nPERSONAL_EDIT=yes\n');
    expect((await undoClassLlm('OTHER_NAME', deps)).envCleared).toBe(true);
    expect(readFileSync(env, 'utf8')).not.toContain('CLASS_TEST=');
    expect(readFileSync(env, 'utf8')).toContain('PERSONAL_EDIT=yes');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('unreadable class state is failure, not an empty preview', async () => {
  const home = mkdtempSync(join(tmpdir(), 'session-reset-unread-'));
  try {
    const deps = { home, platform: 'linux' as const, env: {} };
    mkdirSync(codexClassStatePath(home), { recursive: true });
    const lines: string[] = [];
    expect(await resetCodexClassSession(deps, { out: x => lines.push(x), confirm: async () => { throw Error('must not ask'); } })).toBe('failed');
    expect(lines).toEqual(['Could not read Codex class state; nothing was removed.']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
