// kit/qa-ledger · policy — graphs/policies/qa-retro.yaml (the ledger's sources ⊕ the retro's numbers). Pure read · a missing
// or unreadable file throws with the path (the graph body's goal deadline reports it to the trigger owner).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export const QA_RETRO_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/qa-retro.yaml');

export interface QaRetroPolicy {
  readonly ledger: {
    readonly cos: readonly string[]; readonly docPrefixes: readonly string[];
    readonly mail: { readonly kinds: readonly string[]; readonly requestKinds: readonly string[]; readonly requestIntents: readonly string[]; readonly upTo: readonly string[] };
    readonly block: { readonly kinds: readonly string[]; readonly noAnswerResumes: readonly string[]; readonly autoResumes: readonly string[] };
    readonly judge: { readonly cases: string; readonly refusedKinds: readonly string[]; readonly signKinds: readonly string[] };
    readonly land: { readonly ledger: string; readonly refusedEvents: readonly string[]; readonly answerEvents: readonly string[]; readonly door: string };
    readonly tailLines: number;
  };
  readonly retro: {
    readonly windowH: number; readonly topPatterns: number; readonly promoteMin: number; readonly sameAnswerShareMin: number;
    readonly upstreamMin: number; readonly upstreamMax: number; readonly promoteMax: number; readonly llmPerHour: number; readonly llmRoute: string;
    readonly retroDir: string; readonly dailyHour: number; readonly agendaFile: string;
    readonly cardTo: string; readonly cardFrom: string; readonly upstreamTo: string;
    readonly promoteTargets: Readonly<Record<string, string>>; readonly upstreamUnansweredShareMin: number; readonly upstreamOwner: Readonly<Record<string, string>>; readonly promoteSources: readonly string[]; readonly neverPromoteCodes: readonly string[];
    readonly kpi: { readonly questionsPerLandMax: number; readonly answerWaitP50MaxMin: number; readonly unansweredShareMax: number; readonly promotedRulesMin: number };
  };
  /** QA-RETRO-APPLY — the retro → apply loop (auto promotion · upstream cell registration · OP decision delivery · overdue signal). */
  readonly apply: {
    readonly ledgerFile: string; readonly sameRuleShareMin: number; readonly evidenceMin: number;
    readonly cellPriority: string; readonly decisionKind: string; readonly overdueWindows: number; readonly opKpiSignalTo: string;
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown, at: string): string[] => {
  if (!Array.isArray(v) || !v.every(x => typeof x === 'string')) throw new Error(`qa-retro policy: ${at} must be a string list`);
  return v.map(s => s.trim());
};
const num = (v: unknown, at: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`qa-retro policy: ${at} must be a number`);
  return v;
};
const str = (v: unknown, at: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`qa-retro policy: ${at} must be a string`);
  return v.trim();
};
const obj = (v: unknown, at: string): Record<string, unknown> => { if (!isObj(v)) throw new Error(`qa-retro policy: ${at} is required`); return v; };

