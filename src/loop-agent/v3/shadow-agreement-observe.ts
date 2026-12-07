// SHADOW-AGREEMENT-OBSERVE — generic coordinator shadow observer (no agent-specific TS).
// Reads actual decisions from canonical federation mail + land + repair ledgers; one coordinator-grade batch prediction per tick;
// appends immutable comparison rows and atomically projects the bounded window to shadow-agreement.json for agent.yaml KPIs.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { evaluateShadowAgreement, type ShadowDecisionRecord, type ShadowAgreementReport } from './shadow-agreement.js';
import type { AgentShadowAgreementSpec } from './agent-yaml.js';

export const SHADOW_ACTIONS = ['approve', 'reject', 'wait', 'retry', 'rework', 'escalate', 'merge', 'close', 'hold', 'other'] as const;
export type ShadowAction = typeof SHADOW_ACTIONS[number];
export interface ActualDecision extends ShadowDecisionRecord { readonly at: string; readonly source: string; readonly excerpt: string }
export interface ShadowObservation extends ActualDecision { readonly shadowDecision: ShadowAction }
export interface ShadowDecisionLlm { complete(system: string, user: string): Promise<{ text: string; model: string }> }
export interface ShadowObserverDeps {
  readonly stateRoot: string;
  readonly home: string;
  readonly targetSeat: string;
  readonly spec: AgentShadowAgreementSpec;
  readonly now?: () => Date;
  readonly mailDb?: Database;
  readonly landLedgerPath?: string;
  readonly repairLanePath?: string;
  readonly llm: ShadowDecisionLlm;
}

const parseJson = <T>(s: string): T | null => { try { return JSON.parse(s) as T; } catch { return null; } };
const text = (v: unknown): string => typeof v === 'string' ? v : '';
const lower = (s: string): string => s.normalize('NFKC').toLowerCase();
function sourceCategory(kind: string, spec: AgentShadowAgreementSpec): string | null {
  return spec.sources.find(s => s.kind === kind)?.category ?? null;
}
function canonicalAction(s: string): ShadowAction {
  const v = lower(s);
  if (/\b(?:merge|merged|land|landed)\b|착지|병합/u.test(v)) return 'merge';
  if (/\b(?:reject|refuse|refused|decline)\b|거부|반려/u.test(v)) return 'reject';
  if (/\b(?:approve|accept)\b|승인|수용|채택/u.test(v)) return 'approve';
  if (/\b(?:rework|repair)\b|수리|재작업|수정/u.test(v)) return 'rework';
  if (/\b(?:retry|rerun)\b|재시도|재실행/u.test(v)) return 'retry';
  if (/\b(?:escalate|L0)\b|상향|상신|올림/u.test(v)) return 'escalate';
  if (/\b(?:close|closed)\b|닫기|종결/u.test(v)) return 'close';
  if (/\b(?:hold|freeze)\b|보류|동결/u.test(v)) return 'hold';
  if (/\b(?:wait|waiting)\b|대기|기다림/u.test(v)) return 'wait';
  return 'other';
}
function mailCategory(body: string, spec: AgentShadowAgreementSpec): { category: string | null; owner?: string } {
  const v = lower(body);
  if (/\b(?:assign|assignment|claim|hint|claim-for|hint-hand)\b|배정|할당|인수/u.test(v)) {
    const owner = spec.outOfScopeOwners.assign;
    return { category: 'assign', ...(owner ? { owner } : {}) };
  }
  const declared = v.match(/^category[ \t]*:[ \t]*([a-z][a-z0-9-]*)[ \t]*$/mu)?.[1];
  if (declared) return { category: spec.inScopeCategories.includes(declared) ? declared : null };
  if (/\b(?:repair|rework|conflict|fix)\b|수리|재작업|충돌|수정/u.test(v)) return { category: spec.inScopeCategories.includes('repair') ? 'repair' : null };
  if (/\b(?:land|landing|merge|pregate)\b|착지|병합|영수/u.test(v)) return { category: spec.inScopeCategories.includes('landing') ? 'landing' : null };
  if (/\b(?:tech|technical)\b|코드|기술|설계|구현|검토/u.test(v)) return { category: spec.inScopeCategories.includes('tech') ? 'tech' : null };
  return { category: null };
}
function mailAction(body: string): ShadowAction {
  const decisionLine = body.match(/(?:결정|판정|처분|decision|action)\s*[:：=]\s*([^\n.]+)/iu)?.[1];
  return decisionLine ? canonicalAction(decisionLine) : 'other';
}
function redactMailDecision(body: string): string {
  return body.replace(/((?:결정|판정|처분|decision|action)\s*[:：=]\s*)[^\n.]*/giu, '$1[redacted]').slice(0, 1000);
}
function redactLedgerDecision(r: Record<string, unknown>): string {
  const { event: _event, action: _action, result: _result, outcome: _outcome, decision: _decision, verdict: _verdict, ...evidence } = r;
  return JSON.stringify(evidence).slice(0, 1000);
}
function readJsonLines(path: string): Array<Record<string, unknown>> {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').flatMap(line => {
    if (!line.trim()) return [];
    const r = parseJson<Record<string, unknown>>(line);
    return r ? [r] : [];
  });
}
function inWindow(at: string, sinceMs: number): boolean { const t = Date.parse(at); return Number.isFinite(t) && t >= sinceMs; }

