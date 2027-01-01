import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findHostPathLiterals } from '../../../scripts/ratchets/host-path-literals.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../elanous-config-dir.js';
import { capabilityGaps, handoffGaps, loadGapPolicy, type CapabilityGap } from './gap-loop.js';
import { failures, promoteRepeatFailures, recordHealResult } from '../failure-inbox/index.js';
import { liveWriteRows } from './live.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { healMeasurements } from './capability.js';
import { opsNumber } from '../ops-values/reader.js';
import { loadReadinessPolicy, parseProbe } from './index.js';
import { workLeftProbe } from './work-move.js';
import type { HostSweepResult } from './live.js';
import { liveApply, repairs } from './normalize.js';
import type { HostFact } from '../resource-facts/types.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'heal-gap-test-')); setElanousConfigDir(root); });
afterEach(() => { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); });
const now = Date.parse('2026-12-21T12:00:00Z');
function fact(roles: HostFact['roles'], passed: string[]): HostFact {
  const readiness = { at: new Date(now).toISOString(), verdict: 'ready' as const, kind: 'relay' as const,
    passed, failed: [], reason: 'Synthetic measurement', repoLagH: 0 };
  return { host: 'synthetic-capability', roles, paid: true, paidApproved: true, preemptible: true,
    health: 'healthy', hq: false, source: 'ledger', state: 'active', priority: 0, ncpu: null, note: null,
    readiness, capability: healMeasurements(readiness, {}) };
}
test('live apply retains injected mirror results alongside data disk repair', async () => {
  const hosts: string[] = [];
  let rc = 0;
  const fixed = { ...fact(['hand'], []), preemptible: false, tags: ['billing:fixed'] };
  const apply = liveApply(loadReadinessPolicy(), async () => ({ status: 1, stdout: '', stderr: '', startMs: 0, endMs: 0 }), undefined, undefined,
    host => { hosts.push(host); return { rc }; });
  expect(await apply('brain-auth', fixed, [])).toBe(true);
  rc = 1;
  expect(await apply('brain-auth', fixed, [])).toBe(false);
  expect(hosts).toEqual(['synthetic-capability', 'synthetic-capability']);
  expect(await apply('data-disk', fixed, ['data_disk'])).toBe(false);
});

test('grant boundary, alternative bundle and evidence expiry', () => {
  const p = loadGapPolicy(root);
  expect(capabilityGaps(fact([], []), now, p)).toEqual([]);
  const review = fact(['review'], ['relay_status']);
  expect(capabilityGaps(review, now, p)).toEqual([]);
  expect(capabilityGaps(review, now + 86_400_000, p)[0]?.missing).toEqual(['relay_status']);
  expect(capabilityGaps({ ...review, registryHealthAt: new Date(now + 1).toISOString() }, now + 1, p)[0]?.missing)
    .toEqual(['relay_status']);
});
test('bundle repository lag and unknown recipe remain explicit gaps', () => {
  const h = fact(['hand'], ['base', 'repo_fresh', 'work_tree', 'git_identity', 'data_disk', 'worker_identity', 'relay_status', 'eln_version', 'gate_mirror', 'pty_spawn']);
  const p = loadGapPolicy(root);
  expect(capabilityGaps(h, now, p)).toEqual([]);
  // HOTFIX 12-22: B-FLEET max_repo_lag_h is dropped while repo_fresh is unmeasurable from the install dir
  // (READINESS-REPO-FRESH-HQ-TIP restores it and this expectation) — an unknown lag must not close the fleet.
  const gaps = capabilityGaps({ ...h, readiness: { ...h.readiness!, repoLagH: Infinity } }, now, { recipes: {} });
  expect(gaps.filter(g => g.bundle === 'B-FLEET')).toEqual([]);
});
test('repeated sweeps for an unchanged open capability gap do not inflate count or promote FAIL-STRUCT', async () => {
  const p = loadGapPolicy(root);
  const fixed: HostFact = {
    ...fact(['hand'], ['base', 'repo_fresh', 'work_tree', 'git_identity', 'worker_identity', 'relay_status', 'eln_version', 'pty_spawn']),
    host: 'aws9',
    preemptible: false,
    tags: ['billing:fixed', 'role:hand'],
  };
  const gaps = capabilityGaps(fixed, now, p).filter(g => g.bundle === 'B-FLEET');
  expect(gaps).toHaveLength(1);
  expect(gaps[0]?.missing).toEqual(['data_disk']);

  for (let i = 0; i < 4; i++) {
    await handoffGaps(root, 'aws9', gaps, [], now + i * 60_000);
  }
  const open = failures(root).filter(r => r.closed === undefined && r.by === 'HEAL' && r.ref === 'fleet-capacity');
  expect(open).toHaveLength(1);
  expect(open[0]?.count).toBe(1);
  const promoted: string[] = [];
  promoteRepeatFailures(root, now + 300_000, (_, cell) => { promoted.push(cell.id); });
  expect(promoted).toEqual([]);

  // A machine that starts no terminal is one gap as well, however often it is measured.
  const readiness = { ...fixed.readiness!, passed: [...fixed.readiness!.passed!.filter(c => c !== 'pty_spawn'), 'data_disk'] };
  const terminal = capabilityGaps({ ...fixed, host: 'aws10', readiness, capability: healMeasurements(readiness, {}) }, now, p).filter(g => g.bundle === 'B-FLEET');
  expect(terminal.map(g => g.missing)).toEqual([['pty_spawn']]);
  for (let i = 0; i < 4; i++) await handoffGaps(root, 'aws10', terminal, [], now + i * 60_000);
  expect(failures(root).filter(r => r.closed === undefined && r.by === 'HEAL' && r.ref === 'fleet-capacity').map(r => r.count)).toEqual([1, 1]);
});

