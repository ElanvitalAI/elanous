// WORKSPACE-BY-NEED (대표 12-02 13:3x «작업 공간이 반드시 다들 있어야 하는 건가요?») — «who» (ELANOUS_TRACK) and «where» (a work
// folder) are two things: only a hand (seat-roles `workspace: worktree`) gets <hands>/<SEAT>; a GATE-DESK job gets a scratch
// folder only when its kind says so; loops · coordinators · job requesters · CLI queries get nothing.
// Expectations are independent literals (rule 11): paths and reasons spelled out, never built from the code under test.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resolveHandWorkRoots } from './work-root.js';
import { spawnElanousSync } from './spawn-elanous.js';
import { loadSeatRoles, parseSeatRoles, seatWorkspaceOf } from '../kit/seat-area/index.js';
import { deskRepeatDiagnosis, dispatchOnce, fileDeskStore, foldWhy, parseJobKinds, repeatedFailureWhys, submit, type Job } from '../kit/gate-desk/index.js';
import { liveLaunch, openJobScratch } from '../kit/gate-desk/live.js';

const temps: string[] = [];
const fresh = (p: string): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); temps.push(d); return d; };
// Fake only the installed CLI boundary: preserve the real shell, cwd and environment behind the isolated entry.
const shellBin = (): string => {
  const bin = join(fresh('wbn-bin-'), 'shell.cjs');
  writeFileSync(bin, "const { spawnSync } = require('node:child_process'); const r = spawnSync('/bin/sh', process.argv.slice(4), { stdio: 'inherit' }); process.exit(r.status ?? 1);\n");
  return bin;
};
afterEach(() => { while (temps.length) { const d = temps.pop()!; try { chmodSync(d, 0o755); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });

// A child entry point observes the actual launch environment without invoking an installed CLI.
const observingEntry = (): string => {
  const entry = join(fresh('wbn-entry-'), 'observe.js');
  writeFileSync(entry, 'console.log(process.cwd()); console.log(`T=${process.env.TMPDIR}`); console.log(`W=${process.env.ELANOUS_WORK_ROOT ?? "unset"}`);\n');
  return entry;
};

const REPO = join(import.meta.dir, '../..');
const KINDS = parseJobKinds(readFileSync(join(REPO, 'graphs/policies/job-kinds.yaml'), 'utf8'));
const listAll = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); out.push(p.slice(dir.length + 1)); try { walk(p); } catch { /* file */ } } };
  if (existsSync(dir)) walk(dir);
  return out.sort();
};

describe('WORKSPACE-BY-NEED — the declaration', () => {
  test('seat-roles: hands declare worktree · the default (any loop / job / CLI name) and coordinators declare none', () => {
    const p = loadSeatRoles();
    expect(seatWorkspaceOf('HAND-07', p)).toBe('worktree');
    expect(seatWorkspaceOf('HAND-AGY-3', p)).toBe('worktree');
    expect(seatWorkspaceOf('TC-H-CX-2', p)).toBe('worktree');
    expect(seatWorkspaceOf('MVP-B', p)).toBe('worktree');
    for (const s of ['OP', 'TC', 'MK', 'UX', 'JUD-3', 'REVIEW-1', 'BRD', 'land-graph', 'LAND-GRAPH', 'GATE-DESK', 'JUDGE-BUTLER', 'TRAIN-MANAGER', 'LAND-STEWARD', 'cli']) {
      expect(seatWorkspaceOf(s, p)).toBe('none');
    }
    expect(() => parseSeatRoles('version: 1\ndefault: { kind: hand, pool: true, workspace: always }\n')).toThrow('default.workspace must be one of worktree · none');
  });

  test('job-kinds: land-run = scratch · e4-evidence / pregate-light / sim-scene = none · a bad value is refused', () => {
    expect(KINDS.kinds.get('land-run')!.workspace).toBe('scratch');
    expect(KINDS.kinds.get('e4-evidence')!.workspace).toBe('none');
    expect(KINDS.kinds.get('pregate-light')!.workspace).toBe('none');
    expect(KINDS.kinds.get('sim-scene')!.workspace).toBe('none');
    expect(() => parseJobKinds('version: 1\nkinds:\n  x: { dedupe: [a], lane: l, slots: 1, timeout_min: 1, priority: 1, min_share: 1, retry_after_min: 0, max_attempts: 1, workspace: worktree }\ndesk: { lost_grace_min: 1, keep_done_min: 1, submit_per_tick_max: 1 }\n'))
      .toThrow('x.workspace must be none | scratch');
  });
});

