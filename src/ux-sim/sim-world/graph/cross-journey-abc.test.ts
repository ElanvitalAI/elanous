import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { profileSitesWorld } from '../desktop/browser-profile-sites.js';
import { runPopupJourney } from './cross-journey-sim-abc.js';

test('the registered graph scene records the three user-visible receipts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cross-journey-'));
  try {
    const summary = await runSimWorlds({ worldId: 'graph', runId: 'cross-journey', only: 'CROSS-JOURNEY-SIM-ABC',
      stateRoot: root, seed: 7, engine: 'graph', expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    const rows = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).filter(event => event.kind === 'cross-journey.receipt').map(event => event.data);
    expect(rows).toEqual([
      expect.objectContaining({ journey: 'A', link: expect.stringMatching(/^https:\/\//), visible: expect.stringContaining('공개 링크') }),
      expect.objectContaining({ journey: 'B', organization: 'Design Lab', visible: expect.stringContaining('Class exercise') }),
      expect.objectContaining({ journey: 'C', profile: 'morning', visible: expect.stringContaining('아침 요약'), appLink: expect.stringMatching(/^https:\/\//) }),
    ]);
    expect(rows[0].visible).toContain(rows[0].link);
    expect(rows[2].appResult).toContain(rows[2].appLink);
    expect(rows[2].appLink).not.toBe(rows[0].link);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an unavailable browser stream stops the popup journey before a public-link receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cross-journey-missing-'));
  try {
    const browser = profileSitesWorld(root);
    browser.desktop.up = false;
    expect(await runPopupJourney(root, 7, 'Make the popup page', { browser })).toEqual({
      ok: false, reason: 'missing stream: browser',
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