export function loadActualDecisions(o: Omit<ShadowObserverDeps, 'llm'>): ActualDecision[] {
  const now = (o.now ?? (() => new Date()))();
  const sinceMs = now.getTime() - o.spec.windowH * 3_600_000;
  const rows: ActualDecision[] = [];
  const seen = new Set<string>();
  const add = (r: ActualDecision) => {
    if (!inWindow(r.at, sinceMs) || seen.has(r.id)) return;
    seen.add(r.id); rows.push(r);
  };
  if (o.mailDb) {
    const mailSource = sourceCategory('seat-mail', o.spec);
    if (mailSource) {
      const mails = o.mailDb.query(`SELECT id, created_at, body, kind, intent, refs_json FROM msg_messages WHERE upper(sender)=? AND lower(kind)='decision' AND lower(intent)='decision' AND created_at>=? ORDER BY id DESC LIMIT 500`)
        .all(o.targetSeat.toUpperCase(), new Date(sinceMs).toISOString()) as Array<{ id: number; created_at: string; body: string; kind: string | null; intent: string | null; refs_json: string | null }>;
      for (const m of mails) {
        const body = text(m.body).slice(0, 1000);
        const picked = mailCategory(body, o.spec);
        if (!picked.category) continue;
        const category = picked.category;
        const actualDecision = mailAction(body);
        add({ id: `mail:${m.id}`, category, actualDecision, shadowDecision: actualDecision, ...(picked.owner ? { attributedOwner: picked.owner } : {}), at: m.created_at, source: 'seat-mail', excerpt: redactMailDecision(body) });
      }
    }
  }
  const landCategory = sourceCategory('land-ledger', o.spec);
  if (landCategory) for (const r of readJsonLines(o.landLedgerPath ?? join(o.stateRoot, 'land-graph', 'ledger.jsonl'))) {
    const event = text(r.event); const action = text(r.action); const at = text(r.at);
    if (!['decision', 'landed', 'refused'].includes(event)) continue;
    const actualDecision: ShadowAction = event === 'landed' ? 'merge' : event === 'refused' ? 'reject' : canonicalAction(action || event);
    const id = `land:${String(r.pr ?? '')}:${text(r.head)}:${event}:${at}`;
    add({ id, category: landCategory, actualDecision, shadowDecision: actualDecision, at, source: 'land-ledger', excerpt: redactLedgerDecision(r) });
  }
  const repairCategory = sourceCategory('repair-lane', o.spec);
  if (repairCategory) for (const r of readJsonLines(o.repairLanePath ?? join(o.stateRoot, 'land-graph', 'repair-lane.jsonl'))) {
    const at = text(r.at); const result = text(r.result);
    if (!['repaired', 'rework', 'failed', 'unrepairable', 'vanished'].includes(result)) continue;
    const actualDecision: ShadowAction = result === 'repaired' ? 'approve' : result === 'rework' ? 'rework'
      : result === 'failed' ? 'reject' : result === 'unrepairable' ? 'escalate' : 'close';
    const id = `repair:${String(r.pr ?? '')}:${text(r.head)}:${result}:${at}`;
    add({ id, category: repairCategory, actualDecision, shadowDecision: actualDecision, at, source: 'repair-lane', excerpt: redactLedgerDecision(r) });
  }
  return rows.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

function parseShadowActions(raw: string, ids: readonly string[]): Map<string, ShadowAction> {
  const json = raw.match(/\{[\s\S]*\}/u)?.[0];
  if (!json) throw new Error('shadow-agreement LLM response has no JSON object');
  const parsed = parseJson<unknown>(json);
  const rows = parsed && typeof parsed === 'object' && Array.isArray((parsed as { decisions?: unknown }).decisions)
    ? (parsed as { decisions: Array<{ id?: unknown; action?: unknown }> }).decisions : null;
  if (!rows) throw new Error('shadow-agreement LLM response must contain decisions[]');
  const out = new Map<string, ShadowAction>();
  for (const r of rows) {
    if (typeof r.id !== 'string' || !ids.includes(r.id) || typeof r.action !== 'string' || !(SHADOW_ACTIONS as readonly string[]).includes(r.action)) continue;
    out.set(r.id, r.action as ShadowAction);
  }
  if (out.size !== ids.length) throw new Error(`shadow-agreement LLM returned ${out.size}/${ids.length} valid decisions`);
  return out;
}
export function parseShadowActionsForTest(raw: string, ids: readonly string[]): Map<string, ShadowAction> { return parseShadowActions(raw, ids); }

function makeReport(rows: readonly ShadowObservation[], spec: AgentShadowAgreementSpec): ShadowAgreementReport {
  return evaluateShadowAgreement(rows, {
    inScopeCategories: spec.inScopeCategories,
    outOfScopeOwnerByCategory: spec.outOfScopeOwners,
    minSamples: spec.minSamples,
    goLiveThreshold: spec.agreementMinPct / 100,
  });
}

/** One batch = at most maxPerTick coordinator voice calls (currently one) · live records only, no synthetic fixtures. */
export async function shadowAgreementObserve(o: ShadowObserverDeps): Promise<{ report: ShadowAgreementReport; observed: number; skipped: number; model: string }> {
  const now = (o.now ?? (() => new Date()))();
  const decisions = loadActualDecisions(o);
  const home = o.home;
  mkdirSync(home, { recursive: true });
  const jsonl = join(home, 'shadow-agreement.jsonl');
  const out = join(home, 'shadow-agreement.json');
  const prior = readJsonLines(jsonl);
  const known = new Set(prior.map(r => text(r.id)));
  const previous = existsSync(out) ? parseJson<{ lastModelAt?: string; model?: string }>(readFileSync(out, 'utf8')) : null;
  const lastModelAt = Date.parse(text(previous?.lastModelAt));
  const canCallModel = !Number.isFinite(lastModelAt) || now.getTime() - lastModelAt >= o.spec.minModelIntervalMin * 60_000;
  const unseen = decisions.filter(r => !known.has(r.id));
  const inScopeCandidates = unseen.filter(r => o.spec.inScopeCategories.includes(r.category) && !r.attributedOwner);
  const inScopePending = canCallModel ? inScopeCandidates.slice(-o.spec.maxPerTick) : [];
  const outScopeCandidates = unseen.filter(r => !o.spec.inScopeCategories.includes(r.category) || Boolean(r.attributedOwner));
  const outScopeCapacity = Math.max(0, o.spec.maxPerTick - inScopePending.length);
  const outOfScopePending = outScopeCapacity ? outScopeCandidates.slice(-outScopeCapacity) : [];
  const pending = [...inScopePending, ...outOfScopePending].sort((a, b) => a.at.localeCompare(b.at));
  let model = 'none';
  let modelAt = text(previous?.lastModelAt) || undefined;
  let shadows = new Map<string, ShadowAction>();
  if (inScopePending.length) {
    const system = `You are a cautious shadow observer for ${o.targetSeat}. Predict what the coordinator's recorded decision should have been from the evidence, independently. Return JSON only: {"decisions":[{"id":"...","action":"approve|reject|wait|retry|rework|escalate|merge|close|hold|other"}]}. Do not execute or contact anyone. These records are in scope; if ambiguous use other.`;
    const user = JSON.stringify({ windowHours: o.spec.windowH, inScope: o.spec.inScopeCategories, records: inScopePending.map(r => ({ id: r.id, category: r.category, evidence: r.excerpt })) });
    const answer = await o.llm.complete(system, user);
    model = answer.model;
    modelAt = now.toISOString();
    shadows = parseShadowActions(answer.text, inScopePending.map(r => r.id));
  }
  for (const r of pending) {
    const row: ShadowObservation = { ...r, shadowDecision: shadows.get(r.id) ?? 'other' };
    appendFileSync(jsonl, `${JSON.stringify(row)}\n`);
  }
  const cutoff = now.getTime() - o.spec.windowH * 3_600_000;
  const observations = readJsonLines(jsonl).filter(r => inWindow(text(r.at), cutoff) && typeof r.id === 'string'
    && typeof r.category === 'string' && typeof r.actualDecision === 'string' && typeof r.shadowDecision === 'string') as unknown as ShadowObservation[];
  const report = makeReport(observations, o.spec);
  const payload = { at: now.toISOString(), lastModelAt: modelAt, targetSeat: o.targetSeat, windowH: o.spec.windowH, sourceRows: decisions.length, observed: pending.length,
    skipped: Math.max(0, decisions.length - known.size - pending.length), model, report };
  const tmp = `${out}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`); renameSync(tmp, out);
  return { report, observed: pending.length, skipped: payload.skipped, model };
}

export function shadowAgreementKpiFile(home: string): string { return join(home, 'shadow-agreement.json'); }
