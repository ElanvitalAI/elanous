import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestDayWelcome } from './pad-starts-fresh-for-the-next-guest.js';

test('the real door welcomes devices with and without the guest invitation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pad-guest-welcome-'));
  try { await guestDayWelcome(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
