// REPAIR-LANE-STOP-AFTER-N (OP 12-10 · landing audit #1 «repair-lane-conflict» 22–33/h): the same head 3× failed → the 4th tick does not
// pick it · one PR comment · hq-lane line parked needs-rebuild · a new head is a target again · the audit counts it aside.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { excludedHeads, landExcludedDetail, loadRepairPolicy, parseRepairPolicy, NEEDS_REBUILD_AFTER_DEFAULT, type RepairPolicy, type RepairRow } from './repair-lane.js';
import { repairRun, needsRebuildComment } from '../../land-graph/repair-run.js';
import { auditLanding, loadAuditPolicy, type RefusalRow } from '../landing-audit/index.js';

// 출처: #41190 scene policy literals ⊕ needsRebuildAfter (REPAIR-LANE-STOP-AFTER-N · independent of policy.yaml)
const P: RepairPolicy = { refusalsMin: 2, refusalsMinByClass: {}, windowH: 2, staleBehind: 300, perTickMax: 3, maxFailures: 3, needsRebuildAfter: 3, takeMain: [], mainDeletionWins: [], mainWinsKeys: {}, generators: [], fix: [], reworkOwnerFallback: 'DSP', parallel: 2, focusedRoute: 'test-run', landWaitAlarmPerCap: 3 };
const NOW = Date.parse('2026-12-10T06:00:00.000Z');
const HEAD = 'a'.repeat(40); const NEW_HEAD = 'b'.repeat(40);
const pr = (head: string) => ({ number: 42843, head, base: 'main', draft: false, state: 'OPEN' as const, title: 'old desktop PR', author: 'h1', files: ['apps/desktop/src/main.ts'], headRef: 'OP/old-42843' });

describe('policy · needs_rebuild_after', () => {
  test('the policy file carries it · absent → the default · malformed → null (fail-closed)', () => {
    expect(loadRepairPolicy()?.needsRebuildAfter).toBe(3);
    const base = readFileSync(join(import.meta.dir, 'policy.yaml'), 'utf8');
    expect(parseRepairPolicy(base.replace(/^\s*needs_rebuild_after:.*$/mu, ''))?.needsRebuildAfter).toBe(NEEDS_REBUILD_AFTER_DEFAULT);
    expect(parseRepairPolicy(base.replace(/needs_rebuild_after: 3/u, 'needs_rebuild_after: 0'))).toBeNull();
  });
  test('rework rows count across engine hashes · red/failed max_failures stays unrepairable', () => {
    const r = (pr: number, result: RepairRow['result'], engineHash: string): RepairRow => ({ at: new Date(NOW).toISOString(), pr, head: 'h', result, why: `${result} · own-file hunks left: a.ts, b.ts`, engineHash });
    const ex = excludedHeads([r(1, 'rework', 'e1'), r(1, 'rework', 'e2'), r(1, 'rework', 'e3'), r(2, 'rework', 'e1'), r(2, 'rework', 'e2'),
      r(3, 'red', 'e1'), r(3, 'failed', 'e1'), r(3, 'red', 'e1'), r(4, 'rework', 'e1'), r(4, 'red', 'e2'), r(4, 'failed', 'e3')], { ...P, engineHash: 'e4' });
    expect(ex.get('1@h')?.state).toBe('needs-rebuild');
    expect(ex.get('2@h')).toBeUndefined(); // 2 of 3 under an old engine hash → re-evaluated once more
    expect(ex.get('3@h')?.state).toBe('unrepairable');
    expect(ex.get('4@h')?.state).toBe('needs-rebuild');
  });
});

