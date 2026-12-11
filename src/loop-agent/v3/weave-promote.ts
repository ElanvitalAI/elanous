// WEAVE-PROMOTE-TO-ELAN (0.4.13 P2 · 내부 문서 `WEAVE-DYNAMIC-ELAN` §1 ⓔ · §9-4) — «엘란으로 만들기».
//
// S: a weave (graph.yaml v2) run again and again with the same signature is a job someone keeps doing by hand; ⓔ says
//    the weave should be able to «give birth» to a task Elan (its KPI · memory · voice) that owns it.
// C: promotion must not mint templates from one lucky run, must not let any member of a company space publish an Elan,
//    and must not invent a second draft format next to the hire wizard's.
// Q: what turns the button on, what does it write, and who may activate it?
// A: gate = graphs/policies/weave-promote.yaml (finished runs of ONE signature = weave id ⊕ semantic version hash ·
//    done ratio) · draft = the hire wizard's writer (agent-draft.ts) with `supervises: [<weave>]` ⊕ the KPI ⊕ a knowhow
//    page of the evidence runs · the weave half = the same `supervisors:` diff the hire uses (the weave points back) ·
//    a simulation receipt (five checks on the bundle ⊕ the apply gate on the weave diff ⊕ the evidence runs) is always
//    attached · personal space: the owner activates alone · company space: a space admin activates, anyone else saves a
//    draft only. The weave diff is returned, never applied here (freeze/apply stays with a person · CANVAS-EDIT-DIFF).
//
// 세 얼굴: 관측 = the receipt (receipt.json next to the draft) ⊕ status.json (draft | activated · by · why) /
//          판단 근거 = the policy numbers ⊕ the run records ⊕ lint / 수복과 인계 = a refused gate returns its reason (the
//          button stays grey with it) · a company member's promotion waits as a draft for the admin.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { graphV2VersionHash } from '../../graph-v2/author/apply-history.js';
import { ELAN_TEMPLATES_DIR, draftElanBundle, hireGraphYaml, newFilesPatch, type ElanDraftBundle, type ElanTemplateSource, type KpiChoice } from './agent-draft.js';
import { checkElanDraft, checkHireGraph, type HireIssue } from './hire-checks.js';
import type { ApplyIssue } from '../../graph-v2/author/apply-history.js';

const POLICY_PATH = join(import.meta.dir, '..', '..', '..', 'graphs', 'policies', 'weave-promote.yaml');

export interface WeavePromotePolicy {
  readonly minSameSignatureRuns: number;
  readonly minDoneRatio: number;
  readonly windowRuns: number;
  readonly baseTemplate: string;
}

