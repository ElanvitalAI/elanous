import { expect, test } from 'bun:test';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('work review test-break runs a real Bun test and rejects paths outside the project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'break-cli-'));
  try {
    writeFileSync(join(root, 'source.ts'), 'export const value = true;\n');
    writeFileSync(join(root, 'sample.test.ts'),
      "import { test, expect } from 'bun:test'; import { value } from './source'; test('value', () => expect(value).toBe(true));\n");
    const run = (changed: string) => simCli(['work', 'review', 'test-break',
      '--cwd', root, '--changed', changed, '--test-file', 'sample.test.ts'],
      { mode: 'spawn', allowPaths: [['work', 'review', 'test-break']] });
    const valid = await run('source.ts:1');
    expect(valid.exitCode).toBe(0);
    expect(JSON.parse(valid.stdout)).toMatchObject({ status: 'ok', effectiveBreaks: 1, emptyTests: [] });
    expect(readFileSync(join(root, 'source.ts'), 'utf8')).toBe('export const value = true;\n');
    const invalid = await run('../outside.ts:1');
    expect(invalid.exitCode).toBe(2);
    expect(invalid.stderr).toContain('in-tree');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
