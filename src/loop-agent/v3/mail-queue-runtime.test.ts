import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { emptyAgentState } from '../memory.js';
import { withPolicies } from '../policy-context.js';
import type { BodyCtx } from '../runtime.js';
import { buildFederationLadder } from '../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../msg/msg-store.js';
import { createMailQueueBody, liveMailQueueDeps } from './mail-queue-kind.js';

const scan = new Bun.Transpiler({ loader: 'ts' });
const loadEdges = (path: string) => scan.scanImports(readFileSync(new URL(path, import.meta.url), 'utf8'));

test('the queue defers tick helpers and arrival policy does not load the executor', () => {
  const queue = loadEdges('./mail-queue-kind.ts');
  for (const path of ['../../kit/decision-routing/mail-delegate.js', '../../kit/loop-threads/index.js']) {
    expect(queue.some(edge => edge.path === path)).toBe(false);
  }
  expect(queue.filter(edge => edge.kind === 'require-call' || edge.kind === 'dynamic-import')).toEqual([]);
  const arrival = loadEdges('../../kit/mail-route/steward-mail.ts');
  expect(arrival.some(edge => edge.path.endsWith('/mail-queue-kind.js'))).toBe(false);
});

test('delegates an aged request and reports sustained backlog through the real queue', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'mail-queue-runtime-'));
  const storePath = join(stateRoot, 'messages.db');
  const sentAt = new Date('2026-01-01T00:00:00Z');
  const store = new MsgStore(storePath, { now: () => sentAt });
  try {
    const card = loadCard('steward-mail');
    const env = { stateRoot, card };
    const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['DSP', 'SIM-SENDER'] }] });
    const live = liveMailQueueDeps(env, { storePath, ladder });
    const body = createMailQueueBody(env, {
      ...live,
      stewardTick: async () => null,
      jev: async () => ({ word: 'decision', p: 0.9 }),
      calibration: () => null,
    });
    const request = store.post({
      from: 'SIM-SENDER', to: 'OP', kind: 'request', intent: 'decision',
      body: 'Assign this synthetic request', refs: ['decision-kind:hand-assign'],
    }, { dedupe: false });
    const ctx: BodyCtx = {
      now: new Date('2026-01-01T01:00:00Z'), card, state: emptyAgentState(), recall: null, level: 'live',
    };
    await withPolicies(card.policies, async () => {
      expect((await body.observe(ctx)).incidents).toBeUndefined();
      expect((await body.observe(ctx)).incidents).toBeUndefined();
      const obs = await body.observe(ctx);
      expect(obs.incidents).toContainEqual(expect.objectContaining({
        key: 'loop-thread-backlog:steward-mail:delegate', owner: 'RUN-DOCTOR',
      }));
      expect(body.plan(obs, ctx)).toContainEqual(expect.objectContaining({ action: 'delegate', target: 'DSP' }));
      expect((await body.actions.delegate!.run('DSP', { ...ctx, obs, by: 'COS' })).ok).toBe(true);
      expect(store.list('DSP', 0, 10)).toContainEqual(expect.objectContaining({
        refs: ['steward-mail:delegate', 'delegated-from:OP', 'decision-kind:hand-assign', `msg:${request.id}`],
      }));
      expect(store.list('OP', 0, 10).some(mail => mail.id === request.id)).toBe(false);
    });
  } finally {
    store.close();
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test('unreadable unanswered-request source is reported instead of an empty queue', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'mail-queue-unanswered-'));
  try {
    const card = loadCard('steward-mail');
    const live = liveMailQueueDeps({ stateRoot, card }, { storePath: join(stateRoot, 'missing.db') });
    const body = createMailQueueBody({ stateRoot, card }, { ...live, queue: () => [], depth: () => 0,
      stewardTick: async () => 'sim', unanswered: () => null });
    const ctx: BodyCtx = { now: new Date('2026-01-01T01:00:00Z'), card, state: emptyAgentState(), recall: null, level: 'live' };
    await withPolicies(card.policies, async () => {
      const obs = await body.observe(ctx);
      expect(obs.unreadable).toContain('Unanswered requests could not be read');
    });
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('delegation includes every request for the owner to answer', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'mail-queue-many-'));
  const storePath = join(stateRoot, 'messages.db');
  const store = new MsgStore(storePath, { now: () => new Date('2026-01-01T00:00:00Z') });
  try {
    const card = loadCard('steward-mail');
    const env = { stateRoot, card };
    const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['DSP', 'SIM-SENDER'] }] });
    const live = liveMailQueueDeps(env, { storePath, ladder });
    const body = createMailQueueBody(env, { ...live, stewardTick: async () => null,
      jev: async () => ({ word: 'decision', p: 0.9 }), calibration: () => null });
    for (let i = 0; i < 7; i++) store.post({ from: 'SIM-SENDER', to: 'OP', kind: 'request', intent: 'decision',
      body: `Distinct request ${i}`, refs: ['decision-kind:hand-assign'] }, { dedupe: false });
    const ctx: BodyCtx = { now: new Date('2026-01-01T01:00:00Z'), card, state: emptyAgentState(), recall: null, level: 'live' };
    await withPolicies(card.policies, async () => {
      const obs = await body.observe(ctx);
      expect((await body.actions.delegate!.run('DSP', { ...ctx, obs, by: 'COS' })).ok).toBe(true);
      const mail = store.list('DSP', 0, 10)[0];
      expect(mail).toBeDefined();
      for (let i = 0; i < 7; i++) expect(mail!.body).toContain(`Distinct request ${i}`);
    });
  } finally { store.close(); rmSync(stateRoot, { recursive: true, force: true }); }
});
