import { test, expect } from 'bun:test';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestAllowsHand } from './guest.js';

test('hand authorization requires a readable non-guest state', () => {
  const root = mkdtempSync(join(tmpdir(), 'live-guest-'));
  try {
    expect(guestAllowsHand(root)).toBe(true);
    mkdirSync(join(root, 'device-door'));
    const file = join(root, 'device-door', 'can-do.json');
    writeFileSync(file, '{"guests":true}');
    chmodSync(file, 0o600);
    expect(guestAllowsHand(root)).toBe(false);
    writeFileSync(file, '{broken');
    expect(guestAllowsHand(root)).toBe(false);
    writeFileSync(file, '{"guests":false}');
    expect(guestAllowsHand(root)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
