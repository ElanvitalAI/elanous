// SESSION-RESET-MACOS — Session reset on macOS — preview, remove grant links, session keys and caches, doctor clean
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildOnboardingReport } from '../../../cli/doctor-onboarding.js';
import { applyClassLlm, codexConfigPath, codexEnvPath } from '../../../kit/compute-grant/codex-setup.js';
import { grantLinksPath, inspectClassSession, sessionCachesManifestPath, sessionKeychainManifestPath } from '../../../onboarding/class-session-inspection.js';
import { resetMacOsSession, type MacOsKeychainOps } from '../../../onboarding/session-reset.js';
import { type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SESSION-RESET-MACOS',
    title: 'Session reset on macOS — preview, remove grant links, session keys and caches, doctor clean',
    async run(ctx) {
      const home = join(ctx.universeRoot, 'mba-home');
      mkdirSync(join(home, '.codex'), { recursive: true });
      mkdirSync(join(home, '.elanous'), { recursive: true });
      const deps = { home, platform: 'darwin' as const, env: {}, protect: () => {} };

      const cfg = codexConfigPath(home);
      const env = codexEnvPath(home);
      writeFileSync(cfg, 'model = "personal"\n');
      writeFileSync(env, 'PERSONAL=yes\n');
      const applied = await applyClassLlm({
        provider: 'fixture',
        apiBase: 'https://example.test',
        providerId: 'class',
        profile: 'class',
        envKey: 'CLASS_TEST',
        model: 'class-model',
        wireApi: 'responses',
        key: 'synthetic-secret',
      }, deps, 'grant-mba-1');
      assert.equal(applied.ok, true);

      const seatsPath = join(home, 'seats.json');
      const deviceSeatsPath = join(home, '.elanous', 'grant-seats.json');
      writeFileSync(seatsPath, JSON.stringify({
        seats: [{ seat: 'seat-mba-1', grant: 'grant-mba-1', relay: 'https://relay.test', token: 'token-mba-1', from: 'class', jobs: [], until: '2030-01-01', redeemedAt: '2027-01-01' }],
        pending: [],
      }));
      writeFileSync(deviceSeatsPath, JSON.stringify({ seats: [], pending: [] }));
      writeFileSync(grantLinksPath(home), JSON.stringify({ links: ['elanous://grant/ELN-2468-1357?relay=https%3A%2F%2Frelay.test'] }));

      // E1: keychain item created by session vs personal keychain item
      const keychain = new Map<string, string>([
        ['elanous:mba-session-key', 'synthetic-session-key'],
        ['elanous:personal-key', 'synthetic-personal-key'],
      ]);
      const keychainOps: MacOsKeychainOps = {
        async has(service, account = 'elanous') { return keychain.has(`${account}:${service}`); },
        async get(service, account = 'elanous') { return keychain.get(`${account}:${service}`); },
        async delete(service, account = 'elanous') { return keychain.delete(`${account}:${service}`); },
      };
      writeFileSync(sessionKeychainManifestPath(home), JSON.stringify({ items: [{ service: 'mba-session-key', account: 'elanous' }] }));

      const cacheDir = join(home, 'Library', 'Caches', 'elanous');
      const trackedCache = join(home, '.cache', 'mba_session_api_key');
      const unrelatedCache = join(home, '.cache', 'unrelated.txt');
      mkdirSync(cacheDir, { recursive: true });
      mkdirSync(join(home, '.cache'), { recursive: true });
      writeFileSync(join(cacheDir, 'session.cache'), '1');
      writeFileSync(trackedCache, 'cached');
      writeFileSync(unrelatedCache, 'keep');
      writeFileSync(sessionCachesManifestPath(home), JSON.stringify({ paths: [trackedCache] }));

      const doctor = () => buildOnboardingReport({
        platform: 'darwin',
        home,
        env: {},
        exists: existsSync,
        run: () => null,
        classSession: () => inspectClassSession(deps, seatsPath, [deviceSeatsPath]),
      }, { tools: [], pathDirs: [] }).env.find((r) => r.id === 'class-session');

      assert.equal(doctor()?.status, 'human');

      const previewLines: string[] = [];
      const brain = { vault: { get: async () => undefined, set: async () => {}, delete: async () => false }, statePath: join(home, 'brain.json') };
      const fetchOk = async () => Response.json({});

      const cancelled = await resetMacOsSession(deps, {
        out: (l) => previewLines.push(l),
        confirm: async () => false,
      }, { seatsPath, additionalSeatsPaths: [deviceSeatsPath], keychain: keychainOps, brain, fetch: fetchOk });
      assert.equal(cancelled, 'cancelled');
      assert.equal(previewLines[0], 'macOS session reset preview:');
      assert.equal(keychain.has('elanous:mba-session-key'), true);

      const result = await resetMacOsSession(deps, {
        out: () => {},
        confirm: async () => true,
      }, { seatsPath, additionalSeatsPaths: [deviceSeatsPath], keychain: keychainOps, brain, fetch: fetchOk });
      assert.equal(result, 'clean');

      // C1: grant links, session keys and caches removed; doctor reports clean
      assert.equal(existsSync(grantLinksPath(home)), false);
      assert.equal(existsSync(cacheDir), false);
      assert.equal(existsSync(trackedCache), false);
      assert.equal(readFileSync(unrelatedCache, 'utf8'), 'keep');
      assert.equal(readFileSync(cfg, 'utf8'), 'model = "personal"\n');
      assert.equal(readFileSync(env, 'utf8'), 'PERSONAL=yes\n');
      assert.deepEqual(doctor(), {
        id: 'class-session',
        status: 'ok',
        value: 'Clean — no session grant links, keys or caches remain on this side.',
      });

      // E1: session keychain item removed; personal keychain item untouched
      assert.equal(keychain.has('elanous:mba-session-key'), false);
      assert.equal(keychain.get('elanous:personal-key'), 'synthetic-personal-key');

      ctx.recorder.event('session-reset.macos', { result, doctorStatus: doctor()?.status });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 2 });
      return { ok: true };
    },
  },
];
