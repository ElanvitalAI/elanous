// DESKTOP-SHELL-1 scene 8 — cardHitlAsk race paths on a real file card store (literal expectations).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileApprovalCardStore } from '../hitl/store.js';
import { cardHitlAsk, heldLineTitle } from './card-hitl.js';
import type { HitlRequest } from './control.js';

const request: HitlRequest = {
  principal: { id: 'mcp-stdio:t', kind: 'mcp-stdio' }, from: 'mcp-stdio:t', action: 'do',
  target: { workspace: 'S', pane: 'p1', shell: true }, text: 'rm -rf  build', reason: 'recursive delete',
};
const store = () => new FileApprovalCardStore(join(mkdtempSync(join(tmpdir(), 'card-hitl-')), 'cards'));
const openCard = async (s: FileApprovalCardStore) => {
  for (let i = 0; i < 200; i += 1) { const card = s.openByPane().get('p1'); if (card) return card; await new Promise(r => setTimeout(r, 5)); }
  throw new Error('no card');
};

describe('cardHitlAsk', () => {
  test('one card per hold; a desktop reject answers deny and closes it for later answers', async () => {
    const s = store();
    const asked = cardHitlAsk({ store: s, ttlMs: 60_000, title: heldLineTitle, pollMs: 5 })(request);
    const card = await openCard(s);
    expect(card.title).toBe('Run: rm -rf build');
    expect(s.answer({ approvalId: card.approvalId, approved: false, surface: 'desktop', by: 'desktop:t' }).accepted).toBe(true);
    expect(await asked).toBe('deny');
    expect(s.answer({ approvalId: card.approvalId, approved: true, surface: 'telegram', by: 'telegram:7' })).toMatchObject({ accepted: false, reason: 'already-answered' });
  });
  test('a confirm channel decision wins and closes the card; a channel that decided nothing keeps the card waiting', async () => {
    const s = store();
    expect(await cardHitlAsk({ store: s, ttlMs: 60_000, title: heldLineTitle, pollMs: 5, confirm: async () => 'approve' })(request)).toBe('approve');
    const closedId = [...s.openByPane().keys()];
    expect(closedId).toEqual([]);
    const s2 = store();
    const asked = cardHitlAsk({ store: s2, ttlMs: 60_000, title: heldLineTitle, pollMs: 5, confirm: async () => null })(request);
    const card = await openCard(s2);
    s2.answer({ approvalId: card.approvalId, approved: true, surface: 'desktop', by: 'desktop:t' });
    expect(await asked).toBe('approve');
  });
  test('nobody answers before expiry → timeout and the card is closed', async () => {
    const s = store();
    const answer = await cardHitlAsk({ store: s, ttlMs: 40, title: heldLineTitle, pollMs: 5 })(request);
    expect(answer).toBe('timeout');
    expect(s.openByPane().size).toBe(0);
  });
});
