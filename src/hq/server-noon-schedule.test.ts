import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installServerNoonSchedule } from './server-noon-schedule.js';

test('installs via the real schedule CLI in an isolated universe', () => {
  const home = mkdtempSync(join(tmpdir(), 'noon-schedule-cli-'));
  try {
    mkdirSync(join(home, 'state'));
    const code = `import { installServerNoonSchedule, liveScheduleRunner } from './src/hq/server-noon-schedule.ts';
const x = { host: 'msb1', expectedHost: 'msb1', home: process.env.HOME, bun: process.execPath, run: liveScheduleRunner(process.cwd()) };
console.log(installServerNoonSchedule(x)); console.log(installServerNoonSchedule(x));`;
    const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, HOME: home, NODE_ENV: 'test', ELANOUS_STATE_DIR: join(home, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: r.stderr });
    expect(r.stdout.trim().split('\n')).toEqual(['installed', 'already-installed']);
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 40000);

test('installs once at noon, refuses wrong host and conflicting or unreadable schedules', () => {
  const home = mkdtempSync(join(tmpdir(), 'noon-schedule-'));
  const calls: string[][] = [];
  let rows: unknown = [];
  const options = { host: 'msb1', expectedHost: 'msb1', home, bun: '/usr/bin/bun', run(args: string[]) {
    calls.push(args);
    if (args[0] === 'list') return { status: 0, stdout: JSON.stringify({ schedules: rows }), stderr: '' };
    return { status: 0, stdout: JSON.stringify({ created: 'ok' }), stderr: '' };
  } };
  try {
    expect(() => installServerNoonSchedule({ ...options, host: 'hq' })).toThrow('wrong host');
    expect(installServerNoonSchedule(options)).toBe('installed');
    expect(calls[1]?.slice(0, 3)).toEqual(['create', '--cron', '0 12 * * *']);
    const command = calls[1]![4]!;
    expect(command).toBe(`nice -n 10 /usr/bin/bun ${home}/source/elanous-agent/scripts/server-noon-tidy.ts`);
    rows = [{ cron: '0 12 * * *', enabled: true, command_full: `${command} >> /tmp/tidy.log 2>&1` }];
    expect(installServerNoonSchedule(options)).toBe('already-installed');
    rows = [{ cron: '0 6 * * *', enabled: true, command_full: command }];
    expect(() => installServerNoonSchedule(options)).toThrow('conflicting');
    rows = null;
    expect(() => installServerNoonSchedule(options)).toThrow('omitted schedules');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
