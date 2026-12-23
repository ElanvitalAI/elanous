import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveOrganMail, mailPolicy } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadIncidentPolicy, readIncidents, readReadbacks } from '../../../kit/incident/index.js';
import { readReaderRegistry } from '../../../kit/mail-door/readers.js';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import { checkDoorOutcomes, loadOutcomeContracts } from '../../../kit/outcome-check/index.js';
import { expectDoorWake, liveOutcomePorts } from '../../../kit/outcome-check/live.js';
import { defaultMsgStorePath, MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-ORGAN-ORDER-ORPHAN-ADDRESS',
  title: 'OP orders skip orphaned recipients and reach a reader',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'orders-'));
    const path = defaultMsgStorePath(root);
    mkdirSync(dirname(path), { recursive: true });
    const m = loadMandate();
    const seed = (file: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, '{}'); };
    for (const file of m.inputs.guardian_diagnosis!.files ?? []) seed(join(root, file));
    for (const file of Object.values(m.inputs.elan_reports!.elans ?? {})) seed(join(root, 'loop-agents', file));
    // Before the registry shipped, the original messages went straight into the proxy inbox.
    const old = new MsgStore(path, { readers: null });
    const bodies = new Set<string>();
    for (let i = 0; i < 126; i++) {
      const body = `[OP · 오더 · 기한 30분 · 다음 틱 검증] legacy order ${i}`;
      old.post({ from: 'OP', to: 'CLAUDE-OP', kind: 'request', body });
      bodies.add(body);
    }
    old.close();
    const store = new MsgStore(path, { readers: readReaderRegistry() });
    const mail = liveOrganMail(path);
    const noReader = mailPolicy().route.noReader;
    const ports = liveOutcomePorts(root, root, path);
    const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
    const contracts = loadOutcomeContracts().contracts!;
    const fail = (why: string, got: unknown) => simWorldFailure(JSON.stringify(got), why);
    const start = Date.now() - 86_400_000;
    let sent = 0, held = 0, decided = 0;
    try {
      if (store.unreadCount('CLAUDE-OP') !== 126) return fail('legacy backlog', store.unreadCount('CLAUDE-OP'));
      // Replay the failed wake windows before any successor reads. Keep the failed rows as history.
      const failedOrders = mail.unread('CLAUDE-OP', 19);
      for (const msg of failedOrders)
        expectDoorWake({ from: 'OP', to: 'CLAUDE-OP', messageId: msg.id }, new Date(start - 900_000), root);
      for (const offset of [600_000, 300_000]) await checkDoorOutcomes(io, contracts, new Date(start - offset), ports);
      // The incident guard folds failures after the first twelve into a shared detector case.
      if (readReadbacks(root).filter(r => r.state === 'failed').length !== 19 || readIncidents(io).length !== 13)
        return fail('failed wake baseline', readIncidents(io).map(i => i.key));
      for (let i = 0; i < 50; i++) {
        const row = await runCeoTick({
          root, nowMs: start + i * 1_728_000, version: 'sim', noReader,
          mandate: { ...m, hq_overload: { ...m.hq_overload, no_cause: { ...m.hq_overload.no_cause, owner: 'CLAUDE-OP' } } },
          ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }), loadPerCpu: () => 3, hqCauses: () => [] },
          decide: { crownConflict: () => false, deputyOf: () => null, triggerOf: () => null, worktrees: () => null },
          door(argv) {
            const arg = (flag: string) => argv[argv.indexOf(flag) + 1]!;
            if (argv[0] !== 'msg' || argv[1] !== 'post' || !['OP', 'RUN-DOCTOR'].includes(arg('--to'))) throw Error(argv.join(' '));
            const msg = store.post({ from: arg('--from'), to: arg('--to'), kind: arg('--kind'), body: arg('--body') });
            return { rc: 0, out: `#${msg.id}` };
          },
        });
        const order = row.heal?.orders?.[0];
        if (row.heal?.symptom !== 'hq-overload' || row.rc !== 0 || !order || order.owner !== (i === 0 ? 'RUN-DOCTOR' : 'OP-DECIDE'))
          return fail('skip the orphan immediately, then climb', row);
        if (order.held === 'cooldown') held++;
        else if (order.decide && (row.decide as { rows: unknown[] }).rows.length === 1) decided++;
        else if (order.msgId && store.getMessage(order.msgId)?.to === 'RUN-DOCTOR') sent++;
        else return fail('unaccounted order', row);
        // Leave the first 50 copies unread on tick 0; tick 1 must still forward orders 51..100 without premature ack or duplicates.
        if (i === 0 && (store.unreadCount('CLAUDE-OP') !== 126 || store.unreadCount('COS') !== 50)) return fail('first batch before read', row.orderRecovery);
        if (i === 1 && (store.unreadCount('CLAUDE-OP') !== 126 || store.unreadCount('COS') !== 100)) return fail('orders beyond 50th while first 50 unacked', row.orderRecovery);
        const recovery = row.orderRecovery as { scanned?: number; pending?: number } | undefined;
        if (recovery?.scanned === undefined || recovery.scanned > 50) return fail('bounded recovery page', recovery);
        if (i === 2 && (store.unreadCount('COS') !== 126 || recovery.scanned !== 26)) return fail('final page with 100 pending', recovery);
        if (i === 3 && (recovery.pending !== 50 || store.unreadCount('CLAUDE-OP') !== 126)) return fail('bounded wrap to pending copies', recovery);
        if (i === 0) {
          if (store.unreadCount('RUN-DOCTOR') !== 1) return fail('first order was not delivered', order);
          continue;
        }
        if (i === 1 && !store.unreadCount('OP')) return fail('OP decision report was not delivered', row);
        if (i < 3) continue;
        for (const seat of ['COS', 'RUN-DOCTOR', 'OP']) {
          for (const msg of mail.unread(seat, 200)) {
            if (seat === 'COS' && !bodies.delete(msg.body)) return fail('duplicate or changed recovery', msg);
            mail.ack(seat, msg.id, { seenRequired: true });
            if (!store.listReceipts({ messageId: msg.id }).some(r => r.recipient === seat && r.state === 'seen')) return fail('missing receipt', msg);
          }
        }
      }
      await checkDoorOutcomes(io, contracts, new Date(), ports);
      const replacements = readReadbacks(root).filter(r => r.action === 'wake' && r.target === 'COS' && r.state === 'met');
      const met = new Set(replacements.map(r => r.ref)).size;
      for (const original of failedOrders) {
        const copy = store.findByProvenanceKey(`op-order-recovery:${original.id}`);
        if (!copy || !replacements.some(r => r.ref === `msg:${copy.id}`)) return fail('missing replacement wake', original.id);
      }
      const unread = ['CLAUDE-OP', 'COS', 'RUN-DOCTOR', 'OP'].map(a => store.unreadCount(a));
      const resolved = readIncidents(io).filter(i => i.state === 'resolved').length;
      const open = readIncidents(io).filter(i => i.state !== 'resolved').map(i => i.key);
      const evidence = { sent, held, decided, met, resolved, open, unread, missing: bodies.size };
      ctx.recorder.event('op.order.delivery', evidence);
      if (sent !== 1 || held !== 39 || decided !== 10 || met !== 19 || resolved !== 12 || open.join() !== 'flood:OP' || bodies.size || unread.some(n => n !== 0)) return fail('24h delivery and wake-seen', evidence);
      return { ok: true };
    } finally { store.close(); }
  },
}];
