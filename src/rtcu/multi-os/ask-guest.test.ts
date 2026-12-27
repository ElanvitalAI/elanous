import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { guestRequest, macWatch } from './ask-guest.js';

describe('guestRequest', () => {
  test('returns null for ordinary Mac requests', () => {
    expect(guestRequest('')).toBeNull();
    expect(guestRequest('   ')).toBeNull();
    expect(guestRequest('write this table and save it')).toBeNull();
    expect(guestRequest('open Excel and fill A1 with 42')).toBeNull();
  });

  test('extracts ask when sentence speaks of the virtual PC', () => {
    expect(guestRequest('on the virtual PC, write this table and bring the file back')).toEqual({
      ask: 'write this table and bring the file back',
    });
    expect(guestRequest('in Parallels: write report.xlsx')).toEqual({
      ask: 'write report.xlsx',
    });
    expect(guestRequest('virtual PC')).toEqual({
      ask: 'virtual PC',
    });
  });
});

describe('macWatch', () => {
  test('clipboardHash returns sha256 hex and never raw clipboard text', () => {
    const secret = 'sensitive-mac-clipboard-text';
    const expected = createHash('sha256').update(secret).digest('hex');
    const watch = macWatch((file) => {
      if (file === 'pbpaste') return { status: 0, stdout: secret };
      return { status: 1, stdout: '' };
    });

    const hash = watch.clipboardHash();
    expect(hash).toBe(expected);
    expect(hash).not.toContain(secret);
    expect(hash).toHaveLength(64);
  });

  test('clipboardHash returns empty string when pbpaste fails', () => {
    const watch = macWatch(() => ({ status: 1, stdout: 'ignored' }));
    expect(watch.clipboardHash()).toBe('');
  });

  test('personActive reads idle time from ioreg and front app from lsappinfo', () => {
    const activeWatch = macWatch((file, args) => {
      if (file === 'ioreg' && args.includes('IOHIDSystem')) {
        return { status: 0, stdout: '  "HIDIdleTime" = 450000000\n' };
      }
      if (file === 'lsappinfo' && args.includes('front')) {
        return { status: 0, stdout: 'ASN:0x0-0x1b01b:"Notes"' };
      }
      return { status: 1, stdout: '' };
    });
    expect(activeWatch.personActive()).toBe(true);
    expect(activeWatch.hostSends()).toBe(0);

    const idleWatch = macWatch((file) => {
      if (file === 'ioreg') return { status: 0, stdout: '  "HIDIdleTime" = 12000000000\n' };
      if (file === 'lsappinfo') return { status: 0, stdout: 'ASN:0x0-0x1b01b:"Notes"' };
      return { status: 1, stdout: '' };
    });
    expect(idleWatch.personActive()).toBe(false);

    const screensaverWatch = macWatch((file) => {
      if (file === 'ioreg') return { status: 0, stdout: '  "HIDIdleTime" = 100000000\n' };
      if (file === 'lsappinfo') return { status: 0, stdout: 'ASN:0x0-0x1001:"ScreenSaverEngine"' };
      return { status: 1, stdout: '' };
    });
    expect(screensaverWatch.personActive()).toBe(false);
  });
});
