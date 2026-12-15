// DSP-ACT-HOT-PATH (0.4.16 · OP 12-15 20:2x). DSP's 20:14 tick: act 294.5 s with all six planned actions budget-deferred (acted 0),
// claim_requests_unanswered 16. The act step never reached runAction — its time went to the incident-ledger work in front of it
// (closedLoop: readback failures → raise · the incident clocks; raiseObserved: the observation's incidents). Each of those folds the
// whole incident ledger (cases/incident.jsonl ⊕ .1 .2 .3 · 36 MB · 68k rows) through foldCases, which copied a case's whole history
// for every row — O(n²) in one case: flood:WORK-STIMULUS-PULL carried 57,913 merge notes → 4–13 s per read at HQ load 58
// (read-only replay on a copy: closedLoop ⊕ four raises 51.6 s → 1.1 s). Scene (synthetic ledger · temp universe):
//   C1 · a DSP-card tick over a ledger with one 60,000-note flood case (split over the rotated backups) raises its four observed
//        incidents, fails one overdue readback, climbs its own incident clock and still runs both planned assigns — the incident
//        reads stay linear and last-tick budget.actSteps names closedLoop · raiseObserved · plan · actions · incidentReads ·
//        incidentReadSec · slowestAction;
//   E1 · decision parity — the linear fold gives byte-identical cases to the copy-per-row fold (key order · history · meta) on the
//        fixture, and two identical universes produce the same planned/acted/refused/failed lines and the same incident ledger;
//   U1 · test universe only: a temp state root, the repo DSP card, stub ports — no live ledger, mail store or hand is touched.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { foldCases, type Case, type CaseRow } from '../../../kit/case-ledger/index.js';
import { checkReadbacks, loadIncidentPolicy, readIncidents, readback as registerReadback, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentBody, type AgentPorts, type TickReport } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

const NOTES = 60_000;
const T0 = new Date('2026-12-15T11:07:57.000Z');
const iso = (msAgo: number): string => new Date(T0.getTime() - msAgo).toISOString();
/** An incident meta row (kit/incident IncidentMeta) — overdue deadlines make the incident tick climb DSP's own case. */
const meta = (detector: string, holder: string, deadlineAgoMs: number, count = 1): Record<string, unknown> => ({
  kind: 'incident', severity: 'P1', coordinator: 'OP', step: 0, holder, deadlineAt: iso(deadlineAgoMs), detectors: [detector], ownerBasis: 'named', count, detail: 'fixture' });
const line = (r: Record<string, unknown>): string => `${JSON.stringify({ schema: 'case-ledger/1', ts: r.at, ...r })}\n`;

/** The 12-15 shape: one flood case whose merge notes span the rotated backups ⊕ DSP's own open incidents in the live file. */
export function writeIncidentLedger(stateRoot: string, notes = NOTES): void {
  const dir = join(stateRoot, 'cases'); mkdirSync(dir, { recursive: true });
  const flood = (i: number) => line({ id: 'flood:WORK-STIMULUS-PULL', domain: 'incident', state: 'detected', note: true, at: iso(3_600_000 - i), by: 'WORK-STIMULUS-PULL', why: `merged: WORK-STIMULUS-PULL saw the same fault — ${i}`, meta: { count: i + 2 } });
  const half = Math.floor(notes / 2);
  let older = line({ id: 'flood:WORK-STIMULUS-PULL', domain: 'incident', state: 'detected', at: iso(7_200_000), subject: 'flood', owner: 'OP', slaMin: 60, by: 'WORK-STIMULUS-PULL', why: 'opened', meta: meta('WORK-STIMULUS-PULL', 'OP', -3_600_000) });
  for (let i = 0; i < half; i++) older += flood(i);
  writeFileSync(join(dir, 'incident.jsonl.2'), older);
  let newer = '';
  for (let i = half; i < notes; i++) newer += flood(i);
  writeFileSync(join(dir, 'incident.jsonl.1'), newer);
  let live = '';
  live += line({ id: 'blocked-hands:OP', domain: 'incident', state: 'detected', at: iso(5_400_000), subject: 'blocked', owner: 'OP', slaMin: 60, by: 'DSP', why: 'opened', meta: meta('DSP', 'OP', 600_000) });
  live += line({ id: 'fuel-exhausted:minih:claude', domain: 'incident', state: 'detected', at: iso(1_800_000), subject: 'fuel', owner: 'GUARDIAN', slaMin: 60, by: 'DSP', why: 'opened', meta: meta('DSP', 'GUARDIAN', -1_800_000) });
  for (let i = 0; i < 40; i++) live += line({ id: `loop-stalled:x${i}`, domain: 'incident', state: i % 3 ? 'detected' : 'resolved', at: iso(900_000 + i), subject: 's', owner: 'TC', slaMin: 60, by: 'RUN-DOCTOR', why: 'w', meta: meta('RUN-DOCTOR', 'TC', -600_000) });
  writeFileSync(join(dir, 'incident.jsonl'), live);
}

