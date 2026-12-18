// Exercise the existing desktop first-run scene, plus the kit rollback guard in an isolated device store.
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as desktop } from '../desktop/DOCTOR-REMEDY-CATALOG.js';
import { importKit, kidOf, repairPolicy, type RepairPart } from '../../../../apps/desktop/src/doctor-remedy.js';
import { mergeManifest, signManifest, writeKit } from '../../../../scripts/release-loop/doctor-remedy-publish.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-REMEDY-CATALOG-ROLLBACK',
  title: 'Doctor signed remedies recover first-run dependencies',
  async run(ctx) {
    const result = await desktop[0]!.run(ctx);
    if (!result.ok) return result;
    const root = mkdtempSync(join(ctx.universeRoot, 'remedy-rollback-'));
    try {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
      const kid = kidOf(spki);
      const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
      const policy = { ...repairPolicy(), trustedKeys: [{ kid, spki }] };
      const bytes = Buffer.from('independent repair kit fixture');
      const part: RepairPart = { id: 'deps', kind: 'cli-deps-cache', symptom: 'FIRSTRUN_DEPS_MISSING', name: 'deps.tgz', sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
      const input = join(root, 'part');
      writeFileSync(input, bytes);
      const base = mergeManifest(null, part, kid, '2026-12-18T05:00:00Z', 5);
      const newer = signManifest({ ...base, sequence: 5 }, pem);
      const older = signManifest({ ...base, sequence: 4 }, pem);
      const kit = join(root, 'kit');
      const store = join(root, 'store');
      await writeKit(kit, newer, [{ part, path: input }], policy.kit.magic);
      const first = await importKit(kit, store, policy);
      await writeKit(kit, older, [{ part, path: input }], policy.kit.magic);
      const rollback = await importKit(kit, store, policy);
      ctx.recorder.event('ops.doctor-remedy.rollback', { accepted: first.ok, rejected: !rollback.ok });
      if (!first.ok || rollback.ok || rollback.code !== 'REPAIR_MANIFEST_ROLLBACK') return { ok: false, diff: `rollback: ${JSON.stringify({ first, rollback })}` };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
