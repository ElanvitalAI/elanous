import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import {
  assertGdeltEgressAllowed,
  auditGdeltProviderBundle,
  GdeltEgressDeniedError,
  loadGdeltFixtureEvents,
} from '../../../domains/mkt-provider-gdelt.js';

const REPO = resolve(import.meta.dir, '../../../..');
const BUNDLE_DIR = join(REPO, 'plugins/mkt-provider-gdelt');
const FIXTURE_PATH = join(BUNDLE_DIR, 'fixtures/gdelt-2022-fed-krw.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MKT-PROVIDER-GDELT',
    title: 'GDELT provider 2022 fixture -> event@1 sourceId and out-of-bundle egress denial',
    async run(ctx) {
      const audit = auditGdeltProviderBundle(BUNDLE_DIR);
      const replay1 = loadGdeltFixtureEvents(FIXTURE_PATH);
      const replay2 = loadGdeltFixtureEvents(FIXTURE_PATH);

      let deniedOutOfBundle = false;
      try {
        assertGdeltEgressAllowed(`https://untrusted-${ctx.seed}.example.com/feed`, audit.allowedEgressDomains);
      } catch (err) {
        deniedOutOfBundle = err instanceof GdeltEgressDeniedError;
      }

      ctx.recorder.event('gdelt.replay', {
        auditOk: audit.ok,
        secretCount: audit.requiredSecrets.length,
        eventCount: replay1.events.length,
        firstSourceId: replay1.events[0]?.sourceId ?? null,
        deterministic: replay1.canonicalHash === replay2.canonicalHash,
        deniedOutOfBundle,
      });

      const allValidEventV1 = replay1.events.length === 3
        && replay1.events.every((ev) => ev.schema === 'event@1' && ev.provider === 'gdelt' && ev.sourceId.startsWith('gdelt:2022'));

      const ok = audit.ok
        && audit.codeFiles.length === 0
        && audit.requiredSecrets.length === 0
        && allValidEventV1
        && replay1.canonicalHash === replay2.canonicalHash
        && deniedOutOfBundle;

      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: 'GDELT provider audit, event@1 fixture replay, or egress denial failed',
            diff: JSON.stringify({ auditOk: audit.ok, allValidEventV1, deniedOutOfBundle }),
          };
    },
  },
];
