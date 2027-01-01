import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppRunLog } from '../nexus/apps/app-run-log.js';
import { handleMyApps } from './routes.js';

describe('owner app log route', () => {
  test('paginates masked records and distinguishes refused and unavailable reads', async () => {
    const log = createAppRunLog({ root: mkdtempSync(join(tmpdir(), 'app-log-route-')), ownerId: 'owner', runId: 'run', version: 'v4', secrets: ['secret-value'] });
    for (let i = 0; i < 60; i++) log.append('stdout', `line ${i}\n`);
    log.append('stderr', 'Error secret-value\n');
    const source = { userSlug: 'owner', host: { slugs: ['notes'], getManifest: () => undefined,
      readRunLogs: async (slug: string, user: string) => slug === 'notes' && user === 'owner' ? log.read() : null },
    } as never;
    const request = (path: string) => handleMyApps(new Request(`http://local/v1/my-apps/${path}`), source);
    const newest = await request('hosted%3Anotes/logs');
    const data = await newest.json() as { records: { line: string }[]; before: number };
    expect(newest.status).toBe(200);
    expect(data.records).toHaveLength(50);
    expect(data.records.at(-1)?.line).toBe('Error [redacted · 12 characters]');
    expect(data.before).toBe(11);
    const older = await (await request(`hosted%3Anotes/logs?before=${data.before}`)).json() as { records: unknown[]; before: number };
    expect(older.records).toHaveLength(11);
    expect(older.before).toBe(0);
    expect((await request('hosted%3Aother/logs')).status).toBe(404);
    expect((await request('hosted%3Anotes/logs?before=-1')).status).toBe(400);
    log.close();
  });
});
