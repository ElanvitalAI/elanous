import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approveScript, approvedScript, reviewScript } from './own-scripts.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'script-review-')); roots.push(root); mkdirSync(join(root, 'actions'));
  const path = join(root, 'actions', 'backup.sh');
  const content = '#!/bin/sh\n# elanous-action: {"id":"backup","name":{"en":"Backup","ko":"백업"},"takes":"text"}\nprintf "%s\\n" "$1"\n';
  writeFileSync(path, content); return { root, path, content };
}

test('review and approval bind the complete file, not its name or old metadata', () => {
  const { root, path, content } = fixture();
  expect(approvedScript(root, 'backup.sh')).toBeNull();
  const review = reviewScript(root, 'backup.sh');
  expect(review.name).toEqual({ en: 'Backup', ko: '백업' });
  approveScript(root, review); approveScript(root, review);
  expect(approvedScript(root, 'backup.sh')?.content).toBe(content);
  writeFileSync(path, `${content}echo changed\n`);
  expect(approvedScript(root, 'backup.sh')).toBeNull();
  expect(() => approveScript(root, review)).toThrow('changed during review');
  approveScript(root, reviewScript(root, 'backup.sh'));
  expect(approvedScript(root, 'backup.sh')?.content).toBe(`${content}echo changed\n`);
});

test('invalid names, symlinks, malformed text and missing approval fail closed', () => {
  const { root, path } = fixture();
  expect(() => reviewScript(root, '../backup.sh')).toThrow();
  symlinkSync(path, join(root, 'actions', 'link.sh'));
  expect(approvedScript(root, 'link.sh')).toBeNull();
  writeFileSync(path, '#!/bin/sh\n# elanous-action: broken\n');
  expect(approvedScript(root, 'backup.sh')).toBeNull();
  expect(() => reviewScript(root, 'backup.sh')).toThrow();
});