describe('WORKSPACE-BY-NEED — launches', () => {
  test('land-run and e4 job launch (ELANOUS_TRACK = a loop name) on a host with no work folder at all: rc 0 · cwd and TMPDIR untouched · 0 folders made', () => {
    const home = fresh('wbn-home-');
    const cwd = fresh('wbn-cwd-');
    const entry = observingEntry();
    const prevHome = process.env.HOME;
    process.env.HOME = home; // a host with no ~/elanous-hq at all
    try {
      for (const by of ['land-graph', 'JUDGE-BUTLER']) {
        const r = spawnElanousSync(['-c', 'pwd; echo "T=$TMPDIR"; echo "W=${ELANOUS_WORK_ROOT:-unset}"'],
          { executable: '/bin/sh', bin: entry ?? shellBin(), cwd, env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: '/tmp/wbn-parent-tmp', ELANOUS_TRACK: by }, encoding: 'utf8' });
        expect(r.status).toBe(0);
        expect(String(r.stdout).trim().split('\n')).toEqual([cwd, 'T=/tmp/wbn-parent-tmp', 'W=unset']);
      }
      expect(existsSync(join(home, 'elanous-hq'))).toBe(false);
    } finally { if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome; }
  });

  test('loop tick child: cwd never moved — not even from an «unsafe» HQ-root or home cwd · resolver says null', () => {
    const home = fresh('wbn-loop-');
    const hq = join(home, 'elanous-hq');
    mkdirSync(hq);
    const entry = observingEntry();
    for (const seat of ['GATE-DESK', 'RUN-DOCTOR', 'OP']) {
      expect(resolveHandWorkRoots({ seat, cwd: hq, hqRoot: hq, homeDir: home, ensureDirs: true, kind: 'job' })).toBeNull();
      expect(resolveHandWorkRoots({ cwd: hq, env: { ELANOUS_TRACK: seat }, hqRoot: hq, homeDir: home, ensureDirs: true })).toBeNull();
      const shell = spawnElanousSync(['-c', 'pwd'], { executable: '/bin/sh', bin: shellBin(), cwd: hq, env: { PATH: '/usr/bin:/bin', ELANOUS_TRACK: seat }, encoding: 'utf8' });
      expect(shell.status).toBe(0);
      expect(String(shell.stdout).trim().split('\n')[0]).toBe(hq);
      const r = spawnElanousSync([], { bin: entry, cwd: hq, env: { PATH: '/usr/bin:/bin', ELANOUS_TRACK: seat }, encoding: 'utf8' });
      expect(r.status).toBe(0);
      expect(String(r.stdout).trim().split('\n')[0]).toBe(hq);
    }
    expect(readdirSync(hq)).toEqual([]);
  });

  test('hand tab: HAND-07 from an unsafe cwd starts in <hq>/hands/HAND-07/work, made by the kit', () => {
    const home = fresh('wbn-hand-');
    const hq = join(home, 'elanous-hq');
    const r = resolveHandWorkRoots({ seat: 'HAND-07', cwd: hq, hqRoot: hq, homeDir: home, ensureDirs: true, kind: 'tui' })!;
    expect(r.effectiveCwd).toBe(`${home}/elanous-hq/hands/HAND-07/work`);
    expect(r.env.TMPDIR).toBe(`${home}/elanous-hq/hands/HAND-07/tmp`);
    expect(existsSync(`${home}/elanous-hq/hands/HAND-07/work`)).toBe(true);
    expect(existsSync(`${home}/elanous-hq/hands/HAND-07/.hand-workspace.json`)).toBe(true);
  });

  test('a hand folder that cannot be made never fails the launch: the child drops to an existing folder and the reason is kept', () => {
    const home = fresh('wbn-blocked-');
    const hq = join(home, 'elanous-hq');
    mkdirSync(hq);
    writeFileSync(join(hq, 'hands'), 'a file where the hand root should be\n');
    const r = resolveHandWorkRoots({ seat: 'HAND-08', cwd: hq, hqRoot: hq, homeDir: home, ensureDirs: true, kind: 'job' })!;
    expect(r.ensureError).toContain('HAND-08');
    expect(existsSync(r.effectiveCwd)).toBe(true);
    expect(existsSync(r.env.TMPDIR)).toBe(true);
    expect(r.effectiveCwd.startsWith(`${hq}/hands/`)).toBe(false);
  });
});

