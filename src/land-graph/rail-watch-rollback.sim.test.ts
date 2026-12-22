// RAIL-WATCH-ROLLBACK sims (OP 12-09 19:1x — rail-canary's auto-rollback duty moves into rail-watch · detect and act in one place).
// A scripted rail world: installed sha · install source · smoke outcome per read · the rollback door. Every expectation is a literal.
//   ROLLBACK       rail C regresses · confirmed twice · rail install → rolled back to B · Rx open · card says so
//   VERIFY         next tick on B: the regressed smoke passes → Rx verified (no second move)
//   FALSE          next tick on B still fails → false-rollback card · no second move
//   FLAKE          the regression does not reproduce on re-read → no rollback · no card
//   MANUAL         a person's install (source not the rail) → card only · «not a rail install»
//   ONCE · COOLDOWN · DOOR   a second regression of the same sha / inside cooldown / a refused door → card only with the reason
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRailWatchRollbackPolicy } from '../cli/land-rail-watch-cli.js';
import { readRailWatch, tickRailWatch, type RailWatchDeps, type RailWatchRollbackPolicy, type SmokeResult } from './rail-watch.js';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), D = 'd'.repeat(40);
// the shipped policy (graphs/policies/rail-watch.yaml) — the literals below follow it: verify 10 min · cooldown 60 min · pattern rail-edge
const POLICY: RailWatchRollbackPolicy = { ...loadRailWatchRollbackPolicy()!, auto: true };
const RAIL = '/work/OP-rail-edge', MANUAL = '/home/someone/checkout';
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const ok = (): SmokeResult[] => [{ id: 'version', ok: true, detail: 'exit 0' }, { id: 'land-graph-status', ok: true, detail: 'exit 0' }];
const broken = (): SmokeResult[] => [{ id: 'version', ok: true, detail: 'exit 0' }, { id: 'land-graph-status', ok: false, detail: 'exit 1 · TypeError' }];

function world() {
  const root = mkdtempSync(join(tmpdir(), 'rail-rollback-')); roots.push(root);
  let sha = A; let source = RAIL; let clock = new Date('2026-12-09T10:00:00.000Z');
  let reads: Array<() => SmokeResult[]> = []; const bySha = new Map<string, () => SmokeResult[]>([[A, ok]]);
  let door: 'ok' | 'refuse' = 'ok'; let previous = B;
  const posts: string[] = []; const rollbacks: string[] = [];
  const deps = (): RailWatchDeps => ({
    now: () => clock, stateRoot: root, installedSha: () => sha,
    runSmokes: () => (reads.shift() ?? bySha.get(sha) ?? ok)(), landedBetween: () => [], post: (_to, body) => posts.push(body), recipients: ['TC'],
    rollbackPolicy: POLICY, installSource: () => source,
    rollback: () => { if (door === 'refuse') return { ok: false, reason: 'no previous build' }; rollbacks.push(sha); sha = previous; return { ok: true, to: previous }; },
  });
  return {
    root, posts, rollbacks, deps,
    rail(s: string, smoke: () => SmokeResult[], prev?: string) { sha = s; bySha.set(s, smoke); if (prev) previous = prev; },
    reads(...r: Array<() => SmokeResult[]>) { reads = r; },
    source(s: string) { source = s; }, door(d: 'ok' | 'refuse') { door = d; },
    later(min: number) { clock = new Date(clock.getTime() + min * 60_000); },
    sha: () => sha,
  };
}

/** baseline A ok → rail B ok (the last good rail) */
function goodRails() {
  const w = world();
  expect(tickRailWatch(w.deps()).status).toBe('baseline');
  w.rail(B, ok); w.later(120);
  expect(tickRailWatch(w.deps()).status).toBe('ok');
  return w;
}

test('SHIPPED POLICY: rail-watch.yaml rollback loads', () => {
  expect([POLICY.enabled, POLICY.railSourcePattern]).toEqual([true, 'rail-edge']);
});

test('ROLLBACK → VERIFY: a confirmed regression of a rail install rolls back once, the next tick verifies', () => {
  const w = goodRails();
  w.rail(C, broken, B); w.later(120);
  const r = tickRailWatch(w.deps());
  expect([r.status, r.regressed, w.rollbacks, w.sha()]).toEqual(['rolled-back', ['land-graph-status'], [C], B]);
  expect([r.rx?.sha, r.rx?.prev, r.rx?.status, r.rx?.verifyBy]).toEqual([C, B, 'open', '2026-12-09T14:10:00.000Z']);
  expect(w.posts[0]).toContain('Auto rolled back to the previous build bbbbbbbbbbbb');
  w.later(10);
  const v = tickRailWatch(w.deps());
  expect([v.status, v.rx?.status, w.rollbacks.length]).toEqual(['rollback-verified', 'verified', 1]);
  expect(readRailWatch(w.root).rx?.map(x => x.status)).toEqual(['verified']);
});

test('FALSE: the previous build fails the same smoke → false-rollback card, no second move', () => {
  const w = goodRails();
  w.rail(C, broken, B); w.later(120);
  expect(tickRailWatch(w.deps()).status).toBe('rolled-back');
  w.rail(B, broken); w.later(10);
  const v = tickRailWatch(w.deps());
  expect([v.status, v.rx?.status, w.rollbacks.length]).toEqual(['false-rollback', 'false-rollback', 1]);
  expect(w.posts[w.posts.length - 1]).toContain('[rail-watch · false rollback]');
});

test('FLAKE: the regression does not reproduce on re-read → no rollback, no card', () => {
  const w = goodRails();
  w.rail(C, ok, B); w.reads(broken, broken, ok); w.later(120);
  const r = tickRailWatch(w.deps());
  expect([r.status, w.rollbacks, w.posts]).toEqual(['flake', [], []]);
});

test('MANUAL: a person\'s install is never rolled back — card only with the reason', () => {
  const w = goodRails();
  w.rail(C, broken, B); w.source(MANUAL); w.later(120);
  const r = tickRailWatch(w.deps());
  expect([r.status, w.rollbacks, r.rollbackSkipped]).toEqual(['regressed', [], `not a rail install (source ${MANUAL}) — a person's install is never rolled back`]);
  expect(w.posts[0]).toContain('Not auto-reverted (not a rail install');
});

test('COOLDOWN · DOOR: a second regression inside cooldown and a refused door are card only', () => {
  const w = goodRails();
  w.rail(C, broken, B); w.later(120);
  expect(tickRailWatch(w.deps()).status).toBe('rolled-back');
  w.later(10); expect(tickRailWatch(w.deps()).status).toBe('rollback-verified');
  w.rail(D, broken, B); w.later(20);
  const r = tickRailWatch(w.deps());
  expect([r.status, r.rollbackSkipped, w.rollbacks]).toEqual(['regressed', 'cooldown 60 min', [C]]);

  const w2 = goodRails();
  w2.rail(C, broken, B); w2.door('refuse'); w2.later(120);
  const r2 = tickRailWatch(w2.deps());
  expect([r2.status, r2.rollbackSkipped]).toEqual(['regressed', 'rollback door refused: no previous build']);
});
