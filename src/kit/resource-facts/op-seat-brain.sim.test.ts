// OP-SEAT-BRAIN-CHAIN (대표 12-19 06:5x «eln OP 두뇌 = claude opus(effort medium) 주축 → 구독 여유가 빠지면 agy neon → codex sol» ⊕ 12-13·12-18
// «운영 값은 원장 · PR 없이»). SimKit scenes over the SHIPPED pack (graphs/policies/llm · roles.yaml tiers.top) and a real ledger in a
// scratch state root, read through the live entry (readLlmPackRaw → withOpsValues) and the chain every consumer walks (useSteps ·
// walkUse — `eln llm policy show` / lint). Only the subscription floor is synthetic (the boundary: which payer is spent). The seat's
// automatic switch along this chain is the EDGE cell OP-SEAT-BRAIN-AUTO-SWITCH. Drop the overlay wiring and the ledger scenes go RED.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { llmPackDir, readLlmPackRaw } from './llm-pack.js';
import { opSeatBrainPick, useSteps, walkUse } from './llm-pack-lint.js';
import { opSeatUsage } from '../../seat/op-seat-brain.js';
import { readSeatModelView, writeSeatModelDesired } from '../../seat/seat-model-desired.js';
import { llmUsageCachePath, LLM_USAGE_STALE_MS, writeLlmUsageSnapshot } from '../../statusline/sources/llm-usage.js';
import { _resetSeatModelConvergeForTest, convergeSeatModelForSession, holdLaunchModel } from '../../tui-client/seat-model-converge.js';
import { clearSessionProvider, getSessionProvider } from '../../tui-client/session-provider.js';
import { lintRoles } from './llm-roles.js';
import { resetOpsValuesMemo, setOpsValue, unsetOpsValue } from '../ops-values/live.js';

const ORDER = 'llm/roles.yaml#tiers.top.subscription.order';
let root: string;
const prev = process.env.ELANOUS_STATE_DIR;
const prevPack = process.env.LLM_POLICY_PACK_DIR;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'op-seat-brain-')); process.env.ELANOUS_STATE_DIR = root; resetOpsValuesMemo(); });
afterEach(() => {
  clearSessionProvider(root);
  _resetSeatModelConvergeForTest();
  rmSync(root, { recursive: true, force: true });
  if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
  if (prevPack === undefined) delete process.env.LLM_POLICY_PACK_DIR; else process.env.LLM_POLICY_PACK_DIR = prevPack;
  resetOpsValuesMemo();
});

const pack = () => { const r = readLlmPackRaw(); if (!r.raw) throw new Error(r.errors.join(' · ')); return r.raw; };
const chain = () => useSteps(pack(), 'op-seat').map(s => `${s.id}@${s.payer}${s.credits ? '$' : ''}`);
/** spent = the payers whose subscription window is at the floor (the boundary) · creditsOut = payers with no credits left. */
const walk = (spent: string[], creditsOut: string[] = []) =>
  walkUse(pack(), 'op-seat', s => (s.credits ? creditsOut.includes(s.payer) : spent.includes(s.payer)) ? 'spent' : null);

test('scene: the shipped chain = claude opus (ACP) → agy neon → codex sol → sol on codex credits', () => {
  expect(chain()).toEqual(['claude-acp@claude', 'agy-neon@agy:gemini', 'sol@openai-codex', 'sol-credits@openai-codex$']);
});

test('mutation: a strict greater-than floor keeps the step that sits exactly on the floor (RED)', () => {
  const raw = pack();
  const top = (raw.roles as { tiers: { top: { pace_out_at: number } } }).tiers.top;
  const saved = top.pace_out_at;
  top.pace_out_at = 0.95;
  const strict = (spent: boolean) => walkUse(raw, 'op-seat', s => {
    if (s.credits || s.payer !== 'claude') return null;
    const u = spent ? 0.95 : 0.94;
    return u > top.pace_out_at ? 'spent' : null;
  });
  expect(strict(true).picked?.id).toBe('claude-acp');
  const real = opSeatBrainPick(raw, { used: { claude: 0.95 } });
  expect(real.picked?.id).not.toBe('claude-acp');
  top.pace_out_at = saved;
});

