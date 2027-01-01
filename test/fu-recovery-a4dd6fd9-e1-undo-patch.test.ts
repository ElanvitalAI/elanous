import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const patch = 'test/fixtures/undo-measure/fu-recovery-a4dd6fd9-e1.patch';

test('the E1 take-out patch applies to the landed individual hold repair', () => {
  const result = spawnSync('git', ['apply', '--check', patch], { encoding: 'utf8' });
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  expect(readFileSync(patch, 'utf8')).toContain('-      named.set(g.id, { code, why: code === \'no-detail\' ? (why.startsWith(NO_DETAIL) ? noDetailHoldReason([g.id])');
});
