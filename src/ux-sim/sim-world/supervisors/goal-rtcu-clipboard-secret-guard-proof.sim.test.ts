import { expect, spyOn, test } from 'bun:test';
import { writeClipboard, writeOsc52ToStdout } from '../../../clipboard/index.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-rtcu-clipboard-secret-guard-proof.js';
import pinned from '../../worlds/expect/supervisors/goal-rtcu-clipboard-secret-guard-proof.json';

test('registered clipboard scene blocks secrets before every transport and preserves ordinary writes', async () => {
  const events: unknown[] = [];
  const scenario = simWorldScenarios[0]!;
  expect(pinned.entries[`supervisors/${scenario.id}` as keyof typeof pinned.entries].expect).toBe('green');
  const recorder = { event: (name: string, data: unknown) => events.push({ name, data }) };
  expect(await scenario.run({ recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events).toEqual([
    { name: 'clipboard.secret-blocked', data: { blocked: 60, secretTransportCalls: 0 } },
    {
      name: 'rtcu.clipboard-secret-guard.promise',
      data: {
        failoverHost: 'sim-1-1',
        unexpectedScreenMode: 'dry-run',
        unexpectedScreenExecutions: 0,
        remoteSupportDeniedConnections: 0,
        remoteSupportApprovedConnections: 1,
      },
    },
  ]);
});

test('direct terminal writer refuses secret text without emitting bytes; public text still copies', () => {
  const output = spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    expect(writeOsc52ToStdout('password=synthetic-private-value')).toBe(false);
    expect(output).not.toHaveBeenCalled();
    expect(writeOsc52ToStdout('Public notes')).toBe(true);
    expect(output).toHaveBeenCalledTimes(1);
  } finally { output.mockRestore(); }
});

test('legacy wrapper reports a blocked copy as unsuccessful', async () => {
  const old = process.env.ELANOUS_CLIPBOARD_MODE;
  const output = spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    process.env.ELANOUS_CLIPBOARD_MODE = 'osc52';
    expect(await writeClipboard('password=synthetic-private-value')).toBe(false);
    expect(output).not.toHaveBeenCalled();
  } finally {
    output.mockRestore();
    if (old === undefined) delete process.env.ELANOUS_CLIPBOARD_MODE;
    else process.env.ELANOUS_CLIPBOARD_MODE = old;
  }
});
