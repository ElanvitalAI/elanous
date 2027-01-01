import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestsAloneRequested, setGuestsAlone, unattendedSince } from './alone.js';

describe('unattended guest state', () => {
  test('short departures do not activate; returning clears automatic operation', () => {
    const state = unattendedSince(0);
    expect(state(0, true, false)).toBe(false);
    expect(state(0, false, false)).toBe(false);
    expect(state(20_000, false, false)).toBe(false);
    expect(state(120_000, false, false)).toBe(true);
    expect(state(180_000, true, false)).toBe(false);
    expect(state(200_000, false, false)).toBe(false);
  });
  test('manual operation persists through presence until switched off', () => {
    const root = mkdtempSync(join(tmpdir(), 'guests-alone-'));
    try {
      const state = unattendedSince(0);
      setGuestsAlone(root, true);
      expect(state(10, true, guestsAloneRequested(root))).toBe(true);
      setGuestsAlone(root, false);
      expect(state(20, true, guestsAloneRequested(root))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
