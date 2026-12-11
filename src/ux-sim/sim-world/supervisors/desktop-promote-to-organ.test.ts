import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-promote-to-organ.js';
import { handleDesktopOverview, loadDesktopOverviewPolicy } from '../../../nexus/api/desktop-overview-route.js';
import { DESKTOP_PANE_PROMOTION_PATH } from '../../../desktop-overview/pane-promotion.js';
import { promoteDesktopPanes } from '../../../desktop-overview/pane-organ-store.js';
import type { OrganEventStore } from '../../../work-canvas/organ-event-store.js';

test('a storage boundary that writes no formation event cannot issue a promotion receipt', () => {
  const store = { append: () => ({ appended: 0, lastSeq: 0 }) } as unknown as OrganEventStore;
  expect(() => promoteDesktopPanes(store, ['split-design', 'split-build', 'split-review'])).toThrow('Promotion was not written');
});

test('Overview confirms members and retains pane data through storage faults', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'promote-organ-'));
  const observations: Array<{ mode: string; organs: number; members: string[]; preserved: boolean; readFailed: boolean; status: number }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => { if (name === 'desktop.promotion.check') observations.push(data as typeof observations[number]); } } } as never);
    expect(result).toEqual({ ok: true });
    expect(observations).toMatchObject([
      { mode: 'success', organs: 1, members: ['split-design', 'split-build', 'split-review'], preserved: true, status: 201 },
      { mode: 'write-failure', organs: 0, preserved: true, status: 500 },
      { mode: 'read-failure', organs: 0, preserved: true, readFailed: true },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('unknown pane selection retains the existing not-found response', async () => {
  const response = await handleDesktopOverview(new Request(`http://sim${DESKTOP_PANE_PROMOTION_PATH}`, {
    method: 'POST', body: JSON.stringify({ terminalIds: ['split-missing'] }),
  }), { authorize: () => true, policy: loadDesktopOverviewPolicy, listPanes: () => [], paneEvents: () => ({ event: null, children: [] }) });
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'pane-not-found' });
});
