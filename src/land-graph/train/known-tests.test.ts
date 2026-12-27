import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportMission, reportTests, testReportName } from './known-tests.js';

const NOTE = 'main에서 별도 테스트 실패는 재현되지 않음; 제한된 TypeScript 명령은 호스트 OOM으로 종료되어 반복하지 않음.';
const TEST_NAME = 'src/sample.test.ts > returns the sum';
const BROKEN = 'src/broken.ts does not parse on main: "run" has already been declared (brought by #3)';

test('a note that names no test file is not a test report', () => {
  expect(testReportName(NOTE)).toBe(false);
  expect(testReportName('')).toBe(false);
  expect(testReportName('the suite timed out')).toBe(false);
  expect(testReportName(TEST_NAME)).toBe(true);
  expect(testReportName('scripts/ratchets/always-ratchets.test.ts > one check')).toBe(true);
  expect(testReportName('recipe-read.test.ts')).toBe(true);
  expect(testReportName(BROKEN)).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'known-tests-'));
  try {
    const at = new Date('2026-12-25T19:36:18.626Z');
    reportMission(root, 'mission-note', at, `MAIN_FAIL: ${NOTE}\n- ${TEST_NAME} also fails on main`);
    reportTests(root, 'pregate:probe', at, [NOTE, TEST_NAME + ' [4ms]', BROKEN, '']);
    const dir = join(root, 'land-graph', 'test-reports');
    const files = readdirSync(dir).filter(name => name.endsWith('.json'));
    const reported = files.flatMap(name => JSON.parse(readFileSync(join(dir, name), 'utf8')).tests as string[]);
    expect(reported.filter(name => name === TEST_NAME)).toHaveLength(2);
    expect(reported.filter(name => name === BROKEN)).toEqual([BROKEN]);
    expect(reported).not.toContain(NOTE);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
