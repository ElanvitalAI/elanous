// HOST-READINESS-GATE — the pure parts: policy · probe · judge · the admission check · the health-transition rule · row dedupe.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadHostTagSchema } from '../resource-facts/host-tags.js';
import { planHostWrite } from '../../resource-ledger/host-registry.js';
import {
  judgeReadiness, liveReadinessGate, loadReadinessPolicy, nodeMajor, parseProbe, parseReadinessPolicy, probeScript, readinessBlocks, readinessCurrent,
  readinessPolicyPath, readinessReplaceOf, readinessRowOf, type ReadinessRow,
} from './index.js';
import { rowFor, sweepReadiness, sweepTargets } from './live.js';
import { readinessPending } from './inflight.js';
import { sweepStep, verifyStep } from '../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import type { HostFact } from '../resource-facts/types.js';

test('early and final sweep reports retain a failed gap handoff beside the written row', async () => {
  const root = mkdtempSync(join(tmpdir(), 'readiness-side-failure-'));
  try {
    const blocked = join(root, 'not-a-directory');
    writeFileSync(blocked, 'blocked');
    const now = new Date('2026-12-19T00:00:00.000Z');
    const host: HostFact = { host: 'worker', roles: ['gate'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger' };
    const early: import('./live.js').SweepReport[] = [];
    const result = await sweepReadiness({ policy: loadReadinessPolicy(), done: null, hosts: [host], inboxRoot: blocked, now: () => now, writeRows: () => 1,
      report: r => { early.push(r); }, ssh: async () => ({ status: 0, stdout: 'os=Linux\narch=aarch64\nbun=1.3.4\nnode=v26.0.0\ngit=git version 2.43.0\ntailnet=ok\nrepo=/work\nmodules=/work\nnative=ok\ndisk_free_kb=209715200\nmem_total_kb=33554432\nepoch=1797638400\n', stderr: '', startMs: 0, endMs: 1 }) });
    expect(result.started).toBe(1);
    expect(result.written).toBe(1);
    expect(result.sideFailed?.[0]).toContain('worker: capability gap handoff unavailable');
    expect(early[0]?.sideFailed?.[0]).toContain('worker: capability gap handoff unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const P = loadReadinessPolicy();
const GOOD = { os: 'Linux', arch: 'aarch64', bun: '1.3.4', server_bun: P.serverBunVersion, node: 'v25.8.2', git: 'git version 2.43.0', tailnet: 'ok', repo: '/srv/w/source/elanous-agent',
  modules: '/srv/w/source/elanous-agent', native: 'ok', disk_free_kb: String(200 * 1048576), mem_total_kb: String(32 * 1048576), epoch: '1797627893' };

describe('HOST-READINESS-GATE policy', () => {
  test('legacy policy override keeps the live pregate check for unmeasured relay hosts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'legacy-readiness-'));
    const previous = process.env.ELANOUS_HOST_READINESS_POLICY;
    try {
      const path = join(dir, 'policy.yaml');
      const legacy = readFileSync(readinessPolicyPath(), 'utf8').replace(/^ +recovery_debounce_s:.*$/mu, '');
      writeFileSync(path, legacy);
      process.env.ELANOUS_HOST_READINESS_POLICY = path;
      const { policy } = liveReadinessGate();
      expect(readinessBlocks({ host: 'legacy', preemptible: true }, 'pregate', policy, null)).toContain('unmeasured');
      expect(policy?.sweep.recoveryDebounceS).toBe(120);
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_HOST_READINESS_POLICY;
      else process.env.ELANOUS_HOST_READINESS_POLICY = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('the shipped policy parses, the gate is live and covers every placement lane', () => {
    expect(P.gate.on).toBe(true);
    for (const p of ['pregate', 'tsc', 'test-run', 'ta-launch', 'hand-placement']) expect(P.gate.purposes).toContain(p);
    expect(P.gate.requireRow.relay).toBe(true);
    expect(Number.isInteger(P.nodeMinMajor) && P.nodeMinMajor === nodeMajor(`v${P.nodeMinMajor}.0.0`)).toBe(true);
  });
  test('the policy carries no repair section (EDGE HOST-READINESS-AUTO-REPAIR) and refuses a word that could smuggle shell', () => {
    const text = readFileSync(readinessPolicyPath(), 'utf8');
    expect(text).not.toMatch(/^(repair|node|quarantine):/mu);
    expect(parseReadinessPolicy(text.replace('paths: [source/elanous-agent', 'paths: [source/x;rm -rf ~')).errors.join(' ')).toContain('checks.repo.paths');
  });
  test('the probe runs with the pregate PATH prefix, asks every check, and judges node_modules in the checkout it picked', () => {
    const s = probeScript(P);
    expect(s.split('\n')[0]).toBe(`PATH="${P.sweep.pathPrefix}:$PATH"; export PATH`);
    for (const k of ['bun=', 'node=', 'git=', 'tailnet=', 'repo=', 'modules=', 'native=', 'disk_free_kb=', 'mem_total_kb=', 'epoch=']) expect(s).toContain(k);
    expect(s).toContain("require('node-pty');");
    expect(s).toContain('echo pty_spawn=missing:node_modules');
    expect(s).toContain('echo pty_spawn=missing:node-pty');
    expect(s).toContain('M=; if [ -n "$R" ] && [ -d "$R/node_modules" ]; then M="$R"; fi');
    expect(s).not.toMatch(/\binstall\b|tar |curl /u);   // the probe changes nothing on the host
  });
  // The Macs run the probe with zsh, which ends a script at a pattern that matches no file (12-29: three Macs «not ready» at one sweep).
  test('the probe reaches its last line in every shell a host has, also where a pattern matches no file', () => {
    const home = mkdtempSync(join(tmpdir(), 'probe-shell-'));
    try {
      for (const tool of ['gh', 'codex', 'eln', 'elanous', 'docker', 'tailscale']) writeFileSync(join(home, tool), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      const script = probeScript({ ...P, sweep: { ...P.sweep, pathPrefix: home } });
      const answered = ['bash', 'zsh'].filter(shell => Bun.which(shell)).map(shell => {
        const r = spawnSync(shell, ['-c', script], { env: { PATH: '/usr/bin:/bin', HOME: home, LANG: 'C' }, encoding: 'utf8' });
        const said = parseProbe(r.stdout);
        return { shell, epoch: /^\d+$/.test(said.epoch ?? ''), memory: Number(said.mem_total_kb) > 0, stopped: /no matches found/.test(r.stderr) };
      });
      expect(answered.length).toBeGreaterThan(0);
      for (const a of answered) expect(a).toEqual({ shell: a.shell, epoch: true, memory: true, stopped: false });
    } finally { rmSync(home, { recursive: true, force: true }); }
  }, 60_000); // not-policy: test bound for two whole probes
});

describe('judge', () => {
  test('Windows base readiness does not require the POSIX native PTY probe', () => {
    const windows = { ...P, required: P.windows!.required };
    const probe = { ...GOOD, os: 'Windows', arch: 'AMD64', platform_tag: 'ok', defender: 'ok', long_paths: 'ok', head_epoch: '1797627893' };
    const healthy = judgeReadiness(probe, windows, 0, 1797627893);
    expect(healthy.verdict).toBe('ready');
    expect(healthy.failed).toEqual([]);
    const unsafe = judgeReadiness({ ...probe, defender: 'unknown' }, windows, 0, 1797627893);
    expect(unsafe.verdict).toBe('not-ready');
    expect(unsafe.failed).toEqual(['defender']);
    expect(judgeReadiness({ ...GOOD, pty_spawn: 'missing:node-pty' }, P, 0).failed).toContain('pty_spawn');
  });
  test('SPOT-READY-REQUIRES-DEPS-INSTALLED: no node_modules fails pty_spawn instead of leaving it unmeasured', () => {
    const j = judgeReadiness(parseProbe(Object.entries({ ...GOOD, modules: '', native: 'skip' }).map(([k, v]) => `${k}=${v}`).join('\\n') + '\\npty_spawn=missing:node_modules'), P, 0);
    expect(j.verdict).toBe('not-ready');
    expect(j.failed).toContain('node_modules');
    expect(j.checks.find(c => c.id === 'pty_spawn')).toMatchObject({ ok: false, required: true });
    const loaded = judgeReadiness({ ...GOOD, pty_spawn: 'missing:node-pty' }, P, 0);
    expect(loaded.checks.find(c => c.id === 'pty_spawn')?.ok).toBe(false);
    expect(judgeReadiness({ ...GOOD, pty_spawn: 'ok' }, P, 0).checks.find(c => c.id === 'pty_spawn')?.ok).toBe(true);
  });
  test('the 12-18 spot (bun, no node, nothing installed) is not ready on node ⊕ node_modules', () => {
    const j = judgeReadiness(parseProbe(Object.entries({ ...GOOD, node: '', modules: '', native: 'skip' }).map(([k, v]) => `${k}=${v}`).join('\n')), P, 1);
    expect(j.verdict).toBe('not-ready');
    expect(j.failed).toEqual(['node', 'node_modules', 'pty_spawn']);
  });
  test('a node below the minimum major · low disk · clock skew each fail · a full host is ready', () => {
    expect(judgeReadiness({ ...GOOD, node: 'v18.19.1', pty_spawn: 'ok' }, P, 0).failed).toEqual(['node']);
    expect(judgeReadiness({ ...GOOD, disk_free_kb: String(5 * 1048576), pty_spawn: 'ok' }, P, 0).failed).toEqual(['disk']);
    expect(judgeReadiness({ ...GOOD, pty_spawn: 'ok' }, P, P.maxSkewS + 1).failed).toEqual(['clock']);
    expect(judgeReadiness({ ...GOOD, pty_spawn: 'ok' }, P, 0)).toMatchObject({ verdict: 'ready', failed: [] });
    expect(nodeMajor('v26.13.0')).toBe(26);
  });
});

describe('admission (resource-facts eligibility calls this)', () => {
  const at = '2026-12-19T00:00:00.000Z';
  test('a new disposable host with no row is held · a permanent host keeps its admission until measured', () => {
    expect(readinessBlocks({ host: 'spot-aws-x', preemptible: true }, 'pregate', P, null)).toContain('readiness unmeasured');
    expect(readinessBlocks({ host: 'msb-like', preemptible: false }, 'pregate', P, null)).toBeNull();
  });
  test('only a measured other Bun closes a server: a ready row from before the check, or an unread version, does not', () => {
    const beforeTheCheck = { verdict: 'ready' as const, at, failed: [], passed: ['base', 'bun'] };
    for (const p of ['pregate', 'full-gate', 'tsc', 'test-run', 'ta-launch']) expect(readinessBlocks({ host: 'fixed', paid: true, readiness: beforeTheCheck }, p, P, null)).toBeNull();
    const judged = (server_bun?: string) => { const { server_bun: _, ...rest } = GOOD; return judgeReadiness({ ...rest, native: 'ok', pty_spawn: 'ok', ...(server_bun ? { server_bun } : {}) }, P, 0); };
    expect(judged('1.4.2').failed).toContain('server_bun');
    expect([judged().failed.includes('server_bun'), judged().passed.includes('server_bun')]).toEqual([false, false]);
    expect([judged(P.serverBunVersion).failed.includes('server_bun'), judged(P.serverBunVersion).passed.includes('server_bun')]).toEqual([false, true]);
  });
  test('a returning host (onboarding) is held in every lane even with a ready row from before it left', () => {
    const old = { verdict: 'ready' as const, at: '2026-12-10T00:00:00.000Z', failed: [] };
    for (const p of P.gate.purposes) expect(readinessBlocks({ host: 'back-again', registryHealth: 'onboarding', readiness: old }, p, P, null)).toContain('registry health onboarding');
  });
  test('OP 12-19: a ready row measured before the registry health changed is void · one measured after counts', () => {
    const row = { verdict: 'ready' as const, at, failed: [] };
    const before = { host: 'msb-like', readiness: row, registryHealthAt: '2026-12-19T00:05:00.000Z' };
    expect(readinessCurrent(before)).toBeUndefined();
    expect(readinessBlocks(before, 'tsc', P, null)).toContain('readiness void');
    expect(readinessBlocks({ ...before, registryHealthAt: '2026-12-18T23:55:00.000Z' }, 'tsc', P, null)).toBeNull();
  });
  test('the verdict decides once a row exists · gate off or an ungated purpose admits', () => {
    expect(readinessBlocks({ host: 'h', readiness: { verdict: 'ready', at, failed: [] } }, 'tsc', P, null)).toBeNull();
    expect(readinessBlocks({ host: 'h', readiness: { verdict: 'not-ready', at, failed: ['node'] } }, 'tsc', P, null)).toBe('readiness not-ready: node');
    expect(readinessBlocks({ host: 'spot-aws-x', preemptible: true }, 'pregate', { ...P, gate: { ...P.gate, on: false } }, null)).toBeNull();
    expect(readinessBlocks({ host: 'spot-aws-x', preemptible: true }, 'burst', P, null)).toBeNull();
  });
  test('a malformed meta.readiness reads as absent', () => {
    expect(readinessRowOf({ verdict: 'maybe', at })).toBeUndefined();
    expect(readinessRowOf({ verdict: 'not-ready', at, failed: ['node'], kind: 'relay' })).toMatchObject({ verdict: 'not-ready', kind: 'relay' });
  });
});

test('the registry stamps registryHealthAt on every health change (the transition the gate compares against)', () => {
  const schema = loadHostTagSchema();
  const cur = { host: 'h1', kind: 'host' as const, registered: true, tags: ['role:gate'], state: 'active', health: 'onboarding', guardian: {} };
  const plan = planHostWrite(cur, { op: 'set', host: 'h1', by: 'GUARDIAN', reason: 'onboarded', health: 'ready' }, schema, '2026-12-19T01:00:00.000Z');
  const ev = plan.events[0] as { actor: { meta: Record<string, unknown> } };
  expect(ev.actor.meta.registryHealthAt).toBe('2026-12-19T01:00:00.000Z');
  const same = planHostWrite({ ...cur, health: 'ready' }, { op: 'tag', host: 'h1', by: 'GUARDIAN', reason: 'tag', addTags: ['role:test'] }, schema, '2026-12-19T02:00:00.000Z');
  expect((same.events[0] as { actor: { meta: Record<string, unknown> } }).actor.meta.registryHealthAt).toBeUndefined();
});

describe('sweep rows', () => {
  const base = { host: 'spot-a', kind: 'relay' as const, failed: [], checks: [], why: 'ok', measuredAt: '2026-12-19T00:05:00.000Z' };
  test('an unchanged verdict within the refresh window writes nothing · a change writes · a void row never suppresses a fresh one', () => {
    const prev = { verdict: 'ready' as const, at: '2026-12-19T00:04:00.000Z', failed: [] };
    expect(rowFor({ ...base, outcome: 'ready' }, { readiness: prev }, P)).toBeNull();
    expect(rowFor({ ...base, outcome: 'not-ready', failed: ['disk'] }, { readiness: prev }, P)?.verdict).toBe('not-ready');
    expect(rowFor({ ...base, outcome: 'ready' }, { readiness: prev, registryHealthAt: '2026-12-19T00:04:30.000Z' }, P)?.at).toBe('2026-12-19T00:05:00.000Z');
    expect(rowFor({ ...base, outcome: 'unreachable' }, undefined, P)).toBeNull();
  });
  test('r1d: the row carries the probe START time — a health change during the probe voids it', () => {
    const row = rowFor({ ...base, outcome: 'ready', measuredAt: '2026-12-19T00:05:00.000Z' }, undefined, P)!;
    expect(row.at).toBe('2026-12-19T00:05:00.000Z');
    expect(readinessCurrent({ readiness: row, registryHealthAt: '2026-12-19T00:05:20.000Z' })).toBeUndefined();
  });
  test('targets = active non-HQ workers the pulse does not call unhealthy', () => {
    const h = (over: Partial<HostFact>): HostFact => ({ host: 'x', roles: ['gate'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', ...over });
    expect(sweepTargets([h({ host: 'a' }), h({ host: 'hq', hq: true }), h({ host: 'down', health: 'unhealthy' }), h({ host: 'svc', roles: [] })]).map(x => x.host)).toEqual(['a']);
    // DOWN-SERVER-COMES-BACK: closed as «down» in the registry, and its load was read a minute ago.
    const now = Date.parse('2026-12-29T06:00:00Z'), closed = (host: string, min: number) => h({ host, health: 'unhealthy', registryHealth: 'down', loadAt: new Date(now - min * 60_000).toISOString() });
    expect(sweepTargets([closed('answers', 1), closed('silent', 600)], undefined, now).map(x => x.host)).toEqual(['answers']);
  });
  test('SPOT-NOT-READY-REPLACE-AGE: repeated not-ready sweeps preserve first not-ready time until replace_after_min, and ready clears it', () => {
    const gate = liveReadinessGate(Date.parse('2026-12-22T00:00:00.000Z'), []);
    const policy = gate.policy!;
    const contract = gate.contract!;
    const t0 = '2026-12-22T00:00:00.000Z';
    const t8 = '2026-12-22T00:08:00.000Z';
    const t15 = '2026-12-22T00:15:00.000Z';
    const t20 = '2026-12-22T00:20:00.000Z';
    const t22 = '2026-12-22T00:22:00.000Z';
    const spot: HostFact = { host: 'spot-age-1', roles: ['gate'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', preemptible: true };
    const r0 = rowFor({ ...base, host: 'spot-age-1', outcome: 'not-ready', failed: ['node'], measuredAt: t0 }, spot, policy)!;
    expect(r0.notReadySince).toBe(t0);
    // Past half-life (7m30s): row is refreshed (at=t8), but notReadySince stays t0
    const r8 = rowFor({ ...base, host: 'spot-age-1', outcome: 'not-ready', failed: ['node'], measuredAt: t8 }, { ...spot, readiness: r0 }, policy)!;
    expect(r8.at).toBe(t8);
    expect(r8.notReadySince).toBe(t0);
    expect(readinessReplaceOf([{ ...spot, readiness: r8 }], gate.done, contract, Date.parse(t8))).toEqual({});
    // At 15m (replace_after_min): row is refreshed (at=t15), notReadySince stays t0, and spot becomes eligible for replacement
    const r15 = rowFor({ ...base, host: 'spot-age-1', outcome: 'not-ready', failed: ['node'], measuredAt: t15 }, { ...spot, readiness: r8 }, policy)!;
    expect(r15.at).toBe(t15);
    expect(r15.notReadySince).toBe(t0);
    expect(Object.keys(readinessReplaceOf([{ ...spot, readiness: r15 }], gate.done, contract, Date.parse(t15)))).toEqual(['spot-age-1']);
    // Returning to ready clears notReadySince; a subsequent not-ready starts a fresh timestamp
    const r20 = rowFor({ ...base, host: 'spot-age-1', outcome: 'ready', failed: [], measuredAt: t20 }, { ...spot, readiness: r15 }, policy)!;
    expect(r20.notReadySince).toBeUndefined();
    const r22 = rowFor({ ...base, host: 'spot-age-1', outcome: 'not-ready', failed: ['disk'], measuredAt: t22 }, { ...spot, readiness: r20 }, policy)!;
    expect(r22.notReadySince).toBe(t22);
    expect(readinessReplaceOf([{ ...spot, readiness: r22 }], gate.done, contract, Date.parse(t22))).toEqual({});
  });
});

test('the sweep recipe clock covers the probe waves', () => {
  const recipes = readFileSync(join(resolve(import.meta.dir, '../../..'), 'graphs/triggers/recipes.yaml'), 'utf8');
  const recipeMs = Number(/host-readiness-sweep:\n[^\n]*\n\s*timeout_ms: (\d+)/u.exec(recipes)?.[1]);
  expect(recipeMs).toBeGreaterThanOrEqual(5 * P.sweep.probeTimeoutS * 1000);
});

describe('checklist ⑥ ⑦ — read failure writes nothing · a failed write is retried next sweep only for that host', () => {
  const ready = ['os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0', 'tailnet=ok', 'repo=/srv/w/r', 'modules=/srv/w/r', 'native=ok',
    `disk_free_kb=${200 * 1048576}`, `mem_total_kb=${32 * 1048576}`].join('\n');
  const fact = (host: string, over: Partial<HostFact> = {}): HostFact => ({ host, roles: ['gate'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', preemptible: true, ...over });
  const ssh = async () => ({ status: 0, stdout: `${ready}\nepoch=${Math.round(Date.now() / 1000)}`, stderr: '', startMs: Date.now(), endMs: Date.now() });
  test('⑥ the registry unreadable → no probe · no row · the reason observed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hr-read-fail-'));
    try {
      let wrote = 0; let probed = 0;
      const out = await sweepStep(root, { loadHosts: () => { throw new Error('ledger lock refused'); }, ssh: async () => { probed++; return ssh(); }, writeRows: rs => { wrote += rs.length; return rs.length; } });
      expect(out).toMatchObject({ outcome: 'error', written: 0 });
      expect(String(out.error)).toContain('host registry unreadable');
      expect([wrote, probed]).toEqual([0, 0]);
      expect(readFileSync(join(root, 'host-readiness', 'sweep.jsonl'), 'utf8')).toContain('ledger lock refused');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('⑦ one host\'s write throws → the other lands · the failed one is written exactly once on the next sweep', async () => {
    const rows = new Map<string, unknown>(); let failA = true; const calls: string[] = [];
    const d = (hosts: HostFact[]) => ({ policy: P, done: null, hosts, ssh, now: () => new Date(),
      writeRows: (rs: readonly { host: string; row: ReadinessRow }[]) => { for (const r of rs) { calls.push(r.host); if (r.host === 'a' && failA) { failA = false; throw new Error('lock busy'); } rows.set(r.host, r.row); } return rs.length; } });
    const first = await sweepReadiness(d([fact('a'), fact('b')]));
    expect(first.writeFailed.map(x => x.split(':')[0])).toEqual(['a']);
    expect([...rows.keys()]).toEqual(['b']);
    const second = await sweepReadiness(d([fact('a'), fact('b', { readiness: rows.get('b') as ReadinessRow })]));
    expect(second.changed).toEqual(['a']);
    expect(calls.filter(h => h === 'a')).toHaveLength(2);
    expect(calls.filter(h => h === 'b')).toHaveLength(1);
  });
  test('a not-ready row that could not be written (an old ready row stays) fails the run and its judge', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hr-write-fail-'));
    try {
      const old = { verdict: 'ready' as const, at: '2026-12-19T00:00:00.000Z', failed: [] };
      const noNode = async () => ({ status: 0, stdout: `${ready.replace('node=v25.8.2', 'node=')}\nepoch=${Math.round(Date.now() / 1000)}`, stderr: '', startMs: Date.now(), endMs: Date.now() });
      const out = await sweepStep(root, { hosts: [fact('a', { readiness: old })], ssh: noNode, writeRows: () => { throw new Error('ledger lock busy'); } });
      expect(out).toMatchObject({ outcome: 'fail', written: 0 });
      expect((out.writeFailed as string[])[0]).toContain('ledger lock busy');
      const v = verifyStep(root, Date.now() - 60_000);
      expect(v).toMatchObject({ outcome: 'fail' });
      expect(String(v.why)).toContain('verdict rows not written');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('injected hosts do not read the live origin tip', async () => {
    if (process.platform === 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'hr-injected-tip-'));
    const prior = process.env.PATH;
    const marker = join(root, 'git-called');
    try {
      writeFileSync(join(root, 'git'), `#!/bin/sh\ncase "$*" in *'show -s --format=%ct refs/remotes/origin/main'*) echo called > '${marker}' ;; esac\nexit 1\n`, { mode: 0o755 });
      process.env.PATH = `${root}:${prior ?? ''}`;
      const out = await sweepStep(root, { hosts: [fact('a')], ssh, writeRows: rows => rows.length });
      expect(out).toMatchObject({ outcome: 'ok', measured: 1, written: 1 });
      expect(() => readFileSync(marker, 'utf8')).toThrow();
    } finally {
      if (prior === undefined) delete process.env.PATH; else process.env.PATH = prior;
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('a failed verdict write stays held after the early report and clears on the next sweep', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hr-report-hold-'));
    try {
      let during = false;
      const deps = { policy: P, done: null, hosts: [fact('a')], ssh, holds: true };
      const first = await sweepStep(root, { ...deps, writeRows: () => { throw new Error('ledger lock busy'); },
        afterReport: async () => { during = readinessPending('a', root); } });
      expect(first.outcome).toBe('fail');
      expect(during).toBe(true);
      expect(readinessPending('a', root)).toBe(true);
      expect(JSON.parse(readFileSync(join(root, 'host-readiness', 'pending.json'), 'utf8')).a.why).toBe('verdict-write-failed');
      expect(readinessPending('b', root)).toBe(false);
      const second = await sweepStep(root, { ...deps, writeRows: rows => rows.length });
      expect(second.outcome).toBe('ok');
      expect(readinessPending('a', root)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('an injected sweep observes tabs only when the tab roots are provided', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hr-injected-tabs-'));
    try {
      const scripts: string[] = [];
      const probe = async (_host: string, script: string) => { scripts.push(script); return ssh(); };
      const deps = { policy: P, done: null, hosts: [fact('a')], ssh: probe, writeRows: (rows: readonly unknown[]) => rows.length };
      await sweepStep(root, deps);
      await sweepStep(root, { ...deps, tabRoots: { root, seatRoot: root } });
      expect(scripts).toHaveLength(2);
      expect(scripts[0]).not.toContain('hand_tab=');
      expect(scripts[1]).toContain('hand_tab=');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('an injected sweep reports before its continuation runs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hr-report-hook-'));
    try {
      let observed: unknown;
      const out = await sweepStep(root, {
        policy: P, done: null, hosts: [fact('a')], ssh, now: () => new Date(), writeRows: rows => rows.length,
        afterReport: async () => { observed = JSON.parse(readFileSync(join(root, 'host-readiness', 'last.json'), 'utf8')); },
      });
      expect(out).toMatchObject({ outcome: 'ok', measured: 1, written: 1 });
      expect(observed).toMatchObject({ measured: 1, written: 1 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

test('a started sweep reserves the next wave before a probe can hang', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hr-cursor-cut-'));
  const policy = { ...P, sweep: { ...P.sweep, concurrency: 1, startWithinS: 0.1, endsWithinS: 0.2 } };
  const hosts: HostFact[] = ['a', 'b'].map(host => ({ host, roles: ['gate'], paid: true, paidApproved: true,
    hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', preemptible: true }));
  try {
    const calls: string[] = [];
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const running = sweepStep(root, { policy, hosts, ssh: async host => {
      calls.push(host); entered(); return new Promise(() => {});
    }, writeRows: () => 1 });
    await started;
    expect(calls).toEqual(['a']);
    expect(readFileSync(join(root, 'host-readiness', 'next-host'), 'utf8')).toBe('b');
    await running;
    const next: string[] = [];
    const ssh = async () => ({ status: 0, stdout: `os=Linux\narch=aarch64\nbun=1.3.4\nnode=v25.8.2\ngit=git version 2.43.0\ntailnet=ok\nrepo=/srv/w/r\nmodules=/srv/w/r\nnative=ok\ndisk_free_kb=209715200\nmem_total_kb=33554432\nepoch=${Math.round(Date.now() / 1000)}`, stderr: '', startMs: Date.now(), endMs: Date.now() });
    await sweepStep(root, { policy, hosts, ssh: async host => { next.push(host); return ssh(); }, writeRows: rows => rows.length });
    expect(next[0]).toBe('a'); // the completed report explicitly owes the interrupted host first
    const resumed = JSON.parse(readFileSync(join(root, 'host-readiness', 'last.json'), 'utf8'));
    expect(resumed.measured).toBeGreaterThan(0);
    expect(resumed.writeFailed).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('readiness deadline includes time before the sweep', async () => {
  const policy = { ...P, sweep: { ...P.sweep, startWithinS: 1, endsWithinS: 2 } };
  let asked = 0;
  const report = await sweepReadiness({ policy, done: null, hosts: [{ host: 'late', roles: ['gate'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', preemptible: true }],
    began: Date.now() - 1500, now: () => new Date(), tipEpoch: null,
    ssh: async () => { asked++; throw new Error('should not ask'); }, writeRows: () => 0 });
  expect(asked).toBe(0);
  expect(report.left).toEqual(['late']);
});

test('root safety is measured separately from work capacity and fails closed', () => {
  const policy = { ...P, required: new Set([...P.required, 'root_disk' as const]) };
  const check = (root: string) => judgeReadiness({ ...GOOD, pty_spawn: 'ok', disk_free_kb: '191889408', root_free_kb: root }, policy, 0);
  expect(check('53477376').checks.find(c => c.id === 'root_disk')?.ok).toBe(true);
  expect(check('4194304').failed).toContain('root_disk');
  expect(check('').failed).toContain('root_disk');
  expect(check('4194304').checks.find(c => c.id === 'disk')?.ok).toBe(true);
});
