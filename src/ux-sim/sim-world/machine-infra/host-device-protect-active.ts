import { readFileSync } from 'node:fs';
import { activeHostProtection, hostDeviceProtectPolicyPath, parseHostProtections } from './host-device-protect.js';
import type { SimWorldScenario } from '../types.js';

/** Exercise the production parser and interval judgment against the checked-in minih policy. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-DEVICE-PROTECT-ACTIVE',
  title: 'minih protection is active within its policy window, expires at until, and empty policy protects nothing',
  async run(ctx) {
    const policy = readFileSync(hostDeviceProtectPolicyPath(), 'utf8');
    const rows = parseHostProtections(policy);
    const cases = {
      before: activeHostProtection('minih', new Date('2026-12-07T23:59:59.999Z'), policy),
      start: activeHostProtection('minih', new Date('2026-12-08T00:00:00Z'), policy),
      during: activeHostProtection('minih', new Date('2026-12-08T12:00:00Z'), policy),
      until: activeHostProtection('minih', new Date('2026-12-09T00:00:00Z'), policy),
      after: activeHostProtection('minih', new Date('2026-12-10T00:00:00Z'), policy),
      otherHost: activeHostProtection('other', new Date('2026-12-08T12:00:00Z'), policy),
      empty: activeHostProtection('minih', new Date('2026-12-08T12:00:00Z'), ''),
      emptyRows: parseHostProtections(''),
    };
    ctx.recorder.event('host-device-protect:results', { rows, ...cases });
    const validRow = (row: typeof cases.start) => row?.host === 'minih'
      && row.reason === 'device protection window'
      && row.startsAt === Date.parse('2026-12-08T00:00:00Z')
      && row.expiresAt === Date.parse('2026-12-09T00:00:00Z');
    if (rows.length !== 1 || !validRow(cases.start) || !validRow(cases.during)
      || cases.before !== null || cases.until !== null || cases.after !== null
      || cases.otherHost !== null || cases.empty !== null || cases.emptyRows.length !== 0) {
      return { ok: false, reason: 'Protection policy or interval result differs from expected', diff: JSON.stringify({ rows, ...cases }) };
    }
    return { ok: true };
  },
}];
