// SPOT-ONBOARD-ONE-DEFINITION ⊕ WORLD-REFLEX-DEMOTE (0.4.12 P0 · RESOURCE-LADDER-RCA-1211) — scenes S2 · S3 and the unit checks.
// S2 «a relay spot is a hand · no codex is not a failure» · S3 «a failure has an end: N strikes → quarantine → retire → incident».
// On the old tree these fail: the spot-onboard door asked for a codex login copy · gh auth · a codex account; host-doctor failed
// a host without a codex binary; hand-spawn prescribed the codex pin on a spot; the reflex was promoted and never demoted.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadOnboardDone, onboardCheckCommand, onboardKindOf, withOnboardCheck, onboardNever, onboardRequires, onboardSpec, parseOnboardDone } from './index.js';
import { parseWorldRowsPolicy, reflexLadder, reflexStrikes, demotedActions, runDoor, worldRows, type Choice, type OutcomeRow } from '../res-organs/world-rows.js';
import { appendAct, judgeActs, readActs } from '../res-organs/world-rows-live.js';
import { calm, POLICY as SCENE_POLICY } from '../res-organs/world-scenes.js';
import { eligibility, resolveFacts, ROUTE_PURPOSES } from '../resource-facts/index.js';
import { HOST_DOCTOR_CHECKS } from '../../fleet/host-doctor.js';
import { loadHandSpawnPolicy, preflight, type ModelPlan, type ProbeFacts } from '../hand-spawn/index.js';

const REPO = join(import.meta.dir, '../../..');
const worldPolicy = (): NonNullable<ReturnType<typeof parseWorldRowsPolicy>['policy']> => {
  const { policy, errors } = parseWorldRowsPolicy(readFileSync(join(REPO, 'graphs/policies/guardian-world-rows.yaml'), 'utf8'), { hq: '/hq' });
  expect(errors).toEqual([]);
  return policy!;
};

// ── the one definition ───────────────────────────────────────────────────────────────────────────────────────────────────
test('onboard.done parses from the live spot-workers policy · relay never asks codex · gh · a login copy', () => {
  const d = loadOnboardDone(join(REPO, 'graphs/policies/guardian-spot-workers.yaml'));
  for (const never of ['codex', 'gh-auth', 'codex-login-mirror']) expect(onboardNever('relay', never, d)).toBe(true);
  expect(onboardRequires('relay', 'codex', d)).toBe(false);
  expect(onboardRequires('permanent', 'codex', d)).toBe(true); // permanent hosts keep today's tools
  expect(onboardRequires('relay', 'bun', d)).toBe(true);
});

test('relay | permanent is decided by the policy selector (preemptible · billing tag · name prefix), not by a host literal', () => {
  const d = loadOnboardDone(join(REPO, 'graphs/policies/guardian-spot-workers.yaml'));
  expect(onboardKindOf({ host: 'vm-x', preemptible: true }, d).kind).toBe('relay');
  expect(onboardKindOf({ host: 'vm-y', tags: ['billing:spot'] }, d).kind).toBe('relay');
  expect(onboardKindOf({ host: 'spot-aws-1' }, d).kind).toBe('relay');
  expect(onboardKindOf({ host: 'owned-1', tags: ['billing:owned'] }, d).kind).toBe('permanent');
});

test('a broken section is an error, never a silent default', () => {
  expect(parseOnboardDone('onboard: {}').done).toBeNull();
  expect(parseOnboardDone('onboard: { done: { relay_host_when: {}, relay: { tools: [bun] }, permanent: { tools: [bun] } } }').errors.join(' ')).toContain('relay_host_when');
  expect(parseOnboardDone('onboard: { done: { relay_host_when: { preemptible: true }, relay: { tools: [codex], never: [codex] }, permanent: { tools: [bun] } } }').errors.join(' ')).toContain('both required and never');
});

// ── S2: a relay spot is a hand — no codex is not a failure ────────────────────────────────────────────────────────────────
test('S2 · a ledger host without a health measurement stays out of every lane', () => {
  const actor = { id: 'host:spot-s2', kind: 'host', host: 'spot-s2', declaredState: 'live', state: 'live', reason: null,
    meta: { roles: ['test', 'gate', 'hand', 'review', 'burst'] } };
  const facts = resolveFacts({ actors: [actor], policy: null });
  const host = facts.hosts.find(h => h.host === 'spot-s2')!;
  expect(host.registryHealth).toBe('unmeasured');
  expect(ROUTE_PURPOSES.filter(p => eligibility(host, p).ok)).toEqual([]);
});

