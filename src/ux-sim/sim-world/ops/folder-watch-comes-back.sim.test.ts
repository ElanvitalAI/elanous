import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveWatch } from '../../../util/live-watch.js';
import { simWorldScenarios } from './folder-watch-comes-back.js';

test('a forgotten folder watch comes back', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'watch-back-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1 } as never)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('the shared watch tells a real change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'watch-real-'));
  try {
    const name = await new Promise<string | null>((resolve, reject) => {
      const w = liveWatch(dir, { persistent: false }, (_event, file) => { clearInterval(again); clearTimeout(end); w.close(); resolve(file); });
      const again = setInterval(() => writeFileSync(join(dir, 'a.txt'), String(Date.now())), 100);
      const end = setTimeout(() => { clearInterval(again); w.close(); reject(new Error('not told')); }, 8_000);
    });
    expect(name).toBe('a.txt');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 10_000);
