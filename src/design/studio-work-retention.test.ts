import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listDesignBoardRows } from '../nexus/api/design-boards.js';

test('unreadable design board is preserved and its filename is reported', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-work-'));
  try {
    const dir = join(root, '.elanous', 'design', 'boards');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'future format.json');
    writeFileSync(file, '{future format');
    const result = listDesignBoardRows({ resolveRepository: () => ({ repoRoot: root, repoSource: 'project' }) });
    expect(result.reason).toBe('unreadable');
    expect(result.detail).toContain('future format.json');
    expect(readFileSync(file, 'utf8')).toBe('{future format');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
