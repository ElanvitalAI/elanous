import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { refreshSeatStateIndex } from './seat-state-index.js';

function fixture() { return mkdtempSync(join(tmpdir(), 'seat-layout-')); }

describe('seat state index', () => {
  test('CLI logs each successful refresh with timestamp and changed status', () => {
    const root = fixture();
    const run = () => spawnSync(process.execPath, [join(import.meta.dir, 'seat-state-index.ts'), root, '--once'], { encoding: 'utf8' });
    const first = run();
    expect(first.status).toBe(0);
    expect(first.stdout).toMatch(/seat-state index refresh at=\d{4}-\d\d-\d\dT\S+ changed=true/);
    const second = run();
    expect(second.status).toBe(0);
    expect(second.stdout).toMatch(/seat-state index refresh at=\d{4}-\d\d-\d\dT\S+ changed=false/);
  });
  test('preserves existing index and files, refreshes and is idempotent', () => {
    const root = fixture();
    mkdirSync(join(root, 'TC')); mkdirSync(join(root, 'TC', 'evidence'));
    writeFileSync(join(root, 'TC', 'HANDOFF.md'), 'keep');
    writeFileSync(join(root, 'INDEX.md'), '# Manual\ncustom text\n');
    expect(refreshSeatStateIndex(root)).toBe(true);
    let index = readFileSync(join(root, 'INDEX.md'), 'utf8');
    expect(index).toContain('# Manual\ncustom text');
    expect(index).toContain('[HANDOFF.md](TC/HANDOFF.md)');
    expect(index).toContain('[evidence](TC/evidence/)');
    expect(refreshSeatStateIndex(root)).toBe(false);
    mkdirSync(join(root, 'TC', 'plans'));
    expect(refreshSeatStateIndex(root)).toBe(true);
    index = readFileSync(join(root, 'INDEX.md'), 'utf8');
    expect(index).toContain('[plans](TC/plans/)');
    expect(readFileSync(join(root, 'TC', 'HANDOFF.md'), 'utf8')).toBe('keep');
  });
  test('does not follow links and rejects broken markers without modifying index', () => {
    const root = fixture(); mkdirSync(join(root, 'A'));
    symlinkSync(root, join(root, 'linked'));
    symlinkSync(root, join(root, 'A', 'tools'));
    expect(refreshSeatStateIndex(root)).toBe(true);
    expect(readFileSync(join(root, 'INDEX.md'), 'utf8')).not.toContain('[tools]');
    expect(readFileSync(join(root, 'INDEX.md'), 'utf8')).not.toContain('| linked |');
    const broken = 'manual\n<!-- seat-state-index:start -->\n';
    writeFileSync(join(root, 'INDEX.md'), broken);
    expect(() => refreshSeatStateIndex(root)).toThrow();
    expect(readFileSync(join(root, 'INDEX.md'), 'utf8')).toBe(broken);
  });
});
