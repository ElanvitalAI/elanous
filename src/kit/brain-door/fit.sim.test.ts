// SIM — BRAIN-BY-NEEDS: which brain fits THIS work, over literal facts (내부 문서 `BRAIN-DOOR`).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { brainFor, type BrainCandidate, type BrainNeeds, type DoorFacts } from './door.js';
import { foldBrainFacts, type BrainFact } from './ledger.js';
import { BrainDoor, catalogCandidate, type DoorIo } from './live.js';
import { brainDoorPolicyPath, parseBrainDoorPolicy } from './policy.js';

const policy = parseBrainDoorPolicy(readFileSync(brainDoorPolicyPath(), 'utf8')).policy!;
const NOW = Date.parse('2026-12-22T03:00:00Z'), H = 3_600_000;
const c = (id: string, provider: string, family: string, context = 1_000_000): BrainCandidate => ({ id, provider, family, context, accounts: [], billing: 'subscription', model: id, signin: null, probed: true });
const AGY = c('agy-r', 'agy', 'gemini'), CLAUDE = c('claude-r', 'claude', 'claude', 200_000), GLM = c('glm-r', 'zai', 'glm'), GPT = c('gpt-r', 'codex', 'gpt', 500_000), GROK = c('grok-r', 'grok', 'grok');
const ALL = [AGY, CLAUDE, GLM, GPT, GROK];
type Pace = Record<string, [state: 'cold' | 'even' | 'warm' | 'hot', ratio: number, endsInH: number]>;
const facts = (pace: Pace = {}, book: DoorFacts['book'] = new Map()): DoorFacts => ({ book, curvePolicy: null, caps: {}, defaultCapPct: 95,
  usage: Object.keys(pace).map(p => ({ provider: p, account: 'w', usedPercent: 40, status: 'ok' })),
  pace: Object.fromEntries(Object.entries(pace).map(([p, [state, ratio, h]]) => [`${p}:w`, { state, ratio, endMs: NOW + h * H }])) });
const ask = (needs: BrainNeeds, f = facts(), role = 'implement', candidates = ALL) => {
  // one account per vendor here, so its pace row is found by name
  const r = brainFor({ role, host: 'h', candidates: candidates.map(x => Object.keys(f.pace).some(k => k.startsWith(`${x.provider}:`)) ? { ...x, accounts: ['w'] } : x), needs, nowMs: NOW, admit: () => null }, f, policy);
  return { id: r.ok ? r.id : null, why: r.ok ? r.why : r.refused, skip: Object.fromEntries(r.skipped.map(s => [s.id, s.why])) };
};
const runs = (provider: string, ok: number, bad: number, work = 'implement', over: Partial<BrainFact> = {}): BrainFact[] => Array.from({ length: ok + bad }, (_, i) => ({ event: 'brain-observed', at: new Date(NOW - H).toISOString(),
  by: 'sim', host: 'h', provider, fact: 'work' as const, work, done: i < ok, ...over }));

test('① a brain that cannot do the work is out: context · vision · a review of its own work · GLM never reviews', () => {
  const long = ask({ contextTokens: 600_000 });
  expect(Object.keys(long.skip).filter(k => long.skip[k]!.includes('context'))).toEqual(['claude-r', 'gpt-r']);
  expect(ask({ vision: true }).skip).toMatchObject({ 'glm-r': 'needs vision, not known for glm', 'grok-r': 'needs vision, not known for grok' });
  expect(ask({ work: 'judge', notAuthor: 'agy' }, facts(), 'review')).toMatchObject({ id: 'claude-r', skip: { 'agy-r': 'agy wrote this work — another vendor judges it', 'glm-r': 'glm is never used for judge' } });
  expect(ask({ work: 'judge' }, facts(), 'review', [GLM]).id).toBeNull();
  expect(ask({}, facts(), 'review', [GLM]).id).toBeNull();
});

test('② ③ a window that would run out goes last · spare that is lost soon goes first · then the slowest burner', () => {
  const now = { agy: ['cold', 0.4, 100], claude: ['even', 0.9, 90], zai: ['cold', 0.5, 80], codex: ['hot', 1.6, 120] } satisfies Pace;
  expect(ask({}, facts(now)).id).toBe('agy-r');
  const soon = ask({}, facts({ ...now, claude: ['even', 0.7, 10] }));
  expect(soon).toMatchObject({ id: 'claude-r', why: expect.stringContaining('spare window resets 2026-12-22 13:00Z') });
  expect(ask({}, facts({ agy: ['hot', 1.4, 5], codex: ['warm', 1.1, 100], grok: ['even', 0.95, 100] }), 'implement', [AGY, GPT, GROK]).id).toBe('grok-r');
});

