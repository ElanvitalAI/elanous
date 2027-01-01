import { readPregateReceipt } from '../kit/receipt/index.js';
import { decideCachePath, readDecideCache } from './incremental-decide.js';
import { loadIncidentPolicy } from './lane-order.js';
import { loadIncidentPolicy as loadKitIncidentPolicy, readIncidents } from '../kit/incident/index.js';
import { loadRepairCellPolicy } from './repair-cell.js';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendLedger, attributedTestInterference, classifyLandExit, fixFor, isTestInterferencePreflight, tscCause, declaredAfter, decide, orderedAfter, planPostLandReviews, readLedger, refusalContext, replayAttempt, security4Hits, tickLand, type Facts, type LandDeps, setHold } from './land-graph.js';

import { DEFAULT_SECURITY_FU_POLICY } from './post-land-security-fu.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/GOAL-BD-SEES-LAND-DECIDE-DEFERRAL-PROOF.js';

const pr = { number: 40001, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN' as const, title: 't', author: 'TC', files: ['src/x.ts'] };
const receipt = { dir: '/r/40001-aaaaaaaaaaaa-minim5', head: 'a'.repeat(40), host: 'minim5', focused: ['src/x.test.ts'], rawDir: '/raw' };
const ORG = join(mkdtempSync(join(tmpdir(), 'lg-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const facts = (o: Partial<Facts> = {}): Facts => ({ org: { path: ORG }, pr, receipt, olderReceiptHead: null, focused: { pass: 9, fail: 0 }, hold: null, security: [], landedBefore: false, ...o });

describe('declared landing order', () => {
  test('parses both explicit forms without matching ordinary prose', () => {
    expect(declaredAfter('after: #12\n착지 순서: after #34\nprose after #56')).toEqual([12, 34]);
  });
  test('unmerged predecessor waits; merged predecessor proceeds', async () => {
    const current = { ...pr, body: 'after: #12' };
    const dep = { ...pr, number: 12 };
    expect(await orderedAfter(current, async () => dep)).toEqual({ action: 'wait', why: 'ordered-after #12 not merged or unreadable' });
    expect(await orderedAfter(current, async () => ({ ...dep, state: 'MERGED' }))).toBeNull();
    expect((await orderedAfter(current, async () => null))?.action).toBe('wait');
  });
  test('rejects transitive cycles and self references', async () => {
    const current = { ...pr, body: 'after: #12' };
    const dep = { ...pr, number: 12, body: `after: #${pr.number}` };
    expect((await orderedAfter(current, async () => dep))?.why).toContain('cycle');
    expect((await orderedAfter({ ...pr, body: `after: #${pr.number}` }, async () => null))?.action).toBe('refuse');
  });
});

describe('decide', () => {
  test('same-head receipt + focused 0 fail → land', () => { expect(decide(facts()).action).toBe('land'); });
  test('LAND-GATE-REQUIRE-CONTRACT-SCENE: a green focused receipt whose contract scene is missing or unchecked does not land', () => {
    const missing = decide(facts({ receipt: { ...receipt, contractScenes: 'red' } }));
    expect([missing.action, missing.cls]).toEqual(['refuse', 'contract-scene-absent']);
    expect(missing.why).toBe('contract proof scene missing or red on this head');
    const unchecked = decide(facts({ receipt: { ...receipt, contractScenes: 'absent' } }));
    expect([unchecked.action, unchecked.cls, unchecked.card?.to]).toEqual(['refuse', 'contract-scene-absent', ['TC']]);
    expect(unchecked.why).toBe('contract proof scene was not checked on this head');
    expect(decide(facts({ receipt: { ...receipt, contractScenes: 'green' } })).action).toBe('land');
  });
  test('receipt of an older head → stale-head card to the author', () => {
    const d = decide(facts({ receipt: null, olderReceiptHead: 'b'.repeat(40) }));
    expect([d.action, d.cls, d.card?.to]).toEqual(['refuse', 'stale-head', ['TC']]);
    expect(d.card?.body).toContain('bbbbbbbbbbbb');
  });
  test('doc-only with empty focused → L0 land; code with empty focused → refuse', () => {
    expect(decide(facts({ pr: { ...pr, files: ['docs/a.md'] }, receipt: { ...receipt, focused: [] }, focused: null })).lane).toBe('L0-doc-only');
    expect(decide(facts({ receipt: { ...receipt, focused: [] }, focused: null })).cls).toBe('no-focused-stage');
  });
  test('AUTOPSY-LAND-NO-FOCUSED-STAGE: a light RED whose only failed step is no-focused-stage stays that class (not pregate-red)', () => {
    const red = { ...receipt, focused: [] as string[], grade: 'L2', focusedExit: null, red: { failed: [{ name: 'no-focused-stage', exit: 1 }], failure: 'no-focused-stage' } };
    const d = decide(facts({ receipt: red, focused: null }));
    expect([d.action, d.cls]).toEqual(['refuse', 'no-focused-stage']);
    expect(d.why).toContain('no focused');
  });
  test('only security-4 findings bind', () => { expect(decide(facts({ security: ['auth:x'] })).cls).toBe('security-finding'); });
  test('cardSeat overrides every recipient', () => { expect(decide(facts({ hold: 'x', cardSeat: 'TEST-LAND' })).card?.to).toEqual(['TEST-LAND']); });
});

describe('decide · JUD-RELAX land rule (CEO 11-26)', () => {
  test('swept raw + receipt focused step exit 0 → land (bun exit 0 ⇔ 0 fail)', () => {
    const d = decide(facts({ focused: { swept: true, exit: 0 } }));
    expect([d.action, d.why.includes('focused step exit 0')]).toEqual(['land', true]);
  });
  test('swept raw exit 1 → refuse; with a baseline-name-diff introduced 0 → land', () => {
    expect(decide(facts({ focused: { swept: true, exit: 1 } })).cls).toBe('baseline-failing-focused');
    const nd = { receipt: '/nd.json', command: 'bun test a', headPass: 30, headFail: 2 };
    expect(decide(facts({ focused: { swept: true, exit: 1 }, baselineDiff: nd })).action).toBe('land');
    expect(decide(facts({ focused: { pass: 30, fail: 2 }, baselineDiff: nd })).action).toBe('land');
  });
  test('L0 receipt (focused stage skipped, list recorded) on doc-only files → L0 land · on code → refuse', () => {
    const l0 = { ...receipt, focused: ['test/rules-contract.test.ts'], grade: 'L0', focusedExit: null };
    const doc = decide(facts({ pr: { ...pr, files: ['docs/conductor/A.md'] }, receipt: l0, focused: 'unreadable' }));
    expect([doc.action, doc.lane]).toEqual(['land', 'L0-doc-only']);
    expect(decide(facts({ receipt: l0, focused: 'unreadable' })).cls).toBe('no-focused-stage');
  });
  test('hot file is no longer a JUD review wait', () => {
    expect(decide(facts({ pr: { ...pr, files: ['src/index.ts', 'package.json'] } })).action).toBe('land');
  });
  test('security-4 path: no Terra → wait review-required (card author) · PASS/WARN → land · FAIL → wait · security finding → refuse', () => {
    const sec = { ...pr, files: ['src/oauth/refresh.ts'] };
    const none = decide(facts({ pr: sec }));
    expect([none.action, none.cls, none.card?.to]).toEqual(['wait', 'review-required', ['TC']]);
    expect(none.card?.body).toContain('the review loop reviews this PR-own diff once (graphs/policies/review-mix.yaml picks terra | claude-acp)'); // LAND-NO-SPIN (d)
    expect(decide(facts({ pr: sec, terra: { verdict: 'pass', securityFindings: [] } })).action).toBe('land');
    expect(decide(facts({ pr: sec, terra: { verdict: 'WARN', securityFindings: [] } })).action).toBe('land');
    expect(decide(facts({ pr: sec, terra: { verdict: 'fail', securityFindings: [] } })).cls).toBe('review-required');
    expect(decide(facts({ pr: sec, terra: { verdict: 'pass', securityFindings: ['secret-leak:x'] } })).cls).toBe('security-finding');
  });
  test('non-security path ignores Terra entirely', () => {
    expect(decide(facts({ terra: { verdict: 'fail', securityFindings: [] } })).action).toBe('land');
  });
  test('security-4 path classes', () => {
    expect(security4Hits(['src/oauth/a.ts', 'src/secret/b.ts', 'src/pty/c.ts', 'src/disk-steward/d.ts', 'src/els/server-auth.ts', 'scripts/vm-deploy.sh'])
      .map(x => x.split(':')[0])).toEqual(['auth', 'secret', 'remote-exec', 'destroy', 'auth', 'remote-exec']);
    // One shared table with the judge-butler (GREEN-DEFINITION-ONE): the land path's authority boundary only · tests/patches never.
    expect(security4Hits(['src/cli/land-graph-cli.ts', 'src/org/land-authority.ts', 'src/org/org-map.ts', 'seat-state/OP/tools/op-waiver.sh'])
      .map(x => x.split(':')[0])).toEqual(['auth', 'auth', 'auth']);
    expect(security4Hits(['src/land-graph/land-graph.ts', 'seat-state/OP/patches/JUD-RELAX-op-waiver-security-only.patch', 'src/pty/spawn.test.ts'])).toEqual([]);
    expect(security4Hits(['src/org/seat-roles.ts', 'src/user-config-codex-credits.ts', 'docs/a.md', 'src/llm/token-count.ts'])).toEqual([]);
  });
});

describe('classifyLandExit (11-25 STOP lines)', () => {
  const rows: Array<[number, string, string]> = [
    [9, 'STOP isolation-gate rc=1 (전체 트리 검사 — pr land 와 같은 검사)', 'isolation-gate'],
    [6, 'STOP preflight rc=1', 'ratchet-preflight'],
    [6, 'STOP preflight test interference', 'test-interference'],
    [8, 'STOP baseline failure-name diff', 'baseline-failing-focused'],
    [7, 'STOP merge rc=1', 'merge-conflict'],
    [10, 'STOP tsc-preflight rc=1', 'tsc'],
    [10, 'STOP verdict-hold-at-merge(/x/jud-1-a.json)', 'held'],
    [4, 'STOP focused 원문 불명/실패:  64 pass  4 fail ', 'baseline-failing-focused'],
    [4, 'STOP focused 원문 불명/실패: ', 'no-focused-stage'],
    [4, 'REFUSE base=feat/x', 'base-not-main'],
    [3, 'STOP 같은 head(abc) pregate 영수 없음 — 먼저 pregate.py 1 --light', 'no-receipt'],
    [3, '', 'gh-error'],
    [5, 'STOP waiver rc=6', 'review-disposition'],
  ];
  for (const [rc, text, cls] of rows) test(`rc ${rc} «${text}» → ${cls}`, () => { expect(classifyLandExit(rc, `OK baseline-name-diff\n${text}`) as string | null).toBe(cls); });
  test('rc 0 → null', () => { expect(classifyLandExit(0, 'STOP x')).toBeNull(); });
});

describe('replayAttempt', () => {
  test('doc-only STOP is an intended divergence', () => {
    expect(replayAttempt(40130, 'a', 4, 'OPEN', 'STOP focused 원문 불명/실패: \n', true)).toMatchObject({ graph: 'land', match: false, note: 'intended: L0 doc-only lane lands with receipt' });
  });
  test('rc≠0 but MERGED = landed', () => { expect(replayAttempt(1, 'a', 1, 'MERGED', '', false)).toMatchObject({ graph: 'land', match: true }); });
});

describe('tickLand', () => {
  test('independent literal: overlapping files wait even with four available slots', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-serial-'));
    const a = { ...pr, number: 41001, files: ['src/shared.ts'] };
    const b = { ...pr, number: 41002, files: ['src/shared.ts'] };
    const c = { ...pr, number: 41003, files: ['src/other.ts'] };
    const landed: number[] = [];
    const result = await tickLand({
      now: () => new Date('2026-11-25T21:00:00Z'), stateRoot: root, mode: 'live', synthetic: true, slots: 4,
      listPrs: async () => [a, b, c], prNow: async n => [a, b, c].find(p => p.number === n)!,
      receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async p => { landed.push(p.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
    });
    expect(landed).toEqual([41001, 41003]);
    expect(result.landed).toEqual([41001, 41003]);
    expect(result.decisions.map(d => [d.pr, d.action, d.cls ?? null])).toEqual([
      [41001, 'land', null], [41002, 'wait', 'main-moved-overlap'], [41003, 'land', null],
    ]);
  });

  test('LAND-PRNOW-LISTED: decide reads reuse the list · the pre-merge re-read still refuses a head that moved or a hold set after the list', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-listed-'));
    const moved = { ...pr, number: 41301, files: ['src/m.ts'] };
    const held = { ...pr, number: 41302, files: ['src/h.ts'] };
    const reads: number[] = [];
    const landed: number[] = [];
    const result = await tickLand({
      now: () => new Date('2026-12-22T05:40:00Z'), stateRoot: root, mode: 'live', synthetic: true, slots: 4,
      listPrs: async () => [moved, held],
      // the only live read is the one right before the merge: by then #41301 has a new head and #41302 got a hold
      prNow: async n => {
        reads.push(n);
        if (n === moved.number) return { ...moved, head: 'f'.repeat(40) };
        setHold(root, held.number, 'set after the list', 'OP');
        return held;
      },
      receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async p => { landed.push(p.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
    });
    expect(landed).toEqual([]);
    expect(result.landed).toEqual([]);
    expect(reads.sort()).toEqual([41301, 41302]);   // one fresh read each, at the merge door — none in the decide pass
    const rows = readLedger(root).filter(r => r.event === 'refused');
    expect(rows.find(r => r.pr === moved.number)).toMatchObject({ cls: 'head-moved' });
    expect(rows.find(r => r.pr === held.number)).toMatchObject({ cls: 'held' });
  });

  test('LAND-TICK-CEILING: reserved lands run in parallel (disjoint files) · same file stays serial · phases recorded', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-par-'));
    const ps = [
      { ...pr, number: 41201, files: ['src/a.ts'] }, { ...pr, number: 41202, files: ['src/b.ts'] },
      { ...pr, number: 41203, files: ['src/a.ts'] }, { ...pr, number: 41204, files: ['src/c.ts'] },
    ];
    let live = 0; let peak = 0;
    const result = await tickLand({
      now: () => new Date('2026-12-01T07:00:00Z'), stateRoot: root, mode: 'live', synthetic: true, slots: 3,
      listPrs: async () => ps, prNow: async n => ps.find(p => p.number === n)!,
      receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => { live++; peak = Math.max(peak, live); await new Promise(r => setTimeout(r, 30)); live--; return { rc: 0, text: '' }; },
      post: () => {}, record: () => {},
    });
    expect(peak).toBe(3);
    expect([...result.landed].sort()).toEqual([41201, 41202, 41204]);
    expect(result.decisions.find(d => d.pr === 41203)?.cls).toBe('main-moved-overlap');
    expect(result.phases?.longest).toBe('land');
    expect(result.phases!.landMs).toBeGreaterThanOrEqual(25);
    expect(result.phases!.landMs).toBeLessThan(90); // parallel: ≈ one land (30 ms), not three in a row (90 ms)
  });

  // Model assumption (not a wall-clock measurement): tick = decide 1 + slowest parallel land + post 2 + cooldown 2 min. The real
  // parallel wall time is the test above (phases.landMs); this one checks that slots × disjoint files fill an hour.
  test('LAND-TICK-CEILING sim (model): queue held at 12 · some files overlap · one hour lands ≥ 20 (seed 1–5)', async () => {
    const MIN = 60_000;
    for (const seed of [1, 2, 3, 4, 5]) {
      let x = seed * 2654435761 % 4294967296;
      const rnd = () => { x = (x * 1664525 + 1013904223) % 4294967296; return x / 4294967296; };
      const root = mkdtempSync(join(tmpdir(), `lg-sim-${seed}-`));
      let next = 42000;
      let vt = Date.parse('2026-12-01T07:00:00Z');
      const hourLater = vt + 60 * MIN;
      // 12 waiting PRs · files from a pool of 10 hot files → part of the queue overlaps (the file serializer's job).
      const mk = () => ({ ...pr, number: next++, files: [`src/hot${Math.floor(rnd() * 10)}.ts`] });
      let open = Array.from({ length: 12 }, mk);
      let lands = 0; let ticks = 0;
      while (vt < hourLater) {
        let landMin = 0;
        const res = await tickLand({
          now: () => new Date(vt), stateRoot: root, mode: 'live', synthetic: true, slots: 6, // the allocator's cap after the conflict fix (25 waiting ÷ 1 → up)
          listPrs: async () => open, prNow: async n => open.find(p => p.number === n) ?? null,
          receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
          land: async () => { landMin = Math.max(landMin, 5 + rnd() * 3); return { rc: 0, text: '' }; }, // a land ≈ 5–8 min (12-01 실측 ledger)
          post: () => {}, record: () => {},
        });
        ticks++;
        // Tick wall time = decide 1 + the parallel lands (the slowest) + finisher/post 2 · next fire ≤ cooldown 2 min after.
        const tickEnd = vt + (1 + landMin + 2) * MIN;
        if (tickEnd <= hourLater) lands += res.landed.length;
        open = [...open.filter(p => !res.landed.includes(p.number)), ...res.landed.map(mk)];
        vt = tickEnd + 2 * MIN;
      }
      expect({ seed, ok: lands >= 20 }).toEqual({ seed, ok: true });
      expect(ticks).toBeGreaterThanOrEqual(4);
    }
  });

  test('a moved head keeps its guard but does not consume a slot or reserve paths', async () => {
    for (const slots of [1, 2]) {
      const root = mkdtempSync(join(tmpdir(), 'lg-head-moved-slot-'));
      const a = { ...pr, number: 41011, files: ['src/shared.ts'] };
      const b = { ...pr, number: 41012, files: ['src/shared.ts'] };
      const landed: number[] = [];
      const result = await tickLand({
        now: () => new Date('2026-11-25T21:00:00Z'), stateRoot: root, mode: 'live', slots,
        listPrs: async () => [a, b], prNow: async n => n === a.number ? { ...a, head: 'new-head' } : b,
        receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
        land: async p => { landed.push(p.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      });
      expect(readLedger(root).some(d => d.pr === a.number && d.event === 'refused' && d.cls === 'head-moved')).toBe(true);
      expect(landed).toEqual([b.number]);
    }
  });

  const deps = (stateRoot: string, over: Partial<LandDeps> = {}): LandDeps => ({
    now: () => new Date('2026-11-25T21:00:00Z'), stateRoot, mode: 'live', slots: 2,
    listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt, olderReceiptHead: () => null,
    focused: () => ({ pass: 9, fail: 0 }), security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, ...over,
  });
  for (const name of ['contract-scenes', 'core-proof']) {
    for (const status of [undefined, 'green']) {
      test(`contract scene refusal from failed ${name} step with ${status ?? 'no'} record`, () => {
        const dir = mkdtempSync(join(tmpdir(), 'lg-scene-'));
        try {
          writeFileSync(join(dir, 'receipt.json'), JSON.stringify({
            head: pr.head, contractScenes: status && { status },
            steps: [{ name, exit: 1 }, { name: 'focused', exit: 0 }],
          }));
          const parsed = readPregateReceipt(dir, { red: true });
          expect(parsed?.contractScenes).toBe('red');
          expect(decide(facts({ receipt: parsed }))).toMatchObject({ action: 'refuse', cls: 'contract-scene-absent' });
        } finally { rmSync(dir, { recursive: true, force: true }); }
      });
    }
  }

  test('contract scene refusal replaces a pre-gate cached land with identical fingerprints', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-scene-cache-'));
    try {
      const d = deps(root, {
        slots: 0,
        incremental: {
          mainSha: () => 'a'.repeat(40),
          mainChangedFiles: () => new Set(),
          receiptFingerprint: () => 'unchanged',
        },
      });
      await tickLand(d);
      const cache = readDecideCache(root);
      expect(cache.entries[pr.number]?.action).toBe('land');
      writeFileSync(decideCachePath(root), JSON.stringify({ ...cache, schema: 'land-decide-cache/2' }));
      const tick = await tickLand({ ...d, slots: 1, receipt: () => ({ ...receipt, contractScenes: 'red' }) });
      expect(tick.decisions[0]).toMatchObject({ action: 'refuse', cls: 'contract-scene-absent' });
      expect(tick.landed).toEqual([]);
      expect(tick.incremental?.evaluated).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('incident card names the single notified writer or repair owner across retries', async () => {
    const incident = loadIncidentPolicy()!;
    const policy = loadRepairCellPolicy();
    // OP remains the card ledger owner; the incident coordinator receives the unmapped refusal.
    for (const [body, author, owner, recipient] of [
      ['작성: UX', 'MK', 'UX', 'UX'],
      ['', 'MK', 'MK', 'MK'],
      ['', 'DSP', 'OP', 'TRAIN-MANAGER'],
    ] as const) {
      const root = mkdtempSync(join(tmpdir(), 'lg-recipient-'));
      try {
        const current = { ...pr, author, body };
        const posts: string[] = [];
        const d = deps(root, { incident, listPrs: async () => [current], prNow: async () => current,
          repairCell: { policy: () => policy, board: () => null, add: () => {} },
          land: async () => ({ rc: 10, text: 'STOP tsc-preflight rc=1' }), post: to => { posts.push(to); } });
        await tickLand(d);
        await tickLand(d);
        expect(readLedger(root).filter(r => r.event === 'card').map(r => r.to)).toEqual([[owner]]);
        expect(posts).toEqual(recipient ? [recipient] : []);
        const opened = readIncidents({ stateRoot: root, policy: loadKitIncidentPolicy().policy!, domain: 'land-refusal' }).filter(r => r.state !== 'resolved');
        expect(opened.map(r => r.owner)).toEqual([owner]);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });
  test('synthetic tick waits for predecessor then lands after it merges, without OP HOLD', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-order-'));
    const current = { ...pr, body: 'after: #12' };
    let merged = false; let lands = 0;
    const d = deps(root, { synthetic: true, org: { path: ORG }, listPrs: async () => [current],
      prNow: async n => n === 12 ? { ...pr, number: 12, state: merged ? 'MERGED' : 'OPEN' } : current,
      land: async () => { lands++; return { rc: 0, text: '' }; } });
    const waiting = await tickLand(d);
    expect([lands, waiting.decisions[0]?.action, waiting.decisions[0]?.why]).toEqual([0, 'wait', 'ordered-after #12 not merged or unreadable']);
    merged = true;
    const done = await tickLand(d);
    expect([lands, done.landed]).toEqual([1, [pr.number]]);
  });
  test('a declaration added before the merge is rechecked', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-order-fresh-')); let lands = 0;
    const result = await tickLand(deps(root, { synthetic: true, org: { path: ORG },
      prNow: async n => n === 12 ? { ...pr, number: 12 } : { ...pr, body: 'after: #12' },
      land: async () => { lands++; return { rc: 0, text: '' }; } }));
    expect(lands).toBe(0);
    expect(result.decisions.at(-1)?.why).toContain('ordered-after #12');
  });
  test('a refused gate on the same head is not re-run next tick', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-')); let lands = 0; const state = 'OPEN' as const;
    const d = deps(root, { land: async () => { lands++; return { rc: 9, text: 'STOP isolation-gate rc=1' }; }, prNow: async () => ({ ...pr, state }) });
    await tickLand(d); await tickLand(d);
    expect(lands).toBe(1);
  });
  test('a JUD HOLD verdict on file vetoes like a hold (re-checked before the merge)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-')); let lands = 0;
    const res = await tickLand(deps(root, { org: { path: ORG }, judHold: () => ({ reason: 'HOLD verdict hold-40001', by: 'JUD' }), land: async () => { lands++; return { rc: 0, text: '' }; } }));
    expect([lands, res.decisions[0]?.action]).toEqual([0, 'hold']);
  });
  test('stale revert refusal delivers the declaration candidate without landing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-')); const posts: string[] = []; let lands = 0;
    const candidate = '의도된 삭제: src/x.ts (의도 확인 후 사용)';
    await tickLand(deps(root, {
      org: { path: ORG }, staleRevert: () => ({ ok: false, why: 'src/x.ts (own)', detail: candidate }),
      post: (_to, body) => { posts.push(body); }, land: async () => { lands++; return { rc: 0, text: '' }; },
    }));
    expect(lands).toBe(0);
    expect(posts.some(body => body.includes(candidate))).toBe(true);
  });
  // LAND10-RESTICKY-REFUSAL — the #40516 shape (11-27): refused stale-base-revert, then the author added the
  // «의도된 삭제» lines to the PR body at the SAME head. The refusal used to stick until a new head.
  describe('same-head refusal re-judged when its context changes (#40516 shape)', () => {
    const DECLARED = '의도된 삭제: graphs/triggers/a.yaml (moved to agent.yaml)';
    const world = (root: string, over: Partial<LandDeps> = {}) => {
      const st = { body: 'feat: move triggers', guard: 0, lands: 0, hold: null as null | { reason: string; by: string } };
      const cur = () => ({ ...pr, body: st.body });
      const d = deps(root, {
        org: { path: ORG }, listPrs: async () => [cur()], prNow: async () => cur(), judHold: () => st.hold,
        staleRevert: p => { st.guard++; return (p.body ?? '').includes('의도된 삭제') ? { ok: true } : { ok: false, why: 'graphs/triggers/a.yaml←30ee342ce9 (not own)' }; },
        land: async () => { st.lands++; return { rc: 0, text: '' }; }, ...over,
      });
      return { st, d };
    };
    test('body unchanged → the refusal sticks (guard runs once) · body gains «의도된 삭제» → same head re-judged and lands', async () => {
      const root = mkdtempSync(join(tmpdir(), 'lg-')); const { st, d } = world(root);
      await tickLand(d); await tickLand(d);
      expect([st.guard, st.lands]).toEqual([1, 0]);
      const refused = readLedger(root).filter(r => r.event === 'refused');
      expect(refused.map(r => r.cls)).toEqual(['stale-base-revert']);
      expect(refused[0]!.ctx).toMatch(/^[0-9a-f]{16}$/);
      st.body = `feat: move triggers\n\n${DECLARED}`;
      const t3 = await tickLand(d);
      expect([st.guard, st.lands, t3.landed]).toEqual([2, 1, [40001]]);
      expect(t3.decisions[0]!.why).toContain('re-judge: context changed since refusal stale-base-revert');
    });
    test('a new receipt dir at the same head re-judges; the same context after a second refusal sticks again', async () => {
      const root = mkdtempSync(join(tmpdir(), 'lg-')); let dir = receipt.dir;
      const { st, d } = world(root, { receipt: () => ({ ...receipt, dir }) });
      await tickLand(d);
      dir = '/r/40001-aaaaaaaaaaaa-msb1';
      await tickLand(d); await tickLand(d);
      expect([st.guard, st.lands]).toEqual([2, 0]);
    });
    test('a HOLD set and cleared after the refusal re-judges the same head', async () => {
      const root = mkdtempSync(join(tmpdir(), 'lg-')); const { st, d } = world(root);
      await tickLand(d);
      st.hold = { reason: 'HOLD verdict hold-40001', by: 'JUD' };
      const held = await tickLand({ ...d, now: () => new Date('2026-11-25T21:05:00Z') });
      expect(held.decisions[0]!.action).toBe('hold');
      st.hold = null;
      await tickLand({ ...d, now: () => new Date('2026-11-25T21:10:00Z') });
      expect(st.guard).toBe(2);
    });
    test('a legacy refusal row without a context keeps sticking (no mass re-run on deploy)', async () => {
      const root = mkdtempSync(join(tmpdir(), 'lg-')); const { st, d } = world(root);
      appendLedger(root, { at: '2026-11-25T20:00:00.000Z', mode: 'live', pr: pr.number, head: pr.head, event: 'refused', cls: 'stale-base-revert', why: 'graphs/triggers/a.yaml←30ee342ce9' });
      st.body = DECLARED;
      await tickLand(d);
      expect([st.guard, st.lands]).toEqual([0, 0]);
    });
    test('context = body (CRLF/whitespace-normalized) ⊕ sorted labels ⊕ receipt dir ⊕ baseline-diff receipt', () => {
      const base = refusalContext({ body: 'a\nb' }, receipt);
      expect(refusalContext({ body: ' a\r\nb \n' }, receipt)).toBe(base);
      expect(refusalContext({ body: 'a\nb', labels: [] }, receipt)).toBe(base);
      expect(refusalContext({ body: 'a\nb', labels: ['x', 'y'] }, receipt)).toBe(refusalContext({ body: 'a\nb', labels: ['y', 'x'] }, receipt));
      expect(new Set([base, refusalContext({ body: 'a\nb', labels: ['x'] }, receipt), refusalContext({ body: 'a\nb' }, null),
        refusalContext({ body: 'a\nb' }, receipt, { receipt: '/nd.json' }), refusalContext({ body: 'a\nc' }, receipt)]).size).toBe(5);
    });
  });
  test('shadow posts no card unless a card seat is set', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-')); const posts: string[] = [];
    await tickLand(deps(root, { mode: 'shadow', receipt: () => null, post: to => { posts.push(to); } }));
    expect(posts).toEqual([]);
    await tickLand(deps(mkdtempSync(join(tmpdir(), 'lg-')), { mode: 'shadow', cardSeat: 'TEST-LAND', receipt: () => null, post: to => { posts.push(to); } }));
    expect(posts).toEqual(['TEST-LAND']);
  });
});


describe('tsc refusal evidence', () => {
  test('extracts bounded and deduplicated real diagnostics, not unrelated output', () => {
    const line = 'src/a.ts(1,2): error TS2322: bad type';
    expect(tscCause(`noise\nTSC_ERR ${line}\nTSC_ERR ${line}\nSTOP tsc`)).toBe(` · ${line}`);
    expect(tscCause('STOP tsc')).toBe('');
    expect(tscCause(Array.from({length: 4}, (_, i) => `TSC_ERR src/${i}.ts: error TS2322`).join('\n'))).toContain('(+1 more)');
  });
});

describe('ratchet-preflight vs test-interference classification (TA-LAND-LAND-TEST-INTERFERENCE)', () => {
  test('rc 6 non-interference ratchets classify as ratchet-preflight (operational #40918/#40933/#40939/#40944/#40956 shapes)', () => {
    const samples = [
      'RATCHET_TEST (fail) the repo adds no new hardcoded host / account / model / expiry literal in src/ [410ms]\nRATCHET_TEST +   "src/a.test.ts: host 2 > 0",\nSTOP preflight rc=1',
      'RATCHET_TEST (fail) the repo adds no new hardcoded host / account / model / expiry literal in src/ [410ms]\nRATCHET_TEST +   "src/b.test.ts: expiry 3 > 0",\nSTOP preflight rc=1',
      'RATCHET_TEST (fail) the repo adds no new hardcoded host / account / model / expiry literal in src/ [410ms]\nRATCHET_TEST +   "src/c.test.ts: path 1 > 0",\nSTOP preflight rc=1',
      'RATCHET_TEST (fail) the repo adds no new policy-shaped constant in src/ [380ms]\nRATCHET_TEST +   "src/d.ts: threshold 2 > 0",\nSTOP preflight rc=1',
      'RATCHET_TEST (fail) gh-door-spawn tree > no file spawns gh directly more often than the frozen baseline [80ms]\nRATCHET_TEST +   "src/kit/dev-review/live.ts 2 > 1",\nSTOP preflight rc=1',
      'RATCHET_TEST (fail) 변경 ↔ 규칙 재검토 — sources 변경은 work-item 조각에 append-only 기록한다 [90ms]\nSTOP preflight rc=1',
      'OK test-interference passed earlier\nRATCHET_TEST (fail) the repo adds no new policy-shaped constant in src/ [380ms]\nSTOP preflight rc=1',
      'STOP preflight rc=1',
    ];
    for (const sample of samples) {
      expect(isTestInterferencePreflight(sample)).toBe(false);
      expect(classifyLandExit(6, sample)).toBe('ratchet-preflight');
    }
  });

  test('a passing interference ratchet does not mask a resource-facts failure', () => {
    const output = 'RATCHET_TEST (pass) TEST-INTERFERENCE-RATCHET [20ms]\nRATCHET_TEST (fail) resource-facts ratchet > resource facts must match [120ms]\nSTOP preflight rc=1';
    expect(classifyLandExit(6, output)).toBe('ratchet-preflight');
  });

  test('rc 6 actual test-interference ratchet failures stay test-interference (operational #40825/#40845 shapes)', () => {
    const samples = [
      'RATCHET_TEST (fail) 래칫 — 허용 목록 > ⭐ 저장소 전수 — 허용 목록 밖 새 위반 0 (시간·수를 함께 남긴다) [3120ms]\nSTOP preflight rc=1',
      'RATCHET_TEST (fail) TEST-INTERFERENCE-RATCHET — no new test-interference pattern outside allowlist > full test scan [2900ms]\nRATCHET_TEST +   "src/x.test.ts:4 [env-without-restore] process.env.X = \'1\'",\nSTOP preflight rc=1',
      'RATCHET_TEST +   "src/x.test.ts:12 [body-dynamic-import] await import(\'./a.js\')",\nSTOP preflight rc=1',
      'STOP preflight test interference',
    ];
    for (const sample of samples) {
      expect(isTestInterferencePreflight(sample)).toBe(true);
      expect(classifyLandExit(6, sample)).toBe('test-interference');
    }
  });

  // TI-ATTRIBUTION (AUTOPSY-LAND-TEST-INTERFERENCE · 71 repeats): the whole-repo scan blaming the author for
  // files outside their diff is the structure that refired the same refusal 71 times.
  test('attributedTestInterference splits violation files into the PR diff vs allowlist drift', () => {
    const raw = [
      'RATCHET_TEST (fail) 래칫 — 허용 목록 > ⭐ 저장소 전수 — 허용 목록 밖 새 위반 0 [2100ms]',
      'RATCHET_TEST +   "src/mine.test.ts:8 [env-without-restore] process.env.K = \'1\'",',
      'RATCHET_TEST +   "src/other.test.ts:12 [body-dynamic-import] await import(\'./a.js\')",',
      'RATCHET_TEST +   "src/mine.test.ts:40 [short-child-timeout] setTimeout 5",',
      'STOP preflight rc=1',
    ].join('\n');
    expect(attributedTestInterference(raw, ['src/mine.test.ts', 'docs/x.md'])).toEqual({ authorFiles: ['src/mine.test.ts'], driftFiles: ['src/other.test.ts'] });
    expect(attributedTestInterference(raw, ['src/unrelated.ts'])).toEqual({ authorFiles: [], driftFiles: ['src/mine.test.ts', 'src/other.test.ts'] });
    expect(attributedTestInterference('STOP preflight test interference', ['src/mine.test.ts'])).toEqual({ authorFiles: [], driftFiles: [] });
    expect(attributedTestInterference(raw, ['./src/mine.test.ts'])).toEqual({ authorFiles: ['src/mine.test.ts'], driftFiles: ['src/other.test.ts'] });
  });

  test('fixFor routes drift to the steward (OP) and keeps the author prescription for in-diff files', () => {
    const mine = { ...pr, files: ['src/mine.test.ts'] };
    const drift = fixFor('test-interference', mine, ' · attribution: drift');
    expect(drift.to).toBe('OP');
    expect(drift.fix).toContain('steward tightens the allowlist');
    expect(drift.fix).toContain('the author has nothing to fix');
    const author = fixFor('test-interference', mine, ' · attribution: author');
    expect(author.to).toBe('author');
    expect(author.fix).toContain('test-interference-patterns.ts');
    // no attribution marker (older call sites) → the author prescription, unchanged
    expect(fixFor('test-interference', mine).to).toBe('author');
    // drift marker only fires for test-interference — ratchet-preflight keeps its own prescription
    expect(fixFor('ratchet-preflight', mine, ' · attribution: drift').to).toBe('author');
  });

  test("tickLand TI-ATTRIBUTION: a drift refusal card goes to the landing owner, an author refusal cc's the author", async () => {
    const runOne = async (files: string[], raw: string) => {
      const root = mkdtempSync(join(tmpdir(), 'lg-tiattr-'));
      // d.post is invoked once per recipient (land-graph.ts sendCard `for (const t of to) d.post(t, …)`), so each entry's `to` is a single seat.
      const posts: Array<{ to: string; body: string }> = [];
      const p = { ...pr, files };
      await tickLand({
        now: () => new Date('2026-12-01T16:00:00Z'), stateRoot: root, mode: 'live', slots: 1,
        org: { path: ORG }, listPrs: async () => [p], prNow: async () => p,
        receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
        land: async () => ({ rc: 6, text: raw }), post: (to: string, body: string) => { posts.push({ to, body }); }, record: () => {},
      });
      const refused = readLedger(root).find(r => r.event === 'refused');
      return { refused, posts };
    };
    const driftRaw = [
      'RATCHET_TEST (fail) 래칫 — 허용 목록 > ⭐ 저장소 전수 — 허용 목록 밖 새 위반 0 (시간·수를 함께 남긴다) [2100ms]',
      'RATCHET_TEST +   "src/someone-else.test.ts:8 [env-without-restore] process.env.K = \'1\'",',
      'STOP preflight rc=1',
    ].join('\n');
    const drift = await runOne(['src/other.ts'], driftRaw);
    expect(drift.refused?.cls).toBe('test-interference');
    expect(drift.refused?.why).toContain('attribution: drift');
    const driftCard = drift.posts.find(p => p.body.includes('[land-graph · test-interference]'));
    expect(driftCard).toBeTruthy();
    expect(driftCard!.to).toBe('TC'); // the landing owner only — never the PR author
    expect(driftCard!.body).toContain('steward tightens the allowlist');
    expect(driftCard!.body).toContain('author has nothing to fix');

    const authorRaw = [
      'RATCHET_TEST (fail) 래칫 — 허용 목록 > ⭐ 저장소 전수 — 허용 목록 밖 새 위반 0 (시간·수를 함께 남긴다) [2100ms]',
      `RATCHET_TEST +   "src/other.ts.test.ts:8 [env-without-restore] process.env.K = '1'",`,
      'STOP preflight rc=1',
    ].join('\n');
    const author = await runOne(['src/other.ts.test.ts'], authorRaw);
    expect(author.refused?.cls).toBe('test-interference');
    expect(author.refused?.why).toContain('attribution: author');
    const authorCard = author.posts.find(p => p.body.includes('[land-graph · test-interference]'));
    expect(authorCard).toBeTruthy();
    expect(authorCard!.to).toBe('TC'); // pr.author === 'TC' here; both routes keep the same recipients
    expect(authorCard!.body).toContain('test-interference-patterns.ts');
  });

  test('tickLand records ratchet-preflight vs test-interference and carries ratchetCause into both ledger and author card', async () => {    const runOne = async (text: string) => {
      const root = mkdtempSync(join(tmpdir(), 'lg-ratchet-'));
      const posts: string[] = [];
      await tickLand({
        now: () => new Date('2026-11-30T16:00:00Z'), stateRoot: root, mode: 'live', slots: 1,
        org: { path: ORG }, listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
        land: async () => ({ rc: 6, text }), post: (_to, body) => { posts.push(body); }, record: () => {},
      });
      const refused = readLedger(root).find(r => r.event === 'refused');
      return { refused, posts };
    };
    const generic = await runOne('RATCHET_TEST (fail) the repo adds no new hardcoded host / account / model / expiry literal in src/ [120ms]\nRATCHET_TEST +   "src/a.test.ts: path 1 > 0",\nSTOP preflight rc=1');
    expect(generic.refused?.cls).toBe('ratchet-preflight');
    expect(generic.refused?.why).toContain('src/a.test.ts: path 1 > 0');
    expect(generic.refused?.why).toContain('RATCHET_TEST (fail) the repo adds no new hardcoded host / account / model / expiry literal in src/ [120ms]');
    expect(generic.posts.some(p => p.includes('RATCHET_TEST (fail) the repo adds no new hardcoded host / account / model / expiry literal in src/ [120ms]'))).toBe(true);
    expect(generic.posts.some(p => p.includes('[land-graph · ratchet-preflight]') && p.includes('src/a.test.ts: path 1 > 0'))).toBe(true);

    const interference = await runOne('RATCHET_TEST (fail) 래칫 — 허용 목록 > ⭐ 저장소 전수 — 허용 목록 밖 새 위반 0 (시간·수를 함께 남긴다) [2100ms]\nRATCHET_TEST +   "src/b.test.ts:8 [env-without-restore] process.env.K = \'1\'",\nSTOP preflight rc=1');
    expect(interference.refused?.cls).toBe('test-interference');
    expect(interference.refused?.why).toContain('env-without-restore');
    expect(interference.posts.some(p => p.includes('[land-graph · test-interference]') && p.includes('env-without-restore'))).toBe(true);
  });

  test('ALLOC-SIGNAL-GAP-CARRY: long tickLand emits periodic stageCarrySignal rows while running and clears timer on exit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-carry-'));
    const carried: Array<{ at: number; why: string }> = [];
    let tickNow = Date.UTC(2026, 11, 1, 7, 23, 0);
    await tickLand({
      now: () => { tickNow += 5 * 60_000; return new Date(tickNow); },
      stateRoot: root, mode: 'live', slots: 1,
      org: { path: ORG }, listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => { await new Promise((r) => setTimeout(r, 85)); return { rc: 0, text: 'MERGED' }; },
      stageCarryIntervalMs: 20,
      stageCarrySignal: (at, why) => { carried.push({ at: at.getTime(), why }); },
      post: () => {}, record: () => {},
    });
    const afterTickCount = carried.length;
    expect(afterTickCount).toBeGreaterThanOrEqual(2);
    expect(carried.every((c) => c.why === 'land tick in progress')).toBe(true);
    // Timer must be cleared in finally — no further carry signals after tick finishes.
    await new Promise((r) => setTimeout(r, 60));
    expect(carried.length).toBe(afterTickCount);
  });
});

