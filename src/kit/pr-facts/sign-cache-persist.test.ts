// JUDGE-CACHE-MISS-UNCHANGED-HEAD (12-22): after #49419 the signing cache lived only inside one tick process — every tick
// started cold, collect re-read every PR (236 fresh reads ≈ 436 s) and the sign step missed for heads unchanged for weeks
// (judge-butler.pr-facts hit 9 / miss 90). The cache now outlives the process: an unchanged head ⊕ land/review generation is a
// hit in the next tick, a moved head costs exactly one read, and an inactive PR is refreshed once per N passes (policy).
import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { simWorldScenarios as contendedWalkScenarios } from '../../ux-sim/sim-world/judge/judge-collect-contended-walk.js';
import { collectPrFacts, type CollectorDeps } from '../../judge-butler/collector.js';
import { indexLandLedger } from '../../land-graph/ledger-index.js';
import { simSceneIndex } from '../requirement-judge/sim-evidence-scenes.js';
import { stageLedgerPath } from '../stage-ledger/index.js';
import { createFreshFacts } from './port.js';
import { loadPrFactsCachePolicy, sceneIndexStamp, signingCache } from './sign-cache.js';
import { currentRuleReads, policyDocuments, readPolicy, readsMatch, withRuleReads } from './rule-reads.js';

test('scene index stamp changes when a registered scene moves world', () => {
  const before = new Map([['SCENE', 'supervisors'], ['OTHER', 'ops']]);
  const reordered = new Map([['OTHER', 'ops'], ['SCENE', 'supervisors']]);
  const moved = new Map([['SCENE', 'ops'], ['OTHER', 'ops']]);
  expect(sceneIndexStamp(before)).toBe(sceneIndexStamp(reordered));
  expect(sceneIndexStamp(before)).not.toBe(sceneIndexStamp(moved));
});

const PRS = [101, 102, 103, 104];
const H = (n: number) => String(n).padStart(40, 'a');

function world(refreshTicks = 6, shape: { scenes?: () => ReadonlyMap<string, string>; epoch?: () => string | null; body?: (pr: number) => string | null; files?: (pr: number) => string[]; ruling?: (pr: number) => string; exit?: (pr: number) => number | null; migrationLimit?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'jb-sign-cache-'));
  const land = join(root, 'land.jsonl');
  const review = stageLedgerPath(root, 'review');
  mkdirSync(dirname(review), { recursive: true });
  const landed = (pr: number, head: string) => JSON.stringify({ event: 'landed', pr, head }) + '\n';
  writeFileSync(land, PRS.map(pr => landed(pr, H(pr))).join(''));
  const heads = new Map(PRS.map(pr => [pr, H(pr)]));
  const reads: number[] = [];
  const outcomes: string[] = [];
  let security: string[] = [];
  const clock = { t: 1_000_000 };
  /** One tick process: a fresh cache instance over the same butler home. */
  const tick = () => {
    const cache = signingCache(root, pr => indexLandLedger(land).generation(pr), row => outcomes.push(`${row.phase}:${row.outcome}:${row.pr}`),
      { file: join(root, 'sign-cache.json'), epoch: shape.epoch ?? (() => 'rules-1'), inactiveRefreshTicks: refreshTicks, sceneMigrationsPerRound: shape.migrationLimit, ruling: shape.ruling ?? (() => ''), ...(shape.scenes ? { scenes: shape.scenes } : {}) });
    const deps: CollectorDeps = {
      signingCache: cache, merged: new Map(PRS.map(pr => [pr, 'm'.repeat(40)])), cacheDir: root,
      landedHead: pr => indexLandLedger(land).landedHead(pr),
      prMeta: pr => ({ head: heads.get(pr)!, files: shape.files?.(pr) ?? ['src/x.ts'], title: `T${pr}`, body: shape.body?.(pr) ?? null, headRef: null }),
      receipt: (pr, head) => {
        reads.push(pr);
        const exit = shape.exit ? shape.exit(pr) : 0;
        return exit === null ? null : { head, dir: `PREGATE-${exit ? 'RED' : 'GREEN'}/${pr}`, focusedFiles: 1, focused: { pass: 1, fail: exit }, focusedExit: exit };
      },
      security: () => security,
      budget: { budgetMs: 1_000_000, hardBudgetMs: 10_000_000, carryMaxMs: 3 * 3_600_000, clock: () => clock.t },
    };
    return { cache, deps };
  };
  return {
    root, reads, outcomes, tick, clock,
    move(pr: number, head: string) { heads.set(pr, head); appendFileSync(land, landed(pr, head)); },
    setSecurity(s: string[]) { security = s; },
  };
}

