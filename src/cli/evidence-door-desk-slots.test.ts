import { expect, test } from 'bun:test';
import { dispatchEvidenceRun } from '../release-loop/checklist-evidence-run.js';
import { gateRemoteHostCap, resolveGateRemoteSettings, type GateRemoteRunner } from '../self-implement/gate-remote.js';
import { reservedHostSettings } from './release-checklist-read-cli.js';

const settings = resolveGateRemoteSettings({ hostCaps: { listed: 4 } }, { NODE_ENV: 'test' });

test('a desk-reserved run takes the slots the desk counted; other hosts keep their cap', () => {
  const reserved = reservedHostSettings(settings, 'unlisted', () => 3);
  expect(gateRemoteHostCap(settings, 'unlisted')).toBe(2);
  expect(gateRemoteHostCap(reserved, 'unlisted')).toBe(3);
  expect(gateRemoteHostCap(reserved, 'listed')).toBe(4);
  expect(gateRemoteHostCap(reservedHostSettings(settings, 'unlisted', () => 0), 'unlisted')).toBe(1);
});

test('the count reaches the lock script the host runs', () => {
  const lockSlots = (s: typeof settings): string | undefined => {
    let script = '';
    const runner: GateRemoteRunner = {
      local: (_cmd, args) => ({ rc: 0, stdout: args[0] === 'cat-file' ? 'commit\n' : args[0] === 'rev-parse' ? `${'b'.repeat(40)}\n` : '', stderr: '' }),
      ssh: (_host, text) => { script += text; return { rc: 0, stdout: '', stderr: '' }; },
    };
    dispatchEvidenceRun({ runId: 'r', cellId: 'C', version: '0.0.1', host: 'unlisted', ledgerHost: 'unlisted', commit: 'a'.repeat(40), argv: ['bun', 'test', 'x.test.ts'] }, '/none', { settings: s, runner });
    return /while \[ \$n -le (\d+) \]/u.exec(script)?.[1];
  };
  expect(lockSlots(settings)).toBe('2');
  expect(lockSlots(reservedHostSettings(settings, 'unlisted', () => 3))).toBe('3');
});
