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

// Read only metadata, never values. Use the actual form owner (including form=)
// and bypass named controls that can shadow form.getAttribute.
const readField = `function () {
  const form = this.form;
  if (form) {
    const attr = key => Element.prototype.getAttribute.call(form, key)?.trim();
    const tool = attr("toolname");
    const description = attr("tooldescription");
    const param = this.getAttribute("name")?.trim();
    if (tool && description && param) {
      const hint = this.getAttribute("toolparamdescription")?.trim();
      return { tool, param, description, hint: hint || "" };
    }
  }
  return this.getAttribute("autocomplete") || "";
}`;

function declaration(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const { tool, param, description, hint } = value as Record<string, unknown>;
  if (typeof tool !== 'string' || !tool || typeof param !== 'string' || !param ||
      typeof description !== 'string' || !description || typeof hint !== 'string') return '';
  // Keep untrusted descriptions within a single snapshot line.
  const quote = (text: string) => JSON.stringify(text.replace(/\s+/g, ' '));
  return `webmcp=${quote(tool)} param=${quote(param)}${hint ? ' hint=' + quote(hint) : ''} description=${quote(description)}`;
}

// Join by backend identity, never by field order. An annotation cannot authorize a fill.
export async function formAnnotation(cdp: Cdp, backendNodeId: number, ref: string, name: string, fallback = classify): Promise<string> {
  let objectId: string | undefined;
  try {
    const resolved = await cdp('DOM.resolveNode', { backendNodeId });
    objectId = (resolved.object as { objectId?: string })?.objectId;
    if (!objectId) return '';
    const response = await cdp('Runtime.callFunctionOn', {
      objectId, returnByValue: true, silent: true, throwOnSideEffect: true,
      functionDeclaration: readField,
    });
    const token = (response.result as { value?: unknown })?.value;
    if (response.exceptionDetails) return '';
    if (typeof token !== 'string') {
      const metadata = declaration(token);
      return metadata ? `[ref=${ref} ${metadata}] ` : '';
    }
    const role = fallback(token, name);
    return role ? `[ref=${ref} field=${role}] ` : '';
  } catch {
    return ''; // Navigation or unsupported CDP. Preserve the ordinary AX line.
  } finally {
    if (objectId) await cdp('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}
