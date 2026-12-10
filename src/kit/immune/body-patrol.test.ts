import { expect, test } from 'bun:test';
import { patrolBodies } from './body-patrol.js';

test('unowned stalled capsule produces one signature and one candidate', () => {
  // 출처: #44572 — 장면 고정값(10분 문턱 · immune-body.yaml 과 같은 값)
  const result = patrolBodies({ policy: { bodies: [{ kind: 'capsule', normal: 'Progressing', thresholdMinutes: 10, owner: 'guardian' }] }, actors: [], workers: [{ id: 'c1', kind: 'capsule', host: 'host', pid: 123, lastProgressAt: '2026-12-09T00:00:00Z', ownerActor: 'actor', lease: null }], now: '2026-12-09T00:20:00Z', zone: 'fleet' });
  expect(result.findings).toHaveLength(1);
  expect(result.findings[0]?.signature).toBe('fleet:body.capsule.stuck:no-progress');
  expect(result.findings[0]?.candidate).toBeDefined();
  // 출처: #44572 — 장면 고정값(10분 문턱 · immune-body.yaml 과 같은 값)
  const input = { policy: { bodies: [{ kind: 'capsule' as const, normal: 'Progressing', thresholdMinutes: 10, owner: 'guardian' }] }, actors: [], workers: [{ id: 'c1', kind: 'capsule' as const, host: 'host', pid: 123, lastProgressAt: '2026-12-09T00:00:00Z', ownerActor: 'actor', lease: null }], zone: 'fleet' };
  expect(patrolBodies({ ...input, now: '2026-12-09T00:09:59Z' }).findings).toHaveLength(0);
  expect(patrolBodies({ ...input, now: '2026-12-09T00:10:00Z' }).findings).toHaveLength(1);
  expect(patrolBodies({ ...input, actors: [{ id: 'actor', alive: false }], now: '2026-12-09T00:10:00Z' }).findings).toHaveLength(1);
});

test('all body kinds are suppressed by a live owner and missing progress is incomplete', () => {
  const kinds = ['capsule', 'ta-pod', 'hand-tab', 'harness-child', 'subagent'] as const;
  // 출처: #44572 — 장면 고정값(10분 문턱 · immune-body.yaml 과 같은 값)
  const policy = { bodies: kinds.map(kind => ({ kind, normal: 'Progressing', thresholdMinutes: 10, owner: 'guardian' })) };
  const workers = kinds.map((kind, i) => ({ id: kind, kind, host: 'host', pid: 100 + i, lastProgressAt: '2026-12-09T00:00:00Z', ownerActor: 'actor', lease: null, processState: (kind === 'hand-tab' ? 'dead' : kind === 'subagent' ? 'zombie' : 'alive') as 'alive' | 'dead' | 'zombie' }));
  const base = { policy, workers, actors: [], now: '2026-12-09T00:20:00Z', zone: 'fleet' };
  const result = patrolBodies(base);
  expect(result.findings.map(f => f.signature)).toEqual(['fleet:body.capsule.stuck:no-progress', 'fleet:body.ta-pod.orphan:owner-absent', 'fleet:body.hand-tab.dead:process-dead', 'fleet:body.harness-child.orphan:owner-absent', 'fleet:body.subagent.zombie:process-zombie']);
  expect(result.findings.map(f => f.candidate.action)).toEqual(['mark-lease-release', 'exclude-assignment', 'exclude-assignment', 'tkiller-exact-pid', 'tkiller-exact-pid']);
  expect(patrolBodies({ ...base, actors: [{ id: 'actor', alive: true }] })).toEqual({ findings: [], incomplete: [] });
  expect(patrolBodies({ ...base, workers: [{ ...workers[0]!, lastProgressAt: null }] })).toEqual({ findings: [], incomplete: ['Observation incomplete for capsule capsule.'] });
  expect(patrolBodies({ ...base, workers: workers.map(row => ({ ...row, processState: 'alive' as const })), now: '2026-12-09T00:09:00Z' }).findings).toHaveLength(0);
  expect(patrolBodies({ ...base, workers: [{ ...workers[3]!, pid: null }] }).findings).toHaveLength(0);
});

test('process observations distinguish alive, dead, zombie and unknown independently of progress age', () => {
  // 출처: #44572 — 장면 고정값(10분 문턱 · immune-body.yaml 과 같은 값)
  const policy = { bodies: (['hand-tab', 'subagent'] as const).map(kind => ({ kind, normal: 'Healthy', thresholdMinutes: 10, owner: 'guardian' })) };
  for (const kind of ['hand-tab', 'subagent'] as const) {
    const row = { id: kind, kind, host: 'host', pid: 123, lastProgressAt: '2026-12-09T00:00:00Z', ownerActor: null, lease: null };
    const base = { policy, actors: [], now: '2026-12-09T00:20:00Z', zone: 'fleet' };
    const alive = patrolBodies({ ...base, workers: [{ ...row, processState: 'alive' }] });
    expect(alive.findings[0]?.signature).toBe(`fleet:body.${kind}.stuck:no-progress`);
    expect(alive.findings[0]?.candidate.action).toBe('exclude-assignment');
    for (const lastProgressAt of [row.lastProgressAt, '2026-12-09T00:19:00Z']) {
      const dead = patrolBodies({ ...base, workers: [{ ...row, lastProgressAt, processState: 'dead' }] });
      expect(dead.findings[0]?.signature).toBe(`fleet:body.${kind}.dead:process-dead`);
      expect(dead.findings[0]?.candidate.action).toBe('exclude-assignment');
    }
    const unknown = patrolBodies({ ...base, workers: [row] });
    expect(unknown.findings).toHaveLength(0);
    expect(unknown.incomplete).toHaveLength(1);
  }
  const zombie = patrolBodies({ policy, actors: [], workers: [{ id: 'z', kind: 'subagent', host: 'host', pid: 123, lastProgressAt: '2026-12-09T00:19:00Z', ownerActor: null, lease: null, processState: 'zombie' }], now: '2026-12-09T00:20:00Z', zone: 'fleet' });
  expect(zombie.findings[0]?.signature).toBe('fleet:body.subagent.zombie:process-zombie');
  expect(zombie.findings[0]?.candidate.action).toBe('tkiller-exact-pid');
});
