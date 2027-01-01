import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { raise } from '../../../kit/incident/index.js';
import { simWorldFailure } from '../types.js';
import { join } from 'node:path';
import { addHold, readHolds } from '../../../hold-ledger/hold-ledger.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { readIntake } from '../../../kit/cos-capacity/live.js';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import type { SimWorldScenario } from '../types.js';

const legacyScenario: SimWorldScenario = {
  id: 'CASE-REPAIR-D59531EC-3785-1-REST-W2',
  title: 'Informational held incident has no owner SLA demand',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const root = mkdtempSync(join(ctx.universeRoot, 'held-info-'));
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    try {
      const now = Date.UTC(2026, 11, 28, 10);
      const hold = addHold(root, { owner: 'OP', by: 'OP', cells: ['CELL-1'], reason: 'Wait for review', unlock: 'review complete', ttlMs: 7200000 }, { now: new Date(now), fact: null });
      const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'LAND-GRAPH', to, body, ...(meta ? { meta } : {}) }), { now: () => new Date(now) });
      if (!io?.notify) throw new Error('Incident policy unavailable');
      io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'pr-600-held', body: 'PR held', dedupeKey: 'held-info', mailKind: 'event', actionRequired: false, threadRef: 'incident:pr-600-held' });
      // Legacy ledgers may already have an informational deadline recorded.
      const ledger = join(root, 'cos', 'intake.jsonl');
      const legacy = JSON.parse(readFileSync(ledger, 'utf8'));
      legacy.due = now + 900000;
      writeFileSync(ledger, JSON.stringify(legacy) + '\n');
      const row = readIntake(root)[0];
      const due = now + 900000;
      const before = runCapacitySupervisor(root, 'card', due - 1);
      const after = runCapacitySupervisor(root, 'card', due + 1);
      const actual = { owner: row?.owner, due: row?.due, before: before.cards, after: after.cards, failures: failures(root).filter(f => f.by === 'COS').map(f => f.ref), messages: store.list('TRAIN-MANAGER').map(m => m.body), hold: readHolds(root, new Date(due + 1)).find(h => h.id === hold.id)?.state };
      ctx.recorder.event('held-informational-owner-sla', actual);
      if (actual.owner !== 'TRAIN-MANAGER' || actual.due !== due) return { ok: false, reason: 'derived owner or SLA changed', diff: JSON.stringify(actual) };
      if (actual.before !== 0 || actual.after !== 0 || actual.failures.length !== 0 || actual.messages.length !== 1 || actual.messages.some(body => body.includes('missed the resolution deadline')) || actual.hold !== 'active') return { ok: false, reason: 'informational held incident SLA or hold regressed', diff: JSON.stringify(actual) };
      io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'pr-601-held', body: 'PR needs action', dedupeKey: 'held-request', mailKind: 'request', actionRequired: true, threadRef: 'incident:pr-601-held' });
      const requestResult = runCapacitySupervisor(root, 'card', due + 1);
      const requestFailures = failures(root).filter(f => f.by === 'COS').map(f => f.ref);
      if (requestResult.cards !== 1 || JSON.stringify(requestFailures) !== JSON.stringify(['owner-sla:TRAIN-MANAGER:pr-held'])) return { ok: false, reason: 'action-required SLA regression', diff: JSON.stringify({ requestResult, requestFailures }) };
      return { ok: true };
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
  },
};

const mainScenario: SimWorldScenario = {
  id: 'CASE-REPAIR-D59531EC-3785-1-REST-W2',
  title: 'An informational incident does not demand closure under an active hold',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'incident-w2');
    const now = new Date('2026-12-24T00:00:00.000Z');
    const hold = addHold(root, { owner: 'TC', by: 'TC', cells: ['CASE-REPAIR-D59531EC-3785-1'], reason: 'Wait for review', unlock: 'review complete', ttlMs: 86_400_000 }, { now, fact: null });
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    try {
      const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { from: 'PULSE', key, to, body, meta }), { now: () => now });
      if (!io?.notify) throw new Error('incident policy unavailable');
      const opened = raise(io, { key: 'subject-lost:info', owner: 'OP', coordinator: 'OP', by: 'PULSE', detail: 'Informational notice' }, now);
      const notice = opened.notices[0];
      if (!notice) return simWorldFailure(`informational incident had no notice: ${JSON.stringify(opened)}`, 'U1 incident notice');
      io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'subject-lost:action', body: 'Action required', dedupeKey: 'action', mailKind: 'request', actionRequired: true, threadRef: 'incident:subject-lost:action' });
      const rows = readIntake(root);
      const action = rows.find(r => r.id === 'action');
      const info = rows.find(r => r.id === notice.dedupeKey);
      if (!action?.due) throw new Error('action SLA missing');
      const later = action.due + 1;
      const result = runCapacitySupervisor(root, 'card', later);
      const failureRows = failures(root).filter(f => f.by === 'COS');
      const refs = failureRows.map(f => f.source);
      const mails = store.list('GUARDIAN').map(m => m.body);
      const held = readHolds(root, new Date(later)).find(h => h.id === hold.id)?.state;
      ctx.recorder.event('incident-w2.result', { info, action, result, refs, mails, held });
      const infoMail = store.list('GUARDIAN').filter(m => m.correlationId === 'incident:subject-lost:info');
      if (info?.owner !== action.owner || info?.due !== undefined || later <= action.due || refs.includes(notice.dedupeKey) || failureRows.length !== 1 || failureRows[0]?.count !== 1 || mails.some(m => m.includes(`missed the resolution deadline for ${notice.dedupeKey}`)) || held !== 'active') return simWorldFailure(`informational notice or hold failed: ${JSON.stringify({ info, action, refs, mails, held })}`, 'C1 informational hold');
      if (opened.outcome !== 'opened' || notice.mailKind !== 'event' || notice.actionRequired !== false || notice.threadRef !== 'incident:subject-lost:info' || info?.owner !== 'GUARDIAN' || info.decision !== 'direct' || infoMail.length !== 1 || infoMail[0]?.kind !== 'event' || infoMail[0]?.needsAck !== false || store.actionableUnreadCount('GUARDIAN') !== 1 || !refs.includes('action') || failureRows.length !== 1 || failureRows[0]?.count !== 1 || result.cards !== 1) return simWorldFailure(`existing incident delivery or actionable SLA changed: ${JSON.stringify({ opened, info, infoMail, refs, result })}`, 'E1 prior behavior');
      return { ok: true };
    } finally { store.close(); }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...mainScenario,
  async run(ctx) {
    const legacy = await legacyScenario.run(ctx);
    if (!legacy.ok) return legacy;
    return mainScenario.run(ctx);
  },
}];
