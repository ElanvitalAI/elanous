import { expect, test } from 'bun:test';
import { checkImage, builderSetup } from './golden-worker.js';

test('golden image refuses absent or unread scene tools', () => {
  const missing = checkImage('tool_typst=missing\ntool_pwsh=missing\n', 1, '0.4.29', 1000);
  expect(missing.failed).toContain('scene tool: typst');
  expect(missing.failed).toContain('scene tool: pwsh');
  const unknown = checkImage('', 1, '0.4.29', 1000);
  expect(unknown.failed).toContain('scene tool: typst');
  expect(unknown.failed).toContain('scene tool: pwsh');
  const present = checkImage('tool_typst=ok\ntool_pwsh=ok\n', 1, '0.4.29', 1000);
  expect(present.failed).not.toContain('scene tool: typst');
  expect(present.failed).not.toContain('scene tool: pwsh');
  expect(builderSetup()).toContain('pwsh -NoLogo -NoProfile -Command exit; typst --version');
});
