// kit/elan-organ/aggregate-package — aggregate@1 over artifact envelopes, the captain's organ move (ELAN-ORGAN-AGGREGATE-CHECK · 0.4.5 P0).
// S: a live organ's department Elans each hand in an artifact (elan-artifact@1 envelope · facts like booth_area_m2).
// C: the 12-03 demo merged them and checked «do the numbers agree» in its own script — no declaration, no decision, no rework path.
// Q: can the captain merge the parts per a YAML package schema, run declared consistency checks, and on a conflict decide (Jev)
//    whether the owner department redoes its part — with no organ-specific code?
// A: organ.yaml `package:` (`aggregate:` = the dev-mission captain's file/unit checks · aggregate.ts #42334) → `compileAggregateGraph` (frame graphs/loop-agents/_organs/aggregate-frame.yaml) → runGraph: aggregate
//    (agent) → check-<id> (judge = verify node, one per check) → conflict → decide (judge · Jev site elan.organ.aggregate-conflict ·
//    fence ask-owner) → reassign | accepted | ask-owner | package-ok | missing. The live driver turns `reassign` into a rework unit.
// 세 얼굴: 관측 = runner path ⊕ checks ⊕ moves ⊕ organ-event@1 (aggregate · consistency-check · signal.sent fix · conflict-resolved) /
//          판단 근거 = the YAML schema ⊕ artifact facts ⊕ Jev / 수복과 인계 = reassign with both values · ask the owner when the decision
//          is unavailable or the reassign budget is spent (never a silent accept).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import type { ElanDecision, ElanDecisionInput } from '../elan-resident/decide.js';

