import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, isInfraOutcome, jobRequiredTools, submit, type Job, type RoomHost } from './index.js';
import { loadJobKinds, missingToolWhy, pregateUnmeasuredWhy, runPregateLightJob } from './live.js';
import { judgeReadiness, loadReadinessPolicy, parseProbe, readinessRowOf } from '../host-readiness/index.js';

const HEAD = 'd'.repeat(40);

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
  expect(ok.toolchain?.tools).toEqual({ node: true, bun: true, git: true, ffmpeg: true });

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
      const why = result.waiting?.find(w => w.key === queued.key)?.why;
      expect(why).toBe(variant === 'full' ? 'room-0, host-a busy (4 slots)' : 'room-0');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('missing or unreadable spawned binary ends as infra naming the tool, while file ENOENT stays RED', () => {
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
