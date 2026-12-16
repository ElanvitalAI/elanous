// RTCU-MAC-PPPC-PROFILE — fake signing metadata in the test universe yields a PPPC profile with exactly two
// entries (Screen Recording and Accessibility). Ad-hoc input is refused. A changed designated requirement still
// generates and is flagged for redeploy. A Full Disk Access request is refused. No organization-name literal.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mdmPreapprovedDoctorRow } from '../../../../apps/desktop/src/health-doctor.js';
import {
  PppcProfileError,
  generatePppcProfile,
  readSignedArtifactMeta,
  renderPppcMobileconfig,
} from '../../../../apps/desktop/scripts/mac-pppc-profile.js';
import type { SimWorldScenario } from '../types.js';

const BUNDLE = 'ai.example.desktop';
const TEAM = 'ABCDE12345';
const DR = 'identifier "ai.example.desktop" and anchor apple generic and certificate leaf[subject.OU] = ABCDE12345';
const PRIOR_DR = 'identifier "ai.example.desktop" and anchor apple generic and certificate leaf[subject.OU] = ZZZZZ99999';

function fail(diff: string): { ok: false; diff: string; reason: string } {
  return { ok: false, diff, reason: diff };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-MAC-PPPC-PROFILE',
    title: 'Fake signing metadata yields two PPPC entries; ad-hoc and Full Disk Access are refused',
    async run(ctx) {
      const metaPath = join(ctx.universeRoot, 'signed-artifact.txt');
      writeFileSync(metaPath, [
        `Identifier: ${BUNDLE}`,
        `TeamIdentifier: ${TEAM}`,
        `designated-requirement: ${DR}`,
        'Authority: Developer ID Application',
      ].join('\n'));
      const meta = readSignedArtifactMeta(readFileSync(metaPath, 'utf8'));
      if (meta.bundleId !== BUNDLE || meta.teamId !== TEAM || meta.designatedRequirement !== DR || meta.adHoc) {
        return fail(`signing metadata was not read: ${JSON.stringify(meta)}`);
      }
      const profile = generatePppcProfile(meta);
      if (profile.entries.length !== 2) return fail(`expected 2 profile entries, got ${profile.entries.length}`);
      const services = profile.entries.map((entry) => entry.service).join(',');
      if (services !== 'ScreenCapture,Accessibility') return fail(`services ${services}`);
      if (profile.entries.some((entry) => entry.identifier !== BUNDLE || entry.teamId !== TEAM || entry.codeRequirement !== DR || entry.allowed !== true)) {
        return fail('entry fields did not follow the fake signing metadata');
      }
      const xml = renderPppcMobileconfig(profile);
      if (xml.includes('SystemPolicyAllFiles') || xml.includes('PayloadOrganization')) {
        return fail('profile granted Full Disk Access or baked in an organization name');
      }
      const source = readFileSync(new URL('../../../../apps/desktop/scripts/mac-pppc-profile.ts', import.meta.url), 'utf8');
      for (const literal of ['Acme', 'Northwind', 'Elanvital', 'Contoso']) {
        if (source.includes(literal)) return fail(`organization literal in generator: ${literal}`);
      }

      let adHocCode = '';
      try {
        generatePppcProfile(readSignedArtifactMeta([
          `Identifier: ${BUNDLE}`,
          'TeamIdentifier: not set',
          'designated-requirement: identifier "ai.example.desktop"',
          'Signature: adhoc',
        ].join('\n')));
      } catch (error) {
        adHocCode = error instanceof PppcProfileError ? error.code : 'other';
      }
      if (adHocCode !== 'ad-hoc-refused') return fail(`ad-hoc was not refused (${adHocCode || 'generated'})`);

      const changed = generatePppcProfile(meta, { previousDesignatedRequirement: PRIOR_DR });
      if (changed.entries.length !== 2 || !changed.redeployRequired) return fail('DR change did not flag redeploy');
      const row = mdmPreapprovedDoctorRow({
        profileDeployed: true,
        deployedDesignatedRequirement: PRIOR_DR,
        currentDesignatedRequirement: DR,
      });
      if (row.label !== 'MDM pre-approved' || row.status !== 'needs-redeploy') {
        return fail(`doctor row ${row.label}/${row.status}`);
      }

      let fdaCode = '';
      try {
        generatePppcProfile(meta, { services: ['ScreenCapture', 'SystemPolicyAllFiles'] });
      } catch (error) {
        fdaCode = error instanceof PppcProfileError ? error.code : 'other';
      }
      if (fdaCode !== 'full-disk-access-refused') return fail(`Full Disk Access was not refused (${fdaCode || 'generated'})`);

      ctx.recorder.event('pppc.profile', {
        entries: profile.entries.length,
        services,
        adHoc: 'refused',
        redeploy: changed.redeployRequired,
        doctor: row.status,
        fullDisk: 'refused',
      });
      return { ok: true };
    },
  },
];
