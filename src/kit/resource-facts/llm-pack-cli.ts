// `eln llm policy show|lint` — the LLM routing policy pack (graphs/policies/llm/ · LLM-ROUTING-POLICY-PACK 대표 12-01 08:0x).
//   show [--json]   the one table: uses (primary · fallback chain · mix · pays · when all out) · hand allocation (difficulty →
//                   worker kind → model · P0 rows · pauses · mix weights) · accounts (caps · credits · budgets · floors) · Claude · agy
//   lint            every problem of the pack (exit 1 when any) — the same checks `eln federation lint` would need, in one place
// Read-only. Exit codes: 0 = ok · 1 = lint problem / no pack.
import { composeClaudeHands, composeLlmAccounts, llmPackDir, loadLlmPack, type LlmPackRaw } from './llm-pack.js';
import { lintLlmPack, llmPolicyShowLines, llmPackRevision, type LlmPackLintInput } from './llm-pack-lint.js';
import { currentSubscriptionPhase, liveRoleActors } from './llm-roles.js';

/** ROLE-MODEL-TIERS-MIX: the shipped pack must carry roles.yaml and place every actor (liaison map ⊕ loop-agent registry). */
const rolesInput = (): Pick<LlmPackLintInput, 'actors' | 'requireRoles'> => ({ actors: liveRoleActors(), requireRoles: true });

/** The dispatch side of the lint: dispatch.yaml parsed with this pack's runtimes ⊕ the one-table lint (kit/dispatch). */
// Pure over `raw` (the pack being shown/linted — a scratch LLM_POLICY_PACK_DIR included): no live overlay, no revision notice.
async function dispatchInput(raw: LlmPackRaw): Promise<{ input: LlmPackLintInput['dispatch']; mix: Readonly<Record<string, Readonly<Record<string, number>>>> | null }> {
  try {
    const d = await import('../dispatch/index.js');
    const { policy, errors } = d.loadDispatchPolicy();
    if (!policy) return { input: { errors, problems: [] }, mix: null };
    const { lintPack } = await import('./llm-accounts.js');
    const { parseClaudeHandsPolicy } = await import('../claude-hands/index.js');
    let claudeTiers: readonly string[] = [];
    try { claudeTiers = parseClaudeHandsPolicy(composeClaudeHands(raw)).route.tiers; } catch { claudeTiers = []; }
    const problems = d.lintDispatch(policy, { llmTiers: lintPack(composeLlmAccounts(raw)).pack?.handModels?.tiers ?? null, claudeTiers });
    return { input: { errors, problems }, mix: policy.mix?.weights ?? null };
  } catch (e) { return { input: { errors: [`dispatch: ${String(e).slice(0, 160)}`], problems: [] }, mix: null }; }
}

async function routes(): Promise<LlmPackLintInput['routes']> {
  try { const { resourceFacts } = await import('./facts.js'); return resourceFacts().llm.routes; } catch { return undefined; }
}

export async function runLlmPackShow(o: { json?: boolean; now?: Date } = {}): Promise<boolean> {
  const { raw, errors, dir } = loadLlmPack(llmPackDir());
  if (!raw) { console.error(`llm policy pack unreadable — ${errors.join(' · ')}`); process.exitCode = 1; return false; }
  const disp = await dispatchInput(raw);
  const r = await routes();
  const roles = rolesInput();
  const lint = [...lintLlmPack(raw, { ...(disp.input ? { dispatch: disp.input } : {}), ...(r ? { routes: r } : {}), ...roles }), ...mixLint(raw, dir)];
  const phase = raw.roles ? currentSubscriptionPhase(raw) : null;
  const { latestHandSupply, supplyLine } = await import('./active-pool-dynamic.js');
  const handSupply = latestHandSupply();
  if (!o.json) console.log(supplyLine(handSupply));
  if (o.json) { console.log(JSON.stringify({ handSupply, dir, revision: llmPackRevision(raw), lint, phase, pack: raw, mixWeights: disp.mix })); return lint.length === 0; }
  for (const line of llmPolicyShowLines(raw, { dir, lint, mixWeights: disp.mix, nowMs: (o.now ?? new Date()).getTime(), ...(r ? { routes: r } : {}), phase, actors: roles.actors ?? [] })) console.log(line);
  for (const line of mixLines((o.now ?? new Date()).getTime())) console.log(line);
  return lint.length === 0;
}

export async function runLlmPackLint(): Promise<boolean> {
  const { raw, errors, dir } = loadLlmPack(llmPackDir());
  if (!raw) { console.error(`llm policy pack unreadable — ${errors.join(' · ')}`); process.exitCode = 1; return false; }
  const disp = await dispatchInput(raw);
  const r = await routes();
  const lint = [...lintLlmPack(raw, { ...(disp.input ? { dispatch: disp.input } : {}), ...(r ? { routes: r } : {}), ...rolesInput() }), ...mixLint(raw, dir)];
  if (!lint.length) { console.log(`llm policy pack ${dir} rev ${llmPackRevision(raw)} — lint clean`); return true; }
  for (const e of lint) console.log(`✗ ${e}`);
  process.exitCode = 1;
  return false;
}

/** LLM-SUBSCRIPTION-PACING: mix.yaml lint (same directory as the pack). */
function mixLint(raw: LlmPackRaw, dir: string): string[] {
  try { return (require('./llm-mix.js') as typeof import('./llm-mix.js')).lintMixFile(raw, dir); } catch (e) { return [`mix.yaml: ${String(e).slice(0, 160)}`]; }
}
/** LLM-SUBSCRIPTION-PACING: base → effective mix now ⊕ the pace table ⊕ burn order (live snapshot · eln phase). */
export function mixLines(nowMs: number): string[] {
  try {
    const m = require('./llm-mix.js') as typeof import('./llm-mix.js');
    const lp = m.livePacing(nowMs);
    if (!lp) return [];
    const { readLlmUsageSnapshot } = require('../../statusline/sources/llm-usage.js') as typeof import('../../statusline/sources/llm-usage.js');
    const snapshot = readLlmUsageSnapshot();
    const warning = !snapshot ? ['⚠ 사용량 스냅샷 읽기 실패 또는 없음 — 페이스 계산 불가']
      : lp.rows.length === 0 ? ['⚠ 사용량 페이스 계산 불가 — 계산할 사용량 없음'] : [];
    return ['', ...m.mixShowLines(lp.policy, lp.phase, lp.factors, lp.opPhase), ...warning, ...m.paceUsageLines(lp.rows, lp.order)];
  } catch { return []; }
}
