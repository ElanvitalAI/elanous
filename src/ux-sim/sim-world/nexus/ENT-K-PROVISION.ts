import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyEnterpriseSpaceDocument } from '../../../nexus/members/enterprise-k-provision.js';
import type { SimWorldScenario } from '../types.js';

const { fixture } = Bun.YAML.parse(readFileSync(new URL('../../worlds/packs/nexus/ENT-K-PROVISION.yaml', import.meta.url), 'utf8')) as {
  fixture: { orgDisplayName: string; document: string; incomplete: string; unrelated: string };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENT-K-PROVISION',
  title: 'Incomplete and unrelated operational records cannot pass',
  async run(ctx) {
    // a scene-only directory: a record already in the universe is never overwritten
    const path = join(mkdtempSync(join(ctx.universeRoot, 'ent-k-provision-record-')), fixture.document);
    assert.equal(verifyEnterpriseSpaceDocument(path, fixture.orgDisplayName).pass, false);
    writeFileSync(path, fixture.incomplete);
    assert.deepEqual(verifyEnterpriseSpaceDocument(path, fixture.orgDisplayName).missing, ['code', 'seeds', 'guide']);
    writeFileSync(path, fixture.unrelated);
    assert.deepEqual(verifyEnterpriseSpaceDocument(path, fixture.orgDisplayName).missing, ['space', 'code', 'seeds', 'guide']);
    return { ok: false, diff: 'operational provisioning and record not verified', reason: 'operational provisioning and record not verified' };
  },
}];
