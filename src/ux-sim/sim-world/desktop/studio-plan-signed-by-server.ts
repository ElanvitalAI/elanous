// STUDIO-PLAN-SIGNED-BY-SERVER — The plan comes as an answer signed by the server and a changed file on the computer opens nothing
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalEntitlementPayload, type EntitlementDocument, type UnsignedEntitlementDocument } from '../../../members/entitlement-sync.js';
import { createMemberClient } from '../../../members/member-client.js';
import { memberDevicePolicy } from '../../../members/member-device-policy.js';
import { mayUseStudio } from '../../../members/studio-access.js';
import { createMemberTierStore } from '../../../members/tier-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function signDoc(
  privateKey: KeyObject,
  fields: Partial<UnsignedEntitlementDocument> & { issuedAtMs: number; validDays: number; plan: string },
): EntitlementDocument {
  const unsigned: UnsignedEntitlementDocument = {
    schema: 'member-entitlements@1',
    keyId: fields.keyId ?? 'server-k1',
    memberFingerprint: fields.memberFingerprint ?? 'member-fp-1',
    plan: fields.plan,
    entitlements: fields.entitlements ?? {},
    issuedAt: new Date(fields.issuedAtMs).toISOString(),
    refreshAfter: new Date(fields.issuedAtMs + 60 * 60 * 1000).toISOString(),
    expiresAt: new Date(fields.issuedAtMs + fields.validDays * DAY_MS).toISOString(),
  };
  return { ...unsigned, sig: sign(null, Buffer.from(canonicalEntitlementPayload(unsigned)), privateKey).toString('base64') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'STUDIO-PLAN-SIGNED-BY-SERVER',
    title: 'The plan comes as an answer signed by the server and a changed file on the computer opens nothing',
    async run(ctx) {
      const wrong: string[] = [];
      const check = (name: string, got: unknown, want: unknown) => {
        ctx.recorder.event('studio-plan-signed.check', { name, got, want });
        if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
      };

      const serverKey = generateKeyPairSync('ed25519');
      const attackerKey = generateKeyPairSync('ed25519');
      const publicKeys = { 'server-k1': serverKey.publicKey.export({ type: 'spki', format: 'pem' }).toString() };
      const t0 = Date.parse('2026-12-25T00:00:00.000Z');
      let nowMs = t0;
      const now = () => nowMs;
      let offline = false;
      let serverDoc: EntitlementDocument = signDoc(serverKey.privateKey, { plan: 'pro', issuedAtMs: t0, validDays: 7 });

      const client = createMemberClient({
        baseUrl: 'https://members.example.test',
        fetch: (async () => {
          if (offline) throw new Error('network down');
          return Response.json(serverDoc);
        }) as unknown as typeof fetch,
      });

      const paidProStudio = { mode: 'paid' as const, plans: ['pro'] };
      const paidAdvStudio = { mode: 'paid' as const, plans: ['advanced'] };
      const openStudio = (ledgerPath: string, at = now) => ({
        pro: mayUseStudio(paidProStudio, { paidOpen: true, plan: createMemberTierStore({ ledgerPath, publicKeys, memberFingerprint: 'member-fp-1', now: at }) }).allowed,
        adv: mayUseStudio(paidAdvStudio, { paidOpen: true, plan: createMemberTierStore({ ledgerPath, publicKeys, memberFingerprint: 'member-fp-1', now: at }) }).allowed,
      });

      // 1. Signed server answer unlocks the declared plan (pro, not advanced).
      const ledgerPath = join(ctx.universeRoot, 'member-tier.json');
      const synced = await client.syncEntitlements({ memberFingerprint: 'member-fp-1', publicKeys, ledgerPath, now });
      check('signed server answer syncs pro', [synced.ok, synced.tier, openStudio(ledgerPath)], [true, 'pro', { pro: true, adv: false }]);

      // 2. Changed local file on the computer opens nothing.
      const tamperedPlainPath = join(ctx.universeRoot, 'tampered-plain-tier.json');
      writeFileSync(tamperedPlainPath, JSON.stringify({ tier: 'advanced' }));
      check('plain edited member-tier.json opens nothing', openStudio(tamperedPlainPath), { pro: false, adv: false });

      const tamperedVerifiedPath = join(ctx.universeRoot, 'tampered-verified-tier.json');
      writeFileSync(`${tamperedVerifiedPath}.verified`, JSON.stringify({ ...serverDoc, plan: 'advanced' }));
      check('tampered signed ledger opens nothing', openStudio(tamperedVerifiedPath), { pro: false, adv: false });

      // 3. App policy holds only public keys (never private keys).
      const policyKeysText = JSON.stringify(memberDevicePolicy.publicKeys) + JSON.stringify(publicKeys);
      check('app holds only public keys', /PRIVATE KEY/.test(policyKeysText), false);

      // 4. Forged, unknown-key, or old/stale answers are refused.
      const forgedLedger = join(ctx.universeRoot, 'forged-tier.json');
      serverDoc = signDoc(attackerKey.privateKey, { plan: 'advanced', issuedAtMs: t0, validDays: 7 });
      const forged = await client.syncEntitlements({ memberFingerprint: 'member-fp-1', publicKeys, ledgerPath: forgedLedger, now });
      check('forged signature refused', [forged.ok, forged.reason, openStudio(forgedLedger)], [false, 'invalid-signature', { pro: false, adv: false }]);

      const staleLedger = join(ctx.universeRoot, 'stale-tier.json');
      serverDoc = signDoc(serverKey.privateKey, { plan: 'pro', issuedAtMs: t0 - 10 * DAY_MS, validDays: 7 });
      const stale = await client.syncEntitlements({ memberFingerprint: 'member-fp-1', publicKeys, ledgerPath: staleLedger, now });
      check('stale expired answer refused', [stale.ok, stale.reason, openStudio(staleLedger)], [false, 'expired-document', { pro: false, adv: false }]);

      const replayLedger = join(ctx.universeRoot, 'replay-tier.json');
      const oldProDoc = signDoc(serverKey.privateKey, { plan: 'pro', issuedAtMs: t0, validDays: 7 });
      serverDoc = signDoc(serverKey.privateKey, { plan: 'free', issuedAtMs: t0 + 1000, validDays: 7 });
      await client.syncEntitlements({ memberFingerprint: 'member-fp-1', publicKeys, ledgerPath: replayLedger, now: () => t0 + 1000 });
      serverDoc = oldProDoc;
      const replayed = await client.syncEntitlements({ memberFingerprint: 'member-fp-1', publicKeys, ledgerPath: replayLedger, now: () => t0 + 2000 });
      check('older answer replay refused', [replayed.ok, replayed.reason, openStudio(replayLedger, () => t0 + 2000)], [false, 'older-document', { pro: false, adv: false }]);

      // 5. Offline: last good answer works for the declared 7 days, then stops when expired.
      offline = true;
      nowMs = t0 + 6 * DAY_MS;
      const offlineValid = await client.syncEntitlements({ memberFingerprint: 'member-fp-1', publicKeys, ledgerPath, now });
      check('offline within declared 7 days works', [offlineValid.tier, offlineValid.source, offlineValid.reason, openStudio(ledgerPath)], ['pro', 'last-verified', 'network-error', { pro: true, adv: false }]);

      nowMs = t0 + 7 * DAY_MS;
      const offlineExpired = await client.syncEntitlements({ memberFingerprint: 'member-fp-1', publicKeys, ledgerPath, now });
      check('offline after declared 7 days expires', [offlineExpired.tier, offlineExpired.source, offlineExpired.reason, openStudio(ledgerPath)], ['free', 'unverified', 'network-error', { pro: false, adv: false }]);

      ctx.recorder.event('simkit.metric', { tasks: 5, completed: wrong.length === 0 ? 5 : 0, hints: 0, calls: 6 });
      return wrong.length ? simWorldFailure(wrong.join('\n')) : { ok: true };
    },
  },
];
