// ELAN-DECISION-TEMPLATE (DIRECTOR-BRAIN-PARITY · 대표 12-19 «TC 두뇌 184분째 missing organ scale-dispatch · picks [] · 행동 0»).
// Scene on the shipped TC agent.yaml ⊕ the shipped tc organ ⊕ a temp release ledger, through the REAL listed entry (runListedTick):
//   SAME-WORLD   T0 a new head is prescribed (acted) · +35 the same head (dedupe · acted 0) → self-check breach → apex turn
//   NO-DECISION  the brain answers picks [] ⊕ missing scale-dispatch with no owner/due → the line says «결정 무효» · ONE card to the
//                supervisor (one per breach per day: +40 the same answer → no second card) · the receipt carries noDecision
//   OWNED        the same missing WITH owner ⊕ due is a decision → no card, the owner shows on the line
//   PROMPT       the judge prompt carries the decision template (owner · due)
//   REPAIR-OFF   with the verdict branch disabled the NO-DECISION scene is RED (no card · no noDecision) — checked by hand 12-19
// No shadow mode — the walk, the organ tick and the Elan organs are the live code; only the LLM and the mail port are stubs.
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { elanOrganObserveWith, type KindRunner } from '../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../loop-agent/v3/listed-tick.js';
import { budget } from '../tick-clock/index.js';
import { loadOrgans } from '../elan-organ/spec.js';
import { runPulseElan } from './pulse.js';
import { ELAN_DECISION_CONTRACT, judgeElanDecision, parseBrainMissing, type ElanOrganDeps } from './index.js';

const T0 = new Date('2026-12-19T00:00:00.000Z');
const MIN = 60_000; // source: 내부 문서 `TC-SUPER-ELAN` — one minute in ms (the test clock unit)
const at = (m: number): Date => new Date(T0.getTime() + m * MIN);
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const AGENT = 'tc-super-agent';
const compiled = () => {
  const c = lintAgentDir(join(import.meta.dir, '../../../graphs/loop-agents', AGENT), { triggersDir: join(import.meta.dir, '../../../graphs/triggers') }).compiled;
  if (!c) throw new Error('tc-super-agent agent.yaml does not compile');
  return c;
};

