import { expect, test } from 'bun:test';
import type { GraphCapabilityProvider } from '../graph-runner/capabilities.js';
import { THINKING_LINE, cardWithRecipeResult, renderOutputCard, runOutputFirstCard } from './output-first-card.js';

const ref = { graph: 'unit', run: 'r', node: 'n' };
const still = { current: () => 'user:doc' };
const reply = (outcome: string, extra: Record<string, unknown> = {}): GraphCapabilityProvider => async () => {
  const evidence = { mode: 'dry-run', lines: ['click 1 2', 'type secret-ish'], frameHashes: ['abc'], stopReason: 'task completed', ...extra };
  return { ok: true, outcome, result: { outcome, ...evidence }, evidence };
};

test('done: one card with result, evidence and replay link · only the thinking line · tool lines hidden', async () => {
  const progress: string[] = [];
  const card = await runOutputFirstCard({ say: '제목 굵게', app: 'Pages' }, ref,
    { provider: reply('done'), focus: still, onProgress: line => progress.push(line) });
  expect(progress).toEqual([THINKING_LINE]);
  expect(card.status).toBe('done');
  expect(card.blocked).toBeUndefined();
  expect(card.evidence.frameHashes).toEqual(['abc']);
  expect(card.replay.href).toContain('run=r');
  const text = renderOutputCard(card);
  expect(text).not.toContain('click');
  expect(JSON.stringify(card)).not.toContain('click');
});

test('needs-human: the adapter stop reason becomes one human action', async () => {
  const card = await runOutputFirstCard({ say: '메일 정리', app: 'Mail' }, ref,
    { provider: reply('needs-human', { stopReason: 'guardian gateway key required', lines: [] }), focus: still });
  expect(card.status).toBe('needs-human');
  expect(card.blocked?.humanAction).toContain('eln secret');
  expect(renderOutputCard(card)).toContain(card.blocked!.humanAction);
});

test('rejected and unknown outcomes are failed cards; a throw is a failed card, never a throw', async () => {
  const rejected = await runOutputFirstCard({ say: 'x', app: 'A' }, ref, { provider: reply('rejected', { stopReason: 'weird' }), focus: still });
  expect(rejected.status).toBe('failed');
  expect(rejected.blocked?.humanAction).toBeTruthy();
  const crash = await runOutputFirstCard({ say: 'x', app: 'A' }, ref,
    { provider: async () => { throw new Error('boom'); }, focus: still });
  expect(crash.status).toBe('failed');
  expect(crash.evidence.stopReason).toBe('Freefall unavailable');
  expect(crash.blocked?.what).toBeTruthy();
});

test('a focus change turns a done run into a failed card', async () => {
  let focused = 'user:doc';
  const provider: GraphCapabilityProvider = async context => { focused = 'run:Pages'; return reply('done')(context); };
  const card = await runOutputFirstCard({ say: 'x', app: 'Pages' }, ref, { provider, focus: { current: () => focused } });
  expect(card.status).toBe('failed');
  expect(card.focus).toEqual({ before: 'user:doc', after: 'run:Pages', changed: true });
  expect(card.blocked?.humanAction).toBeTruthy();
});

test('the request opens no execution mode (dry-run until RTCU-NATIVE-SCREEN-LEDGER)', async () => {
  let seen: unknown;
  const provider: GraphCapabilityProvider = async context => { seen = context.input; return reply('done')(context); };
  await runOutputFirstCard({ say: 'x', app: 'Pages', irreversible: ['submit'] }, ref, { provider, focus: still });
  expect(seen).toEqual({ goal: 'x', target_app: 'Pages', irreversible: ['submit'] });
});

test('recipe card shows the selected layer, reason and increased screen warning', async () => {
  const card = await runOutputFirstCard({ say: 'save', app: 'Notes' }, ref, { provider: reply('done'), focus: still });
  const updated = cardWithRecipeResult(card, { outcome: 'done', reason: 'done', lines: [], modelCalls: 0, recipeSaved: false,
    screenWarning: 'This run used the screen 3 times, 2 more than last time',
    layerDecisions: [{ step: 1, phase: 'record', selected: 'dom', candidates: ['dom', 'pixel'], reason: 'First available layer' }] });
  expect(renderOutputCard(updated)).toContain('Step 1: dom — First available layer');
  expect(renderOutputCard(updated)).toContain('This run used the screen 3 times, 2 more than last time');
  expect(renderOutputCard(card)).not.toContain('more than last time');
});

test('layer counts preserve all four layers and discard malformed or unrelated evidence', async () => {
  const counts = { api: 2, dom: 3, a11y: 4, screen: 1 };
  const run = (layerCounts: unknown) => runOutputFirstCard({ say: 'save', app: 'Notes' }, ref,
    { provider: reply('done', { layerCounts }), focus: still });
  const card = await run({ ...counts, privateData: 'do not copy' });
  expect(card.evidence.layerCounts).toEqual(counts);
  expect(renderOutputCard(card)).toContain('api 2 · dom 3 · a11y 4 · screen 1');
  for (const value of [null, {}, { ...counts, api: -1 }, { ...counts, screen: 1.5 }, { ...counts, dom: '3' }]) {
    expect((await run(value)).evidence.layerCounts).toBeUndefined();
  }
});

test('unresolved instructions never invoke the provider and return one human action', async () => {
  let calls = 0;
  const provider: GraphCapabilityProvider = async context => { calls++; return reply('done')(context); };
  for (const instruction of [{ say: 'Format heading', app: '  ' }, { say: ' ', app: 'Notes' }]) {
    const card = await runOutputFirstCard(instruction, ref, { provider, focus: still });
    expect(card.status).toBe('needs-human');
    expect(card.blocked?.humanAction).toBe('Name the task and target app in one instruction.');
  }
  expect(calls).toBe(0);
});

test('non-dry-run provider mode is preserved on the card and not labeled as preview', async () => {
  const card = await runOutputFirstCard({ say: 'Save file', app: 'Notes' }, ref,
    { provider: reply('done', { mode: 'drive' }), focus: still });
  expect(card.evidence.mode).toBe('drive');
  expect(card.result).toBe('Completed 2 steps in Notes (drive).');
  expect(renderOutputCard(card)).toContain(' · drive');
  expect(renderOutputCard(card)).not.toContain(' · dry-run');
});
