import { describe, expect, test } from 'bun:test';
import { rollout } from './rollout.js';
import { readFileSync } from 'node:fs';
import { laneBlocks, laneRequires, parseReadinessContract, PROBES, readinessContractPath, semver } from './contract.js';
import { judgeReadiness, loadReadinessPolicy, readinessBlocks, readinessRemedy, readinessReplaceOf, type ReadinessHostFact } from './index.js';

const shipped = parseReadinessContract(readFileSync(readinessContractPath(), 'utf8'));

describe('RESOURCE-READINESS-CONTRACT', () => {
  test('the shipped contract parses and names only registered probe functions for enforced kinds', () => {
    expect(shipped.errors).toEqual([]);
    const c = shipped.contract!;
    for (const lane of ['release-prepare', 'ta-launch', 'hand-placement', 'pregate']) expect(laneRequires(c, lane).has('base')).toBe(true);
    for (const required of c.lanes.values()) for (const id of required) expect(PROBES[c.checks.get(id)!]).toBeDefined();
    expect([...laneRequires(c, 'release-prepare')].sort()).toEqual(['base', 'gh', 'git_identity', 'work_tree']);
  });

  test('a setting of one tree in the shared config fails the git identity check', () => {
    const of = (extra: Record<string, string>) => readinessBlocks(host({ ...baseLines, work_tree: 'true', git_name: 'w', git_email: 'w@x', eln_version: '0.4.22', ...extra }),
      'release-prepare', policy, null, shipped.contract) ?? '';
    expect(of({ git_shared_stray: '' })).not.toContain('git_identity');
    expect(of({ git_shared_stray: 'core.worktree,core.bare' })).toContain('git_identity');
  });

  test('a missing origin remote in the implementation checkout fails work_tree', () => {
    const of = (extra: Record<string, string>) => readinessBlocks(host({ ...baseLines, work_tree: 'true', git_name: 'w', git_email: 'w@x', eln_version: '0.4.22', ...extra }),
      'ta-launch', policy, null, shipped.contract);
    expect(of({ origin_url: '' })).toContain('work_tree');
    expect(of({ origin_url: 'https://github.com/joosung80/elanous-agent.git' })).toBeNull();
  });

  test('an unmeasured or unknown origin cannot admit an implementation checkout', () => {
    for (const origin_url of [undefined, '', 'unknown']) {
      const lines: Record<string, string> = { ...baseLines, work_tree: 'true', git_name: 'w', git_email: 'w@x', eln_version: '0.4.22' };
      if (origin_url === undefined) delete lines.origin_url; else lines.origin_url = origin_url;
      expect(readinessBlocks(host(lines), 'ta-launch', policy, null, shipped.contract)).toContain('work_tree');
    }
  });

  test('missing gh closes only the roles that require it, even with no lane contract supplied', () => {
    expect(policy.roleChecks).toEqual(shipped.contract!.roles);
    const f = host({ ...baseLines, gh: 'missing', work_tree: 'true', git_name: 'w', git_email: 'w@x', eln_version: '0.4.22' });
    for (const contract of [shipped.contract, null]) {
      for (const lane of ['hand-placement', 'review', 'release-prepare']) expect(readinessBlocks(f, lane, policy, null, contract)).toContain('gh');
      for (const lane of ['test-run', 'ta-launch']) expect(readinessBlocks(f, lane, policy, null, contract)).toBeNull();
    }
  });

  test('all placement profiles refer to readiness lanes and reject an invalid concentration limit', () => {
    const c = shipped.contract!;
    const actions = c.placement!.actions;
    expect(Object.keys(actions).sort()).toEqual(['cheap-check', 'fleet-goal', 'gate-pregate', 'hand-tab', 'mission', 'rail', 'release-prepare', 'review', 'test-shard']);
    for (const profile of Object.values(actions)) expect(laneRequires(c, profile.runtime).has('base')).toBe(true);
    const text = readFileSync(readinessContractPath(), 'utf8');
    expect(parseReadinessContract(text.replace(/max_lead: .+/, 'max_lead: 0')).contract).toBeNull();
  });

  test('an enforced kind whose check has no probe function is refused (no declared-only gate)', () => {
    const text = 'checks: { x: { probe: probeNothing } }\neln_version: { max_patch_lag: 1 }\nkinds: { k: { enforced: true, requires: [x], lanes: [ta-launch] } }';
    expect(parseReadinessContract(text).errors.join(' ')).toContain('no probe function');
    expect(parseReadinessContract(text.replace('probeNothing', "'git config user.name'")).errors.join(' ')).toContain('no shell');
  });

  test('mirror age threshold is policy controlled and missing or future timestamps fail closed', () => {
    const judge = PROBES.probeGateMirror as Exclude<typeof PROBES[string], 'base'>;
    const ctx = { hqVersion: null, maxPatchLag: shipped.contract!.maxPatchLag, mirrorMaxMainAgeS: 10 };
    const p = { gate_mirror: 'ok', gate_mirror_main: 'a'.repeat(40), gate_mirror_main_epoch: '100', gate_mirror_now: '110' };
    expect(judge(p, ctx).ok).toBe(true);
    expect(judge({ ...p, gate_mirror_now: '111' }, ctx)).toMatchObject({ ok: false, value: expect.stringContaining('age 11s') });
    expect(judge({ ...p, gate_mirror_now: '99' }, ctx).ok).toBe(false);
    expect(judge(p, { ...ctx, mirrorMaxMainAgeS: undefined }).ok).toBe(false);
    expect(judge({ ...p, gate_mirror: 'failed' }, ctx).ok).toBe(false);
    const text = readFileSync(readinessContractPath(), 'utf8');
    expect(parseReadinessContract(text.replace('max_main_age_s: 14400', 'max_main_age_s: 0')).contract).toBeNull();
  });

  test('semver reads the installed build line', () => {
    expect(semver('0.4.22-dev.0 261221_0718 3dd07c29')).toEqual([0, 4, 22]);
    expect(semver('')).toBeNull();
  });

  const policy = loadReadinessPolicy();
  const baseLines = { server_bun: policy.serverBunVersion, origin_url: 'https://example.invalid/repo.git', root_free_kb: '209715200', tailnet_name: 'ok', unheld: 'ok', gate_role: 'ok', gate_mirror: 'ok', gate_mirror_main: 'a'.repeat(40), gate_mirror_main_epoch: '1000', gate_mirror_now: '1001',
    impl_role: 'ok', worker_identity: 'ok', pty_spawn: 'ok', gh_auth: 'ok', brain_login: 'ok', gate_runtime: 'ok', gh: 'ok', codex: 'ok', epoch: '1', tailnet: 'ok', bun: '1.3', node: 'v26.1.0', git: 'git 2', repo: '/r', head_epoch: '1', modules: '/r', native: 'ok', disk_free_kb: String(200 * 1048576), mem_total_kb: String(32 * 1048576) };
  const role = { hqVersion: '0.4.22-dev.0', maxPatchLag: shipped.contract!.maxPatchLag, mirrorMaxMainAgeS: shipped.contract!.mirrorMaxMainAgeS };
  const host = (lines: Record<string, string>): ReadinessHostFact => {
    const j = judgeReadiness(lines, policy, 1, 1, role);
    return { host: 'h', readiness: { verdict: j.verdict, at: new Date().toISOString(), failed: j.failed, passed: j.passed } };
  };
  const block = (f: ReadinessHostFact, lane: string) => readinessBlocks(f, lane, policy, null, shipped.contract);

  test('a new spot without git identity is out of release-prepare and fleet lanes, still a gate candidate', () => {
    const f = host({ ...baseLines, work_tree: 'true', eln_version: '0.4.22' });
    expect(f.readiness!.verdict).toBe('ready');
    expect(block(f, 'release-prepare')).toContain('git_identity');
    expect(block(f, 'ta-launch')).toContain('git_identity');
    expect(block(f, 'pregate')).toBeNull();
  });

  test('mirrorless gate hosts cannot enter any gate lane even with zero canary evidence', () => {
    const gate = rollout(policy, shipped.contract!, null, [], Date.now());
    const f = host({ ...baseLines, gate_mirror: 'missing', work_tree: 'true', git_name: 'w', git_email: 'w@x', eln_version: '0.4.22' });
    for (const lane of ['cheap-check', 'pregate', 'full-gate', 'tsc', 'test-run', 'spot-shard'])
      expect(readinessBlocks(f, lane, gate.policy, null, gate.contract)).toContain('gate_mirror');
    expect(readinessBlocks(f, 'ta-launch', gate.policy, null, gate.contract)).toBeNull();
  });

  test('every check passed → candidate in every lane', () => {
    const f = host({ ...baseLines, work_tree: 'true', git_name: 'w', git_email: 'w@x', eln_version: '0.4.21' });
    for (const lane of ['release-prepare', 'ta-launch', 'hand-placement', 'pregate', 'test-run']) expect(block(f, lane)).toBeNull();
  });

  test('an installed version behind the HQ beyond the lag is out of the hand lane', () => {
    const f = host({ ...baseLines, work_tree: 'true', git_name: 'w', git_email: 'w@x', eln_version: '0.4.19' });
    expect(block(f, 'ta-launch')).toBeNull();
    expect(block(f, 'hand-placement')).toContain('eln_version');
    expect(block(f, 'release-prepare')).toBeNull();
  });

  test('at the jump from 0.4 to 0.5 a server one release away keeps its work, installed before the HQ or after it', () => {
    const lane = (hqVersion: string, eln_version: string) => {
      const j = judgeReadiness({ ...baseLines, work_tree: 'true', git_name: 'w', git_email: 'w@x', eln_version }, policy, 1, 1, { ...role, hqVersion });
      return laneBlocks({ passed: j.passed }, 'hand-placement', shipped.contract);
    };
    expect(lane('0.5.1', '0.4.34-dev.0')).toBeNull();
    expect(lane('0.5.2-dev.0', '0.4.34-dev.0')).toBeNull();
    expect(lane('0.4.34-dev.0', '0.5.2-dev.0')).toBeNull();
    expect(lane('0.5.2-dev.0', '0.4.32')).toContain('eln_version');
    expect(lane('0.6.1-dev.0', '0.5.2')).toContain('eln_version');
  });

  test('an unmeasured role check (HQ version unknown) holds like a failed one', () => {
    const unknownHq = { hqVersion: null, maxPatchLag: role.maxPatchLag };
    const j = judgeReadiness({ ...baseLines, work_tree: 'true', git_name: 'w', git_email: 'w@x', eln_version: '0.4.22' }, policy, 1, 1, unknownHq);
    expect(laneBlocks({ passed: j.passed }, 'hand-placement', shipped.contract)).toContain('eln_version');
    // a transition row (written before the contract · no passed) is left to the base gate until the next sweep rewrites it
    expect(laneBlocks({}, 'hand-placement', shipped.contract)).toBeNull();
  });

  test('12-21 gate host: the official pregate guard missing → out of pregate only (OFFICIAL_GUARD_MISSING)', () => {
    const f = host({ ...baseLines, gate_runtime: 'missing:elanous-hq/seat-state/OP/tools/hq-find-guard/bin/bun', work_tree: 'true', git_name: 'w', git_email: 'w@x', eln_version: '0.4.22' });
    expect(block(f, 'pregate')).toContain('gate_runtime');
    for (const lane of ['test-run', 'tsc', 'release-prepare', 'ta-launch']) expect(block(f, lane)).toBeNull();
  });

  test('a base not-ready host is out of a contract lane even outside gate.purposes', () => {
    const f = host({ ...baseLines, node: '', work_tree: 'true', git_name: 'w', git_email: 'w@x', eln_version: '0.4.22' });
    expect(block(f, 'release-prepare')).toContain('readiness not-ready');
  });
});

