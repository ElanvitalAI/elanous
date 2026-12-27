import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeFailure, closeMainRatchetFixed, failures, recordFailure } from './index.js';
import { closeRatchetIncident, pendingRatchetIncident, recordGreen, saveIncident } from '../../land-graph/train/main-red-state.js';
import { readJson } from '../homeostasis/ledger.js';
import { mainRedStatePath } from '../silence-sources/index.js';
import { mainRatchetGate } from '../../land-graph/train/live.js';

test('the measured main gate closes its own incident after the repair lands', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-gate-close-'));
  const at = Date.parse('2026-12-25T00:00:00Z');
  const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const goalId = 'FU-MAIN-AAAAAAAAAAAA';
  try {
    const id = recordFailure('ratchet failed', { kind: 'main-red', by: 'LAND', ref: head, goalId, evidence: 'ratchet failure' }, root, at);
    saveIncident(root, { status: 'red', head, goalId, fixPr: 123, failingChecks: ['ratchet'] });
    expect(closeRatchetIncident(root, 123, head, new Date(at + 1000))).toBeTrue();
    const gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, () => new Date(at + 2000));
    await gate.measured(head, { rc: 0, out: 'RATCHET_OK' });
    const row = failures(root).find(r => r.id === id);
    expect(row?.status).toBe('closed');
    expect(row?.proof).toBe('test green aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(row?.closed).toBeDefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the merged repair retains its goal through verify and green measurement', () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-verify-'));
  const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  try {
    saveIncident(root, { status: 'red', head, goalId: 'FU-MAIN-AAAAAAAAAAAA', fixPr: 123, failingChecks: ['ratchet'] });
    expect(closeRatchetIncident(root, 123, head, new Date('2026-12-25T00:00:00Z'))).toBeTrue();
    expect(pendingRatchetIncident(root)?.goalId).toBe('FU-MAIN-AAAAAAAAAAAA');
    recordGreen(root, head, new Date('2026-12-25T00:00:01Z'));
    expect(readJson<{ goalId?: string }>(mainRedStatePath(root))?.goalId).toBe('FU-MAIN-AAAAAAAAAAAA');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('only a fresh green main measurement can close a LAND ratchet incident', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-close-'));
  const at = Date.parse('2026-12-25T00:00:00Z');
  const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  try {
    const id = recordFailure('ratchet failed', { kind: 'main-red', by: 'LAND', ref: head, goalId: 'FU-MAIN-AAAAAAAAAAAA', evidence: 'ratchet failure' }, root, at);
    await expect(closeMainRatchetFixed(id, head, root, at + 1000)).rejects.toThrow('Main ratchet green measurement unavailable');
    saveIncident(root, { status: 'red', head, checkedAt: new Date(at + 1000).toISOString(), failingChecks: ['ratchet'] });
    await expect(closeMainRatchetFixed(id, head, root, at + 1000)).rejects.toThrow('Main ratchet green measurement unavailable');
    saveIncident(root, { status: 'green', head, goalId: 'FU-MAIN-AAAAAAAAAAAA', checkedAt: new Date(at - 1).toISOString(), failingChecks: [] });
    await expect(closeMainRatchetFixed(id, head, root, at + 1000)).rejects.toThrow('Main ratchet green measurement unavailable');
    saveIncident(root, { status: 'green', head, goalId: 'FU-MAIN-AAAAAAAAAAAA', checkedAt: new Date(at + 1001).toISOString(), failingChecks: [] });
    await expect(closeMainRatchetFixed(id, head, root, at + 1000)).rejects.toThrow('Main ratchet green measurement unavailable');
    saveIncident(root, { status: 'green', head, goalId: 'FU-MAIN-AAAAAAAAAAAA', checkedAt: new Date(at + 1000).toISOString(), failingChecks: [] });
    await expect(closeMainRatchetFixed(id, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', root, at + 1000)).rejects.toThrow('Main ratchet green measurement unavailable');
    await expect(closeFailure(id, 'test green ' + head, root, at + 1000)).rejects.toThrow('Unreadable test receipt');
    expect(failures(root)[0]?.closed).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
