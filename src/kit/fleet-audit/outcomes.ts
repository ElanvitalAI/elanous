// Outcome evidence is independent of the audited organ's KPI claim. Missing reads stay unknown.
// Observe: desk/resource/stage/event ledgers. Judge: auditor-outcomes.yaml. Heal: durable owner/OP deadline cards.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { deskRoot } from '../gate-desk/paths.js';
import { readLatestTable, tailSince } from '../stage-capacity/live.js';
import { selfBreachLogPath } from '../elan-organ/lever-pulls.js';
import type { HostFact } from '../resource-facts/types.js';
import type { FleetReading, FleetVerdict } from './index.js';

export function outcomePolicy() {
  const d = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/auditor-outcomes.yaml'), 'utf8'));
  if (typeof d.op !== 'string' || !d.op.trim() || !d.areas || Object.values(d.areas).some(a => !['guardian', 'land', 'review', 'fleet'].includes(String(a)))) throw new Error('auditor-outcomes: invalid routing');
  const n = (k: string, lo: number, hi: number) => {
    if (!Number.isFinite(d[k])) throw new Error(`auditor-outcomes: invalid ${k}`);
    return Math.min(hi, Math.max(lo, d[k]));
  };
  return { cap: n('failing_score', 0, 49), maxAge: n('facts_max_age_min', 1, 1440), silenceH: n('self_breach_window_h', 24, 168),
    deadline: n('reply_deadline_min', 1, 1440), repeat: n('repeat_min', 2, 100), spread: n('load_spread_max', 0.1, 100),
    fleetMin: n('fleet_placed_min_per_hour', 0, 100000), op: String(d.op), areas: d.areas as Record<string, string> };
}
export type OutcomePolicy = ReturnType<typeof outcomePolicy>;
export interface Evidence { metrics: Record<string, number | null>; breaches: string[]; unknown: string[]; selfRows: number | null }
export interface Outcome { cap: number; reasons: string[]; mismatch: boolean; evidence: Evidence | null }
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const fresh = (at: unknown, now: number, max: number) => typeof at === 'string' && Number.isFinite(Date.parse(at)) && Date.parse(at) <= now && now - Date.parse(at) <= max * 60000;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function readOutcomes(root: string, now: Date, p: OutcomePolicy, hosts: () => readonly HostFact[]): Map<string, Evidence> {
  const out = new Map<string, Evidence>(); const ms = +now;
  const table = readLatestTable(root, ms, p.maxAge);
  for (const [id, area] of Object.entries(p.areas)) {
    const e: Evidence = { metrics: {}, breaches: [], unknown: [], selfRows: null }; out.set(id, e);
    try {
      const tail = tailSince(selfBreachLogPath(root, id), 1048576, ms - p.silenceH * 3600000); // bounded evidence read, 1 MiB
      e.selfRows = tail === null ? 0 : tail.covers ? tail.rows.filter(r => fresh(r.at, ms, p.silenceH * 60)).length : null;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') e.selfRows = 0; }
    const measure = (key: string, value: unknown, breached: (n: number) => boolean) => {
      e.metrics[key] = finite(value) ? value : null;
      if (!finite(value)) e.unknown.push(key); else if (breached(value)) e.breaches.push(key);
    };
    if (area === 'guardian') {
      try {
        const d = json(join(deskRoot(root), 'last-scale.json'));
        if (!fresh(d.at, ms, p.maxAge) || !Array.isArray(d.lanes)) throw new Error('stale desk');
        let waiting = 0;
        for (const l of d.lanes) {
          if (![l.queued, l.room, l.oldestAgeMin, l.targetMin].every(finite)) throw new Error('unmeasured lane');
          if (l.queued > 0 && l.room > 0 && l.oldestAgeMin > l.targetMin) waiting++;
        }
        measure('queued_while_room', waiting, n => n > 0);
      } catch { measure('queued_while_room', null, () => false); }
      try {
        const ready = hosts().filter(h => !h.hq && h.state !== 'retired' && h.state !== 'removed' && h.readiness?.verdict === 'ready' && fresh(h.readiness.at, ms, p.maxAge));
        const loads = ready.filter(h => fresh(h.loadAt ?? h.factsAt, ms, p.maxAge) && finite(h.load1) && finite(h.ncpu) && h.ncpu! > 0).map(h => h.load1! / h.ncpu!);
        measure('load_spread', loads.length && loads.length === ready.length ? Math.max(...loads) - Math.min(...loads) : null, n => n > p.spread);
      } catch { measure('load_spread', null, () => false); }
    } else if (area === 'fleet') {
      try {
        const tail = tailSince(join(root, 'loop-agents', id, 'events.jsonl'), 1048576, ms - 3600000);
        if (!tail?.covers) throw new Error('incomplete fleet window');
        const rows = tail.rows;
        if (!rows.some(r => fresh(r.ts, ms, p.maxAge))) throw new Error('stale fleet events');
        const placed = rows.filter(r => r.kind === 'place-tick' && fresh(r.ts, ms, 60));
        if (!placed.every(r => finite(r.placed))) throw new Error('unmeasured placements');
        measure('placed_per_hour', placed.reduce((n, r) => n + Number(r.placed), 0), n => n < p.fleetMin);
      } catch { measure('placed_per_hour', null, () => false); }
    } else {
      const row = table?.stages.find(s => s.id === area);
      measure(`${area}_per_hour`, row?.value, n => finite(row?.target) && n < row.target);
      if (!finite(row?.target)) e.unknown.push(`${area}_target`);
    }
  }
  return out;
}

export function assessOutcome(r: FleetReading, e: Evidence | undefined, p: OutcomePolicy): Outcome {
  const reasons: string[] = [];
  if (r.kpiState === 'missing' || r.kpiState === 'unknown') reasons.push('KPI unmeasured');
  if (e?.unknown.length) reasons.push(`Independent evidence unmeasured: ${e.unknown.join(', ')}`);
  if (e?.breaches.length) {
    reasons.push(`Area breach: ${e.breaches.join(', ')}`);
    if (e.selfRows === 0) reasons.push(`No self-breach rows in ${p.silenceH}h`);
    if (e.selfRows === null) reasons.push('Self-breach ledger unmeasured');
  }
  if (r.acct?.effectRatio === 0 || (r.ineffectiveRepeat ?? 0) >= p.repeat) reasons.push('Repeated action without effect');
  if (r.id === 'watchers-check' && r.kpiState === 'breach' && r.acted + r.failed + r.refused === 0) reasons.push('Breach with actions 0/0; owner must repair watcher routing');
  return { cap: p.cap, reasons, mismatch: r.kpiState === 'ok' && !!e?.breaches.length, evidence: e ?? null };
}
export function capOutcome(v: FleetVerdict): FleetVerdict {
  const o = v.auditOutcome;
  if (!o?.reasons.length || v.level === 'off') return v;
  return { ...v, score: { ...v.score, total: Math.min(v.score.total, o.cap) }, health: 'sick', outcomeJudged: true,
    flags: [...new Set([...v.flags, ...(o.mismatch ? ['false-green' as const] : ['outcome-failed' as const])])] };
}

export interface Finding { at: string; due: string; sent: string[]; escalated?: boolean; answered?: boolean }
export interface FindingPorts {
  post(key: string, to: string, body: string, kind: string): number | string | null | false;
  answered?(marker: string, owner: string): boolean;
}
export function reportOutcomeFindings(vs: readonly FleetVerdict[], state: Record<string, Finding>, now: Date, p: OutcomePolicy, io: FindingPorts): void {
  for (const v of vs) {
    const o = v.auditOutcome; if (!o || v.level === 'off') continue;
    if (!o.reasons.length) { delete state[v.id]; continue; }
    const f = state[v.id] ??= { at: now.toISOString(), due: new Date(+now + p.deadline * 60000).toISOString(), sent: [] };
    const marker = `outcome:${v.id}:${f.at}`;
    const repeatedDetail = o.reasons.includes('Repeated action without effect') && v.topRefusal ? `; most frequent failure=${v.topRefusal}` : '';
    const body = `[${o.mismatch ? 'FALSE-GREEN' : 'OUTCOME-FAIL'} ${marker}] owner=${v.l0}; action=repair and reply with measured evidence; deadline=${f.due}; score=${v.score.total}; ${o.reasons.join('; ')}${repeatedDetail}; evidence=${JSON.stringify(o.evidence?.metrics ?? {})}`;
    for (const to of new Set([v.l0, p.op])) if (!f.sent.includes(to) && io.post(`${marker}:${to}`, to, body, 'request') !== false) f.sent.push(to);
    if (io.answered?.(marker, v.l0)) f.answered = true;
    if (!f.answered && !f.escalated && +now >= Date.parse(f.due) && f.sent.includes(v.l0)) {
      if (io.post(`${marker}:escalated`, p.op, `Unanswered deadline — ${body}`, 'request') !== false) f.escalated = true;
    }
  }
}