export function loadWeavePromotePolicy(path = POLICY_PATH): WeavePromotePolicy {
  const doc = parse(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
  const num = (key: string, min: number, max = Number.POSITIVE_INFINITY): number => {
    const v = doc?.[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`weave-promote.yaml: ${key} must be a number in [${min}, ${max}]`);
    return v;
  };
  const base = doc?.base_template;
  if (typeof base !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(base)) throw new Error('weave-promote.yaml: base_template must be a template name');
  return { minSameSignatureRuns: num('min_same_signature_runs', 1), minDoneRatio: num('min_done_ratio', 0, 1), windowRuns: num('window_runs', 1), baseTemplate: base };
}

export type WeaveRunOutcome = 'done' | 'failed' | 'needs-human' | 'rework' | 'cancelled';
export interface WeaveRunRecord { readonly runId: string; readonly graphId: string; readonly versionHash: string; readonly outcome: WeaveRunOutcome; readonly endedAt: string }

export interface WeaveSignature { readonly graphId: string; readonly hash: string }

/** Signature = the weave id ⊕ its semantic version hash (layout and formatting never change it). */
export function weaveSignature(weaveYaml: string): WeaveSignature | { readonly error: string } {
  const doc = parse(weaveYaml) as { apiVersion?: unknown; graph?: { id?: unknown } } | null;
  const graphId = typeof doc?.graph?.id === 'string' ? doc.graph.id : null;
  if (doc?.apiVersion !== 'elanous.dev/graph/v2' || !graphId) return { error: 'not a graph/v2 weave' };
  const version = graphV2VersionHash(weaveYaml, graphId);
  return version.ok ? { graphId, hash: version.hash } : { error: version.issues.map((i) => i.message).join(' · ') };
}

export interface PromoteGate {
  readonly enabled: boolean;
  readonly reason: string;
  readonly signature: WeaveSignature | null;
  readonly evidenceRunIds: readonly string[];
  readonly finished: number;
  readonly doneRatio: number;
}

/** Is «엘란으로 만들기» lit? Only finished runs of this exact signature, newest `window_runs`, count. */
export function promoteGate(weaveYaml: string, runs: readonly WeaveRunRecord[], policy: WeavePromotePolicy): PromoteGate {
  const sig = weaveSignature(weaveYaml);
  if ('error' in sig) return { enabled: false, reason: `weave does not lower: ${sig.error}`, signature: null, evidenceRunIds: [], finished: 0, doneRatio: 0 };
  // One run counts once: a run id repeated in the records (re-read ledger · retried write) keeps only its newest row.
  const unique = new Map<string, WeaveRunRecord>();
  for (const run of runs) {
    if (run.graphId !== sig.graphId || run.versionHash !== sig.hash) continue;
    const seen = unique.get(run.runId);
    if (!seen || seen.endedAt < run.endedAt) unique.set(run.runId, run);
  }
  const same = [...unique.values()]
    .filter((run) => run.outcome !== 'cancelled')
    .sort((a, b) => (a.endedAt < b.endedAt ? 1 : a.endedAt > b.endedAt ? -1 : 0))
    .slice(0, policy.windowRuns);
  const done = same.filter((run) => run.outcome === 'done').length;
  const doneRatio = same.length ? done / same.length : 0;
  const base = { signature: sig, evidenceRunIds: same.map((run) => run.runId), finished: same.length, doneRatio };
  if (same.length < policy.minSameSignatureRuns) return { ...base, enabled: false, reason: `${same.length}/${policy.minSameSignatureRuns} finished runs of ${sig.graphId}@${sig.hash.slice(0, 12)}` };
  if (doneRatio < policy.minDoneRatio) return { ...base, enabled: false, reason: `done ratio ${doneRatio.toFixed(2)} < ${policy.minDoneRatio}` };
  return { ...base, enabled: true, reason: `${same.length} finished runs · done ratio ${doneRatio.toFixed(2)}` };
}

export type PromoteSpace =
  | { readonly kind: 'personal'; readonly owner: string; readonly actor: string }
  | { readonly kind: 'company'; readonly admins: readonly string[]; readonly actor: string };

export interface PromoteRequest {
  readonly weaveYaml: string;
  readonly runs: readonly WeaveRunRecord[];
  readonly space: PromoteSpace;
  readonly elan: { readonly id: string; readonly title: string; readonly soul: string; readonly kpi?: KpiChoice };
  readonly template: ElanTemplateSource;
  readonly policy: WeavePromotePolicy;
  /** Where every promotion's draft ⊕ receipt is kept (`<draftsRoot>/<id>/`). */
  readonly draftsRoot: string;
  /** Where an activated template goes (`<templatesRoot>/<id>/`). */
  readonly templatesRoot: string;
  readonly now?: () => string;
}

export interface PromoteReceipt {
  readonly schema: 'weave-promote-receipt@1';
  readonly signature: string;
  readonly evidenceRunIds: readonly string[];
  readonly doneRatio: number;
  readonly agentChecks: { readonly ok: boolean; readonly issues: readonly HireIssue[] };
  readonly weaveChecks: { readonly ok: boolean; readonly issues: readonly ApplyIssue[]; readonly ops: number };
  readonly at: string;
}

export type PromoteResult =
  | { readonly status: 'refused'; readonly reason: string; readonly gate: PromoteGate; readonly receipt?: PromoteReceipt }
  | { readonly status: 'draft' | 'activated'; readonly reason: string; readonly gate: PromoteGate; readonly receipt: PromoteReceipt;
      readonly bundle: ElanDraftBundle; readonly draftDir: string; readonly templateDir: string | null;
      /** The weave's back pointer (`supervisors:` row) — applied by a person through CANVAS-EDIT-DIFF, never here. */
      readonly weave: { readonly baseYaml: string; readonly nextYaml: string } };

function knowhowPage(id: string, sig: string, gate: PromoteGate, runs: readonly WeaveRunRecord[]): string {
  const rows = runs.filter((run) => gate.evidenceRunIds.includes(run.runId)).map((run) => `- ${run.endedAt} · ${run.runId} · ${run.outcome}`);
  return `# ${id} — knowhow\n\nPromoted from weave ${sig} (done ratio ${gate.doneRatio.toFixed(2)}).\n\n## Evidence runs\n\n${rows.join('\n')}\n`;
}

function writeBundle(dir: string, bundle: ElanDraftBundle, extra: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries({ ...bundle.files, ...extra })) writeFileSync(join(dir, name), text);
}