test('④ the measured success rate decides only between equals, on enough runs and a real gap', () => {
  const even = { agy: ['even', 0.9, 100], codex: ['even', 0.9, 100] } satisfies Pace;
  const pick = (events: BrainFact[], pace: Pace = even) => ask({ work: 'implement' }, facts(pace, foldBrainFacts(events)), 'implement', [GPT, AGY]);
  expect(pick([...runs('codex', 13, 7), ...runs('agy', 18, 2)])).toMatchObject({ id: 'agy-r', why: expect.stringContaining('90% of 20 implement runs') });
  expect(pick([...runs('codex', 13, 7), ...runs('agy', 4, 0)]).id).toBe('gpt-r');
  expect(pick([...runs('codex', 16, 4), ...runs('agy', 18, 2)]).id).toBe('gpt-r');
  expect(pick([...runs('codex', 13, 7), ...runs('agy', 18, 2, 'judge')]).id).toBe('gpt-r');
  expect(pick([...runs('codex', 13, 7, 'implement', { at: '2026-12-01T00:00:00Z' }), ...runs('agy', 18, 2)]).id).toBe('gpt-r');
});

test('finished work counts once and holds nothing · a failure of the supply is not the brain\'s work', () => {
  const rows: BrainFact[] = [];
  const door = new BrainDoor({ ledgerPath: '/nonexistent', now: () => NOW, append: (f: BrainFact) => { rows.push(f); }, buildFacts: () => ({ ...facts(), routerUses: {}, routerRoutes: {} }), gradeSteps: () => [] } as unknown as DoorIo);
  const end = (error?: string) => door.worked({ host: 'h', candidate: { id: 'glm-r', provider: 'zai' }, work: 'implement', result: error ? { ok: false, error } : { ok: true }, consumer: 'sim' });
  expect([end(), end('tests still fail'), end('401 Unauthorized — not signed in'), end("You've hit your usage limit")]).toEqual([true, true, false, false]);
  expect(rows.map(r => [r.fact, r.done])).toEqual([['work', true], ['work', false]]);
  expect([...foldBrainFacts(rows).values()][0]).toMatchObject({ lastOkAt: null, failures: [], runs: [{ ok: true }, { ok: false }] });
});

test('asked for speed: a fast family first, whatever its pace · a role without rank: fit keeps its order', () => {
  expect(ask({ fast: true }, facts({ agy: ['warm', 0.98, 90], claude: ['cold', 0.2, 90] }), 'implement', [CLAUDE, AGY]).id).toBe('agy-r');
  expect(ask({}, facts({ agy: ['cold', 0.2, 90], claude: ['even', 0.9, 90] }), 'elan', [CLAUDE, AGY]).id).toBe('claude-r');
});

test('the shipped chain: every implement route has a family the policy can read', () => {
  expect(policy.roles.implement!.order!.map(id => [id, !!catalogCandidate(policy, id)?.family]).filter(([, ok]) => !ok)).toEqual([]);
});

test('runs without a result: the same body and the same week only · the reason names the count and what runs now', () => {
  const lost = (route: string, n: number, at = NOW - H): BrainFact[] => runs('agy', 0, n, 'implement', { route, at: new Date(at).toISOString() });
  const at = (events: BrainFact[], out: number, body = 'capsule') => {
    const r = brainFor({ role: 'implement', host: 'h', candidates: [AGY, GPT], needs: { work: 'implement', body }, inBody: { agy: out }, nowMs: NOW, admit: () => null }, facts({}, foldBrainFacts(events)), policy);
    return r.ok ? [r.id, r.skipped.find(x => x.id === 'agy-r')?.why ?? ''] : [r.refused];
  };
  const free = at([], 3)[0];
  expect(free).toBe('agy-r');
  expect(at(lost('agy-r', 5), 0)[0]).toBe('agy-r');
  expect(at(lost('agy-r', 5), 1)).toEqual(['gpt-r', 'its last 5 capsule runs gave no result: one goal at a time until one does, and 1 is running']);
  expect(at(lost('agy-r', 5), 1, 'mission')[0]).toBe('agy-r');
  expect(at(lost('agy-r', 5, NOW - 8 * 24 * H), 1)[0]).toBe('agy-r');
});
