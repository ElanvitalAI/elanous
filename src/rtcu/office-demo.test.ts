import { expect, test } from 'bun:test';
import { officeDemoPolicy, runOfficeDemo, type OfficeAdapter } from './office-demo.js';

const p = officeDemoPolicy();
const members = Array.from({ length: p.memberCount }, (_, i) => ({ id: `synthetic-${i}`, ready: true, tags: p.selector.split(' ') }));
const allow = { stopped: false, supervisor: 'allow' as const, secureDesktop: false };
const observe = () => {};

test('Unknown request and duplicate membership refuse before any action', async () => {
  let calls = 0;
  const adapter: OfficeAdapter = {
    gate: async () => { calls++; return allow; }, prepare: async () => {},
    verify: async () => ({ verified: true, frame: 'synthetic-frame' }),
  };
  await expect(runOfficeDemo('unregistered action', members, adapter, observe)).rejects.toThrow();
  await expect(runOfficeDemo(p.request, [members[0]!, members[0]!, members[2]!], adapter, observe)).rejects.toThrow();
  expect(calls).toBe(0);
});

test('Supervisor denial blocks preparation; missing verification evidence cannot pass', async () => {
  let calls = 0;
  const adapter: OfficeAdapter = {
    gate: async () => ({ ...allow, supervisor: 'deny' }), prepare: async () => { calls++; },
    verify: async () => ({ verified: true, frame: '' }),
  };
  const denied = await runOfficeDemo(p.request, members, adapter, observe);
  expect(denied.rows.every(r => r.result === 'stopped')).toBe(true);
  expect(calls).toBe(0);
  const missing = await runOfficeDemo(p.request, members, { ...adapter, gate: async () => allow }, observe);
  expect(missing.kpi.pcsSucceeded).toBe(0);
  expect(missing.status).toBe('fail');
});
