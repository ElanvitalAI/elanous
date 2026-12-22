import { chatCardLabel, type ChatCard, type ChatCardStringKey } from './chat-card';

export const ROLLOUT_STAGES = ['install', 'doctor', 'login', 'code', 'first-screen', 'receipt'] as const;
export const HUMAN_STEPS = ['login', 'code', 'secure-desktop'] as const;
export interface OfficeRolloutPlan {
  id: string;
  targets: Array<{ handle: string; reachable: boolean }>;
  expectedMinutes: number;
  humanSteps: Array<typeof HUMAN_STEPS[number]>;
}
export interface RolloutSummary {
  plan: string; targetCount: number; unreachable: number; expectedMinutes: number;
  humanSteps: OfficeRolloutPlan['humanSteps'];
}
export type RolloutChoice = 'start' | 'continue' | 'abort';
export interface RolloutResult { state: 'started' | 'empty' | 'aborted'; runId?: string }
/** OFFICE-ELANOUS-ROLLOUT integration port. Bind once per authenticated user/org.
 * startOnce MUST persist the plan id as an idempotency key across process restarts.
 * No credentials, host names or codes cross the card boundary. */
export interface OfficeRolloutPort {
  readPlan(): Promise<OfficeRolloutPlan>;
  startOnce(plan: OfficeRolloutPlan, idempotencyKey: string): Promise<{ runId: string }>;
}
const planId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function validateRolloutPlan(value: unknown): OfficeRolloutPlan {
  const p = value as OfficeRolloutPlan;
  if (!p || !planId.test(p.id) || !Array.isArray(p.targets)
    || !p.targets.every(t => t && typeof t.handle === 'string' && t.handle.length > 0 && typeof t.reachable === 'boolean')
    || new Set(p.targets.map(t => t.handle)).size !== p.targets.length
    || !Number.isFinite(p.expectedMinutes) || p.expectedMinutes < 0
    || !Array.isArray(p.humanSteps) || !p.humanSteps.every(s => HUMAN_STEPS.includes(s))) throw new Error('Invalid rollout plan');
  return structuredClone(p);
}
export function rolloutSummaryValid(d: unknown): d is RolloutSummary {
  const s = d as RolloutSummary;
  return !!s && planId.test(s.plan) && Number.isSafeInteger(s.targetCount) && s.targetCount >= 0
    && Number.isSafeInteger(s.unreachable) && s.unreachable >= 0 && s.unreachable <= s.targetCount
    && Number.isFinite(s.expectedMinutes) && s.expectedMinutes >= 0
    && Array.isArray(s.humanSteps) && s.humanSteps.every(h => HUMAN_STEPS.includes(h));
}
export function rolloutLines(s: RolloutSummary): string[] {
  return [chatCardLabel('rollout.title'),
    `${chatCardLabel('rollout.targets')}: ${s.targetCount}`,
    `${chatCardLabel('rollout.unreachable')}: ${s.unreachable}`,
    ROLLOUT_STAGES.map(stage => chatCardLabel(`rollout.${stage}`)).join(' → '),
    `${chatCardLabel('rollout.minutes')}: ${s.expectedMinutes}`,
    `${chatCardLabel('rollout.human')}: ${s.humanSteps.map(h => chatCardLabel(`rollout.${h}`)).join(', ') || chatCardLabel('rollout.none')}`,
    ...(s.targetCount === 0 ? [chatCardLabel('rollout.empty')] : [])];
}
export function createOfficeRolloutEntry(port: OfficeRolloutPort) {
  const plans = new Map<string, OfficeRolloutPlan>();
  const decisions = new Map<string, Promise<RolloutResult>>();
  return {
    async preview(): Promise<ChatCard<RolloutSummary>> {
      const p = validateRolloutPlan(await port.readPlan());
      const previous = plans.get(p.id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(p)) throw new Error('Rollout plan changed; use a new plan id');
      plans.set(p.id, p);
      const unreachable = p.targets.filter(t => !t.reachable).length;
      const choices: RolloutChoice[] = p.targets.length === 0 ? [] : [unreachable ? 'continue' : 'start', 'abort'];
      return { card: 'chat-card@1', kind: 'office-rollout', version: 1,
        data: { plan: p.id, targetCount: p.targets.length, unreachable, expectedMinutes: p.expectedMinutes, humanSteps: p.humanSteps },
        source: { adapters: ['office-rollout-plan'], at: new Date().toISOString() },
        actions: choices.map(choice => ({ id: choice, kind: 'decide', label: `rollout.${choice}` as ChatCardStringKey })) };
    },
    decide(id: string, choice: RolloutChoice): Promise<RolloutResult> {
      const p = plans.get(id);
      if (!p) return Promise.reject(new Error('Rollout plan is unavailable; preview again'));
      const prior = decisions.get(id);
      if (prior) return prior;
      if (!['start', 'continue', 'abort'].includes(choice)) return Promise.reject(new Error('Invalid rollout choice'));
      if (choice === 'start' && p.targets.some(t => !t.reachable)) return Promise.reject(new Error('Explicit continue required'));
      // Reserve before invoking the executor: concurrent taps across both surfaces share one promise.
      const result: Promise<RolloutResult> = Promise.resolve().then(async () => {
        if (!p.targets.length) return { state: 'empty' };
        if (choice === 'abort') return { state: 'aborted' };
        const { runId } = await port.startOnce(structuredClone(p), p.id);
        if (!runId) throw new Error('Rollout did not return a run id');
        return { state: 'started', runId };
      });
      decisions.set(id, result);
      return result;
    },
  };
}
export type OfficeRolloutEntry = ReturnType<typeof createOfficeRolloutEntry>;
/** Transport adapter: callbacks must be dispatched only after the caller's user/org authorization. */
export function rolloutTelegramCard(card: ChatCard<RolloutSummary>) {
  return { text: rolloutLines(card.data).join('\n'), buttons: [card.actions.map(a => ({
    text: chatCardLabel(a.label), data: `rollout:${a.id}:${card.data.plan}`,
  }))] };
}
export async function dispatchRolloutCallback(entry: OfficeRolloutEntry, data: string) {
  const match = /^rollout:(start|continue|abort):([a-f0-9-]+)$/i.exec(data);
  if (!match || !planId.test(match[2]!)) throw new Error('Invalid rollout callback');
  return entry.decide(match[2]!, match[1] as RolloutChoice);
}
