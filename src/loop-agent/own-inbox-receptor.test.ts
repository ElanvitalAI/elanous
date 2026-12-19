// ELAN-CONTEXT-RECEPTOR — the scene under bun test (seeds 1–3) ⊕ the pure pieces (receptorItems · postedReplyId).
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/ELAN-CONTEXT-RECEPTOR.js';
import { addressedUnseen, receiveContext, receptorAckTo, type ReceptorItem } from './own-inbox-pass.js';
import { busPost } from '../op-context-bus/bus.js';
import { postedReplyId } from './own-inbox.js';

setDefaultTimeout(120_000);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('addressedUnseen: every addressed item past the cursor written by others (own echo · status · unaddressed excluded)', () => {
  const root = mkdtempSync(join(tmpdir(), 'rx-unseen-')); dirs.push(root);
  const ids: string[] = [];
  for (let k = 0; k < 7; k++) { const p = busPost(root, { type: 'handoff', from: 'OP', refs: ['seat:DSP'], body: `c${k}` }, { space: 'HQ' }); if (p.kind === 'posted') ids.push(p.entry.id); }
  busPost(root, { type: 'commitment', from: 'DSP', owner: 'DSP', doneWhen: 'x', body: 'own' }, { space: 'HQ' });
  busPost(root, { type: 'status', from: 'OP', refs: ['seat:DSP'], body: 'status is not a todo' }, { space: 'HQ' });
  busPost(root, { type: 'handoff', from: 'OP', refs: ['seat:TC'], body: 'not mine' }, { space: 'HQ' });
  const last = busPost(root, { type: 'decision', from: 'TC', refs: ['seat:DSP'], body: 'mine too' }, { space: 'HQ' });
  const ackTo = last.kind === 'posted' ? last.entry.id : null;
  const got = addressedUnseen(root, 'dsp', { text: 'x', blocks: [{ space: 'HQ', view: 'addressed', ackTo, text: 'x' }] });
  expect(got.items.map(i => i.id)).toEqual([...ids, ackTo!]);
  expect(got.failed).toEqual([]);
  expect(got.fresh.get('HQ')!.length).toBe(11);
});

test('receptorAckTo: stops before the first undelivered addressed item · an unreadable space does not move', () => {
  const bus = { text: null, blocks: [{ space: 'HQ', view: 'addressed' as const, ackTo: 'b-5', text: null }, { space: 'TC', view: 'addressed' as const, ackTo: 'b-9', text: null }] };
  const read = { items: [{ id: 'b-2', type: 'handoff', from: 'OP', body: '', space: 'HQ' }, { id: 'b-4', type: 'handoff', from: 'OP', body: '', space: 'HQ' }],
    fresh: new Map([['HQ', ['b-1', 'b-2', 'b-3', 'b-4', 'b-5']]]), failed: ['TC'] };
  expect(receptorAckTo(bus, read, ['b-2'])).toEqual([{ space: 'HQ', ackTo: 'b-3' }, { space: 'TC', ackTo: null }]);
  expect(receptorAckTo(bus, read, ['b-2', 'b-4'])).toEqual([{ space: 'HQ', ackTo: 'b-5' }, { space: 'TC', ackTo: null }]);
  expect(receptorAckTo(bus, read, [])).toEqual([{ space: 'HQ', ackTo: 'b-1' }, { space: 'TC', ackTo: null }]);
});

test('postedReplyId: a consumed reply (no row) is null, never undefined', () => {
  expect(postedReplyId({ id: 435367 })).toBe(435367);
  expect(postedReplyId({ consumed: 'reply-loop', originalId: 1 })).toBeNull();
  expect(postedReplyId({ id: 0 })).toBeNull();
});

test('receiveContext: answer-only / out of time hold · folded · unconfirmed · mail', async () => {
  const items: ReceptorItem[] = [{ id: 'b-00mxtinu9c-c7c6d9', type: 'handoff', from: 'OP', body: 'x', space: 'HQ' }];
  const bus = { text: '- b-00mxtinu9c-c7c6d9 handoff OP: x [seat:DSP]', blocks: [] };
  const base = { address: 'DSP', l0: 'TC', now: new Date(), bus: () => 'b-1', voice: async () => ({ reply: 'r', refs: [], folded: true }) };
  const inbox = { read: 0, answered: 0, seen: 0, bus: [], failed: [] };
  expect((await receiveContext({ ...base, answerOnly: true }, bus, items, inbox)).via).toBe('held');
  expect((await receiveContext(base, bus, items, { ...inbox, deferred: true })).via).toBe('held');
  expect((await receiveContext(base, bus, items, inbox)).via).toBe('folded');
  expect((await receiveContext(base, bus, items, { ...inbox, contextRode: 1 })).via).toBe('mail');
  // the «묶음» lane answers folded:false with model null — no brain thought → folded, never «turn»
  expect((await receiveContext({ ...base, voice: async () => ({ reply: 'r', refs: [], folded: false, model: null }) }, bus, items, inbox)).via).toBe('folded');
  // no model named → unconfirmed (no status claimed)
  let wrote = 0;
  const r = await receiveContext({ ...base, bus: () => { wrote++; return 'b-1'; }, voice: async () => ({ reply: 'r', refs: [], folded: false }) }, bus, items, inbox);
  expect([r.via, wrote]).toEqual(['unconfirmed', 0]);
  // a mail turn saw only the text's items — an item outside the text still takes the receptor turn
  const extra: ReceptorItem[] = [...items, { id: 'b-00mxtinva7-01adb5', type: 'handoff', from: 'OP', body: 'y', space: 'HQ' }];
  const r2 = await receiveContext({ ...base, voice: async () => ({ reply: 'r', refs: [], folded: false, model: 'm' }) }, bus, extra, { ...inbox, contextRode: 1 });
  expect([r2.via, r2.delivered]).toEqual(['turn', ['b-00mxtinu9c-c7c6d9', 'b-00mxtinva7-01adb5']]);
  // held delivers nothing (the cursor may not pass any addressed item)
  expect((await receiveContext({ ...base, answerOnly: true }, bus, items, inbox)).delivered).toEqual([]);
});

test('ELAN-CONTEXT-RECEPTOR scene · seeds 1–3 green', async () => {
  const scene = simWorldScenarios[0]!;
  const out: string[] = [];
  for (const seed of [1, 2, 3]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-ecr-')); dirs.push(universeRoot);
    const ctx = { world: 'supervisors', scenarioId: scene.id, seed, engine: 'legacy', universeRoot, recorder: { event: () => {} },
      random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const r = await scene.run(ctx);
    out.push(`${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
  }
  expect(out).toEqual(['1:ok', '2:ok', '3:ok']);
});