/** The copy-per-row fold (pre-12-15) — the decision oracle. */
function referenceFold(rows: readonly CaseRow[]): Case[] {
  const by = new Map<string, Case>();
  for (const r of rows) {
    if (!r || typeof r.id !== 'string' || !r.state) continue;
    const prev = by.get(r.id);
    if (r.note) { if (prev) by.set(r.id, { ...prev, updatedAt: r.at, meta: { ...prev.meta, ...(r.meta ?? {}) }, history: [...prev.history, { state: prev.state, at: r.at, by: r.by, why: r.why, note: true }] }); continue; }
    if (r.state === 'detected') by.set(r.id, { id: r.id, domain: r.domain, subject: r.subject ?? prev?.subject ?? r.id, owner: r.owner ?? prev?.owner ?? '?', slaMin: r.slaMin ?? prev?.slaMin ?? 60, state: 'detected', detectedAt: r.at, updatedAt: r.at, meta: { ...(r.meta ?? {}) }, history: [...(prev?.history ?? []), { state: r.state, at: r.at, by: r.by, why: r.why }] });
    else if (prev) by.set(r.id, { ...prev, state: r.state, updatedAt: r.at, meta: { ...prev.meta, ...(r.meta ?? {}) }, history: [...prev.history, { state: r.state, at: r.at, by: r.by, why: r.why }] });
  }
  return [...by.values()];
}

/** A DSP-shaped body: the observation carries DSP's incidents (as hand-steward raises them) · the plan is two assigns. */
function dspBody(ran: string[]): AgentBody {
  return {
    observe: () => ({ kpi: 2, subjects: [{ id: 'RDY-1@HAND-20', kind: 'cell', summary: 'ready' }, { id: 'RDY-2@HAND-21', kind: 'cell', summary: 'ready' }], facts: ['쉬는 손 2 · 준비 칸 2'],
      incidents: [
        { key: 'assign-failure:idle-hands-with-ready-cells', owner: 'GUARDIAN', detail: '증설이 아니라 배정 실패 — 쉬는 손 2 · 준비 칸 2' },
        { key: 'blocked-hands:OP', owner: 'OP', detail: 'HAND-07 blocked on OP' },
        { key: 'fuel-exhausted:minih:claude', owner: 'GUARDIAN', detail: 'claude fuel exhausted on minih' },
        { key: 'loop-thread-backlog:dsp:assign', owner: 'DSP', detail: 'assign thread over target' },
      ] }),
    plan: () => [{ action: 'assign', target: 'RDY-1@HAND-20', why: 'HAND-20 idle · RDY-1 P1 준비' }, { action: 'assign', target: 'RDY-2@HAND-21', why: 'HAND-21 idle · RDY-2 P1 준비' }],
    actions: { assign: { describe: 'pull hint', run: (target) => { ran.push(target); return { ok: true, line: `hint ${target}`, ref: `cell:${target.split('@')[0]}` }; } } },
  };
}

