// Observation: each attempt retains its step log and receipt.
// Judgment: only fresh, same-head pass receipts advance the streak.
// Recovery: stop on the first failure or human handoff; never retry device input.
import { runScenario } from './win-scenario-runner.js';
import { winPolicy } from './win-real-machine.js';

type Input = Parameters<typeof runScenario>[0];
export async function runConsecutiveScenario(input: Input) {
  if (input.dryRun || input.skip?.length) throw Error('Consecutive runs require complete live scenarios');
  const policy = winPolicy() as ReturnType<typeof winPolicy> & { scenario: { consecutive_runs: number } };
  const configured = policy.scenario.consecutive_runs;
  if (!Number.isSafeInteger(configured) || configured < 1) throw Error('Invalid consecutive run policy');
  const required = Math.min(configured, 10);
  const attempts: Awaited<ReturnType<typeof runScenario>>[] = [];
  const logs = new Set<string>();
  for (let index = 0; index < required; index++) {
    const attempt = await runScenario(input);
    attempts.push(attempt);
    const receipt = attempt.receipt;
    if (attempt.result !== 'pass' || receipt?.result !== 'pass' || receipt.head !== input.head ||
        receipt.pr !== input.pr || !receipt.logSha256 || !attempt.log || logs.has(attempt.log)) {
      return { result: 'fail' as const, required, consecutive: logs.size, attempts,
        reason: attempt.reason === 'pass' ? 'invalid-receipt' : attempt.reason ?? 'invalid-receipt' };
    }
    logs.add(attempt.log);
  }
  return { result: 'pass' as const, required, consecutive: logs.size, attempts };
}
