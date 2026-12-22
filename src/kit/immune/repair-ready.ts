import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';
import { isReadyRow } from '../../land-graph/lane-order.js';
import type { LedgerRow } from '../../land-graph/land-graph.js';
import { readTailRows } from '../pipeline-check/probes.js';

// A push starts the cohort. Only subsequent evidence on the exact PR and new head
// counts, including a ready head waiting for capacity or one already landed.
export function repairReadyKpi(root: string, now: number) {
  const unknown = { repair_to_ready_ratio: null, line: 'repair_to_ready_ratio · unmeasured' };
  try {
    const policy = parse(readFileSync(join(policiesDir(), 'immune.yaml'), 'utf8')).repair_lane_patrol;
    const { conversion_window_min: minutes, readiness_tail_kb: kb } = policy;
    if (!Number.isFinite(minutes) || minutes <= 0 || !Number.isFinite(kb) || kb <= 0) return unknown;
    const windowMin = Math.min(minutes, 7 * 24 * 60);
    const since = now - windowMin * 60_000;
    const bytes = Math.min(Math.ceil(kb), 16 * 1024) * 1024;
    function read(file: string) {
      const path = join(root, 'land-graph', file);
      const rows = readTailRows(path, bytes);
      if (statSync(path).size > bytes && !(Date.parse(String(rows[0]?.at)) <= since)) return null;
      return rows;
    }
    const repairs = read('repair-lane.jsonl');
    if (!repairs) return unknown;
    const cohort = new Map<string, number>();
    for (const r of repairs) {
      const at = Date.parse(String(r.at));
      if (r.synthetic || r.result !== 'repaired' || typeof r.newHead !== 'string' || !r.newHead ||
          !Number.isSafeInteger(r.pr) || !(at >= since && at <= now)) continue;
      const key = `${r.pr}@${r.newHead}`;
      cohort.set(key, Math.min(cohort.get(key) ?? at, at));
    }
    if (!cohort.size) return unknown;
    const ledger = read('ledger.jsonl');
    if (!ledger) return unknown;
    const ready = new Set<string>();
    for (const r of ledger) {
      if (r.synthetic || r.mode !== 'live') continue;
      const key = `${r.pr}@${r.head}`;
      const start = cohort.get(key);
      const at = Date.parse(String(r.doneAt ?? r.at));
      if (start === undefined || !(at >= start && at <= now)) continue;
      if (r.event === 'landed' || isReadyRow(r as unknown as LedgerRow)) ready.add(key);
    }
    const ratio = ready.size / cohort.size;
    return {
      repair_to_ready_ratio: ratio,
      line: `repair_to_ready_ratio · ${ratio.toFixed(3)} · ${ready.size}/${cohort.size} repaired heads ready in ${windowMin} min`,
    };
  } catch { return unknown; }
}
