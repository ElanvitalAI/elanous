// JOB-OVERRUN-REAPER — the pure judge, the policy ⊕ caps over the real YAML, and one REAL process group ended exactly
// (TERM → grace → KILL → LEFT=0) next to a bystander group that is never touched.
import { afterEach, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { listProcs, readLocalRegistry, type Proc, type Registration } from '../reap/index.js';
import { groupKillScript, isHqWideSearch, parseKillOutput, parseOverrunPolicy, planOverruns, planSearchWatches, singlePidKillScript, strikeVerdicts, type LedgerRow, type OverrunFinding } from './index.js';
import { liveCapResolver, liveKill, loadOverrunPolicy, OVERRUN_POLICY_FILE, readLedger, registerJob } from './live.js';
import { runOverrunNode } from './node.js';

const roots: string[] = [];
const pids: number[] = [];
afterEach(() => {
  for (const pid of pids.splice(0)) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
const ONE_MINUTE_MS = 60_000;
const policy = loadOverrunPolicy();

test('policy: factor default inside the ledger knob range · below 1 refused', () => {
  // 출처: docs/goals/JOB-OVERRUN-REAPER.contract.yaml (cap × factor · knob range [1,3] · job-kinds kinds)
  expect(policy.factorDefault).toBeGreaterThanOrEqual(1);
  const text = readFileSync(OVERRUN_POLICY_FILE, 'utf8');
  expect(() => parseOverrunPolicy(text.replace('factor_default: 1.5', 'factor_default: 0.8'))).toThrow();
  // 출처: docs/goals/JOB-OVERRUN-REAPER.contract.yaml (cap × factor · knob range [1,3] · job-kinds kinds)
  expect(() => parseOverrunPolicy(text, { min: 2, max: 3 })).toThrow(/outside knob range/u);
});

test('caps: every job-kinds kind and every policy kind resolves from its own policy · unknown = null (red)', () => {
  const caps = liveCapResolver(policy);
  const desk = Object.keys((parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8')) as { kinds: Record<string, unknown> }).kinds);
  // 출처: docs/goals/JOB-OVERRUN-REAPER.contract.yaml (cap × factor · knob range [1,3] · job-kinds kinds)
  expect(desk.length).toBeGreaterThanOrEqual(10);
  // 출처: docs/goals/JOB-OVERRUN-REAPER.contract.yaml (cap × factor · knob range [1,3] · job-kinds kinds)
  for (const k of [...desk, ...policy.kinds.keys()]) expect(caps(k)).toBeGreaterThan(0);
  expect(caps('sim-runner')).toBe(15);
  expect(caps('self-gate')).toBe(105);
  expect(caps('no-such-kind')).toBeNull();
});

const reg = (kind: string, pid: number, ageMin: number, cmd: string, now: number, extra: Partial<Registration> = {}): Registration =>
  ({ host: 'h', pid, pgid: pid, cmd, at: new Date(now - ageMin * ONE_MINUTE_MS).toISOString(), ttlMs: 0, by: 't', kind, job: `${kind}-${pid}`, ...extra });
const proc = (pid: number, pgid: number, ageMin: number, command: string): Proc => ({ pid, ppid: 1, pgid, ageMs: ageMin * ONE_MINUTE_MS, cpu: 1, command });

test('judge: overrun at cap × factor · reused pid · finished · no-cap · non-leader = single pid · unreachable', () => {
  const now = Date.parse('2026-12-17T03:00:00Z');
  const caps = (k: string) => (k === 'a' ? 10 : null);
  const f = planOverruns([
    { host: 'h', reachable: true, registry: [
      reg('a', 100, 16, 'run a', now), reg('a', 200, 14, 'run a', now), reg('a', 300, 30, 'run a', now),
      reg('a', 400, 30, 'run a', now), reg('z', 500, 5, 'run z', now), reg('a', 600, 20, 'run a', now, { pgid: -1 }),
      { host: 'h', pid: 700, pgid: 700, cmd: 'test universe', at: new Date(now - 300 * ONE_MINUTE_MS).toISOString(), ttlMs: 1, by: 't' },
    ], procs: [
      proc(100, 100, 16, 'run a'), proc(101, 100, 15, 'run a child'), proc(200, 200, 14, 'run a'),
      proc(400, 400, 1, 'run a'),                     // same command, born after the row → reused
      proc(500, 500, 5, 'run z'), proc(600, 1, 20, 'run a'), proc(700, 700, 300, 'test universe'),
    ] },
    { host: 'down', reachable: false, why: 'ssh' },
  ], caps, () => 1.5, policy, now);
  const by = (pid: number) => f.find((x) => 'pid' in x && x.pid === pid);
  expect(f.find((x) => x.verdict === 'orphaned')).toBeUndefined();
  expect(by(100)).toMatchObject({ verdict: 'overrun', members: [100, 101], group: true, limitMin: 15 });
  expect(by(200)?.verdict).toBe('running');
  expect(by(300)).toBeUndefined();                  // finished
  expect(by(400)?.verdict).toBe('pid-reused');
  expect(by(500)?.verdict).toBe('no-cap');
  expect(by(600)).toMatchObject({ verdict: 'ungrouped' });   // past its limit but not a group leader → reported, never planned
  expect(by(700)).toBeUndefined();                  // a test-universe row stays kit/reap's
  expect(f.find((x) => x.verdict === 'unmeasurable')?.host).toBe('down');
});

test('strikes: same cell → BRD · same host → GUARDIAN · mixed → RUN-DOCTOR · judged once per window', () => {
  const now = Date.parse('2026-12-17T03:00:00Z');
  const r = (kind: string, host: string, cell: string | undefined, minAgo: number): LedgerRow =>
    ({ at: new Date(now - minAgo * ONE_MINUTE_MS).toISOString(), host, verdict: 'reaped', kind, job: `${kind}-${minAgo}`, ...(cell ? { cell } : {}), ageMin: 40, limitMin: 30, by: 'GATE-DESK' });
  const rows = [r('k1', 'a', 'C', 50), r('k1', 'b', 'C', 10), r('k2', 'a', undefined, 30), r('k2', 'a', undefined, 5), r('k3', 'a', undefined, 30), r('k3', 'b', undefined, 5), r('k4', 'a', 'C', 500), r('k4', 'a', 'C', 1)];
  const v = strikeVerdicts(rows, [], policy, now);
  expect(Object.fromEntries(v.map((x) => [x.kind, x.route]))).toEqual({ k1: 'BRD', k2: 'GUARDIAN', k3: 'RUN-DOCTOR' });
  expect(v.every((x) => x.owner === 'RUN-DOCTOR')).toBe(true);
  expect(strikeVerdicts(rows, v, policy, now)).toEqual([]);
});

test('kill script: never a pattern — only the registered group or pid', () => {
  const s = groupKillScript({ pid: 123, pgid: 123, group: true, cmd: "it's run", minAgeSec: 0 }, 2, 40);
  expect(s).toContain('kill -TERM -- -123');
  const massKill = new RegExp(['p' + 'kill', 'kill' + 'all', 'xargs kill'].join('|'), 'u');
  expect(s).not.toMatch(massKill);
  // r1c m2: a non-leader job has no exact tree — the script refuses it before any signal
  expect(groupKillScript({ pid: 9, pgid: -1, group: false, cmd: 'x', minAgeSec: 0 }, 2, 40)).toBe('echo "REFUSED not a group leader"');
  expect(s).toContain('REFUSED leader gone');        // r1 m1: no leader = no signal
  expect(s).toContain('-ge 0 ]');
  expect(parseKillOutput('')).toMatchObject({ result: 'kill-failed' });
  expect(parseKillOutput('TERM\nKILL\nLEFT=0')).toMatchObject({ result: 'reaped', kill: true });
});

test('live: a real overrun group is ended exactly (TERM-ignoring member → KILL) · the bystander group lives · a reused pid is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-overrun-live-'));
  roots.push(root);
  const start = (script: string) => {
    const c = spawn('sh', ['-c', script], { detached: true, stdio: 'ignore' });
    pids.push(c.pid!);
    return c.pid!;
  };
  const victimScript = "trap '' TERM; sleep 300 & sleep 300 & wait";
  const victim = start(victimScript);
  const bystander = start('sleep 300 & wait');
  await Bun.sleep(300);
  const t0 = Date.now() - 31 * ONE_MINUTE_MS;  // registered 31 min ago → past sim-scene 20 × 1.5
  expect(registerJob({ kind: 'sim-scene', job: 'victim', pid: victim, pgid: victim, cmd: `sh -c ${victimScript}`, by: 't', root, now: new Date(t0) })).toBe(true);
  expect(registerJob({ kind: 'sim-scene', job: 'bystander', pid: bystander, by: 't', root })).toBe(true);
  const procs = listProcs(hostname().split('.')[0]!.toLowerCase());
  expect(procs).not.toBeNull();
  // the victim's processes are seconds old on the host — age them like its row so the identity check reads «the same process»
  const aged = procs!.map((p) => (p.pgid === victim ? { ...p, ageMs: p.ageMs + 31 * ONE_MINUTE_MS } : p));
  const f = planOverruns([{ host: 'local', reachable: true, procs: aged, registry: readLocalRegistry(root) }], liveCapResolver(policy), () => 1.5, policy, Date.now(), new Set([process.pid]));
  const over = f.filter((x): x is OverrunFinding => x.verdict === 'overrun');
  expect(over.map((x) => x.job)).toEqual(['victim']);
  expect(f.find((x) => 'job' in x && x.job === 'bystander')?.verdict).toBe('running');
  const fast = { ...policy, termGraceSec: 1 };
  // reused pid: same pid, another command → the host script refuses before any signal
  expect(liveKill({ host: 'local', factor: 1.5, local: true }, { ...over[0]!, cmd: 'something else entirely' }, fast).result).toBe('refused');
  // the host's own etime says seconds (the row was back-dated) — the «born before its row» check refuses the planned minAge
  expect(liveKill({ host: 'local', factor: 1.5, local: true }, over[0]!, fast)).toMatchObject({ result: 'refused', why: 'younger than its row' });
  const out = liveKill({ host: 'local', factor: 1.5, local: true }, { ...over[0]!, minAgeSec: 0 }, fast);
  expect(out).toMatchObject({ result: 'reaped', term: true, kill: true, left: 0 });
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  expect(spawnSync('sh', ['-c', `ps -axo pgid=,stat= | awk -v g=${victim} '$1==g && $2 !~ /^Z/' | wc -l`], { encoding: 'utf8' }).stdout.trim()).toBe('0');
  expect(alive(bystander)).toBe(true);
}, 30_000);

test('r1 m1: leader gone while members hold the pgid = orphaned (reported) — never an overrun to signal', () => {
  const now = Date.parse('2026-12-17T03:00:00Z');
  const f = planOverruns([{ host: 'h', reachable: true, registry: [reg('a', 100, 60, 'run a', now)], procs: [proc(101, 100, 59, 'unrelated')] }],
    () => 10, () => 1.5, policy, now);
  expect(f).toEqual([expect.objectContaining({ verdict: 'orphaned', pgid: 100 })]);
});

test('should 1: under bun test a registration without an explicit root writes nothing (kernel · harness · gate tests stay off real registries)', () => {
  const prior = process.env.ELANOUS_JOB_REGISTRY_ROOT;
  delete process.env.ELANOUS_JOB_REGISTRY_ROOT;
  try { expect(registerJob({ kind: 'sim-runner', job: 'x', pid: process.pid, pgid: process.pid, cmd: 'x', by: 't' })).toBe(false); }
  finally { if (prior !== undefined) process.env.ELANOUS_JOB_REGISTRY_ROOT = prior; }
});

test('r1c m2 live: the leader forks on TERM and exits at once — the orphan keeps the pgid, so it is killed and counted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-overrun-fork-'));
  roots.push(root);
  // on TERM the leader forks a sleeper (unique arg 3017) and exits immediately — the child reparents to init but keeps the pgid
  const script = 'trap "sleep 3017 & exit 0" TERM; while :; do sleep 0.2; done';
  const c = spawn('sh', ['-c', script], { detached: true, stdio: 'ignore' });
  const pid = c.pid!;
  pids.push(pid);
  await Bun.sleep(300);
  expect(registerJob({ kind: 'sim-scene', job: 'fork', pid, pgid: pid, cmd: `sh -c ${script}`, by: 't', root })).toBe(true);
  const row = readLocalRegistry(root)[0]!;
  const finding: OverrunFinding = { verdict: 'overrun', host: 'local', job: 'fork', kind: 'sim-scene', pid, pgid: row.pgid, ageMin: 999, capMin: 1, limitMin: 1.5,
    factor: 1.5, group: true, cmd: row.cmd, members: [pid], minAgeSec: 0 };
  const out = liveKill({ host: 'local', factor: 1.5, local: true }, finding, { ...policy, termGraceSec: 1 });
  expect(out).toMatchObject({ result: 'reaped', term: true, kill: true, left: 0 });
  const sleepers = spawnSync('sh', ['-c', `ps -axo stat=,command= | awk '$1 !~ /^Z/ && $2 == "sleep" && $3 == "3017"' | wc -l`], { encoding: 'utf8' }).stdout.trim();
  expect(sleepers).toBe('0');
}, 30_000);