/** PRs whose collect pass did a full fresh read (a hit only re-checks the receipt, so count the misses). */
const freshReads = (outcomes: string[], from: number) => outcomes.slice(from).filter(o => o.startsWith('collect:miss')).map(o => Number(o.split(':')[2]));

describe('JUDGE-CACHE-MISS-UNCHANGED-HEAD', () => {
  test('an unchanged head is a hit in the next tick process; a moved head costs exactly one read', () => {
    const w = world();
    const t1 = w.tick();
    collectPrFacts(PRS, t1.deps);
    expect(freshReads(w.outcomes, 0).sort()).toEqual(PRS); // cold: every PR read once

    // next tick = a new process: nothing re-read, every PR served and the sign step hits
    let mark = w.outcomes.length;
    const t2 = w.tick();
    const view = collectPrFacts(PRS, t2.deps);
    expect(freshReads(w.outcomes, mark)).toEqual([]);
    expect(w.outcomes.slice(mark).filter(o => o.startsWith('collect:hit')).length).toBe(PRS.length);
    expect([...view.values()].every(f => f.receipt && !f.carried)).toBe(true);
    const fresh = createFreshFacts(t2.deps, c => [Number(c.id)]);
    mark = w.outcomes.length;
    const cell = { id: '102', status: 'yellow' } as Parameters<typeof fresh>[0];
    const prior = fresh(cell);
    expect(fresh(cell, prior).get(102)?.landedHead).toBe(H(102));
    expect(w.outcomes.slice(mark)).toEqual(['sign:hit:102', 'sign:hit:102']);

    // a head change: one miss for that PR only, then a hit again
    w.move(103, H(9103));
    mark = w.outcomes.length;
    const t3 = w.tick();
    const v3 = collectPrFacts(PRS, t3.deps);
    expect(freshReads(w.outcomes, mark)).toEqual([103]);
    expect(v3.get(103)?.landedHead).toBe(H(9103));
    mark = w.outcomes.length;
    collectPrFacts(PRS, w.tick().deps);
    expect(freshReads(w.outcomes, mark)).toEqual([]);
  });

  test('changed mutable evidence is not served; the active PR is read first', () => {
    const w = world();
    collectPrFacts(PRS, w.tick().deps);
    w.move(104, H(9104));
    const mark = w.outcomes.length;
    const order: number[] = [];
    const t = w.tick();
    collectPrFacts(PRS, { ...t.deps, budget: { ...t.deps.budget!, onPr: s => order.push(s.pr) } });
    expect(order[0]).toBe(104); // activity first
    expect(freshReads(w.outcomes, mark)).toEqual([104]);
    // a new security finding on an unchanged head: the cached row fails its re-check and the PR is read fresh
    w.setSecurity(['finding']);
    const m2 = w.outcomes.length;
    const v = collectPrFacts(PRS, w.tick().deps);
    expect(freshReads(w.outcomes, m2).sort()).toEqual(PRS);
    expect(v.get(101)?.securityFindings).toEqual(['finding']);
  });

  test('an inactive PR is refreshed once per inactive_refresh_ticks passes', () => {
    const w = world(3);
    collectPrFacts(PRS, w.tick().deps); // pass 1: cold reads
    const perPass: number[][] = [];
    for (let i = 0; i < 5; i++) {
      const mark = w.outcomes.length;
      collectPrFacts(PRS, w.tick().deps);
      perPass.push(freshReads(w.outcomes, mark).sort());
    }
    // passes 2,3 reuse · pass 4 refreshes (3 passes since the read) · 5,6 reuse
    expect(perPass).toEqual([[], [], PRS, [], []]);
  });

  test('a new ruling reads its own PR again in the next tick and no other', () => {
    const rows = new Map<number, string>();
    const w = world(1000, { ruling: pr => rows.get(pr) ?? '' });
    collectPrFacts(PRS, w.tick().deps);
    for (const said of ['EDGE and PROOF-OK', 'EDGE and PROOF-OK and PROOF-OPEN']) {
      rows.set(103, said);
      let mark = w.outcomes.length;
      collectPrFacts(PRS, w.tick().deps);
      expect(freshReads(w.outcomes, mark)).toEqual([103]);
      mark = w.outcomes.length;
      collectPrFacts(PRS, w.tick().deps);
      expect(freshReads(w.outcomes, mark)).toEqual([]);
    }
  });

  test('a first receipt and a new answer after a failing one are read in the next tick, and no other PR is', () => {
    const exits = new Map<number, number | null>([[101, null], [102, 1], [103, null], [104, 0]]);
    const w = world(1000, { exit: pr => exits.get(pr)! });
    collectPrFacts(PRS, w.tick().deps);
    let mark = w.outcomes.length;
    collectPrFacts(PRS, w.tick().deps);
    expect(freshReads(w.outcomes, mark)).toEqual([]);
    exits.set(101, 0); exits.set(102, 0);
    const t = w.tick();
    expect(PRS.map(pr => t.cache.tier(pr, t.deps))).toEqual(['active', 'active', 'reuse', 'reuse']);
    mark = w.outcomes.length;
    const view = collectPrFacts(PRS, t.deps);
    expect(freshReads(w.outcomes, mark).sort()).toEqual([101, 102]);
    expect([101, 102].map(pr => view.get(pr)?.receipt?.focusedExit)).toEqual([0, 0]);
  });

  test('a different rule epoch drops the persisted rows', () => {
    const w = world();
    collectPrFacts(PRS, w.tick().deps);
    const t = w.tick();
    const other = signingCache(w.root, () => null, () => {}, { file: join(w.root, 'sign-cache.json'), epoch: () => 'rules-2' });
    expect(other.tier(101, t.deps)).toBe('active');
  });

  // JUDGE-CACHE-STILL-MISS-AFTER-49478 (12-22 01:4x): #49478 folded the scene registry stamp into the epoch. Nearly every install
  // registers a few scenes (4614 → 4617 → 4620 across two rails), so every install threw the whole file away: each tick after a
  // rail started cold (collect cached 0 · pr-facts hit 4 / miss 92 in 30 min). An install with the same rules keeps the cache;
  // only the rows whose scene facts could read a changed id are read again.
  test('an install that only registers new scenes keeps every row its scene facts cannot see', () => {
    const old = [...simSceneIndex()][0]!; // a registered scene: the collector binds body scenes against the live registry
    let registry = new Map([old]);
    let rules = 'rules-1';
    const w = world(6, {
      scenes: () => registry, epoch: () => rules,
      // 104 touches a scene path too, but its body binds a registered scene — the collector never reads its diff for scenes
      body: pr => (pr === 102 ? 'proof: NEW-SCENE' : pr === 104 ? `proof: ${old[0]}` : null),
      files: pr => (pr === 103 || pr === 104 ? ['src/ux-sim/worlds/sim-world-op.yaml'] : ['src/x.ts']),
    });
    collectPrFacts(PRS, w.tick().deps); // cold
    // the rail: same rules, one more registered scene
    registry = new Map([...registry, ['NEW-SCENE', 'op']]);
    let mark = w.outcomes.length;
    collectPrFacts(PRS, w.tick().deps);
    // 102 names the new scene in its body · 103 binds no body scene and touches a scene path · 101 and 104 are served
    expect(freshReads(w.outcomes, mark).sort()).toEqual([102, 103]);
    expect(w.outcomes.slice(mark).filter(o => o.startsWith('collect:hit')).map(o => Number(o.split(':')[2])).sort()).toEqual([101, 104]);
    // no registry change: everything served
    mark = w.outcomes.length;
    collectPrFacts(PRS, w.tick().deps);
    expect(freshReads(w.outcomes, mark)).toEqual([]);
    // a rule change still drops every row
    rules = 'rules-2';
    mark = w.outcomes.length;
    collectPrFacts(PRS, w.tick().deps);
    expect(freshReads(w.outcomes, mark).sort()).toEqual(PRS);
  });

  test('section digests follow policy meaning, not comments or mapping order', () => {
    const a = mkdtempSync(join(tmpdir(), 'jb-rules-a-'));
    const b = mkdtempSync(join(tmpdir(), 'jb-rules-b-'));
    const c = mkdtempSync(join(tmpdir(), 'jb-rules-c-'));
    for (const [dir, judging] of [[a, 'x: 1\n'], [b, '# a note\nx:   1  # same\n'], [c, 'x: 2\n']] as const) {
      mkdirSync(join(dir, 'graphs/policies'), { recursive: true });
      writeFileSync(join(dir, 'graphs/policies/judging.yaml'), judging);
      writeFileSync(join(dir, 'graphs/policies/judge-standards.yaml'), 'y: [1]\n');
    }
    const reads = withRuleReads(a, () => { (readPolicy('judging.yaml', '') as Record<string, unknown>).x; return currentRuleReads()!; });
    expect(readsMatch(reads, policyDocuments(b))).toBe(true);
    expect(readsMatch(reads, policyDocuments(c))).toBe(false);
    expect(() => policyDocuments(mkdtempSync(join(tmpdir(), 'jb-rules-none-')))).toThrow();
  });

  test('unread sections do not invalidate a recorded read', () => {
    const root = (judging: string) => {
      const dir = mkdtempSync(join(tmpdir(), 'jb-rules-live-')); mkdirSync(join(dir, 'graphs/policies'), { recursive: true });
      writeFileSync(join(dir, 'graphs/policies/judging.yaml'), judging); writeFileSync(join(dir, 'graphs/policies/judge-standards.yaml'), 'y: [1]\n');
      return dir;
    };
    const a = root('x: 1\nlive_proof: { kinds: [mac] }\n');
    const reads = withRuleReads(a, () => { (readPolicy('judging.yaml', '') as Record<string, unknown>).x; return currentRuleReads()!; });
    expect(readsMatch(reads, policyDocuments(root('x: 1\nlive_proof: { kinds: [mac], device_kinds: [mac] }\n')))).toBe(true);
    expect(readsMatch(reads, policyDocuments(root('x: 2\nlive_proof: { kinds: [mac] }\n')))).toBe(false);
  });

  test('the refresh interval is a judging.yaml policy value', () => {
    expect(loadPrFactsCachePolicy().inactiveRefreshTicks).toBeGreaterThanOrEqual(1);
    const dir = mkdtempSync(join(tmpdir(), 'jb-policy-'));
    writeFileSync(join(dir, 'j.yaml'), 'pr_facts_cache:\n  inactive_refresh_ticks: 4\n');
    expect(loadPrFactsCachePolicy(join(dir, 'j.yaml')).inactiveRefreshTicks).toBe(4);
    expect(loadPrFactsCachePolicy(join(dir, 'missing.yaml')).inactiveRefreshTicks).toBe(1);
  });
});


