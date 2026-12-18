import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { landedCellsOf, landedPrOf, trainLandedPrs } from './cell-landed.js';
import { liveBrdRefillPorts, refillPlan } from './rx-levers-bodies.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('a landed PR line counts · a waiting / refused / negated landing does not (#47893 r1t m1)', () => {
  expect(landedPrOf(['#47711\n#47711 MERGED 12-18 07:47 · head 646e0ae6'])).toBe(47711);
  expect(landedPrOf(['BRD #47711 착지 및 PREGATE 영수는 있으나 장면 영수가 없어 서명이 거절됨'])).toBe(47711);
  expect(landedPrOf(['#47730 landed on main'])).toBe(47730);
  expect(landedPrOf(['PR #47999 착지 대기', '#48000 착지 거절 — merge-conflict', '#48001 착지 전 리뷰', '#48002 open'])).toBeNull();
  expect(landedPrOf(['#47711 MERGED 아님', 'PR #47711 착지하지 못함 — merge-conflict', '#47711 not merged yet', '#47711 착지 못함'])).toBeNull();
  expect(landedPrOf([null, undefined, ''])).toBeNull();
});

function ledger(rows: Array<[string, string, string, string | null, string]>): string {
  const root = mkdtempSync(join(tmpdir(), 'cell-landed-')); roots.push(root);
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE assignments (feature_id TEXT, version TEXT, status TEXT, evidence TEXT, predecessors TEXT, updated_at TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE evidence (feature_id TEXT, version TEXT, ref TEXT, at TEXT, by TEXT);
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL);`);
  db.run(`INSERT INTO release_schedules VALUES ('0.4.18', '2026-12-17T19:00:00.000Z'), ('0.4.19', '2026-12-18T19:00:00.000Z'), ('0.4.20', '2026-12-19T19:00:00.000Z')`);
  for (const [id, version, status, evidence, preds] of rows) db.run('INSERT INTO assignments VALUES (?, ?, ?, ?, ?, ?)', [id, version, status, evidence, preds, `2026-12-1${version.endsWith('19') ? 8 : 7}T00:00:00.000Z`]);
  db.close();
  return root;
}

test('a claim counts only when the land train ledger (or main) confirms it (#47893 r1t m1)', () => {
  const root = ledger([['A', '0.4.19', 'yellow', '#47711 MERGED', '[]'], ['B', '0.4.19', 'yellow', '#9999991 MERGED', '[]']]);
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'train.jsonl'), `${JSON.stringify({ event: 'train.done', landed: [47711], at: '2026-12-17T22:47:05.922Z' })}\n`);
  expect([...trainLandedPrs(root)]).toEqual([47711]);
  const confirmTrainOnly = (pr: number) => trainLandedPrs(root).has(pr);
  expect([...landedCellsOf(root, [{ id: 'A', version: '0.4.19' }, { id: 'B', version: '0.4.19' }], confirmTrainOnly)]).toEqual([['A@0.4.19', 47711]]);
});

test('a predecessor\'s landing is read on ITS assignment only — never another board\'s landed PR (#47893 r1t m6)', () => {
  // PARENT on 0.4.19 (the successor's own board) is yellow and NOT landed · its 0.4.18 assignment landed #47711 (a different piece)
  const root = ledger([['PARENT', '0.4.19', 'yellow', 'WIP', '[]'], ['PARENT', '0.4.18', 'yellow', '#47711 MERGED', '[]'],
    ['CHILD', '0.4.19', 'yellow', null, '["PARENT"]'], ['ONLY-OLD', '0.4.18', 'yellow', '#47712 MERGED', '[]'], ['CHILD2', '0.4.19', 'yellow', null, '["ONLY-OLD"]']]);
  const ports = liveBrdRefillPorts(root, () => true, () => new Date('2026-12-18T04:00:00.000Z'));
  expect(ports.landedOf('PARENT', '0.4.19')).toBeNull();          // same board exists → only its evidence
  expect(ports.landedOf('ONLY-OLD', '0.4.19')).toBe(47712);       // no same-board assignment → its newest (the external status) only
  expect(refillPlan(ports).map(r => r.cell)).toEqual(['CHILD2']);
});
