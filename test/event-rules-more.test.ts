import { describe, expect, test } from 'bun:test';
import { checkMore, readMore } from '../src/event-rules/more/late.js';

describe('event rule more settings', () => {
  test('accepts the single late setting and preserves it', () => {
    expect(checkMore({ late: 10 }, 60)).toEqual({ late: 10 });
  });

  test('rejects unknown settings and values outside the policy', () => {
    expect(() => checkMore({ surprise: true }, 60)).toThrow('more');
    expect(() => checkMore({ late: 0 }, 60)).toThrow('more');
    expect(() => checkMore({ late: 61 }, 60)).toThrow('more');
  });

  test('keeps old rows readable when the JSON column is absent or malformed', () => {
    expect(readMore('')).toEqual({});
    expect(readMore('not-json')).toEqual({});
    expect(readMore('{"late":10}')).toEqual({ late: 10 });
  });
});

test('destinations are fixed, allowed addresses only', () => {
  for (const open of ['https://example.org/path', 'shortcuts://run-shortcut?name=Meeting', 'maps://?q=office', 'geo:37,127', 'tel:+821234', 'elanous://app']) {
    expect(checkMore({ late: 10, open }, 60)).toEqual({ late: 10, open });
    expect(readMore(JSON.stringify({ open }))).toEqual({ open });
  }
  for (const open of ['javascript:alert(1)', 'data:text/html,x', 'file:///tmp/a', 'http://example.org', 'https://user:pass@example.org', 'shortcuts://other?name=x', ' https://example.org', 'https://example.org/\n']) {
    expect(() => checkMore({ open }, 60)).toThrow('open');
    expect(readMore(JSON.stringify({ open }))).toEqual({});
  }
});
