import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { observeBaseline } from './heal-ladder-surgery-quickwin.js';

const literal = {
  stopped: 'yellow',
  pairPromoted: true,
  unpairedRefused: true,
  unaffected: true,
} as const;

test('HEAL-LADDER-SURGERY-QUICKWIN records origin/main through simCli and a temporary config dir', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'heal-ladder-simcli-'));
  const direct = observeBaseline();
  expect(direct.observed).toBe('no-paired-surgery-entrypoint');
  expect(direct.stopped).toBe(literal.stopped);
  expect(direct.unaffected).toBe(literal.unaffected);
  const satisfied = direct.promoted === literal.pairPromoted && direct.unpairedRefused === literal.unpairedRefused;
  const result = await simCli(['sim', 'run', 'supervisors/HEAL-LADDER-SURGERY-QUICKWIN', '--seeds', '1', '--engine', 'legacy', '--config-dir', configDir], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 90_000, configRoot: configDir });
  if (satisfied) {
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('GREEN supervisors:supervisors/HEAL-LADDER-SURGERY-QUICKWIN');
  } else {
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).not.toBe(0);
    const text = `${result.stdout}\n${result.stderr}`;
    expect(text).toContain('XFAIL HEAL-LADDER-SURGERY-QUICKWIN');
    expect(text).toContain('no paired-surgery entry');
    expect(text).toContain('promoted=false');
    expect(text).toContain('unpairedRefused=false');
  }
}, 120_000);
