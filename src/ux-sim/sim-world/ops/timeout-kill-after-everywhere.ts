import { MAINT_STEPS } from '../../../guardian-agent/maintenance.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TIMEOUT-KILL-AFTER-EVERYWHERE',
  title: 'Maintenance timeout prefixes carry forced kill grace',
  async run(ctx) {
    const commands = MAINT_STEPS.flatMap(step => [step.cmd, step.dry ?? '']);
    const actual = commands.flatMap(cmd => Array.from(cmd.matchAll(/\btimeout\s+[^;&|)]+/gu), m => m[0].trim()));
    const ok = actual.length === 4 && actual.every(cmd => /^timeout -k 5 (?:10|20|30)\b/u.test(cmd));
    ctx.recorder.event('maintenance.timeout', { actual, ok });
    return ok ? { ok: true } : { ok: false, reason: 'maintenance timeout missing kill grace', diff: JSON.stringify(actual) };
  },
}];