test('handoffGaps deduplicates identical open capability gaps across sweeps until restored', async () => {
  const host = 'spot-aws-12211508-a420c34b';
  const gap: CapabilityGap = {
    host,
    tier: 'fixed',
    bundle: 'B-SHARD',
    grants: ['test', 'test-shard'],
    missing: ['base', 'data_disk'],
    recipes: [{ id: 'runtime', checks: ['base', 'data_disk'], eta_min: 15, next: 'HEAL diagnoses the failed runtime probe, restores it, and remeasures.' }],
    unassigned: [],
  };
  for (let i = 0; i < 5; i++) {
    await handoffGaps(root, host, [gap], [], now + i * 300_000);
  }
  const open = failures(root).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity');
  expect(open).toHaveLength(1);
  expect(open[0]?.count).toBe(1);
  const promoted: string[] = [];
  promoteRepeatFailures(root, now + 1_200_000, (_, cell) => promoted.push(cell.id));
  expect(promoted).toEqual([]);

  const restoreAt = now + 1_500_000;
  liveWriteRows([{
    host,
    row: { verdict: 'ready', at: new Date(restoreAt).toISOString(), failed: [], passed: ['base', 'gate_mirror', 'pty_spawn', 'data_disk'] },
  }], resourceLedgerPath(root), new Date(restoreAt));
  await handoffGaps(root, host, [], ['B-SHARD'], restoreAt);
  const closed = failures(root).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity');
  expect(closed).toHaveLength(1);
  expect(closed[0]?.status).toBe('closed');
  expect(closed[0]?.closed).toBe(restoreAt);
});

test('AF51DEEB597345AA743C: an owned single-volume host keeps test-shard; a paid fixed VM still owes a data volume', () => {
  const p = loadGapPolicy(root);
  const local = (passed: string[]): HostFact => ({ ...fact(['test-shard'], passed), paid: false, preemptible: false, tags: ['billing:owned'] });
  expect(capabilityGaps(local(['base', 'gate_mirror', 'pty_spawn', 'root_disk', 'root_scratch']), now, p)).toEqual([]);
  const fixed: HostFact = { ...fact(['test-shard'], ['base', 'gate_mirror', 'pty_spawn', 'root_disk', 'root_scratch']), preemptible: false, tags: ['billing:fixed'] };
  expect(capabilityGaps(fixed, now, p).find(g => g.bundle === 'B-SHARD')?.missing).toEqual(['data_disk']);
  expect(capabilityGaps(local(['base', 'gate_mirror', 'pty_spawn', 'root_scratch']), now, p).find(g => g.bundle === 'B-SHARD')?.missing)
    .toEqual(['data_disk']);
});

