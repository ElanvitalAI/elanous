import { test, expect } from 'bun:test';
import { checkOpen } from './open.js';
import { checkMore, readMore } from './late.js';

test('only fixed supported addresses are accepted and survive storage', () => {
  for (const value of ['https://maps.example/meeting', 'shortcuts://run-shortcut?name=Office', 'maps://?q=office', 'geo:37,127', 'tel:+123', 'elanous://home']) {
    expect(checkOpen(value)).toBe(value);
    expect(readMore(JSON.stringify(checkMore({ open: value, late: 3 }, 60)))).toEqual({ open: value, late: 3 });
  }
  for (const value of ['javascript:alert(1)', 'data:text/plain,x', 'file:///etc/passwd', 'http://example.com', 'shortcuts://run-shortcut', 'https://user:pass@example.com']) expect(() => checkOpen(value)).toThrow('open');
});
