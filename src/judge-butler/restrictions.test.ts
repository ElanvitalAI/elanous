import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindRestrictionRequest, parseRestrictions, restrictionSnapshot, restrictionsFor } from '../kit/restriction-policy/restrictions.js';

const DEFAULT_TS = '2026-12-01T00:00:00Z';
const BAD_CALENDAR_TS = '2026-02-30T00:00:00Z';
const entry = (scope = 'cell:T-1', ts = DEFAULT_TS) => `  - id: R-1\n    issuer: OP\n    reason: test\n    scope: '${scope}'\n    expires: '${ts}'\n`;

describe('restriction policy primitives', () => {
  test('empty policy preserves existing behavior', () => {
    expect(parseRestrictions('restrictions: []')).toEqual([]);
  });
  test('rejects missing mandatory fields, invalid scope/date and duplicate IDs', () => {
    expect(() => parseRestrictions('restrictions:\n  - id: R-1')).toThrow('missing issuer');
    expect(() => parseRestrictions('restrictions:\n  - id: R-1\n    issuer: OP\n    reason: test\n    scope: cell:T-1\n')).toThrow('missing expires');
    expect(() => parseRestrictions('restrictions:\n' + entry('unknown:T-1'))).toThrow('invalid scope');
    expect(() => parseRestrictions('restrictions:\n' + entry('cell:T-1', 'tomorrow'))).toThrow('invalid expires');
    expect(() => parseRestrictions('restrictions:\n' + entry('cell:T-1', BAD_CALENDAR_TS))).toThrow('invalid expires');
    expect(() => parseRestrictions('restrictions:\n' + entry() + entry())).toThrow('duplicate restriction id');
    expect(() => parseRestrictions('restrictions:\n' + entry() + entry().replace('R-1', 'r-1'))).toThrow('duplicate restriction id');
  });
  test('snapshot binds an immutable request to the exact policy bytes across changes', () => {
    const before = restrictionSnapshot('restrictions:\n' + entry());
    const after = restrictionSnapshot('restrictions: []');
    const restored = restrictionSnapshot('restrictions:\n' + entry());
    expect(before.version).toHaveLength(64);
    expect(before.version).not.toBe(after.version);
    expect(restored.version).toBe(before.version);
    expect(Object.isFrozen(before)).toBe(true);
    expect(Object.isFrozen(before.restrictions)).toBe(true);
    expect(Object.isFrozen(before.restrictions[0])).toBe(true);
    expect(restrictionsFor(before.restrictions, { cell: 'T-1' }, new Date('2026-11-30T23:59:59Z'))).toHaveLength(1);
    expect(restrictionsFor(after.restrictions, { cell: 'T-1' }, new Date('2026-11-30T23:59:59Z'))).toHaveLength(0);
  });
  test('request binds policy and clock across concurrent updates and restart; read errors fail closed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'restriction-request-'));
    const path = join(dir, 'policy.yaml');
    expect(() => bindRestrictionRequest(path)).toThrow();
    writeFileSync(path, 'restrictions:\n' + entry());
    const before = bindRestrictionRequest(path, new Date('2026-11-30T23:59:59Z'));
    writeFileSync(path, 'restrictions: []');
    const after = bindRestrictionRequest(path, new Date('2026-12-01T00:00:00Z'));
    expect(before.matching({ cell: 'T-1' })).toHaveLength(1);
    expect(after.matching({ cell: 'T-1' })).toHaveLength(0);
    expect(before.version).not.toBe(after.version);
    writeFileSync(path, 'restrictions:\n' + entry());
    const restarted = bindRestrictionRequest(path, new Date('2026-12-01T00:00:00Z'));
    expect(restarted.version).toBe(before.version);
    expect(restarted.matching({ cell: 'T-1' })).toHaveLength(0);
    expect(before.matching({ cell: 'T-1' })).toHaveLength(1);
    expect(() => bindRestrictionRequest(path, new Date('invalid'))).toThrow();
    writeFileSync(path, 'restrictions: [');
    expect(() => bindRestrictionRequest(path)).toThrow();
  });
  test('bare cell scope matches the cell, not a hand', () => {
    const rules = parseRestrictions('restrictions:\n' + entry('T-1'));
    const now = new Date('2026-11-30T23:59:59Z');
    expect(restrictionsFor(rules, { cell: 't-1' }, now)).toHaveLength(1);
    expect(restrictionsFor(rules, { hand: 'T-1' }, now)).toHaveLength(0);
  });
  test('only matching non-expired restrictions apply, exact expiry is inactive', () => {
    const rules = parseRestrictions('restrictions:\n' + entry());
    expect(restrictionsFor(rules, { cell: 't-1' }, new Date('2026-11-30T23:59:59Z'))).toHaveLength(1);
    expect(restrictionsFor(rules, { cell: 'T-2' }, new Date('2026-11-30T23:59:59Z'))).toHaveLength(0);
    expect(restrictionsFor(rules, { cell: 'T-1' }, new Date('2026-12-01T00:00:00Z'))).toHaveLength(0);
  });
});
