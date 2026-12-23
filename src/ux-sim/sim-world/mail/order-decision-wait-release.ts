import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { sweepDecisionOrders } from '../../../kit/hand-stuck/orders.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { addItem, listChecklist, setItem, swapOwnerIf, unassignItem } from '../../../release-loop/checklist.js';
import { workingBoardVersion } from '../../../release-loop/working-version.js';
import { isSupplyReadyCell } from '../../../kit/supply-ready/index.js';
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
      unassignItem(version, cell); // Free the hand for the independent retry fixture.
      // Fail a reclaimed wake, then reopen the board and mail in another process.
      const retryCell = 'RETRY-ORDER';
      addItem(version, { id: retryCell, title: retryCell, owner: seat, doneCriterion: 'Approved' });
      const retry = store.post({ from: seat, to: 'TC', kind: 'request', body: retryCell,
        refs: [`cell:${retryCell}`, `block:${retryCell}`, 'reason:HUMAN_DECISION'] });
      const retryAt = Date.parse(retry.deadlineAt!) + 1;
      sweepDecisionOrders(store, [{ seat, idle: true }], retryAt, () => 0);
      store.recordReceipt({ messageId: retry.id, recipient: retry.to, state: 'accepted', source: 'cli' });
      const failed = sweepDecisionOrders(store, [{ seat, idle: true }], retryAt, () => 1);
      if (failed.length !== 1 || failed[0]?.action !== 'reclaimed' || failed[0]?.wake !== 1)
        return simWorldFailure(JSON.stringify(failed), 'one reclaimed wake with status 1');
      const code = `import { setElanousConfigDir } from './src/elanous-config-dir.js';
        import { MsgStore } from './src/msg/msg-store.js';
        import { sweepDecisionOrders } from './src/kit/hand-stuck/orders.js';
        setElanousConfigDir(process.argv[1]);
        const db = new MsgStore(process.argv[2]);
        const events = sweepDecisionOrders(db, [{ seat: process.argv[3], idle: true }], Number(process.argv[4]), () => 0);
        db.close(); console.log(JSON.stringify(events));`;
      const child = spawnSync(process.execPath, ['-e', code, ctx.universeRoot, join(ctx.universeRoot, 'orders.db'), seat, String(retryAt)], { encoding: 'utf8', timeout: 15000 });
      if (child.status !== 0) return simWorldFailure(JSON.stringify({ status: child.status, error: String(child.error), stderr: child.stderr }), 'restart-process');
      const retried = JSON.parse(child.stdout.trim());
      const afterRetry = sweepDecisionOrders(store, [{ seat, idle: true }], retryAt, () => 0);
      if (retried.length !== 1 || retried[0]?.action !== 'reclaimed' || retried[0]?.wake !== 0 || afterRetry.length)
        return simWorldFailure(JSON.stringify({ retried, afterRetry }), 'one reclaimed wake with status 0, then no further wake');

      const staleCell = 'STALE-ORDER';
      addItem(version, { id: staleCell, title: staleCell, owner: seat, doneCriterion: 'Approved' });
      const stale = store.post({ from: seat, to: 'TC', kind: 'request', body: staleCell,
        refs: [`cell:${staleCell}`, `block:${staleCell}`, 'reason:HUMAN_DECISION'] });
      const staleAt = Date.parse(stale.deadlineAt!) + 1;
      const sweep = () => sweepDecisionOrders(store, [{ seat, idle: true }], staleAt, () => 0);
      sweep();
      swapOwnerIf(version, staleCell, { expectedOwner: null, to: 'HAND-02', actor: seat, reason: 'External assignment' });
      unassignItem(version, staleCell);
      store.recordReceipt({ messageId: stale.id, recipient: stale.to, state: 'accepted', source: 'cli' });
      const cleaned = sweep();
      const staleItem = listChecklist(version).items.find(i => i.id === staleCell)!;
      if (!cleaned.some(e => e.id === stale.id && e.action === 'superseded') || staleItem.owner || !isSupplyReadyCell(staleItem) || sweep().some(e => e.id === stale.id))
        return simWorldFailure(JSON.stringify({ cleaned, staleItem }), 'superseded wait removed, unowned work in supply, no repeated event');
      return { ok: true };
    } finally {
      store.close();
      if (previous) setElanousConfigDir(previous); else resetElanousConfigDir();
    }
  },
}];