export function parseQaRetroPolicy(doc: unknown): QaRetroPolicy {
  const d = obj(doc, '(root)'); const l = obj(d.ledger, 'ledger'); const r = obj(d.retro, 'retro');
  const m = obj(l.mail, 'ledger.mail'); const b = obj(l.block, 'ledger.block'); const j = obj(l.judge, 'ledger.judge'); const ld = obj(l.land, 'ledger.land');
  const k = obj(r.kpi, 'retro.kpi'); const a = obj(d.apply, 'apply');
  const share = num(a.same_rule_share_min, 'apply.same_rule_share_min');
  if (share <= 0 || share > 1) throw new Error('qa-retro policy: apply.same_rule_share_min must be in (0, 1]');
  const hour = num(r.daily_hour, 'retro.daily_hour');
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error('qa-retro policy: retro.daily_hour must be 0..23');
  return {
    ledger: {
      cos: strs(l.cos, 'ledger.cos').map(s => s.toUpperCase()), docPrefixes: strs(l.doc_prefixes, 'ledger.doc_prefixes').map(s => s.toUpperCase()),
      mail: { kinds: strs(m.kinds, 'ledger.mail.kinds'), requestKinds: strs(m.request_kinds, 'ledger.mail.request_kinds'), requestIntents: strs(m.request_intents, 'ledger.mail.request_intents'), upTo: strs(m.up_to, 'ledger.mail.up_to').map(s => s.toUpperCase()) },
      block: { kinds: strs(b.kinds, 'ledger.block.kinds'), noAnswerResumes: strs(b.no_answer_resumes, 'ledger.block.no_answer_resumes'), autoResumes: strs(b.auto_resumes, 'ledger.block.auto_resumes') },
      judge: { cases: str(j.cases, 'ledger.judge.cases'), refusedKinds: strs(j.refused_kinds, 'ledger.judge.refused_kinds'), signKinds: strs(j.sign_kinds, 'ledger.judge.sign_kinds') },
      land: { ledger: str(ld.ledger, 'ledger.land.ledger'), refusedEvents: strs(ld.refused_events, 'ledger.land.refused_events'), answerEvents: strs(ld.answer_events, 'ledger.land.answer_events'), door: str(ld.door, 'ledger.land.door').toUpperCase() },
      tailLines: num(l.tail_lines, 'ledger.tail_lines'),
    },
    retro: {
      windowH: num(r.window_h, 'retro.window_h'), topPatterns: num(r.top_patterns, 'retro.top_patterns'), promoteMin: num(r.promote_min, 'retro.promote_min'),
      sameAnswerShareMin: num(r.same_answer_share_min, 'retro.same_answer_share_min'), upstreamMin: num(r.upstream_min, 'retro.upstream_min'),
      upstreamMax: num(r.upstream_max, 'retro.upstream_max'), promoteMax: num(r.promote_max, 'retro.promote_max'), llmPerHour: num(r.llm_per_hour, 'retro.llm_per_hour'),
      llmRoute: str(r.llm_route, 'retro.llm_route'), retroDir: str(r.retro_dir, 'retro.retro_dir'), dailyHour: hour, agendaFile: str(r.agenda_file, 'retro.agenda_file'),
      cardTo: str(r.card_to, 'retro.card_to').toUpperCase(), cardFrom: str(r.card_from, 'retro.card_from').toUpperCase(), upstreamTo: str(r.upstream_to, 'retro.upstream_to').toUpperCase(),
      promoteTargets: Object.fromEntries(Object.entries(obj(r.promote_targets, 'retro.promote_targets')).map(([key, v]) => [key, str(v, `retro.promote_targets.${key}`)])),
      upstreamUnansweredShareMin: num(r.upstream_unanswered_share_min, 'retro.upstream_unanswered_share_min'), upstreamOwner: Object.fromEntries(Object.entries(obj(r.upstream_owner, 'retro.upstream_owner')).map(([key, v]) => [key, str(v, `retro.upstream_owner.${key}`).toUpperCase()])),
      promoteSources: strs(r.promote_sources, 'retro.promote_sources'), neverPromoteCodes: strs(r.never_promote_codes, 'retro.never_promote_codes'),
      kpi: {
        questionsPerLandMax: num(k.questions_per_land_max, 'retro.kpi.questions_per_land_max'), answerWaitP50MaxMin: num(k.answer_wait_p50_max_min, 'retro.kpi.answer_wait_p50_max_min'),
        unansweredShareMax: num(k.unanswered_share_max, 'retro.kpi.unanswered_share_max'), promotedRulesMin: num(k.promoted_rules_min, 'retro.kpi.promoted_rules_min'),
      },
    },
    apply: {
      ledgerFile: str(a.ledger_file, 'apply.ledger_file'), sameRuleShareMin: share, evidenceMin: num(a.evidence_min, 'apply.evidence_min'),
      cellPriority: str(a.cell_priority, 'apply.cell_priority'),
      decisionKind: str(a.decision_kind, 'apply.decision_kind'), overdueWindows: num(a.overdue_windows, 'apply.overdue_windows'),
      opKpiSignalTo: str(a.op_kpi_signal_to, 'apply.op_kpi_signal_to').toUpperCase(),
    },
  };
}

export function readQaRetroPolicy(file = QA_RETRO_POLICY_FILE): QaRetroPolicy {
  if (!existsSync(file)) throw new Error(`qa-retro policy: no ${file}`);
  return parseQaRetroPolicy(parse(readFileSync(file, 'utf8')) as unknown);
}
