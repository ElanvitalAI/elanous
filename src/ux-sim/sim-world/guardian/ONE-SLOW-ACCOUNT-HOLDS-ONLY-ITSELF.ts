// 12-30: the answers of one codex account came in one piece at the end. Its timeouts were written without its name, so every codex account of
// headquarters was held for 32 minutes at a time, and only the slow one was asked and came free again. Real here: the door, its policy, the
// ledger, the hook of a failed model call and the account a call is sent on. Played: the usage rows.
import { spyOn } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DoorFacts } from '../../../kit/brain-door/door.js';
import { reportLlmProviderFailure } from '../../../kit/brain-door/llm-hook.js';
import * as live from '../../../kit/brain-door/live.js';
import { withCodexAccountOverride } from '../../../oauth/codex-account-override.js';
import { recordBrainObservation } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'ONE-SLOW-ACCOUNT-HOLDS-ONLY-ITSELF', T0 = Date.parse('2026-12-30T12:00:00Z'), END = T0 + 7 * 86_400_000, MIN = 60_000;
const NAMES = ['slow', 'team', 'third'], TIMEOUT = 'stream idle timeout after 180000ms';

const run: SimWorldScenario['run'] = async ctx => {
  const bad: string[] = [], keep = process.env.ELANOUS_CODEX_ACCOUNT; delete process.env.ELANOUS_CODEX_ACCOUNT;
  /** `used`: percent of the week of each account · the slow one is the emptiest, so without a hold it comes first */
  const rig = (name: string, used: Readonly<Record<string, number>>, more: Partial<DoorFacts> = {}) => {
    const dir = join(ctx.universeRoot, name, 'resource-ledger'); mkdirSync(dir, { recursive: true });
    const ledger = join(dir, 'events.jsonl'), clock = { ms: T0 };
    const door = new live.BrainDoor({ ledgerPath: ledger, now: () => clock.ms, append: f => recordBrainObservation(f, ledger), gradeSteps: () => [], card: () => {},
      buildFacts: () => ({ usage: NAMES.map(account => ({ provider: 'codex', account, usedPercent: used[account]!, resetsAt: END, status: 'ok' })), caps: Object.fromEntries(NAMES.map(a => [`codex:${a}`, 95])), defaultCapPct: 95,
        pace: Object.fromEntries(NAMES.map(a => [`codex:${a}`, { state: 'hot', endMs: END, ratio: 1 + used[a]! / 100 }])), ...more,
        routerUses: { 'hand-hard': NAMES }, routerRoutes: Object.fromEntries(NAMES.map(a => [a, { provider: 'codex', accounts: [a], model: 'terra-model', cost: 'subscription' }])) }) } as live.DoorIo);
    const candidates = NAMES.map(a => ({ id: a, provider: 'codex', accounts: [a], billing: 'subscription' as const, model: 'terra-model', signin: null }));
    const ask = (role = 'review', tried: { id: string; error: string }[] = []): string => { const c = door.ask({ role, candidates, tried, quiet: true }); return c.ok ? c.id : 'none'; };
    const fail = (account?: string, error = TIMEOUT): void => { const spy = spyOn(live, 'liveBrainDoor').mockReturnValue(door); try { const say = () => reportLlmProviderFailure('openai-codex', 'terra-model', error); if (account) withCodexAccountOverride(account, say); else say(); } finally { spy.mockRestore(); } };
    const held = (): string => NAMES.filter(a => door.holdNow(live.thisHost(), 'codex', a)).join(',');
    return { ask, fail, held, clock };
  };
  const want = (what: string, seen: unknown, expected: unknown): void => { if (JSON.stringify(seen) !== JSON.stringify(expected)) bad.push(`${what}: ${JSON.stringify(seen)}, expected ${JSON.stringify(expected)}`); };
  try {
    const even = { slow: 8, team: 9, third: 10 };
    const one = rig('one', even); want('before a failure the emptiest account goes first', one.ask(), 'slow');
    for (let n = 0; n < 4; n++) { one.fail('slow'); one.clock.ms += 1000; }
    want('one slow account: who is held', one.held(), 'slow'); want('one slow account: who thinks', one.ask(), 'team');
    one.clock.ms += 40 * MIN; want('its hold ends by itself', [one.held(), one.ask()], ['', 'slow']);

    const all = rig('all', even); for (const a of NAMES) { all.fail(a); all.clock.ms += 1000; }
    want('all slow: nobody thinks', [all.held(), all.ask()], ['slow,team,third', 'none']);

    const unknown = rig('unknown', even); unknown.fail();
    want('a failure without a name holds them all, as before', [unknown.held(), unknown.ask()], ['slow,team,third', 'none']);

    const quota = rig('quota', even); quota.fail('slow', 'You have hit your usage limit');
    want('a used-up quota keeps its wide hold, as before', [quota.held(), quota.ask()], ['slow,team,third', 'none']);

    const demoted = (c: { accounts: readonly string[] }): boolean => c.accounts[0] === 'slow';
    const last = rig('last', even, { demoted }); want('demote: the others first', last.ask(), 'team');
    want('demote: it comes when the others were tried', last.ask('review', [{ id: 'team', error: 'x' }, { id: 'third', error: 'x' }]), 'slow');
    want('demote: it comes when the others are at their line', rig('line', { slow: 8, team: 95, third: 96 }, { demoted }).ask(), 'slow');
    want('demote opens nothing: a full account stays out', rig('full', { slow: 95, team: 95, third: 96 }, { demoted }).ask(), 'none');
    want('demote opens nothing: a ban stays', rig('ban', { slow: 8, team: 95, third: 96 }, { demoted, veto: c => c.accounts[0] === 'slow' ? 'skipped' : null }).ask(), 'none');
    want('demote sends no long work to a nearly full account', rig('near', { slow: 8, team: 92, third: 93 }, { demoted }).ask('hand-hard'), 'slow');
  } finally { if (keep !== undefined) process.env.ELANOUS_CODEX_ACCOUNT = keep; }
  return bad.length ? { ok: false, diff: bad.join(' · ') } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A slow account holds only itself, and an account set to «demote» comes last without opening anything', run }];
