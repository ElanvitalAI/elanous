import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

test('traffic restore stamps child state-root provenance', () => {
  const source = readFileSync(new URL('./RELEASE-TRAFFIC-RESTORE-WITHOUT-A-CHANGE.ts', import.meta.url), 'utf8');
  expect(source).toContain('ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(dir, process.env)');
});