describe('scene · same head 3× → off · comment once · new head comes back', () => {
  test('ticks 1–3 repair under a moving engine hash · tick 4 skips · one comment · hq-lane parked needs-rebuild · new head re-targeted', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'repair-stop-n-'));
    try {
      const repaired: string[] = []; const comments: Array<{ pr: number; body: string }> = [];
      let queue = `42843|p0 parked: repair-lane head=${HEAD} (conflict)\n44000|other line\n`;
      const tick = (n: number, head: string) => repairRun({
        stateRoot, now: new Date(NOW + n * 600_000), prs: [pr(head)], policy: { ...P, engineHash: `engine-${n}` }, incident: null,
        behind: () => 1200,
        repair: (t) => { repaired.push(`${n}:${t.head.slice(0, 1)}`); return { pr: t.pr, head: t.head, result: 'rework', why: 'own-file hunks left: apps/desktop/src/main.ts, apps/desktop/src/main.test.ts' }; },
        comment: (n2, body) => { comments.push({ pr: n2, body }); return true; },
        queue: { read: () => [], take: () => [], requeue: () => {}, transact: (u: (before: string) => string | undefined) => { const next = u(queue); if (next !== undefined) queue = next; return true; } } as never,
        post: () => {},
      });
      for (const n of [1, 2, 3]) await tick(n, HEAD);
      expect(repaired).toEqual(['1:a', '2:a', '3:a']);
      expect(comments).toHaveLength(1);
      expect(comments[0]!.pr).toBe(42843);
      expect(comments[0]!.body).toContain('main 보다 1200 커밋 뒤');
      expect(comments[0]!.body).toContain('충돌 파일 2');
      expect(comments[0]!.body).toContain('함대 XS8 재구현 대상');
      expect(queue.split('\n')[0]).toMatch(/^42843\|p0 parked: repair-lane needs-rebuild: .* head=a{40}$/u);
      expect(queue.split('\n')[1]).toBe('44000|other line');
      const t4 = await tick(4, HEAD);
      expect(t4.targets).toEqual([]);
      expect(t4.board.needsRebuild).toBe(1);
      await tick(5, HEAD);
      expect(repaired).toEqual(['1:a', '2:a', '3:a']);
      expect(comments).toHaveLength(1); // once per PR·head
      expect(landExcludedDetail(stateRoot, [{ number: 42843, head: HEAD }], { ...P, engineHash: 'engine-9' }).get(42843)?.state).toBe('needs-rebuild');
      // the author pushes a new head → the count starts over
      const t6 = await tick(6, NEW_HEAD);
      expect(t6.targets.map(t => t.head)).toEqual([NEW_HEAD]);
      expect(landExcludedDetail(stateRoot, [{ number: 42843, head: NEW_HEAD }], { ...P, engineHash: 'engine-6' }).size).toBe(1); // rework under the current engine
      expect(landExcludedDetail(stateRoot, [{ number: 42843, head: NEW_HEAD }], { ...P, engineHash: 'engine-7' }).size).toBe(0); // 1 of 3 · not given up
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });
  test('a failed comment leaves no notice row — the next tick tries once more', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'repair-stop-n-'));
    try {
      let calls = 0;
      const run = (n: number) => repairRun({ stateRoot, now: new Date(NOW + n * 600_000), prs: [pr(HEAD)], policy: { ...P, engineHash: `e${n}` }, incident: null, behind: () => 1200,
        repair: (t) => ({ pr: t.pr, head: t.head, result: 'rework', why: 'x' }), comment: () => { calls++; return calls > 1; }, post: () => {} });
      for (const n of [1, 2, 3, 4, 5]) await run(n);
      expect(calls).toBe(2);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });
  test('comment text', () => {
    expect(needsRebuildComment({ head: HEAD, behind: null, files: [], attempts: 3 })).toContain('main 보다 ? 커밋 뒤 · 충돌 파일 ?');
  });
});

describe('landing audit · needs-rebuild counted aside («정리 대기»)', () => {
  test('a pile of given-up heads never ranks first · the healable class does', () => {
    const p = loadAuditPolicy();
    const row = (n: number, text: string, cls: string | null): RefusalRow => ({ at: NOW, pr: n, head: `h${n}`, source: 'ledger', cls, text, host: null, shardRed: false, ownerlessCard: false });
    const rows = [
      ...[1, 2, 3, 4, 5, 6].map(n => row(43000 + n, 'repair lane: needs-rebuild — 3 repair attempts failed on this head (…) · close-proposal', 'merge-conflict')),
      ...[1, 2].map(n => row(45000 + n, 'gate refused this head: guard error: git merge-tree conflict', 'merge-conflict')),
    ];
    const a = auditLanding({ rows, prev: [], nowMs: NOW, policy: p, upOf: () => null, tickAgeMin: () => 1 });
    expect(a.top.map(t => `${t.id}:${t.count}`)).toEqual(['repair-lane-conflict:2']);
    expect(a.aside?.map(t => `${t.id}:${t.count}`)).toEqual(['needs-rebuild:6']);
    expect(a.first?.class).toBe('repair-lane-conflict');
    expect(a.acts.every(x => x.class !== 'needs-rebuild')).toBe(true);
  });
});
