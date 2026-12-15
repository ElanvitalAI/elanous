import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

let cached: { narrowColumns: number; otherPopupInputIdleMs: number | undefined; cliAutofocus: boolean; waitingHintBlinkMs: number } | undefined;

export function popupLayoutPolicy() {
  if (cached) return cached;
  const policy = parse(readFileSync(new URL('../../graphs/policies/els-popup-terminal.yaml', import.meta.url), 'utf8')) as {
    narrow_columns: number;
    protect_other_popup_input: boolean;
    other_popup_input_idle_ms: number;
    cli_autofocus?: boolean;
    waiting_hint_blink_ms: number;
  };
  if (!Number.isSafeInteger(policy.narrow_columns) || policy.narrow_columns <= 0)
    throw new Error('els popup terminal policy: narrow_columns must be a positive integer');
  if (!Number.isSafeInteger(policy.other_popup_input_idle_ms) || policy.other_popup_input_idle_ms <= 0)
    throw new Error('els popup terminal policy: other_popup_input_idle_ms must be a positive integer');
  if (!Number.isSafeInteger(policy.waiting_hint_blink_ms) || policy.waiting_hint_blink_ms <= 0)
    throw new Error('els popup terminal policy: waiting_hint_blink_ms must be a positive integer');
  return cached = {
    cliAutofocus: policy.cli_autofocus !== false,
    waitingHintBlinkMs: policy.waiting_hint_blink_ms,
    narrowColumns: policy.narrow_columns,
    otherPopupInputIdleMs: policy.protect_other_popup_input === false ? undefined : policy.other_popup_input_idle_ms,
  };
}

export function narrowPopup(columns: number): boolean {
  return columns <= popupLayoutPolicy().narrowColumns;
}