export function promoteWeave(req: PromoteRequest): PromoteResult {
  const gate = promoteGate(req.weaveYaml, req.runs, req.policy);
  if (!gate.enabled || !gate.signature) return { status: 'refused', reason: gate.reason, gate };
  const sig = `${gate.signature.graphId}@${gate.signature.hash.slice(0, 12)}`;
  const kpi: KpiChoice = req.elan.kpi ?? { name: 'weave_done_ratio', direction: 'at_least', target: req.policy.minDoneRatio, unit: '비율' };
  const draft = draftElanBundle({
    id: req.elan.id, title: req.elan.title, soul: req.elan.soul,
    goal: `${gate.signature.graphId} 위브를 끝까지 돌린다`,
    description: `${req.elan.title} — promoted from weave ${sig}`,
    kpi, supervises: [{ graph: gate.signature.graphId, kpis: [kpi.name] }],
  }, req.template);
  const bundle: ElanDraftBundle = { ...draft, files: { ...draft.files, 'knowhow.md': knowhowPage(req.elan.id, sig, gate, req.runs) } };
  const nextYaml = hireGraphYaml(req.weaveYaml, req.elan.id, { as: 'supervisor' });
  const agent = checkElanDraft(bundle, req.template);
  const weave = checkHireGraph(gate.signature.graphId, req.weaveYaml, nextYaml);
  const receipt: PromoteReceipt = {
    schema: 'weave-promote-receipt@1', signature: sig, evidenceRunIds: gate.evidenceRunIds, doneRatio: gate.doneRatio,
    agentChecks: { ok: agent.ok, issues: agent.issues }, weaveChecks: { ok: weave.ok, issues: weave.issues, ops: weave.diff.ops.length },
    at: (req.now ?? (() => new Date().toISOString()))(),
  };
  if (!agent.ok || !weave.ok) return { status: 'refused', reason: 'the draft does not pass its checks (see receipt)', gate, receipt };

  const space = req.space;
  const authorized = space.kind === 'personal' ? space.actor === space.owner : space.admins.includes(space.actor);
  if (space.kind === 'personal' && !authorized) return { status: 'refused', reason: 'only the owner promotes a personal weave', gate, receipt };
  const status = authorized ? 'activated' : 'draft';
  const reason = authorized
    ? (space.kind === 'personal' ? 'personal space — the owner activates alone' : 'company space — activated by a space admin')
    : 'company space — saved as a draft until a space admin approves';
  const draftDir = join(req.draftsRoot, req.elan.id);
  const templateDir = authorized ? join(req.templatesRoot, req.elan.id) : null;
  // Never overwrite: an active template stays as it is · a waiting draft is replaced only by an authorized
  // activation (= the admin's approval, re-checked on today's evidence) — a second member request is refused.
  if (existsSync(join(req.templatesRoot, req.elan.id))) return { status: 'refused', reason: `template ${req.elan.id} is already active`, gate, receipt };
  if (existsSync(draftDir)) {
    if (!authorized) return { status: 'refused', reason: `a draft of ${req.elan.id} is already waiting for a space admin`, gate, receipt };
    return approveWaitingDraft(req, draftDir, templateDir!, gate, receipt, nextYaml);
  }
  const statusFile = JSON.stringify({ status, by: space.actor, space: space.kind, reason, signature: sig, at: receipt.at }, null, 2) + '\n';
  writeBundle(draftDir, bundle, { 'receipt.json': JSON.stringify(receipt, null, 2) + '\n', 'status.json': statusFile });
  if (templateDir) writeBundle(templateDir, bundle, { 'receipt.json': JSON.stringify(receipt, null, 2) + '\n' });
  return { status, reason, gate, receipt, bundle, draftDir, templateDir, weave: { baseYaml: req.weaveYaml, nextYaml } };
}