import type { ArtifactEnvelope } from './artifact.js';
type Op = 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte';
export interface AggregateSpec {
  package: { id: string; title: string; parts: { role: string; artifact: string; required: boolean }[] };
  checks: { id: string; label: string; left: string; op: Op; right: string; owner: string; tolerance?: number }[];
  conflict: { site: string; maxReassign: number };
}
export type AggregateMoveKind = 'aggregate' | 'consistency-check' | 'conflict' | 'decide' | 'reassign' | 'conflict-resolved';
export interface AggregateMove { kind: AggregateMoveKind; by: 'captain'; why: string; units?: string[] }
export interface AggregateResult {
  outcome: 'package-ok' | 'reassign' | 'accepted' | 'ask-owner' | 'missing'; path: string[];
  package: { id: string; title: string; parts: ArtifactEnvelope[] };
  checks: { id: string; label: string; ok: boolean; detail: string }[];
  conflict?: { check: string; choice: string; path: string; why: string };
  reassign?: { role: string; note: string }; moves: AggregateMove[]; missing?: string[];
  reassignCount?: number;
}
const obj = (v: unknown): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};
const word = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const idPattern = /^[a-zA-Z0-9_-]+$/;
export function parseAggregateSpec(raw: unknown, policies: Record<string, unknown>): { spec: AggregateSpec | null; errors: string[] } {
  const errors: string[] = []; const source = obj(raw); const a = obj(source.aggregate ?? raw); const p = obj(a.package); const c = obj(a.conflict);
  const text = (v: unknown, field: string): string => { if (!word(v)) { errors.push(`${field}: required text`); return ''; } return v; };
  const knob = (v: unknown, field: string): number => {
    if (typeof v !== 'string' || !/^\$policies\.[a-zA-Z0-9_-]+$/.test(v)) { errors.push(`${field}: expected $policies reference`); return 0; }
    const n = policies[v.slice(10)]; if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) { errors.push(`${field}: policy must be a finite nonnegative number`); return 0; } return n;
  };
  const packageId = text(p.id, 'aggregate.package.id'); const title = text(p.title, 'aggregate.package.title');
  if (!Array.isArray(p.parts) || !p.parts.length) errors.push('aggregate.package.parts: required nonempty array');
  const parts: AggregateSpec['package']['parts'] = (Array.isArray(p.parts) ? p.parts : []).map((v: unknown, i: number) => {
    const x = obj(v); const field = `aggregate.package.parts[${i}]`; const role = text(x.role, `${field}.role`); const artifact = text(x.artifact, `${field}.artifact`);
    if (role && !idPattern.test(role)) errors.push(`${field}.role: invalid identifier`);
    if (artifact && !/^[^.\s]+\.[^.\s]+$/.test(artifact)) errors.push(`${field}.artifact: expected department.name`);
    if (typeof x.required !== 'boolean') errors.push(`${field}.required: expected boolean`);
    return { role, artifact, required: x.required === true };
  });
  if (new Set(parts.map(x => x.artifact)).size !== parts.length) errors.push('aggregate.package.parts: duplicate artifact');
  if (!Array.isArray(a.checks)) errors.push('aggregate.checks: expected array');
  const checks: AggregateSpec['checks'] = (Array.isArray(a.checks) ? a.checks : []).map((v: unknown, i: number) => {
    const x = obj(v); const f = `aggregate.checks[${i}]`; const id = text(x.id, `${f}.id`); const label = text(x.label, `${f}.label`);
    if (id && !idPattern.test(id)) errors.push(`${f}.id: invalid identifier`);
    const left = text(x.left, `${f}.left`); const right = text(x.right, `${f}.right`);
    for (const [key, ref] of [['left', left], ['right', right]]) if (ref) {
      const seg = ref.split('.'); if (seg.length < 3 || seg.some(s => !s)) errors.push(`${f}.${key}: expected artifact.fact`);
      else if (!parts.some(part => part.artifact === seg.slice(0, 2).join('.'))) errors.push(`${f}.${key}: artifact not in package.parts`);
    }
    const op = text(x.op, `${f}.op`); if (!['eq', 'ne', 'lt', 'lte', 'gt', 'gte'].includes(op)) errors.push(`${f}.op: unknown operator`);
    const owner = text(x.owner, `${f}.owner`); if (owner && !parts.some(part => part.role === owner)) errors.push(`${f}.owner: not a part role`);
    return { id, label, left, right, op: op as Op, owner, ...(x.tolerance === undefined ? {} : { tolerance: knob(x.tolerance, `${f}.tolerance`) }) };
  });
  if (new Set(checks.map(x => x.id)).size !== checks.length) errors.push('aggregate.checks: duplicate id');
  const site = text(c.site, 'aggregate.conflict.site'); const maxReassign = knob(c.max_reassign, 'aggregate.conflict.max_reassign');
  if (!Number.isInteger(maxReassign)) errors.push('aggregate.conflict.max_reassign: expected integer');
  return { spec: errors.length ? null : { package: { id: packageId, title, parts }, checks, conflict: { site, maxReassign } }, errors };
}
const frame = () => parse(readFileSync(resolve(import.meta.dir, '../../../graphs/loop-agents/_organs/aggregate-frame.yaml'), 'utf8'));
export function compileAggregateGraph(spec: AggregateSpec): string {
  const f = frame(); const nodes: any[] = [ { node_id: f.aggregate.node, kind: 'agent', recipe: f.aggregate.recipe, max_visits: 1 } ];
  const edges: any[] = [{ from: f.aggregate.node, on: 'outcome', map: { ok: spec.checks.length ? `${f.check.prefix}${spec.checks[0]!.id}` : 'package-ok', missing: 'missing' } }];
  spec.checks.forEach((c, i) => { const id = `${f.check.prefix}${c.id}`; nodes.push({ node_id: id, kind: 'judge', recipe: f.check.recipe, max_visits: 1 }); edges.push({ from: id, on: 'outcome', map: { ok: spec.checks[i + 1] ? `${f.check.prefix}${spec.checks[i + 1]!.id}` : 'package-ok', fail: f.conflict.node } }); });
  nodes.push({ node_id: f.conflict.node, kind: 'agent', recipe: f.conflict.recipe, max_visits: 1 }, { node_id: f.decide.node, kind: 'judge', recipe: f.decide.recipe, max_visits: 1 });
  edges.push({ from: f.conflict.node, on: 'outcome', map: { ok: f.decide.node } }, { from: f.decide.node, on: 'outcome', map: { reassign: 'reassign', accepted: 'accepted', 'ask-owner': 'ask-owner' } });
  for (const t of f.terminals) nodes.push({ node_id: t.node_id, kind: t.kind, recipe: 'none', max_visits: 1 });
  return stringify({ graph_id: f.graph_id, version: 1, entry_node: f.aggregate.node, terminal_nodes: f.terminals.map((t: any) => t.node_id), terminal_status: Object.fromEntries(f.terminals.map((t: any) => [t.node_id, t.status])), nodes, edges });
}
export async function runAggregate(input: { spec: AggregateSpec; parts: Record<string, ArtifactEnvelope[]>; decide?: (input: ElanDecisionInput) => Promise<ElanDecision>; root: string; runId: string; prior?: AggregateResult }): Promise<AggregateResult> {
  const { spec } = input; const f = frame(); const result: AggregateResult = { outcome: 'missing', path: [], package: { id: spec.package.id, title: spec.package.title, parts: [] }, checks: [], moves: [], reassignCount: input.prior?.reassignCount ?? 0 };
  const move = (kind: AggregateMoveKind, why: string, units?: string[]) => result.moves.push({ kind, by: 'captain', why, ...(units ? { units } : {}) });
  const dir = join(input.root, 'organ-graphs', createHash('sha256').update(input.runId).digest('hex')); mkdirSync(dir, { recursive: true }); const graphPath = join(dir, 'aggregate.yaml');
  const { runGraph } = await import('../../graph-runner/runner.js');
  writeFileSync(graphPath, compileAggregateGraph(spec)); writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  let failed: AggregateSpec['checks'][number] | undefined;
  const state = await runGraph(graphPath, { runId: input.runId, input: { ask: 'aggregate', context: {}, prior: {} }, quiet: true, deps: { root: input.root, inProcessHandlers: {
    'organ-package': async () => {
      const missing: string[] = [];
      for (const p of spec.package.parts) { const artifact = (input.parts[p.role] ?? []).find(a => a.id === p.artifact && a.producedBy.role === p.role); if (artifact) result.package.parts.push(artifact); else if (p.required) missing.push(p.role); }
      result.missing = missing; move('aggregate', missing.length ? `Missing required parts: ${missing.join(', ')}` : `Merged ${result.package.parts.length} parts`, missing);
      return { ok: true, outcome: missing.length ? 'missing' : 'ok' };
    },
    'organ-check': async (ctx) => {
      const check = spec.checks.find(c => `${f.check.prefix}${c.id}` === ctx.nodeId)!;
      const value = (ref: string) => { const [dept, name, ...key] = ref.split('.'); return result.package.parts.find(a => a.id === `${dept}.${name}`)?.facts[key.join('.')]; };
      const l = value(check.left), r = value(check.right); let ok = false;
      if (l !== undefined && r !== undefined && typeof l === typeof r) {
        if (typeof l === 'number' && typeof r === 'number' && Number.isFinite(l) && Number.isFinite(r)) { const d = l - r, t = check.tolerance ?? 0; ok = ({ eq: Math.abs(d) <= t, ne: Math.abs(d) > t, lt: d < -t, lte: d <= t, gt: d > t, gte: d >= -t })[check.op]; }
        else if (check.tolerance === undefined && (check.op === 'eq' || check.op === 'ne')) ok = check.op === 'eq' ? l === r : l !== r;
      }
      const detail = `${check.left} = ${l === undefined ? 'missing' : JSON.stringify(l)} ${check.op} ${check.right} = ${r === undefined ? 'missing' : JSON.stringify(r)}`;
      result.checks.push({ id: check.id, label: check.label, ok, detail }); move('consistency-check', detail, [check.id]); if (!ok) failed = check;
      return { ok: true, outcome: ok ? 'ok' : 'fail' };
    },
    'organ-conflict': async () => { move('conflict', result.checks.at(-1)!.detail, [failed!.id]); return { ok: true, outcome: 'ok' }; },
    'organ-conflict-decide': async () => {
      const check = failed!; const detail = result.checks.at(-1)!.detail; const key = `reassign-${check.owner}`;
      const choices = { [key]: `Ask ${check.owner} to fix ${detail}`, 'accept-with-note': 'Accept the discrepancy with a note', 'ask-owner': 'Ask the owner' };
      const request: ElanDecisionInput = { site: spec.conflict.site, choices, classes: {}, fenceAnswer: 'ask-owner', rule: () => ({ choice: 'ask-owner', why: 'conflict requires owner judgment' }), state: { check, detail } };
      let d: ElanDecision; try { d = input.decide ? await input.decide(request) : { site: request.site, choice: 'ask-owner', path: 'rule-fallback', why: 'decision port unavailable', confidence: null, fenced: [] }; } catch { d = { site: request.site, choice: 'ask-owner', path: 'rule-fallback', why: 'decision port failed', confidence: null, fenced: [] }; }
      if (!Object.hasOwn(choices, d.choice) || (d.choice === key && result.reassignCount! >= spec.conflict.maxReassign)) d = { ...d, choice: 'ask-owner', path: 'rule-fallback', why: 'invalid choice or reassign limit reached' };
      result.conflict = { check: check.id, choice: d.choice, path: d.path, why: d.why }; move('decide', `${d.choice}: ${d.why}`, [check.id]);
      if (d.choice === key) { result.reassign = { role: check.owner, note: `Please fix ${check.label}: ${detail}` }; result.reassignCount!++; move('reassign', result.reassign.note, [check.owner]); return { ok: true, outcome: 'reassign' }; }
      return { ok: true, outcome: d.choice === 'accept-with-note' ? 'accepted' : 'ask-owner' };
    },
  } } });
  result.path = [...state.path]; const last = result.path.at(-1); if (!['package-ok', 'reassign', 'accepted', 'ask-owner', 'missing'].includes(last ?? '')) throw new Error(`aggregate graph stopped before terminal: ${state.status} ${last}`);
  result.outcome = last as AggregateResult['outcome'];
  if (result.outcome === 'package-ok') for (const c of input.prior?.checks ?? []) if (!c.ok && result.checks.some(now => now.id === c.id && now.ok)) move('conflict-resolved', `${c.label} resolved`, [c.id]);
  return result;
}
export function aggregateEvents(result: AggregateResult, ctx: { organ: string; gen: number; at: string; seq0: number }): Record<string, unknown>[] {
  let seq = ctx.seq0; const events: Record<string, unknown>[] = []; const emit = (type: string, fields: Record<string, unknown>) => events.push({ v: 1, seq: ++seq, at: ctx.at, organ: ctx.organ, gen: ctx.gen, type, ...fields });
  emit('aggregate', { into: { id: result.package.id, title: result.package.title, sub: `${result.package.parts.length} parts` }, parts: result.package.parts });
  for (const c of result.checks) emit('consistency-check', { checks: [c] });
  if (result.reassign) emit('signal.sent', { from: 'captain', to: result.reassign.role, text: result.reassign.note, kind: 'fix' });
  for (const m of result.moves) if (m.kind === 'conflict-resolved') emit('conflict-resolved', { check: m.units?.[0], text: m.why });
  return events;
}