describe('WORKSPACE-BY-NEED — job scratch', () => {
  test('scratch: made under <hq>/hands/_jobs/<key>-XXXXXX for the run · TMPDIR points at it · removed and TMPDIR restored at the end', () => {
    const home = fresh('wbn-scratch-');
    const hq = join(home, 'elanous-hq');
    const events: Record<string, unknown>[] = [];
    const before = process.env.TMPDIR;
    const s = openJobScratch({ event: (e) => events.push(e) }, 'land-run-0123456789abcdef', { hqRoot: hq });
    expect(s.path!.startsWith(`${home}/elanous-hq/hands/_jobs/land-run-0123456789abcdef-`)).toBe(true);
    expect(existsSync(s.path!)).toBe(true);
    expect(process.env.TMPDIR).toBe(s.path!);
    writeFileSync(join(s.path!, 'merge.log'), 'x');
    s.close();
    expect(existsSync(s.path!)).toBe(false);
    expect(process.env.TMPDIR).toBe(before);
    expect(readdirSync(`${home}/elanous-hq/hands/_jobs`)).toEqual([]);
    expect(events).toEqual([]);
  });

  test('scratch that cannot be made is not a stop: no path, TMPDIR untouched, one scratch-failed event with the reason', () => {
    const home = fresh('wbn-scratch-blocked-');
    const hq = join(home, 'elanous-hq');
    mkdirSync(hq);
    writeFileSync(join(hq, 'hands'), 'file');
    const events: Record<string, unknown>[] = [];
    const before = process.env.TMPDIR;
    const s = openJobScratch({ event: (e) => events.push(e) }, 'land-run-feedfacefeedface', { hqRoot: hq });
    expect(s.path).toBeNull();
    expect(process.env.TMPDIR).toBe(before);
    s.close();
    expect(events.length).toBe(1);
    expect(events[0]!.ev).toBe('scratch-failed');
    expect(String(events[0]!.why)).toContain('job scratch land-run-feedfacefeedface: cannot create under');
  });
});