test('r1d m2: a job started inside its caller\'s group re-executes itself as a new group leader — its row reads group (pgid = pid) · exit code passes through', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-overrun-reexec-'));
  roots.push(root);
  const script = join(root, 'job.ts');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(script, `import { reexecAsGroupLeader, registerJob } from ${JSON.stringify(join(import.meta.dir, 'live.ts'))};\n`
    + `const code = await reexecAsGroupLeader();\nif (code !== null) process.exit(code);\n`
    + `registerJob({ kind: 'self-gate', job: 'reexec', by: 't', root: ${JSON.stringify(root)} });\nprocess.exit(7);\n`);
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, ELANOUS_JOB_REGISTRY_ROOT: root } });   // NOT detached
  expect(r.status).toBe(7);
  const rows = readLocalRegistry(root);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.pgid).toBe(rows[0]!.pid);                     // a group leader — the reaper can end its whole tree
  expect(rows[0]!.pid).not.toBe(r.pid);                          // the re-executed child, not the waiting parent
}, 30_000);

test('r1d m2: every registering job kind starts as a group leader (desk runner · harness child · sim runner = detached spawn · self gate = re-exec)', () => {
  const src = (p: string) => readFileSync(join(import.meta.dir, '../..', p), 'utf8');
  expect(src('kit/gate-desk/live.ts')).toMatch(/(?:['"]job['"],\s*['"]run['"][\s\S]{0,600}detached:\s*true|detached:\s*true[\s\S]{0,600}['"]job['"],\s*['"]run['"])/u);
  expect(src('kit/gate-desk/live.ts')).toMatch(/const args = \['job', 'run', job\.key, '--attempt', String\(job\.attempt\)\];[\s\S]{0,200}detached: true[\s\S]{0,200}spawnDeskRunner\(args, options/u);
  expect(src('kit/gate-desk/runner.ts')).toMatch(/export function spawnDeskRunner[\s\S]{0,400}detached: true[\s\S]{0,300}detached: true/u);
  expect(src('harness/harness-queue.ts')).toMatch(/harness-queue-child\.ts'\)[\s\S]{0,400}detached: true/u);
  expect(src('ux-sim/sim-world/kernel.ts')).toMatch(/spawn\(command, \[\.\.\.args, runner[^\]]*\], \{[^}]*detached: true/u);
  expect(src('ux-sim/sim-world/kernel.ts')).toMatch(/spawn\(command, \[\.\.\.args, runner, `--sim-launcher-pid=\$\{process\.pid\}`, \.\.\.configArgs\], \{[^}]*detached: true/u);
  expect(src('index.ts')).toMatch(/reexecAsGroupLeader\(\);\n\s*if \(grouped !== null\) \{ process\.exitCode = grouped; return; \}\n\s*const \{ observeSelfGateTrainMarker/u);
});

test('r1e m: ps unreadable = not proven a leader → re-executes (never stays ungrouped in place)', async () => {
  const { reexecAsGroupLeader } = await import('./live.js');
  // a real group leader whose ps read «fails»: it must still re-exec (the child exits 0 at once)
  const code = await reexecAsGroupLeader({ psRead: () => null, execPath: '/bin/sh', argv: ['-c', 'exit 5'], env: { ...process.env } });
  expect(code).toBe(5);
  // a proven leader goes on in place
  expect(await reexecAsGroupLeader({ psRead: (pid) => ({ pgid: pid }), env: { ...process.env } })).toBeNull();
});

test('r1e should: the re-executed child ends its own group when the waiting parent dies by SIGKILL', async () => {
  const root = mkdtempSync(join(tmpdir(), 'job-overrun-orphan-'));
  roots.push(root);
  const { writeFileSync } = await import('node:fs');
  const script = join(root, 'job.ts');
  const pidFile = join(root, 'child.pid');
  writeFileSync(script, `import { writeFileSync } from 'node:fs';\nimport { reexecAsGroupLeader } from ${JSON.stringify(join(import.meta.dir, 'live.ts'))};\n`
    + `const code = await reexecAsGroupLeader();\nif (code !== null) process.exit(code);\n`
    + `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`);
  const parent = spawn(process.execPath, [script], { stdio: 'ignore', env: { ...process.env, ELANOUS_JOB_REGISTRY_ROOT: root } });
  const { existsSync } = await import('node:fs');
  for (let i = 0; i < 100 && !existsSync(pidFile); i++) await Bun.sleep(100);
  const child = Number(readFileSync(pidFile, 'utf8'));
  pids.push(child);
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  expect(alive(child)).toBe(true);
  parent.kill('SIGKILL');
  let gone = false;
  for (let i = 0; i < 60 && !gone; i++) { await Bun.sleep(100); gone = !alive(child); }
  expect(gone).toBe(true);
}, 30_000);

test('search_watch: detects HQ-wide grep/ugrep/rg/find, spares narrow & <90s, separates receiver vs orphan', () => {
  const sw = policy.searchWatch!;
  expect(sw).toBeDefined();
  expect(sw.maxAgeSec).toBe(90);
  expect(isHqWideSearch('grep -rl foo ~/elanous-hq', sw)).toBe(true);
  expect(isHqWideSearch('ugrep -rl bar /Users/op/elanous-hq/', sw)).toBe(true);
  expect(isHqWideSearch('rg pattern ~/elanous-hq', sw)).toBe(true);
  expect(isHqWideSearch("find ~/elanous-hq -name '*.ts'", sw)).toBe(true);
  expect(isHqWideSearch('grep -rn foo ~/elanous-hq/src/kit/job-overrun', sw)).toBe(false);
  expect(isHqWideSearch('rg bar docs/conductor/SIMKIT.md', sw)).toBe(false);
  expect(isHqWideSearch('grep -r elanous-hq /tmp/narrow', sw)).toBe(false);
  expect(isHqWideSearch('rg / /tmp/narrow', sw)).toBe(false);
  expect(isHqWideSearch('grep -r -e elanous-hq /tmp/narrow', sw)).toBe(false);
  expect(isHqWideSearch('grep -r -e foo ~/elanous-hq', sw)).toBe(true);
  expect(isHqWideSearch('find /tmp/narrow -name elanous-hq', sw)).toBe(false);
  expect(isHqWideSearch('grep -rn hold ~/.elanous', sw)).toBe(true);
  expect(isHqWideSearch('rg hold /Users/op/.elanous/', sw)).toBe(true);
  expect(isHqWideSearch('find ~/elanous-hq/seat-state -type f', sw)).toBe(true);
  expect(isHqWideSearch('rg foo $ELANOUS_STATE_DIR', sw)).toBe(true);
  expect(isHqWideSearch('grep -rn foo ~', sw)).toBe(true);
  expect(isHqWideSearch('rg foo $HOME', sw)).toBe(true);
  expect(isHqWideSearch('find /Users/op -name "*.log"', sw)).toBe(true);
  expect(isHqWideSearch('rg foo /home/alice', sw)).toBe(true);
  expect(isHqWideSearch('bash -c "rg foo ~/.elanous"', sw)).toBe(true);
  expect(isHqWideSearch('rg foo ~/.elanous/job-overrun', sw)).toBe(false);

  const findings = planSearchWatches(
    [{
      host: 'hq',
      reachable: true,
      registry: [],
      procs: [
        { pid: 101, ppid: 1, pgid: 100, ageMs: 95_000, cpu: 90, command: 'grep -rl foo ~/elanous-hq' },
        { pid: 102, ppid: 1, pgid: 102, ageMs: 120_000, cpu: 90, command: 'ugrep -rl bar ~/elanous-hq' },
        { pid: 103, ppid: 1, pgid: 103, ageMs: 89_000, cpu: 90, command: 'grep -rl foo ~/elanous-hq' },
        { pid: 104, ppid: 1, pgid: 104, ageMs: 300_000, cpu: 90, command: 'grep -rn foo ~/elanous-hq/src/kit' },
        // Search left running under orphaned bash -s (launcher disappeared, bash -s has ppid 1)
        { pid: 105, ppid: 1, pgid: 105, ageMs: 120_000, cpu: 0, command: 'bash -s' },
        { pid: 106, ppid: 105, pgid: 105, ageMs: 95_000, cpu: 95, command: 'rg hold ~/.elanous' },
        // Search under bash -s whose launcher (bun pid 107) is STILL ALIVE -> must NOT be killed
        { pid: 107, ppid: 1, pgid: 107, ageMs: 200_000, cpu: 5, command: 'bun run seat' },
        { pid: 108, ppid: 107, pgid: 108, ageMs: 120_000, cpu: 0, command: 'bash -s' },
        { pid: 109, ppid: 108, pgid: 108, ageMs: 95_000, cpu: 95, command: 'rg hold /Users/op' },
        // A script that launchd started (parent 1) is the launcher of its own search -> must NOT be killed
        { pid: 110, ppid: 1, pgid: 110, ageMs: 200_000, cpu: 0, command: '/bin/bash /Users/op/bin/nightly-sweep.sh -c' },
        { pid: 111, ppid: 110, pgid: 110, ageMs: 95_000, cpu: 95, command: 'find /Users/op -name core' },
      ],
    }],
    sw,
    new Set([1]),
    (_host, pid) => pid === 102,
  );
  expect(findings.map((f) => [f.verdict, 'pid' in f ? f.pid : 0])).toEqual([
    ['search-overrun', 101],
    ['search-active', 102],
    ['search-overrun', 106],
  ]);
  const script = singlePidKillScript({ pid: 101, cmd: 'grep -rl foo ~/elanous-hq', minAgeSec: 90 }, 10, 40);
  expect(script).toContain('kill -TERM "$p"');
  expect(script).not.toContain('-100');
  expect(script).toContain('sh|bash|zsh|dash|ksh');
});

test('liveHasOutputReceiver: incomplete /proc pipe scan (unreadable fd dir) stays unknown/true, readable empty returns false', async () => {
  const { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { liveHasOutputReceiver } = await import('./live.js');
  const fakeProc = mkdtempSync(join(tmpdir(), 'proc-probe-'));
  const unreadableFd = join(fakeProc, '200', 'fd');
  try {
    mkdirSync(join(fakeProc, '100', 'fd'), { recursive: true });
    symlinkSync('pipe:[99999]', join(fakeProc, '100', 'fd', '1'));
    mkdirSync(unreadableFd, { recursive: true });
    const host = { host: 'local', factor: 1.5, local: true };

    // Readable other process with no matching pipe -> NO_RECEIVER (false)
    expect(liveHasOutputReceiver(host, 100, fakeProc)).toBe(false);

    // Readable other process holding the pipe -> HAS_RECEIVER (true)
    symlinkSync('pipe:[99999]', join(unreadableFd, '0'));
    expect(liveHasOutputReceiver(host, 100, fakeProc)).toBe(true);

    // Unreadable /proc/<other>/fd (permission denied) -> UNKNOWN -> fail-safe true (never kill)
    if (process.getuid?.() !== 0) {
      chmodSync(unreadableFd, 0o000);
      expect(liveHasOutputReceiver(host, 100, fakeProc)).toBe(true);
    }
  } finally {
    try { chmodSync(unreadableFd, 0o755); } catch { /* ignore */ }
    rmSync(fakeProc, { recursive: true, force: true });
  }
});

test('search_watch: the kill script ends a search left under a fed shell and leaves one under a script file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'elanous-test-fed-shell-'));
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const left: number[] = [];
  try {
    // Both shells end up under process 1, as after a lost connection and as under launchd.
    const start = (name: string, how: string) => {
      const pidFile = join(dir, `${name}.pid`), body = `sleep 60 & echo $! > ${pidFile}; wait`;
      writeFileSync(join(dir, `${name}.sh`), body);
      Bun.spawnSync(['sh', '-c', how.replace('FILE', join(dir, `${name}.sh`)).replace('BODY', `'${body}'`)], { stdout: 'ignore', stderr: 'ignore', stdin: 'ignore' });
      return pidFile;
    };
    const files = [start('fed', 'bash -c BODY >/dev/null 2>&1 &'), start('script', 'bash FILE >/dev/null 2>&1 &')];
    for (let i = 0; i < 40 && !files.every(f => existsSync(f) && readFileSync(f, 'utf8').trim()); i++) await Bun.sleep(50);
    const [fed, script] = files.map(f => Number(readFileSync(f, 'utf8'))) as [number, number]; left.push(fed, script);
    const run = (pid: number) => Bun.spawnSync(['sh', '-s'], { stdin: Buffer.from(singlePidKillScript({ pid, cmd: 'sleep 60', minAgeSec: 0 }, 1, 40)) }).stdout.toString();
    expect(run(script)).toContain('REFUSED parent alive');
    expect(alive(script)).toBe(true);
    expect(run(fed)).toContain('TERM');
    expect(alive(fed)).toBe(false);
  } finally { for (const pid of left) if (alive(pid)) process.kill(pid, 'SIGKILL'); rmSync(dir, { recursive: true, force: true }); }
}, 15_000);

test('search_watch (LONG-ROOT-SEARCH-ENDED): enforces 90s/300s policy limits, spares terminal/unknown launchers, records pid and reason', async () => {
  expect(policy.searchWatch?.maxAgeSec).toBe(90);
  expect(policy.searchWatch?.maxAgeWithReceiverSec).toBe(300);
  expect(() => parseOverrunPolicy(readFileSync(OVERRUN_POLICY_FILE, 'utf8').replace('max_age_with_receiver_sec: 300', 'max_age_with_receiver_sec: 0'))).toThrow();
  const sw = policy.searchWatch!;
  expect(isHqWideSearch('find . -name "*.ts"', sw, 0, '/Users/op/elanous-hq')).toBe(true);
  expect(isHqWideSearch('rg pattern', sw, 0, '/home/ubuntu')).toBe(true);
  expect(isHqWideSearch('find . -name "*.ts"', sw, 0, '/Users/op/elanous-hq/src')).toBe(false);

  const findings = planSearchWatches(
    [{
      host: 'hq',
      reachable: true,
      registry: [],
      procs: [
        { pid: 201, ppid: 1, pgid: 200, ageMs: 1200_000, cpu: 90, command: 'find /home/ubuntu -name "*.log"' },
        { pid: 202, ppid: 1, pgid: 202, ageMs: 180_000, cpu: 90, command: 'find ~ -name "*.ts"' },
        { pid: 203, ppid: 1, pgid: 203, ageMs: 305_000, cpu: 90, command: 'rg needle /Users/op' },
        { pid: 204, ppid: 1, pgid: 204, ageMs: 600_000, cpu: 90, command: 'rg foo ~', tty: 'pts/0' },
        { pid: 205, ppid: 9999, pgid: 205, ageMs: 600_000, cpu: 90, command: 'find /Users/op -name core' },
        { pid: 206, ppid: 0, pgid: 206, ageMs: 600_000, cpu: 90, command: 'rg bar ~' },
      ],
    }],
    sw,
    new Set([1]),
    (_host, pid) => pid === 202 || pid === 203,
  );
  expect(findings.map((f) => [f.verdict, 'pid' in f ? f.pid : 0])).toEqual([
    ['search-overrun', 201],
    ['search-active', 202],
    ['search-overrun', 203],
  ]);

  const root = mkdtempSync(join(tmpdir(), 'elanous-test-root-search-ledger-'));
  try {
    let procs = [
      { pid: 301, ppid: 1, pgid: 301, ageMs: 95_000, cpu: 90, command: 'find ~ -name "*.log"' },
      { pid: 302, ppid: 1, pgid: 302, ageMs: 305_000, cpu: 90, command: 'rg needle ~/elanous-hq' },
    ];
    const io = {
      now: () => Date.parse('2026-12-23T11:42:00Z'),
      policy: () => policy,
      capMin: () => null,
      hosts: () => ({ hosts: [{ host: 'hq', factor: 1.5, local: false }] }),
      snapshot: () => ({ host: 'hq', reachable: true as const, procs: [...procs], registry: [] }),
      kill: () => ({ result: 'refused' as const, term: false, kill: false, left: null, why: 'unused' }),
      killSearch: (_h: unknown, f: { pid: number }) => {
        procs = procs.filter((p) => p.pid !== f.pid);
        return parseKillOutput('TERM\nLEFT=0\n');
      },
      hasOutputReceiver: (_h: unknown, pid: number) => pid === 302,
      raise: () => 'opened',
      self: () => new Set([1]),
    };
    const observe = runOverrunNode({ nodeInput: { operation: 'observe' }, input: { vars: { stateRoot: root } } }, io);
    runOverrunNode({ nodeInput: { operation: 'reap' }, input: { vars: { stateRoot: root } }, outputs: { observe } }, io);
    runOverrunNode({ nodeInput: { operation: 'verify' }, input: { vars: { stateRoot: root } }, outputs: { observe } }, io);
    runOverrunNode({ nodeInput: { operation: 'record' }, input: { vars: { stateRoot: root } }, outputs: { observe } }, io);
    const reaped = readLedger(root).filter((r) => r.verdict === 'reaped');
    expect(reaped.map((r) => r.pid)).toEqual([301, 302]);
    expect(reaped[0]?.why).toContain('90s');
    expect(reaped[1]?.why).toContain('300s');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
