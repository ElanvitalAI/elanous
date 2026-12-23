import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { world } from '../../ux-sim/sim-world/supervisors/goal-fleet-host-multi-batch-proof.js';
import { changeOperatorHostHold, heldHosts, readLedger, takeLock, releaseLock } from './graph-nodes.js';

test('operator holds are scoped, expire at the boundary, and release preserves the ledger', () => {
  const w = world(undefined, 'operator-hold-test', { goals: 1 });
  const d = w.d, host = d.ports.hosts(d.policy.placement.purpose)[0]!;
  const until = new Date(+d.now + d.policy.infraFailure.hostCooldownMin * 60_000).toISOString();
  expect(() => changeOperatorHostHold(d, host, 'OP', { until: '', why: 'work' })).toThrow();
  expect(() => changeOperatorHostHold(d, host, 'OP', { until, why: '' })).toThrow();
  expect(() => changeOperatorHostHold(d, host, '', { until, why: 'work' })).toThrow();
  changeOperatorHostHold(d, host, 'OP', { until, why: 'work' });
  expect(readLedger(d).operatorHostHolds?.[host]).toMatchObject({ until, why: 'work', by: 'OP' });
  expect(heldHosts(d, readLedger(d)).has(host)).toBe(true);
  expect(heldHosts({ now: new Date(until) }, readLedger(d)).has(host)).toBe(false);
  changeOperatorHostHold(d, host, 'OP');
  expect(readLedger(d).operatorHostHolds?.[host]).toBeUndefined();
  expect(Object.keys(readLedger(d).goals)).toHaveLength(1);
});

test('busy or corrupt ledger refuses a hold without replacing data', () => {
  const w = world(undefined, 'operator-hold-busy', { goals: 1 });
  const d = w.d, other = { ...d, runId: `${d.runId}-other` };
  const host = d.ports.hosts(d.policy.placement.purpose)[0]!;
  const until = new Date(+d.now + d.policy.infraFailure.hostCooldownMin * 60_000).toISOString();
  expect(takeLock(d).ok).toBe(true);
  expect(() => changeOperatorHostHold(other, host, 'OP', { until, why: 'work' })).toThrow('busy');
  releaseLock(d);
  const file = join(d.dir, 'ledger.json');
  writeFileSync(file, '{broken');
  expect(() => changeOperatorHostHold(other, host, 'OP', { until, why: 'work' })).toThrow('unreadable');
  expect(readFileSync(file, 'utf8')).toBe('{broken');
});

test('an audit write failure rolls back the hold so the operator can retry', () => {
  const w = world(undefined, 'operator-hold-audit', { goals: 1 });
  const d = w.d, host = d.ports.hosts(d.policy.placement.purpose)[0]!;
  const until = new Date(+d.now + d.policy.infraFailure.hostCooldownMin * 60_000).toISOString();
  const events = join(d.dir, 'events.jsonl');
  mkdirSync(events);
  expect(() => changeOperatorHostHold(d, host, 'OP', { until, why: 'work' })).toThrow();
  expect(readLedger(d).operatorHostHolds?.[host]).toBeUndefined();
  rmSync(events, { recursive: true });
  changeOperatorHostHold(d, host, 'OP', { until, why: 'work' });
  expect(readLedger(d).operatorHostHolds?.[host]?.why).toBe('work');
});

test('a stopped lock holder can be recovered without losing an earlier hold', () => {
  const w = world(undefined, 'operator-hold-recovery', { goals: 1 });
  const d = w.d, host = d.ports.hosts(d.policy.placement.purpose)[0]!;
  const until = new Date(+d.now + (d.policy.infraFailure.hostCooldownMin + d.policy.lock.staleMin) * 60_000).toISOString();
  changeOperatorHostHold(d, host, 'OP', { until, why: 'work' });
  const module = new URL('./graph-nodes.ts', import.meta.url).href;
  const script = `import { takeLock, loadFleetConductorPolicy } from ${JSON.stringify(module)}; const [dir, at] = process.argv.slice(1); const r = takeLock({ dir, now: new Date(at), runId: 'stopped', policy: loadFleetConductorPolicy(), ports: {} }); if (!r.ok) process.exit(1);`;
  const stopped = spawnSync(process.execPath, ['-e', script, d.dir, d.now.toISOString()]);
  expect(stopped.status).toBe(0);
  const recovered = { ...d, runId: 'recovered', now: new Date(+d.now + (d.policy.lock.staleMin + 1) * 60_000) };
  changeOperatorHostHold(recovered, `${host}-peer`, 'OP', { until, why: 'other work' });
  expect(readLedger(d).operatorHostHolds?.[host]?.why).toBe('work');
  expect(readLedger(d).operatorHostHolds?.[`${host}-peer`]?.why).toBe('other work');
});

test('concurrent operators cannot lose either host hold', async () => {
  const w = world(undefined, 'operator-hold-race', { goals: 1 });
  const d = w.d, host = d.ports.hosts(d.policy.placement.purpose)[0]!;
  const until = new Date(+d.now + d.policy.infraFailure.hostCooldownMin * 60_000).toISOString();
  const module = new URL('./graph-nodes.ts', import.meta.url).href;
  const script = `import { changeOperatorHostHold, loadFleetConductorPolicy } from ${JSON.stringify(module)}; const [dir, at, until, host] = process.argv.slice(1); try { changeOperatorHostHold({ dir, now: new Date(at), runId: host, policy: loadFleetConductorPolicy(), ports: {} }, host, 'OP', { until, why: 'work' }); } catch { process.exit(2); }`;
  const hosts = [host, `${host}-peer`];
  const children = hosts.map(h => Bun.spawn([process.execPath, '-e', script, d.dir, d.now.toISOString(), until, h], { stdout: 'pipe', stderr: 'pipe' }));
  const codes = await Promise.all(children.map(c => c.exited));
  expect(codes.every(code => code === 0 || code === 2)).toBe(true);
  for (const [i, code] of codes.entries()) if (code === 2) changeOperatorHostHold({ ...d, runId: `retry-${i}` }, hosts[i]!, 'OP', { until, why: 'work' });
  for (const h of hosts) expect(readLedger(d).operatorHostHolds?.[h]?.why).toBe('work');
});
