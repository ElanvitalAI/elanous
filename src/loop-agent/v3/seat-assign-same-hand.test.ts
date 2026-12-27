import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { buildFederationLadder } from '../../msg/hand-raise-ladder.js';
import { seatAssign, type SeatAssignDeps } from '../../seat/seat-assign.js';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { supervisorTick } from './supervisor.js';
import { createMailQueueBody, liveMailQueueDeps } from './mail-queue-kind.js';

 test('a folded assignment is alerted after the window, not silently lost', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-two-ticks-'));
  mkdirSync(join(root, 'msg'), { recursive: true });
  const path = join(root, 'msg', 'messages.sqlite');
  const base = Date.parse('2026-12-15T07:00:00Z');
  let clock = new Date(base);
  const now = () => clock;
  const at = (m: number) => new Date(base + m * 60_000);
  const open = () => new MsgStore(path, { now });
  const seats = ['OP', 'DSP', 'COS', 'HAND-1', 'HAND-2'];
  const cells = ['A', 'B'].map(id => ({ id, title: id, status: 'yellow' as const, updatedAt: clock.toISOString(), updatedBy: 'DSP', owner: '' }));
  const deps: SeatAssignDeps = {
    coordinators: () => ({ hq: 'OP', spaces: [] }), federationSeats: () => new Set(seats), now,
    findCell: id => { const item = cells.find(c => c.id === id); return item ? { version: '0.4.23', item } : undefined; },
    writers: () => [], assign: (_version, id, seat) => { const c = cells.find(x => x.id === id)!; const from = c.owner || null; c.owner = seat; return { from, outcome: 'assigned' }; },
    post: mail => { const s = open(); try { return { id: s.post({ ...mail, door: 'seat-assign' }).id }; } finally { s.close(); } },
    wake: async () => ({ result: 'skipped' }), pool: () => ({ hosts: [], scope: 'sim', source: 'sim' }),
  };
  const first = await seatAssign({ seat: 'HAND-1', cellId: 'A', actor: 'DSP', caller: 'resource-steward' }, deps);
  expect(first.ok).toBe(true);
  clock = at(10);
  const second = await seatAssign({ seat: 'HAND-1', cellId: 'B', actor: 'DSP', caller: 'resource-steward' }, deps);
  expect(second.ok).toBe(true);
  if (!first.ok || !second.ok) throw new Error('assignment refused'); // the type knows the mail id only after this
  const card = loadCard('steward-mail');
  const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats }] });
  const live = liveMailQueueDeps({ stateRoot: root, card }, { storePath: path, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
  const body = createMailQueueBody({ stateRoot: root, card }, { ...live, jev: async () => null, stewardTick: async () => 'sim', recommend: async () => null, crownItems: () => [] });
  const ports = { memory: fileAgentMemory(root, 'steward-mail', card.supervisor), post: () => 1, beat: () => {} };
  const alerts = () => { const s = open(); try { return s.list('DSP', 0, 100, { includeAcked: true }).filter(m => m.refs?.includes('cos:unanswered:assign')); } finally { s.close(); } };
  clock = at(35);
  await supervisorTick(card, body, ports, clock);
  expect(alerts().flatMap(a => a.refs ?? [])).toContain(`msg:${first.mailId}`);
  clock = at(51);
  await supervisorTick(card, body, ports, clock);
  expect(alerts()).toHaveLength(1);
  expect(alerts().flatMap(a => a.refs ?? [])).not.toContain(`msg:${second.mailId}`);
  clock = at(66);
  await supervisorTick(card, body, ports, clock);
  expect(alerts()).toHaveLength(2);
  expect(alerts().flatMap(a => a.refs ?? [])).toContain(`msg:${second.mailId}`);
}, 30000);
