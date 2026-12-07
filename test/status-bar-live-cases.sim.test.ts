import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { backgroundJobsSegment, controllerSegment, runningAgentsSegment, shellRollupSegment } from '../src/status/bar';

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

test('STATUS-BAR-LIVE-CASES: live coverage survives removal of classic mouse-status-line cases', () => {
  expect(strip(runningAgentsSegment(2))).toBe('◇ 2 agents');
  expect(strip(controllerSegment('pty:pty_abcd1234'))).toBe('⛭ pty:pty_abcd1234');
  expect(strip(shellRollupSegment({ running: 2, backgrounded: 1 }))).toBe('🐚 2▶ 1⏸');
  expect(strip(backgroundJobsSegment({ background: 1 }))).toBe('⧗ background 1');

  const source = readFileSync(new URL('./status-bar.test.ts', import.meta.url), 'utf8');
  expect(source).not.toContain('src/dashboard/input/mouse-status-line');
  expect(source).not.toContain('src/dashboard/input/mouse-wiring');
  expect(source).not.toContain("describe('DashboardStatusInput controller wiring'");
  expect(source).not.toContain("describe('TUI-BG-JOB-VISIBILITY — 상태줄 배선'");
  expect(source).not.toContain("describe('tf-bg-ghost — 상태줄은 프레임 폭을 넘지 않는다'");
  expect(source).toContain("describe('controllerSegment'");
  expect(source).toContain("describe('SP-B — shellRollupSegment'");
  expect(source).toContain("describe('TUI-BG-JOB-VISIBILITY — backgroundJobsSegment'");
});
