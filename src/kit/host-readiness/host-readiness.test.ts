// HOST-READINESS-GATE — the pure parts: policy · probe · judge · the admission check · the health-transition rule · row dedupe.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadHostTagSchema } from '../resource-facts/host-tags.js';
import { planHostWrite } from '../../resource-ledger/host-registry.js';
import {
  judgeReadiness, liveReadinessGate, loadReadinessPolicy, nodeMajor, parseProbe, parseReadinessPolicy, probeScript, readinessBlocks, readinessCurrent,
  readinessPolicyPath, readinessRowOf, type ReadinessRow,
} from './index.js';
import { rowFor, sweepReadiness, sweepTargets } from './live.js';
import { sweepStep, verifyStep } from '../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import type { HostFact } from '../resource-facts/types.js';

const P = loadReadinessPolicy();
const GOOD = { os: 'Linux', arch: 'aarch64', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0', tailnet: 'ok', repo: '/srv/w/source/elanous-agent',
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
    expect(s).toContain('M=; if [ -n "$R" ] && [ -d "$R/node_modules" ]; then M="$R"; fi');
    expect(s).not.toMatch(/install|tar |curl /u);   // the probe changes nothing on the host
  });
});

describe('judge', () => {
  test('the 12-18 spot (bun, no node, nothing installed) is not ready on node ⊕ node_modules', () => {
    const j = judgeReadiness(parseProbe(Object.entries({ ...GOOD, node: '', modules: '', native: 'skip' }).map(([k, v]) => `${k}=${v}`).join('\n')), P, 1);
    expect(j.verdict).toBe('not-ready');
    expect(j.failed).toEqual(['node', 'node_modules']);
  });
  test('a node below the minimum major · low disk · clock skew each fail · a full host is ready', () => {
    expect(judgeReadiness({ ...GOOD, node: 'v18.19.1' }, P, 0).failed).toEqual(['node']);
    expect(judgeReadiness({ ...GOOD, disk_free_kb: String(5 * 1048576) }, P, 0).failed).toEqual(['disk']);
    expect(judgeReadiness(GOOD, P, P.maxSkewS + 1).failed).toEqual(['clock']);
    expect(judgeReadiness(GOOD, P, 0)).toMatchObject({ verdict: 'ready', failed: [] });
    expect(nodeMajor('v26.13.0')).toBe(26);
  });
});

describe('admission (resource-facts eligibility calls this)', () => {
  const at = '2026-12-19T00:00:00.000Z';
  test('a new disposable host with no row is held · a permanent host keeps its admission until measured', () => {
    expect(readinessBlocks({ host: 'spot-aws-x', preemptible: true }, 'pregate', P, null)).toContain('readiness unmeasured');
    expect(readinessBlocks({ host: 'msb-like', preemptible: false }, 'pregate', P, null)).toBeNull();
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
    const prev = { verdict: 'ready' as const, at: '2026-12-19T00:00:00.000Z', failed: [] };
    expect(rowFor({ ...base, outcome: 'ready' }, { readiness: prev }, '2026-12-19T00:05:00.000Z')).toBeNull();
    expect(rowFor({ ...base, outcome: 'not-ready', failed: ['disk'] }, { readiness: prev }, '2026-12-19T00:05:00.000Z')?.verdict).toBe('not-ready');
    expect(rowFor({ ...base, outcome: 'ready' }, { readiness: prev, registryHealthAt: '2026-12-19T00:01:00.000Z' }, '2026-12-19T00:05:00.000Z')?.at).toBe('2026-12-19T00:05:00.000Z');
    expect(rowFor({ ...base, outcome: 'unreachable' }, undefined, '2026-12-19T00:05:00.000Z')).toBeNull();
  });
  test('r1d: the row carries the probe START time — a health change during the probe voids it', () => {
    const row = rowFor({ ...base, outcome: 'ready', measuredAt: '2026-12-19T00:05:00.000Z' }, undefined)!;
    expect(row.at).toBe('2026-12-19T00:05:00.000Z');
    expect(readinessCurrent({ readiness: row, registryHealthAt: '2026-12-19T00:05:20.000Z' })).toBeUndefined();
  });
  test('targets = active non-HQ workers the pulse does not call unhealthy', () => {
    const h = (over: Partial<HostFact>): HostFact => ({ host: 'x', roles: ['gate'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', ...over });
    expect(sweepTargets([h({ host: 'a' }), h({ host: 'hq', hq: true }), h({ host: 'down', health: 'unhealthy' }), h({ host: 'svc', roles: [] })]).map(x => x.host)).toEqual(['a']);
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
});