// SPOT-FIXED-READINESS-DIFF (대표 12-21 09:2x «스팟과 고정 VM 의 레디니스 차이»): spot = short trust · reclaim voids · replace;
// fixed-vm = long trust · repair first, replacement through the machine life graph.
describe('SPOT-FIXED-READINESS-DIFF', () => {
  const c = shipped.contract!;
  const policy = loadReadinessPolicy();
  const now = Date.parse('2026-12-21T10:00:00Z');
  const ago = (s: number) => new Date(now - s * 1000).toISOString();
  const ready = (at: string) => ({ verdict: 'ready' as const, at, failed: [], passed: ['base', 'server_bun', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn', 'root_disk', 'data_disk', 'unheld', 'tailnet_name'] });
  const spot = (at: string, registryHealth?: string): ReadinessHostFact => ({ host: 'spot-a', preemptible: true, readiness: ready(at), ...(registryHealth ? { registryHealth } : {}) });
  const fixed = (at: string): ReadinessHostFact => ({ host: 'vm-fixed', preemptible: false, paid: true, readiness: ready(at) });

  test('the shipped kinds differ: spot trusts a verdict far shorter than a fixed VM and replaces instead of repairing', () => {
    const s = c.lifecycle!.get('spot-vm')!; const f = c.lifecycle!.get('fixed-vm')!;
    expect(s.verdictMaxAgeS).toBeLessThan(f.verdictMaxAgeS);
    expect(s.onNotReady).toBe('replace');
    expect(f.onNotReady).toBe('repair');
    expect(f.replaceVia).toBe('machine-life');
  });

  test('scene: a preempted spot\'s old ready verdict expires → out of the candidates; a fixed VM with the same age stays', () => {
    const age = c.lifecycle!.get('spot-vm')!.verdictMaxAgeS + 60;
    expect(readinessBlocks(spot(ago(age)), 'pregate', policy, null, c, now)).toContain('readiness stale (spot-vm');
    expect(readinessBlocks(fixed(ago(age)), 'pregate', policy, null, c, now)).toBeNull();
    expect(readinessBlocks(spot(ago(60)), 'pregate', policy, null, c, now)).toBeNull();
    // a fixed VM is still bounded — past its own (long) age it waits for a fresh sweep too
    expect(readinessBlocks(fixed(ago(c.lifecycle!.get('fixed-vm')!.verdictMaxAgeS + 1)), 'pregate', policy, null, c, now)).toContain('readiness stale (fixed-vm');
  });

  test('scene: a reclaim signal (registry health down) voids a fresh spot verdict at once', () => {
    expect(readinessBlocks(spot(ago(30), 'down'), 'pregate', policy, null, c, now)).toContain('readiness void (spot-vm registry health down');
  });

  test('scene: spot not-ready → replace · fixed VM not-ready → repair (then machine life) · plain host → repair', () => {
    expect(readinessRemedy({ host: 'spot-a', preemptible: true }, null, c)).toEqual({ kind: 'spot-vm', remedy: 'replace' });
    expect(readinessRemedy({ host: 'vm-fixed', paid: true }, null, c)).toEqual({ kind: 'fixed-vm', remedy: 'repair', via: 'machine-life' });
    expect(readinessRemedy({ host: 'msb-like' }, null, c).remedy).toBe('repair');
    expect(readinessRemedy({ host: 'spot-a', preemptible: true }, null, null)).toEqual({ kind: 'spot-vm', remedy: 'repair' });
  });

  test('a lifecycle with a bad age or remedy is refused (never a silently open gate)', () => {
    const base = 'checks: { base: { probe: probeHostBase } }\neln_version: { max_patch_lag: 1 }\nkinds: { spot-vm: { enforced: true, requires: [base], lanes: [pregate], lifecycle: LC } }';
    expect(parseReadinessContract(base.replace('LC', '{ verdict_max_age_s: 5, on_not_ready: replace }')).errors.join(' ')).toContain('verdict_max_age_s');
    expect(parseReadinessContract(base.replace('LC', '{ verdict_max_age_s: 900, on_not_ready: reboot }')).errors.join(' ')).toContain('on_not_ready');
    expect(parseReadinessContract(base.replace('LC', '{ verdict_max_age_s: 900, on_not_ready: replace }')).errors).toEqual([]);
  });
});

describe('SPOT-READINESS-REPLACE', () => {
  const c = shipped.contract!;
  const now = Date.parse('2026-12-21T10:00:00Z');
  const ago = (m: number) => new Date(now - m * 60_000).toISOString();
  const notReady = (at: string) => ({ verdict: 'not-ready' as const, at, failed: ['node'], passed: [] });
  const after = c.lifecycle!.get('spot-vm')!.replaceAfterMin!;

  test('scene: a spot not-ready past replace_after_min → replace · a fresh not-ready waits · a fixed VM never (repair) · reclaim health → replace', () => {
    const r = readinessReplaceOf([
      { host: 'spot-old', preemptible: true, readiness: notReady(ago(after + 1)) },
      { host: 'spot-new', preemptible: true, readiness: notReady(ago(1)) },
      { host: 'vm-fixed', paid: true, readiness: notReady(ago(after * 10)) },
      { host: 'spot-gone', preemptible: true, registryHealth: 'down', readiness: { verdict: 'ready', at: ago(1), failed: [], passed: ['base'] } },
    ], null, c, now);
    expect(Object.keys(r).sort()).toEqual(['spot-gone', 'spot-old']);
    expect(r['spot-old']).toContain('not-ready');
    expect(readinessReplaceOf([{ host: 'spot-old', preemptible: true, readiness: notReady(ago(after + 1)) }], null, null, now)).toEqual({});
  });

  test('a server whose only fault is another Bun is repaired first: replaced after the failed rounds of the policy, not for its age', () => {
    const rounds = loadReadinessPolicy().serverBunRepairFailuresBeforeReplace;
    const row = (serverBunRepairFailures: number, failed = ['server_bun']) => [{ host: 'spot-bun', preemptible: true, readiness: { ...notReady(ago(after + 1)), failed, serverBunRepairFailures } }];
    expect(readinessReplaceOf(row(rounds - 1), null, c, now)).toEqual({});
    expect(readinessReplaceOf(row(rounds), null, c, now)['spot-bun']).toContain('server_bun repair failed');
    expect(readinessReplaceOf(row(0, ['node', 'server_bun']), null, c, now)['spot-bun']).toContain('not-ready');
  });
});
