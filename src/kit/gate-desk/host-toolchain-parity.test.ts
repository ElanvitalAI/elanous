import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, isInfraOutcome, jobRequiredTools, submit, type Job, type RoomHost } from './index.js';
import { loadJobKinds, liveSceneTools, missingToolWhy, pregateUnmeasuredWhy, runPregateLightJob } from './live.js';
import { judgeReadiness, loadReadinessPolicy, parseProbe, readinessRowOf } from '../host-readiness/index.js';

const HEAD = 'd'.repeat(40);

test('real focused import failure stays RED while a missing executable is infra', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-real-import-'));
  try {
    const file = join(dir, 'invalid.test.ts');
    writeFileSync(file, "import 'pregate-nonexistent-package-53992';\n");
    const actual = spawnSync(process.execPath, ['test', file], { encoding: 'utf8', cwd: dir });
    expect(actual.status).toBe(1);
    const raw = actual.stdout + actual.stderr;
    expect(raw).toContain('Cannot find package');
    expect(pregateUnmeasuredWhy([{ name: 'focused', exit: 1 }], 'focused', undefined, null, raw)).toBeNull();
    expect(pregateUnmeasuredWhy([{ name: 'focused', exit: 1 }], 'focused', undefined, null, "error: Cannot find module 'bad-package' from '/repo/test.ts'")).toBeNull();
    const missing = spawnSync('pregate-nonexistent-tool-53992', [], { encoding: 'utf8', cwd: dir });
    expect(missing.error?.message).toContain('Executable not found');
    expect(pregateUnmeasuredWhy([{ name: 'focused', exit: 1 }], 'focused', undefined, null, String(missing.error))).toContain('missing tool');
    const job: Job = { schema: 1, key: 'real-output', kind: 'pregate-light', by: 'test', params: { pr: '53992', head: HEAD }, status: 'running', attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'host-a' };
    const run = (focusedRaw: string) => runPregateLightJob(job, {
      stateRoot: dir, seatState: dir, timeoutMs: Number.POSITIVE_INFINITY, ratchet: null, ensureCommit: () => ({ ok: true }),
      runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify({ head: HEAD, grade: 'L2', focused: ['invalid.test.ts'], steps: [{ name: 'focused', exit: 1 }], focusedRaw, failure: 'focused' })}\n__GATE_DESK_PREGATE_END__`, stderr: '' }),
    });
    const author = run(raw);
    expect('failed' in author && author.failed).toBe(false);
    expect((author as { rc: number }).rc).toBe(1);
    expect(existsSync(join(dir, 'RES', 'evidence', 'PREGATE-RED', `53992-${HEAD.slice(0, 12)}-host-a`, 'receipt.json'))).toBe(true);
    const infra = run(String(missing.error));
    expect('failed' in infra && infra.failed).toBe(true);
    expect(isInfraOutcome({ status: 'failed', result: { rc: null, why: (infra as { why: string }).why } })).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a module import error remains RED even when the focused runner exits at its time cap', () => {
  const raw = "error: Cannot find module 'bad-package' from '/repo/test.ts'";
  expect(pregateUnmeasuredWhy([{ name: 'focused', exit: 124 }], 'focused', undefined, null, raw)).toBeNull();
});

test('judgeReadiness records toolchain facts without quarantining hosts missing optional tools', () => {
  const policy = loadReadinessPolicy();
  const base = {
    os: 'Linux', arch: 'aarch64', bun: '1.4.2', node: `v${policy.nodeMinMajor}.0.0`, git: 'git version 2.43.0',
    tailnet: 'ok', repo: '/tmp/repo', head_epoch: '1700000000', modules: '/tmp/repo', work_tree: 'true',
    origin_url: 'https://example.invalid/repo.git', git_name: 'Test', git_email: 'test@example.invalid',
    git_identity: 'ok', git_shared_stray: '', eln_version: '0.4.22', gate_runtime: 'ok', gate_role: 'ok',
    gate_mirror: 'ok', pty_spawn: 'ok', native: 'ok',
    disk_free_kb: String(policy.minFreeGb * 1048576), mem_total_kb: String(policy.minTotalGb * 1048576), epoch: '1700000000',
  };
  const parse = (extra: Record<string, string>) =>
    parseProbe(Object.entries({ ...base, ...extra }).map(([k, v]) => `${k}=${v}`).join('\n'));

  const ok = judgeReadiness(parse({ tool_ffmpeg: 'ok' }), policy, 0, 1700000000);
  expect(ok.verdict).toBe('ready');
  expect(ok.toolchain?.tools).toMatchObject({ node: true, bun: true, git: true, ffmpeg: true, typst: false, pwsh: false });

  const noFfmpeg = judgeReadiness(parse({ tool_ffmpeg: 'missing' }), policy, 0, 1700000000);
  expect(noFfmpeg.verdict).toBe('ready');
  expect(noFfmpeg.toolchain?.tools.ffmpeg).toBe(false);

  const noNode = judgeReadiness(parse({ node: '', tool_ffmpeg: 'ok' }), policy, 0, 1700000000);
  expect(noNode.verdict).toBe('not-ready');
  expect(noNode.failed).toContain('node');
  expect(noNode.toolchain?.tools.node).toBe(false);

  for (const bad of ['', 'unknown', 'error:permission-denied']) {
    const readErr = judgeReadiness(parse({ tool_ffmpeg: bad }), policy, 0, 1700000000);
    expect(readErr.toolchain?.tools.ffmpeg).toBe(false);
    expect(readErr.toolchain?.errors?.ffmpeg).toBeTruthy();
  }

  const roundtrip = readinessRowOf({
    verdict: 'ready', at: '2026-12-23T00:00:00.000Z', failed: [], passed: ['base'], toolchain: noFfmpeg.toolchain,
  });
  expect(roundtrip?.toolchain?.tools.ffmpeg).toBe(false);
});

test('dispatchOnce places tool-requiring jobs only on capable hosts and leaves other jobs on all hosts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'toolchain-dispatch-'));
  try {
    const now = 1_700_000_000_000;
    const kinds = loadJobKinds();
    const store = fileDeskStore(dir, () => now);
    const hostA: RoomHost = { host: 'host-a', free: 4, roles: ['gate'], toolchain: { node: true, bun: true, git: true, ffmpeg: true } };
    const hostB: RoomHost = { host: 'host-b', free: 8, roles: ['gate'], toolchain: { node: true, bun: true, git: true, ffmpeg: false } };
    const hostUnmeasured: RoomHost = { host: 'host-u', free: 8, roles: ['gate'] };

    const { job: ffJob } = submit(store, kinds, {
      kind: 'pregate-light', by: 'test', params: { pr: '101', head: HEAD, changed_files: 'src/field/field-reel.ts' },
    }, now);
    expect(jobRequiredTools(ffJob)).toEqual(['ffmpeg']);

    // Only host-b and unmeasured host-u -> waits with missing tool: ffmpeg
    const waitReport = dispatchOnce(store, kinds, {
      nowMs: now, runnerHost: 'hq', room: () => [hostB, hostUnmeasured], launch: () => 1, alive: () => true, kill: () => {},
    });
    expect(waitReport.launched).toEqual([]);
    expect(waitReport.waiting?.[0]?.why).toContain('missing tool: ffmpeg');

    // Add host-a -> places on host-a
    const placeReport = dispatchOnce(store, kinds, {
      nowMs: now + 1, runnerHost: 'hq', room: () => [hostB, hostA], launch: () => 1, alive: () => true, kill: () => {},
    });
    expect(placeReport.launched.map(j => j.host)).toEqual(['host-a']);

    // Non-ffmpeg job still runs on host-b (not quarantined)
    submit(store, kinds, {
      kind: 'pregate-light', by: 'test', params: { pr: '102', head: 'e'.repeat(40), changed_files: 'src/kit/gate-desk/index.ts' },
    }, now + 2);
    const nonFfReport = dispatchOnce(store, kinds, {
      nowMs: now + 3, runnerHost: 'hq', room: () => [hostB], launch: () => 1, alive: () => true, kill: () => {},
    });
    expect(nonFfReport.launched.map(j => j.host)).toEqual(['host-b']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('desk waiting reason names a fully reserved slot pool but not an ineligible or resource-limited host', () => {
  for (const variant of ['full', 'tag', 'resource'] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'desk-full-reason-'));
    try {
      const now = 1_700_000_000_000, kinds = loadJobKinds(), store = fileDeskStore(dir, () => now);
      for (let i = 0; i < 4; i++) {
        const job = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: `C${i}`, version: 'sim', build: 'sim' } }, now).job;
        store.write({ ...job, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString() });
      }
      const queued = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
      const host: RoomHost = { host: 'host-a', free: variant === 'resource' ? 0 : 4, slotCap: 4, tags: variant === 'tag' ? [] : ['capability:userns'] };
      const result = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => [host], registryHosts: () => new Set(['host-a']), launch: () => 1, alive: () => true, kill: () => {} });
      const actualWhy = result.waiting?.find(w => w.key === queued.key)?.why;
      {
        const why = actualWhy?.replace(' (4 slots; 4/4 used)', ' (4 slots)');
        expect(why).toBe(variant === 'full' ? 'host-a: room-0 (available 0, need 1), host-a busy (4 slots), no seat available' : 'host-a: room-0 (available 0, need 1)');
      }
      {
        const why = actualWhy?.replace(', no seat available', '');
        expect(why).toBe(variant === 'full' ? 'host-a: room-0 (available 0, need 1), host-a busy (4 slots; 4/4 used)' : 'host-a: room-0 (available 0, need 1)');
      }
      expect(actualWhy).toBe(variant === 'full' ? 'host-a: room-0 (available 0, need 1), host-a busy (4 slots; 4/4 used), no seat available' : 'host-a: room-0 (available 0, need 1)');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('remote-held full pool keeps the compact busy reason while measured local work names usage', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-full-remote-'));
  try {
    const now = 1_700_000_000_000, kinds = loadJobKinds(), store = fileDeskStore(dir, () => now), queued = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
    for (let i = 0; i < 4; i++) {
      const job = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: `C${i}`, version: 'sim', build: 'sim' } }, now).job;
      store.write({ ...job, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString(), remoteRun: { id: `remote-${i}`, delta: null } });
    }
    const result = dispatchOnce(store, kinds, {
      nowMs: now, runnerHost: 'hq', room: () => [{ host: 'host-a', free: 4, slotCap: 4, tags: ['capability:userns'] }],
      registryHosts: () => new Set(['host-a']), launch: () => 1, alive: () => false, kill: () => {}, poll: () => null,
      runStates: () => new Map(store.open().filter(j => j.status === 'running').map(j => [j.key, 'running' as const])),
    });
    expect(result.waiting?.find(w => w.key === queued.key)?.why).toBe('room-0, host-a busy (4 slots), no seat available');
    expect(result.launched).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('full and unread hosts both appear in the waiting reason', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-full-unread-'));
  try {
    const now = 1_700_000_000_000, kinds = loadJobKinds(), store = fileDeskStore(dir, () => now);
    for (let i = 0; i < 4; i++) {
      const job = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: `running-${i}`, version: 'sim', build: 'sim' } }, now).job;
      store.write({ ...job, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString() });
    }
    const queued = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
    const result = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => [{ host: 'host-a', free: 4, slotCap: 4, tags: ['capability:userns'] }], registryHosts: () => new Set(['host-a', 'host-b']), launch: () => 1, alive: () => true, kill: () => {} });
    expect(result.waiting?.find(w => w.key === queued.key)?.why).toBe('host-a: room-0 (available 0, need 1), host-a busy (4 slots; 4/4 used), host-b seats unread, no seat available');
    expect(result.launched).toEqual([]);
    expect(store.read(queued.key)?.status).toBe('queued');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('closed, busy and unread registry hosts have distinct waiting reasons without a launch', () => {
  for (const reason of ['overloaded', 'room-0'] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'desk-closed-reason-'));
    try {
      const now = 1_700_000_000_000, kinds = loadJobKinds(), store = fileDeskStore(dir, () => now);
      for (let i = 0; i < 4; i++) {
        const job = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: `running-${i}`, version: 'sim', build: 'sim' } }, now).job;
        store.write({ ...job, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString() });
      }
      const queued = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
      const result = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => [{ host: 'host-a', free: 4, slotCap: 4, tags: ['capability:userns'] }], roomClosed: () => ({ 'host-b': reason }), registryHosts: () => new Set(['host-a', 'host-b', 'host-c']), launch: () => 1, alive: () => true, kill: () => {} });
      expect(result.launched).toEqual([]);
      expect(store.read(queued.key)?.status).toBe('queued');
      expect(result.waiting?.find(w => w.key === queued.key)?.why).toBe(`room-0, host-a busy (4 slots; 4/4 used), host-b ${reason}, host-c seats unread, no seat available`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('missing or unreadable spawned binary ends as infra naming the tool, while file ENOENT stays RED', () => {
  expect(missingToolWhy('error: Executable not found in $PATH: node')).toBe('missing tool node (Executable not found)');
  expect(missingToolWhy("Error: Cannot find module 'yaml'")).toBe('missing tool module yaml (Cannot find module)');
  expect(missingToolWhy("Error: Cannot find module './local-file'")).toBeNull();
  expect(pregateUnmeasuredWhy([{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 1 }], 'changed-tsc', 'error: Executable not found in $PATH: node', null)).toContain('missing tool node');
  expect(pregateUnmeasuredWhy([{ name: 'focused', exit: 1 }, { name: 'changed-tsc', exit: 1 }], 'focused', 'error: Executable not found in $PATH: node', null)).toBeNull();
  expect(missingToolWhy("ENOENT: no such file or directory, posix_spawn 'ffmpeg'")).toContain('ffmpeg');
  expect(missingToolWhy("/usr/bin/env: 'node': No such file or directory")).toContain('node');
  expect(missingToolWhy("EACCES: permission denied, posix_spawn 'ffmpeg'")).toContain('ffmpeg');
  expect(missingToolWhy("ENOENT: no such file or directory, open '/tmp/data.json'")).toBeNull();
  expect(pregateUnmeasuredWhy([{ name: 'focused', exit: 1 }], 'focused', undefined, null, "(fail) test > x\nENOENT: no such file or directory, open '/tmp/data.json'")).toBeNull();

  const dir = mkdtempSync(join(tmpdir(), 'toolchain-infra-'));
  try {
    const job: Job = {
      schema: 1, key: 'pregate-ff', kind: 'pregate-light', by: 'test',
      params: { pr: '46280', head: HEAD }, status: 'running', attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'minim5',
    };
    const payload = {
      head: HEAD, grade: 'L2', focused: ['src/field/field-reel.test.ts'],
      steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 1 }],
      focusedRaw: "(fail) field-reel > encodes mp4\nENOENT: no such file or directory, posix_spawn 'ffmpeg'",
      failure: 'focused', failureTail: "posix_spawn 'ffmpeg' ENOENT",
    };
    const res = runPregateLightJob(job, {
      stateRoot: dir, seatState: dir, timeoutMs: 1_000, ratchet: null,
      ensureCommit: () => ({ ok: true }),
      runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }),
    });
    expect('failed' in res && res.failed).toBe(true);
    const why = (res as { why: string }).why;
    expect(why).toContain('ffmpeg');
    expect(isInfraOutcome({ status: 'failed', result: { rc: null, why } })).toBe(true);
    expect(existsSync(join(dir, 'RES', 'evidence', 'PREGATE-RED', `46280-${HEAD.slice(0, 12)}-minim5`))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('scene placement uses build declarations and fails closed when unavailable', () => {
  const { gitAt } = require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js');
  const { sceneToolsAtCommit } = require('../../ux-sim/sim-world/scene-tools.js') as typeof import('../../ux-sim/sim-world/scene-tools.js');
  const root = join(import.meta.dir, '../../..');
  const git = gitAt(root);
  const head = git(['rev-parse', 'HEAD']).stdout.trim();
  const dir = mkdtempSync(join(tmpdir(), 'scene-route-'));
  try {
    const now = 1_700_000_000_000;
    const store = fileDeskStore(dir, () => now);
    const kinds = loadJobKinds();
    submit(store, kinds, { kind: 'sim-scene', by: 'test', params: { world: 'graph', scene: 'WEAVE-TEMPLATE-MD-OUTPUTS', pr: '101', head } }, now);
    const absent: RoomHost = { host: 'absent', free: 9, tags: ['capability:userns'], toolchain: { typst: false } };
    const present: RoomHost = { host: 'present', free: 2, tags: ['capability:userns'], toolchain: { typst: true } };
    const deps = { nowMs: now, runnerHost: 'hq', room: () => [absent], launch: () => 1, alive: () => true, kill: () => {}, sceneTools: () => sceneToolsAtCommit(args => git(args), head, 'graph/WEAVE-TEMPLATE-MD-OUTPUTS') };
    const waiting = dispatchOnce(store, kinds, deps);
    expect(waiting.launched).toEqual([]);
    expect(waiting.waiting?.[0]?.why).toContain('missing tool: typst');
    const placed = dispatchOnce(store, kinds, { ...deps, nowMs: now + 1, room: () => [absent, present] });
    expect(placed.launched.map(j => j.host)).toEqual(['present']);
    expect(sceneToolsAtCommit(args => git(args), '0'.repeat(40), 'graph/WEAVE-TEMPLATE-MD-OUTPUTS')).toEqual({ error: expect.stringContaining('not in the repo') });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('scoped scene dispatch fetches an absent PR head before reading tools', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scene-fetch-'));
  try {
    const now = 1_700_000_000_000;
    const store = fileDeskStore(dir, () => now);
    const kinds = loadJobKinds();
    const head = 'a'.repeat(40);
    submit(store, kinds, { kind: 'sim-scene', by: 'test', params: { world: 'graph', scene: 'SCENE', pr: '101', head, version: '1', cell: 'C1' } }, now);
    let available = false;
    const calls: string[] = [];
    const git = (args: readonly string[]) => {
      calls.push(args.join(' '));
      if (args[0] === 'fetch') { available = true; return { status: 0, stdout: '', stderr: '' }; }
      if (args[0] === 'cat-file') return { status: available ? 0 : 1, stdout: '', stderr: '' };
      if (args[0] === 'grep') return { status: 0, stdout: `${head}:src/ux-sim/worlds/sim-world-graph.yaml\n`, stderr: '' };
      if (args[0] === 'show' && args[1]?.endsWith('sim-world-graph.yaml')) return { status: 0, stdout: 'world: graph\nscenarios:\n  - id: SCENE\n    tools: [typst]\n', stderr: '' };
      return { status: 1, stdout: '', stderr: '' };
    };
    const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => [{ host: 'ready', free: 2, tags: ['capability:userns'], toolchain: { typst: true } }], launch: () => 1, alive: () => true, kill: () => {}, sceneTools: job => liveSceneTools(job, git) });
    expect(report.launched.map(j => j.host)).toEqual(['ready']);
    expect(calls).toContain('fetch -q origin pull/101/head');
    const job = store.list()[0]!;
    expect(liveSceneTools(job, () => ({ status: 1, stdout: '', stderr: 'offline' }))).toEqual({ error: 'fetch PR 101 head failed' });
    const fetches = calls.filter(call => call.startsWith('fetch ')).length;
    expect(liveSceneTools(job, git)).toEqual({ tools: ['typst'] });
    expect(calls.filter(call => call.startsWith('fetch '))).toHaveLength(fetches);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