export interface TickRun { report: TickReport; notices: IncidentNotice[]; ran: string[]; incidents: string; io: IncidentIo }
/** One DSP-card tick in a fresh universe under `root` (synthetic ledger · one overdue DSP readback · stub ports). */
export async function runDspTick(root: string, notes = NOTES): Promise<TickRun> {
  writeIncidentLedger(root, notes);
  const card = loadCard('dsp');
  const notices: IncidentNotice[] = []; const ran: string[] = [];
  const io: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: n => { notices.push(n); } };
  // an overdue «mail seen» receipt from DSP's last act, already past its one retry (no retry action) → the closed loop fails it
  // and raises its incident (unknown probe → «unmeasured:<id>»)
  registerReadback(io, { action: 'mail-seen', target: 'HAND-11', by: 'DSP', ref: 'mail:398877', deadlineMin: 10 }, new Date(T0.getTime() - 3 * 3_600_000));
  checkReadbacks(io, new Date(T0.getTime() - 2 * 3_600_000), () => null, { by: 'DSP' });
  const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => undefined, llm: null, incidents: io };
  const report = await tickAgent(card, dspBody(ran), ports, T0);
  return { report, notices, ran, incidents: JSON.stringify(readIncidents(io)), io };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-DSP-ACT-HOT-PATH-PROOF',
  title: 'DSP act: incident-ledger folds stay linear · act sections in last-tick · same decisions',
  async run(ctx) {
    const fails: string[] = [];
    // ── E1 · fold parity on the fixture ledger (every row of the rotated backups ⊕ the live file) ──
    const parity = join(ctx.universeRoot, 'parity'); writeIncidentLedger(parity);
    const rows: CaseRow[] = [];
    for (const s of ['.2', '.1', '']) for (const l of readFileSync(join(parity, 'cases', `incident.jsonl${s}`), 'utf8').split('\n')) if (l.trim()) rows.push(JSON.parse(l) as CaseRow);
    const t0 = performance.now(); const linear = JSON.stringify(foldCases(rows)); const foldMs = performance.now() - t0;
    const sample = rows.slice(0, 2).concat(rows.slice(-45)); // the oracle is quadratic on the flood case — compare it on a slice ⊕ the full live file
    if (JSON.stringify(foldCases(sample)) !== JSON.stringify(referenceFold(sample))) fails.push('linear fold differs from the copy-per-row fold (slice)');
    const small = rows.filter(r => r.id !== 'flood:WORK-STIMULUS-PULL').concat(rows.filter(r => r.id === 'flood:WORK-STIMULUS-PULL').slice(0, 3_000));
    if (JSON.stringify(foldCases(small)) !== JSON.stringify(referenceFold(small))) fails.push('linear fold differs from the copy-per-row fold (3,000-note flood ⊕ live file)');
    const flood = (JSON.parse(linear) as Case[]).find(c => c.id === 'flood:WORK-STIMULUS-PULL');
    if (flood?.history.length !== NOTES + 1 || flood.meta.count !== NOTES + 1) fails.push(`flood case folded wrong: history ${flood?.history.length} · count ${String(flood?.meta.count)}`);
    if (!(foldMs < 1_500)) fails.push(`a ${NOTES}-note case folds in ${Math.round(foldMs)} ms (linear: tens of ms · copy-per-row: seconds)`);

    // ── C1 · the DSP-card tick over the heavy ledger ──
    const a = await runDspTick(join(ctx.universeRoot, 'a'));
    const steps = a.report.budget?.actSteps;
    if (!steps) fails.push(`last-tick budget.actSteps missing: ${JSON.stringify(a.report.budget ?? null)}`);
    else {
      for (const k of ['closedLoop', 'raiseObserved', 'plan', 'actions', 'incidentReads', 'incidentReadSec'] as const) if (typeof steps[k] !== 'number') fails.push(`actSteps.${k} not a number: ${JSON.stringify(steps)}`);
      if (!(steps.incidentReads >= 6)) fails.push(`the act did ${steps.incidentReads} incident reads (fixture expects ≥ 6: readback fail ⊕ clock ⊕ 4 raises) — the scene no longer exercises the hot path`);
      if (!(steps.incidentReadSec < 4)) fails.push(`incident reads took ${steps.incidentReadSec} s over ${steps.incidentReads} reads of a ${NOTES}-note case (copy-per-row fold)`);
      if (!/^assign:RDY-[12]@HAND-2[01] \d+(\.\d)?s$/u.test(steps.slowestAction ?? '')) fails.push(`actSteps.slowestAction: ${JSON.stringify(steps.slowestAction ?? null)}`);
    }
    if (!((a.report.budget?.phases.act ?? Infinity) < 10)) fails.push(`act phase ${a.report.budget?.phases.act} s`);
    if (a.report.budget?.deferred.includes('act')) fails.push(`act budget-deferred: ${JSON.stringify(a.report.budget.deferred)}`);
    if (JSON.stringify(a.report.acted) !== JSON.stringify(['assign:RDY-1@HAND-20', 'assign:RDY-2@HAND-21'])) fails.push(`acted ${JSON.stringify(a.report.acted)} (both assigns must run)`);
    const after = JSON.parse(a.incidents) as Array<{ key: string; meta: { detectors: string[]; count: number; step: number } }>;
    const byKey = new Map(after.map(i => [i.key, i]));
    if (byKey.get('blocked-hands:OP')?.meta.count !== 2) fails.push(`blocked-hands:OP not merged once: ${JSON.stringify(byKey.get('blocked-hands:OP')?.meta ?? null)}`);
    if (!byKey.has('assign-failure:idle-hands-with-ready-cells') || !byKey.has('loop-thread-backlog:dsp:assign')) fails.push('new observed incidents not opened');
    if (!byKey.has('unmeasured:mail-seen:HAND-11:mail:398877')) fails.push(`overdue readback raised no incident: ${[...byKey.keys()].filter(k => /^(readback|unmeasured):/u.test(k)).join(',') || '-'}`);
    if (JSON.stringify(a.report.readback?.failed ?? []) !== JSON.stringify(['mail-seen:HAND-11:mail:398877'])) fails.push(`closed loop failed ${JSON.stringify(a.report.readback ?? null)}`);
    if (!((byKey.get('blocked-hands:OP')?.meta.step ?? 0) >= 1)) fails.push('DSP\'s overdue incident clock did not climb');

    // ── E1 · two identical universes → the same decisions and the same ledger ──
    const b = await runDspTick(join(ctx.universeRoot, 'b'));
    const decided = (r: TickReport) => JSON.stringify({ planned: r.planned, acted: r.acted, refused: r.refused, failed: r.failed, readback: r.readback, escalated: r.escalated });
    if (decided(a.report) !== decided(b.report)) fails.push(`decisions differ across identical universes:\n${decided(a.report)}\n${decided(b.report)}`);
    const noRoot = (s: string, root: string) => s.split(root).join('<root>');
    if (noRoot(a.incidents, a.io.stateRoot) !== noRoot(b.incidents, b.io.stateRoot)) fails.push('incident ledgers differ across identical universes');
    if (JSON.stringify(a.notices.map(n => `${n.kind}:${n.to}:${n.key}`)) !== JSON.stringify(b.notices.map(n => `${n.kind}:${n.to}:${n.key}`))) fails.push('incident notices differ across identical universes');

    ctx.recorder.event('dsp.act.hot-path', { foldMs: Math.round(foldMs), actSteps: steps ?? null, act: a.report.budget?.phases.act ?? null, acted: a.report.acted, notices: a.notices.length });
    return fails.length ? { ok: false, diff: fails.join('\n') } : { ok: true };
  },
}];