describe('WORKSPACE-BY-NEED — observation', () => {
  test('launch failure: the job record carries the cause (cwd · missing) instead of a bare «launch failed»', () => {
    const root = fresh('wbn-desk-');
    const store = fileDeskStore(root);
    const r = submit(store, KINDS, { kind: 'land-run', by: 'land-graph', params: { pr: '41999', head: 'a'.repeat(40), n: '1', retry: '0' } }, Date.parse('2026-12-02T05:00:00Z'));
    const key = 'job' in r ? r.job.key : (r as { key: string }).key;
    const missing = '/nonexistent-wbn-literal/cwd';
    const brokenSpawn = ((..._a: unknown[]) => spawn('/bin/echo', ['x'], { cwd: missing, detached: true, stdio: 'ignore' })) as never;
    const prevCwd = process.cwd();
    dispatchOnce(store, KINDS, {
      nowMs: Date.parse('2026-12-02T05:00:01Z'), runnerHost: 'testhost', alive: () => true, kill: () => {}, room: () => [],
      launch: (job: Job) => liveLaunch(job, brokenSpawn, '/x/bin/elanous.mjs'),
    });
    expect(process.cwd()).toBe(prevCwd);
    const job = store.read(key)!;
    expect(job.status).toBe('failed');
    expect(job.result!.why).toContain('launch failed: spawn /x/bin/elanous.mjs job run gave no pid (cwd ');
    expect(job.result!.why).not.toBe('launch failed');
  });

  test('the same reason repeating is one incident: folded (ids · numbers) and counted · ENOENT is diagnosed infra', () => {
    const at = (m: number) => new Date(Date.parse('2026-12-02T07:03:00Z') + m * 60_000).toISOString();
    const job = (i: number, why: string, kind = 'land-run'): Job => ({ schema: 1, key: `${kind}-${String(i).padStart(16, '0')}`, kind, by: 'land-graph', params: {}, status: 'failed', attempt: 1,
      submittedAt: at(i), queuedAt: at(i), updatedAt: at(i), endedAt: at(i), result: { rc: null, why } });
    const jobs = [
      job(1, 'launch failed: spawn ENOENT cwd /Users/x/elanous-hq/work/LAND-GRAPH 81'),
      job(2, 'launch failed: spawn ENOENT cwd /Users/x/elanous-hq/work/LAND-GRAPH 82'),
      job(3, 'launch failed: spawn ENOENT cwd /Users/x/elanous-hq/work/LAND-GRAPH 83', 'e4-evidence'),
      job(4, 'timeout 45m'),
    ];
    expect(foldWhy('launch failed: spawn ENOENT cwd /a/b 81')).toBe('launch failed: spawn ENOENT cwd /a/b <n>');
    const reps = repeatedFailureWhys(jobs, Date.parse('2026-12-02T07:00:00Z'), 3);
    expect(reps).toEqual([{ why: 'launch failed: spawn ENOENT cwd /Users/x/elanous-hq/work/LAND-GRAPH <n>', count: 3, kinds: ['e4-evidence', 'land-run'], lastAt: '2026-12-02T07:06:00.000Z' }]);
    expect(repeatedFailureWhys(jobs, Date.parse('2026-12-02T08:00:00Z'), 3)).toEqual([]);
    expect(deskRepeatDiagnosis(reps[0]!).kind).toBe('infra');
    expect(deskRepeatDiagnosis(reps[0]!).cls).toBe('desk-launch-enoent');
    expect(deskRepeatDiagnosis({ why: 'timeout <n>m', count: 4 }).kind).toBe('unknown');
  });
});

describe('WORKSPACE-BY-NEED — ratchet: no folder in a loop\'s or job requester\'s name', () => {
  test('every loop agent (name · address) and every job requester name gets no workspace, and resolving them makes 0 folders', () => {
    const home = fresh('wbn-ratchet-');
    const hq = join(home, 'elanous-hq');
    mkdirSync(hq);
    const names = new Set<string>(['land-graph', 'GATE-DESK', 'JUDGE-BUTLER', 'TRAIN-MANAGER', 'LAND-STEWARD', 'OP', 'CLAUDE-OP', 'cli']);
    const agentsDir = join(REPO, 'graphs/loop-agents');
    for (const d of readdirSync(agentsDir)) {
      const f = join(agentsDir, d, 'agent.yaml');
      if (!existsSync(f)) continue;
      const doc = parseYaml(readFileSync(f, 'utf8')) as { manifest?: { name?: string }; identity?: { address?: string; id?: string } };
      for (const n of [doc.manifest?.name, doc.identity?.address, doc.identity?.id]) if (n) names.add(n);
    }
    expect(names.size).toBeGreaterThan(20);
    const policy = loadSeatRoles();
    const withWorkspace = [...names].filter((n) => seatWorkspaceOf(n, policy) !== 'none');
    expect(withWorkspace).toEqual([]);
    for (const n of names) {
      expect(resolveHandWorkRoots({ seat: n, cwd: hq, hqRoot: hq, homeDir: home, ensureDirs: true, kind: 'job' })).toBeNull();
      expect(resolveHandWorkRoots({ cwd: undefined, env: { ELANOUS_TRACK: n }, hqRoot: hq, homeDir: home, ensureDirs: true })).toBeNull();
    }
    expect(listAll(hq)).toEqual([]);
  });
});
