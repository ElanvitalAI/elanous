import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/worker/HQ-FETCHES-WHAT-IT-LACKS.js';
import { savedWorkLine, savedWorkTurn } from './bring-saved.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'bring-saved-test-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('the whole round, with real repositories', async () => {
  expect(await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: () => {} } } as unknown as Parameters<(typeof simWorldScenarios)[number]['run']>[0])).toEqual({ ok: true });
}, 60_000);

test('the line names the oldest, counts the rest, and never turns a server that did not answer into «nothing»', () => {
  const now = new Date('2026-12-31T12:00:00Z'), at = now.toISOString();
  expect(savedWorkLine({ a: { at, saved: 3, lacking: 0 }, b: { at, saved: 9, lacking: 2, oldest: 'X', oldestAt: '2026-12-31T10:30:00Z' }, c: { at, error: 'no answer in time' }, d: { at, saved: 1, lacking: 1, oldest: 'Y', oldestAt: '2026-12-31T11:59:00Z' } }, now))
    .toBe('oldest saved work HQ does not hold: 90 minutes, b (3 commits on 2 servers) · not read: c');
  expect(savedWorkLine({ a: { at, saved: 3, lacking: 0 } }, now)).toBe('oldest saved work HQ does not hold: none on 1 servers');
});

test('without the store nothing is asked and nothing is made', async () => {
  let asked = 0;
  expect(await savedWorkTurn({ host: 'sim-a', at: new Date(0), store: join(root, 'none'), repo: 'repo', prefix: 'p/', from: 'f/', gitSsh: 'ssh', askMs: 1, limits: { commits: 1, mb: 1, ms: 1 }, ssh: async () => { asked++; return { status: 0, stdout: '', stderr: '', startMs: 0, endMs: 0 }; } }))
    .toEqual({ at: '1970-01-01T00:00:00.000Z', error: 'HQ has no store of saved work yet' });
  expect(asked).toBe(0);
});
