// GUARDIAN-DR-REPAIR-DOORS. One durable attempt and its fire commit together.
// Registry ticks own the child. Only a fresh successful ledger receipt verifies the repair.
import { loadMaintCadencePolicy } from '../../disk-steward/maint-cadence.js';
import { openTriggerRegistry, requestFire, reviveTrigger } from '../../loops/trigger-registry.js';
import type { BoardPolicy, DrIn, DrItem } from './situation-board.js';

type Attempt = { baseline: string | null; at: string; day: string; status: string; detail: string; deadline: number };
type Result = { line: string; card?: string };

export function repairDr(root: string, now: Date, policy: BoardPolicy, item: DrItem, sample: DrIn, due: boolean): Result | null {
  const graph = item.repairGraph!;
  const at = now.toISOString();
  const kst = now.toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' });
  const day = kst.slice(0, 10);
  const clock = kst.slice(11, 16);
  const golden = item.id === 'golden-image';
  const window = golden ? loadMaintCadencePolicy() : null;
  const protectedTime = window && clock >= window.releaseWindowStartKst && clock < window.releaseWindowEndKst;
  const db = openTriggerRegistry(root);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS guardian_dr_repairs (
      graph TEXT, at TEXT, day TEXT, status TEXT, detail TEXT, deadline INTEGER, baseline TEXT, PRIMARY KEY(graph, at))`);
    return db.transaction((): Result | null => {
      const rows = db.query('SELECT * FROM guardian_dr_repairs WHERE graph = ? ORDER BY at DESC LIMIT ?')
        .all(graph, Math.max(policy.drDailyCap, policy.drCardAfter)) as Attempt[];
      const last = rows[0];
      const baseline = (golden ? sample.at : sample.receiptAt) ?? null;
      const receipt = Date.parse(baseline ?? '');
      const started = Date.parse(last?.at ?? '');
      // CHAIN.tsv has minute precision. Require both a changed receipt and a fresh remote pointer.
      const fresh = golden ? receipt > started : receipt >= Math.floor(started / 60_000) * 60_000
        && baseline !== last?.baseline && Date.parse(sample.at ?? '') > started;
      const recovered = sample.ok === true && fresh && receipt <= now.getTime();
      const result = (detail: string): Result => ({ line: `[ladder] ${graph} ${detail}` });
      const update = (status: string, detail: string) => {
        db.run('UPDATE guardian_dr_repairs SET status=?, detail=? WHERE graph=? AND at=?', [status, detail, graph, last!.at]);
        last!.status = status;
        last!.detail = detail;
      };
      if (last && recovered && last.status !== 'verified'
        && now.getTime() >= Math.max(last.deadline, started + policy.remeasureMin * 60_000)) {
        update('verified', new Date(receipt).toISOString());
        return result(`verified ledger ${last.detail}`);
      }
      const failures = () => {
        let n = 0;
        for (const row of rows) { if (row.status !== 'failed') break; n++; }
        return n;
      };
      const failed = (): Result => {
        const r = result(`failed: ${rows[0]!.detail}`);
        if (failures() >= policy.drCardAfter) r.card = `fire:guardian:dr:${graph}:${rows[0]!.at}`;
        return r;
      };
      if (last?.status === 'pending') {
        if (now.getTime() < last.deadline) return result('awaiting ledger');
        update('failed', 'no successful ledger receipt by deadline');
        if (failures() >= policy.drCardAfter) return failed();
      }
      if (!due) return null;
      if (last?.status === 'failed' && last.day === day && failures() >= policy.drCardAfter) return failed();
      if (last?.status !== 'revived' && rows.filter(r => r.day === day).length >= policy.drDailyCap) return result('daily cap reached');
      if (last && now.getTime() - Date.parse(last.at) < policy.remeasureMin * 60_000) return result('waiting to remeasure');
      if (last?.status === 'revived' && protectedTime) return result('waiting for release window to close');
      const active = db.query(`SELECT window FROM graph_trigger_fires WHERE graph_id=?
        AND status IN ('running','dispatched','retry-wait') LIMIT 1`).get(graph);
      const trigger = db.query('SELECT stage, decl_json FROM graph_trigger_registry WHERE graph_id=?')
        .get(graph) as { stage: string; decl_json: string } | null;
      let status = 'failed';
      let detail = 'trigger missing or not live';
      let deadline = now.getTime();
      if (trigger) {
        const stage = golden ? reviveTrigger(db, graph, now).stage : trigger.stage;
        if (stage === 'live' && active) return result('trigger already active');
        if (stage === 'live' && protectedTime) {
          status = 'revived';
          detail = 'revived for scheduled bake';
        } else if (stage === 'live') {
          const fire = requestFire(db, graph, now, '[ladder] ' + item.id);
          if (fire) {
            status = 'pending';
            detail = 'queued ' + fire.window;
            const { goalDeadlineMin } = JSON.parse(trigger.decl_json);
            deadline += Math.max(policy.remeasureMin, Number(goalDeadlineMin) || 0) * 60_000;
          } else detail = 'fire refused';
        }
      }
      if (last?.status === 'revived') {
        db.run('UPDATE guardian_dr_repairs SET at=?, day=?, status=?, detail=?, deadline=?, baseline=? WHERE graph=? AND at=?',
          [at, day, status, detail, deadline, baseline, graph, last.at]);
        rows.shift();
      } else {
        db.run('INSERT INTO guardian_dr_repairs VALUES (?,?,?,?,?,?,?)', [graph, at, day, status, detail, deadline, baseline]);
      }
      rows.unshift({ at, day, status, detail, deadline, baseline });
      return status === 'failed' ? failed() : result(detail);
    }).immediate();
  } finally { db.close(); }
}
