import { expect, test } from 'bun:test';
import { simWorldDevices, simWorldScenarios } from './remote-live.js';

test('remote waves validate product receipts without a scenario-generated owner-gap read', async () => {
  const recorded: { kind: string; data: any }[] = [];
  const recorder = { event: (kind: string, data: any) => recorded.push({ kind, data }) };
  const def = simWorldDevices.find(d => d.id === 'els-remote-live-turn-clock')!;
  const device = await def.create({ recorder } as any) as any;
  const rows = device.rows;
  device.rows = () => {
    if (device.time() === 2_000) throw new Error('scenario read the owner gap outside a product wave');
    return rows();
  };
  const scenario = simWorldScenarios.find(s => s.id === 'E-REMOTE-LIVE-TURN')!;
  const result = await scenario.run({ recorder, device: () => device } as any);
  expect(result.ok).toBe(true);
  const evidence = recorded.find(e => e.kind === 'els-remote-live-result')!.data;
  expect(evidence.wave1Ok).toBe(false);
  expect(evidence.wave1Rows.map((row: any) => row.result)).toEqual(['waiting', 'waiting']);
  expect(evidence.rows.map((row: any) => row.result)).toEqual(['updated', 'updated']);
  expect(evidence.events).toEqual(['migrate-waiting', 'busy-turn-still-running', 'shell-completed', 'owner-gap', 'same-pane-owner-restarted']);
});
