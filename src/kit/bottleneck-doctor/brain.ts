import type { Candidate, DoctorPolicy } from './model.js';

export type BrainVerdict = 'ok' | 'brain-failed';

/** BD-BRAIN-BUDGET: the brain asks its grades in order inside one total budget. Each ask races the remaining budget (a provider that
 *  ignores its abort signal cannot hold the node past the recipe timeout). No supported answer → the ranked first candidate, and the
 *  verdict says so (`brain-failed`) — the tick still prescribes deterministically and the observation is honest about it. */
export async function chooseWithin(candidates: readonly Candidate[], policy: DoctorPolicy, ask: (grade: string, options: readonly Candidate[]) => Promise<string | null>,
  now: () => number = Date.now): Promise<{ candidate: Candidate | undefined; brain: BrainVerdict; asks: number }> {
  const deadline = policy.brain_budget_ms ? now() + policy.brain_budget_ms : null;
  let asks = 0;
  for (const [index, grade] of policy.brain_grades.entries()) {
    for (let attempt = 0; attempt < (index === 0 ? policy.brain_attempts : 1); attempt++) {
      const remaining = deadline === null ? null : deadline - now();
      if (remaining !== null && remaining <= 0) return { candidate: candidates[0], brain: 'brain-failed', asks };
      asks++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const capped = remaining === null ? ask(grade, candidates)
        // wait-reason: the whole choice has one time budget; an answer later than the rest of it is not waited for
        : Promise.race([ask(grade, candidates), new Promise<null>(done => { timer = setTimeout(() => done(null), remaining); })]);
      const key = await capped.catch(() => null).finally(() => clearTimeout(timer));
      const selected = candidates.find(row => row.cause_key === key);
      if (selected) return { candidate: selected, brain: 'ok', asks };
    }
  }
  return { candidate: candidates[0], brain: 'brain-failed', asks };
}

export async function choose(candidates: readonly Candidate[], policy: DoctorPolicy, ask: (grade: string, options: readonly Candidate[]) => Promise<string | null>) {
  return (await chooseWithin(candidates, policy, ask)).candidate;
}