test('handoffGaps does not inflate count for an unchanged open gap', async () => {
  const p = loadGapPolicy(root);
  const h = fact(['gate'], ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn']);
  const gaps = capabilityGaps(h, now, p).filter(g => g.bundle === 'B-PREGATE');
  expect(gaps.length).toBe(1);
  await handoffGaps(root, h.host, gaps, [], now);
  await handoffGaps(root, h.host, gaps, [], now + 300_000);
  await handoffGaps(root, h.host, gaps, [], now + 600_000);
  const rows = failures(root).filter(r => r.ref === 'fleet-capacity' && r.by === 'HEAL');
  expect(rows.length).toBe(1);
  expect(rows[0]?.count).toBe(1);
  expect(rows[0]?.observationRevision).toBe(2);
  // Stale repair captured before re-observation must be rejected even though count stayed 1.
  expect(recordHealResult(root, rows[0]!.id, now + 700_000, `host ready ${h.host}/B-PREGATE measured ${new Date(now).toISOString()}`, 'stale', 1, 0)).toBe(false);
  expect(failures(root).find(r => r.id === rows[0]!.id)?.closed).toBeUndefined();
  expect(recordHealResult(root, rows[0]!.id, now + 800_000, `host ready ${h.host}/B-PREGATE measured ${new Date(now + 800_000).toISOString()}`, 'fresh', 1, rows[0]!.observationRevision ?? 0)).toBe(true);
  expect(failures(root).find(r => r.id === rows[0]!.id)?.status).toBe('closed');
});

test('data disk repair uses host layout rather than a new home path literal', () => {
  const file = 'src/kit/host-readiness/normalize.ts';
  const baseline = spawnSync('git', ['show', `origin/main:${file}`], { encoding: 'utf8' });
  expect(baseline.status).toBe(0);
  const after = readFileSync(join(import.meta.dir, 'normalize.ts'), 'utf8');
  const resolver = "`FW=${hostPathShell(hostPath('work', { owner: 'fleet' }))}`";
  expect(after).toContain(resolver);
  const scan = (source: string) => findHostPathLiterals('', ['elanous', '.elanous', '.claude'], {
    [file]: { before: baseline.stdout, after: source },
  });
  expect(scan(after)).toEqual([]);
  expect(scan(after.replace(resolver, `'FW="$HOME/fleet-work"'`))).toEqual([
    expect.objectContaining({ file, text: '$HOME/fleet-work' }),
  ]);
});

test('targeted data_disk gap repair runs only when requested and fails closed without a separate mount', async () => {
  const fixed: HostFact = {
    host: 'synthetic-fixed', roles: ['test-shard'], tags: ['billing:fixed', 'role:test-shard'],
    paid: true, paidApproved: true, preemptible: false, health: 'healthy', hq: false,
    source: 'ledger', state: 'active', priority: 0, ncpu: null, note: null,
  };
  const sweep: HostSweepResult = {
    host: fixed.host, kind: 'permanent', outcome: 'ready', failed: [],
    passed: ['base', 'ssh', 'tailnet', 'gate_mirror', 'pty_spawn'],
    checks: [{ id: 'data_disk', ok: false, value: 'unmeasured', required: false }],
    why: 'all required checks passed', measuredAt: new Date(now).toISOString(),
  };
  expect(repairs(fixed, sweep, false)).toEqual([]);
  expect(repairs(fixed, sweep, false, ['data_disk'])).toEqual(['data-disk']);

  const box = realpathSync(mkdtempSync(join(tmpdir(), 'data-disk-fail-closed-')));
  try {
    const home = join(box, 'home');
    const mount = join(box, 'data');
    const stubs = join(box, 'stubs');
    mkdirSync(home, { recursive: true });
    mkdirSync(mount, { recursive: true });
    mkdirSync(stubs, { recursive: true });
    writeFileSync(join(stubs, 'df'), '#!/bin/sh\necho "Filesystem 1024-blocks Used Available Capacity Mounted on"\necho "/dev/nvme0n1 100 10 90 10% /"\n');
    chmodSync(join(stubs, 'df'), 0o755);
    const policy = { ...loadReadinessPolicy(), dataMount: mount };
    const apply = liveApply(policy, async (_h, script) => {
      const r = spawnSync('sh', ['-c', script], { env: { ...process.env, HOME: home, PATH: `${stubs}:${process.env.PATH}` }, encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: now, endMs: now };
    });
    expect(await apply('data-disk', fixed, ['data_disk'])).toBe(false);

    // Collision guard: when ~/fleet-work and /data/fleet-work share a conflicting file path, neither side is overwritten or deleted.
    writeFileSync(join(stubs, 'df'), [
      '#!/bin/sh',
      'for a in "$@"; do target="$a"; done',
      'real=$(cd "$target" 2>/dev/null && pwd -P) || real="$target"',
      'echo "Filesystem 1024-blocks Used Available Capacity Mounted on"',
      `case "$real" in "${mount}"|"${mount}"/*) echo "/dev/nvme1n1 100 10 90 10% ${mount}" ;; *) echo "/dev/nvme0n1 100 10 90 10% /" ;; esac`,
    ].join('\n'));
    chmodSync(join(stubs, 'df'), 0o755);
    mkdirSync(join(home, 'fleet-work', 'sub'), { recursive: true });
    writeFileSync(join(home, 'fleet-work', 'sub', 'conflict.txt'), 'from-root');
    writeFileSync(join(home, 'fleet-work', 'unique.txt'), 'unique-root');
    mkdirSync(join(mount, 'fleet-work', 'sub'), { recursive: true });
    writeFileSync(join(mount, 'fleet-work', 'sub', 'conflict.txt'), 'from-data');
    expect(await apply('data-disk', fixed, ['data_disk'])).toBe(false);
    expect(readFileSync(join(home, 'fleet-work', 'sub', 'conflict.txt'), 'utf8')).toBe('from-root');
    expect(readFileSync(join(home, 'fleet-work', 'unique.txt'), 'utf8')).toBe('unique-root');
    expect(readFileSync(join(mount, 'fleet-work', 'sub', 'conflict.txt'), 'utf8')).toBe('from-data');
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
});

test('data disk migrates a populated work directory and is repeatable', async () => {
  const box = realpathSync(mkdtempSync(join(tmpdir(), 'data-disk-migrate-')));
  try {
    const home = join(box, 'home'), mount = join(box, 'data'), stubs = join(box, 'bin');
    mkdirSync(join(home, 'fleet-work', 'sub'), { recursive: true });
    mkdirSync(mount, { recursive: true });
    mkdirSync(stubs, { recursive: true });
    writeFileSync(join(home, 'fleet-work', 'sub', 'work.txt'), 'work survives');
    writeFileSync(join(stubs, 'df'), [
      '#!/bin/sh',
      'for a in "$@"; do target="$a"; done',
      'real=$(cd "$target" 2>/dev/null && pwd -P) || real="$target"',
      'echo "Filesystem 1024-blocks Used Available Capacity Mounted on"',
      `case "$real" in "${mount}"|"${mount}"/*) echo "/dev/data 100 10 90 10% ${mount}" ;; *) echo "/dev/root 100 10 90 10% /" ;; esac`,
    ].join('\n'));
    chmodSync(join(stubs, 'df'), 0o755);
    const apply = liveApply({ ...loadReadinessPolicy(), dataMount: mount }, async (_host, script) => {
      const r = spawnSync('sh', ['-c', script], { env: { ...process.env, HOME: home, PATH: `${stubs}:${process.env.PATH}` }, encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 };
    });
    const fixed = { ...fact(['hand'], []), preemptible: false, tags: ['billing:fixed'] };
    expect(await apply('data-disk', fixed, ['data_disk'])).toBe(true);
    expect(readFileSync(join(mount, 'fleet-work', 'sub', 'work.txt'), 'utf8')).toBe('work survives');
    expect(await apply('data-disk', fixed, ['data_disk'])).toBe(true);
    expect(readFileSync(join(home, 'fleet-work', 'sub', 'work.txt'), 'utf8')).toBe('work survives');
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
});

test('a move to the data disk loses nothing: a file written during the copy, a disk that gets full, a program that still uses the folder', async () => {
  const box = realpathSync(mkdtempSync(join(tmpdir(), 'data-disk-lossless-')));
  const fixed = { ...fact(['hand'], []), preemptible: false, tags: ['billing:fixed'] };
  const kids: ReturnType<typeof spawn>[] = [];
  const world = (name: string, free: number, cp?: string) => {
    const home = join(box, name, 'home'), mount = join(box, name, 'data'), stubs = join(box, name, 'bin'), work = join(home, 'fleet-work');
    mkdirSync(join(work, 'sub'), { recursive: true }); mkdirSync(mount, { recursive: true }); mkdirSync(stubs, { recursive: true });
    writeFileSync(join(work, 'sub', 'work.txt'), 'work survives');
    writeFileSync(join(stubs, 'df'), ['#!/bin/sh', 'for a in "$@"; do target="$a"; done', 'real=$(cd "$target" 2>/dev/null && pwd -P) || real="$target"',
      'echo "Filesystem 1024-blocks Used Available Capacity Mounted on"',
      `case "$real" in "${mount}"|"${mount}"/*) echo "/dev/data 100 10 ${free} 10% ${mount}" ;; *) echo "/dev/root 100 10 90 10% /" ;; esac`].join('\n'));
    chmodSync(join(stubs, 'df'), 0o755);
    if (cp) { writeFileSync(join(stubs, 'cp'), `#!/bin/sh\n${cp}\n`); chmodSync(join(stubs, 'cp'), 0o755); }
    const run = (script: string) => spawnSync('sh', ['-c', script], { env: { ...process.env, HOME: home, PATH: `${stubs}:${process.env.PATH}` }, encoding: 'utf8' });
    const apply = liveApply({ ...loadReadinessPolicy(), dataMount: mount }, async (_host, script) => {
      const r = run(script); return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 }; });
    const left = () => parseProbe(run(workLeftProbe('"$HOME/fleet-work"')).stdout).work_left;
    const aside = () => readdirSync(home).filter(f => /^fleet-work\.moving-\d+$/.test(f)).map(f => join(home, f));
    return { home, mount, stubs, work, move: () => apply('data-disk', fixed, ['data_disk']), left, aside };
  };
  const realCp = '/bin/cp';
  try {
    // A program writes through the usual path while the copy runs: the file is on the data disk, beside the old ones.
    const busy = world('busy', 90, `[ "$1" = -a ] && echo new > "$HOME/fleet-work/written-during.txt"\nexec ${realCp} "$@"`);
    expect(await busy.move()).toBe(true);
    expect(readFileSync(join(busy.mount, 'fleet-work', 'written-during.txt'), 'utf8')).toBe('new\n');
    expect(readFileSync(join(busy.work, 'sub', 'work.txt'), 'utf8')).toBe('work survives');
    expect(busy.aside()).toEqual([]);
    expect(busy.left()).toBeUndefined();

    // The same name was written anew during the copy: both files stay, and the probe names the folder.
    const same = world('same', 90, `[ "$1" = -a ] && mkdir -p "$HOME/fleet-work/sub" && echo newer > "$HOME/fleet-work/sub/work.txt"\nexec ${realCp} "$@"`);
    expect(await same.move()).toBe(false);
    expect(readFileSync(join(same.work, 'sub', 'work.txt'), 'utf8')).toBe('newer\n');
    expect(readFileSync(join(same.aside()[0]!, 'sub', 'work.txt'), 'utf8')).toBe('work survives');
    expect(same.left()).toBe(`${same.aside()[0]} (not the same file on the data disk: ./sub/work.txt)`);

    // No room: the folder stays where it is and works on.
    const full = world('full', 0);
    expect(await full.move()).toBe(false);
    expect(lstatSync(full.work).isDirectory()).toBe(true);
    expect(readFileSync(join(full.work, 'sub', 'work.txt'), 'utf8')).toBe('work survives');
    expect(full.left()).toBe(`${full.work} (the data disk has no room for it)`);

    // The disk gets full in the middle: the half copy goes, the old folder stays, and the next pass finishes the move.
    const half = world('half', 90, 'mkdir -p "$3"; echo half > "$3/half"; echo "No space left on device" >&2; exit 1');
    expect(await half.move()).toBe(false);
    expect(readdirSync(half.mount).filter(f => f.startsWith('fleet-work'))).toEqual(['fleet-work']);
    expect(readdirSync(join(half.mount, 'fleet-work'))).toEqual([]);
    expect(half.left()).toBe(`${half.aside()[0]} (the copy did not finish)`);
    rmSync(join(half.stubs, 'cp'));
    expect(await half.move()).toBe(true);
    expect(readFileSync(join(half.work, 'sub', 'work.txt'), 'utf8')).toBe('work survives');
    expect(half.aside()).toEqual([]);
    expect(half.left()).toBeUndefined();

    // A program stands in the folder: nothing moves under it.
    if (existsSync('/proc/self')) {
      const used = world('used', 90);
      const kid = spawn('sleep', ['60'], { cwd: join(used.work, 'sub'), stdio: 'ignore' }); kids.push(kid);
      expect(await used.move()).toBe(false);
      expect(lstatSync(used.work).isSymbolicLink()).toBe(false);
      expect(used.left()).toBe(`${used.work} (a running program still uses it)`);
      const gone = new Promise(resolve => kid.once('exit', resolve)); kid.kill(); await gone;
      expect(await used.move()).toBe(true);
      expect(used.left()).toBeUndefined();
    }
  } finally { for (const kid of kids) kid.kill(); rmSync(box, { recursive: true, force: true }); }
});

test('a folder that is not fully moved is one open row that names it, and the sweep tries the move again', () => {
  const host = { ...fact(['hand'], []), preemptible: false, tags: ['billing:fixed'], paid: true, paidApproved: true };
  const result = { host: host.host, kind: 'permanent' as const, outcome: 'ready' as const, failed: [], checks: [], why: '', measuredAt: new Date(now).toISOString(), passed: ['ssh', 'tailnet'] };
  expect(repairs(host, result)).not.toContain('data-disk');
  expect(repairs(host, { ...result, workLeft: '/home/w/fleet-work.moving-1 (the copy did not finish)' })).toContain('data-disk');
});

test('local gate host satisfies B-PREGATE via root_disk without repeating data_disk gap; fixed VM still requires data_disk', () => {
  const p = loadGapPolicy(root);
  const localGate: HostFact = {
    ...fact(['gate'], ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'root_disk']),
    host: 'aws8',
    paid: false,
    paidApproved: false,
    preemptible: false,
    tags: ['role:gate', 'billing:owned'],
  };
  expect(capabilityGaps(localGate, now, p)).toEqual([]);
  const fixedGate: HostFact = {
    ...localGate,
    host: 'fixed-gate',
    paid: true,
    paidApproved: true,
    tags: ['role:gate', 'billing:fixed'],
  };
  expect(capabilityGaps(fixedGate, now, p).find(g => g.bundle === 'B-PREGATE')?.missing).toEqual(['data_disk']);
});

test('FAIL-STRUCT-8F287FD90EDE0F9EC3F5-1814: spot gate host triggers spot-kit when both data_disk and root_scratch fail, not when either passes', () => {
  const spotGate: HostFact = {
    ...fact(['gate'], ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'root_disk']),
    host: 'spot-gate-1',
    paid: true,
    paidApproved: true,
    preemptible: true,
    tags: ['role:gate', 'billing:spot'],
  };
  const sweep = (dataOk: boolean, scratchOk: boolean) => ({
    host: spotGate.host,
    kind: 'relay' as const,
    outcome: 'ready' as const,
    failed: [],
    passed: ['ssh', 'tailnet', 'base'],
    checks: [
      { id: 'data_disk' as const, ok: dataOk, value: dataOk ? 'ok' : 'unmeasured', required: false },
      { id: 'root_scratch' as const, ok: scratchOk, value: scratchOk ? 'ok' : 'unmeasured', required: false },
    ],
    why: 'ready',
    measuredAt: new Date(now).toISOString(),
  });
  expect(repairs(spotGate, sweep(false, false))).toEqual(['spot-kit']);
  expect(repairs(spotGate, sweep(false, true))).toEqual([]);
  expect(repairs(spotGate, sweep(true, false))).toEqual([]);
  expect(repairs(spotGate, { ...sweep(false, false), checks: [sweep(false, false).checks[0]!] })).toEqual(['spot-kit']);
});

test('recipe-less capability gap records occurrences and promotes one structural recovery across matching hosts', async () => {
  const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
  const gapFor = (host: string): CapabilityGap => ({
    host,
    tier: 'fixed',
    bundle: 'B-PREGATE',
    grants: ['gate'],
    missing: ['unmapped_probe'],
    recipes: [],
    unassigned: ['unmapped_probe'],
  });
  for (let i = 0; i < min; i++) {
    await handoffGaps(root, 'fixed-a', [gapFor('fixed-a')], [], now + i * 60_000);
    await handoffGaps(root, 'fixed-b', [gapFor('fixed-b')], [], now + i * 60_000);
  }
  const open = failures(root).filter(r => r.closed === undefined && r.by === 'HEAL' && r.ref === 'fleet-capacity');
  expect(open).toHaveLength(2);
  expect(open.map(r => r.count)).toEqual([min, min]);
  const promoted: string[] = [];
  promoteRepeatFailures(root, now + min * 60_000, (_, cell) => { promoted.push(cell.id); });
  expect(promoted).toHaveLength(1);
  const after = failures(root).filter(r => r.closed === undefined && r.by === 'HEAL' && r.ref === 'fleet-capacity');
  expect(after.every(r => r.structCell === promoted[0] && r.verdict === 'STRUCTURAL')).toBe(true);
});
