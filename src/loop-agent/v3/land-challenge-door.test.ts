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
