import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerDesktopVerbs } from './browser-door.js';
import { loadBrowserJobRows } from '../browser-contract/jobs-runner.js';

for (const body of ['elanous', 'aside'] as const) test(`${body} benchmark stays isolated from personal browser state`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'jobs-isolation-'));
  const output: string[] = [];
  let browserCalls = 0;
  try {
    const program = new Command('browser');
    registerDesktopVerbs(program, line => output.push(line), code => { throw new Error(`exit ${code}`); }, {
      jobsRoot: root,
      jobsProfileRoot: join(root, 'home', '.elanous'),
      remote: (async () => { browserCalls++; throw new Error('must not touch browser'); }) as never,
    });
    await program.parseAsync(['jobs', 'run', '--body', body, '--job', 'summary'], { from: 'user' });
    expect(browserCalls).toBe(0);
    expect(output.join('\n')).toContain('not measured');
    const rows = await loadBrowserJobRows(root);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ body, job: 'summary', status: 'not measured' });
    if (body === 'aside') expect(rows[0]?.reason).toBe('Aside is not configured for isolated benchmark jobs.');
    else expect(rows[0]?.reason).not.toBe('isolated benchmark adapter not configured');
    output.length = 0;
    await program.parseAsync(['jobs', 'show'], { from: 'user' });
    expect(output.join('\n')).toContain('not measured');
  } finally { await rm(root, { recursive: true, force: true }); }
});
