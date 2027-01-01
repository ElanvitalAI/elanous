import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideThroughput, executeThroughput, type ThroughputSnapshot, type TpOpenPr } from './throughput-controller.js';
import { liveThroughputActuators } from './throughput-controller-live.js';
import { defaultMsgStorePath } from '../msg/msg-path.js';
import { openMsgStore } from '../msg/msg-store.js';

const FILE = 'src/els/attach-app.ts';
const NOW = '2026-11-26T14:30:00.000Z';
const prs: TpOpenPr[] = [
  { pr: 40280, head: 'a'.repeat(40), headRefName: 'OP/hot-lane', author: 'github-login', files: [FILE], draft: false },
  { pr: 40281, head: 'b'.repeat(40), headRefName: 'unknown/hot-lane', author: 'github-login', boardOwner: 'HAND-05', files: [FILE], draft: false },
  { pr: 40282, head: 'c'.repeat(40), headRefName: 'unknown/no-owner', author: 'github-login', files: [FILE], draft: false },
  { pr: 40283, head: 'd'.repeat(40), headRefName: 'unknown/explicit-writer', body: '작성: TC', author: 'unregistered-login', files: [FILE], draft: false },
];
const world: ThroughputSnapshot = {
  now: NOW, version: '0.4.10', throughputCards: 100,
  targets: { landsPerH: 10, greensPerH: 10 },
  landsLastHour: 3, graphLandsLastHour: 1, greensLastHour: 10, judgeReady: [], landsWithoutCell: 0,
  land: { readyToLand: 2, slots: 2, mode: 'live', lastTickAgeMin: 5, avgTickMin: 6 },
  churn: prs.flatMap(p => [0, 1].map(() => ({ pr: p.pr, cls: 'merge-conflict', at: NOW, files: [FILE] }))),
  openPrs: prs, awaitingPregate: [], receipts: [], pregateHosts: ['minim5'],
  hands: { free: [], holdingIdle: [], working: 12 }, frozen: [], readyCells: 30,
};

describe('hot lane request through the shipped throughput entry point', () => {
  test('OP branch, board owner, OP fallback and named writer deliver only to seats', async () => {
    const verdict = decideThroughput(world);
    expect(verdict.binding.kind).toBe('hot-file-churn');
    const actions = prs.map(p => verdict.lever.actions.find(a => a.key.startsWith(`merge-main:${p.pr}:`))!);
    expect(actions.map(a => a.to)).toEqual([['RUN-DOCTOR'], ['HAND-05'], ['OP'], ['TC']]);
    const sent: string[] = [];
    const result = await executeThroughput({ ...verdict, safety: [], lever: { ...verdict.lever, actions } },
      { card: to => { sent.push(to); return String(sent.length); }, sentKeys: () => new Set(), record: () => {} }, 'live');
    expect(result.map(r => r.status)).toEqual(['did', 'did', 'did', 'did']);
    expect(sent).toEqual(['RUN-DOCTOR', 'HAND-05', 'OP', 'TC']);
    expect(sent).not.toContain('github-login');
    expect(sent).not.toContain('unregistered-login');
  });

  test('nothing here is asked of the CEO: what waits for him goes to OP once', async () => {
    const waiting = Array.from({ length: 24 }, (_, i) => ({ seat: `HAND-${i + 1}`, to: 'CEO', ageMin: 90, msgId: i + 1 }));
    const verdict = decideThroughput({ ...world, churn: [], openPrs: [], frozen: waiting });
    const cards = verdict.lever.actions.filter(a => a.do === 'stuck-decision-card');
    expect(cards.map(a => a.to)).toEqual([['CEO']]);
    const sent: string[] = [];
    await executeThroughput({ ...verdict, safety: [], lever: { ...verdict.lever, actions: [...cards, { ...cards[0]!, key: 'both', to: ['crown', 'OP'] }] } },
      { card: to => { sent.push(to); return String(sent.length); }, sentKeys: () => new Set(), record: () => {} }, 'live');
    expect(sent).toEqual(['OP', 'OP']);
  });

  test('OP fallback persists a card in an isolated OP inbox, never a GitHub-login inbox', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hot-lane-mail-'));
    const previous = process.env.ELANOUS_STATE_DIR;
    try {
      process.env.ELANOUS_STATE_DIR = root;
      expect(defaultMsgStorePath()).toBe(join(root, 'msg', 'messages.db'));
      const verdict = decideThroughput(world);
      const action = verdict.lever.actions.find(a => a.key.startsWith('merge-main:40282:'))!;
      expect(action.to).toEqual(['OP']);
      const live = liveThroughputActuators({ stateRoot: root, seatState: join(root, 'seat-state') });
      // Use the shipped msg-store card actuator, but suppress the request doorbell to a real OP pane.
      const result = await executeThroughput({ ...verdict, safety: [], lever: { ...verdict.lever, actions: [action] } },
        { ...live, card: (to, body) => live.card(to, body) }, 'live');
      expect(result.map(r => r.status)).toEqual(['did']);
      const store = openMsgStore(join(root, 'msg', 'messages.db'));
      try {
        expect(store.list('OP').some(mail => mail.from === 'OP' && mail.body.includes('40282'))).toBe(true);
        expect(store.list('github-login')).toEqual([]);
      } finally { store.close(); }
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
