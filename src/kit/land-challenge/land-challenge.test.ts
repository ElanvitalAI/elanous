// LAND100-10H-CHALLENGE (cell LAND100-10H-CHALLENGE · ADMIN 인계 #255174) — test universe: temp dirs · a fake first-parent git log
// over simulated time · the REAL policy graphs/policies/land-challenge.yaml · real file doors (board tmp+rename · jsonl ledger).
// Literal expectations. One `LAND100 {json}` line per step.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileLandDoors, readLandPolicy } from '../../loop-agent/v3/land-challenge-door.js';
import { computeLand, landTick, parseLandRows, parseLandings, type LandDoors, type LandPolicy, type LandReviewRow, type LandUpdateRow } from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const policy = (): LandPolicy => { const r = readLandPolicy(); if (!r.policy) throw new Error(r.why ?? 'no policy'); return r.policy; };
const kst = (hhmm: string, ss = '00'): number => Date.parse(`2026-12-01T${hhmm}:${ss}+09:00`);
const MIN = 60_000; // 출처: #255174 — one minute in ms (scenario clock unit)
const say = (step: string, o: Record<string, unknown>) => console.log(`LAND100 ${JSON.stringify({ step, ...o })}`);

interface Fake { pr: number; at: number; subject?: string }
/** A fake `git log <ref> --first-parent --format=%H%x09%ct%x09%s`: only commits already landed at `now`, newest first. */
const fakeGit = (land: Fake[], o: { fail?: string } = {}): LandDoors['git'] => (args, nowMs) => {
  if (o.fail) return { ok: false, why: o.fail };
  const seen = land.filter(l => l.at <= nowMs).sort((a, b) => b.at - a.at);
  const lines = seen.map((l, i) => `${String(i).padStart(40, 'a')}\t${Math.floor(l.at / 1000)}\t${l.subject ?? `feat: land ${l.pr} (#${l.pr})`}`); // 출처: #255174 — 40-hex sha · %ct seconds
  return { ok: true, lines, sha: seen.length ? `${'f'.repeat(39)}${seen.length % 10}` : 'e'.repeat(40), repo: '/sim/repo.git' }; // 출처: #255174 — 40-hex sha
};

/** Every 6 minutes from 08:00 (n landings) — PR numbers from `base`. */
const every6 = (n: number, base: number, from = kst('08:00')): Fake[] =>
  Array.from({ length: n }, (_, i) => ({ pr: base + i, at: from + i * 6 * MIN })); // 출처: #255174 — 6-minute cadence = exactly 10/h

function universe(boardText = '오늘 누적 착지 관측 실패/100 · 연속 유지 미확인 · 수동\n\n# 현재 보정\n- 그대로 남는 줄\n') {
  const root = mkdtempSync(join(tmpdir(), 'land100-')); dirs.push(root);
  const board = join(root, 'OP', 'SITUATION-NOW.md'); const ledger = join(root, 'ADMIN', 'land100-ledger.jsonl');
  mkdirSync(join(root, 'OP'), { recursive: true });
  writeFileSync(board, boardText);
  return { root, board, ledger, where: { board, ledger } };
}
const first = (path: string) => readFileSync(path, 'utf8').split('\n')[0]!;
const rows = (path: string) => parseLandRows(existsSync(path) ? readFileSync(path, 'utf8') : null).rows;
const updates = (path: string) => rows(path).filter((r): r is LandUpdateRow => r.kind === 'update');
const reviews = (path: string) => rows(path).filter((r): r is LandReviewRow => r.kind === 'review');
/** The board's numbers read back from its first line. */
const boardNums = (line: string) => {
  const m = /누적 착지 (\d+)\/100 · 10\/h 연속 유지 현재 ([^(]+) \(최장 ([^/]+) \//u.exec(line);
  return m ? { cumulative: Number(m[1]), current: m[2]!.trim(), longest: m[3]!.trim() } : null;
};
const hm = (min: number) => (Math.floor(min / 60) ? `${Math.floor(min / 60)}시간 ${min % 60}분` : `${min}분`); // 출처: #255174 — minutes per hour

test('policy is read from YAML (window · target · rate · checkpoints) — no literals in code', () => {
  const p = policy();
  const o = { carrier: p.carrier, ref: p.ref, start: new Date(p.startMs).toISOString(), close: new Date(p.endMs).toISOString(), target: p.target, rate: p.rate,
    rateWindowMin: p.rateWindowMin, holdTargetMin: p.holdTargetMin, checkpoints: p.checkpoints.map(c => `${c.id}@${new Date(c.atMs).toISOString()}${c.final ? ':final' : ''}`) };
  say('policy', o);
  expect(o).toEqual({ carrier: 'admin', ref: 'origin/main', start: '2026-11-30T23:00:00.000Z', close: '2026-12-01T09:00:00.000Z', target: 100, rate: 10, // 출처: #255174 — policy YAML values
    rateWindowMin: 60, holdTargetMin: 540, checkpoints: ['midterm@2026-12-01T01:00:00.000Z', 'final@2026-12-01T09:00:00.000Z:final'] }); // 출처: #255174 — policy YAML values
});

test('stretch definition: r(τ) = landings in (τ−60m, τ] · simultaneous enter/leave keeps the stretch · gap ends it', () => {
  const p = policy();
  const land = every6(26, 50000); // 출처: #255174 — 08:00…10:30 every 6 min (26 landings)
  const g = fakeGit(land)([], kst('11:00'));
  const { landings } = parseLandings(g.ok ? g.lines : []);
  const r = computeLand(landings, p, kst('11:00'));
  say('stretch', { cumulative: r.cumulative, rateNow: r.rateNow, currentMin: r.currentMin, longestMin: r.longestMin, hours: r.hours });
  // 08:54 the 10th landing opens it · 09:00 08:00 leaves as 09:00 enters (net 10) · 10:36 09:36 leaves with no new landing → 9
  expect([r.cumulative, r.rateNow, r.currentMin, r.longestMin]).toEqual([26, 6, 0, 102]); // 출처: #255174 — 08:54→10:36 = 102 min · r(11:00−) = 10:00..10:30 (left limit)
  expect(r.hours).toEqual([10, 10, 6, 0, 0, 0, 0, 0, 0, 0]); // 출처: #255174 — fixed hourly cross-check
});

test('ADMIN tick over simulated time: board first line ⊕ ledger agree · 10:00 midterm and 18:00 final with 달성/미달 · restart idempotent', () => {
  const p = policy(); const u = universe();
  const land: Fake[] = [
    ...every6(26, 50000), // 출처: #255174 — 08:00…10:30 every 6 min
    { pr: 50100, at: kst('11:30', '07') }, { pr: 50101, at: kst('11:30', '07') }, // 출처: #255174 — concurrent landings (same second)
    { pr: 50000, at: kst('11:40') }, // 출처: #255174 — the same PR number again (re-land) counts once
    { pr: 0, at: kst('11:41'), subject: 'chore: direct push without a PR' }, // 출처: #255174 — non-PR commit skipped
  ];
  const doors = fileLandDoors(fakeGit(land));
  const steps = ['07:50', '09:30', '10:05', '10:06', 'restart-10:10', '11:31', '11:45'];
  const got: unknown[] = [];
  for (const label of steps) {
    const hhmm = label.replace('restart-', '');
    const d = label.startsWith('restart-') ? fileLandDoors(fakeGit(land)) : doors; // a new carrier process: fresh doors · same files
    const out = landTick(p, u.where, d, kst(hhmm));
    const ups = updates(u.ledger).at(-1);
    const b = out.boardLine ? boardNums(first(u.board)) : null;
    const row = { step: label, board: b, ledger: ups ? { cumulative: ups.cumulative, current: hm(ups.current_min), longest: hm(ups.longest_min), sha: ups.source.sha.slice(0, 4) } : null, // 출처: #255174 — short sha
      reviews: reviews(u.ledger).map(r => `${r.checkpoint}:${r.target100}/${r.hold.verdict}:${r.receipt.id === `upd-${r.at}` ? 'bound' : 'unbound'}`) };
    say('tick', row);
    got.push(row);
    if (label === '07:50') { expect(out.facts[0]).toContain('시작 전'); continue; }
    expect(b).toEqual({ cumulative: ups!.cumulative, current: hm(ups!.current_min), longest: hm(ups!.longest_min) });
    expect(ups!.board.line).toBe(first(u.board));
  }
  expect(got.map(g => (g as { board: { cumulative: number } | null }).board?.cumulative ?? null)).toEqual([null, 16, 21, 22, 22, 28, 28]); // 출처: #255174 — injected landings by then
  expect(got.map(g => (g as { board: { current: string } | null }).board?.current ?? null)).toEqual([null, '36분', '1시간 11분', '1시간 12분', '1시간 16분', '0분', '0분']); // 출처: #255174 — since 08:54
  expect(reviews(u.ledger).map(r => [r.checkpoint, r.cumulative, r.target100, r.hold.verdict, r.hold.possible, r.at])).toEqual([
    ['midterm', 21, '미달', '미달', true, '2026-12-01T01:05:00.000Z'], // 출처: #255174 — first tick at/after 10:00 · 71+475 ≥ 540 still possible
  ]);
  // the rest of the board is untouched
  expect(readFileSync(u.board, 'utf8').split('\n').slice(1)).toEqual(['', '# 현재 보정', '- 그대로 남는 줄', '']);
  // 18:00 final (first tick at/after) — both 미달 recorded with the receipt it binds
  const fin = landTick(p, u.where, doors, kst('18:03'));
  const f = reviews(u.ledger).at(-1)!;
  say('final', { facts: fin.facts, board: first(u.board), review: f });
  expect([f.checkpoint, f.final, f.cumulative, f.target100, f.hold.longest_min, f.hold.verdict, f.hold.possible]).toEqual(['final', true, 28, '미달', 102, '미달', false]); // 출처: #255174 — 08:54→10:36
  expect(f.receipt).toEqual({ id: 'upd-2026-12-01T09:03:00.000Z', ledger: u.ledger, board: u.board });
  expect(updates(u.ledger).some(x => x.id === f.receipt.id)).toBe(true);
  expect(f.source.cmd).toBe('git -C /sim/repo.git log origin/main --first-parent --since=2026-11-30T23:00:00.000Z --format=%H%x09%ct%x09%s');
  expect(first(u.board)).toContain('최종 기록: 누적 미달 · 유지 미달');
  // after the final: inert (no new rows) — also after a restart
  const n = rows(u.ledger).length;
  const after = landTick(p, u.where, fileLandDoors(fakeGit(land)), kst('19:00'));
  say('after-final', { facts: after.facts, rows: rows(u.ledger).length });
  expect([after.facts[0]?.includes('종료'), rows(u.ledger).length]).toEqual([true, n]);
});

test('achieved path: 100 landings at 10/h from 08:00 → final 달성/달성', () => {
  const p = policy(); const u = universe();
  const land = every6(100, 60000); // 출처: #255174 — 08:00…17:54 every 6 min = 100 landings
  const doors = fileLandDoors(fakeGit(land));
  landTick(p, u.where, doors, kst('10:00')); // 출처: #255174 — midterm at exactly 10:00
  landTick(p, u.where, doors, kst('18:00')); // 출처: #255174 — final at exactly 18:00
  const rv = reviews(u.ledger).map(r => [r.checkpoint, r.cumulative, r.target100, r.hold.longest_min, r.hold.verdict]);
  say('achieved', { reviews: rv, board: first(u.board) });
  expect(rv).toEqual([['midterm', 21, '미달', 66, '미달'], ['final', 100, '달성', 546, '달성']]); // 출처: #255174 — 08:54→10:00 · 08:54→18:00
  expect(boardNums(first(u.board))).toEqual({ cumulative: 100, current: '9시간 6분', longest: '9시간 6분' }); // 출처: #255174 — 546 min
});

test('failure paths: ledger read · git · board write (→ 미완료 · review waits) · then recovery binds the midterm', () => {
  const p = policy(); const u = universe();
  const land = every6(12, 70000); // 출처: #255174 — 08:00…09:06
  const ok = fileLandDoors(fakeGit(land));
  landTick(p, u.where, ok, kst('09:10')); // 출처: #255174 — one good receipt first
  const goodLine = first(u.board);
  // ① ledger read failure → failure receipt (stage ledger-read) ⊕ board «관측 실패 … 미완료» (never 0)
  const r1 = landTick(p, u.where, { ...ok, readLedger: () => ({ ok: false, why: 'EACCES: permission denied' }) }, kst('09:20'));
  const f1 = rows(u.ledger).at(-1)!;
  say('fail-ledger-read', { facts: r1.facts, row: f1, board: first(u.board) });
  expect([f1.kind, (f1 as { stage?: string }).stage, (f1 as { status?: string }).status]).toEqual(['update-failed', 'ledger-read', '미완료']);
  expect(first(u.board)).toBe('오늘 누적 착지 관측 실패/100 · 연속 유지 미확인 · 2026-12-01 09:20 KST 자동 갱신 실패(ledger-read: EACCES: permission denied) — 미완료');
  // git read failure is the same shape
  landTick(p, u.where, fileLandDoors(fakeGit(land, { fail: 'rev-parse origin/main failed' })), kst('09:25'));
  expect((rows(u.ledger).at(-1) as { stage?: string }).stage).toBe('git');
  // ② board write failure at the 10:00 checkpoint → failure receipt · 미완료 · NO midterm row (a review binds only a written receipt)
  writeFileSync(u.board, `${goodLine}\n\n# 현재 보정\n`);
  const r2 = landTick(p, u.where, { ...ok, writeBoardFirstLine: () => 'EROFS: read-only file system' }, kst('10:01'));
  const f2 = rows(u.ledger).at(-1)!;
  say('fail-board-write', { facts: r2.facts, row: f2, reviews: reviews(u.ledger).length });
  expect([f2.kind, (f2 as { stage?: string }).stage, (f2 as { status?: string }).status, (f2 as { board: { marked: boolean } }).board.marked]).toEqual(['update-failed', 'board-write', '미완료', false]);
  expect(reviews(u.ledger)).toEqual([]);
  expect(first(u.board)).toBe(goodLine);
  // recovery: the next tick writes the board, the receipt and the (late) midterm bound to it
  landTick(p, u.where, ok, kst('10:02'));
  const rv = reviews(u.ledger);
  say('recover', { board: first(u.board), reviews: rv.map(r => `${r.checkpoint}@${r.at}->${r.receipt.id}`) });
  expect(rv.map(r => `${r.checkpoint}@${r.at}->${r.receipt.id}`)).toEqual(['midterm@2026-12-01T01:02:00.000Z->upd-2026-12-01T01:02:00.000Z']);
  expect(boardNums(first(u.board))?.cumulative).toBe(updates(u.ledger).at(-1)!.cumulative);
  expect(rows(u.ledger).map(r => r.kind)).toEqual(['update', 'update-failed', 'update-failed', 'update-failed', 'update', 'review']);
});
