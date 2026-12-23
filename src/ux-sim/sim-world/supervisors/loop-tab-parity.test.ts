// LOOP-TAB-PARITY step 2 sim scenes under bun test (seeds 1–5 · legacy and graph engine labels) — the pack
// rows in sim-world-supervisors.yaml run the same module through `eln sim world run supervisors`.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './loop-tab-parity.js';
import { liveOwnInboxPass, ownInboxAgent } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { ackCursor, busAck, busPost, readAcks, readBus } from '../../../op-context-bus/bus.js';

setDefaultTimeout(240_000);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('the scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['SUP-LOOP-TAB-PARITY', 'SUP-LOOP-INBOX-FOLD']);
});

for (const scene of simWorldScenarios) {
  test(`${scene.id} · seeds 1–5 × legacy/graph green`, async () => {
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-ltp-${scene.id}-`)); dirs.push(universeRoot);
      const ctx = { world: 'supervisors', scenarioId: scene.id, seed, engine, universeRoot, recorder: { event: () => {} },
        random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const r = await scene.run(ctx);
      out.push(`${engine}:${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
    }
    expect(out).toEqual(['legacy', 'graph'].flatMap(e => [1, 2, 3, 4, 5].map(s => `${e}:${s}:ok`)));
  });
}

// LEAD-CONSOLIDATE-9: the installed judge-butler roster survives the public owner rename.
test('the live old-name reader answers current and forwarded mail exactly once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-renamed-reader-')); dirs.push(root);
  const store = new MsgStore(join(root, 'messages.db'));
  try {
    const current = store.post({ from: 'TC', to: 'REVIEW-LOOP', kind: 'question', body: 'Current owner question' }, { dedupe: false }).id;
    const forwarded = store.post({ from: 'BRD', to: 'JUDGE-BUTLER', kind: 'question', body: 'Old name question' }, { dedupe: false }).id;
    const heard: number[] = [];
    const options: Parameters<typeof liveOwnInboxPass>[1] = {
      stateRoot: root, now: new Date(), fallback: { address: 'JUDGE-BUTLER', l0: 'OP' }, acts: false,
      openStore: () => ({ store, close: () => {} }),
      voice: async m => { heard.push(Number(m.id)); return { reply: '확인했습니다', refs: [`msg:${m.id}`], folded: false }; },
    };
    expect(store.getMessage(forwarded)?.to).toBe('REVIEW-LOOP');
    const result = await liveOwnInboxPass('judge-butler', options);
    expect(result?.answered).toBe(2);
    expect(heard.sort((a, b) => a - b)).toEqual([current, forwarded]);
    expect(ownInboxAgent('judge-butler', options.fallback).address).toBe('REVIEW-LOOP');
    expect(ownInboxAgent('judge-butler', options.fallback).aliases).toContain('JUDGE-BUTLER');
    for (const id of [current, forwarded]) {
      const replies = store.listReplies(id);
      expect(replies).toHaveLength(1);
      expect(replies[0]?.from).toBe('REVIEW-LOOP');
      expect(store.explicitAck('REVIEW-LOOP', id)).toBe('acked');
    }
    expect((await liveOwnInboxPass('judge-butler', options))?.answered).toBe(0);
  } finally { store.close(); }
});

