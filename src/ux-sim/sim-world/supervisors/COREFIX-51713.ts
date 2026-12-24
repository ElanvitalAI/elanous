import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { UNANSWERED_REF } from '../../../kit/mail-door/prescription-mail.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'COREFIX-51713',
  title: 'COS distinguishes ordinary overdue asks from seat assignments',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, `corefix-51713-${ctx.seed}`);
    mkdirSync(join(stateRoot, 'msg'), { recursive: true });
    const storePath = join(stateRoot, 'msg', 'messages.sqlite');
    let now = new Date('2026-12-15T07:00:00.000Z');
    const open = () => new MsgStore(storePath, { now: () => now });
    const store = open();
    const deadlineAt = '2026-12-15T07:10:00.000Z';
    const ordinaryAssign = store.post({ from: 'OP', to: 'HAND-1', kind: 'assign', intent: 'request', needsAck: true, deadlineAt, body: 'ordinary assignment', door: 'sim' }).id;
    const prefixedRequest = store.post({ from: 'OP', to: 'HAND-2', kind: 'request', intent: 'request', needsAck: true, deadlineAt, body: '[SEAT-ASSIGN] ordinary request', door: 'sim' }).id;
    const seatAssign = store.post({ from: 'DSP', to: 'HAND-3', kind: 'assign', intent: 'request', needsAck: true, deadlineAt, body: '[SEAT-ASSIGN] real assignment', door: 'sim' }).id;
    store.close();
    const card = loadCard('steward-mail');
    const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'DSP', 'COS', 'HAND-1', 'HAND-2', 'HAND-3'] }] });
    const live = liveMailQueueDeps({ stateRoot, card }, { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
    const body = createMailQueueBody({ stateRoot, card }, { ...live, jev: async () => null, stewardTick: async () => 'sim', recommend: async () => null, crownItems: () => [] });
    const ports = { memory: fileAgentMemory(stateRoot, 'steward-mail', card.supervisor), post: () => 1, beat: () => {} };
    now = new Date('2026-12-15T07:20:00.000Z');
    await supervisorTick(card, body, ports, now);
    const read = open();
    const alerts = (recipient: string) => read.list(recipient, 0, 100, { includeAcked: true }).filter(m => m.from === 'COS' && m.refs?.includes(UNANSWERED_REF));
    const op = alerts('OP');
    const dsp = alerts('DSP');
    const matching = (rows: typeof op, id: number, assignment: boolean) => rows.filter(m => m.refs?.includes(`msg:${id}`) && Boolean(m.refs?.includes('cos:unanswered:assign')) === assignment).length;
    const ordinaryCount = matching(op, ordinaryAssign, false);
    const prefixCount = matching(op, prefixedRequest, false);
    const seatCount = matching(dsp, seatAssign, true);
    const failures: string[] = [];
    if (ordinaryCount !== 1) failures.push(`C1: ordinary assign expected 1 ordinary OP alert, observed ${ordinaryCount}`);
    if (prefixCount !== 1) failures.push(`E1: prefixed request expected 1 ordinary OP alert, observed ${prefixCount}`);
    if (ordinaryCount !== 1 || prefixCount !== 1 || seatCount !== 1 || op.length !== 2 || dsp.length !== 1) failures.push(`U1: COS tick expected ordinary OP alerts 1/1 and seat DSP alert 1 with totals OP=2 DSP=1, observed ${ordinaryCount}/${prefixCount}/${seatCount} OP=${op.length} DSP=${dsp.length}`);
    read.close();
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