test('scene: claude has room → claude opus · claude at the floor → neon · both → sol', () => {
  expect(walk([]).picked?.id).toBe('claude-acp');
  expect(walk(['claude']).picked?.id).toBe('agy-neon');
  expect(walk(['claude', 'agy:gemini']).picked?.id).toBe('sol');
});

test('scene: every subscription spent → sol on credits · credits out too → seat-default (the seat keeps its model)', () => {
  expect(walk(['claude', 'agy:gemini', 'openai-codex']).picked?.id).toBe('sol-credits');
  const all = walk(['claude', 'agy:gemini', 'openai-codex'], ['openai-codex']);
  expect(all.picked).toBeNull();
  expect(all.exhausted).toBe('seat-default');
});

test('scene: a ledger write reorders the seat brain with no PR · unset = back to the YAML default', async () => {
  expect((await setOpsValue({ key: ORDER, value: 'agy-neon,claude-acp,sol', by: 'OP', why: 'scene: neon first' }, { stateRoot: root })).ok).toBe(true);
  expect(chain()).toEqual(['agy-neon@agy:gemini', 'claude-acp@claude', 'sol@openai-codex', 'sol-credits@openai-codex$']);
  expect(walk(['agy:gemini']).picked?.id).toBe('claude-acp');
  expect((await unsetOpsValue(ORDER, 'OP', 'scene: back', { stateRoot: root })).ok).toBe(true);
  expect(chain()[0]).toBe('claude-acp@claude');
});

test('scene: a ledger order that leaves members out keeps them out (only the credit twin of a member still in it)', async () => {
  expect((await setOpsValue({ key: ORDER, value: 'sol', by: 'OP', why: 'scene: sol only' }, { stateRoot: root })).ok).toBe(true);
  expect(chain()).toEqual(['sol@openai-codex', 'sol-credits@openai-codex$']);
  expect((await setOpsValue({ key: ORDER, value: 'claude-acp', by: 'OP', why: 'scene: claude only' }, { stateRoot: root })).ok).toBe(true);
  expect(chain()).toEqual(['claude-acp@claude']);
  expect(walk(['claude']).exhausted).toBe('seat-default');
});

test('scene: the door refuses a member outside the subscription range · a repeat · an empty order (value unchanged)', async () => {
  for (const v of ['or-glm,sol', 'sol,sol', '[]', 'sol-credits']) {
    expect((await setOpsValue({ key: ORDER, value: v, by: 'OP', why: 'scene: refuse' }, { stateRoot: root })).ok).toBe(false);
  }
  expect(chain()[0]).toBe('claude-acp@claude');
});

test('shipped pack: the op-seat tier lints clean (subscriptions only in the subscription column)', () => {
  expect(lintRoles(pack() as Parameters<typeof lintRoles>[0]).filter(e => /op-seat|OP\b/.test(e))).toEqual([]);
});

test('credit eligibility is independent of the spent subscription and exhaustion preserves seat-default', () => {
  const used = { claude: 1, 'agy:gemini': 1, 'openai-codex': 1 };
  expect(opSeatBrainPick(pack(), { used }).picked?.id).toBe('sol-credits');
  expect(opSeatBrainPick(pack(), { used, creditsOut: ['openai-codex'] })).toMatchObject({ picked: null, exhausted: 'seat-default' });
});

test('only live windows count, and Codex rotation uses the best account after folding weekly limits', () => {
  const now = Date.now();
  const snapshot = { ts: now, accounts: [
    { provider: 'claude', account: 'default', status: 'ok', usedPercent: 100, resetsAt: now },
    { provider: 'agy', account: 'Gemini Models', status: 'error', usedPercent: 99 },
    { provider: 'codex', account: 'a', status: 'ok', usedPercent: 100 },
    { provider: 'codex', account: 'b', status: 'ok', usedPercent: 10,
      quotaObservations: [{ account: 'b', pool: null, window: 'weekly', status: 'ok', remainingPercent: 40 }] },
  ] } as const;
  expect(opSeatUsage(pack(), snapshot, now)).toEqual({ 'openai-codex': 0.6 });
  expect(opSeatUsage(pack(), snapshot, now + LLM_USAGE_STALE_MS + 1)).toEqual({});
});

