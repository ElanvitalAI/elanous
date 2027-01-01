import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clonePlacesPolicyPath, officePlacesPath, type OfficeDeps } from './win-office.js';

test('clone book policy keeps the shared default and rejects invalid paths', () => {
  expect(clonePlacesPolicyPath()).toBe('/Users/Shared/.elanous-clone-places/places.json');
  expect(officePlacesPath({} as OfficeDeps)).toBe(clonePlacesPolicyPath());
  expect(officePlacesPath({ places: { path: '/tmp/test-places.json' } } as OfficeDeps)).toBe('/tmp/test-places.json');
  const dir = mkdtempSync(join(tmpdir(), 'clone-policy-'));
  try {
    const file = join(dir, 'office-fanout.yaml');
    for (const value of ['', 'relative/book.json', '/', '/tmp/../book.json']) {
      writeFileSync(file, `clonePlacesPath: ${JSON.stringify(value)}\n`);
      expect(() => clonePlacesPolicyPath(dir)).toThrow('Invalid clone places policy path');
    }
    writeFileSync(file, 'keepFreeMb: 8192\n');
    expect(() => clonePlacesPolicyPath(dir)).toThrow('Invalid clone places policy path');
    writeFileSync(file, 'clonePlacesPath: /var/tmp/places.json\n');
    expect(clonePlacesPolicyPath(dir)).toBe('/var/tmp/places.json');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
