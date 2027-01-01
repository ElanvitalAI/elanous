import { JSDOM } from 'jsdom';
import { expect, test } from 'bun:test';
import { pickPrTarget } from './win-receipt-runner-target.js';
import { measureWindows, parseEvidence, readBlobs, runnerPolicy, failureIds, matchesRunnerBaseline, runnerJournal } from './win-receipt-runner.js';
import { failures } from '../kit/failure-inbox/index.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exerciseRunner, isMainArchive } from '../ux-sim/sim-world/land/win-receipt-auto-runner.js';
import { loadHostTagSchema, matchesSelector, tagError } from '../kit/resource-facts/host-tags.js';

test('bundle measurements journal every actual no-result attempt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-bundle-journal-'));
  try {
    let clock = Date.parse('2026-12-23T00:00:00Z');
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const item = { key: 'pr:123', topic: 'windows', number: 123, head, title: '', labels: [], files: [], state: 'MERGED', draft: false, base: '', author: '' };
    const options = { root, repo: process.cwd(), now: () => clock, store: { decide: () => 'missing', inspect: () => 'missing' }, open: () => [], hosts: () => [], hostPool: () => [], labels: () => [], landed: () => false, transport: {} } as unknown as Parameters<typeof measureWindows>[0];
    expect(await measureWindows(options, [item])).toEqual({});
    expect(await measureWindows(options, [item])).toEqual({});
    clock += runnerPolicy().backoff_sec * 1000;
    expect(await measureWindows(options, [item])).toEqual({});
    const rows = readFileSync(runnerJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(row => [row.pr, row.head, row.attempt, row.reason])).toEqual([
      [123, head, 1, 'no-tests'], [123, head, 2, 'no-tests'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('waiting for a machine spends no attempt and is written once, until something else happened', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-bundle-waits-'));
  try {
    const repo = join(root, 'repo'), git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    mkdirSync(join(repo, 'src/platform'), { recursive: true }); git('init', '-q');
    writeFileSync(join(repo, 'src/platform/win-device.ts'), 'export const device = true;'); writeFileSync(join(repo, 'src/platform/win-device.test.ts'), 'test');
    git('add', '.'); git('commit', '-qm', 'native'); const head = git('rev-parse', 'HEAD');
    let clock = Date.parse('2026-12-29T00:00:00Z');
    const item = (number: number) => ({ key: `pr:${number}`, topic: 'windows', number, head, title: '', labels: [], files: ['src/platform/win-device.ts'], state: 'MERGED', draft: false, base: '', author: '' });
    const options = { root, repo, now: () => clock, store: { decide: () => 'missing', inspect: () => 'missing' }, open: () => [], hosts: () => [] } as unknown as Parameters<typeof measureWindows>[0];
    const run = async () => { clock += runnerPolicy().backoff_sec * 1000; expect(await measureWindows(options, [item(1), item(2)] as never)).toEqual({}); };
    const rows = () => readFileSync(runnerJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line)).map(r => [r.pr, r.attempt, r.reason, r.handoff]);
    for (let i = 0; i < runnerPolicy().max_attempts + 1; i++) await run();
    const waits = [[1, 0, 'no-host', undefined], [2, 0, 'no-host', undefined]];
    expect(rows()).toEqual(waits);
    // A machine came, was lost in the middle of the work until one attempt is left, and is away again.
    const tried = Array.from({ length: runnerPolicy().max_attempts - 1 }, (_, i) => ({ at: '2026-12-29T01:00:00.000Z', pr: 1, head, attempt: i + 1, reason: 'ssh' }));
    writeFileSync(runnerJournal(root), readFileSync(runnerJournal(root), 'utf8') + tried.map(r => JSON.stringify(r) + '\n').join(''));
    clock = Date.parse('2026-12-30T00:00:00Z'); await run(); await run();
    expect(rows()).toEqual([...waits, ...tried.map(r => [1, r.attempt, 'ssh', undefined]), [1, tried.length, 'no-host', undefined]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('measureWindows enforces backoff, consecutive-failure handoff, carrier incident registration, and guest recovery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-bundle-carrier-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    const put = (file: string, value: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), value); };
    git('init', '-q');
    put('src/ux-sim/simkit/run.ts', 'export {}');
    git('add', '.'); git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const file = 'src/platform/win-device.ts';
    put(file, 'export const device = true;');
    put('src/platform/win-device.test.ts', 'test');
    git('add', '.'); git('commit', '-qm', 'native');
    const head = git('rev-parse', 'HEAD');
    const mainSha = git('rev-parse', 'origin/main');
    const p = runnerPolicy();
    const carrier = 'carrier-win-sim';
    const vm = 'win11-sim';
    const vmUuid = '{AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE}';
    const baseSnap = 'eln-base-sim';
    const baseId = '{11111111-1111-1111-1111-111111111111}';
    const carrierHome = join(root, 'carrier-home');
    const carrierBin = join(root, 'carrier-bin');
    const adaptiveLockPath = join(root, 'adaptive-lock');
    mkdirSync(carrierHome, { recursive: true });
    mkdirSync(carrierBin, { recursive: true });
    writeFileSync(join(carrierBin, 'memory_pressure'), '#!/bin/sh\necho "System-wide memory free percentage: 85%"\n');
    chmodSync(join(carrierBin, 'memory_pressure'), 0o755);
    writeFileSync(join(carrierBin, 'sysctl'), '#!/bin/sh\necho "total = 64.00M  used = 1.00M  free = 40.00M"\n');
    chmodSync(join(carrierBin, 'sysctl'), 0o755);
    let clock = Date.parse('2026-12-23T01:00:00Z');
    let guestReady = false;
    let prlCalls = 0;
    const receipts = new Map<string, 'pass' | 'fail'>();
    const decide = (pr: { number: number; head: string }) => {
      const r = receipts.get(`${pr.number}/${pr.head}`);
      return r ? (`receipt-${r}` as const) : ('missing' as const);
    };
    const store = {
      decide,
      inspect: decide,
      write: (r: { pr: number; head: string; result: 'pass' | 'fail' }) => { receipts.set(`${r.pr}/${r.head}`, r.result); },
    } as unknown as Parameters<typeof measureWindows>[0]['store'];
    const remote: NonNullable<Parameters<typeof measureWindows>[0]['remote']> = (cmd, argv) => {
      if (cmd === 'ssh' && argv.length === 4) {
        const script = argv[3]!.replaceAll('/tmp/elanous-prl-adaptive-memory.lock', adaptiveLockPath);
        const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { NODE_ENV: 'test', PATH: `${carrierBin}:${process.env.PATH ?? ''}`, HOME: carrierHome } });
        return { status: r.status, stdout: r.stdout ?? '' };
      }
      return { status: 0, stdout: '' };
    };
    let vmState = 'suspended';
    const prl: NonNullable<Parameters<typeof measureWindows>[0]['prl']> = () => (args) => {
      prlCalls++;
      const verb = args[0];
      if (verb === 'list' && args.includes('-j') && args.includes('-a')) return { status: 0, stdout: JSON.stringify([{ status: vmState }]) };
      if (verb === 'list' && args.includes('-j') && args.includes('-i')) return { status: 0, stdout: JSON.stringify([{ Hardware: { memory: { size: '16384Mb' }, cpu: { cpus: 6 } } }]) };
      if (verb === 'list') return { status: 0, stdout: `ID: ${vmUuid}\nName: ${vm}\n` };
      if (verb === 'snapshot-list') return { status: 0, stdout: JSON.stringify({ [baseId]: { name: baseSnap } }) };
      if (verb === 'snapshot-switch' || verb === 'resume' || verb === 'start') { vmState = 'running'; return { status: 0, stdout: '' }; }
      if (verb === 'suspend') { vmState = 'suspended'; return { status: 0, stdout: '' }; }
      if (verb === 'status') return { status: 0, stdout: `ID: ${vmUuid} ${vmState}` };
      if (verb === 'exec') {
        const cmd = args.at(-1) ?? '';
        if (cmd === 'exit 0') return guestReady ? { status: 0, stdout: '' } : { status: 1, stdout: '', stderr: 'guest not ready' };
        if (cmd.endsWith('step-1.ps1')) return { status: 0, stdout: mainSha + '\n' };
        if (cmd.endsWith('step-2.ps1')) return { status: 0, stdout: '' };
        return { status: 0, stdout: JSON.stringify({ byFile: { 'src/platform/win-device.test.ts': 1 }, pass: 1, fail: 0, green: 0, red: 0 }) };
      }
      return { status: 0, stdout: '' };
    };
    const options = {
      root, repo, store, open: () => [], now: () => clock, remote, prl,
      hosts: () => [{ host: carrier, tags: [p.host_tag, 'role:' + p.host_role, `${p.prl.vm_tag}:${vm}`, `${p.prl.snapshot_tag}:${baseSnap}`],
        roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' as const }],
    } as unknown as Parameters<typeof measureWindows>[0];
    const item = { key: 'windows/201/' + head, topic: 'windows', number: 201, head, title: 'native', files: [file] };

    // A competing receipt reservation is not a measurement attempt.
    const suppressed = { ...item, number: 200, key: 'windows/200/' + head };
    await measureWindows({ ...options, store: { ...store, reserve: () => 'receipt-pass' } as typeof store }, [suppressed]);
    expect(existsSync(runnerJournal(root))).toBe(false);

    // 1. First guest preparation failure -> attempt 1, no handoff, carrier incident registered.
    expect(await measureWindows(options, [item])).toEqual({});
    expect(failures(root).filter(f => f.kind === 'host' && f.ref === carrier)).toHaveLength(1);
    expect(failures(root).find(f => f.kind === 'host' && f.ref === carrier)?.count).toBe(1);

    // 2. Immediate re-invocation within backoff_sec must wait (no prl calls, no extra journal row).
    const callsAfterFirst = prlCalls;
    clock += 10_000;
    expect(await measureWindows(options, [item])).toEqual({});
    expect(prlCalls).toBe(callsAfterFirst);

    // 3. Second and third consecutive failures after backoff -> max_attempts (3) sets handoff.
    clock += p.backoff_sec * 1000;
    expect(await measureWindows(options, [item])).toEqual({});
    clock += p.backoff_sec * 1000;
    expect(await measureWindows(options, [item])).toEqual({});
    const rowsAfterThree = readFileSync(runnerJournal(root), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(rowsAfterThree.map(r => [r.attempt, r.reason, Boolean(r.handoff)])).toEqual([
      [1, 'prl-guest', false], [2, 'prl-guest', false], [3, 'prl-guest', true],
    ]);
    expect(failures(root).find(f => f.kind === 'host' && f.ref === carrier)?.count).toBe(3);

    // 4. Re-invocation after handoff (even after backoff & guest recovery) must not retry the handed-off item.
    const callsAtHandoff = prlCalls;
    guestReady = true;
    clock += p.backoff_sec * 1000;
    expect(await measureWindows(options, [item])).toEqual({});
    expect(prlCalls).toBe(callsAtHandoff);

    // 5. Guest recovery on a new item after a transient preparation failure + backoff succeeds.
    const item2 = { key: 'windows/202/' + head, topic: 'windows', number: 202, head, title: 'native', files: [file] };
    guestReady = false;
    expect(await measureWindows(options, [item2])).toEqual({});
    clock += p.backoff_sec * 1000;
    guestReady = true;
    expect(await measureWindows(options, [item2])).toEqual({ [item2.key]: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, runnerPolicy().timeout_sec * 1000);

test('fake scp recognizes main.tar with either path separator', () => {
  expect(isMainArchive('C:\\Temp\\main.tar')).toBe(true);
  expect(isMainArchive('/tmp/main.tar')).toBe(true);
  expect(isMainArchive('C:\\Temp\\domain.tar')).toBe(false);
});

test('HOST-HEALTH-WINDOWS-PROBE A5: the runner picks role:win-test · a role:win-test Windows host is no gate-review-hand candidate', () => {
  const p = runnerPolicy();
  expect(p.host_role).toBe('win-test');
  const schema = loadHostTagSchema();
  expect(tagError('role:win-test', schema)).toBeNull();
  const win = { host: 'winsim', state: 'active', registryHealth: 'ready', tags: [p.host_tag, 'role:' + p.host_role] };
  expect(matchesSelector(win, schema.topics['gate-review-hand']!.select, schema)).toBe(false);
  // the old shape (role:test) would have put the Windows host in pregate · test-run · review — the reason for the split
  expect(matchesSelector({ ...win, tags: [p.host_tag, 'role:test'] }, schema.topics['gate-review-hand']!.select, schema)).toBe(true);
});

test('pass requires measured counts and every selected scene green', () => {
  expect(parseEvidence('{"pass":3,"fail":0,"green":1,"red":0}', true, 1)).toEqual({
    result: 'pass', summary: '3 pass · 0 fail · 장면 1 GREEN',
  });
  expect(parseEvidence('{"pass":3,"fail":0,"green":0,"red":1}', true, 1)?.result).toBe('fail');
  expect(parseEvidence('{"pass":3,"fail":0,"green":0,"red":0}', true, 1)).toBeNull();
  expect(parseEvidence('{"pass":0,"fail":0,"green":0,"red":0}', true, 0)).toBeNull();
  expect(parseEvidence('ssh failed', true, 0)).toBeNull();
});

// Bun 1.4.2 repeats @file on describe suites. Evaluate the generated PowerShell
// selectors against the report so a nested case counts exactly once for its file.
const junit = `<testsuites name="bun test" tests="2" failures="0" skipped="1">
  <testsuite name="src/platform/win-device.test.ts" file="src/platform/win-device.test.ts" tests="1" skipped="0">
    <testsuite name="grp" file="src/platform/win-device.test.ts" line="1" tests="1" skipped="0">
      <testcase name="ok" classname="grp" file="src/platform/win-device.test.ts" assertions="0" />
    </testsuite>
  </testsuite>
  <testsuite name="src/platform/win-extra-0.test.ts" file="src/platform/win-extra-0.test.ts" tests="1" skipped="1">
    <testsuite name="grp" file="src/platform/win-extra-0.test.ts" line="1" tests="1" skipped="1">
      <testcase name="ok" classname="grp" file="src/platform/win-extra-0.test.ts" assertions="0"><skipped /></testcase>
    </testsuite>
  </testsuite>
</testsuites>`;

test("describe-only file earns a pass receipt and all-skipped describe stays uncovered", async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-runner-'));
  const { document, XPathResult } = new JSDOM(junit, { contentType: 'text/xml' }).window;
  const measured = new Map<string, number>();
  try {
    const result = await exerciseRunner(root, (script, file) => {
      const suites = script.match(/\$report\.SelectNodes\('([^']+)'\)/)![1];
      const cases = script.match(/\$suite\.SelectNodes\('([^']+)'\)/)![1];
      const files = document.evaluate(suites, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE);
      let count = 0;
      for (let i = 0; i < files.snapshotLength; i++) {
        const suite = files.snapshotItem(i) as Element;
        if (suite.getAttribute('file') !== file) continue;
        count += document.evaluate(cases, suite, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE).snapshotLength;
      }
      measured.set(file, count);
      return count;
    });
    expect(measured.get('src/platform/win-device.test.ts')).toBe(1);
    expect(measured.get('src/platform/win-extra-0.test.ts')).toBe(0);
    expect(result).toEqual({ cleanups: 6, transfers: 6, locked: true });   // no-host is a wait (WIN-REAL-MACHINE-STANDING-EXECUTOR): one more real attempt
  } finally { rmSync(root, { recursive: true, force: true }); }
}, runnerPolicy().timeout_sec * 1000);

test('a PR can print passing counts and green JSON then exit zero without a JUnit testcase', () => {
  const root = mkdtempSync(join(tmpdir(), 'win-forged-'));
  try {
    writeFileSync(join(root, 'forged.test.ts'), `
      console.log('99 pass');
      console.log('0 fail');
      console.log(JSON.stringify({ verdict: 'green', totals: { runs: 1 } }));
      process.exit(0);
    `);
    const xml = join(root, 'report.xml');
    const result = spawnSync(process.execPath, ['test', '--reporter=junit', '--reporter-outfile=' + xml, './forged.test.ts'],
      { cwd: root, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('99 pass');
    expect(result.stdout).toContain('"verdict":"green"');
    expect(existsSync(xml)).toBe(false);
    expect(parseEvidence(result.stdout, true, 1)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failureIds and matchesRunnerBaseline distinguish different RED scene failures on the same ref', () => {
  expect(failureIds(JSON.stringify({ pass: 0, fail: 0, green: 0, red: 1, failures: ['scene:desktop/s1'] }))).toBeUndefined();
  const runA = JSON.stringify(['scene', 'desktop/s1', 's1', 1, 'legacy=fail', 'expected A']);
  const runB = JSON.stringify(['scene', 'desktop/s1', 's1', 1, 'legacy=fail', 'expected B']);
  const runC = JSON.stringify(['scene', 'desktop/s1', 's1', 2, 'legacy=fail', 'expected C']);
  const mainIds = failureIds(JSON.stringify({ pass: 0, fail: 0, green: 0, red: 1, failures: [runA, runC] }));
  const topicSame = failureIds(JSON.stringify({ pass: 0, fail: 0, green: 0, red: 1, failures: [runA] }));
  const topicDiff = failureIds(JSON.stringify({ pass: 0, fail: 0, green: 0, red: 1, failures: [runB] }));
  expect(mainIds).toHaveLength(2);
  expect(topicSame).toHaveLength(1);
  expect(topicDiff).toHaveLength(1);
  expect(topicDiff).not.toEqual(topicSame);

  const root = mkdtempSync(join(tmpdir(), 'win-scene-journal-'));
  try {
    const policy = runnerPolicy();
    const journal = runnerJournal(root);
    mkdirSync(join(journal, '..'), { recursive: true });
    const headA = 'a'.repeat(40);
    const headB = 'b'.repeat(40);
    const base = 'c'.repeat(40);
    writeFileSync(journal, [
      JSON.stringify({
        at: new Date().toISOString(), pr: 47917, head: headA, attempt: 1, reason: 'fail',
        pair: {
          writer: 'win-receipt-runner',
          main: { head: base, base, hostKind: policy.host_tag, failures: mainIds },
          topic: { head: headA, base, hostKind: policy.host_tag, failures: topicDiff },
        },
      }),
      JSON.stringify({
        at: new Date().toISOString(), pr: 47917, head: headB, attempt: 1, reason: 'fail',
        pair: {
          writer: 'win-receipt-runner',
          main: { head: base, base, hostKind: policy.host_tag, failures: mainIds },
          topic: { head: headB, base, hostKind: policy.host_tag, failures: topicSame },
        },
      }),
    ].join('\n') + '\n');
    expect(matchesRunnerBaseline(root, 47917, headA, base)).toBe(false);
    expect(matchesRunnerBaseline(root, 47917, headB, base)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('PR routing applies the supplied policy to both sensitivity and host eligibility', () => {
  const p = runnerPolicy();
  const policy = { ...p, host_role: p.prl.vm_tag, prl: { ...p.prl, x64_sensitive: { paths: [], labels: [p.host_role], markers: [] } } };
  const pr = { title: '', files: [], labels: [p.host_role] };
  const host = { host: p.host_role, tags: [p.host_tag, 'role:' + policy.host_role], roles: [], health: 'healthy' as const,
    hq: false, paid: false, paidApproved: false };
  expect(pickPrTarget([host], policy, pr)).toEqual({ reason: 'x64-wait' });
  expect(pickPrTarget([host], policy, { ...pr, labels: [] })).toEqual({ kind: 'ssh', host: host.host, arch: null });
});

test('one process reads every file of a plan, byte for byte, and a missing file is an error', () => {
  const root = mkdtempSync(join(tmpdir(), 'win-blobs-'));
  const git = (args: string[], input?: string) => spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { input }).stdout;
  try {
    git(['init', '-q']);
    const texts = { 'a.ts': '한글 · import\n\n', 'b.ts': '', 'c.ts': 'x blob 3\nno newline at the end' };
    for (const [name, text] of Object.entries(texts)) writeFileSync(join(root, name), text);
    git(['add', '.']); git(['commit', '-qm', 'one']);
    let starts = 0;
    const read = (names: string[]) => readBlobs(names, input => { starts++; return git(['cat-file', '--batch'], input); });
    expect(read(Object.keys(texts).map(n => 'HEAD:' + n))).toEqual(Object.values(texts));
    expect(starts).toBe(1);
    expect(read([])).toEqual([]);
    expect(starts).toBe(1);
    expect(() => read(['HEAD:a.ts', 'HEAD:gone.ts'])).toThrow('unread:HEAD:gone.ts');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
