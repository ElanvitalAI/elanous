import { simCli } from '../../ux-sim/in-process-cli.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { innerSample, runInner, testRunOver, type InnerPorts, type InnerState } from './inner.js';
import type { Heartbeat } from './ledger.js';
import { currentElnBin } from './live.js';
import { outerPass, type FindingRow, type OuterPorts } from './outer.js';
import { loadAgentHomeostasis, parseKitPolicy, readKitPolicyRaw } from './spec.js';

function makePorts(base: {
  pid: number;
  build: string;
  now: () => Date;
  onSample?: () => void;
  upgradePending?: () => { from: string; to: string } | null;
}): { ports: InnerPorts; heartbeats: Heartbeat[] } {
  let state: InnerState | null = null;
  const heartbeats: Heartbeat[] = [];
  const ports: InnerPorts = {
    now: base.now,
    pid: base.pid,
    build: base.build,
    ...(base.upgradePending ? { upgradePending: base.upgradePending } : {}),
    fact: () => { base.onSample?.(); return { atMs: base.now().getTime(), why: 'ok' }; },
    inbox: () => ({ depth: 0, oldestMin: 0 }),
    turn: () => null,
    proc: () => null,
    cancelTurn: () => ({ ok: true, line: 'noop' }),
    fold: () => ({ ok: true, line: 'noop' }),
    door: () => ({ ok: true, line: 'noop' }),
    readState: () => state,
    writeState: (s) => { state = s; },
    heartbeat: (hb) => { heartbeats.push(hb); },
    facts: () => {},
    record: () => {},
  };
  return { ports, heartbeats };
}

test('innerSample stamps build and runInner finishes an in-flight sample before draining on upgrade/stop', async () => {
  const { spec } = loadAgentHomeostasis('guardian');
  expect(spec).not.toBeNull();
  const t = new Date('2026-12-10T01:00:00.000Z');
  let stopping = false;
  const { ports, heartbeats } = makePorts({
    pid: 9001,
    build: '0.4.8-dev.0@aaaaaaaaaaaa',
    now: () => t,
    onSample: () => {
      // Mid-sample stop signal must not abort the active sample before heartbeat commit.
      stopping = true;
    },
  });
  const count = await runInner(spec!, ports, { stop: () => stopping });
  expect(count).toBe(1);
  expect(heartbeats).toHaveLength(1);
  expect(heartbeats[0]!.build).toBe('0.4.8-dev.0@aaaaaaaaaaaa');

  // Pending upgrade observed after sample 1 cleanly drains without entering sample 2.
  let upgradeChecks = 0;
  const { ports: upPorts, heartbeats: upHbs } = makePorts({
    pid: 9002,
    build: '0.4.8-dev.0@aaaaaaaaaaaa',
    now: () => t,
    upgradePending: () => (++upgradeChecks >= 2 ? { from: '0.4.8-dev.0@aaaaaaaaaaaa', to: '0.4.11-dev.0@bbbbbbbbbbbb' } : null),
  });
  const upCount = await runInner(spec!, upPorts, { sleep: async () => {} });
  expect(upCount).toBe(1);
  expect(upHbs).toHaveLength(1);
});

test('outerPass drains and respawns drifted inner sidecars within one pass, emits incident & findings, and heals on current', () => {
  const now = new Date('2026-12-10T02:00:00.000Z');
  const policy = parseKitPolicy(readKitPolicyRaw()).policy!;
  const specs = new Map([
    ['guardian', loadAgentHomeostasis('guardian').spec],
    ['run-doctor', loadAgentHomeostasis('run-doctor').spec],
    ['train-manager', loadAgentHomeostasis('train-manager').spec],
  ]);
  const oldBuild = '0.4.8-dev.0@be9d6468aaaa';
  const curBuild = '0.4.11-dev.0@fdd37100bbbb';
  const procs = new Map<string, { pid: number; build: string }>(
    ['guardian', 'run-doctor', 'train-manager'].map((id, i) => [id, { pid: 1000 + i, build: oldBuild }]),
  );
  const drained: Array<{ id: string; pid: number }> = [];
  const findings: FindingRow[] = [];
  const incidents: Array<{ key: string; owner: string; detail: string; resolved?: boolean; antigen?: string }> = [];
  const marks: Record<string, Record<string, string>> = {};
  let ladder: Record<string, import('./judge.js').LadderState> = {};
  let nextPid = 2000;

  const ports: OuterPorts = {
    now: () => now,
    spec: id => specs.get(id) ?? null,
    fact: () => ({ atMs: now.getTime(), why: 'ok' }),
    heartbeat: id => {
      const p = procs.get(id);
      return p ? {
        schema: 'homeostasis.heartbeat/1', agent: id, at: now.toISOString(), pid: p.pid, seq: 1, startedAt: now.toISOString(),
        build: p.build, status: 'ok', duties: [], vitals: [], healed: { action: null, line: null, at: null }, restarts: 0, restartsExhausted: false,
      } : null;
    },
    currentBuild: () => curBuild,
    innerPid: id => procs.get(id)?.pid ?? null,
    isInner: (id, pid) => procs.get(id)?.pid === pid,
    drainInner: (id, pid) => { drained.push({ id, pid }); procs.delete(id); return true; },
    kill: () => false,
    spawnInner: id => { const pid = nextPid++; procs.set(id, { pid, build: curBuild }); return { ok: true, line: `pid ${pid}` }; },
    reportIncident: row => incidents.push(row),
    door: () => ({ ok: true, line: 'ok' }),
    readLadder: () => ladder,
    writeLadder: s => { ladder = s; },
    acquire: (_k, _h, _t) => ({ ok: true, gen: 1, renewed: false }),
    renew: (_k, _h, g, _t) => ({ ok: true, gen: g, renewed: true }),
    release: () => true,
    playbook: () => ({ playbook: 'noop', usedDefault: false, hosts: [], trail: [], cards: 0, done: true, failed: [] }),
    card: () => false,
    digest: () => {},
    record: () => {},
    facts: () => {},
    outerBeat: () => {},
    peerBeat: () => now.toISOString(),
    address: id => specs.get(id)?.address ?? id.toUpperCase(),
    triggerRegistered: () => true,
    readMarks: as => marks[as] ?? {},
    writeMarks: (as, m) => { marks[as] = { ...m }; },
    finding: row => findings.push(row),
    seatPulse: () => now.toISOString(),
  };

  const pass1 = outerPass('OP', ['guardian', 'run-doctor', 'train-manager'], policy, ports);
  expect(pass1.inner).toHaveLength(3);
  expect(drained).toEqual([
    { id: 'guardian', pid: 1000 },
    { id: 'run-doctor', pid: 1001 },
    { id: 'train-manager', pid: 1002 },
  ]);
  expect([...procs.values()].map(p => p.build)).toEqual([curBuild, curBuild, curBuild]);
  expect(findings.filter(f => f.kind === 'sidecar-stale-install' && f.event === 'open')).toHaveLength(3);
  expect(incidents.filter(i => !i.resolved && i.antigen === 'loops.sidecar-stale-install')).toHaveLength(3);

  // Second pass sees current build -> heals findings/incidents and performs 0 respawns.
  const pass2 = outerPass('OP', ['guardian', 'run-doctor', 'train-manager'], policy, ports);
  expect(pass2.inner).toEqual([]);
  expect(findings.filter(f => f.kind === 'sidecar-stale-install' && f.event === 'healed')).toHaveLength(3);
  expect(incidents.filter(i => i.resolved === true)).toHaveLength(3);
});

