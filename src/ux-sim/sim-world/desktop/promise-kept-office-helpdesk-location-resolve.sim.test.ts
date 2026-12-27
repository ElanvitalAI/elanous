import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveDesktopHelpdeskLocation } from '../../../desktop/office-job.js';
import { applyOffice } from '../../../resource-ledger/office-roster.js';
import { simWorldScenarios } from './promise-kept-office-helpdesk-location-resolve.js';

test('PROMISE-KEPT-OFFICE-HELPDESK-LOCATION-RESOLVE sim scene passes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'promise-kept-loc-'));
  try {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      seed: 1,
      engine: 'graph',
      recorder: { event(_name: string, event: unknown) { events.push(event); } },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events.length).toBe(5);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('repeated reads are idempotent, removed groups and foreign devices are excluded', async () => {
  const root = mkdtempSync(join(tmpdir(), 'promise-kept-edges-'));
  const ledgerPath = join(root, 'events.jsonl');
  const getPath = () => ledgerPath;
  try {
    applyOffice({ op: 'add-group', id: 'west-lab', tags: ['west-lab'] }, 'org-a', ledgerPath);
    applyOffice({ op: 'add-device', id: 'dev-a', group: 'west-lab', role: 'sub-captain' }, 'org-a', ledgerPath);
    applyOffice({ op: 'add-group', id: 'east-lab', tags: ['east-lab'] }, 'org-b', ledgerPath);
    applyOffice({ op: 'add-device', id: 'dev-b', group: 'east-lab', role: 'member' }, 'org-b', ledgerPath);

    const first = await resolveDesktopHelpdeskLocation({ scope: 'org-a', sentence: 'check west lab' }, undefined, getPath);
    const second = await resolveDesktopHelpdeskLocation({ scope: 'org-a', sentence: 'check west lab' }, undefined, getPath);
    expect(first).toEqual({ kind: 'resolved', deviceIds: ['dev-a'], groupIds: ['west-lab'] });
    expect(second).toEqual(first);

    // org-a cannot resolve org-b's east-lab.
    expect(await resolveDesktopHelpdeskLocation({ scope: 'org-a', sentence: 'check east lab' }, undefined, getPath))
      .toEqual({ kind: 'pick-card', reason: 'no-match', groupIds: ['west-lab'] });

    // Removing west-lab detaches devices and excludes the group from resolution.
    applyOffice({ op: 'remove-group', id: 'west-lab' }, 'org-a', ledgerPath);
    expect(await resolveDesktopHelpdeskLocation({ scope: 'org-a', sentence: 'check west lab' }, undefined, getPath))
      .toEqual({ kind: 'pick-card', reason: 'no-match', groupIds: [] });

    // Empty scope fails closed before reading the ledger.
    expect(await resolveDesktopHelpdeskLocation({ scope: '   ', sentence: 'check west lab' }, undefined, getPath))
      .toEqual({ kind: 'needs-human', reason: 'invalid-input' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
