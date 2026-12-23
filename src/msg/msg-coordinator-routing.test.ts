import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore, mailCoordinatorOf } from './msg-store.js';
import type { SpaceJournal } from '../els/space.js';
import { createNeedsHumanPush, ESCALATE_AFTER_MS } from '../tui/needs-human-push.js';

const oldRoot = process.env.ELANOUS_STATE_DIR;
const roots: string[] = [];
afterEach(() => {
  if (oldRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = oldRoot;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture(): SpaceJournal {
  return {
    version: 1,
    workspaces: [{ id: 'w', name: 'JUDGE-SPACE', rootCwd: '/', purpose: '', host: '', coordinatorSeat: 'JUD' }],
    tabs: ['JUD', 'JUD-B'].map(seat => ({ id: `t-${seat}`, workspaceId: 'w', label: seat, focusPaneId: `p-${seat}` })),
    panes: ['JUD', 'JUD-B'].map(seat => ({ id: `p-${seat}`, tabId: `t-${seat}`, kind: 'pty' as const, title: seat,
      cwd: `/seats/${seat}`, command: ['sh'], state: 'idle' as const, restore: 'none' as const,
      ptyId: `pty-${seat}`, scrollback: '', seatIdentity: seat })),
  };
}
function setup(journal: SpaceJournal): MsgStore {
  const root = mkdtempSync(join(tmpdir(), 'mail-coord-')); roots.push(root);
  process.env.ELANOUS_STATE_DIR = root;
  mkdirSync(join(root, 'els'), { recursive: true });
  writeFileSync(join(root, 'els', 'journal.json'), JSON.stringify(journal));
  return new MsgStore(':memory:');
}
test('alias routes only to coordinator; direct OP is copied; escalation identifies source', () => {
  const store = setup(fixture());
  try {
    const a = store.post({ from: 'JUD-B', to: '@coordinator', body: 'review' });
    expect(a.to).toBe('JUD');
    expect(store.listByRecipient('JUD').map(m => m.id)).toEqual([a.id]);
    expect(store.listByRecipient('JUD-B')).toHaveLength(0);
    expect(store.listByRecipient('OP')).toHaveLength(0);
    const b = store.post({ from: 'JUD', to: 'OP', body: 'escalate', replyTo: a.id });
    expect(b.body).toContain('원 발신자: JUD-B');
    const c = store.post({ from: 'JUD-B', to: 'OP', body: 'direct' });
    const copies = store.listByRecipient('JUD').filter(m => m.replyTo === c.id);
    expect(copies).toHaveLength(1);
    expect(copies[0]!.body).toContain('direct');
  } finally { store.close(); }
});
test('dead or ambiguous workspace coordinator is not silently targeted', () => {
  const journal = fixture();
  journal.panes[0] = { ...journal.panes[0]!, state: 'exited', exitedAt: 1 };
  expect(mailCoordinatorOf(journal, 'JUD-B')).toBeUndefined();
  const store = setup(journal);
  try { expect(() => store.post({ from: 'JUD-B', to: '@coordinator', body: 'review' })).toThrow(); }
  finally { store.close(); }
});
test('corrupt journal refuses contextual alias without breaking legacy direct OP', () => {
  const store = setup(fixture());
  try {
    writeFileSync(join(process.env.ELANOUS_STATE_DIR!, 'els', 'journal.json'), '{broken');
    expect(() => store.post({ from: 'JUD-B', to: '@coordinator', body: 'review' })).toThrow();
    expect(store.post({ from: 'JUD-B', to: 'OP', body: 'legacy' }).to).toBe('OP');
  } finally { store.close(); }
});
test('workspace and unprefixed coordinator names remain independent literal addresses', () => {
  const store = setup(fixture());
  try {
    for (const to of ['JUDGE-SPACE', 'COORDINATOR', 'JUD-COORD']) {
      const m = store.post({ from: 'JUD-B', to, body: 'legacy' });
      expect(m.to).toBe(to);
      expect(store.listByRecipient(to).map(x => x.id)).toEqual([m.id]);
    }
    expect(store.post({ from: 'JUD-B', to: 'JUDGE', body: 'alias' }).to).toBe('REVIEW-LOOP');
    expect(store.listByRecipient('JUD')).toHaveLength(0);
  } finally { store.close(); }
});

test('contextual sender rejected and unrelated original cannot be attributed', () => {
  const store = setup(fixture());
  try {
    expect(() => store.post({ from: '@coordinator', to: 'OP', body: 'invalid' })).toThrow();
    expect(() => store.post({ from: 'DEAD-SEAT', to: '@coordinator', body: 'invalid' })).toThrow();
    const unrelated = store.post({ from: 'JUD-B', to: 'JUDGE', body: 'unrelated' });
    const b = store.post({ from: 'JUD', to: 'OP', body: 'escalate', replyTo: unrelated.id });
    expect(b.body).toBe('escalate');
  } finally { store.close(); }
});

test('needs-person pushes once to coordinator and stays there on timer under BEACON-LADDER', () => {
  const store = setup(fixture());
  const timers: Array<() => void> = [];
  const push = createNeedsHumanPush({
    seat: () => 'JUD-B', paneId: () => 'p-JUD-B', coordinatorOf: () => 'JUD',
    postMail: envelope => store.post(envelope).id,
    raiseDecision: () => { throw new Error('unexpected CEO escalation'); }, resumeWith: () => {},
    setTimer: (fn, ms) => { expect(ms).toBe(ESCALATE_AFTER_MS); timers.push(fn); return fn; },
    clearTimer: () => {}, newBlockId: () => 'block-1',
  });
  try {
    push.blocked('HUMAN_DECISION', 'need decision');
    push.blocked('HUMAN_DECISION', 'need decision');
    expect(store.listByRecipient('JUD')).toHaveLength(1);
    expect(store.listByRecipient('JUD')[0]!.correlationId).toBe('block-1');
    expect(store.listByRecipient('OP')).toHaveLength(0);
    timers[0]!();
    expect(store.listByRecipient('OP')).toHaveLength(0);
    expect(store.listByRecipient('JUD')).toHaveLength(1);
  } finally { push.resumed(); store.close(); }
});
