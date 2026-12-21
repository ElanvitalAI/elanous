import labels from '../../graphs/policies/browser-form-labels.yaml';
import policy from '../../graphs/policies/desktop-browser-policy.js';
import type { Cdp } from './browser-agent-actions.js';

const roles = ['username', 'current-password', 'new-password', 'one-time-code'] as const;
type FieldRole = typeof roles[number];
const otp = (policy as { otp_autofill: { field_hints: string[]; field_excludes: string[] } }).otp_autofill;

function classify(raw: string, name: string): FieldRole | undefined {
  const tokens = raw.toLowerCase().split(/\s+/);
  const explicit = roles.filter(role => tokens.includes(role));
  if (explicit.length) return explicit.length === 1 ? explicit[0] : undefined;

  const label = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  for (const role of roles) {
    if (role !== 'one-time-code' && (labels as Record<string, string[]>)[role]?.includes(label)) return role;
  }
  if (otp.field_excludes.some(word => label.includes(word))) return;
  const words = label.split(' ');
  if (otp.field_hints.some(hint => /[가-힣]/.test(hint) ? label.includes(hint) : words.includes(hint))) {
    return 'one-time-code';
  }
}

// Join by backend identity, never by field order. Read only autocomplete, not the
// attribute list (which may contain a value). A stale ref cannot authorize a fill.
export async function formAnnotation(cdp: Cdp, backendNodeId: number, ref: string, name: string): Promise<string> {
  let objectId: string | undefined;
  try {
    const resolved = await cdp('DOM.resolveNode', { backendNodeId });
    objectId = (resolved.object as { objectId?: string })?.objectId;
    if (!objectId) return '';
    const response = await cdp('Runtime.callFunctionOn', {
      objectId, returnByValue: true, silent: true, throwOnSideEffect: true,
      functionDeclaration: 'function () { return this.getAttribute("autocomplete") || ""; }',
    });
    const token = (response.result as { value?: unknown })?.value;
    if (response.exceptionDetails || typeof token !== 'string') return '';
    const role = classify(token, name);
    return role ? `[ref=${ref} field=${role}] ` : '';
  } catch {
    return ''; // Navigation or unsupported CDP. Preserve the ordinary AX line.
  } finally {
    if (objectId) await cdp('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}
