import { expect, test } from 'bun:test';
import { MAINT_STEPS } from './maintenance.js';

test('maintenance timeouts include a forced kill grace in both modes', () => {
  const commands = MAINT_STEPS.flatMap(step => [step.cmd, step.dry ?? '']);
  const timeouts = commands.flatMap(cmd => Array.from(cmd.matchAll(/\btimeout\s+[^;&|)]+/gu), m => m[0]));
  expect(timeouts).toHaveLength(4);
  for (const timeout of timeouts) expect(timeout).toMatch(/^timeout -k 5 (?:10|20|30)\b/u);
});