test('S2 · the world spot-onboard door asks nothing the definition never asks (no mirror push · gh · codex account)', () => {
  const p = worldPolicy();
  const door = p.doors['spot-onboard']!;
  const argv = door.steps.map(s => s.argv.join(' ')).join(' | ');
  expect(argv).not.toContain('mirror');
  expect(argv).not.toContain('gh auth');
  expect(argv).not.toContain('--provider');
  // a spot with eln ⊕ bun but no codex · no gh passes the door
  const calls: string[] = [];
  expect(argv).toContain('{onboard_check}'); // the door names no tool itself — the definition fills it
  const d = loadOnboardDone(join(REPO, 'graphs/policies/guardian-spot-workers.yaml'));
  const check = onboardCheckCommand(onboardSpec('relay', d));
  expect(check).toBe('command -v bun');
  const r = runDoor(door, { target: 'spot-a', why: 'w', account: '', provider: 'codex', repo: '/r', onboard_check: check }, p.forbidArgv, (a) => {
    calls.push(a.join(' '));
    const cmd = a.join(' ');
    if (cmd.includes('codex') || cmd.includes('gh ')) return { status: 127, out: 'not found' };
    return { status: 0, out: cmd.includes('command -v bun') ? '/usr/local/bin/bun' : 'seen' };
  });
  expect(r.ok).toBe(true);
  expect(calls.some(c => c.includes('codex'))).toBe(false);
});

test('S2 · every world-door run fills {onboard_check} from the definition itself (a caller value is overwritten · unreadable = refused)', () => {
  const d = loadOnboardDone(join(REPO, 'graphs/policies/guardian-spot-workers.yaml'));
  expect(withOnboardCheck('spot-onboard', { target: 'spot-a', onboard_check: 'rm -rf x' }, d)).toEqual({ target: 'spot-a', onboard_check: 'command -v bun' });
  expect(withOnboardCheck('spot-onboard', { target: 'spot-a' }, null)).toBeNull();
  expect(withOnboardCheck('host-quarantine', { target: 'h' }, null)).toEqual({ target: 'h' });
  // a policy that names a shell word as a tool is refused, never pasted into the door
  expect(onboardCheckCommand({ tools: ['bun;reboot'], never: [] })).toBe('');
});

test('S2 · the world row names the one definition, never «codex 임대 미러»', () => {
  const c0 = calm(); const w = { ...c0, hosts: [{ host: 'spot-b', spot: true, hq: false, state: 'active', health: 'ready', lastSeenAt: new Date(c0.nowMs - 60_000).toISOString(), probed: true, leaseState: null, load1: 1, ncpu: 8, onboard: null }] };
  const res = worldRows(w, SCENE_POLICY);
  const c = res.choices.find(x => x.action === 'spot-onboard' && x.target === 'spot-b');
  expect(c?.why).toContain('onboard.done');
  expect(c?.why).not.toContain('codex');
});

test('S2 · host-doctor path check: a relay host with bun and no codex passes · a permanent host without codex still fails', () => {
  const spec = HOST_DOCTOR_CHECKS.find(c => c.id === 'path.noninteractive')!;
  const d = loadOnboardDone(join(REPO, 'graphs/policies/guardian-spot-workers.yaml'));
  const run = { status: 1, stdout: '/home/u/.bun/bin/bun\n', stderr: '' };
  const ctx = (kind: 'relay' | 'permanent') => ({ platform: 'linux' as const, arch: 'arm64', expected: {}, onboard: { kind, tools: onboardSpec(kind, d).tools } });
  expect(spec.expect(run, ctx('relay')).status).toBe('pass');
  expect(spec.expect(run, ctx('permanent')).status).toBe('fail');
  // kind unknown (definition unread): codex missing is unmeasured — never a codex requirement on a host that may be a relay host
  expect(spec.expect(run, { platform: 'linux', arch: 'arm64', expected: {} }).status).toBe('unmeasured');
  expect(spec.expect({ status: 1, stdout: '', stderr: '' }, { platform: 'linux', arch: 'arm64', expected: {} }).status).toBe('unmeasured'); // unknown tools = unknown, never a made-up requirement
  expect(spec.expect({ status: 0, stdout: '/b/bun\n/c/codex\n', stderr: '' }, { platform: 'linux', arch: 'arm64', expected: {} }).status).toBe('unmeasured'); // the policy may ask more — unknown stays unknown
});

