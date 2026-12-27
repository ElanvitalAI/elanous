import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { gatePost } from '../../../msg/post-gate.js';
import { sendOrder, loadOrderRoutes, type OrderDoor } from '../../../msg/order-routes.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/self-breach-act.js';
import { readRoster, writeRoster } from '../../../kit/work-pull/index.js';
import { situationDir } from '../../../kit/liaison/live.js';
import { SITUATION_FILE } from '../../../kit/liaison/index.js';
import { boardRecordPath } from '../../../release-loop/current-board.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { mutate, writeSchedule } from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-DOOR-DSP-BREACH-BRD', title: 'BRD breach order reaches the measured act',
  async run(ctx) {
    const root = ctx.universeRoot, now = new Date(); setElanousConfigDir(root);
    const current = '9.8.1', next = '9.8.2';
    const record = boardRecordPath(root); mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, JSON.stringify({ current, flippedAt: now.toISOString(), by: 'OP', cause: 'simulation', seq: 1 }));
    for (const [i, version] of [current, next].entries()) {
      writeSchedule(version, { cutAt: new Date(now.getTime() + (i + 1) * 86400000).toISOString() }, 'OP');
      mutate(version, '', current, data => { data.items.push({ id: version === current ? 'OLD' : 'NEXT', title: 'fixture', status: version === current ? 'done' : 'yellow', priority: 'P0', updatedAt: now.toISOString(), updatedBy: 'OP' }); return true; });
    }
    writeRoster(root, { version: current, cells: ['OLD'], by: 'OP', nowMs: now.getTime() });
    mkdirSync(situationDir(root), { recursive: true });
    const situation = join(situationDir(root), SITUATION_FILE);
    writeFileSync(situation, JSON.stringify({ readyToClaimPerH: null }));
    const store = new MsgStore(join(root, 'msg.db'));
    try {
      const door: OrderDoor = argv => {
        if (argv[0] !== 'msg') return { rc: 1, out: 'unexpected cell' };
        const at = (flag: string) => argv[argv.indexOf(flag) + 1]!;
        const refs = argv.flatMap((a, i) => argv[i - 1] === '--ref' ? [a] : []);
        const envelope = { from: at('--from'), to: at('--to'), kind: 'request', intent: 'request' as const, body: at('--body'), refs };
        const gate = gatePost({ envelope, entrance: 'cli' }, { divertedRoot: '/dev/null', isOrgan: () => true, pendingPassive: () => 0, turnsLastHour: () => 0, append: () => undefined, log: () => undefined } as unknown as Parameters<typeof gatePost>[1]);
        if (gate.action === 'refuse') return { rc: 2, out: `msg: ${gate.error}` };
        store.post(envelope); return { rc: 0, out: 'posted' };
      };
      const argv = ['msg', 'post', '--from', 'OP', '--to', 'DSP', '--kind', 'request', '--body', 'BRD breach needs attention'];
      const inbox = () => liveOwnInboxPass('brd', { stateRoot: root, now, fallback: { address: 'BRD', l0: 'OP' }, answerOnly: true, openStore: () => ({ store, close() {} }), voice: async () => { throw Error('voice must not execute the act'); } });
      assert.equal(loadOrderRoutes().symptoms['breach:BRD']?.act, 'brd-breach-check');
      const first = sendOrder(door, argv, 'breach:BRD');
      assert.deepEqual([first.rc, first.routed?.to, first.routed?.act], [0, 'BRD', 'brd-breach-check']);
      assert.equal((await inbox())?.answered, 1);
      const rows = () => readFileSync(selfBreachLogPath(root, 'BRD'), 'utf8').trim().split('\n').map(s => JSON.parse(s) as { result: string; lever?: string });
      assert.equal(rows().filter(r => r.result === 'held').length, 1);
      assert.equal(rows().filter(r => r.result === 'pulled').length, 0);
      assert.equal(listChecklist(current).items.some(c => c.id === 'NEXT'), false);
      writeFileSync(situation, JSON.stringify({ readyToClaimPerH: 0 }));
      assert.equal(sendOrder(door, argv, 'breach:BRD').rc, 0);
      assert.equal((await inbox())?.answered, 1);
      assert.equal(rows().filter(r => r.result === 'pulled' && r.lever === 'brd-roster-pull').length, 1);
      assert.equal(listChecklist(current).items.some(c => c.id === 'NEXT'), true);
      assert.equal(readRoster(root)?.cells.includes('NEXT'), true);
      assert.equal(sendOrder(door, argv, 'breach:BRD').rc, 0);
      await inbox();
      assert.equal(rows().filter(r => r.result === 'pulled' && r.lever === 'brd-roster-pull').length, 1);
      ctx.recorder.event('brd.order', { unmeasured: 'held', measured: 'brd-roster-pull', repeated: 'settling' });
      return { ok: true };
    } finally { store.close(); }
  },
}];
