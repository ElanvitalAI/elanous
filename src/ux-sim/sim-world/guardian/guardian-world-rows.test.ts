import { expect, test } from 'bun:test';
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { HYPS, POLICY, SCENES, runScene } from './guardian-world-rows.js';
import { commandPaths, cwdInside, judgeWorktree, processCwds, parsePorcelain } from '../../../kit/reap/worktree-reclaim.js';
import { judgeBody } from '../../../kit/res-organs/body-receipt.js';
import * as rq from '../../../kit/res-organs/requisition.js';
import { guardianWorldDoor } from '../../../kit/res-organs/world-chaos.js';
import { existsSync, mkdtempSync as mkdtemp2, rmSync as rm2 } from 'node:fs';
import { tmpdir as tmpdir2 } from 'node:os';
import { doorArgv, parseWorldRowsPolicy, runDoor, runSuspect, dueOutcomes } from '../../../kit/res-organs/world-rows.js';

for (const s of SCENES) test(`guardian world rows ${s.id}`, () => { const r = runScene(s); expect(r.why && r.ok ? 'ok' : r.why).toBe('ok'); });

test('GUARDIAN-WORLD-ROWS-DISASTERS pack passes', async () => {
  const scratch = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  const runDir = mkdtempSync(join(scratch, 'guardian-world-rows-'));
  try {
    const { rows } = await runSimWorldPackInProcess({ world: 'guardian', only: 'GUARDIAN-WORLD-ROWS-DISASTERS', runDir, seed: 1, engine: 'legacy', packRoot: SIM_WORLD_PACK_ROOT,
      expectBaseFile: null, expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/guardian/guardian-world-rows.json') });
    expect(rows.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

test('the live policy parses · every door is declared · forbidden words are refused', () => {
  const { policy, errors } = parseWorldRowsPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/guardian-world-rows.yaml'), 'utf8'), { hq: '/hq' });
  expect(errors).toEqual([]);
  expect(Object.keys(policy!.doors).sort()).toEqual(['account-lease', 'body-sweep', 'disk-reclaim', 'host-quarantine', 'registry-reconcile', 'spot-launch', 'spot-onboard', 'spot-retire', 'worktree-reclaim']);
  expect(policy!.pipeline.ticks.map(t => t.graph)).toContain('train-manager-agent');
  for (const e of [...policy!.pipeline.expect, ...policy!.pipeline.ticks]) expect(e.hypotheses.length).toBeGreaterThanOrEqual(3);
  expect(doorArgv({ argv: ['eln', 'world', 'host', 'set', '{target}'], timeoutSec: 1, detach: false }, { target: 'vm-1' }, policy!.forbidArgv)).toEqual({ argv: ['eln', 'world', 'host', 'set', 'vm-1'] });
  expect('refused' in doorArgv({ argv: ['eln', 'release', '{target}'], timeoutSec: 1, detach: false }, { target: 'x' }, policy!.forbidArgv)).toBe(true);
  expect('refused' in doorArgv({ argv: ['eln', '{nope}'], timeoutSec: 1, detach: false }, {}, policy!.forbidArgv)).toBe(true);
});

// (deleted 12-11 · SPOT-ONBOARD-ONE-DEFINITION · RCA-1211 R4) «spot-onboard asserts the leased codex account on the subscription path»
// pinned the old contradictory definition — a spot is a relay host (hq:<backend>), so no codex account is part of its onboarding.
// The replacement scenes live in src/kit/onboard-done/onboard-done.sim.test.ts (S2 · S3).

test('acts are judged after outcome_after_min: healed · no-effect · failed', () => {
  const now = Date.parse('2026-12-09T01:00:00Z');
  const acts = [
    { at: '2026-12-09T00:30:00Z', action: 'host-quarantine', target: 'vm-1', ok: true, line: '', via: 'brain' as const },
    { at: '2026-12-09T00:30:00Z', action: 'spot-onboard', target: 'spot-a', ok: true, line: '', via: 'brain' as const },
    { at: '2026-12-09T00:30:00Z', action: 'account-lease', target: 'gate-1', ok: false, line: '', via: 'brain' as const },
    { at: '2026-12-09T00:55:00Z', action: 'clamp-clear', target: 'test', ok: true, line: '', via: 'auto' as const },
  ];
  const out = dueOutcomes(acts, new Set(), (a) => a === 'spot-onboard', now, 20);
  expect(out.map(o => `${o.action} ${o.outcome}`)).toEqual(['host-quarantine healed', 'spot-onboard no-effect', 'account-lease failed']);
});

test('suspect: the confirmed hypothesis is acted on · none confirmed → the owner gets it with what was ruled out', () => {
  const calls: string[] = [];
  const exec = (out: string) => (argv: readonly string[]) => { calls.push(argv.join(' ')); return { status: 0, out }; };
  const hit = runSuspect(HYPS, { target: 'tick:train-manager-agent', graph: 'train-manager-agent', owner: 'TRAIN-MANAGER' }, ['release'], exec('error: deferred: run_concurrency.hq_max=12 reached'), 5, ['eln', 'msg', 'post', '--to', '{owner}', '--body', '{hypothesis}']);
  expect(hit.confirmed).toEqual(['H1-slots']);
  expect(calls.some(c => c.includes('--to COS'))).toBe(true);
  calls.length = 0;
  const none = runSuspect(HYPS, { target: 'tick:train-manager-agent', graph: 'train-manager-agent', owner: 'TRAIN-MANAGER' }, ['release'], exec('{"status":"done"}'), 5, ['eln', 'msg', 'post', '--to', '{owner}', '--body', '{hypothesis}']);
  expect(none.confirmed).toEqual([]);
  expect(calls.at(-1)).toContain('--to TRAIN-MANAGER');
  expect(calls.at(-1)).toContain('모두 기각');
});

test('worktree reclaim: only idle · clean · merged · old · unlocked · not a seat root', () => {
  const now = Date.parse('2026-12-09T01:00:00Z'); const old = now - 48 * 3_600_000;
  const p = { minAgeH: 24, maxPerRun: 40, keepPrefixes: ['/r/seats/OP'], countMax: 120 };
  const base = { path: '/r/seats/OP/.claude/wt/x', head: 'a', branch: null, locked: false, mtimeMs: old, dirty: false, merged: true, inUse: false };
  expect(judgeWorktree(base, now, p)).toEqual({ reclaim: true });
  expect(judgeWorktree({ ...base, path: '/r/seats/OP' }, now, p).reclaim).toBe(false);
  expect(judgeWorktree({ ...base, locked: true }, now, p).reclaim).toBe(false);
  expect(judgeWorktree({ ...base, inUse: true }, now, p).reclaim).toBe(false);
  expect(judgeWorktree({ ...base, inUse: null }, now, p).reclaim).toBe(false);
  expect(judgeWorktree({ ...base, dirty: true }, now, p).reclaim).toBe(false);
  expect(judgeWorktree({ ...base, merged: false }, now, p).reclaim).toBe(false);
  expect(judgeWorktree({ ...base, mtimeMs: now - 3_600_000 }, now, p).reclaim).toBe(false);
  expect(parsePorcelain('worktree /r/repo.git\nbare\n\nworktree /r/a\nHEAD abc\nbranch refs/heads/x\n\nworktree /r/b\nHEAD def\ndetached\nlocked why\n'))
    .toEqual([{ path: '/r/a', head: 'abc', branch: 'refs/heads/x', locked: false }, { path: '/r/b', head: 'def', branch: null, locked: true }]);
  expect(cwdInside(['/r/a/src'], '/r/a')).toBe(true);
  expect(cwdInside(['/r/ab'], '/r/a')).toBe(false);
  // a process that runs a file of the tree from another cwd uses the tree (12-22: nine orphans of scratch/* trees were seen by path only)
  expect(cwdInside(commandPaths('/opt/bun /r/a/src/live.ts probe /tmp/x\nnode --config=/r/b/c.json'), '/r/a')).toBe(true);
  expect(cwdInside(commandPaths('/opt/bun /r/a/src/live.ts\nnode --config=/r/b/c.json'), '/r/b')).toBe(true);
  expect(cwdInside(commandPaths('/opt/bun /r/ab/src/live.ts'), '/r/a')).toBe(false);
});

test('worktree reclaim: a live process whose cwd is elsewhere is found by the file it runs', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'reclaim-run-from-')));
  const file = join(dir, 'wait.ts');
  writeFileSync(file, "console.log('up'); setInterval(() => {}, 1000);\n");
  const child = Bun.spawn([process.execPath, file], { cwd: '/', stdout: 'pipe', stderr: 'ignore' });
  try {
    await child.stdout.getReader().read();
    const seen = processCwds();
    expect(seen).not.toBeNull();
    expect(cwdInside(seen!, dir)).toBe(true);
  } finally { child.kill(); await child.exited; rmSync(dir, { recursive: true, force: true }); }
});

test('worktree reclaim: a file of the tree held open by this process counts as use', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'reclaim-open-file-')));
  const fd = openSync(join(dir, 'held.log'), 'w');
  try { expect(cwdInside(processCwds() ?? [], dir)).toBe(true); }
  finally { closeSync(fd); }
  try { expect(cwdInside(processCwds() ?? [dir], dir)).toBe(false); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});