test('S2 · hand-spawn never prescribes the codex pin on a relay host', () => {
  const policy = loadHandSpawnPolicy();
  const plan: ModelPlan = { word: 'terra', runtime: 'codex', modelId: 'm', prefix: 'HAND-T', pad: 1 };
  const facts: ProbeFacts = { platform: 'linux', home: '/home/u', cores: 8, memMb: 32768, eln: true, shellKeyEnv: [] };
  const base = { seat: 'HAND-T1', host: 'spot-a', plan, accounts: ['acct-b'], hostDeclared: true, taken: new Set<string>(), facts, hands: [] };
  const relay = preflight({ ...base, relayHost: { why: 'billing:spot' } }, policy);
  expect(relay.ok).toBe(false);
  expect(relay.refusals.join(' ')).toContain('relay host');
  expect(relay.refusals.join(' ')).not.toContain('CODEX-VERSION-PIN-ALL-HOSTS');
  expect(preflight(base, policy).refusals.join(' ')).toContain('CODEX-VERSION-PIN-ALL-HOSTS'); // a permanent host keeps the pin check
});

// ── S3: a failure has an end ─────────────────────────────────────────────────────────────────────────────────────────────
const o = (actAt: string, outcome: OutcomeRow['outcome'], target = 'spot-old', action = 'spot-onboard'): OutcomeRow => ({ at: actAt, action, target, actAt, outcome });
const onboardChoice: Choice = { action: 'spot-onboard', target: 'spot-old', why: '편입 미완' };

test('S3 · strikes count failed/no-effect in a row since the last healed', () => {
  const s = reflexStrikes([o('2026-12-09T00:00:00Z', 'healed'), o('2026-12-09T00:05:00Z', 'failed'), o('2026-12-09T00:10:00Z', 'no-effect')]);
  expect(s.get('spot-onboard:spot-old')).toBe(2);
});

const HOSTS = new Set(['spot-old', 'spot-new']); const SPOTS = HOSTS;
test('S3 · demote_after strikes → the reflex stops on that target · quarantine · one incident (OP)', () => {
  const learn = worldPolicy().learn;
  const outs = Array.from({ length: learn.demoteAfter }, (_, i) => o(`2026-12-09T00:${String(10 + i).padStart(2, '0')}:00Z`, 'no-effect'));
  const r = reflexLadder([onboardChoice], new Set(['spot-onboard']), outs, learn, HOSTS, SPOTS);
  expect(r.now).toEqual([]);
  expect(r.brain).toEqual([]);
  expect(r.held.map(h => `${h.step} ${h.choice.target}`)).toEqual(['quarantine spot-old']);
  expect(r.incidents.join(' ')).toContain('reflex-demoted: spot-onboard spot-old');
});

test('S3 · retire_after strikes → retire', () => {
  const learn = worldPolicy().learn;
  const outs = Array.from({ length: learn.retireAfter }, (_, i) => o(`2026-12-09T01:${String(10 + i).padStart(2, '0')}:00Z`, 'failed'));
  expect(reflexLadder([onboardChoice], new Set(['spot-onboard']), outs, learn, HOSTS, SPOTS).held[0]!.step).toBe('retire');
  // a permanent host is never retired by the ladder — it stays quarantined
  expect(reflexLadder([onboardChoice], new Set(['spot-onboard']), outs, learn, HOSTS, new Set()).held[0]!.step).toBe('quarantine');
});

test('S3 · a non-host action whose target string equals a host name never becomes a host door', () => {
  const learn = worldPolicy().learn;
  const c: Choice = { action: 'body-sweep', target: 'spot-old', why: 'w' };
  const outs = Array.from({ length: learn.retireAfter }, (_, i) => o(`2026-12-09T05:0${i}:00Z`, 'failed', 'spot-old', 'body-sweep'));
  const r = reflexLadder([c], new Set(['body-sweep']), outs, learn, HOSTS, SPOTS);
  expect(r.held).toEqual([]);
  expect(r.brain).toEqual([c]);
});

test('S3 · a non-host target that struck out (clamp · sweep) is never turned into a host door — it goes to the brain', () => {
  const learn = worldPolicy().learn;
  const c: Choice = { action: 'clamp-clear', target: 'test', why: 'w' };
  const outs = Array.from({ length: learn.retireAfter }, (_, i) => o(`2026-12-09T04:0${i}:00Z`, 'failed', 'test', 'clamp-clear'));
  const r = reflexLadder([c], new Set(['clamp-clear']), outs, learn, HOSTS, SPOTS);
  expect(r.held).toEqual([]);
  expect(r.now).toEqual([]);
  expect(r.brain).toEqual([c]);
});

