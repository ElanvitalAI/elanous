import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { longMaterial } from './long-material.js';

test('handover keeps the existing 6000-character inline boundary', () => {
  const rows = (text: string) => JSON.parse(longMaterial({ first: text }, 'next').split('DATA: ')[1]!);
  expect(rows('x'.repeat(6000))[0].result).toBe('x'.repeat(6000));
  expect(rows('x'.repeat(6001))[0].beginning).toBe('x'.repeat(6000));
  expect(rows('x'.repeat(6001))[0].omitted).toContain('not available');
});

test('long material is redacted on disk, indexed and available to readers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'material-'));
  try {
    const secret = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
    const text = `# Lesson 1\n${'x'.repeat(21000)}\n# Lesson 5\nfinal fact ${secret}`;
    const prompt = longMaterial({ '../unsafe': text }, 'Use Lesson 5', dir, true);
    const rows = JSON.parse(prompt.split('DATA: ')[1]!);
    expect(prompt.length).toBeLessThan(8000);
    expect(rows[0].headings[1].line).toBe(3);
    expect(rows[0].file.startsWith(dir + '/')).toBe(true);
    const saved = readFileSync(rows[0].file, 'utf8');
    expect(saved).toContain('final fact');
    expect(saved).not.toContain(secret);
    expect(longMaterial({ a: text }, 'Use Lesson 5', dir, false)).toContain('final fact');
    expect(longMaterial({ a: text }, 'Unrelated', undefined, false)).toContain('not available');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
