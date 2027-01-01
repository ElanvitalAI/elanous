import { deepStrictEqual } from 'node:assert/strict';
import { registerStrip } from '../../../nexus/api/strip.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STRIP-PHONE-OWNER',
  title: 'Strip registration is bound to its phone',
  engines: ['legacy'],
  async run() {
    const input = { phoneId: 'phone-a', missionId: 'mission-1', token: 'live-activity-token' };
    deepStrictEqual(registerStrip(input, 'phone-a'), {
      accepted: true,
      phoneId: 'phone-a',
      missionId: 'mission-1',
    });
    deepStrictEqual(registerStrip(input, 'phone-a'), {
      accepted: true,
      phoneId: 'phone-a',
      missionId: 'mission-1',
    });
    deepStrictEqual(registerStrip({ ...input, phoneId: 'phone-b' }, 'phone-a'), {
      accepted: false,
      error: 'phone-not-authorized',
    });
    deepStrictEqual(registerStrip(input, undefined), {
      accepted: false,
      error: 'phone-not-authorized',
    });
    return { ok: true };
  },
}];