test('LAUNCH-ON-LIVE-SUPPLY body receipt: live host → receipt · offline / stopped lease / un-onboarded spot / slots full → antigen', () => {
  const now = Date.parse('2026-12-09T01:00:00Z'); const iso = (m: number) => new Date(now - m * 60_000).toISOString();
  const h = { host: 'gate-1', spot: false, hq: false, state: 'active', health: 'ready', lastSeenAt: iso(2), probed: true, leaseState: null, load1: 2, ncpu: 8, onboard: null };
  const r = (host: typeof h | null, total = 80) => judgeBody({ host: host as never, worktrees: { total }, purpose: 'fleet', nowMs: now }, POLICY, POLICY.bodyReceipt);
  expect(r(h).kind).toBe('body-receipt');
  expect(r({ ...h, lastSeenAt: iso(90) }).kind).toBe('antigen');
  expect(r({ ...h, lastSeenAt: null as never }).kind).toBe('antigen');
  expect(r({ ...h, leaseState: 'stopped' as never, leaseAt: iso(1) } as never).kind).toBe('antigen');
  expect(r({ ...h, spot: true }).kind).toBe('antigen');
  expect(r({ ...h, spot: true, onboard: { at: iso(5), ok: true, failed: [] } as never }).kind).toBe('body-receipt');
  expect(r(h, 300).kind).toBe('antigen');
  expect(r(null).kind).toBe('antigen');
});