function world(): string {
  const root = mkdtempSync(join(tmpdir(), 'elan-decision-')); roots.push(root);
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
  db.run(`INSERT INTO release_schedules VALUES ('0.4.20', '2026-12-20T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
  db.run(`INSERT INTO features VALUES ('TC-OLD', 'TC-OLD', 'TC', NULL, '2026-12-17T00:00:00.000Z')`);
  db.run(`INSERT INTO assignments VALUES ('TC-OLD', '0.4.20', 'yellow', NULL, '2026-12-17T00:00:00.000Z', 'sim', 'P0')`);
  db.close();
  return root;
}

const OWNERLESS = JSON.stringify({ picks: [], missing: [{ organ: 'scale-dispatch', why: '없는 기관' }] });
const OWNED = JSON.stringify({ picks: [], missing: [{ organ: 'scale-dispatch', why: '없는 기관', owner: 'GUARDIAN', due: '10:00 KST' }] });

interface Seen { systems: string[]; cards: Array<{ key: string; to: string; body: string }>; receipts: Array<Record<string, unknown>> }

async function tick(root: string, now: Date, answer: string, seen: Seen) {
  return tickWith(root, now, () => answer, seen);
}
async function tickWith(root: string, now: Date, answerOf: () => string, seen: Seen, owners: () => readonly string[] = () => ['OP', 'TC', 'GUARDIAN']) {
  const train = join(root, 'loop-agents', 'train-manager');
  mkdirSync(train, { recursive: true });
  writeFileSync(join(train, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), kpiOk: true, acted: 1 }));
  const organ = elanOrganObserveWith({ mail: () => undefined, organs: () => loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])) });
  const runners: Record<string, KindRunner> = {
    'elan-organ.observe': organ, 'loop-scale-out.dispatch': async () => ({ summary: {}, text: 'stub' }), 'risk-report.respond': async () => ({ summary: {}, text: 'stub' }),
  };
  const deps: ElanOrganDeps = {
    agentId: AGENT, existence: 'TC 슈퍼 엘란', build: () => null,
    brain: () => ({ async complete(system: string) { seen.systems.push(system); return { model: 'stub-apex', text: answerOf() }; } }),
    contract: { write: () => undefined, missing: () => undefined },
    receipt: (row) => { seen.receipts.push(row as Record<string, unknown>); },
    repair: (key, to, body) => { if (seen.cards.some(c => c.key === key)) return seen.cards.findIndex(c => c.key === key) + 1; seen.cards.push({ key, to, body }); return seen.cards.length; },
    owners,
  };
  return runListedTick({ agentId: AGENT, stateRoot: root, home: join(root, 'loop-agents', AGENT), compiled: compiled(), level: 'live',
    wall: budget('none', {}), startedMs: now.getTime(), nowMs: now.getTime(), now: () => now, runners, supervisor: 'OP', deps: async () => deps });
}

describe('ELAN-DECISION-TEMPLATE', () => {
  test('NO-DECISION with no executable door still asks the supervisor through the real pulse wrapper', async () => {
    const root = world();
    const seen: Seen = { systems: [], cards: [], receipts: [] };
    const spec = { selfCheck: { afterMin: 1 }, brain: { model: 'stub', perHourMax: 2, timeoutSec: 1, picksMax: 1 } } as const; // 출처: #50052 — two simulated ticks two minutes apart, immediate stub, at most one pick
    const deps: ElanOrganDeps = {
      agentId: 'guardian', existence: 'guardian',
      brain: () => ({ async complete(system: string) { seen.systems.push(system); return { model: 'stub', text: OWNERLESS }; } }),
      receipt: row => seen.receipts.push(row),
      owners: () => ['OP'],
      repair: (key, to, body) => { seen.cards.push({ key, to, body }); return seen.cards.length; },
    };
    const first = await runPulseElan(spec, deps, {
      agentId: 'guardian', address: 'GUARDIAN', supervisor: 'OP', now: T0,
      kpi: { name: 'demand', target: 0, dir: 'at_most', unit: '' }, value: 1,
      facts: [], facet: { demand: 1, demandLine: 'one blocked demand', choices: [], organChoices: [] }, acted: {}, actions: [],
    }, root);
    const second = await runPulseElan(spec, deps, {
      agentId: 'guardian', address: 'GUARDIAN', supervisor: 'OP', now: at(2),
      kpi: { name: 'demand', target: 0, dir: 'at_most', unit: '' }, value: 1,
      facts: [], facet: { demand: 1, demandLine: 'one blocked demand', choices: [], organChoices: [] }, acted: {}, actions: [],
    }, root);
    expect(first.picks).toEqual([]);
    expect(second.facts.some(line => line.includes('결정 무효 카드'))).toBe(true);
    expect(seen.cards).toHaveLength(1);
    expect(seen.cards[0]!.to).toBe('OP');
    expect(seen.receipts.at(-1)!.noDecision).toEqual({ kind: 'no-action-no-owner', organs: ['scale-dispatch'] });
  });

  test('NO-DECISION: picks [] ⊕ ownerless missing on a breach → «결정 무효» · one supervisor card · receipt noDecision', async () => {
    const root = world();
    const seen: Seen = { systems: [], cards: [], receipts: [] };
    await tick(root, T0, OWNERLESS, seen);
    await tick(root, at(35), OWNERLESS, seen);
    expect(seen.systems.length).toBe(1);
    expect(seen.systems[0]).toContain(ELAN_DECISION_CONTRACT);
    expect(seen.cards.length).toBe(1);
    expect(seen.cards[0]!.to).toBe('OP');
    expect(seen.cards[0]!.body).toContain('엘란 결정 무효');
    expect(seen.cards[0]!.body).toContain('scale-dispatch');
    expect(seen.receipts.at(-1)!.noDecision).toEqual({ kind: 'no-action-no-owner', organs: ['scale-dispatch'] });
    // the same answer again within the hour → no second card
    await tick(root, at(40), OWNERLESS, seen);
    await tick(root, at(50), OWNERLESS, seen);
    expect(seen.cards.length).toBe(1);
  });

  test('OWNED: the same missing with owner ⊕ due is a decision → no card · owner on the receipt', async () => {
    const root = world();
    const seen: Seen = { systems: [], cards: [], receipts: [] };
    await tick(root, T0, OWNED, seen);
    await tick(root, at(35), OWNED, seen);
    expect(seen.systems.length).toBe(1);
    expect(seen.cards.length).toBe(0);
    expect(seen.receipts.at(-1)!.noDecision).toBeUndefined();
    expect(seen.receipts.at(-1)!.missing).toEqual([{ organ: 'scale-dispatch', why: '없는 기관', owner: 'GUARDIAN', due: '10:00 KST' }]);
  });

  test('NOTHING-TO-DO: a stated reason with no invented organ is a valid answer → no card · the reason on the line and the receipt', async () => {
    const root = world();
    const seen: Seen = { systems: [], cards: [], receipts: [] };
    const answer = JSON.stringify({ picks: [], missing: [], nothing: '주인이 이미 수리 중' });
    await tick(root, T0, answer, seen);
    const r = await tick(root, at(35), answer, seen);
    expect(seen.systems.length).toBe(1);
    expect(seen.cards).toEqual([]);
    expect(JSON.stringify(r.elanPass)).toContain('할 일 없음: 주인이 이미 수리 중');
    expect(seen.receipts.at(-1)!.nothing).toBe('주인이 이미 수리 중');
    expect(seen.receipts.at(-1)!.noDecision).toBeUndefined();
    // a placeholder reason, or a reason next to an ownerless invented organ, is not a decision
    expect(judgeElanDecision('{"picks":[],"nothing":"<이유>"}', 0).valid).toBe(false);
    expect(judgeElanDecision('{"picks":[],"missing":[{"organ":"ab"}],"nothing":"없음"}', 0, ['TC']).valid).toBe(false);
  });

  test('UNPARSEABLE on a breach: a non-JSON answer is no decision too → «결정 무효» · one card · receipt noDecision', async () => {
    const root = world();
    const seen: Seen = { systems: [], cards: [], receipts: [] };
    await tick(root, T0, 'scale-dispatch 가 없다. 고칠 것이 없다.', seen);
    const r = await tick(root, at(35), 'scale-dispatch 가 없다. 고칠 것이 없다.', seen);
    expect(JSON.stringify(r.elanPass)).toContain('결정 무효(답 형식 밖)');
    expect(seen.cards.length).toBe(1);
    expect(seen.cards[0]!.body).toContain('판정 답 형식 밖');
    expect(seen.receipts.at(-1)!.noDecision).toEqual({ kind: 'unparseable', organs: ['(답 형식 밖)'] });
  });

  test('PLACEHOLDERS / nameless organ / unknown owner are not a decision → card ⊕ receipt on the breach turn', async () => {
    const root = world();
    const seen: Seen = { systems: [], cards: [], receipts: [] };
    const bad = JSON.stringify({ picks: [], missing: [
      { organ: 'scale-dispatch', why: 'x', owner: '<담당자>', due: '<due>' },
      { organ: '', why: 'x', owner: 'TC', due: '10:00' },
      { organ: 'hand-pool', why: 'x', owner: 'NOBODY', due: '10:00' },
    ] });
    await tick(root, T0, bad, seen);
    const r = await tick(root, at(35), bad, seen);
    expect(JSON.stringify(r.elanPass)).toContain('결정 무효(주인·기한 없음');
    // one card that names them all
    expect(seen.cards.length).toBe(1);
    for (const o of ['(이름 없음)', 'hand-pool', 'scale-dispatch']) expect(seen.cards[0]!.body).toContain(o);
    expect(seen.receipts.at(-1)!.noDecision).toEqual({ kind: 'no-action-no-owner', organs: ['scale-dispatch', '(이름 없음)', 'hand-pool'] });
    // a placeholder organ name is never an organ: `<due>` is nameless, not «due»
    const ph = JSON.stringify({ picks: [], missing: [{ organ: '<due>', why: 'x', owner: 'TC', due: '10:00' }] });
    expect(judgeElanDecision(ph, 0, ['TC']).missingWithoutOwner).toEqual(['(이름 없음)']);
  });

  test('ONE CARD PER BREACH: the brain renames the same gap on the next turn → no second card', async () => {
    const ans = (organs: string[]) => JSON.stringify({ picks: [], missing: organs.map(organ => ({ organ, why: 'x' })) });
    const run = async (first: string[], second: string[]): Promise<Seen> => {
      const root = world();
      const seen: Seen = { systems: [], cards: [], receipts: [] };
      let answer = ans(first);
      await tickWith(root, T0, () => answer, seen);
      await tickWith(root, at(35), () => answer, seen);
      answer = ans(second);
      await tickWith(root, at(40), () => answer, seen);
      expect(seen.systems.length).toBe(2);
      return seen;
    };
    expect((await run(['scale-dispatch', 'hand-pool'], ['hand-pool', 'scale-dispatch'])).cards.length).toBe(1);
    const renamed = await run(['body-inventory-repair'], ['body-reconcile', 'registry-reconcile']);
    expect(renamed.cards.length).toBe(1);
    expect(renamed.cards[0]!.body).toContain('body-inventory-repair');
  });

  for (const [label, owners] of [['empty', () => []], ['throws', () => { throw new Error('liaison-map unreadable'); }]] as const) {
    test(`OWNER-MAP-UNREADABLE (${label}): the judgement is held — no card · receipt owner-map-unreadable · no owner accepted`, async () => {
      const root = world();
      const seen: Seen = { systems: [], cards: [], receipts: [] };
      await tickWith(root, T0, () => OWNED, seen, owners);
      const r = await tickWith(root, at(35), () => OWNED, seen, owners);
      expect(seen.systems.length).toBe(1);
      expect(seen.cards.length).toBe(0);
      expect(seen.receipts.at(-1)!.noDecision).toEqual({ kind: 'held', reason: 'owner-map-unreadable', organs: [] });
      expect(JSON.stringify(r.elanPass)).toContain('결정 판정 보류(owner-map-unreadable)');
    });
  }

  test('verdict: picks in table = valid · ownerless / empty = no decision · placeholders are empty', () => {
    expect(judgeElanDecision(OWNERLESS, 0)).toEqual({ valid: false, kind: 'no-action-no-owner', missingWithoutOwner: ['scale-dispatch'] });
    expect(judgeElanDecision(OWNED, 0, ['GUARDIAN']).kind).toBe('missing-owned');
    // the owner cannot be verified (no map / empty map) → never accepted
    expect(judgeElanDecision(OWNED, 0).valid).toBe(false);
    expect(judgeElanDecision(OWNED, 0, []).valid).toBe(false);
    expect(judgeElanDecision('{"picks":[],"missing":[]}', 0).valid).toBe(false);
    expect(judgeElanDecision('{"picks":[{"action":"x","target":"y"}]}', 1).kind).toBe('picks');
    expect(judgeElanDecision(JSON.stringify({ picks: [], missing: [{ organ: 'ab', owner: '미정', due: '<기한>' }] }), 0).valid).toBe(false);
    expect(judgeElanDecision(JSON.stringify({ picks: [], missing: [{ organ: 'ab', owner: '<담당자>', due: '<due>' }] }), 0).valid).toBe(false);
    expect(judgeElanDecision(JSON.stringify({ picks: [], missing: [{ organ: '', owner: 'TC', due: '10:00' }] }), 0).missingWithoutOwner).toEqual(['(이름 없음)']);
    expect(judgeElanDecision(JSON.stringify({ picks: [], missing: [{ organ: 'ab', owner: 'NOBODY', due: '10:00' }] }), 0, ['TC']).valid).toBe(false);
    expect(judgeElanDecision(JSON.stringify({ picks: [], missing: [{ organ: 'ab', owner: 'tc', due: '2026-12-19T10:00:00+09:00' }] }), 0, ['TC']).valid).toBe(true);
    expect(judgeElanDecision(JSON.stringify({ picks: [], missing: [{ organ: 'ab', owner: 'TC', due: '25:00' }] }), 0, ['TC']).valid).toBe(false);
    expect(parseBrainMissing(JSON.stringify({ missing: [{ organ: 'ab', why: 'w', owner: '?', due: '10:00' }] }))).toEqual([{ organ: 'ab', why: 'w', due: '10:00' }]);
  });
});