describe('scene list digest rows', () => {
  test('shares a list, fences old readers and rejects a missing or corrupt list', () => {
    const index = new Map([['SCENE-A', 'supervisors'], ['SCENE-B', 'judge']]);
    const w = world(100, { scenes: () => index, body: pr => pr === 101 ? 'SCENE-A' : null });
    collectPrFacts(PRS, w.tick().deps);
    const dir = join(w.root, 'sign-cache.json.d');
    const listDir = join(w.root, 'sign-cache.json.scenes');
    const row = JSON.parse(readFileSync(join(dir, '101.json'), 'utf8'));
    expect(row.scenes).toBeNull();
    expect(row.scenesDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(readdirSync(listDir)).toEqual([`${row.scenesDigest}.json`]);
    for (const pr of PRS) expect(JSON.parse(readFileSync(join(dir, `${pr}.json`), 'utf8')).scenesDigest).toBe(row.scenesDigest);
    const m = w.outcomes.length;
    collectPrFacts(PRS, w.tick().deps);
    expect(freshReads(w.outcomes, m)).toEqual([]);
    rmSync(join(listDir, `${row.scenesDigest}.json`));
    const m2 = w.outcomes.length;
    collectPrFacts(PRS, w.tick().deps);
    expect(freshReads(w.outcomes, m2).sort()).toEqual(PRS);
    writeFileSync(join(listDir, `${row.scenesDigest}.json`), '[]');
    const m3 = w.outcomes.length;
    collectPrFacts(PRS, w.tick().deps);
    expect(freshReads(w.outcomes, m3).sort()).toEqual(PRS);
  });

  test('changed scene refuses only the rows that name it', () => {
    const index = new Map([['SCENE-A', 'supervisors'], ['SCENE-B', 'judge']]);
    const w = world(100, { scenes: () => index, body: pr => pr === 101 ? 'SCENE-A' : null });
    collectPrFacts(PRS, w.tick().deps);
    index.set('SCENE-A', 'judge');
    const m = w.outcomes.length;
    collectPrFacts(PRS, w.tick().deps);
    expect(freshReads(w.outcomes, m)).toEqual([101]);
  });
});


test('bounded inline migration preserves checks, marks and original row content', () => {
  const index = new Map([['SCENE-A', 'judge']]);
  const w = world(100, { scenes: () => index, migrationLimit: 2 });
  collectPrFacts(PRS, w.tick().deps);
  const file = join(w.root, 'sign-cache.json'), dir = `${file}.d`, lists = `${file}.scenes`;
  const head = JSON.parse(readFileSync(file, 'utf8'));
  head.checks['101'] = { pass: head.pass, rowPass: 1, land: 'dummy', review: 'dummy' };
  head.receiptMarks['101'] = { mark: 'saved', head: 'a', rowPass: 1, land: 'dummy', review: 'dummy' };
  writeFileSync(file, JSON.stringify(head));
  const old: Record<string, unknown>[] = [];
  for (const pr of PRS) {
    const path = join(dir, `${pr}.json`), row = JSON.parse(readFileSync(path, 'utf8'));
    row.scenes = [...index]; delete row.scenesDigest; old.push(row); writeFileSync(path, JSON.stringify(row));
  }
  // Checks matching a real row are preserved, not invalidated by the conversion.
  const r = old[0] as any;
  head.checks['101'] = { pass: head.pass, rowPass: r.pass, land: r.land, review: r.review };
  head.receiptMarks['101'] = { mark: 'saved', head: r.facts.landedHead, rowPass: r.pass, land: r.land, review: r.review };
  writeFileSync(file, JSON.stringify(head));
  const tick = w.tick();
  for (const pr of PRS) tick.cache.tier(pr, tick.deps, true);
  tick.cache.flush(true);
  const rows = PRS.map(pr => JSON.parse(readFileSync(join(dir, `${pr}.json`), 'utf8')));
  expect(rows.filter(r => r.scenesDigest).length).toBe(2);
  for (let i = 0; i < 2; i++) {
    const { scenes: _scenes, scenesDigest: _digest, ...rest } = rows[i];
    const { scenes: _oldScenes, ...original } = old[i] as any;
    expect(rest).toEqual(original);
  }
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  expect(saved.checks['101']).toEqual(head.checks['101']);
  expect(saved.receiptMarks['101']).toEqual(head.receiptMarks['101']);
  expect(readdirSync(lists)).toHaveLength(1);
});

test('PR collection scene completes a contended walk and preserves its records', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-collect-pr-'));
  try {
    const scenario = contendedWalkScenarios[0]!;
    const result = await scenario.run({ universeRoot: root, engine: 'legacy', seed: 1, world: 'judge', scenarioId: scenario.id,
      recorder: { event() {} } } as unknown as Parameters<typeof scenario.run>[0]);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('flush removes an unreferenced list but retains a named list', () => {
  const index = new Map([['A', 'judge']]);
  const w = world(100, { scenes: () => index });
  collectPrFacts(PRS, w.tick().deps);
  const dir = join(w.root, 'sign-cache.json.scenes');
  const live = readdirSync(dir)[0]!;
  const unused = `${'f'.repeat(64)}.json`; writeFileSync(join(dir, unused), '[]');
  const t = w.tick(); t.cache.beginPass(); t.cache.flush(true);
  expect(readdirSync(dir)).toEqual([live]);
});

test('scene index stamp tracks mutations to the same map', () => {
  const index = new Map([['ONE', 'supervisors']]);
  const original = sceneIndexStamp(index);
  index.set('ONE', 'ops');
  expect(sceneIndexStamp(index)).not.toBe(original);
  index.set('TWO', 'supervisors');
  expect(sceneIndexStamp(index)).not.toBe(original);
  index.delete('TWO');
  index.set('ONE', 'supervisors');
  expect(sceneIndexStamp(index)).toBe(original);
});
