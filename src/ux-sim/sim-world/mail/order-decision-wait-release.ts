import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { sweepDecisionOrders } from '../../../kit/hand-stuck/orders.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { addItem, listChecklist, setItem, swapOwnerIf, unassignItem } from '../../../release-loop/checklist.js';
import { workingBoardVersion } from '../../../release-loop/working-version.js';
import { isSupplyReadyCell } from '../../../kit/supply-ready/index.js';
import { readHandStuckPolicy } from '../../../kit/hand-stuck/index.js';
import { workNext } from '../../../steward/space/work-next.js';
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
        return simWorldFailure(`HUMAN_DECISION expected a decision request due at ${start + 30 * 60_000}, observed ${JSON.stringify(order)}`, 'order-envelope');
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
        return simWorldFailure(`HUMAN_DECISION expected one release, an unowned waiting cell, one next-work prompt and no extra mail, observed ${JSON.stringify({ first, parked, again, lines, mails: count().n, expectedMails: before })}`, 'release-once');
      store.recordReceipt({ messageId: order.id, recipient: order.to, state: 'accepted', source: 'cli' });
      const offered = tick(33);
      ctx.recorder.event('decision.reoffer', { offered, owner: read().owner });
      if (offered.length !== 1 || offered[0]?.action !== 'reclaimed' || read().owner !== seat || tick(34).length || count().n !== before)
        return simWorldFailure(JSON.stringify({ offered, cell: read() }), 'reoffer-once');
      unassignItem(version, cell); // Free the hand for the independent retry fixture.
      setItem(version, cell, { status: 'red' }, seat); // Exclude this earlier fixture from later pulls.
      // Each reason travels through the real push, mail stamp, sweeper, and work-pull.
      for (const reason of ['HUMAN_DECISION', 'DEPENDENCY_WAIT', 'APPROVAL_PENDING'] as const) {
        const blocked = `CASE-${reason}`, nextCell = `NEXT-${reason}`;
        addItem(version, { id: blocked, title: blocked, owner: seat, doneCriterion: 'Approved' });
        const casePush = createNeedsHumanPush({
          seat: () => seat, paneId: () => 'sim', coordinatorOf: () => 'TC', cellOf: () => blocked,
          postMail: mail => store.post(mail, { dedupe: true }).id,
          raiseDecision: () => {}, resumeWith: () => {}, setTimer: () => null, clearTimer: () => {},
        });
        casePush.blocked(reason, 'Approve scope?');
        await casePush.routing();
        const caseOrder = store.getMessage(casePush.activeMailIds()[0]!);
        const due = start + readHandStuckPolicy().decision.decisionWaitMin * 60_000;
        if (!caseOrder || caseOrder.kind !== 'request' || !caseOrder.needsAck || Date.parse(caseOrder.deadlineAt ?? '') !== due)
          return simWorldFailure(`${reason} expected a decision request due at ${due}, observed ${JSON.stringify(caseOrder)}`, 'case-order');
        const mailCount = count().n;
        const caseTick = (at: number, idle: boolean) => sweepDecisionOrders(store, [{ seat, idle }], at, () => 0);
        const early = caseTick(due - 1, true);
        const earlyOwner = listChecklist(version).items.find(i => i.id === blocked)?.owner;
        if (early.length || earlyOwner !== seat)
          return simWorldFailure(`${reason} expected no release before due and owner ${seat}, observed ${JSON.stringify({ early, earlyOwner })}`, 'case-before-due');
        const released = caseTick(due, true);
        const parkedCase = listChecklist(version).items.find(i => i.id === blocked);
        if (released.length !== 1 || released[0]?.id !== caseOrder.id || released[0]?.action !== 'released'
          || parkedCase?.owner || parkedCase?.status !== 'yellow' || parkedCase?.evidence !== `waiting-order:msg#${caseOrder.id}`)
          return simWorldFailure(`${reason} expected release with no owner and waiting-order:msg#${caseOrder.id}, observed ${JSON.stringify({ released, parkedCase })}`, 'case-release');
        addItem(version, { id: nextCell, title: nextCell, doneCriterion: 'Done' });
        const next = workNext(seat, { version, now: () => due, cells: () => listChecklist(version).items,
          scopeOf: () => 'TC', lastActiveMs: () => undefined, ownPrCells: () => [{ pr: 123, cell: blocked }],
          swap: (id, input) => swapOwnerIf(version, id, input), record: () => {} });
        const nextOwner = listChecklist(version).items.find(i => i.id === nextCell)?.owner;
        if (next.code !== 0 || next.cell?.id !== nextCell || nextOwner !== seat)
          return simWorldFailure(`${reason} expected ${seat} to claim ${nextCell}, observed ${JSON.stringify({ next, nextOwner })}`, 'case-next');
        unassignItem(version, nextCell); // The next work finished; the hand can take the answered cell again.
        store.recordReceipt({ messageId: caseOrder.id, recipient: caseOrder.to, state: 'accepted', source: 'cli' });
        const reclaimed = caseTick(due + 1, true);
        const finalOwner = listChecklist(version).items.find(i => i.id === blocked)?.owner;
        const after = caseTick(due + 2, true);
        if (reclaimed.length !== 1 || reclaimed[0]?.id !== caseOrder.id || reclaimed[0]?.action !== 'reclaimed'
          || finalOwner !== seat || after.length || count().n !== mailCount)
          return simWorldFailure(`${reason} expected one reclaim by ${seat} and ${mailCount} mails, observed ${JSON.stringify({ reclaimed, finalOwner, after, mails: count().n })}`, 'case-reclaim');
        unassignItem(version, blocked);
        // Keep earlier fixtures out of the next pull without manufacturing the expected ownership.
        setItem(version, nextCell, { status: 'red' }, seat);
        setItem(version, blocked, { status: 'red' }, seat);
      }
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
