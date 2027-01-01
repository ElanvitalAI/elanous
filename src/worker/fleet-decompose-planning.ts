import { contractFromGoal } from '../kit/goal-contract/index.js';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { cellPart, decomposePrompt, legacySubcellContract, parseCellText, scoutCandidates, parsePlanText, sizeGoal, verifyPlan } from './fleet-decompose.js';
import { productFiles } from './fleet-decompose-policy.js';
import { errText, goalOf, planOf, resultOf, sizeOf, type FleetDecomposePorts } from './fleet-decompose-context.js';

export function createDecomposePlanningHandlers(ports: FleetDecomposePorts) {
  const policy = ports.policy;
  let replans = 0, fewest = Infinity;

  const size: InProcessHandler = (ctx) => {
    try {
      const goal = goalOf(ctx);
      const parsed = parseCellText(goal.goal, policy);
      const files = [...new Set([...(goal.files ?? []), ...parsed.namedFiles])].filter((f) => ports.fileExists(f));
      const product = productFiles(policy, files);
      const radius = goal.parent ? 0 : new Set(productFiles(policy, [...product, ...ports.radiusOf(product)])).size;
      const verdict = sizeGoal({ goal, parsed, files, radiusFiles: radius, pastFailures: goal.parent ? 0 : Math.max(ports.pastFailures(goal.cellId ?? goal.id), goal.pastFailures ?? 0) }, policy);
      return { ok: true, outcome: 'sized', result: verdict, evidence: { handler: 'fleet-decompose-size', reasons: verdict.reasons } };
    } catch (e) {
      return { ok: false, outcome: 'fail', error: errText(e), evidence: { handler: 'fleet-decompose-size' } };
    }
  };

  const scout: InProcessHandler = (ctx) => {
    const goal = goalOf(ctx);
    try {
      const candidates = scoutCandidates(cellPart(goal.goal, policy), ports.listFiles(), policy);
      return { ok: true, outcome: 'scouted', result: { candidates }, evidence: { handler: 'fleet-decompose-scout', candidates: candidates.length } };
    } catch (e) {
      // no menu is not fatal — the brain plans from the cell text and verify still checks every path
      return { ok: true, outcome: 'scouted', result: { candidates: [], error: errText(e) }, evidence: { handler: 'fleet-decompose-scout', candidates: 0 } };
    }
  };

  const decompose: InProcessHandler = async (ctx) => {
    const goal = goalOf(ctx);
    const s = sizeOf(ctx);
    const rejected = ctx.outputs['verify-plan'] ? (resultOf(ctx.outputs['verify-plan'])?.reasons as string[] | undefined) ?? [] : [];
    const candidates = (resultOf(ctx.outputs.scout)?.candidates as string[] | undefined) ?? [];
    const { system, user } = decomposePrompt(goal, s ?? sizeGoal({ goal, parsed: parseCellText(goal.goal, policy), files: [], radiusFiles: 0, pastFailures: 0 }, policy), policy, rejected, candidates);
    let text: string;
    try { text = await ports.llm(system, user); } catch (e) { return { ok: false, outcome: 'fail', error: `brain: ${errText(e)}`, evidence: { handler: 'fleet-decompose-plan' } }; }
    const plan = parsePlanText(text);
    // an unparseable answer is a rejected plan (verify names why) — never a crash
    return { ok: true, outcome: 'planned', result: 'error' in plan ? { plan: { subcells: [] }, parseError: plan.error } : { plan },
      evidence: { handler: 'fleet-decompose-plan', subcells: 'error' in plan ? 0 : plan.subcells.length, replan: rejected.length > 0 } };
  };

  const verify: InProcessHandler = (ctx) => {
    const plan = planOf(ctx) ?? { subcells: [] };
    const parseError = resultOf(ctx.outputs.decompose)?.parseError;
    const goal = goalOf(ctx);
    const contract = contractFromGoal(goal);
    const v = verifyPlan(plan, policy, ports.pathState, goal.files ?? [], 'value' in contract ? contract.value : undefined);
    // a parent without a contract registers each sub-cell with the contract promoted from its sim line — a line that names no
    // registered world/SCENE-ID is a re-plan reason here, not a register failure later (#43818 r4)
    const legacy = 'missing' in contract && contract.missing
      ? plan.subcells.filter((sub) => !legacySubcellContract(sub)).map((sub) => `${sub.id}: sim line must name a registered world and SCENE-ID («eln sim new <world>/<SCENE-ID>») — the parent has no goal contract`)
      : [];
    const reasons = [...(typeof parseError === 'string' ? [parseError] : []), ...v.reasons, ...legacy];
    if (reasons.length === 0) return { ok: true, outcome: 'ok', result: { ok: true, reasons: [], order: v.order, replans }, evidence: { handler: 'fleet-decompose-verify' } };
    const better = reasons.length < fewest;
    fewest = Math.min(fewest, reasons.length);
    // a policy of zero forbids re-planning; above zero the number only counts tries that did not get better
    if (policy.plan.maxReplans === 0 || (replans >= policy.plan.maxReplans && !better)) return { ok: true, outcome: 'exhausted', result: { ok: false, reasons, order: [], replans }, evidence: { handler: 'fleet-decompose-verify', reasons } };
    replans += 1;
    return { ok: true, outcome: 'replan', result: { ok: false, reasons, order: [], replans }, evidence: { handler: 'fleet-decompose-verify', reasons } };
  };

  const designCard: InProcessHandler = async (ctx) => {
    const goal = goalOf(ctx);
    const s = sizeOf(ctx);
    const verifyOut = resultOf(ctx.outputs['verify-plan']);
    const planReasons = (verifyOut?.ok === false ? verifyOut.reasons as string[] | undefined : undefined) ?? [];
    const questions = s?.questions?.length ? [...s.questions] : planReasons.map((r) => `plan rejected: ${r}`);
    const why = s?.questions?.length ? `open questions in the cell (${s.questions.length})` : `no valid split after ${replans} replans`;
    const title = (goal.goal.split('\n').find((l) => l.trim()) ?? goal.id).trim();
    let r: { ok: boolean; id: string | null; detail: string };
    try { r = await ports.raiseCard({ parent: goal.cellId ?? goal.id, title, questions, why }); } catch (e) { r = { ok: false, id: null, detail: errText(e) }; }
    return r.ok ? { ok: true, outcome: 'raised', result: { card: r.id, questions, why }, evidence: { handler: 'fleet-decompose-design-card', card: r.id } }
      : { ok: false, outcome: 'fail', error: r.detail, evidence: { handler: 'fleet-decompose-design-card' } };
  };

  return { size, scout, decompose, verify, designCard };
}
