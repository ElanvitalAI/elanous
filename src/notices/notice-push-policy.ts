// IPHONE-NOTICES — the rules of the sender for iPhones (graphs/policies/notice-push.yaml), read by the member server and by the computer.
import raw from '../../graphs/policies/notice-push.yaml';

export interface NoticePushPolicy {
  readonly apple: { readonly topic: string; readonly locked_words: string; readonly expires_s: number; readonly wait_ms: number };
  readonly google: { readonly expires_s: number; readonly wait_ms: number; readonly sign_in_ms: number; readonly sign_in_keeps_s: number };
  readonly limits: { readonly phones: number; readonly phone_per_hour: number; readonly per_hour: number; readonly per_day: number; readonly block_bytes: number; readonly keep_days: number };
  readonly headquarters: { readonly kinds: readonly string[] };
  readonly computer: { readonly pad_bytes: number; readonly wait_ms: number };
}
function check(value: NoticePushPolicy): NoticePushPolicy {
  const numbers = [value.apple.expires_s, value.apple.wait_ms, ...Object.values(value.google), ...Object.values(value.limits), ...Object.values(value.computer)];
  if (numbers.length !== 14 || !numbers.every(n => Number.isSafeInteger(n) && n > 0) || !Array.isArray(value.headquarters?.kinds) || !value.apple.topic || !value.apple.locked_words) throw new Error('notice-push.yaml is malformed');
  return value;
}
export const noticePushPolicy: NoticePushPolicy = check(raw as unknown as NoticePushPolicy);