test('SUPPLY-REQUISITION-SPEC: 4-field bill → shape preset fills the rest · the one refusal is an unknown shape · bodies spread least-loaded · brain ladder/ban', () => {
  const c = rq.parseSupplyContracts(readFileSync(join(import.meta.dir, '../../../../graphs/policies/supply-contracts.yaml'), 'utf8'));
  const now = Date.parse('2026-12-09T01:00:00Z');
  expect('refused' in rq.fillRequisition({ who: 'OP', what: 'X', shape: 'nope' }, c, now)).toBe(true);
  const f = rq.fillRequisition({ who: 'OP', what: 'X', shape: 'impl', howMany: 3 }, c, now);
  if ('refused' in f) throw new Error(f.refused);
  expect([f.howMany, f.spotOk, f.preset.body.purpose]).toEqual([3, true, 'fleet']);
  expect(rq.pickBodies([{ host: 'a', spot: true, loadPerCpu: 0.1 }, { host: 'b', spot: false, loadPerCpu: 0.5 }], f)).toEqual(['a', 'b', 'a']);
  expect(rq.pickBodies([{ host: 'a', spot: true, loadPerCpu: 0.1 }, { host: 'b', spot: false, loadPerCpu: 0.5 }], { ...f, spotOk: false })).toEqual(['b', 'b', 'b']);
  expect(rq.brainAllowed(f.preset, 'openai-codex').ok).toBe(true);
  expect(rq.brainAllowed(f.preset, 'zai').ok).toBe(false);
  const sim = rq.fillRequisition({ who: 'OP', what: 'X', shape: 'sim' }, c, now);
  if ('refused' in sim) throw new Error(sim.refused);
  expect(rq.brainAllowed(sim.preset, null).ok).toBe(true);
});

test('chaos door guardian-world: first drill heals on the brain pick (2 pulses) · the reinjection heals from memory at once (MTTR ↓)', async () => {
  const root = mkdtemp2(join(tmpdir2(), 'guardian-world-chaos-'));
  try {
    const t0 = new Date('2026-12-09T01:00:00Z');
    const drill = async () => { const d = await guardianWorldDoor(root, { scene: 'G1-host-off-outside-ledger' }, t0); for (let t = 1; t <= 5; t++) { const o = await d.tick(t, new Date(t0.getTime() + t * 120_000)); if (o.healed) return t; } return null; };
    expect(await drill()).toBe(2);
    expect(existsSync(join(root, 'loop-agents', 'guardian', 'lessons.jsonl'))).toBe(true);
    expect(await drill()).toBe(1);
  } finally { rm2(root, { recursive: true, force: true }); }
});
