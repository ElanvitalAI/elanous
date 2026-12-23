import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brokenFileRed, publicCopyRed } from './cheap-check-public-imports.js';

test("the landing system's own check reads the public copy", () => {
  const root = mkdtempSync(join(tmpdir(), 'public-copy-'));
  try { expect(publicCopyRed(root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('one file main cannot parse leaves no other PR without an answer, and the PR that brings one is red', () => {
  const root = mkdtempSync(join(tmpdir(), 'broken-file-'));
  try { expect(brokenFileRed(root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
