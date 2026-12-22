import { resolveHelpdeskLocation, locationPolicy, type DeviceGroup, type LocationResolution } from '../../../office/helpdesk-location-resolver.js';
import type { SimWorldScenario } from '../types.js';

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
    return JSON.stringify(actual) === JSON.stringify(scene.expected)
      ? { ok: true } : { ok: false, diff: `Expected ${JSON.stringify(scene.expected)}; got ${JSON.stringify(actual)}` };
  },
}));
