import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { readAudits, runAudit } from '../../../kit/landing-audit/live.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { gatePost, storeGateDeps } from '../../../msg/post-gate.js';
import { pendingDiverted, takeDiverted } from '../../../msg/diverted-mail.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-23T15:24:00Z');
const KEY = 'landing-audit-door:wait-notice:receiver-saturated-train-manager';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494707',
  title: 'A saturated wait-notice door recovers through the real mail gate',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'audit');
    const { policy } = loadIncidentPolicy();
    const incidents: IncidentIo = { stateRoot: root, policy: policy!, notify: () => {} };
    const land = join(root, 'land-graph');
    const diverted = join(root, 'msg', 'diverted');
    mkdirSync(land, { recursive: true });
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    try {
      const passiveIds: number[] = [];
      for (let i = 0; i < 31; i++) passiveIds.push(store.post({ from: 'TC', to: 'TRAIN-MANAGER', kind: 'status', body: `backlog ${i}`, needsAck: false }).id);
      const deps = storeGateDeps(store, diverted);
      const audit = (hours: number, prs: number[]) => {
        const now = T0 + hours * HOUR;
        const tick = join(root, 'loop-agents', 'train-manager', 'train-supervision.json');
        mkdirSync(join(tick, '..'), { recursive: true });
        writeFileSync(tick, '{}');
        utimesSync(tick, new Date(now), new Date(now));
        const rows = prs.flatMap(pr => [now - 2 * HOUR, now - HOUR].map(at =>
          JSON.stringify({ at: new Date(at).toISOString(), event: 'train.intake-skip', skipped: [{ pr, reason: 'in-queue' }] })));
        writeFileSync(join(land, 'train.jsonl'), rows.join('\n') + '\n');
        runAudit({ stateRoot: root, nowMs: now, incidents, branchOf: () => 'test', run: argv => {
          if (argv[0] !== 'msg' || argv[1] !== 'post') return { rc: 0, out: 'posted' };
          const field = (name: string) => argv[argv.indexOf(name) + 1] ?? '';
          const result = gatePost({ entrance: 'cli', envelope: { from: field('--from'), to: field('--to'), kind: field('--kind'), body: field('--body') } }, deps);
          if (result.action === 'divert') return { rc: 0, out: result.line };
          if (result.action !== 'post') return { rc: 1, out: result.action };
          store.post(result.envelope);
          return { rc: 0, out: 'posted' };
        } });
        return readAudits(root).at(-1)!;
      };
      const open = () => readIncidents(incidents).some(i => i.key === KEY && i.state !== 'resolved');
      const a = audit(0, [50715, 47868]), b = audit(1, [50715, 47868]), c = audit(2, [50715, 47868]);
      const notice = (x: typeof a) => x.acts.find(v => v.act === 'wait-notice' && v.owner === 'TRAIN-MANAGER');
      if (!notice(a)?.out?.startsWith('receiver saturated') || !notice(b)?.out?.startsWith('receiver saturated') || notice(c)?.out !== 'door-stopped: receiver-saturated TRAIN-MANAGER ×2' || !open()) return { ok: false, diff: 'two failures must stop retries and raise TC incident' };
      audit(14, []);
      if (!open()) return { ok: false, diff: 'incident silently resolved without a successful delivery' };
      // The receiver consumes its old passive queue and its folded digest; neither is discarded.
      store.ack('TRAIN-MANAGER', passiveIds[30]!);
      if (pendingDiverted('folded', 'TRAIN-MANAGER', diverted).length !== 2) return { ok: false, diff: 'both folded failures must remain in the digest' };
      if (takeDiverted('folded', 'TRAIN-MANAGER', () => true, diverted).length !== 2) return { ok: false, diff: 'receiver must consume both folded entries' };
      const first = audit(15, [50715, 47868]);
      const second = audit(16, [47868]);
      const delivered = store.listByRecipient('TRAIN-MANAGER', passiveIds[30]!, 100).filter(m => m.from === 'COS' && m.body.includes('[landing-audit · wait · train-queue]'));
      if (notice(first)?.out !== 'posted' || notice(second)?.out !== 'posted' || open() || delivered.length !== 2 || !delivered[0]?.body.includes('oldest #50715') || !delivered[1]?.body.includes('oldest #47868')) return { ok: false, diff: `both wait notices must reach the mailbox: ${JSON.stringify(delivered.map(m => m.body))}` };
      return { ok: true };
    } finally { store.close(); }
  },
}];
