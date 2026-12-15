import { expect, test } from 'bun:test';
import { showMobileBottomTabs } from './mobile-tabs-rule';

// CUSTOMER-A-REHEARSAL-1208 — the phone tabs never draw inside the desktop app (Electron UA), even when the chat cell is compact.
test('showMobileBottomTabs: compact phone yes · compact desktop app no · wide no · bare web chat no', () => {
  const desktop = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/156 Electron/45.6.1 Safari/537.36';
  const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1';
  expect(showMobileBottomTabs({ compact: true, bareWebChat: false, userAgent: phone })).toBe(true);
  expect(showMobileBottomTabs({ compact: true, bareWebChat: false, userAgent: desktop })).toBe(false);
  expect(showMobileBottomTabs({ compact: false, bareWebChat: false, userAgent: phone })).toBe(false);
  expect(showMobileBottomTabs({ compact: true, bareWebChat: true, userAgent: phone })).toBe(false);
});