/**
 * Approval of a waiting draft: the admin activates THE DRAFT THAT WAITED — its files and its receipt are kept byte for
 * byte (never regenerated from the admin's request), re-checked, copied to the template dir; status.json records who
 * approved. A draft of another weave signature is refused (the approval must name what it approves).
 */
function approveWaitingDraft(req: PromoteRequest, draftDir: string, templateDir: string, gate: PromoteGate, receipt: PromoteReceipt, nextYaml: string): PromoteResult {
  let waiting: { status?: string; signature?: string; by?: string; at?: string };
  try { waiting = JSON.parse(readFileSync(join(draftDir, 'status.json'), 'utf8')) as typeof waiting; }
  catch { return { status: 'refused', reason: `draft ${req.elan.id} has no readable status.json — not approving an unknown draft`, gate, receipt }; }
  if (waiting.status !== 'draft') return { status: 'refused', reason: `draft ${req.elan.id} is ${String(waiting.status)}, not waiting`, gate, receipt };
  if (waiting.signature !== receipt.signature) return { status: 'refused', reason: `the waiting draft is for ${String(waiting.signature)}, not ${receipt.signature}`, gate, receipt };
  const files: Record<string, string> = {};
  for (const name of readdirSync(draftDir).sort()) if (name !== 'status.json' && name !== 'receipt.json') files[name] = readFileSync(join(draftDir, name), 'utf8');
  const dir = `${ELAN_TEMPLATES_DIR}/${req.elan.id}`;
  const kept: ElanDraftBundle = { dir, files, patch: newFilesPatch(dir, files) };
  const recheck = checkElanDraft(kept, req.template);
  if (!recheck.ok) return { status: 'refused', reason: 'the waiting draft no longer passes its checks', gate, receipt: { ...receipt, agentChecks: { ok: false, issues: recheck.issues } } };
  const keptReceiptText = readFileSync(join(draftDir, 'receipt.json'), 'utf8');
  const keptReceipt = JSON.parse(keptReceiptText) as PromoteReceipt;
  const reason = `company space — waiting draft by ${String(waiting.by)} approved by ${req.space.actor}`;
  writeFileSync(join(draftDir, 'status.json'), JSON.stringify({ ...waiting, status: 'activated', approvedBy: req.space.actor, approvedAt: receipt.at, reason }, null, 2) + '\n');
  writeBundle(templateDir, kept, { 'receipt.json': keptReceiptText });
  return { status: 'activated', reason, gate, receipt: keptReceipt, bundle: kept, draftDir, templateDir, weave: { baseYaml: req.weaveYaml, nextYaml } };
}
