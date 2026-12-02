// LAND100-10H-CHALLENGE on the EXISTING ADMIN loop (cell LAND100-10H-CHALLENGE · ADMIN 인계 #255174): supervisorTick over the real
// graphs/loop-agents/admin/agent.yaml ⊕ the real obligation-ledger.observe body ⊕ the real pack — the challenge runs inside that
// tick (no runner of its own). Test universe: temp state root · synthetic obligations ledger · fake git · real file doors.
// One `LAND100 {json}` line per step. Literal expectations.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { agentHome, fileAgentMemory } from '../memory.js';
import type { AgentPorts } from '../runtime.js';
import { parseLandRows, type LandDoors } from '../../kit/land-challenge/index.js';
import { createObligationBody, liveObligationDeps } from './obligation-kind.js';
import { fileLandDoors, runLandChallenge } from './land-challenge-door.js';
import { supervisorTick } from './supervisor.js';

setDefaultTimeout(60_000); // 출처: #255174 — a supervisor tick reads the real agent.yaml and pack
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const kst = (hhmm: string): Date => new Date(`2026-12-01T${hhmm}:00+09:00`);
const MIN = 60_000; // 출처: #255174 — one minute in ms
const say = (step: string, o: Record<string, unknown>) => console.log(`LAND100 ${JSON.stringify({ step, ...o })}`);

const LANDINGS = Array.from({ length: 22 }, (_, i) => ({ pr: 80000 + i, at: kst('08:00').getTime() + i * 6 * MIN })); // 출처: #255174 — 08:00…10:06 every 6 min
const fakeGit: LandDoors['git'] = (_args, nowMs) => {
  const seen = LANDINGS.filter(l => l.at <= nowMs).sort((a, b) => b.at - a.at);
  return { ok: true, repo: '/sim/repo.git', sha: 'c'.repeat(40), lines: seen.map(l => `${'b'.repeat(40)}\t${l.at / 1000}\tfeat: x (#${l.pr})`) }; // 출처: #255174 — 40-hex sha · %ct seconds
};

function world(o: { land: boolean }) {
  const root = mkdtempSync(join(tmpdir(), 'land100-admin-')); dirs.push(root);
  const stateRoot = join(root, 'state'); const home = agentHome(stateRoot, 'admin'); mkdirSync(home, { recursive: true });
  const obligations = join(root, 'private', 'obligations.yaml'); mkdirSync(join(root, 'private'), { recursive: true });
  writeFileSync(obligations, 'version: 0\nitems:\n  - id: SIM-ONE\n    title: 합성\n    basis: sim\n    due: unknown\n    cycle: once\n    owner: ADMIN\n    docs: []\n    human_steps: []\n    status: todo\n    receipt: unknown\n');
  const board = join(root, 'OP', 'SITUATION-NOW.md'); mkdirSync(join(root, 'OP'), { recursive: true });
  writeFileSync(board, '오늘 누적 착지 관측 실패/100 · 수동\n# 나머지\n');
  const ledger = join(root, 'ADMIN', 'land100.jsonl');
  writeFileSync(join(home, 'instance.yaml'), `obligations_ledger: ${obligations}\n${o.land ? `land_board: ${board}\nland_ledger: ${ledger}\n` : ''}`);
  const card = loadCard('admin');
  const mails: string[] = [];
  const post = (k: string, to: string) => { mails.push(`${k}>${to}`); return mails.length; };
  // a fresh body per «process» (restart = a new body, same files): the live deps, with only git and mail faked
  const body = () => {
    const live = liveObligationDeps({ stateRoot, card });
    return createObligationBody({ stateRoot, card }, { ...live, post: (k, to) => post(k, to),
      land: now => runLandChallenge('admin', key => live.instance(home, 'instance.yaml', key), now, { doors: () => fileLandDoors(fakeGit) }) });
  };
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, 'admin', card.supervisor), post: (k, to) => post(k, to), beat: () => {} };
  return { board, ledger, mails, card, body, ports };
}
const rows = (p: string) => parseLandRows(existsSync(p) ? readFileSync(p, 'utf8') : null).rows;

