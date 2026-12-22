import { expect, test } from 'bun:test';
import { isolationTags, resolveCapsuleIsolation } from './capsule-isolation.js';

const read = () => undefined;

test('host paths require L3 while repository-relative paths retain their level', () => {
  for (const file of ['/etc/hosts', 'C:\\Windows\\system.ini', 'D:/data/file', '\\\\server\\share\\file', '~/secrets', '../outside']) {
    const tags = isolationTags({ isolationTags: ['verb:verify'], files: [file] }, read);
    expect(tags).toContain('risk:host-env');
    expect(resolveCapsuleIsolation(tags, read)).toEqual({ level: 'L3', tag: 'risk:host-env' });
  }
  for (const [file, level] of [['docs/example.md', 'L1'], ['src/example.ts', 'L2b'], ['folder/C:relative', 'L1']] as const) {
    const tags = isolationTags({ isolationTags: ['verb:verify'], files: [file] }, read);
    expect(tags).not.toContain('risk:host-env');
    expect(resolveCapsuleIsolation(tags, read).level).toBe(level);
  }
});