// LAND-LOCAL-GIT-FRESH · LAND-SIGNAL-AT-DECIDE (12-01 23:4x 실측: 70 min of «gh-error · pr re-read failed» on every ready PR
// with stale local-git refs · then 200 PRs «slots 8 full» while the slot allocator read «대기 0»).
describe('land tick feeds its own freshness and slot signal', () => {
  const a = { ...pr, number: 41701, head: 'b'.repeat(40), files: ['src/a.ts'] };
  const b = { ...pr, number: 41702, head: 'c'.repeat(40), files: ['src/b.ts'] };
  const rcpt = (n: number, h: string) => ({ ...receipt, dir: `/r/${n}-${h.slice(0, 12)}-host-a`, head: h });
  const base = (root: string, log: string[], over: Partial<LandDeps> = {}): LandDeps => ({
    now: () => new Date('2026-12-01T11:24:00Z'), stateRoot: root, mode: 'live', slots: 1,
    listPrs: async () => [a, b], prNow: async n => { log.push(`prNow ${n}`); return n === a.number ? a : b; },
    receipt: (n, h) => rcpt(n, h), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
    land: async p => { log.push(`land ${p.number}`); return { rc: 0, text: '' }; }, post: () => {}, record: () => {}, ...over,
  });

  test('the tick refreshes the open PR heads once before any live re-read', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-fresh-')); const log: string[] = [];
    await tickLand(base(root, log, { refreshLatest: prs => { log.push(`prefetch ${prs.map(p => p.number).join(',')}`); } }));
    expect(log[0]).toBe('prefetch 41701,41702');
    expect(log.indexOf('prefetch 41701,41702')).toBeLessThan(log.findIndex(l => l.startsWith('prNow')));
  });

  test('a throwing refresh never stops the tick (prNow decides as before)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-fresh-throw-')); const log: string[] = [];
    const res = await tickLand(base(root, log, { refreshLatest: () => { throw new Error('git fetch failed'); } }));
    expect(res.landed.length).toBe(1);
  });

  test('the slot waiting count goes out before the lands run, then the after-land row', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-signal-')); const log: string[] = [];
    const sigs: Array<{ landed: number[]; waits: number; rows: number }> = [];
    await tickLand(base(root, log, {
      stageSignal: (res, rows) => {
        log.push('signal');
        sigs.push({ landed: [...res.landed], waits: res.decisions.filter(x => x.action === 'wait' && x.why === 'slots 1 full').length, rows: rows.length });
      },
    }));
    expect(log.filter(l => l === 'signal' || l.startsWith('land '))).toEqual(['signal', 'land 41701', 'signal']);
    expect(sigs[0]).toEqual({ landed: [], waits: 1, rows: 0 });
    expect(sigs[1]!.landed).toEqual([41701]);
    expect(sigs[1]!.waits).toBe(1);
  });

  test('incremental cache invalidates across normal -> corrupt incident active.json -> recovered transitions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lg-inc-cache-'));
    const incidentDir = join(root, 'incident-mode');
    const activePath = join(incidentDir, 'active.json');
    const log: string[] = [];
    const incDeps = {
      mainSha: () => 'm'.repeat(40),
      mainChangedFiles: () => new Set<string>(),
      receiptFingerprint: () => 'fp-41701',
    };
    const deps = { ...base(root, log, { mode: 'live', slots: 0, incremental: incDeps }), listPrs: async () => [a] };

    const normal1 = await tickLand(deps);
    expect(normal1.decisions[0]?.action).toBe('wait');
    expect(normal1.incremental?.evaluated).toBe(1);

    const normal2 = await tickLand(deps);
    expect(normal2.decisions[0]?.action).toBe('wait');
    expect(normal2.incremental?.reused).toBe(1);

    mkdirSync(incidentDir, { recursive: true });
    writeFileSync(activePath, '{corrupt-incident-state', 'utf8');
    const corrupt = await tickLand(deps);
    expect(corrupt.decisions[0]).toMatchObject({ action: 'hold', cls: 'held' });
    expect(corrupt.decisions[0]?.why).toContain('state-unreadable');
    expect(corrupt.incremental?.evaluated).toBe(1);

    rmSync(activePath, { force: true });
    const recovered = await tickLand(deps);
    expect(recovered.decisions[0]?.action).toBe('wait');
    expect(recovered.incremental?.evaluated).toBe(1);
  });
});