test('the ADMIN tick carries the challenge: board first line ⊕ receipt ⊕ midterm once · restart recomputes the same', async () => {
  const w = world({ land: true });
  let b = w.body();
  const out: unknown[] = [];
  for (const [hhmm, restart] of [['09:00', false], ['10:03', false], ['10:04', true], ['10:07', false]] as const) {
    if (restart) b = w.body();
    const { report } = await supervisorTick(w.card, b, w.ports, kst(hhmm));
    const rs = rows(w.ledger); const last = rs.filter(r => r.kind === 'update').at(-1) as { cumulative: number; id: string } | undefined;
    const o = { at: hhmm, restart, board: readFileSync(w.board, 'utf8').split('\n')[0], ledgerCumulative: last?.cumulative ?? null, kinds: rs.map(r => r.kind), error: report.error ?? null };
    say('admin-tick', o); out.push(o);
  }
  const boards = out.map(o => (o as { board: string }).board);
  expect(boards.map(l => /누적 착지 (\d+)\/100/u.exec(l)?.[1])).toEqual(['11', '21', '21', '22']); // 출처: #255174 — injected landings by then
  expect(out.map(o => (o as { ledgerCumulative: number }).ledgerCumulative)).toEqual([11, 21, 21, 22]); // 출처: #255174 — same numbers in the receipt
  expect((out.at(-1) as { kinds: string[] }).kinds).toEqual(['update', 'update', 'review', 'update', 'update']);
  expect(out.map(o => (o as { error: string | null }).error)).toEqual([null, null, null, null]);
  expect(readFileSync(w.board, 'utf8').split('\n').slice(1)).toEqual(['# 나머지', '']);
  // the carrier's own work is unchanged: its weekly question card still goes to OP once
  expect(w.mails.filter(m => m.startsWith('admin:questions:'))).toEqual(['admin:questions:2026-12-01>OP']);
});

test('no instance paths → inert on this host (no board write · no ledger) · the live door is wired on the carrier only', async () => {
  const w = world({ land: false });
  await supervisorTick(w.card, w.body(), w.ports, kst('10:03'));
  const facts = runLandChallenge('admin', () => null, kst('10:03'));
  const other = runLandChallenge('cos', () => '/nowhere', kst('10:03'));
  say('inert', { facts, other, board: readFileSync(w.board, 'utf8').split('\n')[0], ledger: existsSync(w.ledger), liveLand: typeof liveObligationDeps({ stateRoot: '/nonexistent', card: w.card }).land });
  expect(facts).toEqual(['LAND LAND100-10H-CHALLENGE: 상황판·원장 설정 없음(instance land_board · land_ledger) — 이 호스트에선 쉰다']);
  expect(other).toEqual([]);
  expect(readFileSync(w.board, 'utf8').split('\n')[0]).toBe('오늘 누적 착지 관측 실패/100 · 수동');
  expect(existsSync(w.ledger)).toBe(false);
  expect(typeof liveObligationDeps({ stateRoot: '/nonexistent', card: w.card }).land).toBe('function');
});

