import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordMovedJob } from '../browser-world/moved-jobs.js';
import { registerDesktopVerbs } from './browser-door.js';

test('browser jobs moved reports distinct jobs by reason', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-jobs-cli-'));
  try {
    recordMovedJob(root, { jobId: 'a', reason: 'missing-verb', at: '2026-12-26T10:00:00Z' });
    recordMovedJob(root, { jobId: 'b', reason: 'missing-verb', at: '2026-12-26T11:00:00Z' });
    const output: string[] = [];
    const cli = new Command('browser');
    registerDesktopVerbs(cli, text => output.push(text), () => { throw Error('unexpected exit'); }, { movedJobsRoot: root });
    await cli.parseAsync(['jobs', 'moved', '--json'], { from: 'user' });
    expect(JSON.parse(output[0]!)).toEqual([{ reason: 'missing-verb', count: 2, newest: '2026-12-26T11:00:00Z' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
