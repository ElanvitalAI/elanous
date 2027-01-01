import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createInstantAppStore } from './store.js';

const modulePath = new URL('./store.ts', import.meta.url).pathname;

test('publish binds the preview to its base and content, and recovers the same result after retry', () => {
  const root = mkdtempSync(join(tmpdir(), 'instant-publish-'));
  try {
    const store = createInstantAppStore(root, { pageBytes: 10000, versions: 10 });
    store.save('demo', 'Demo', '<html>old</html>');
    store.preview('demo', '<html>new</html>', 1);
    const sha = store.read('demo')!.versions[1]!.sha;
    expect(store.publishPreview('demo', 2, 0, sha)).toBeNull();
    expect(store.publishPreview('demo', 2, 1, '0'.repeat(64))).toBeNull();
    writeFileSync(join(root, 'demo', 'v2.html'), '<html>corrupt</html>');
    expect(store.publishPreview('demo', 2, 1, sha)).toBeNull();
    expect(store.page('demo')).toBe('<html>old</html>');
    writeFileSync(join(root, 'demo', 'v2.html'), '<html>new</html>');
    expect(store.publishPreview('demo', 2, 1, sha)?.current).toBe(2);
    expect(store.publishPreview('demo', 2, 1, sha)?.previous).toBe(1);
    expect(store.page('demo')).toBe('<html>new</html>');
    store.preview('demo', '<html>future</html>', 2);
    store.use('demo', 1);
    expect(store.publishPreview('demo', 3, 2, store.read('demo')!.versions[2]!.sha)).toBeNull();
    expect(store.page('demo')).toBe('<html>old</html>');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('two processes publish the same preview without losing the prior version', async () => {
  const root = mkdtempSync(join(tmpdir(), 'instant-publish-race-'));
  try {
    const store = createInstantAppStore(root, { pageBytes: 10000, versions: 10 });
    store.save('demo', 'Demo', '<html>old</html>');
    store.preview('demo', '<html>new</html>', 1);
    const sha = store.read('demo')!.versions[1]!.sha;
    const gate = join(root, 'go');
    const script = `import { existsSync } from 'node:fs'; import { createInstantAppStore } from ${JSON.stringify(modulePath)};
      while (!existsSync(${JSON.stringify(gate)})) await Bun.sleep(5);
      const app = createInstantAppStore(${JSON.stringify(root)}, {pageBytes:10000,versions:10}).publishPreview('demo',2,1,${JSON.stringify(sha)});
      if (!app || app.current !== 2 || app.previous !== 1) process.exit(1);`;
    const children = [Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'pipe' }), Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'pipe' })];
    expect(existsSync(gate)).toBe(false);
    writeFileSync(gate, 'go');
    expect(await Promise.all(children.map(child => child.exited))).toEqual([0, 0]);
    expect(store.read('demo')?.previous).toBe(1);
    expect(store.page('demo')).toBe('<html>new</html>');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