test('declared 10:00 midterm & 18:00 final checkpoints with 157/100 달성 · 유지 미달 preserve exact UTF-8 byte parity on SITUATION-NOW.md', async () => {
  const w = world({ land: true });
  // 157 unique landings across 08:00..17:54 with a quiet gap around 14:00..15:10 so cumulative=157 (>=100 달성) while longest hold < 540m (미달)
  const synthetic157 = [
    ...Array.from({ length: 100 }, (_, i) => ({ pr: 90000 + i, at: kst('08:00').getTime() + i * 3 * MIN })), // 출처: #255174 — 08:00..12:57 (3-min cadence = 20/h)
    ...Array.from({ length: 57 }, (_, i) => ({ pr: 91000 + i, at: kst('15:15').getTime() + i * 2 * MIN })), // 출처: #255174 — 15:15..17:07 (gap breaks 9h hold)
  ];
  const git157: LandDoors['git'] = (_args, nowMs) => {
    const seen = synthetic157.filter(l => l.at <= nowMs).sort((a, b) => b.at - a.at);
    return { ok: true, repo: '/sim/repo.git', sha: '5c17c1ca06d2'.padEnd(40, '0'), lines: seen.map(l => `${'a'.repeat(40)}\t${Math.floor(l.at / 1000)}\tfeat: pr (#${l.pr})`) }; // 출처: #255174 — 40-hex sha · %ct seconds
  };
  const stateRoot = join(w.board, '..', '..', 'state');
  const home = agentHome(stateRoot, 'admin');
  const live = liveObligationDeps({ stateRoot, card: w.card });
  const body = createObligationBody({ stateRoot, card: w.card }, {
    ...live,
    post: (k, to) => { w.mails.push(`${k}>${to}`); return w.mails.length; },
    land: now => runLandChallenge('admin', key => live.instance(home, 'instance.yaml', key), now, { doors: () => fileLandDoors(git157) }),
  });

  await supervisorTick(w.card, body, w.ports, kst('10:00'));
  await supervisorTick(w.card, body, w.ports, kst('18:00'));

  const allRows = rows(w.ledger);
  const reviewRows = allRows.filter((r): r is Extract<typeof r, { kind: 'review' }> => r.kind === 'review');
  const lastUpdate = allRows.filter((r): r is Extract<typeof r, { kind: 'update' }> => r.kind === 'update').at(-1)!;
  const boardFirstLine = readFileSync(w.board, 'utf8').split('\n')[0]!;
  const byteParity = Buffer.compare(Buffer.from(lastUpdate.board.line, 'utf8'), Buffer.from(boardFirstLine, 'utf8')) === 0;

  say('declared-157-parity', {
    reviews: reviewRows.map(r => ({ cp: r.checkpoint, at: r.at, cumulative: r.cumulative, target100: r.target100, hold: r.hold.verdict })),
    boardFirstLine,
    byteParity,
  });
  expect(reviewRows.map(r => [r.checkpoint, r.at])).toEqual([
    ['midterm', '2026-12-01T01:00:00.000Z'],
    ['final', '2026-12-01T09:00:00.000Z'],
  ]);
  expect(reviewRows[1]!.cumulative).toBe(157); // 출처: #255174 — synthetic 157 landings
  expect(reviewRows[1]!.target100).toBe('달성');
  expect(reviewRows[1]!.hold.verdict).toBe('미달');
  expect(byteParity).toBe(true);
  expect(boardFirstLine).toContain('오늘 누적 착지 157/100');
  expect(boardFirstLine).toContain('최종 기록: 누적 달성 · 유지 미달');
});

