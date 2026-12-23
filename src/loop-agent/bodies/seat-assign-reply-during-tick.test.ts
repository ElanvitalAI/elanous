import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { buildFederationLadder } from '../../msg/hand-raise-ladder.js';
import { seatAssign, type SeatAssignDeps } from '../../seat/seat-assign.js';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { createBody, liveDeps } from './hand-steward.js';
import { tickAgent } from '../runtime.js';
import { supervisorTick } from '../v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps } from '../v3/mail-queue-kind.js';

test('DSP rechecks a reply arriving during the tick immediately before unclaim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsp-late-reply-'));
  mkdirSync(join(root, 'msg'), { recursive: true });
  const oldRoot = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  try {
    const path = join(root, 'msg', 'messages.db');
    const base = Date.parse('2026-12-15T07:00:00Z');
    let clock = new Date(base);
    const now = () => clock, at = (m: number) => new Date(base + m * 60_000);
    const open = () => new MsgStore(path, { now, cosDoor: null, addressBook: null, readers: null, batonDir: null, incidentStateRoot: null });
    const seats = ['OP', 'DSP', 'COS', 'HAND-1', 'HAND-2'];
    const cells = ['A', 'B'].map(id => ({ id, title: id, status: 'yellow' as const, updatedAt: clock.toISOString(), updatedBy: 'DSP', owner: '' }));
    const deps: SeatAssignDeps = {
      coordinators: () => ({ hq: 'OP', spaces: [] }), federationSeats: () => new Set(seats), now,
      findCell: id => { const item = cells.find(c => c.id === id); return item ? { version: '0.4.23', item } : undefined; },
      writers: () => [], assign: (_v, id, seat) => { const c = cells.find(x => x.id === id)!; const from = c.owner || null; c.owner = seat; return { from, outcome: 'assigned' }; },
      post: mail => { const s = open(); try { return { id: s.post({ ...mail, door: 'seat-assign' }).id }; } finally { s.close(); } },
      wake: async () => ({ result: 'skipped' }), pool: () => ({ hosts: [], scope: 'sim', source: 'sim' }),
    };
    const first = await seatAssign({ seat: 'HAND-1', cellId: 'A', actor: 'DSP', caller: 'resource-steward' }, deps);
    const second = await seatAssign({ seat: 'HAND-2', cellId: 'B', actor: 'DSP', caller: 'resource-steward' }, deps);
    expect(first.ok).toBe(true); expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error('assignment refused'); // the type knows the mail id only after this
    const card = loadCard('steward-mail');
    const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats }] });
    const cosLive = liveMailQueueDeps({ stateRoot: root, card }, { storePath: path, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
    const cos = createMailQueueBody({ stateRoot: root, card }, { ...cosLive, jev: async () => null, stewardTick: async () => 'sim', recommend: async () => null, crownItems: () => [] });
    clock = at(35);
    await supervisorTick(card, cos, { memory: fileAgentMemory(root, 'steward-mail', card.supervisor), post: () => 1, beat: () => {} }, clock);
    const store = open();
    try {
      const alerts = store.list('DSP', 0, 100, { includeAcked: true }).filter(m => m.refs?.includes('cos:unanswered:assign'));
      expect(alerts.flatMap(a => a.refs ?? [])).toContain(`msg:${first.mailId}`);
      expect(alerts.flatMap(a => a.refs ?? [])).toContain(`msg:${second.mailId}`);
    } finally { store.close(); }
    const dspCard = loadCard('dsp'), live = liveDeps(root, dspCard);
    const released: string[] = [];
    let reads = 0;
    const dsp = createBody({ stateRoot: root, card: dspCard }, {
      readHands: () => [], readCells: () => {
        if (++reads === 2) { const s = open(); try { s.post({ from: 'HAND-1', to: 'DSP', kind: 'reply', intent: 'info', replyTo: first.mailId, body: 'I accept' }); } finally { s.close(); } }
        return { version: '0.4.23', cells: cells.map(c => ({ ...c, paths: [] })) };
      },
      readHints: () => ({}), hint: () => {}, unhint: () => false,
      modelFor: () => ({ line: '', tier: 'mid' }), post: () => 1, wake: async () => 'woken',
      unclaim: (cell, seat) => { const c = cells.find(x => x.id === cell); if (!c || c.owner !== seat) return false; c.owner = ''; released.push(cell); return true; },
      readOverdueAssigns: live.readOverdueAssigns, ackOverdueAssign: live.ackOverdueAssign, clock: () => clock.getTime(),
    });
    clock = at(40);
    await tickAgent(dspCard, dsp, { memory: fileAgentMemory(root, 'dsp', dspCard.supervisor), post: () => 1, beat: () => {} }, clock);
    expect(released).toContain('B');
    expect(released).not.toContain('A');
  } finally {
    if (oldRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldRoot;
    if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
  }
}, 30000);
