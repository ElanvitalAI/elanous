import { describe, expect, test } from 'bun:test';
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
  test('clipboard change number observes pictures without reading clipboard content', () => {
    const calls: string[] = [];
    let change = 0;
    const watch = macWatch((file, args) => {
      calls.push([file, ...args].join(' '));
      return { status: 0, stdout: `${change}\n` };
    });
    expect(watch.clipboardHash()).toBe('0');
    change = 1; // A picture replaced the clipboard; the contents never cross the boundary.
    expect(watch.clipboardHash()).toBe('1');
    expect(calls.every(call => call.includes('changeCount') && !call.includes('pbpaste'))).toBe(true);
  });

  test('clipboard change number returns unknown on failed or malformed reads', () => {
    for (const answer of [{ status: 1, stdout: '0' }, { status: 0, stdout: '' }, { status: 0, stdout: '1x' }, { status: 0, stdout: '-1' }]) {
      expect(macWatch(() => answer).clipboardHash()).toBe('');
    }
    expect(macWatch(() => { throw Error('timeout'); }).clipboardHash()).toBe('');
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