const deps = () => ({ seat: 'OP', stateRoot: root, instanceRoot: root, current: () => ({}), preflight: async () => null });
function sample(usedPercent: number) {
  writeLlmUsageSnapshot(llmUsageCachePath(root), { ts: Date.now(), accounts: [
    { provider: 'claude', account: 'default', status: 'ok', usedPercent },
  ] });
}

test('ledger floor changes a live selection, host refusal retains the session and retries the same revision', async () => {
  sample(80);
  expect((await convergeSeatModelForSession(root, deps())).kind).toBe('applied');
  const key = 'llm/roles.yaml#tiers.top.pace_out_at';
  expect((await setOpsValue({ key, value: '0.8', by: 'OP', why: 'floor test' }, { stateRoot: root })).ok).toBe(true);
  expect(await convergeSeatModelForSession(root, { ...deps(), preflight: async () => 'signed out' })).toMatchObject({ kind: 'refused', revision: 2 });
  expect(getSessionProvider(root)?.model).toBe('claude:opus');
  expect(await convergeSeatModelForSession(root, deps())).toMatchObject({ kind: 'applied', revision: 2 });
  expect(getSessionProvider(root)).toMatchObject({ model: 'agy:gemini-4-neon-medium', reasoningLevel: 'medium' });
  expect((await unsetOpsValue(key, 'OP', 'back', { stateRoot: root })).ok).toBe(true);
  expect(await convergeSeatModelForSession(root, deps())).toMatchObject({ kind: 'applied', revision: 3 });
  expect(getSessionProvider(root)?.model).toBe('claude:opus');
});

test('no sample, other seats and explicit launch do not create OP desired. A manual OP choice holds while usable', async () => {
  expect((await convergeSeatModelForSession(root, deps())).kind).toBe('none');
  sample(10);
  expect((await convergeSeatModelForSession(root, { ...deps(), seat: 'TC' })).kind).toBe('none');
  holdLaunchModel(root, deps());
  expect((await convergeSeatModelForSession(root, deps())).kind).toBe('none');
  expect(readSeatModelView(root, 'OP').desired).toBeUndefined();
  expect(writeSeatModelDesired({ stateRoot: root, seat: 'OP', model: 'sol', by: 'KING' }).ok).toBe(true);
  expect(await convergeSeatModelForSession(root, deps())).toMatchObject({ kind: 'applied', revision: 1 });
  expect(getSessionProvider(root)).toEqual({ provider: 'openai-codex', model: 'gpt-6.1-sol' });
  writeLlmUsageSnapshot(llmUsageCachePath(root), { ts: Date.now(), accounts: [
    { provider: 'claude', account: 'default', status: 'ok', usedPercent: 10 },
    { provider: 'codex', account: 'default', status: 'ok', usedPercent: 95 },
  ] });
  expect(await convergeSeatModelForSession(root, deps())).toMatchObject({ kind: 'applied', revision: 2 });
  expect(getSessionProvider(root)?.model).toBe('claude:opus');
});

test('an effort-only policy update reaches the same model and invalidates the child choice', async () => {
  const dir = join(root, 'llm');
  cpSync(llmPackDir(), dir, { recursive: true });
  process.env.LLM_POLICY_PACK_DIR = dir;
  sample(10);
  await convergeSeatModelForSession(root, deps());
  const { sessionProviderChildEnv } = await import('../../tui-client/session-provider.js');
  const before = sessionProviderChildEnv(getSessionProvider(root));
  const roles = join(dir, 'roles.yaml');
  writeFileSync(roles, readFileSync(roles, 'utf8').replace('    effort: medium', '    effort: high'));
  expect(await convergeSeatModelForSession(root, deps())).toMatchObject({ kind: 'applied', revision: 2 });
  const after = sessionProviderChildEnv(getSessionProvider(root));
  expect(after.key).not.toBe(before.key);
  expect(after.env).toMatchObject({ ELANOUS_LLM_MODEL: 'claude:opus', ELANOUS_ESCALATE_EFFORT: 'high' });
});

