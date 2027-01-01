import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInstantAppStore } from './store.js';

const modulePath = new URL('./store.ts', import.meta.url).pathname;

test('concurrent preview processes retain both versions and the live page', async () => {
  const root = mkdtempSync(join(tmpdir(), 'instant-preview-race-'));
  try {
    const store = createInstantAppStore(root, { pageBytes: 10000, versions: 10 });
    expect(store.save('booking', 'Booking', '<html>live</html>').ok).toBe(true);
    const gate = join(root, 'go');
    const script = `import { existsSync } from 'node:fs';
      import { createInstantAppStore } from ${JSON.stringify(modulePath)};
      while (!existsSync(process.argv[1])) await Bun.sleep(1);
      const result = createInstantAppStore(process.argv[2], {pageBytes: 10000, versions: 10}).preview('booking', process.argv[3]);
      if (!result.ok) throw new Error(JSON.stringify(result));`;
    const one = Bun.spawn(['bun', '-e', script, gate, root, '<html>blue</html>'], { stdout: 'pipe', stderr: 'pipe' });
    const two = Bun.spawn(['bun', '-e', script, gate, root, '<html>green</html>'], { stdout: 'pipe', stderr: 'pipe' });
    writeFileSync(gate, 'go');
    const results = await Promise.all([one.exited, two.exited]);
    const errors = await Promise.all([new Response(one.stderr).text(), new Response(two.stderr).text()]);
    expect({ results, errors }).toEqual({ results: [0, 0], errors: ['', ''] });
    const pages = store.read('booking')!.versions.map(version => store.page('booking', version.n));
    expect(pages).toContain('<html>blue</html>');
    expect(pages).toContain('<html>green</html>');
    expect(store.page('booking')).toBe('<html>live</html>');
    const last = store.read('booking')!.versions.at(-1)!;
    const again = store.preview('booking', store.page('booking', last.n)!);
    expect(again.ok && again.added).toBe(false);
    expect(store.read('booking')!.versions).toHaveLength(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('preview recovers after a lock holder exits without releasing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'instant-preview-dead-lock-'));
  try {
    const store = createInstantAppStore(root, { pageBytes: 10000, versions: 10 });
    expect(store.save('booking', 'Booking', '<html>live</html>').ok).toBe(true);
    const lockModule = new URL('../storage/file-lock.ts', import.meta.url).pathname;
    const child = Bun.spawn(['bun', '-e', `import { acquireLockSync } from ${JSON.stringify(lockModule)}; acquireLockSync(process.argv[1]);`, join(root, '.store.lock')], { stdout: 'pipe', stderr: 'pipe' });
    expect(await child.exited).toBe(0);
    expect(store.preview('booking', '<html>preview</html>').ok).toBe(true);
    expect(store.page('booking')).toBe('<html>live</html>');
    expect(store.page('booking', 2)).toBe('<html>preview</html>');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
