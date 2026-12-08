import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './supply-telegram-op-room-in-product.js';
import { reconcileHqLeaseServices, sshServiceController } from '../../../hq/transfer.js';
import { simWorldScenarios as lifecycleScenarios } from './telegram-op-room-in-product.js';

test('legacy retirement failure prevents product startup', () => {
  const started: string[] = [];
  const stopped: string[] = [];
  const result = reconcileHqLeaseServices({
    host: 'hq', hostNames: ['hq'], now: 100,
    lease: { holder: 'hq', generation: 1, acquiredAt: 100, renewedAt: 100, ttlSeconds: 60 },
    controller: {
      isLoaded: (_host, label) => label === 'ai.elanous.tg-op-bot' || label === 'com.elanous.telegram',
      retireLegacyTelegram: () => ({ ok: false, detail: 'disable failed' }),
      bootstrap: (_host, label) => { started.push(label); return { ok: true, detail: '' }; },
      bootout: (_host, label) => { stopped.push(label); return { ok: true, detail: '' }; },
    },
  });
  expect(result.ok).toBe(false);
  expect(started).toEqual([]);
  expect(stopped).toEqual(['com.elanous.telegram']);
});

test('production controller disables the legacy service on both supported platforms', () => {
  let command = '';
  const controller = sshServiceController((_host, cmd) => { command = cmd; return { status: 0, stdout: '', stderr: '' }; });
  expect(controller.retireLegacyTelegram!('hq').ok).toBe(true);
  expect(command).toContain('systemctl --user mask --now');
  expect(command).toContain('launchctl bootout');
  expect(command).toContain('launchctl disable');
});

test('legacy service is retired through the full HQ lifecycle', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'telegram-lifecycle-'));
  try {
    const result = await lifecycleScenarios[0]!.run({
      world: 'ops', scenarioId: lifecycleScenarios[0]!.id, seed: 1, engine: 'legacy', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as never);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);

for (const scenario of simWorldScenarios) {
  test(`${scenario.id} uses the product poller and OP mailbox`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'telegram-op-room-'));
    const events: Array<{ event: string; data: { received: string[]; mail: number } }> = [];
    try {
      const result = await scenario.run({
        world: 'ops', scenarioId: scenario.id, seed: 1, engine: 'legacy', universeRoot,
        recorder: { event: (event: string, data: { received: string[]; mail: number }) => events.push({ event, data }) },
        random: () => 0.5, device: () => { throw new Error('no device'); },
      } as never);
      expect(result).toEqual({ ok: true });
      expect(events.length).toBe(scenario.id.endsWith('EDGE') ? 2 : 1);
      expect(events.every(event => event.event === 'telegram.update' && event.data.received.length === 3 && event.data.mail === 1)).toBe(true);
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 60000);
}
