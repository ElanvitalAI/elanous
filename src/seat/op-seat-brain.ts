// OP-SEAT-BRAIN-AUTO-SWITCH · read the same cached quota facts as the statusline. No network at turn start.
// The desired row records the decision. A stale read, an exhausted chain or a failed write keeps the seat.
import { debug } from '../debug/log.js';
import { readLlmPackRaw, type LlmPackRaw } from '../kit/resource-facts/llm-pack.js';
import { agyGroupOf, opSeatBrainPick, type AgySeatUsage, useSteps } from '../kit/resource-facts/llm-pack-lint.js';
import { resolveAlias } from '../kit/resource-facts/llm-roles.js';
import { decidedCodexQuotaPolicy } from '../kit/resource-facts/llm-decide.js';
import type { DesiredRow } from '../nexus/world/types.js';
import { llmUsageCachePath, readLlmUsageSnapshot, LLM_USAGE_STALE_MS, type LlmUsageSnapshot } from '../statusline/sources/llm-usage.js';
import { parseReasoningLevel } from '../user-config.js';
import { resolveSeatModelId, writeSeatModelDesired } from './seat-model-desired.js';

const AUTO = 'OP-SEAT-BRAIN-AUTO-SWITCH ';
export function opSeatUsage(pack: LlmPackRaw, snapshot: LlmUsageSnapshot, now: number) {
  const used: Record<string, number> = {};
  const agy: Record<string, AgySeatUsage> = {};
  if (snapshot.ts > now || now - snapshot.ts > LLM_USAGE_STALE_MS) return used;
  const codex = new Map<string, number>();
  for (const row of snapshot.accounts) {
    // Vendor pool labels such as “Gemini Models” use spaces where catalog model ids use hyphens.
    const group = row.provider === 'agy' ? agyGroupOf(pack, row.account.trim().replace(/\s+/g, '-') + '-') : null;
    if (row.provider === 'claude' && /sonnet|haiku/i.test(row.account)) continue;
    const payer = group ? `agy:${group}` : row.provider === 'codex' ? 'openai-codex' : row.provider === 'claude' ? 'claude' : null;
    if (!payer) continue;
    const add = (pct: number | null, reset?: number, window?: string | null) => {
      if (pct === null || !Number.isFinite(pct) || pct < 0 || pct > 100 || (reset && reset <= now)) return;
      if (payer === 'openai-codex') codex.set(row.account, Math.max(codex.get(row.account) ?? 0, pct / 100));
      else if (group) {
        // The display row repeats the lead window. Only labelled observations identify a stop line.
        const sample = agy[payer] ??= { peak: 0 };
        sample.peak = Math.max(sample.peak, pct / 100);
        const key = window === 'week' ? 'weekly' : window;
        if (key === 'five_hour' || key === 'weekly') sample[key] = Math.max(sample[key] ?? 0, pct / 100);
        // Older snapshots contain only a summary, with no way to distinguish the two windows.
        if (!row.quotaObservations?.length) {
          sample.five_hour = Math.max(sample.five_hour ?? 0, pct / 100);
          sample.weekly = Math.max(sample.weekly ?? 0, pct / 100);
        }
      } else used[payer] = Math.max(used[payer] ?? 0, pct / 100);
    };
    if (row.status === 'ok') add(row.usedPercent, row.resetsAt);
    for (const q of row.quotaObservations ?? []) {
      if (q.status !== 'ok' || (q.observedAtMs && now - q.observedAtMs > LLM_USAGE_STALE_MS)) continue;
      if (row.provider === 'claude' && q.pool && /sonnet|haiku/i.test(q.pool)) continue;
      add(100 - q.remainingPercent, q.resetsAtMs, q.window);
    }
  }
  // Rotation can still use any account with room. Each account is limited by its tightest window.
  if (codex.size) used['openai-codex'] = Math.min(...codex.values());
  return { ...used, ...agy };
}

export function reconcileOpSeatBrain(stateRoot: string, desired: DesiredRow | undefined, now: Date) {
  const automatic = desired?.writtenBy === 'OP' && desired.reason?.startsWith(AUTO);
  const snapshot = readLlmUsageSnapshot(llmUsageCachePath(stateRoot));
  if (!snapshot && !automatic) return;
  const { raw, errors } = readLlmPackRaw(undefined, { stateRoot, now });
  if (!raw) throw new Error(errors.join(' · '));
  const used = snapshot ? opSeatUsage(raw, snapshot, now.getTime()) : {};
  let pick = opSeatBrainPick(raw, { used });
  const reasoningLevel = parseReasoningLevel(pick.effort);
  const keep = automatic ? { reasoningLevel } : undefined;
  if (!Object.keys(used).length) return keep;
  if (pick.picked?.credits && decidedCodexQuotaPolicy('op-seat-brain') !== 'credits') {
    pick = opSeatBrainPick(raw, { used, creditsOut: [pick.picked.payer] });
  }
  if (!pick.picked) {
    debug.log('seat', 'seat.brain-kept', { exhausted: pick.exhausted, trail: pick.trail });
    return keep;
  }
  // A return to an earlier automatic step needs a fresh observation of its payer.
  const steps = useSteps(raw, 'op-seat');
  const currentStep = automatic ? steps.findIndex(step => desired?.reason?.startsWith(AUTO + step.id + ' effort=')) : -1;
  if (currentStep > steps.findIndex(step => step.id === pick.picked!.id) && used[pick.picked.payer] === undefined) return keep;
  const model = resolveAlias(raw, pick.picked.id);
  if (!model) throw new Error('Unknown OP brain ' + pick.picked.id);
  const resolved = resolveSeatModelId(`${model.provider}:${model.model}`);
  if (!resolved.ok) throw new Error(resolved.message);
  const { id, family } = resolved.choice;
  const reason = AUTO + pick.picked.id + ' effort=' + (reasoningLevel ?? 'default');
  if (desired?.model === id && desired.provider === family && desired.reason === reason) return { reasoningLevel };
  // Respect an explicit choice until its own subscription hits the floor. Unknown/manual routes stay pinned.
  if (desired?.model && !automatic) {
    const spent = useSteps(raw, 'op-seat').some(step => {
      if (step.credits || !pick.out(step)) return false;
      const m = resolveAlias(raw, step.id);
      if (!m) return false;
      const prior = resolveSeatModelId(`${m.provider}:${m.model}`);
      return prior.ok && prior.choice.id === desired.model && prior.choice.family === desired.provider;
    });
    if (!spent) return desired.model === id && desired.provider === family ? { reasoningLevel } : undefined;
  }
  const written = writeSeatModelDesired({ stateRoot, seat: 'OP', model: id, by: 'OP', reason, now: () => now });
  if (!written.ok) throw new Error(written.message);
  debug.log('seat', 'seat.brain-picked', { id, reasoningLevel, trail: pick.trail, revision: written.row.revision });
  return { reasoningLevel };
}
