import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { brainFor, type BrainCandidate } from '../brain-door/door.js';
import { foldBrainFacts } from '../brain-door/ledger.js';
import { BrainDoor } from '../brain-door/live.js';
import { brainDoorPolicyPath, parseBrainDoorPolicy } from '../brain-door/policy.js';
import { captainBrainTurn } from './captain-brain.js';
import { currentCodexAccountOverride } from '../../oauth/codex-account-override.js';

const policy = parseBrainDoorPolicy(readFileSync(brainDoorPolicyPath(), 'utf8')).policy!;
const candidates: BrainCandidate[] = [
  { id: 'claude-acp', provider: 'claude', model: 'opus', billing: 'subscription', accounts: [], signin: 'claude' },
  { id: 'terra', provider: 'codex', model: 'terra', billing: 'subscription', accounts: ['default'], signin: null },
];
const facts = { book: foldBrainFacts([]), usage: [], caps: {}, defaultCapPct: 95, pace: {} };

test('captain reports expired login and actually executes the next door choice', async () => {
  const calls: string[] = [];
  const reports: any[] = [];
  const door = {
    ask: (input: any) => brainFor({ ...input, host: 'test', nowMs: Date.now() }, facts, policy),
    report: (input: any) => { reports.push(input); },
  };
  const result = await captainBrainTurn(door as any, candidates, 'captain:test', async choice => {
    calls.push(choice.id);
    if (choice.id === 'claude-acp') throw new Error('authentication expired: please log in');
    return { text: 'fallback answer', model: choice.id };
  });
  expect(calls).toEqual(['claude-acp', 'terra']);
  expect(result.text).toBe('fallback answer');
  expect(reports.map(x => [x.candidate.id, x.result.ok])).toEqual([['claude-acp', false], ['terra', true]]);
});

test('all-out is an error and never invents a route', async () => {
  const door = { ask: (input: any) => brainFor({ ...input, host: 'test', nowMs: Date.now() }, facts, policy), report: () => {} };
  const calls: string[] = [];
  await expect(captainBrainTurn(door as any, candidates, 'captain:test', async c => { calls.push(c.id); throw new Error('not logged in'); })).rejects.toThrow('captain brain unavailable');
  expect(calls).toEqual(['claude-acp', 'terra']);
});

test('chosen codex account scopes provider creation and asynchronous streaming without leaking to other calls', async () => {
  const seen: Array<[string, string | undefined, string | undefined]> = [];
  const reports: any[] = [];
  const run = (account: string) => {
    const candidate: BrainCandidate = { id: `terra-${account}`, provider: 'codex', model: 'terra', billing: 'subscription', accounts: [account], signin: null };
    const door = { ask: (input: any) => brainFor({ ...input, host: 'test', nowMs: Date.now() }, facts, policy), report: (input: any) => { reports.push(input); } };
    return captainBrainTurn(door as any, [candidate], 'captain:test', async choice => {
      const atProvider = currentCodexAccountOverride();
      await Bun.sleep(5);
      seen.push([choice.account!, atProvider, currentCodexAccountOverride()]);
      return { text: 'ok', model: choice.model };
    });
  };
  await Promise.all([run('acct-a'), run('acct-b')]);
  expect(seen.sort()).toEqual([['acct-a', 'acct-a', 'acct-a'], ['acct-b', 'acct-b', 'acct-b']]);
  expect(reports.map(r => r.candidate.account).sort()).toEqual(['acct-a', 'acct-b']);
  expect(currentCodexAccountOverride()).toBeUndefined();
});

test('captain executes the door preference even when it differs from profile order', async () => {
  const creditFirst: BrainCandidate[] = [
    { ...candidates[0]!, billing: 'credit' },
    candidates[1]!,
  ];
  const calls: string[] = [];
  const door = { ask: (input: any) => brainFor({ ...input, host: 'test', nowMs: Date.now() }, facts, policy), report: () => {} };
  const result = await captainBrainTurn(door as any, creditFirst, 'captain:test', async choice => {
    calls.push(choice.id);
    return { text: 'answer', model: choice.id };
  });
  expect(calls).toEqual(['terra']);
  expect(result.model).toBe('terra');
});

test('captain propagates invalid door policy refusal without executing a candidate', async () => {
  const door = new BrainDoor({ ledgerPath: '/nonexistent/captain-test-ledger', now: () => Date.now(),
    buildFacts: () => { throw new Error('must not build facts'); }, gradeSteps: () => [], append: () => {} });
  door.policy = () => ({ policy: null, errors: ['test policy invalid'] });
  const calls: string[] = [];
  await expect(captainBrainTurn(door, candidates, 'captain:test', async choice => {
    calls.push(choice.id);
    return { text: 'should not run', model: choice.id };
  })).rejects.toThrow('brain-door.yaml invalid: test policy invalid');
  expect(calls).toEqual([]);
});