test('currentElnBin prefers <prefix>/current over an old version dir when installed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'homeo-cur-bin-'));
  try {
    const oldRoot = join(dir, 'versions', '0.4.8-dev.0-aaaa', 'node_modules', 'elanous');
    const newRoot = join(dir, 'versions', '0.4.11-dev.0-bbbb', 'node_modules', 'elanous');
    mkdirSync(join(oldRoot, 'bin'), { recursive: true });
    mkdirSync(join(newRoot, 'bin'), { recursive: true });
    writeFileSync(join(oldRoot, 'bin', 'elanous.mjs'), '// old\n');
    writeFileSync(join(newRoot, 'bin', 'elanous.mjs'), '// new\n');
    symlinkSync(join('versions', '0.4.11-dev.0-bbbb'), join(dir, 'current'));
    expect(currentElnBin(oldRoot)).toBe(join(realpathSync(dir), 'current', 'node_modules', 'elanous', 'bin', 'elanous.mjs'));

    unlinkSync(join(dir, 'current'));
    expect(currentElnBin(oldRoot)).toBe(join(oldRoot, 'bin', 'elanous.mjs'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a sidecar started inside a test run ends with that run; one of a real computer never does', async () => {
  const env = { NODE_ENV: 'test', ELANOUS_TEST_USER_HOME_PID: '4242' };
  expect(testRunOver(env, () => true)).toBe(false);
  expect(testRunOver(env, () => false)).toBe(true);
  expect(testRunOver({ ...env, NODE_ENV: 'production' }, () => false)).toBe(false);
  expect(testRunOver({ ELANOUS_TEST_USER_HOME_PID: '4242' }, () => false)).toBe(false);
  expect(testRunOver({ NODE_ENV: 'test' }, () => false)).toBe(false); // nobody named: unknown is not «over»
  const { spec } = loadAgentHomeostasis('guardian');
  const { ports, heartbeats } = makePorts({ pid: 9003, build: 'b', now: () => new Date('2026-12-27T00:00:00.000Z') });
  let alive = true;
  const samples = await runInner(spec!, ports, { stop: () => testRunOver(env, () => alive), sleep: async () => { alive = heartbeats.length < 2; } });
  expect(samples).toBe(2);
});

test('a sidecar started by a scene stays while the launcher of the scene lives and ends when it is gone', () => {
  for (const env of [{ ELANOUS_SIM_WORLD_PARENT_PID: '4243' }, { ELANOUS_SIM_WORLD_PARENT_PID: '4243', NODE_ENV: 'test' }]) {
    expect(testRunOver(env, pid => pid === 4243)).toBe(false);
    expect(testRunOver(env, pid => pid !== 4243)).toBe(true);
  }
  for (const value of ['', '0', '1', 'x']) expect(testRunOver({ ELANOUS_SIM_WORLD_PARENT_PID: value }, () => false)).toBe(false);
});

test.each([{ NODE_ENV: 'test', name: 'ELANOUS_TEST_USER_HOME_PID' }, { NODE_ENV: '', name: 'ELANOUS_SIM_WORLD_PARENT_PID' }])('the real command ends by itself after $name is gone', async ({ NODE_ENV, name }) => {
  const root = mkdtempSync(join(tmpdir(), 'sidecar-ends-'));
  try {
    const gone = Bun.spawn([process.execPath, '-e', ''], { stdout: 'ignore', stderr: 'ignore' }); await gone.exited;
    const done = await simCli(['loop', 'homeostasis', 'inner', 'guardian'], { mode: 'spawn', stateRoot: root, allowPaths: [['loop', 'homeostasis', 'inner']],
      timeoutMs: 40_000, env: { NODE_ENV, [name]: String(gone.pid) } }); // 출처: 12-27 start of the command ≤ 6 s on a busy server
    expect(done.exitCode).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 50_000);
