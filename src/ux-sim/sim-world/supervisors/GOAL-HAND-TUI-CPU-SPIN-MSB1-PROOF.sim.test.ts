import { expect, test } from 'bun:test';
import { probeHost } from '../../../guardian-agent/hosts.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-HAND-TUI-CPU-SPIN-MSB1-PROOF.js';

for (const scenario of simWorldScenarios) {
  test(scenario.title, async () => {
    const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(ctx)).toEqual({ ok: true });
  });
}

test('a remote probe retains both CPU tick and TUI measurements', () => {
  const stdout = '8\n1.0\n1048576\n10485760\n1000 600\nD|1000\nP|42|30|00:05|00:10|1\n';
  const ssh = (() => ({ status: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) })) as unknown as typeof import('node:child_process').spawnSync;
  const probe = probeHost('test-remote-not-local', { ssh, tailnetPresence: () => 'unknown' });
  expect(probe.cpuTicks).toMatchObject({ total: 1000, idle: 600 });
  expect(probe.tuiCpu).toMatchObject([{ pid: 42, cpuSeconds: 5 }]);
});
