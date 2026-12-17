// One isolated member database; each step uses the production module, not a parallel schema.
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { migrateOrgLedger, createOrgLedger } from '../../../nexus/members/org-ledger.js';
import { createOrgAdminStore } from '../../../nexus/members/org-admin-store.js';
import { createOrgMarketStore } from '../../../nexus/members/org-market-store.js';
import { createEnterpriseBucketApi } from '../../../nexus/members/enterprise-bucket.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { provisionEnterpriseWorkshopSpace, renderEnterpriseSpaceRecord, type EnterpriseWorkshopProvisionInput } from '../../../nexus/members/enterprise-k-provision.js';
import type { MemberStore } from '../../../nexus/members/member-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENT-LEDGER-UNIFY',
  title: 'Five enterprise modules read and write one member database',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'members.sqlite');
    const db = new Database(path, { create: true });
    let admin: ReturnType<typeof createOrgAdminStore> | undefined;
    let market: ReturnType<typeof createOrgMarketStore> | undefined;
    let bucket: ReturnType<typeof createEnterpriseBucketApi> | undefined;
    let stage = 'ledger migration';
    try {
      // A minimal fake member device; enterprise schemas are created only by product code.
      db.exec('CREATE TABLE members (id TEXT PRIMARY KEY, email TEXT, name TEXT)');
      db.query('INSERT INTO members (id, email, name) VALUES (?, ?, ?)').run('member-1', 'member@example.test', 'Member');
      migrateOrgLedger(db);
      const ledger = createOrgLedger(db, { assertOpen: () => {}, nowIso: () => '2026-12-01T00:00:00.000Z', activeForAuth: () => true });
      ctx.recorder.step('admin creates org after member ledger migration');
      stage = 'admin create';
      admin = createOrgAdminStore({ path, now: () => Date.parse('2026-12-01T00:00:00.000Z') });
      const org = admin.createOrg({ slug: 'scene-org', displayName: 'Scene Org', plan: 'enterprise-trial', actorEmailSha256: 'a'.repeat(64) });
      if (ledger.getOrg('scene-org')?.displayName !== 'Scene Org') throw new Error('ledger did not read admin-created org');
      ctx.recorder.event('enterprise.admin', { displayName: ledger.getOrg('scene-org')?.displayName });

      stage = 'ledger signup';
      ledger.issueOrgSignupCode({ orgId: org.id, code: 'SCENE-CODE' });
      const joined = ledger.redeemOrgSignupCode('member-1', 'SCENE-CODE');
      if (joined.outcome !== 'joined' || ledger.listOrgMembers(org.id).length !== 1) throw new Error('signup did not create one membership');
      ctx.recorder.event('enterprise.signup', { outcome: joined.outcome, members: ledger.listOrgMembers(org.id).length });

      stage = 'market';
      market = createOrgMarketStore({ dbPath: path });
      if (market.findOrg('scene-org')?.name !== 'Scene Org') throw new Error('market did not read admin-created org');
      market.publishItem({ orgId: org.id, kind: 'plugin', name: 'scene-plugin', version: '1.0.0', artifact: { sha256: 'b'.repeat(64), bytes: 5, key: 'scene.zip' } });
      if (market.buildSignedIndex(org.id).index.plugins[0]?.name !== 'scene-plugin') throw new Error('market did not read published plugin');
      ctx.recorder.event('enterprise.market', { plugin: 'scene-plugin' });

      stage = 'bucket';
      bucket = createEnterpriseBucketApi({ dbPath: path, memberStore: { memberForSession: () => ({ id: 'member-1' }) as ReturnType<MemberStore['memberForSession']> } });
      bucket.setOrgQuota(org.id, { maxBytes: 100, maxFiles: 5, maxFileBytes: 100 });
      const url = `http://example.test/v1/orgs/${org.id}/bucket/files/note.txt`;
      const put = await bucket.handle(new Request(url, { method: 'PUT', headers: { authorization: 'Bearer scene' }, body: 'hello' }));
      if (put?.status !== 200 && put?.status !== 201) throw new Error(`bucket PUT status ${put?.status}`);
      const get = await bucket.handle(new Request(url, { headers: { authorization: 'Bearer scene' } }));
      if (get?.status !== 200 || await get.text() !== 'hello') throw new Error('bucket GET did not return hello');
      ctx.recorder.event('enterprise.bucket', { content: 'hello' });

      stage = 'provision';
      const provisionInput: EnterpriseWorkshopProvisionInput = { orgId: org.id, orgSlug: 'scene-org', orgDisplayName: 'Scene Org', planKey: 'enterprise-trial', trialEndsAtIso: '2027-01-01T00:00:00.000Z', quotaBytes: 100, signupCode: 'WORKSHOP-CODE', signupMaxUses: 5, seedPlugins: ['sample-one', 'sample-two'].map(id => ({ id, title: id, version: '1.0.0', license: 'MIT', securityScan: 'safe', summary: 'Example' })), workspaceUrl: 'https://example.test', nowIso: '2026-12-01T00:00:00.000Z' };
      // a scene-only directory: an ENTERPRISE-SPACE.md already in the universe is never overwritten
      const recordPath = join(mkdtempSync(join(ctx.universeRoot, 'ent-ledger-unify-record-')), 'ENTERPRISE-SPACE.md');
      writeFileSync(recordPath, renderEnterpriseSpaceRecord(provisionInput));
      const receipt = provisionEnterpriseWorkshopSpace(db, provisionInput, recordPath);
      if (receipt.orgCreated !== false || receipt.signupCode !== 'WORKSHOP-CODE' || ledger.listOrgSignupCodes(org.id).some(c => c.code === 'WORKSHOP-CODE') !== true) throw new Error('provision did not reuse org and write a ledger-readable code');
      ctx.recorder.event('enterprise.provision', { orgCreated: receipt.orgCreated, code: receipt.signupCode });
      return { ok: true };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      ctx.recorder.event('enterprise.failure', { stage, detail });
      return { ok: false, reason: `${stage}: ${detail}`, diff: `${stage}: ${detail}` };
    } finally {
      bucket?.close(); market?.close(); admin?.close(); db.close();
    }
  },
}];
