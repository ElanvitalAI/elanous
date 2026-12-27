export type BrowserStep = { verb: string; args: Record<string, unknown> };
export type BrowserStepReply = Record<string, unknown>;
export type BrowserStepContinuation = { index: number; verb: string; result: BrowserStepReply };

export interface BrowserStepsLimits {
  maxSteps: number;
  /** Aggregate budget checked before starting the next step; never cuts an invoked step short. */
  maxDurationMs?: number;
}

/** Says once what a slow step waits for, so that a long first call is not silent. */
export async function sayWhileWaiting<T>(step: string, afterMs: number, say: (text: string) => void, work: () => Promise<T>): Promise<T> {
  const timer = setTimeout(() => say(`Waiting for the Elanous browser to finish: ${step}`), afterMs); // tell the person why this call is still waiting
  try { return await work(); } finally { clearTimeout(timer); }
}

/** Execute a validated list exactly once, stopping when the caller cannot safely continue.
 * Validation of every item happens before invoking any action. The caller supplies the
 * same argument validation and execution used by the individual browser tools.
 */
export async function runBrowserSteps(
  input: unknown,
  validate: (step: BrowserStep) => boolean,
  invoke: (step: BrowserStep, index: number) => Promise<BrowserStepReply>,
  limits?: BrowserStepsLimits,
): Promise<BrowserStepReply> {
  const maxSteps = limits?.maxSteps ?? Number.MAX_SAFE_INTEGER;
  const startedAt = performance.now();
  if (!Array.isArray(input) || input.length < 1 || input.length > maxSteps) {
    return { ok: false, code: 'bad-request', output: `Provide between 1 and ${maxSteps} browser steps.`, results: [] };
  }
  const steps: BrowserStep[] = [];
  for (let index = 0; index < input.length; index++) {
    const item = input[index];
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        typeof item.verb !== 'string' || !item.args || typeof item.args !== 'object' || Array.isArray(item.args) ||
        Object.keys(item).some(key => key !== 'verb' && key !== 'args') || !validate(item as BrowserStep)) {
      return { ok: false, code: 'bad-request', stoppedAt: index, output: `Invalid browser step ${index + 1}; nothing was run.`, results: [] };
    }
    steps.push(item as BrowserStep);
  }
  /** `ms` = how long the step took, so that a slow list shows which step it was. */
  const results: Array<{ index: number; verb: string; ms?: number; result: BrowserStepReply }> = [];
  for (let index = 0; index < steps.length; index++) {
    if (limits?.maxDurationMs !== undefined && performance.now() - startedAt >= limits.maxDurationMs) {
      const completed = index === 0 ? 'No browser steps were completed.' : `Browser steps completed through step ${index}.`;
      return { ok: false, code: 'steps-timeout', stoppedAt: index, results, output: `${completed} Step ${index + 1} was not started.` };
    }
    const step = steps[index]!;
    const stepStartedAt = performance.now();
    let result: BrowserStepReply;
    try { result = await invoke(step, index); }
    catch { result = { ok: false, code: 'result-unknown', output: 'The action result is unknown. Check the page before continuing; do not repeat it.' }; }
    if (result.continuedResults !== undefined && !Array.isArray(result.continuedResults)) {
      return { ok: false, code: 'result-unknown', stoppedAt: index, results, output: 'The continuation result is invalid. Check the page before continuing; do not repeat any action.' };
    }
    const continuation = Array.isArray(result.continuedResults) ? result.continuedResults : [];
    const visibleResult = { ...result };
    delete visibleResult.continuedResults;
    results.push({ index, verb: step.verb, ms: Math.round(performance.now() - stepStartedAt), result: visibleResult });
    let lastContinuedIndex = index;
    let controlResult = visibleResult;
    for (const item of continuation) {
      const row = item as Partial<BrowserStepContinuation> | null;
      if (!row || typeof row !== 'object' || Array.isArray(row) || row.index !== lastContinuedIndex + 1 || row.index >= steps.length || row.verb !== steps[row.index]?.verb || !row.result || typeof row.result !== 'object' || Array.isArray(row.result)) {
        return { ok: false, code: 'result-unknown', stoppedAt: lastContinuedIndex + 1, results, output: 'The continuation result is invalid. Check the page before continuing; do not repeat any action.' };
      }
      results.push({ index: row.index as number, verb: row.verb, result: row.result as BrowserStepReply });
      lastContinuedIndex = row.index as number;
      controlResult = row.result as BrowserStepReply;
    }
    if (lastContinuedIndex > index) index = lastContinuedIndex;
    const handoff = controlResult.handoff as { mode?: unknown } | undefined;
    // The single-step runtime marks a completed approval. Pause here when the
    // caller still has another item to start; a final approved item completes
    // the whole list.
    if (controlResult.ok !== true || handoff?.mode === 'handed-off' || controlResult.confirmation || controlResult.signIn ||
        (controlResult.approvalRequested === true && index < steps.length - 1)) {
      const approvalStop = controlResult.approvalRequested === true && controlResult.ok === true && index < steps.length - 1;
      const stoppedVerb = results.find(row => row.index === index)?.verb ?? step.verb;
      return { ok: false, code: 'steps-stopped', stoppedAt: index, results, output: approvalStop
        ? `Step ${index + 1} (${stoppedVerb}) was done after approval; step ${index + 2} was not started yet.`
        : `Stopped at step ${index + 1} (${stoppedVerb}). ${String(controlResult.output ?? result.output ?? '')}` };
    }
  }
  return { ok: true, results, output: 'Browser steps completed.' };
}
