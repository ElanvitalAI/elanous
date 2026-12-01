import { describe, expect, test } from 'bun:test';
import {
  filterInboxBySenderSubidentity,
  formatSenderSubidentity,
  isDistinctFromPrimaryTab,
  isSamePrimarySeat,
  loadMsgSenderSubidentityPolicy,
  normalizePostSender,
  parseSenderSubidentity,
} from './sender-subidentity.js';

describe('MSG-SENDER-SUBIDENTITY', () => {
  test('loads declarative YAML policy cleanly', () => {
    const policy = loadMsgSenderSubidentityPolicy();
    expect(policy.schema).toBe(1);
    expect(policy.separator).toBe('/');
    expect(policy.defaultOpInboxView).toBe('primary_only');
    expect(policy.neverSuppressKinds).toContain('alert');
    expect(policy.neverSuppressPriorities).toContain('P0');
  });

  test('parses primary tab vs loop/helper sub-identities and enforces strict distinction', () => {
    const primary = parseSenderSubidentity('SEAT-RES');
    expect(primary.canonical).toBe('SEAT-RES');
    expect(primary.parentSeat).toBe('SEAT-RES');
    expect(primary.subidentity).toBeNull();
    expect(primary.subidentityKind).toBeNull();
    expect(primary.isPrimaryTab).toBe(true);

    const loop = parseSenderSubidentity('seat-res/Loop-A164');
    expect(loop.canonical).toBe('SEAT-RES/loop-a164');
    expect(loop.parentSeat).toBe('SEAT-RES');
    expect(loop.subidentity).toBe('loop-a164');
    expect(loop.subidentityKind).toBe('loop');
    expect(loop.isPrimaryTab).toBe(false);

    expect(isDistinctFromPrimaryTab('SEAT-RES')).toBe(false);
    expect(isDistinctFromPrimaryTab('SEAT-RES/loop-a164')).toBe(true);
    expect(isSamePrimarySeat('SEAT-RES', 'SEAT-RES/loop-a164')).toBe(true);
    expect(isSamePrimarySeat('SEAT-RES/loop-a164', 'SEAT-DSP/helper-1')).toBe(false);

    expect(formatSenderSubidentity('seat-res', 'helper-sync')).toBe('SEAT-RES/helper-sync');
    expect(formatSenderSubidentity('seat-res')).toBe('SEAT-RES');
  });

  test('normalizes post sender and rejects malformed or conflicting sub-identities', () => {
    const merged = normalizePostSender({ from: 'SEAT-RES', subidentity: 'loop-a164' });
    expect(merged.canonical).toBe('SEAT-RES/loop-a164');
    expect(merged.isPrimaryTab).toBe(false);

    const same = normalizePostSender({ from: 'SEAT-RES/loop-a164', subidentity: 'loop-a164' });
    expect(same.canonical).toBe('SEAT-RES/loop-a164');

    expect(() =>
      normalizePostSender({ from: 'SEAT-RES/loop-a164', subidentity: 'loop-b200' }),
    ).toThrow('Conflicting sub-identities');
    expect(() => parseSenderSubidentity('SEAT-RES/a/b')).toThrow('Invalid sender identity format');
    expect(() => parseSenderSubidentity('SEAT-RES/')).toThrow('Invalid sub-identity');
    expect(() => parseSenderSubidentity('')).toThrow('Sender identity must be non-empty');
  });

  test('OP inbox primary_only filter suppresses routine loop chatter while never suppressing P0 or alert escalations', () => {
    const inbox = [
      { id: 1, from: 'SEAT-RES', kind: 'report', priority: 'P1' },
      { id: 2, from: 'SEAT-RES/loop-a164', kind: 'report', priority: 'P2' },
      { id: 3, from: 'SEAT-RES/helper-probe', kind: 'alert', priority: 'P1' },
      { id: 4, from: 'SEAT-DSP/cron-sweep', kind: 'request', priority: 'P0' },
      { id: 5, from: 'SEAT-DSP', kind: 'request', priority: 'P1' },
    ];

    const primaryView = filterInboxBySenderSubidentity(inbox, { mode: 'primary_only' });
    expect(primaryView.visible.map((v) => v.message.id)).toEqual([1, 3, 4, 5]);
    expect(primaryView.filteredOut.map((f) => f.message.id)).toEqual([2]);
    expect(primaryView.summary.primaryTabCount).toBe(2);
    expect(primaryView.summary.subidentityCount).toBe(3);
    expect(primaryView.summary.safetyBypassCount).toBe(2);
    expect(primaryView.summary.byParentSeat).toEqual({
      'SEAT-DSP': { primary: 1, subidentity: 1 },
      'SEAT-RES': { primary: 1, subidentity: 2 },
    });

    const subView = filterInboxBySenderSubidentity(inbox, {
      mode: 'subidentity_only',
      parentSeat: 'SEAT-RES',
    });
    expect(subView.visible.map((v) => v.message.id)).toEqual([2, 3]);

    const loopOnly = filterInboxBySenderSubidentity(inbox, {
      mode: 'subidentity_only',
      subidentityKind: 'loop',
    });
    expect(loopOnly.visible.map((v) => v.message.id)).toEqual([2]);

    const allView = filterInboxBySenderSubidentity(inbox, { mode: 'all' });
    expect(allView.visible.length).toBe(5);
    expect(allView.filteredOut.length).toBe(0);
  });
});