test('an OP manual write during host preflight supersedes the pending automatic choice', async () => {
  sample(10);
  const result = await convergeSeatModelForSession(root, { ...deps(), preflight: async () => {
    writeSeatModelDesired({ stateRoot: root, seat: 'OP', model: 'terra', by: 'KING' });
    return null;
  } });
  expect(result.kind).toBe('none');
  expect(getSessionProvider(root)).toBeUndefined();
  expect(await convergeSeatModelForSession(root, deps())).toMatchObject({ kind: 'applied', revision: 2 });
  expect(getSessionProvider(root)?.model).toBe('gpt-6.1-terra');
});

test('OP convergence follows the isolated seat order and expires its floor on the seat clock', async () => {
  const stateRoot = join(root, 'seat');
  const [first, second, third] = useSteps(pack(), 'op-seat');
  const ts = Date.now();
  const untilMs = ts + 60_000;
  for (const entry of [
    { key: ORDER, value: [third!.id, second!.id, first!.id].join(',') },
    { key: 'llm/roles.yaml#tiers.top.pace_out_at', value: '0.8', untilMs },
  ]) {
    expect((await setOpsValue({ ...entry, by: 'OP', why: 'seat policy' }, { stateRoot, now: new Date(ts) })).ok).toBe(true);
  }
  expect(useSteps(pack(), 'op-seat')[0]?.id).toBe(first!.id);
  for (const [time, expected] of [[ts, second!], [untilMs, third!]] as const) {
    writeLlmUsageSnapshot(llmUsageCachePath(stateRoot), { ts: time, accounts: [
      { provider: 'codex', account: 'fixture', status: 'ok', usedPercent: 80 },
    ] });
    const result = await convergeSeatModelForSession(root, { ...deps(), stateRoot, instanceRoot: stateRoot, now: () => new Date(time) });
    expect(result.kind).toBe('applied');
    expect(readSeatModelView(stateRoot, 'OP').desired?.reason).toContain(' ' + expected.id + ' ');
  }
});

test('OP convergence applies unequal agy stops to their own windows', async () => {
  const dir = join(root, 'llm');
  cpSync(llmPackDir(), dir, { recursive: true });
  process.env.LLM_POLICY_PACK_DIR = dir;
  const accounts = join(dir, 'accounts.yaml');
  writeFileSync(accounts, readFileSync(accounts, 'utf8').replaceAll('five_hour: { stop_at: 0.95 }, weekly: { stop_at: 0.95 }',
    'five_hour: { stop_at: 0.7 }, weekly: { stop_at: 0.9 }'));
  const [, agy, fallback] = useSteps(pack(), 'op-seat');
  const pool = agy!.payer.slice('agy:'.length) + ' Models';
  for (const [five, week, expected] of [[20, 80, agy!], [70, 20, fallback!], [20, 89, agy!], [20, 90, fallback!]] as const) {
    writeLlmUsageSnapshot(llmUsageCachePath(root), { ts: Date.now(), accounts: [
      { provider: 'claude', account: 'fixture', status: 'ok', usedPercent: 100 },
      { provider: 'agy', account: pool, status: 'ok', usedPercent: five, quotaObservations: [
        { account: 'fixture', pool, window: 'five_hour', status: 'ok', remainingPercent: 100 - five },
        { account: 'fixture', pool, window: 'week', status: 'ok', remainingPercent: 100 - week },
      ] },
    ] });
    expect((await convergeSeatModelForSession(root, deps())).kind).toBe('applied');
    expect(readSeatModelView(root, 'OP').desired?.reason).toContain(' ' + expected.id + ' ');
  }
});
