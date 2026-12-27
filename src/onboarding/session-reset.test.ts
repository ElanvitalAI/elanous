import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildOnboardingReport } from '../cli/doctor-onboarding.js';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, undoClassLlm } from '../kit/compute-grant/codex-setup.js';
import { grantLinksPath, inspectClassSession, sessionCachesManifestPath, sessionKeychainManifestPath } from './class-session-inspection.js';
import { resetCodexClassSession, resetMacOsSession, type MacOsKeychainOps } from './session-reset.js';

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

test('darwin: preview, cancel, then remove grant links, session keys (keychain), and caches while keeping personal keychain items; doctor reports clean', async () => {
  const home = mkdtempSync(join(tmpdir(), 'session-reset-macos-'));
  try {
    const deps = { home, platform: 'darwin' as const, env: {}, protect: () => {} };
    mkdirSync(join(home, '.codex'), { recursive: true });
    const cfg = codexConfigPath(home), env = codexEnvPath(home);
    writeFileSync(cfg, 'model = "personal"\n');
    writeFileSync(env, 'PERSONAL=yes\n');
    expect((await applyClassLlm(setup, deps, 'grant-fixture')).ok).toBe(true);

    const seatsPath = join(home, 'seats.json');
    const deviceSeatsPath = join(home, '.elanous', 'grant-seats.json');
    mkdirSync(join(home, '.elanous'), { recursive: true });
    writeFileSync(seatsPath, JSON.stringify({
      seats: [{ seat: 'seat-mac-1', grant: 'grant-mac-1', relay: 'https://relay.test', token: 'token-mac-1', from: 'class', jobs: [], until: '2030-01-01', redeemedAt: '2027-01-01' }],
      pending: [{ code: 'ELN-1111-2222', relay: 'https://relay.test', key: 'k1', at: '2027-01-01' }],
    }));
    writeFileSync(deviceSeatsPath, JSON.stringify({ seats: [], pending: [] }));
    writeFileSync(grantLinksPath(home), JSON.stringify({ links: ['elanous://grant/ELN-1111-2222?relay=https%3A%2F%2Frelay.test'] }));

    const keychainStore = new Map<string, string>([
      ['elanous:session-token', 'synthetic-session-secret'],
      ['elanous:personal-api-key', 'personal-secret-keep'],
    ]);
    const keychain: MacOsKeychainOps = {
      async has(service, account = 'elanous') { return keychainStore.has(`${account}:${service}`); },
      async get(service, account = 'elanous') { return keychainStore.get(`${account}:${service}`); },
      async delete(service, account = 'elanous') { return keychainStore.delete(`${account}:${service}`); },
    };
    writeFileSync(sessionKeychainManifestPath(home), JSON.stringify({ items: [{ service: 'session-token', account: 'elanous' }] }));

    const elanousCacheDir = join(home, 'Library', 'Caches', 'elanous');
    const trackedCacheFile = join(home, '.cache', 'session_api_key');
    const unrelatedCacheFile = join(home, '.cache', 'unrelated.txt');
    mkdirSync(elanousCacheDir, { recursive: true });
    mkdirSync(join(home, '.cache'), { recursive: true });
    writeFileSync(join(elanousCacheDir, 'session.bin'), 'cached');
    writeFileSync(trackedCacheFile, 'cached-key');
    writeFileSync(unrelatedCacheFile, 'keep-me');
    writeFileSync(sessionCachesManifestPath(home), JSON.stringify({ paths: [trackedCacheFile] }));

    const doctorRow = () => buildOnboardingReport({
      platform: 'darwin',
      home,
      env: {},
      exists: existsSync,
      run: () => null,
      classSession: () => inspectClassSession(deps, seatsPath, [deviceSeatsPath]),
    }, { tools: [], pathDirs: [] }).env.find((r) => r.id === 'class-session');

    expect(doctorRow()).toMatchObject({ status: 'human', value: 'Tracked class seat or managed class key remains on this side.' });

    const lines: string[] = [];
    const cancelled = await resetMacOsSession(deps, { out: (l) => lines.push(l), confirm: async () => false }, {
      seatsPath, additionalSeatsPaths: [deviceSeatsPath], keychain, fetch: async () => Response.json({}),
      brain: { vault: { get: async () => undefined, set: async () => {}, delete: async () => false }, statePath: join(home, 'brain.json') },
    });
    expect(cancelled).toBe('cancelled');
    expect(lines.join('\n')).toContain('Grant links & seats:');
    expect(lines.join('\n')).toContain('keychain: elanous/session-token');
    expect(lines.join('\n')).toContain(elanousCacheDir);
    expect(keychainStore.has('elanous:session-token')).toBe(true);
    expect(existsSync(grantLinksPath(home))).toBe(true);

    const cleaned = await resetMacOsSession(deps, { out: (l) => lines.push(l), confirm: async () => true }, {
      seatsPath, additionalSeatsPaths: [deviceSeatsPath], keychain, fetch: async () => Response.json({}),
      brain: { vault: { get: async () => undefined, set: async () => {}, delete: async () => false }, statePath: join(home, 'brain.json') },
    });
    expect(cleaned).toBe('clean');
    expect(keychainStore.has('elanous:session-token')).toBe(false);
    expect(keychainStore.get('elanous:personal-api-key')).toBe('personal-secret-keep');
    expect(existsSync(grantLinksPath(home))).toBe(false);
    expect(existsSync(elanousCacheDir)).toBe(false);
    expect(existsSync(trackedCacheFile)).toBe(false);
    expect(readFileSync(unrelatedCacheFile, 'utf8')).toBe('keep-me');
    expect(readFileSync(env, 'utf8')).toBe('PERSONAL=yes\n');
    expect(doctorRow()).toMatchObject({ status: 'ok', value: 'Clean — no session grant links, keys or caches remain on this side.' });

    // Idempotent second run
    expect(await resetMacOsSession(deps, { out: () => {}, confirm: async () => true }, {
      seatsPath, additionalSeatsPaths: [deviceSeatsPath], keychain, fetch: async () => Response.json({}),
      brain: { vault: { get: async () => undefined, set: async () => {}, delete: async () => false }, statePath: join(home, 'brain.json') },
    })).toBe('clean');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('darwin: keychain delete failure returns failed and keeps item for retry; corrupt manifest stops before confirm', async () => {
  const home = mkdtempSync(join(tmpdir(), 'session-reset-macos-fail-'));
  try {
    const deps = { home, platform: 'darwin' as const, env: {} };
    const seatsPath = join(home, 'seats.json');
    mkdirSync(join(home, '.elanous'), { recursive: true });
    writeFileSync(sessionKeychainManifestPath(home), '{broken');
    const lines: string[] = [];
    expect(await resetMacOsSession(deps, { out: (l) => lines.push(l), confirm: async () => { throw Error('must not ask'); } }, { seatsPath })).toBe('failed');
    expect(lines).toEqual(['Could not read macOS session keychain state; nothing was removed.']);

    writeFileSync(sessionKeychainManifestPath(home), JSON.stringify({ items: [{ service: 'session-key', account: 'elanous' }] }));
    let allowDelete = false;
    const keychain: MacOsKeychainOps = {
      async has() { return true; },
      async get() { return 'val'; },
      async delete() { return allowDelete; },
    };
    const brain = { vault: { get: async () => undefined, set: async () => {}, delete: async () => false }, statePath: join(home, 'brain.json') };
    expect(await resetMacOsSession(deps, { out: () => {}, confirm: async () => true }, { seatsPath, additionalSeatsPaths: [], keychain, brain })).toBe('failed');
    expect(existsSync(sessionKeychainManifestPath(home))).toBe(true);

    allowDelete = true;
    expect(await resetMacOsSession(deps, { out: () => {}, confirm: async () => true }, { seatsPath, additionalSeatsPaths: [], keychain, brain })).toBe('clean');
    expect(existsSync(sessionKeychainManifestPath(home))).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
