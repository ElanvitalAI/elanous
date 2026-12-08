import { testSystemUnitRetirement } from './legacy-telegram-retirement.fixture.js';
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hqLeaseDrivenServices } from './transfer.js';

test('CLI planned partial promote uses local halt despite gcp1 self SSH publickey denial', () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-cli-isolation-'));
  try {
    for (const apply of [false, true]) {
      const trace = join(root, `trace-${apply}.json`);
      const cmd = spawnSync(process.execPath, ['--preload', join(import.meta.dir, '../../test/hq-fixtures/transfer-cli-preload.fixture.ts'), join(import.meta.dir, '../index.ts'), 'hq', 'promote', '--planned', '--partial', '--json', ...(apply ? ['--apply'] : [])], {
        encoding: 'utf8', timeout: 30_000, env: { ...process.env, HQ_CLI_TRACE: trace },
      });
      expect(cmd.status, cmd.stderr).toBe(0);
      const result = JSON.parse(cmd.stdout);
      const evidence = JSON.parse(readFileSync(trace, 'utf8'));
      expect(result.ok, cmd.stdout).toBe(true);
      expect(cmd.stdout + cmd.stderr).not.toContain('Permission denied (publickey)');
      expect(evidence.ssh).not.toContain('gcp1');
      expect(evidence.ssh).toContain('mshq');
      if (apply) {
        expect(evidence.stopped.sort()).toEqual([...hqLeaseDrivenServices].sort());
        expect(evidence.local.some((s: string) => s.includes('systemctl --user stop'))).toBe(true);
        expect(evidence.promotions).toBe(1);
        expect(result.steps.find((s: { step: string }) => s.step === '⑤b bootout source services')).toMatchObject({ status: 'done' });
        expect(result.steps.some((s: { step: string; status: string }) => s.step === 'halt' && s.status === 'failed')).toBe(false);
      } else {
        expect(evidence.stopped).toEqual([]);
        expect(result.steps.find((s: { step: string }) => s.step === '⑤ human confirmation').status).toBe('ready');
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 65_000);

testSystemUnitRetirement();
