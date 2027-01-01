import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serverNoonTidy } from './server-noon-tidy.js';

test('noon tidy fails closed for missing repository and forbidden local configuration', () => {
  const root = mkdtempSync(join(tmpdir(), 'noon-tidy-'));
  const noon = new Date(2026, 11, 24, 12, 0);
  try {
    expect(() => serverNoonTidy(join(root, 'missing'), join(root, 'state'), noon)).toThrow();
    expect(serverNoonTidy(join(root, 'missing'), join(root, 'state'), new Date(2026, 11, 24, 6))).toBeNull();
    expect(spawnSync('git', ['init', '-q', root]).status).toBe(0);
    expect(() => serverNoonTidy(root, join(root, 'state'), noon)).toThrow();
    expect(spawnSync('git', ['-C', root, 'config', '--local', 'maintenance.auto', 'false']).status).toBe(0);
    expect(spawnSync('git', ['-C', root, 'config', '--local', 'gc.auto', '0']).status).toBe(0);
    expect(() => serverNoonTidy(root, join(root, 'state'), noon)).toThrow('gc.auto must be unset');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
