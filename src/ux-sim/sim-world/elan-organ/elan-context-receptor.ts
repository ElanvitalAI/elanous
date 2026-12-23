import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noteCase } from '../../../kit/case-ledger/index.js';
import { loadIncidentPolicy, raise } from '../../../kit/incident/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { busPost } from '../../../op-context-bus/bus.js';
import { renderWorldBlock } from '../../../op-world/op-world.js';
import { receiveSeatTurn } from '../../../repl/seat-turn-context.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-CONTEXT-RECEPTOR-TURN',
  title: 'ELN OP receives bounded world facts on every turn',
  async run(ctx) {
    const root = ctx.universeRoot;
    const dir = join(root, 'seats', 'OP');
    mkdirSync(dir, { recursive: true });
    const rulesPath = join(root, 'OPS-RULES.md');
    writeFileSync(rulesPath, '## OP 지휘자 규칙\n### 금지\n- Never waive amberzone review.\n');
    const memory = join(dir, 'MEMORY.md');
    writeFileSync(memory, 'Pinned fact\nDelta-seven\nDelta-seven\n' + 'm'.repeat(3000));
    const db = join(root, 'mail.db');
    const store = openMsgStore(db);
    try { store.post({ from: 'TC', to: 'OP', kind: 'info', body: 'Mail-seven' }); }
    finally { store.close(); }
    busPost(root, { from: 'TC', type: 'handoff', refs: ['seat:OP'], body: 'Bus-seven' }, { space: 'OP' });
    const { policy } = loadIncidentPolicy();
    if (!policy) return simWorldFailure('Missing incident policy');
    const now = new Date('2026-12-19T00:00:00Z');
    const domain = 'elan-signals';
    for (const [key, owner, subscribers] of [['alpha', 'OP', []], ['beta', 'TC', ['OP']], ['gamma', 'TC', []]] as const) {
      raise({ stateRoot: root, policy, domain }, { key, by: 'DSP', owner, detail: 'amberzone ' + 's'.repeat(400) }, now);
      noteCase(root, domain, key, { by: 'DSP', why: 'fixture', meta: { signal: { kind: 'health.stall', elan: 'DSP', subscribers, held: false } } }, now);
    }
    let landed = 17;
    const tick = (mode: string) => receiveSeatTurn({
      cwd: dir, stateRoot: root, prompt: 'Status', memory: mode,
      seatBootDeps: { env: { NODE_ENV: 'test', ELANOUS_SEAT: 'OP' }, seatMemoryRoot: root }, inbox: { openStore: () => openMsgStore(db) },
      rules: { rulesPath, seats: ['OP'], decisionsPath: null },
      context: () => ({ stable: 'Pinned fact', volatile: [renderWorldBlock({
        release: null, board: null, graph: null, org: null, rate: { landed1h: landed, green1h: 6 }, handsOpen: null, coach: null,
      }, now)] }),
    });
    const first = await tick('on');
    const text = first.blocks.join('\n');
    for (const fact of ['landed 17/', 'Mail-seven', 'Bus-seven', 'Delta-seven', 'Open signals (2)', 'alpha [OP] amberzone', 'beta [TC] amberzone', 'Never waive amberzone review.']) {
      if (!text.includes(fact)) return simWorldFailure('Missing ' + fact);
    }
    if (first.stable !== 'Pinned fact' || text.includes('Pinned fact') || text.split('Delta-seven').length !== 2 || text.includes('gamma')
      || text.includes('s'.repeat(241)) || text.includes('m'.repeat(1601))) return simWorldFailure('Scope, compression or duplicate failure');
    await first.busTurn?.ack();
    landed = 23;
    writeFileSync(memory, 'Delta-eight');
    noteCase(root, domain, 'alpha', { by: 'DSP', why: 'updated measurement', meta: { detail: 'Changed-eight' } }, now);
    const second = (await tick(ctx.seed % 2 ? 'on' : 'off')).blocks.join('\n');
    if (!second.includes('Changed-eight') || !second.includes('landed 23/') || second.includes('Mail-seven') || second.includes('Bus-seven') || second.includes('Delta-seven')
      || second.includes('Delta-eight') !== Boolean(ctx.seed % 2)) return simWorldFailure('Stale turn, repeated delivery or memory mode failure');
    ctx.recorder.event('op.turn', { seed: ctx.seed, chars: text.length, blocks: first.blocks.length });
    return { ok: true };
  },
}];