test('the live old-name reader delivers old-name bus items to voice, preserves cursors across restart, and acks both seats', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-renamed-bus-')); dirs.push(root);
  const store = new MsgStore(join(root, 'messages.db'));
  try {
    const prior = busPost(root, { type: 'handoff', from: 'OP', refs: ['seat:JUDGE-BUTLER'], body: 'Already acked before rename' }, { space: 'HQ' });
    if (prior.kind !== 'posted') throw new Error('expected posted prior');
    busAck(root, prior.entry.id, 'JUDGE-BUTLER', { space: 'HQ' });

    const oldRef = busPost(root, { type: 'handoff', from: 'OP', refs: ['seat:JUDGE-BUTLER'], body: 'Old roster ref handoff' }, { space: 'HQ' });
    const oldOwner = busPost(root, { type: 'commitment', from: 'TC', owner: 'JUDGE-BUTLER', doneWhen: 'green', body: 'Old roster owner commitment' }, { space: 'HQ' });
    const newRef = busPost(root, { type: 'decision', from: 'OP', refs: ['seat:REVIEW-LOOP'], body: 'New owner decision' }, { space: 'HQ' });
    if (oldRef.kind !== 'posted' || oldOwner.kind !== 'posted' || newRef.kind !== 'posted') throw new Error('expected posted items');

    let failVoice = true;
    const busTurns: Array<{ channel: string; body: string }> = [];
    const options: Parameters<typeof liveOwnInboxPass>[1] = {
      stateRoot: root, now: new Date(), fallback: { address: 'JUDGE-BUTLER', l0: 'OP' }, acts: false,
      openStore: () => ({ store, close: () => {} }),
      voice: async m => {
        if (failVoice) throw new Error('voice unavailable');
        busTurns.push({ channel: m.channel, body: m.body });
        return { reply: '반영함', refs: m.refs ?? [], folded: false, model: 'sim/brain-1' };
      },
    };

    // Pass 1: voice fails mid-flight -> held, cursor does not advance past oldRef
    const held = await liveOwnInboxPass('judge-butler', options);
    expect(held?.receptor?.via).toBe('held');
    expect(held?.receptor?.why).toBe('voice-error');
    expect(ackCursor(readAcks(root, 'HQ'), 'JUDGE-BUTLER')).toBe(prior.entry.id);
    expect(ackCursor(readAcks(root, 'HQ'), 'REVIEW-LOOP')).toBeNull();

    // Pass 2: restart in same folder -> voice receives oldRef, oldOwner, newRef (never prior), both cursors ack
    failVoice = false;
    const delivered = await liveOwnInboxPass('judge-butler', options);
    expect(delivered?.receptor?.via).toBe('turn');
    expect(delivered?.busAcked).toContain('HQ');
    expect(busTurns).toHaveLength(1);
    expect(busTurns[0]?.channel).toBe('bus');
    expect(busTurns[0]?.body).not.toContain(prior.entry.id);
    expect(busTurns[0]?.body).toContain(oldRef.entry.id);
    expect(busTurns[0]?.body).toContain(oldOwner.entry.id);
    expect(busTurns[0]?.body).toContain(newRef.entry.id);
    expect(ackCursor(readAcks(root, 'HQ'), 'REVIEW-LOOP')).toBe(newRef.entry.id);
    expect(ackCursor(readAcks(root, 'HQ'), 'JUDGE-BUTLER')).toBe(newRef.entry.id);
    const l0 = ownInboxAgent('judge-butler', options.fallback).l0;
    expect(readBus(root, l0).some(i => i.type === 'status' && i.from === 'REVIEW-LOOP' && i.refs.includes(`bus:${oldRef.entry.id}`))).toBe(true);

    // Pass 3: run again in same folder -> quiet, no duplicate delivery
    const quiet = await liveOwnInboxPass('judge-butler', options);
    expect(quiet?.receptor).toBeUndefined();
    expect(busTurns).toHaveLength(1);

    // Pass 4: old-name bus item rides a pending mail turn via seatBusDigests
    const mailBus = busPost(root, { type: 'handoff', from: 'OP', refs: ['seat:JUDGE-BUTLER'], body: 'Old name rides mail digest' }, { space: 'HQ' });
    if (mailBus.kind !== 'posted') throw new Error('expected posted mailBus');
    store.post({ from: 'TC', to: 'REVIEW-LOOP', kind: 'question', body: 'Need bus digest with mail' }, { dedupe: false });
    const withMail = await liveOwnInboxPass('judge-butler', options);
    expect(withMail?.answered).toBe(1);
    expect(withMail?.receptor?.via).toBe('mail');
    expect(busTurns).toHaveLength(2);
    expect(busTurns[1]?.channel).toBe('mail');
    expect(busTurns[1]?.body).toContain(mailBus.entry.id);
    expect(ackCursor(readAcks(root, 'HQ'), 'REVIEW-LOOP')).toBe(mailBus.entry.id);
    expect(ackCursor(readAcks(root, 'HQ'), 'JUDGE-BUTLER')).toBe(mailBus.entry.id);
  } finally { store.close(); }
});
