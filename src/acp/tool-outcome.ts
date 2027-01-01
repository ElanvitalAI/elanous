// CHAT-FAILED-TOOL-SAYS-FAILED — one reading of a tool's own answer, for the log, the wire and the page.
// A tool that could not do its work often answers normally: `{ ok: false, code, error }`, `{ error }` or `{ isError: true }`.
// Pure and free of node imports: the page reads it too.

/** denied = the person said no · refused = the rules said no · timeout = no answer in time · failed = everything else. */
export type ToolFailure = 'failed' | 'denied' | 'refused' | 'timeout';

const record = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

/** Why the tool did not do its work, or null when its answer does not say so. */
export function toolFailure(result: unknown): ToolFailure | null {
  const top = record(result);
  if (!top) return null;
  const body = record(top.structured) ?? top;
  if (body.paused === true) return null; // it waits for its next call after the person's yes; nothing failed
  const error = [body.error, top.error].find((v): v is string => typeof v === 'string' && v.trim() !== '');
  // The answer's own `ok` decides first: a tool that says it worked may still carry the words of a warning.
  const failed = body.ok === false || top.ok === false || body.isError === true || top.isError === true
    || (error !== undefined && body.ok !== true);
  if (!failed) return null;
  const code = String(body.code ?? top.code ?? '').toLowerCase();
  if (/time[-_ ]?out|timed[-_ ]?out|approval-expired/.test(code) || (!code && /\btimed out\b|did not answer within/i.test(error ?? ''))) return 'timeout';
  if (/denied|declined|cancelled-by/.test(code)) return 'denied';
  if (/refused|forbidden|not-allowed/.test(code)) return 'refused';
  return 'failed';
}

export const TOOL_FAILURE_WORDS: Record<ToolFailure, string> = {
  failed: 'It did not work',
  denied: 'You said no',
  refused: 'Not allowed',
  timeout: 'No answer in time',
};
