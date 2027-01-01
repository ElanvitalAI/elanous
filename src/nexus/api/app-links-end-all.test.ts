import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appLinkDoor } from './app-link.js';
import { endAllAppLinks, listDesignLinks, makeDesignLink } from './design-link.js';

test('ending one app’s links leaves other apps and design links alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-links-end-'));
  try {
    const first = makeDesignLink({ folder: '', app: 'one' }, dir);
    const second = makeDesignLink({ folder: '', app: 'one' }, dir);
    makeDesignLink({ folder: '', app: 'other' }, dir);
    makeDesignLink({ folder: '/draw' }, dir);
    const door = { trusted: true, dir, apps: async () => new Response('ok') };
    for (const link of [first, second]) {
      const response = await appLinkDoor(new Request(`http://localhost/app-link/${link.key}`), door);
      expect(response?.status).toBe(303);
    }
    expect(endAllAppLinks('one', dir)).toBe(2);
    expect(endAllAppLinks('one', dir)).toBe(0);
    expect(listDesignLinks(dir).map(link => link.app ?? 'design').sort()).toEqual(['design', 'other']);
    for (const link of [first, second]) {
      const response = await appLinkDoor(new Request(`http://localhost/app-link/${link.key}`), door);
      expect(response?.status).toBe(410);
    }
    expect(() => endAllAppLinks('', dir)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
