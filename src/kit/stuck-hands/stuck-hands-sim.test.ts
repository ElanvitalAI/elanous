// STUCK-HAND-DETECTION sim — five hands stopped on an OP decision (✋ DEPENDENCY_WAIT) while ready cells are 0, one remote hand
// out of fuel, one remote pane unreadable. Two engines read the same seeded world: the pure tally (status-board line) and
// the DSP body (fact line · KPI file blocked_hands · incidents). Expectations are literals, independent of the product code.
import { describe, expect, test } from 'bun:test';
import { createBody, type DspDeps, type StuckRead } from '../../loop-agent/bodies/hand-steward.js';
import { createBody as createRunDoctor } from '../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../loop-agent/card.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import { blockedScreenLine, paneStatus, turnQuestionLine } from '../../els/pane-status.js';
import { createFederation } from '../../els/federation.js';
import { blockedHandsIncidents, fuelIncidentKey, fuelLines, optionLines, stuckHandsLine, tallyStuckHands, type HandPaneView, type StuckSignal } from './index.js';

function rng(seed: number): () => number { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const T0 = Date.parse('2026-12-01T06:30:00Z');
const mins = (n: number): number => n * 60 * 1000;

/** Seeded world: HAND-01..05 raised ✋ to DSP, escalated to OP (newest rung = OP) · ages 1..9 min · HAND-06 working with an
 *  old ✋ (parked and pulled) · HAND-07 remote (remote-a) idle with «codex team ✗» · HAND-08 remote (remote-b) unreadable. */
function world(seed: number) {
  const r = rng(seed);
  const ages = Array.from({ length: 5 }, () => 1 + Math.floor(r() * 9));
  const signals: StuckSignal[] = [];
  ages.forEach((age, i) => {
    const seat = `HAND-0${i + 1}`;
    signals.push({ seat, source: 'hand', owner: 'OP', sinceMs: T0 - mins(age) + 30_000, why: `✋ #${900 + i} DEPENDENCY_WAIT` });
    signals.push({ seat, source: 'hand', owner: 'DSP', sinceMs: T0 - mins(age), why: `✋ #${800 + i} DEPENDENCY_WAIT` });
  });
  signals.push({ seat: 'HAND-06', source: 'hand', owner: 'TC', sinceMs: T0 - mins(40) });
  const panes: HandPaneView[] = [
    ...ages.map((_, i) => ({ seat: `HAND-0${i + 1}`, host: '', observed: true, working: false })),
    { seat: 'HAND-06', host: '', observed: true, working: true },
    { seat: 'HAND-07', host: 'remote-a', observed: true, working: false },
    { seat: 'HAND-08', host: 'remote-b', observed: false },
  ];
  return { ages, signals, panes, oldest: Math.max(...ages) };
}

describe('STUCK-HAND-DETECTION sim (seed 1~5 · two engines)', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} — engine A (tally → status-board line)`, () => {
      const w = world(seed);
      const t = tallyStuckHands({ signals: w.signals, panes: w.panes, nowMs: T0 });
      expect(t.count).toBe(5);
      expect(t.owners).toEqual([['OP', 5]]);
      expect(t.unobserved).toEqual(['HAND-08']);
      const line = stuckHandsLine(t);
      expect(line.startsWith('✋ 막힌 손 5 · 주인 OP 5 · 최장 HAND-0')).toBe(true);
      expect(line.includes(` ${w.oldest}분`)).toBe(true);
      expect(line.endsWith(' · 미관측 1')).toBe(true);
      // within 10 min nothing is past the 30-min incident yet; at +30 min every OP-owned hand is
      expect(blockedHandsIncidents(t, 30)).toEqual([]);
      const later = tallyStuckHands({ signals: w.signals, panes: w.panes, nowMs: T0 + mins(30) });
      const inc = blockedHandsIncidents(later, 30);
      expect(inc.map(i => i.key)).toEqual(['blocked-hands:OP']);
      expect(inc[0]!.owner).toBe('OP');
      expect(inc[0]!.detail.startsWith('막힌 손 5 이 OP 를 30분 넘게 기다림')).toBe(true);
    });

    test(`seed ${seed} — engine B (DSP body: fact · KPI file · fuel incident to GUARDIAN)`, async () => {
      const w = world(seed);
      const t = tallyStuckHands({ signals: w.signals, panes: w.panes, nowMs: T0 });
      const read: StuckRead = { tally: t, line: stuckHandsLine(t), fuel: fuelLines('│ codex team ✗ · third ✗ │').map(p => ({ host: 'remote-a', provider: p, seat: 'HAND-07', key: fuelIncidentKey('remote-a', p) })) };
      const kpiRows: unknown[] = [];
      const deps: DspDeps = {
        readHands: () => [], readCells: () => ({ version: '0.4.2', cells: [] }), readHints: () => ({}),
        hint: () => {}, unhint: () => false, modelFor: () => ({ line: '', tier: 'easy' }), post: () => null, wake: () => '',
        readStuck: () => read, writeStuck: row => { kpiRows.push(row); },
      };
      const body = await createBody({ stateRoot: '/nonexistent', card: {} as never }, deps);
      const obs = await body.observe({ now: new Date(T0) } as never);
      // ① ready cells 0 → the old KPI reads 0 («met») — the stuck hands are now a separate reading
      expect(obs.kpi).toBe(0);
      expect(obs.facts.some(f => f.startsWith('✋ 막힌 손 5 · 주인 OP 5'))).toBe(true);
      expect(kpiRows).toEqual([{ at: '2026-12-01T06:30:00.000Z', kpi: { blocked_hands: 5, unobserved: 1 }, line: stuckHandsLine(t) }]);
      expect((obs.incidents ?? []).map(i => `${i.key}→${i.owner}`)).toEqual(['fuel-exhausted:remote-a:codex→GUARDIAN']);
    });
  }
});

describe('screen readings', () => {
  test('blocked: ✋ line · «a person is needed» · approval screens · a turn ending on a question', () => {
    expect(paneStatus({ pane: 'p', alive: true, exited: false, screen: ['done step 2', '✋ DEPENDENCY_WAIT — waiting for OP decision on 0.4.2 cut', '❯ '].join('\n'), lastOutputAt: undefined, now: 0 }).state).toBe('blocked');
    expect(paneStatus({ pane: 'p', alive: true, exited: false, screen: ['⏸ Blocked: needs RES approval — a person is needed', '❯ '].join('\n'), lastOutputAt: undefined, now: 0 }).state).toBe('blocked');
    expect(paneStatus({ pane: 'p', alive: true, exited: false, screen: ['Bash command', '  rm -rf build', 'Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n'), lastOutputAt: undefined, now: 0 }).state).toBe('blocked');
    expect(paneStatus({ pane: 'p', alive: true, exited: false, screen: ['Would you like to run the following command?', '$ git push', '> 1. Yes, proceed'].join('\n'), lastOutputAt: undefined, now: 0 }).state).toBe('blocked');
    expect(paneStatus({ pane: 'p', alive: true, exited: false, screen: ['I finished the receipt.', 'Should I split the umbrella cell or wait for OP?', '❯ '].join('\n'), lastOutputAt: undefined, now: 0 }).state).toBe('blocked');
  });
  test('blocked kinds: an approval menu is «approval» (never typed into) · ✋ is «hand» · a question is «question»', () => {
    const at = (screen: string[]) => paneStatus({ pane: 'p', alive: true, exited: false, screen: screen.join('\n'), lastOutputAt: undefined, now: 0 }).waitsFor;
    expect(at(['Bash command', '  rm -rf build', 'Do you want to proceed?', '❯ 1. Yes', '  2. No'])).toBe('approval');
    expect(at(['✋ DEPENDENCY_WAIT — waiting for OP', '❯ '])).toBe('hand');
    expect(at(['Should I split the umbrella cell or wait for OP?', '❯ '])).toBe('question');
  });
  test('not blocked: working row wins · a question deeper in the screen · ✋ scrolled out of the tail', () => {
    expect(paneStatus({ pane: 'p', alive: true, exited: false, screen: ['✋ old', '• Working (12s • esc to interrupt)', '❯ '].join('\n'), lastOutputAt: undefined, now: 0 }).state).toBe('working');
    expect(paneStatus({ pane: 'p', alive: true, exited: false, screen: ['Is this right?', 'Yes — PR #41200 opened.', '❯ '].join('\n'), lastOutputAt: undefined, now: 0 }).state).toBe('idle');
    const old = ['✋ answered long ago', ...Array.from({ length: 20 }, (_, i) => `line ${i}`), '❯ '];
    expect(paneStatus({ pane: 'p', alive: true, exited: false, screen: old.join('\n'), lastOutputAt: undefined, now: 0 }).state).toBe('idle');
    expect(blockedScreenLine(['? for shortcuts'], /^❯ ?(.*)$/u)).toBeUndefined();
  });
  test('fuel lines: provider ✗ · usage limit on its own pane · nothing on a healthy line', () => {
    expect(fuelLines('codex team ✗  third ✗  claude ✓')).toEqual(['codex']);
    expect(fuelLines("■ You've hit your usage limit. Try again in 2h", 'codex')).toEqual(['codex']);
    expect(fuelLines('glm quota exceeded', 'glm')).toEqual(['glm']);
    expect(fuelLines('✗ src/els/runtime-adapters/codex.test.ts > codex adapter')).toEqual([]);
    expect(fuelLines('codex quota 42%')).toEqual([]);
    expect(fuelLines('codex team 42% · claude 10%')).toEqual([]);
    expect(fuelIncidentKey('remote-a', 'codex')).toBe('fuel-exhausted:remote-a:codex');
    expect(fuelIncidentKey('', 'codex')).toBe('fuel-exhausted:local:codex');
  });
});

describe('els status on a remote pane (③)', () => {
  const registry = { hosts: [{ name: 'remote-a', url: 'http://remote-a:7777' }], rejected: [] } as never;
  test('read through the host → judged here · unreadable → unknown-remote (not a stuck hand)', async () => {
    const fed = createFederation({ localHost: 'local-a', askLocal: async () => ({ exitCode: 1, message: 'els status: unknown pane x' }), registry,
      fetchJson: async (_host: unknown, path: string) => decodeURIComponent(path).includes('w1/t1/p1') ? { status: 200, body: { screen: '✋ waiting on OP\n❯ ' } } : { status: 404, body: {} } } as never);
    const ok = JSON.parse((await fed.status('remote-a:w1/t1/p1')).message) as { state: string; remote: string };
    expect(ok).toMatchObject({ state: 'blocked', remote: 'remote-a' });
    const gone = JSON.parse((await fed.status('remote-a:w1/t1/p9')).message) as { state: string; reason: string };
    expect(gone.state).toBe('unknown');
    expect(gone.reason.startsWith('unknown-remote: ')).toBe(true);
  });
});

describe('HAND-QUESTION-AUTO-CONTINUE sim (run-doctor body · 12-01 07:4x)', () => {
  const card = loadCard('run-doctor');
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: 질문으로 멈춘 손 3 → 2분 안 모두 재개(한 번만) · 파괴 승인 질문 1 → OP 카드`, async () => {
      const r = rng(seed);
      const t0 = T0 + Math.floor(r() * 30) * 1000;
      const asks = ['어느 쪽으로 진행할까요?', 'Would you like me to split the cell into two PRs?', '원하시는 방식을 알려주시면 이어서 하겠습니다'];
      const questions = [
        ...asks.map((line, i) => ({ seat: `HAND-1${i}`, address: `remote-a:HANDS/t${i}/p1`, line, sinceMs: t0 })),
        { seat: 'HAND-19', address: 'HQ/t9/p1', line: 'Should I force push the branch to main?', sinceMs: t0 },
      ];
      const typed: string[] = [];
      const deps = {
        redGates: () => null, greens: () => null, failedRuns: () => null, hosts: () => [], inflight: () => false,
        diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: '' }), recordRetry: () => {},
        handQuestions: async () => ({ questions, afterMin: 2 }),
        continueHand: async (address: string, text: string) => { typed.push(`${address}|${text}`); return { ok: true, line: 'sent' }; },
      };
      const body = await createRunDoctor({ stateRoot: '/nonexistent', card } as never, deps as never);
      const state = { acted: {}, marks: {} } as never;
      const early = await withPolicies(card.policies, async () => await body.observe({ now: new Date(t0 + mins(1)), state } as never));
      expect(typed).toEqual([]);
      expect(early.incidents ?? []).toEqual([]);
      const due = await withPolicies(card.policies, async () => await body.observe({ now: new Date(t0 + mins(2)), state } as never));
      expect(typed).toEqual([
        'remote-a:HANDS/t0/p1|추천 1안으로 진행하세요 · 끝나면 eln work next',
        'remote-a:HANDS/t1/p1|추천 1안으로 진행하세요 · 끝나면 eln work next',
        'remote-a:HANDS/t2/p1|추천 1안으로 진행하세요 · 끝나면 eln work next',
      ]);
      expect((due.incidents ?? []).map(i => i.owner)).toEqual(['OP']);
      expect((due.incidents ?? [])[0]!.key.startsWith('hand-question-auto-continue:HAND-19:')).toBe(true);
      await withPolicies(card.policies, async () => await body.observe({ now: new Date(t0 + mins(3)), state } as never));
      expect(typed.length).toBe(3);
    });
  }
  test('option 1 duplicates a fix already in flight (hot record of another seat) → «work next», not option 1', async () => {
    const t0 = T0;
    const q = { seat: 'HAND-AGY-2', address: 'HQ/t2/p1', line: '어느 쪽으로 진행할까요?', sinceMs: t0,
      options: ['1. 새 수정 PR — src/els/pane-status.ts 의 blocked 판정 고침', '2. 기존 칸 마무리'] };
    const typed: string[] = [];
    const hotRows = [
      { at: '2026-12-01T06:00:00.000Z', kind: 'predict', cell: 'PANE-BLOCKED-FIX', seat: 'HAND-05', pr: 41190, files: ['src/els/pane-status.ts'] },
    ];
    const deps = {
      redGates: () => null, greens: () => null, failedRuns: () => null, hosts: () => [], inflight: () => false,
      diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: '' }), recordRetry: () => {},
      hot: { rows: () => hotRows, append: () => {}, post: () => null },
      handQuestions: async () => ({ questions: [q], afterMin: 2 }),
      continueHand: async (address: string, text: string) => { typed.push(`${address}|${text}`); return { ok: true, line: 'sent' }; },
    };
    const body = await createRunDoctor({ stateRoot: '/nonexistent', card } as never, deps as never);
    await withPolicies(card.policies, async () => await body.observe({ now: new Date(t0 + mins(2)), state: { acted: {}, marks: {} } } as never));
    expect(typed).toEqual(['HQ/t2/p1|1안은 진행 중인 작업(#41190 · PANE-BLOCKED-FIX · HAND-05)과 겹칩니다 — 그 안은 빼고 eln work next 로 다음 칸을 잡으세요']);
    expect(optionLines(['작업 둘이 가능합니다', '❯ 1. 새 수정 PR', '  2) 기존 칸', '어느 쪽?'])).toEqual(['1. 새 수정 PR', '2) 기존 칸']);
  });
  test('question screens: the asking phrases · a plain statement is not a question', () => {
    expect(turnQuestionLine(['작업 A·B 둘 다 가능합니다.', '어느 쪽으로 진행할까요', '❯ '], /^❯ ?(.*)$/u)).toBe('어느 쪽으로 진행할까요');
    expect(turnQuestionLine(['원하시는 방식을 알려주시면 이어서 하겠습니다', '❯ '], /^❯ ?(.*)$/u)).toBe('원하시는 방식을 알려주시면 이어서 하겠습니다');
    expect(turnQuestionLine(['PR #41200 을 열었습니다.', '❯ '], /^❯ ?(.*)$/u)).toBeUndefined();
  });
});