test('S3 · an action whose last demote_after outcomes are all bad leaves the reflex set · a heal brings it back', () => {
  const learn = worldPolicy().learn;
  const bad = Array.from({ length: learn.demoteAfter }, (_, i) => o(`2026-12-09T02:0${i}:00Z`, 'no-effect', `spot-${i}`));
  expect([...demotedActions(bad, learn.demoteAfter)]).toEqual(['spot-onboard']);
  const fresh: Choice = { action: 'spot-onboard', target: 'spot-new', why: 'w' };
  const r = reflexLadder([fresh], new Set(['spot-onboard']), bad, learn);
  expect(r.now).toEqual([]);
  expect(r.brain).toEqual([fresh]);           // the brain may still pick it
  expect(r.demoted).toEqual(['spot-onboard']);
  const healed = [...bad, o('2026-12-09T03:00:00Z', 'healed', 'spot-9')];
  expect(reflexLadder([fresh], new Set(['spot-onboard']), healed, learn).now).toEqual([fresh]);
});

test('S3 · 524 tries become a bounded number: pulses every 5 min · judged after 20 min · held by demote_after', () => {
  const learn = worldPolicy().learn;
  const root = mkdtempSync(join(tmpdir(), 'reflex-demote-'));
  try {
    const t0 = Date.parse('2026-12-09T15:44:00Z');
    let tries = 0; let heldAt: number | null = null;
    for (let pulse = 0; pulse < 600 && heldAt === null; pulse++) {
      const now = t0 + pulse * 5 * 60_000;
      judgeActs(root, () => true, now, 20); // the row never leaves (the spot cannot be onboarded)
      const r = reflexLadder([onboardChoice], new Set(['spot-onboard']), readActs(root, 4000).outcomes, learn, HOSTS, SPOTS);
      if (r.held.length) { heldAt = pulse; break; }
      for (const c of r.now) { tries++; appendAct(root, { at: new Date(now).toISOString(), action: c.action, target: c.target, ok: true, line: '[reflex]', via: 'auto' }); }
    }
    expect(heldAt).not.toBeNull();
    expect(tries).toBeLessThanOrEqual(learn.demoteAfter + Math.ceil(20 / 5)); // the strikes ⊕ the judging lag — never 524
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the live world policy declares the reflex end (demote_after < retire_after)', () => {
  const learn = worldPolicy().learn;
  expect(learn.demoteAfter).toBeGreaterThan(0);
  expect(learn.retireAfter).toBeGreaterThan(learn.demoteAfter);
  expect(parseWorldRowsPolicy(readFileSync(join(REPO, 'graphs/policies/guardian-world-rows.yaml'), 'utf8').replace(/^\s*demote_after:.*$/mu, ''), { hq: '/hq' }).errors.join(' ')).toContain('demote_after');
});

// ── S3 through the real pulse (runResidentPulse) — only the doors are mocked; the act/outcome ledger is the real world-rows-live file ──
import { fileMemory } from '../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../guardian-agent/body.js';
import { runResidentPulse, type PulseDeps } from '../../guardian-agent/pulse.js';
import { learnedReflexes } from '../res-organs/world-rows-live.js';

function pulseDeps(root: string, now: Date, calls: string[], spot: { host: string; health: string; onboardOk?: boolean }, failing: readonly string[] = [], extra: { clampStage?: string; reflexes?: ReadonlySet<string> } = {}): PulseDeps {
  const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const view: GuardianView = { now, probes: [], procs: new Map(), registry: new Map(), ready: { total: 0, p0: 0 }, hands: [] };
  const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} };
  const policy = worldPolicy();
  const c0 = calm();
  const at1 = new Date(now.getTime() - 60_000).toISOString();
  const input = { ...c0, nowMs: now.getTime(), hosts: [{ host: spot.host, spot: true, hq: false, state: 'active', health: spot.health, lastSeenAt: at1, probed: true, leaseState: null, load1: 1, ncpu: 8, onboard: { at: at1, ok: spot.onboardOk === true, failed: spot.onboardOk ? [] : ['#1 ssh'] } }],
    ...(extra.clampStage ? { clamps: [{ stage: extra.clampStage, cap: 1, from: null, at: at1, until: new Date(now.getTime() + 3_600_000).toISOString(), why: 'stale', inputAgeMin: null, queueAt: null, queueNow: null, laneOverloaded: null }] } : {}) };
  return {
    stateRoot: root, now, memory, clock: Date.now,
    probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {},
    supervisors: () => [], post: () => 1, heavy: () => ({ view, ports, close: () => {} }), beat: () => {},
    world: () => ({ input, policy }),
    worldAct: (action, target) => { calls.push(`${action} ${target}`); return { ok: !failing.includes(action), line: `${action} ${target} mocked door` }; },
    worldLedger: () => ({ append: (row) => { appendAct(root, row); }, judge: (still, afterMin) => judgeActs(root, still, now.getTime(), afterMin), outcomes: () => readActs(root, 4000).outcomes, acts: () => readActs(root, 4000).acts }),
    worldLearn: () => [],
    worldReflexes: () => extra.reflexes ?? (learnedReflexes(root).size ? learnedReflexes(root) : new Set(['spot-onboard'])), // K-GUARDIAN-124: spot-onboard is a learned reflex
  };
}

