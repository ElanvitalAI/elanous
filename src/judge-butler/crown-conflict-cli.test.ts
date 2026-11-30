import { test, expect } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerCrownConflictLint, checkCrownExecution } from '../cli/crown-conflict-cli.js';

test('CLI lints a sourced explicit execution, not a directive allow-list', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'crown-lint-')), 'judging.yaml');
  writeFileSync(path, 'restrictions:\n  - id: R-1\n    issuer: OP\n    reason: test\n    scope: cell:C-1\n    expires: 2099-01-01T00:00:00Z\n');
  const output: string[] = [];
  const program = new Command();
  let failed = false;
  registerCrownConflictLint(program, { log: (value: string) => output.push(value) }, path, () => { failed = true; });
  await program.parseAsync(['node', 'test', 'crown-execution-lint', '--source', 'decision:1', '--action', 'assign', '--cell', 'C-1']);
  const result = JSON.parse(output[0]!);
  expect(result.verdict).toBe('conflict');
  expect(failed).toBe(true);
  expect(result.policy).toStartWith('sha256:');
  expect(result.evidence.join(' ')).toContain('restriction:R-1');
  expect(checkCrownExecution({ source: 'decision:1', action: 'assign' }, path).verdict).toBe('unknown');
  expect(checkCrownExecution({ source: 'decision:1', action: 'assign', cell: 'C-2' }, path).verdict).toBe('clear');
  expect(checkCrownExecution({ source: 'decision:1', action: 'assign', cell: 'C-1' }, path, new Date('2100-01-01')).verdict).toBe('clear');
  expect(checkCrownExecution({ source: 'decision:1', action: 'assign', cell: 'C-1' }, path + '.missing').verdict).toBe('unknown');
});
