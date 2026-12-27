import { resolveHelpdeskLocation, locationPolicy, type DeviceGroup, type LocationResolution } from '../../../office/helpdesk-location-resolver.js';
import type { SimWorldScenario } from '../types.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveDesktopHelpdeskLocation } from '../../../desktop/office-job.js';
import { applyOffice } from '../../../resource-ledger/office-roster.js';

// Synthetic world facts only. The real ledger adapter remains OFFICE-DEVICE-GROUP-LEDGER's interface.
const groups: DeviceGroup[] = [
  { id: 'fixture-west', tags: ['west lab', 'western room'], deviceIds: ['fixture-device-a'] },
  { id: 'fixture-east', tags: ['east lab'], deviceIds: ['fixture-device-b'] },
];
export const locationCases: { id: string; sentence: string; groups: DeviceGroup[]; expected: LocationResolution }[] = [
  { id: 'GOAL-OFFICE-HELPDESK-LOCATION-RESOLVE-PROOF', sentence: 'Please check the WEST lab.', groups,
    expected: { kind: 'resolved', deviceIds: ['fixture-device-a'], groupIds: ['fixture-west'] } },
  { id: 'OFFICE-HELPDESK-LOCATION-AMBIGUOUS', sentence: 'Check the west lab',
    groups: [...groups, { id: 'fixture-annex', tags: ['west lab'], deviceIds: ['fixture-device-c'] }],
    expected: { kind: 'pick-card', reason: 'ambiguous', groupIds: ['fixture-annex', 'fixture-west'] } },
  { id: 'OFFICE-HELPDESK-LOCATION-NO-MATCH', sentence: 'Please check the western hall', groups,
    expected: { kind: 'pick-card', reason: 'no-match', groupIds: ['fixture-west', 'fixture-east'] } },
  { id: 'OFFICE-HELPDESK-LOCATION-POLICY-MAX', sentence: 'Check the west lab',
    groups: [{ ...groups[0]!, deviceIds: Array.from({ length: locationPolicy().maxAutomaticDevices + 1 }, (_, i) => `fixture-device-${i}`) }],
    expected: { kind: 'confirm-card', reason: 'policy-max', groupIds: ['fixture-west'], deviceCount: locationPolicy().maxAutomaticDevices + 1 } },
];
export const simWorldScenarios: readonly SimWorldScenario[] = locationCases.map(scene => ({
  id: scene.id, title: scene.id,
  async run(ctx) {
    const actual = await resolveHelpdeskLocation({ scope: 'fixture-org', sentence: scene.sentence }, {
      async readGroups(scope) { return { scope, groups: scene.groups }; },
    }, event => ctx.recorder.event('office.location.verdict', event));
    if (JSON.stringify(actual) !== JSON.stringify(scene.expected))
      return { ok: false, diff: `Expected ${JSON.stringify(scene.expected)}; got ${JSON.stringify(actual)}` };

    // Populate a real, isolated world ledger through its enrolment door; tags in
    // the roster use hyphens, which the resolver normalizes to word breaks.
    for (const desktopCase of scene === locationCases[0] ? locationCases : [scene]) {
      const root = mkdtempSync(join(tmpdir(), 'helpdesk-location-scene-'));
      const path = join(root, 'ledger.jsonl');
      try {
        for (const group of desktopCase.groups) {
          applyOffice({ op: 'add-group', id: group.id, tags: group.tags.map(tag => tag.replaceAll(' ', '-')) }, 'fixture-org', path);
          for (const id of group.deviceIds)
            applyOffice({ op: 'add-device', id, group: group.id, role: 'member' }, 'fixture-org', path);
        }
        const observations: unknown[] = [];
        const desktopActual = await resolveDesktopHelpdeskLocation(
          { scope: 'fixture-org', sentence: desktopCase.sentence }, event => observations.push(event), () => path,
        );
        if (JSON.stringify(desktopActual) !== JSON.stringify(desktopCase.expected))
          return { ok: false, diff: `${desktopCase.id}: desktop expected ${JSON.stringify(desktopCase.expected)}; got ${JSON.stringify(desktopActual)}` };
        const verdicts: Record<string, unknown> = {
          'GOAL-OFFICE-HELPDESK-LOCATION-RESOLVE-PROOF': { kind: 'resolved', groups: 1, devices: 1 },
          'OFFICE-HELPDESK-LOCATION-AMBIGUOUS': { kind: 'pick-card', groups: 2, devices: 0 },
          'OFFICE-HELPDESK-LOCATION-NO-MATCH': { kind: 'pick-card', groups: 2, devices: 0 },
          'OFFICE-HELPDESK-LOCATION-POLICY-MAX': { kind: 'confirm-card', groups: 1, devices: 2 },
        };
        if (JSON.stringify(observations) !== JSON.stringify([verdicts[desktopCase.id]]))
          return { ok: false, diff: `${desktopCase.id}: incorrect desktop observation ${JSON.stringify(observations)}` };
        if (desktopCase.id === 'OFFICE-HELPDESK-LOCATION-POLICY-MAX' &&
            (desktopActual.kind !== 'confirm-card' || desktopActual.deviceCount !== 2))
          return { ok: false, diff: `${desktopCase.id}: policy boundary did not confirm two devices` };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
    return JSON.stringify(actual) === JSON.stringify(scene.expected)
      ? { ok: true } : { ok: false, diff: `Expected ${JSON.stringify(scene.expected)}; got ${JSON.stringify(actual)}` };
  },
}));
