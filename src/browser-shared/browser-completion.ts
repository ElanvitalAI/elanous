import { browserApprovalWords } from './browser-approval-words.js';

export interface BrowserCompletionState {
  readonly submitted: boolean;
  readonly approved: boolean;
  readonly method: string;
  readonly beforeText: string;
  readonly resultText: string;
}

export interface BrowserCompletionEvent {
  readonly name: string;
  readonly result: unknown;
}

export interface BrowserCompletionDecision {
  readonly kind: 'ignore' | 'confirmed' | 'unconfirmed';
  readonly line?: string;
}

const EMPTY: BrowserCompletionState = { submitted: false, approved: false, method: '', beforeText: '', resultText: '' };
const READ_NAMES = new Set(['desktop_browser_snapshot', 'desktop_browser_read', 'desktop_browser_steps', 'browser_read']);
const RESULT_WORDS = /\b(?:saved|updated|success(?:ful|fully)?|completed?|confirmed|accepted|applied|done)\b|(?:변경|저장|확인|적용|접수|전송|완료|처리)(?:이|가)?\s*(?:되었|됐|됨|했|하였|완료|성공)|완료|성공/iu;
// Any sign of a failure, a condition or a question on the line: then it proves nothing, and the person hears that the result was not seen.
const NEGATIVE_RESULT_WORDS = /\b(?:no|not|never|nothing|none|cannot|unable|unsaved|unsuccessful|incomplete|fail(?:s|ed|ure)?|error|denied|rejected|declined|invalid|incorrect|expired|before|until|unless|if|when|must|will|yet)\b|n[’']t\b|못|않|안\s*(?:되|됐|됨)|실패|오류|거부|거절|취소|불가|없|미완료|하면|\?\s*$/iu;
/** What a person can press or fill is an offer («Done», «저장»), not a result. */
const CONTROL_LINE = /^(?:button|link|textbox|searchbox|checkbox|radio|switch|combobox|option|menuitem|tab)\b(?=\s*(?:"|\[|$))/u;

function textFromResult(value: unknown): string {
  if (Array.isArray(value)) return value.map(textFromResult).filter(Boolean).join('\n');
  if (!value || typeof value !== 'object') return '';
  const row = value as Record<string, unknown>;
  return ['snapshot', 'text', 'value', 'output'].flatMap(key => typeof row[key] === 'string' ? [row[key] as string] : []).join('\n');
}

function lines(value: string): string[] {
  return value.split(/\r?\n/u).map(line => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/u, '').replace(/\s+/gu, ' ').trim()).filter(Boolean);
}

export function reduceBrowserCompletion(state: BrowserCompletionState = EMPTY, event: BrowserCompletionEvent): BrowserCompletionState {
  if (event.name === 'desktop_browser_steps' && Array.isArray(event.result)) {
    return event.result.reduce<BrowserCompletionState>((current, item) => {
      if (!item || typeof item !== 'object') return current;
      const row = item as Record<string, unknown>;
      const rawName = typeof row.name === 'string' ? row.name : typeof row.action === 'string' ? row.action : '';
      const name = rawName === 'click' ? 'desktop_browser_click' : rawName === 'type' ? 'desktop_browser_type' : rawName === 'read' ? 'desktop_browser_read' : rawName;
      return reduceBrowserCompletion(current, { name, result: row.result ?? row });
    }, state);
  }
  const result = event.result && typeof event.result === 'object' && !Array.isArray(event.result)
    ? event.result as Record<string, unknown> : {};
  if ((event.name === 'desktop_browser_click' || event.name === 'desktop_browser_type') && result.submitted === true) {
    return {
      submitted: true,
      approved: result.approved === true,
      method: typeof result.formMethod === 'string' ? result.formMethod.toUpperCase() : 'GET',
      beforeText: state.resultText,
      resultText: '',
    };
  }
  if (!READ_NAMES.has(event.name)) return state;
  const text = textFromResult(event.result);
  if (!state.submitted) return { ...state, resultText: text || state.resultText };
  return { ...state, resultText: text || state.resultText };
}

export function decideBrowserCompletion(state: BrowserCompletionState, locale = 'en'): BrowserCompletionDecision {
  if (!state.submitted || !state.approved || state.method === 'GET') return { kind: 'ignore' };
  const before = new Set(lines(state.beforeText));
  const result = lines(state.resultText).find(line => !before.has(line) && !CONTROL_LINE.test(line) && !NEGATIVE_RESULT_WORDS.test(line) && RESULT_WORDS.test(line));
  if (result) return { kind: 'confirmed', line: browserApprovalWords('The page confirms: “{line}”', locale).replace('{line}', result) };
  return { kind: 'unconfirmed', line: browserApprovalWords('The form was sent, but the result was not seen.', locale) };
}

const BARE_DONE_CLAIM = /^(?:all\s+)?(?:done|completed?|finished|saved|submitted|succeeded|완료|끝|저장\s*완료)\.?[!！]?$/iu;

/** Settle the final turn text against browser completion evidence so a bare "done" without an on-page result does not stand as done. */
export function settleBrowserCompletionText(state: BrowserCompletionState, finalText: string, locale = 'en'): string {
  const decision = decideBrowserCompletion(state, locale);
  if (!decision.line) return finalText;
  if (decision.kind === 'unconfirmed' && BARE_DONE_CLAIM.test(finalText.trim())) return decision.line;
  return `${finalText}\n${decision.line}`;
}

export const emptyBrowserCompletionState = (): BrowserCompletionState => EMPTY;
