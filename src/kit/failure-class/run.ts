/** Structured terminal evidence shared by the run lifecycle agents. */
export interface RunFailureEvidence {
  readonly cls?: string | null;
  readonly site?: string;
}

export interface RunFailureClass {
  readonly code: string;
  readonly cls: string;
  readonly kind: 'infra' | 'content' | 'unknown';
}

export const RUN_NO_PROGRESS_SITE = 'run-supervisor:no-progress';
export const RUN_NO_PROGRESS_CLASS = 'no-progress';

export function classifyRunFailure({ cls, site }: RunFailureEvidence): RunFailureClass {
  const code = cls && cls !== 'unclassified' ? cls
    : site === RUN_NO_PROGRESS_SITE ? RUN_NO_PROGRESS_CLASS : 'unclassified';
  const kind = code === 'unclassified' ? 'unknown'
    : /provider|auth|pod-died|pod-vanished|env-unrelated/u.test(code) ? 'infra' : 'content';
  return { code, cls: code === 'unclassified' ? code : `run:${code}`, kind };
}

export function runFailureEvidence(run: {
  readonly terminal: (RunFailureEvidence & { readonly kind: string; readonly cls: string }) | null;
  readonly lastNodeOutcome: string | null;
}): { readonly cls: string; readonly site?: string } {
  const terminal = run.terminal;
  if (terminal?.kind === 'stop') {
    return { cls: terminal.cls, ...(terminal.site === undefined ? {} : { site: terminal.site }) };
  }
  const outcome = run.lastNodeOutcome ?? terminal?.cls;
  return { cls: !outcome || outcome === 'failed' ? 'unclassified' : outcome };
}
