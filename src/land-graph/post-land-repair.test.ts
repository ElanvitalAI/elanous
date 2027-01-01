import { loadPrinciplesPolicy, machineCellLacks } from '../kit/principles-lint/index.js';
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failedReviews, landedReview, postLandRepairStatus, readPostLandRepair, runPostLandRepairs, repairPromise } from './post-land-repair.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

// A review that ends and the review-loop tick reach the pass at the same moment, in two processes.
test('POST-LAND-FAIL-OPENS-REPAIR: processes that start together open no more cells than one pass may', async () => {
  const root = mkdtempSync(join(tmpdir(), 'post-land-repair-')); dirs.push(root);
  const added = join(root, 'added.txt'), go = join(root, 'go'), script = join(root, 'one.ts');
  writeFileSync(script, `
    import { appendFileSync, existsSync } from 'node:fs';
    import { runPostLandRepairs } from ${JSON.stringify(join(import.meta.dir, 'post-land-repair.ts'))};
    const prs = [1, 2, 3, 4, 5, 6, 7, 8], head = 'a'.repeat(40), root = ${JSON.stringify(root)};
    while (!existsSync(${JSON.stringify(go)})) await Bun.sleep(1);
    const state = runPostLandRepairs(root, policy => ({ stateRoot: root, policy,
      main: { lands: () => ({ ok: true, lands: prs.map(pr => ({ pr })) }), heads: () => ({ ok: true, heads: new Map(prs.map(pr => [pr, head])) }) },
      cells: { board: () => ({ version: '0.0.1', ids: new Set() }), add: (_v, c) => { appendFileSync(${JSON.stringify(added)}, c.id + '\\n'); Bun.sleepSync(20); } },
      review: () => ({ verdict: 'fail', findings: ['x'], security: [] }), ruled: () => false, failed: () => ({ prs, torn: new Set(), ledgerFails: new Set(), tornRows: 0 }),
    // 출처: #52203 — 아래 시험 정책 상수(policy)와 같은 고정값
    } as never), new Date('2026-12-23T04:00:00Z'), { lookbackH: 24, perPass: 5, minGapSec: 60, remeasureGapSec: 600 });
    console.log(state ? 'ran' : 'left');`);
  const runs = Array.from({ length: 4 }, () => Bun.spawn(['bun', script], { stdout: 'pipe', stderr: 'pipe' }));
  await Bun.sleep(1_500); writeFileSync(go, '');
  const said = await Promise.all(runs.map(async r => (await new Response(r.stdout).text()).trim()));
  expect(said.sort()).toEqual(['left', 'left', 'left', 'ran']);
  expect(existsSync(added) && readFileSync(added, 'utf8').trim().split('\n').length).toBe(5);
}, 60_000);

const at = (sec: number): Date => new Date(Date.parse('2026-12-23T04:00:00Z') + sec * 1000);
const policy = { lookbackH: 24, perPass: 5, minGapSec: 60, remeasureGapSec: 600 };
const root = (): string => { const d = mkdtempSync(join(tmpdir(), 'post-land-repair-')); dirs.push(d); return d; };

test('a pass that dies after its cells has used its round', () => {
  const r = root(), added: string[] = [], prs = Array.from({ length: 12 }, (_, i) => i + 1), head = 'a'.repeat(40);
  const make = (die: boolean) => () => ({ stateRoot: r, policy, main: { lands: () => ({ ok: true, lands: prs.map(pr => ({ pr })) }), heads: () => ({ ok: true, heads: new Map(prs.map(pr => [pr, head])) }) },
    cells: { board: () => ({ version: '0.0.1', ids: new Set(added) }), add: (_v: string, c: { id: string }) => { added.push(c.id); if (die && added.length === 5) mkdirSync(join(r, 'land-graph', `post-land-repair.json.${process.pid}`)); } },
    review: () => ({ verdict: 'fail', findings: ['x'], security: [] }), ruled: () => false, failed: () => ({ prs, torn: new Set(), ledgerFails: new Set(), tornRows: 0 }) }) as never;
  expect(() => runPostLandRepairs(r, make(true), at(0), policy)).toThrow(); // the state cannot be written: as if the process ended there
  expect([added.length, readPostLandRepair(r)]).toEqual([5, null]);
  rmSync(join(r, 'land-graph', `post-land-repair.json.${process.pid}`), { recursive: true });
  expect(runPostLandRepairs(r, make(false), at(30), policy)).toBeNull();
  expect(runPostLandRepairs(r, make(false), at(61), policy)?.opened.length).toBe(5);
});

test('a pass that cannot run is «미측정», never the last good count', () => {
  const r = root();
  expect(runPostLandRepairs(r, () => { throw new Error('policy is gone'); }, at(0), policy)?.unmeasured).toContain('policy is gone');
  mkdirSync(join(r, 'land-graph'), { recursive: true });
  writeFileSync(join(r, 'land-graph', 'post-land-repair.json'), JSON.stringify({ at: at(0).toISOString(), unmeasured: null, failed: 1, celled: 1, missing: [], opened: [], unread: [], unreviewed: [], tornRows: 2 }));
  expect(postLandRepairStatus(r, at(60))).toContain('수리 칸 없음 0 · 깨진 장부 줄 2');
  expect(postLandRepairStatus(r, at(3_601))).toContain('미측정 (마지막 점검');
});

test('a ledger row without a readable PR is counted, and words the ledger may have cut say so', () => {
  const r = root(); mkdirSync(join(r, 'stage-ledger'), { recursive: true });
  writeFileSync(join(r, 'stage-ledger', 'review.jsonl'), '{"stage":"rev\n{"stage":"review","subject":"7@' + 'a'.repeat(40) + '","meta":{"verdict":"fail"}}\n{"subject":"8@x","meta":{"verd\n');
  const seen = failedReviews(r, new Set([7, 8]));
  expect([seen.prs, [...seen.torn], seen.tornRows]).toEqual([[7, 8], [8], 1]);
  expect(landedReview(r, 7, 'a'.repeat(40), () => ({ verdict: 'fail', securityFindings: [], mustFix: ['cut he'] }))).toMatchObject({ cut: true, findings: ['cut he'] });
});

test('the board takes the cell of a landed fail: it says each finding and when it is good again', () => {
  const rule = loadPrinciplesPolicy().rules.find(r => r.check === 'machine-cell')!, promise = repairPromise(7, ['One failed\n mission stops all', 'The clock is wrong']);
  const cell = { origin: { by: 'generator', generator: 'post-land-core', purpose: 'work' }, dispatchKind: 'code', body: '- One failed mission stops all' } as const;
  expect(promise.claims).toHaveLength(2);
  expect(promise.claims[0]).toContain('One failed mission stops all');
  const many = repairPromise(7, ['a', 'b', 'c', 'd', 'last one']).claims;
  expect([many.length, many[3]!.includes('last one')]).toEqual([4, true]);
  expect(machineCellLacks({ ...cell, doneCriterion: promise.doneCriterion }, rule)).toBeNull();
  expect(machineCellLacks(cell, rule)).toContain('does not say what is true');
});
