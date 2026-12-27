import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { officeManual, officeDocTimeoutMs } from './office-rollout-doc-check.js';

// Exercise the public CLI exit status, including redaction of rejected content.
test('doc-check CLI rejects unsupported commands and private literals', () => {
  const root = resolve(import.meta.dir, '..');
  const dir = mkdtempSync(join(tmpdir(), 'office-doc-cli-'));
  const manual = readFileSync(join(root, officeManual), 'utf8');
  try {
    for (const suffix of [
      '',
      '\nCustomer: Synthetic Fixture\n',
      '\nSee customer Acme for details.\n',
      '\n```sh\nelanous --nonsense\n```',
      '\n```sh\nelanous synthetic-missing-office-command\n```',
    ]) {
      const path = join(dir, 'manual.md');
      writeFileSync(path, manual + suffix);
      const result = spawnSync('bun', ['scripts/office-rollout-doc-check.ts', path],
        { cwd: root, encoding: 'utf8', timeout: officeDocTimeoutMs });
      expect(result.status).toBe(suffix ? 1 : 0);
      const output = JSON.parse(result.stdout);
      expect(output.ok).toBe(!suffix);
      expect(result.stdout).not.toContain('Synthetic Fixture');
      expect(result.stdout).not.toContain('synthetic-missing-office-command');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, officeDocTimeoutMs);