test('S3 · real pulse: an un-onboardable spot gets a bounded number of reflex tries, then one quarantine and one incident — never 524', () => {
  const root = mkdtempSync(join(tmpdir(), 'reflex-demote-pulse-'));
  try {
    const learn = worldPolicy().learn;
    const t0 = Date.parse('2026-12-09T15:44:00Z');
    const calls: string[] = []; const incidents: string[] = [];
    let health = 'ready';
    for (let pulse = 0; pulse < 60; pulse++) {
      const r = runResidentPulse(pulseDeps(root, new Date(t0 + pulse * 5 * 60_000), calls, { host: 'spot-old', health }));
      incidents.push(...(r.elan?.world?.incidents ?? []).filter(x => x.startsWith('reflex-demoted')));
      if (calls.includes('host-quarantine spot-old')) health = 'down'; // the quarantine door's effect on the registry
    }
    const tries = calls.filter(c => c === 'spot-onboard spot-old').length;
    expect(tries).toBeGreaterThan(0);
    expect(tries).toBeLessThanOrEqual(learn.demoteAfter + Math.ceil(worldPolicy().outcomeAfterMin / 5));
    expect(calls.filter(c => c === 'host-quarantine spot-old').length).toBe(1);
    expect(incidents.length).toBe(1);
    expect(incidents[0]).toContain('spot-onboard spot-old');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // many real pulses — slower gate hosts pass the 5 s default

test('S3 · real pulse: a quarantine door that keeps failing is retried once per outcome window (no storm) and the spot is retired at retire_after', () => {
  const root = mkdtempSync(join(tmpdir(), 'reflex-demote-pulse-fail-'));
  try {
    const p = worldPolicy();
    const t0 = Date.parse('2026-12-09T15:44:00Z');
    const calls: string[] = [];
    const pulses = 60;
    for (let pulse = 0; pulse < pulses; pulse++) runResidentPulse(pulseDeps(root, new Date(t0 + pulse * 5 * 60_000), calls, { host: 'spot-old', health: 'ready' }, ['host-quarantine', 'spot-retire']));
    const q = calls.filter(c => c === 'host-quarantine spot-old').length;
    const ret = calls.filter(c => c === 'spot-retire spot-old').length;
    expect(q).toBeGreaterThan(0);
    expect(ret).toBeGreaterThan(0); // quarantine never took → the strikes reach retire_after → spot-retire
    expect(q + ret).toBeLessThanOrEqual(Math.ceil((pulses * 5) / p.outcomeAfterMin) + 1); // once per outcome window, not every pulse
    expect(calls.filter(c => c === 'spot-onboard spot-old').length).toBeLessThanOrEqual(p.learn.demoteAfter + Math.ceil(p.outcomeAfterMin / 5));
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // many real pulses — slower gate hosts pass the 5 s default

test('S3 · real pulse: a non-host action whose target string equals a host name strikes out without ever calling a host door', () => {
  const root = mkdtempSync(join(tmpdir(), 'reflex-demote-pulse-nonhost-'));
  try {
    const t0 = Date.parse('2026-12-09T15:44:00Z');
    const calls: string[] = [];
    // a clamp whose stage is named like the spot host: clamp-clear spot-old fails every time (the door is mocked to fail)
    for (let pulse = 0; pulse < 40; pulse++) runResidentPulse(pulseDeps(root, new Date(t0 + pulse * 5 * 60_000), calls, { host: 'spot-old', health: 'ready', onboardOk: true }, ['clamp-clear'], { clampStage: 'spot-old', reflexes: new Set(['clamp-clear']) }));
    const strikes = reflexStrikes(readActs(root, 4000).outcomes).get('clamp-clear:spot-old') ?? 0;
    expect(strikes).toBeGreaterThanOrEqual(worldPolicy().learn.retireAfter); // it did strike out
    expect(calls.filter(c => c.startsWith('host-quarantine') || c.startsWith('spot-retire'))).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // many real pulses — slower gate hosts pass the 5 s default
