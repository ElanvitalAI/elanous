import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRelayTrafficCap, relayTrafficRefusal } from './relay-server.js';

test('localized traffic refusal selects language and HTML or JSON with a retry time', async () => {
  const korean = relayTrafficRefusal('text/html', 'en;q=0.2, ko-KR;q=0.9');
  expect(korean.status).toBe(429);
  expect(korean.headers.get('content-type')).toContain('text/html');
  expect(korean.headers.get('retry-after')).toBe('60');
  expect(await korean.text()).toContain('1분 뒤 다시 열어 주세요.');
  const english = relayTrafficRefusal('application/json', 'ko;q=0, en');
  expect(english.headers.get('content-type')).toContain('application/json');
  expect(await english.json()).toEqual({ message: 'A lot of data is moving right now. Please open this again in a minute.' });
  const jsonOnly = relayTrafficRefusal('text/html;q=0, application/json', 'en');
  expect(jsonOnly.headers.get('content-type')).toContain('application/json');
  expect(await jsonOnly.json()).toEqual({ message: 'A lot of data is moving right now. Please open this again in a minute.' });
});

test('old traffic settings stay unchanged and the refusal option is explicit', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-refusal-'));
  const path = join(root, 'traffic.json');
  const free = { memberBytesPerMinute: 100, connectionBytesPerMinute: 100 };
  try {
    const write = (value: unknown) => { writeFileSync(path, JSON.stringify(value), { mode: 0o600 }); chmodSync(path, 0o600); };
    write({ free });
    expect(loadRelayTrafficCap(path)).toEqual({ free });
    write({ free, localizedRefusals: true });
    expect(loadRelayTrafficCap(path)).toEqual({ free, localizedRefusals: true });
    write({ free, localizedRefusals: true, exemptListedOwners: true });
    expect(loadRelayTrafficCap(path)).toEqual({ free, localizedRefusals: true, exemptListedOwners: true });
    write({ free, exemptListedOwners: false });
    expect(() => loadRelayTrafficCap(path)).toThrow('invalid relay traffic cap config');
    write({ free, localizedRefusals: false });
    expect(() => loadRelayTrafficCap(path)).toThrow('invalid relay traffic cap config');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