test('post-land readback scores findings at the threshold and continues reading overdue reviews', () => {
  const queued = { at: '2026-12-04T00:00:00Z', pr: pr.number, head: pr.head, mode: 'live', event: 'post-land-review', why: 'queued review-id' } as const;
  const opts = { receiptLine: 'skip', nowMs: Date.parse('2026-12-07T00:00:00Z'), readbackMaxH: 48 };
  expect(planPostLandReviews([queued], opts).verdicts[0]?.kind).toBe('overdue');
  const overdue = { ...queued, event: 'post-land-reviewed', why: 'overdue · no review' } as const;
  expect(planPostLandReviews([queued, overdue], opts).verdicts).toEqual([]);
  for (const [weight, kind] of [[0.6, 'security-fu'], [0.5, 'clear']] as const) {
    const plan = planPostLandReviews([queued, overdue], {
      ...opts,
      scoring: { weights: { ...DEFAULT_SECURITY_FU_POLICY.weights, auth: weight }, threshold: 0.6 },
      terra: () => ({ verdict: 'fail', securityFindings: ['auth: missing check'] }),
    });
    expect(plan.verdicts[0]?.kind).toBe(kind);
  }
});

test('BD-SEES-LAND-DECIDE-DEFERRAL · C1 E1 U1', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-decide-doctor-'));
  try {
    const context = { universeRoot, recorder: { event() {} } } as unknown as import('../ux-sim/sim-world/types.js').SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
