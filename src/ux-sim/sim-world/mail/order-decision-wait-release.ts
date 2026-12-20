import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { sweepDecisionOrders } from '../../../kit/hand-stuck/orders.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { workingBoardVersion } from '../../../release-loop/working-version.js';
import { createNeedsHumanPush } from '../../../tui/needs-human-push.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORDER-DECISION-WAIT-RELEASE',
  title: 'An unanswered decision frees the hand until its order is answered',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    setElanousConfigDir(ctx.universeRoot);
    const start = Date.now();
    const store = new MsgStore(join(ctx.universeRoot, 'orders.db'), { now: () => new Date(start) });
    try {
      const version = workingBoardVersion(), seat = 'HAND-01', cell = 'WAIT-FOR-ORDER';
      addItem(version, { id: cell, title: 'Decide scope', owner: seat, doneCriterion: 'Scope approved' });
      const read = () => listChecklist(version).items.find(i => i.id === cell)!;
      const push = createNeedsHumanPush({
        seat: () => seat, paneId: () => 'sim', coordinatorOf: () => 'TC', cellOf: () => cell,
        postMail: mail => store.post(mail, { dedupe: true }).id,
        raiseDecision: () => {}, resumeWith: () => {}, setTimer: () => null, clearTimer: () => {},
      });
      push.blocked('HUMAN_DECISION', 'Approve scope?');
      await push.routing();
      const order = store.getMessage(push.activeMailIds()[0]!);
      if (!order || order.kind !== 'request' || !order.needsAck || Date.parse(order.deadlineAt ?? '') !== start + 30 * 60_000)
        return simWorldFailure(JSON.stringify({ order }), 'order-envelope');
      setItem(version, cell, { evidence: 'existing proof' }, seat);
      const lines: string[] = [];
      const tick = (minutes: number) => sweepDecisionOrders(store, [{ seat, idle: true }], start + minutes * 60_000,
        (target, key, line) => { lines.push(`${target}/${key} ${line}`); return 0; });
      const count = () => store.db.query('SELECT COUNT(*) AS n FROM msg_messages').get() as { n: number };
      const before = count().n;
      if (tick(29).length || read().owner !== seat) return simWorldFailure('Released before due');
      const first = tick(31), parked = read(), again = tick(32);
      ctx.recorder.event('decision.release', { first, parked, again, lines, added: count().n - before });
      if (first.length !== 1 || first[0]?.action !== 'released' || parked.owner || parked.status !== 'yellow'
        || parked.evidence !== `existing proof\nwaiting-order:msg#${order.id}` || again.length || lines.length !== 1
        || !lines[0]?.startsWith(`${seat}/${cell} `) || !lines[0].includes('eln work next') || count().n !== before)
        return simWorldFailure(JSON.stringify({ first, parked, again, lines }), 'release-once');
      store.recordReceipt({ messageId: order.id, recipient: order.to, state: 'accepted', source: 'cli' });
      const offered = tick(33);
      ctx.recorder.event('decision.reoffer', { offered, owner: read().owner });
      if (offered.length !== 1 || offered[0]?.action !== 'reclaimed' || read().owner !== seat || tick(34).length || count().n !== before)
        return simWorldFailure(JSON.stringify({ offered, cell: read() }), 'reoffer-once');
      return { ok: true };
    } finally {
      store.close();
      if (previous) setElanousConfigDir(previous); else resetElanousConfigDir();
    }
  },
}];
