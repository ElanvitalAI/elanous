import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  syncMemberEntitlements,
  type EntitlementDocument,
  type EntitlementOfflineGracePolicy,
} from '../../../members/entitlement-sync.js';
import {
  createMemberTierStore,
  defaultMemberTierLedgerPath,
  memberTierResolver,
} from '../../../members/tier-store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const CANARY_KEY = 'canary-hmac-secret-9f8e7d6c5b4a';
const BASE_EPOCH_MS = 1_765_324_800_000;
const TTL_MS = 600_000;
const POLICY: EntitlementOfflineGracePolicy = { offlineGraceMs: 300_000 };

// Independently precomputed HMAC-SHA256 hex vectors for canonical payloads:
// {"entitlements":["secret-vault","smart-router"],"expiresAt":1765325400000,"issuedAt":1765324800000,"plan":"free"|"pro"}
const FIXED_FREE_VECTOR_SIG = 'af1e21204af4e7b72442ead089396182ef5f6bca3195687806e1c9e5c50f6362';
const FIXED_PRO_VECTOR_SIG = 'd533aa3bd33a0e3829bc42f2d1a315bb2d6f9c5bbccacf4f85b63a14eb8c287e';

function makeVectorDoc(
  plan: 'free' | 'pro',
  issuedAt: number,
  expiresAt: number,
  sig: string,
): EntitlementDocument {
  return {
    plan,
    entitlements: ['secret-vault', 'smart-router'],
    issuedAt,
    expiresAt,
    sig,
  };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'MEMBER-ENTITLEMENT-SYNC',
    title: 'Verify signed entitlements sync to member-tier.json, offline grace, free fallback, and zero secret leaks',
    async run({ recorder }) {
      const universe = mkdtempSync(join(tmpdir(), 'sim-member-entitlement-sync-'));
      const fakeHome = join(universe, 'home');
      const fakeConfigDir = join(universe, 'config');
      const fakeStateDir = join(universe, 'state');

      const prevHome = process.env.HOME;
      const prevConfigDir = process.env.ELANOUS_CONFIG_DIR;
      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      const prevRouterTier = process.env.ELANOUS_ROUTER_TIER;

      process.env.HOME = fakeHome;
      process.env.ELANOUS_CONFIG_DIR = fakeConfigDir;
      process.env.ELANOUS_STATE_DIR = fakeStateDir;
      delete process.env.ELANOUS_ROUTER_TIER;

      const observedPayloads: string[] = [];

      try {
        const ledgerPath = defaultMemberTierLedgerPath();
        const issuedAt = BASE_EPOCH_MS;
        const expiresAt = BASE_EPOCH_MS + TTL_MS;

        // 1. Synthetic session -> fixed-vector free document -> member-tier.json -> readMemberTier === 'free'
        const freeDoc = makeVectorDoc('free', issuedAt, expiresAt, FIXED_FREE_VECTOR_SIG);
        const freeRes = await syncMemberEntitlements({
          fetchEntitlements: () => freeDoc,
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => issuedAt + 1_000,
          ledgerPath,
        });
        observedPayloads.push(JSON.stringify(freeRes));

        if (!freeRes.ok || freeRes.tier !== 'free' || freeRes.source !== 'synced' || freeRes.locked !== false) {
          return fail('free-sync-failed', `Expected ok synced free result, got ${JSON.stringify(freeRes)}`);
        }
        if (!existsSync(ledgerPath)) {
          return fail('ledger-missing', `Expected member-tier.json at ${ledgerPath}`);
        }
        const modeAfterFree = statSync(ledgerPath).mode & 0o777;
        if (modeAfterFree !== 0o600) {
          return fail('ledger-permissions', `Expected 0600 mode on member-tier.json, got ${modeAfterFree.toString(8)}`);
        }
        const freeRaw = readFileSync(ledgerPath, 'utf8');
        observedPayloads.push(freeRaw);
        const freeStore = createMemberTierStore({ ledgerPath });
        const freeResolved = memberTierResolver(freeStore, {} as NodeJS.ProcessEnv).currentTier();
        if (freeStore.currentTier() !== 'free' || freeResolved !== 'free') {
          return fail('free-tier-readback', `Expected literal 'free', got store=${freeStore.currentTier()} resolved=${freeResolved}`);
        }

        // 2. Fixed-vector pro document -> atomic write + 0600 + no leftover tmp files
        const proDoc = makeVectorDoc('pro', issuedAt, expiresAt, FIXED_PRO_VECTOR_SIG);
        const proRes = await syncMemberEntitlements({
          fetchEntitlements: () => proDoc,
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => issuedAt + 2_000,
          ledgerPath,
        });
        observedPayloads.push(JSON.stringify(proRes));

        if (!proRes.ok || proRes.tier !== 'pro' || proRes.source !== 'synced') {
          return fail('pro-sync-failed', `Expected ok synced pro result, got ${JSON.stringify(proRes)}`);
        }
        const tmpLeftovers = readdirSync(dirname(ledgerPath)).filter((name) => name.includes('.tmp'));
        if (tmpLeftovers.length > 0) {
          return fail('tmp-leftover', `Found leftover temp files: ${tmpLeftovers.join(', ')}`);
        }
        if (createMemberTierStore({ ledgerPath }).currentTier() !== 'pro') {
          return fail('pro-tier-readback', 'Expected member-tier.json to report literal pro');
        }

        // 3. Network failure within offline grace boundary (now === expiresAt + offlineGraceMs) -> preserves pro, unlocked
        const graceRes = await syncMemberEntitlements({
          fetchEntitlements: () => {
            throw new Error(`network failure (${CANARY_KEY} must not leak)`);
          },
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => expiresAt + POLICY.offlineGraceMs,
          ledgerPath,
          previousVerifiedDoc: proDoc,
        });
        observedPayloads.push(JSON.stringify(graceRes));

        if (!graceRes.ok || graceRes.tier !== 'pro' || graceRes.source !== 'offline-grace' || graceRes.locked !== false) {
          return fail('offline-grace-failed', `Expected pro offline-grace at boundary, got ${JSON.stringify(graceRes)}`);
        }
        if (createMemberTierStore({ ledgerPath }).currentTier() !== 'pro') {
          return fail('grace-overwrote-ledger', 'Expected member-tier.json to stay pro during offline grace');
        }

        // 3b. Network failure within offline grace when ledger is missing -> writes pro so tier-store reads pro
        unlinkSync(ledgerPath);
        const graceMissingRes = await syncMemberEntitlements({
          fetchEntitlements: () => {
            throw new Error(`network failure (${CANARY_KEY} must not leak)`);
          },
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => expiresAt + POLICY.offlineGraceMs,
          ledgerPath,
          previousVerifiedDoc: proDoc,
        });
        observedPayloads.push(JSON.stringify(graceMissingRes));

        if (
          !graceMissingRes.ok ||
          graceMissingRes.tier !== 'pro' ||
          graceMissingRes.source !== 'offline-grace' ||
          !graceMissingRes.fileWritten ||
          graceMissingRes.locked !== false
        ) {
          return fail('offline-grace-missing-failed', `Expected pro offline-grace write when ledger missing, got ${JSON.stringify(graceMissingRes)}`);
        }
        if (createMemberTierStore({ ledgerPath }).currentTier() !== 'pro') {
          return fail('offline-grace-missing-readback', 'Expected tier-store to read pro after offline grace from missing ledger');
        }

        // 3c. Network failure within offline grace when ledger is 'free' -> updates ledger to pro so tier-store reads pro
        await syncMemberEntitlements({
          fetchEntitlements: () => freeDoc,
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => issuedAt + 2_500,
          ledgerPath,
        });
        if (createMemberTierStore({ ledgerPath }).currentTier() !== 'free') {
          return fail('offline-grace-free-precondition', 'Expected ledger to be free before grace recovery check');
        }
        const graceFromFreeRes = await syncMemberEntitlements({
          fetchEntitlements: () => {
            throw new Error(`network failure (${CANARY_KEY} must not leak)`);
          },
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => expiresAt + POLICY.offlineGraceMs,
          ledgerPath,
          previousVerifiedDoc: proDoc,
        });
        observedPayloads.push(JSON.stringify(graceFromFreeRes));

        if (
          !graceFromFreeRes.ok ||
          graceFromFreeRes.tier !== 'pro' ||
          graceFromFreeRes.source !== 'offline-grace' ||
          !graceFromFreeRes.fileWritten ||
          graceFromFreeRes.locked !== false
        ) {
          return fail('offline-grace-from-free-failed', `Expected pro offline-grace write when ledger was free, got ${JSON.stringify(graceFromFreeRes)}`);
        }
        if (createMemberTierStore({ ledgerPath }).currentTier() !== 'pro') {
          return fail('offline-grace-from-free-readback', 'Expected tier-store to read pro after offline grace from free ledger');
        }

        // 4. Past offline grace boundary (now === expiresAt + offlineGraceMs + 1) -> free fallback, unlocked
        const expiredRes = await syncMemberEntitlements({
          fetchEntitlements: () => proDoc,
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => expiresAt + POLICY.offlineGraceMs + 1,
          ledgerPath,
          previousVerifiedDoc: proDoc,
        });
        observedPayloads.push(JSON.stringify(expiredRes));

        if (expiredRes.ok || expiredRes.tier !== 'free' || expiredRes.source !== 'free-fallback' || expiredRes.locked !== false) {
          return fail('grace-expiry-failed', `Expected free-fallback past grace, got ${JSON.stringify(expiredRes)}`);
        }
        if (memberTierResolver(createMemberTierStore({ ledgerPath }), {} as NodeJS.ProcessEnv).currentTier() !== 'free') {
          return fail('grace-expiry-readback', 'Expected tier-store to fall back to literal free past grace');
        }

        // 5. Forged signature (both incoming and previousVerifiedDoc forged) -> free fallback, unlocked
        const forgedDoc: EntitlementDocument = {
          ...proDoc,
          sig: '0'.repeat(64),
        };
        const forgedRes = await syncMemberEntitlements({
          fetchEntitlements: () => forgedDoc,
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => issuedAt + 3_000,
          ledgerPath,
          previousVerifiedDoc: forgedDoc,
        });
        observedPayloads.push(JSON.stringify(forgedRes));

        if (
          forgedRes.ok ||
          forgedRes.tier !== 'free' ||
          forgedRes.source !== 'free-fallback' ||
          forgedRes.reason !== 'invalid-signature' ||
          forgedRes.locked !== false
        ) {
          return fail('forged-sig-accepted', `Expected invalid-signature free-fallback, got ${JSON.stringify(forgedRes)}`);
        }
        if (memberTierResolver(createMemberTierStore({ ledgerPath }), {} as NodeJS.ProcessEnv).currentTier() !== 'free') {
          return fail('forged-sig-readback', 'Expected literal free after forged signature');
        }

        // 5b. Tampered payload with fixed vector signature -> rejected as invalid-signature
        const tamperedDoc: EntitlementDocument = {
          ...proDoc,
          plan: 'advanced',
        };
        const tamperedRes = await syncMemberEntitlements({
          fetchEntitlements: () => tamperedDoc,
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => issuedAt + 3_500,
          ledgerPath,
          previousVerifiedDoc: tamperedDoc,
        });
        observedPayloads.push(JSON.stringify(tamperedRes));

        if (
          tamperedRes.ok ||
          tamperedRes.tier !== 'free' ||
          tamperedRes.source !== 'free-fallback' ||
          tamperedRes.reason !== 'invalid-signature' ||
          tamperedRes.locked !== false
        ) {
          return fail('tampered-payload-accepted', `Expected invalid-signature for tampered payload, got ${JSON.stringify(tamperedRes)}`);
        }

        // 5c. Existing free ledger + valid previousVerifiedDoc (pro) + forged response -> must stay free (no offline grace)
        await syncMemberEntitlements({
          fetchEntitlements: () => freeDoc,
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => issuedAt + 3_700,
          ledgerPath,
        });
        if (createMemberTierStore({ ledgerPath }).currentTier() !== 'free') {
          return fail('forged-with-prev-pro-precondition', 'Expected ledger to be free before forged-with-prev-pro check');
        }
        const forgedWithPrevProRes = await syncMemberEntitlements({
          fetchEntitlements: () => forgedDoc,
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => issuedAt + 3_750,
          ledgerPath,
          previousVerifiedDoc: proDoc,
        });
        observedPayloads.push(JSON.stringify(forgedWithPrevProRes));

        if (
          forgedWithPrevProRes.ok ||
          forgedWithPrevProRes.tier !== 'free' ||
          forgedWithPrevProRes.source !== 'free-fallback' ||
          forgedWithPrevProRes.reason !== 'invalid-signature' ||
          forgedWithPrevProRes.locked !== false
        ) {
          return fail(
            'forged-applied-offline-grace',
            `Expected free-fallback on forged response even with valid previousVerifiedDoc, got ${JSON.stringify(forgedWithPrevProRes)}`,
          );
        }
        if (memberTierResolver(createMemberTierStore({ ledgerPath }), {} as NodeJS.ProcessEnv).currentTier() !== 'free') {
          return fail('forged-with-prev-pro-readback', 'Expected tier-store to stay free after forged response with valid previousVerifiedDoc');
        }

        // 5d. Existing free ledger + valid previousVerifiedDoc (pro within grace) + expired response -> must stay free (no offline grace)
        const expiredWithPrevProRes = await syncMemberEntitlements({
          fetchEntitlements: () => proDoc,
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => expiresAt + 1_000,
          ledgerPath,
          previousVerifiedDoc: proDoc,
        });
        observedPayloads.push(JSON.stringify(expiredWithPrevProRes));

        if (
          expiredWithPrevProRes.ok ||
          expiredWithPrevProRes.tier !== 'free' ||
          expiredWithPrevProRes.source !== 'free-fallback' ||
          expiredWithPrevProRes.reason !== 'expired' ||
          expiredWithPrevProRes.locked !== false
        ) {
          return fail(
            'expired-applied-offline-grace',
            `Expected free-fallback on expired response even with previousVerifiedDoc within grace, got ${JSON.stringify(expiredWithPrevProRes)}`,
          );
        }
        if (memberTierResolver(createMemberTierStore({ ledgerPath }), {} as NodeJS.ProcessEnv).currentTier() !== 'free') {
          return fail('expired-with-prev-pro-readback', 'Expected tier-store to stay free after expired response with previousVerifiedDoc');
        }

        // 6. Malformed document -> free fallback, unlocked
        const malformedRes = await syncMemberEntitlements({
          fetchEntitlements: () => ({ plan: '', entitlements: null }),
          hmacKey: CANARY_KEY,
          policy: POLICY,
          now: () => issuedAt + 4_000,
          ledgerPath,
        });
        observedPayloads.push(JSON.stringify(malformedRes));

        if (malformedRes.ok || malformedRes.tier !== 'free' || malformedRes.reason !== 'malformed-document' || malformedRes.locked !== false) {
          return fail('malformed-doc-failed', `Expected malformed-document free-fallback, got ${JSON.stringify(malformedRes)}`);
        }

        // 7. Canary check: secret must never appear in results, ledger file, or recorded events
        const finalLedgerRaw = readFileSync(ledgerPath, 'utf8');
        observedPayloads.push(finalLedgerRaw);
        const eventPayload = {
          freeTier: freeRes.tier,
          proTier: proRes.tier,
          graceSource: graceRes.source,
          forgedReason: forgedRes.reason,
          malformedReason: malformedRes.reason,
          canaryChecked: true,
        };
        observedPayloads.push(JSON.stringify(eventPayload));

        if (observedPayloads.some((chunk) => chunk.includes(CANARY_KEY))) {
          return fail('secret-canary-leaked', 'Secret canary value appeared in sync output, ledger, or recorded event');
        }

        recorder.event('member-entitlement-sync.verified', eventPayload);
        return { ok: true };
      } finally {
        if (prevHome === undefined) delete process.env.HOME;
        else process.env.HOME = prevHome;
        if (prevConfigDir === undefined) delete process.env.ELANOUS_CONFIG_DIR;
        else process.env.ELANOUS_CONFIG_DIR = prevConfigDir;
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
        if (prevRouterTier === undefined) delete process.env.ELANOUS_ROUTER_TIER;
        else process.env.ELANOUS_ROUTER_TIER = prevRouterTier;
        rmSync(universe, { recursive: true, force: true });
      }
    },
  },
];
