import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { contractHolds, observeInvestSignals, signalKinds } from './elan-organ-invest-signals.js';

test('ELAN-ORGAN-INVEST-SIGNALS records the deferred contract through simCli and a temporary config dir', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'invest-signals-simcli-'));
  const direct = observeInvestSignals(configDir);
  expect(direct.observed).toBe('no-invest-organ');
  expect(direct.kinds).toEqual([...signalKinds]);
  expect(direct.kindCount).toBe(8);
  expect(direct.liveTrade).toBe('human-approval');
  expect(direct.deferredUntil).toBe('stage-5-after-stock-project-resumes');
  expect(direct.outside).toEqual({ id: 'not-a-signal', row: null });
  const held = contractHolds(direct);
  const again = observeInvestSignals(configDir);
  expect(again).toEqual(direct);
  const result = await simCli(
    ['sim', 'run', 'supervisors/ELAN-ORGAN-INVEST-SIGNALS', '--seeds', '1', '--engine', 'legacy', '--config-dir', configDir],
    { mode: 'spawn', allowPaths: [['sim', 'run']], configRoot: configDir },
  );
  if (held) {
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('GREEN supervisors:supervisors/ELAN-ORGAN-INVEST-SIGNALS');
  } else {
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).not.toBe(0);
  }
}, 120_000);
