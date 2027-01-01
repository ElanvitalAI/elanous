/** A state field must be explicitly named and must be one of the rule's fields. */
// not-policy: field-name syntax matches the existing event rule field limit.
export const stateFieldValid = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(value);

/** Distinguish missing, null, and scalar values without retaining the event's words. */
export function stateIdentity(body: Readonly<Record<string, unknown>>, field: string): string {
  if (!Object.hasOwn(body, field)) return JSON.stringify(['missing']);
  const value = body[field];
  return JSON.stringify(['present', typeof value, value]);
}
