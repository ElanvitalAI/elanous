import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { hqReliefStatePath } from './hq.js';
import { readActDoors } from '../elan-organ/act-doors.js';
import { loadElanLedgerPolicy, parseProbe, verifyIsMachine } from '../elan-ledger/index.js';
import { actMeasuredCpu, measuredCpuProbe, readMeasuredCpuHolds, verifyMeasuredCpuHold } from './measured-order.js';

const NOW = Date.parse('2026-12-27T01:00:00Z');
function sample(root: string, origin = 'trigger green-command', until = NOW + 60_000) {
  const path = hqReliefStatePath(root); mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ relief: { hosts: {} }, acts: [], retryAt: {}, origins: { at: new Date(NOW).toISOString(), until: new Date(until).toISOString(), sec: 2, rows: [{ name: origin, cpuSec: 13.1, starts: 6 }] } }));
}
test('order is idempotent, verifies only on a later tick, and expires', () => {
  const root = mkdtempSync(join(tmpdir(), 'measured-order-'));
  try {
    sample(root);
    expect(actMeasuredCpu(root, NOW, 42).ok).toBe(true);
    expect(actMeasuredCpu(root, NOW, 42).ok).toBe(true);
    expect(readMeasuredCpuHolds(root, NOW).map(x => [x.order_id, x.graph, x.gap, x.verified_at])).toEqual([[42, 'green-command', 1_800_000, null]]);
    verifyMeasuredCpuHold(root, 42, NOW);
    expect(readMeasuredCpuHolds(root, NOW)[0]?.verified_at).toBeNull();
    verifyMeasuredCpuHold(root, 42, NOW + 1);
    expect(readMeasuredCpuHolds(root, NOW + 1)[0]?.verified_at).toBe(NOW + 1);
    expect(readMeasuredCpuHolds(root, NOW + 3_600_000)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('concurrent processes create only one hold for the same order', async () => {
  const root = mkdtempSync(join(tmpdir(), 'measured-order-'));
  try {
    sample(root);
    const modulePath = new URL('./measured-order.ts', import.meta.url).pathname;
    const code = `import { actMeasuredCpu } from ${JSON.stringify(modulePath)}; if (!actMeasuredCpu(${JSON.stringify(root)}, ${NOW}, 42).ok) process.exit(1);`;
    const first = Bun.spawn(['bun', '-e', code], { stdout: 'ignore', stderr: 'pipe' });
    const second = Bun.spawn(['bun', '-e', code], { stdout: 'ignore', stderr: 'pipe' });
    expect(await Promise.all([first.exited, second.exited])).toEqual([0, 0]);
    expect(readMeasuredCpuHolds(root, NOW).map(x => x.order_id)).toEqual([42]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('missing, broken, stale, future and different observations refuse without a hold', () => {
  const root = mkdtempSync(join(tmpdir(), 'measured-order-'));
  try {
    expect(actMeasuredCpu(root, NOW, 1).ok).toBe(false);
    const path = hqReliefStatePath(root); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, '{');
    expect(actMeasuredCpu(root, NOW, 1).ok).toBe(false);
    sample(root, 'trigger green-command', NOW);
    expect(actMeasuredCpu(root, NOW, 1).ok).toBe(false);
    sample(root, 'trigger green-command');
    expect(actMeasuredCpu(root, NOW - 1, 1).ok).toBe(false);
    sample(root, 'trigger other');
    expect(actMeasuredCpu(root, NOW, 1).ok).toBe(false);
    expect(readMeasuredCpuHolds(root, NOW)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('the shipped door loads, and its check is answered by the hold ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'measured-order-'));
  try {
    const read = readActDoors('run-doctor'), door = read.doors.find(d => d.id === 'measured-cpu-space');
    expect(read.leftOut).toEqual([]);
    expect(door).toMatchObject({ perHourMax: 1, ceiling: 40 });
    const verify = door!.verify.replace('<order>', '42');
    expect(verifyIsMachine(verify, loadElanLedgerPolicy())).toBe(true);
    const check = () => measuredCpuProbe(root)(parseProbe(verify)!);
    expect(check()).toBeNull();
    sample(root);
    expect(actMeasuredCpu(root, NOW, 42).ok).toBe(true);
    expect(check()).toBe(false);
    verifyMeasuredCpuHold(root, 42, NOW + 1);
    expect(check()).toBe(true);
    expect(measuredCpuProbe(root)({ kind: 'measured-cpu-hold', arg: '43=verified' })).toBeNull();
    expect(measuredCpuProbe(root)({ kind: 'measured-cpu-hold', arg: '42' })).toBeNull();
    writeFileSync(join(root, 'loop-agents', 'guardian', 'measured-cpu-orders.db'), 'not a database');
    expect(check()).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