test('ADMIN door failure & mid-tick restart injections: ledger-read fail · board-write fail (first line unchanged) · crash mid-tick recovery', async () => {
  const w = world({ land: true });
  const stateRoot = join(w.board, '..', '..', 'state');
  const home = agentHome(stateRoot, 'admin');
  const makeBody = (doorsFactory: () => LandDoors) => {
    const live = liveObligationDeps({ stateRoot, card: w.card });
    return createObligationBody({ stateRoot, card: w.card }, {
      ...live,
      post: (k, to) => { w.mails.push(`${k}>${to}`); return w.mails.length; },
      land: now => runLandChallenge('admin', key => live.instance(home, 'instance.yaml', key), now, { doors: doorsFactory }),
    });
  };

  // Baseline valid tick at 09:00
  const baseDoors = fileLandDoors(fakeGit);
  await supervisorTick(w.card, makeBody(() => baseDoors), w.ports, kst('09:00'));
  const goodFirstLine = readFileSync(w.board, 'utf8').split('\n')[0]!;
  expect(goodFirstLine).toContain('오늘 누적 착지 11/100');

  // 1. Ledger read failure injection through real ADMIN supervisorTick -> update-failed(ledger-read) recorded & board marked 관측 실패
  const rReadFail = await supervisorTick(
    w.card,
    makeBody(() => ({ ...baseDoors, readLedger: () => ({ ok: false, why: 'EACCES: injected ledger read failure' }) })),
    w.ports,
    kst('09:10'),
  );
  expect(rReadFail.report.error).toBeUndefined();
  const readFailRow = rows(w.ledger).at(-1)!;
  expect(readFailRow.kind).toBe('update-failed');
  expect((readFailRow as { stage?: string }).stage).toBe('ledger-read');
  expect(readFileSync(w.board, 'utf8').split('\n')[0]).toContain('관측 실패/100');
  say('admin-fail-ledger-read', { row: readFailRow, board: readFileSync(w.board, 'utf8').split('\n')[0] });

  // Restore clean goodFirstLine before board-write failure test
  writeFileSync(w.board, `${goodFirstLine}\n# 나머지\n`, 'utf8');

  // 2. Board write failure injection through real ADMIN supervisorTick -> update-failed(board-write) recorded & first line UNCHANGED
  const rWriteFail = await supervisorTick(
    w.card,
    makeBody(() => ({ ...baseDoors, writeBoardFirstLine: () => 'EROFS: injected board write failure' })),
    w.ports,
    kst('10:00'),
  );
  expect(rWriteFail.report.error).toBeUndefined();
  const writeFailRow = rows(w.ledger).at(-1)!;
  expect(writeFailRow.kind).toBe('update-failed');
  expect((writeFailRow as { stage?: string }).stage).toBe('board-write');
  expect((writeFailRow as { board?: { marked: boolean } }).board?.marked).toBe(false);
  expect(readFileSync(w.board, 'utf8').split('\n')[0]).toBe(goodFirstLine);
  expect(rows(w.ledger).some(r => r.kind === 'review')).toBe(false);
  say('admin-fail-board-write', { row: writeFailRow, boardUnchanged: readFileSync(w.board, 'utf8').split('\n')[0] === goodFirstLine });

  // 3. Mid-tick restart injection: crash after update row appended (before midterm review row) + torn trailing line -> restarted ADMIN process recovers cleanly
  let appends = 0;
  await supervisorTick(
    w.card,
    makeBody(() => ({
      ...baseDoors,
      appendLedger(path, row) {
        appends += 1;
        if (appends === 2) {
          // Simulate mid-tick crash while appending review row (leaves a torn JSON line behind)
          writeFileSync(path, `${readFileSync(path, 'utf8')}{"kind":"review","truncated":`, 'utf8');
          throw new Error('SIGTERM: injected mid-tick restart');
        }
        return baseDoors.appendLedger(path, row);
      },
    })),
    w.ports,
    kst('10:01'),
  );
  // Confirm crash left torn line and NO complete midterm review row yet
  const afterCrash = parseLandRows(readFileSync(w.ledger, 'utf8'));
  expect(afterCrash.bad).toBe(1);
  expect(afterCrash.rows.some(r => r.kind === 'review')).toBe(false);

  // Restarted fresh ADMIN process runs next tick -> binds midterm review once, board matches latest update byte-for-byte
  const rRecovered = await supervisorTick(w.card, makeBody(() => fileLandDoors(fakeGit)), w.ports, kst('10:02'));
  expect(rRecovered.report.error).toBeUndefined();
  const finalRows = rows(w.ledger);
  const midtermReviews = finalRows.filter((r): r is Extract<typeof r, { kind: 'review' }> => r.kind === 'review' && r.checkpoint === 'midterm');
  const latestUpdate = finalRows.filter((r): r is Extract<typeof r, { kind: 'update' }> => r.kind === 'update').at(-1)!;
  const recoveredFirstLine = readFileSync(w.board, 'utf8').split('\n')[0]!;
  expect(midtermReviews).toHaveLength(1);
  expect(midtermReviews[0]!.receipt.id).toBe(latestUpdate.id);
  expect(Buffer.compare(Buffer.from(latestUpdate.board.line, 'utf8'), Buffer.from(recoveredFirstLine, 'utf8'))).toBe(0);
  expect(readFileSync(w.board, 'utf8').split('\n').slice(1)).toEqual(['# 나머지', '']);
  say('admin-mid-tick-restart-recovered', { midtermCount: midtermReviews.length, receiptId: latestUpdate.id, boardParity: true });
});
