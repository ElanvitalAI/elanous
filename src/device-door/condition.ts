// The optional, deliberately small part of a ping that describes the device itself.
export interface DeviceCondition {
  readonly charge?: number;
  readonly charging?: boolean;
  readonly locked?: boolean;
}

// Live observations only: a device that has never reported anything has no entry.
const observed = new Map<string, DeviceCondition>();
export function conditionOf(id: string): DeviceCondition | undefined { return observed.get(id); }
export function rememberCondition(id: string, condition: DeviceCondition): void { observed.set(id, condition); }
export function conditionText(condition?: DeviceCondition): string {
  if (!condition) return '';
  const parts = [condition.charge === undefined ? '' : `${condition.charge}%`, condition.charging === undefined ? '' : condition.charging ? 'charging' : 'not charging', condition.locked === undefined ? '' : condition.locked ? 'locked to app' : 'not locked to app'].filter(Boolean);
  return parts.length ? ` · ${parts.join(' · ')}` : '';
}

/** Invalid fields are ignored, not coerced; a ping without any measurements stays silent. */
export function readCondition(value: unknown): DeviceCondition | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const charge = typeof v.charge === 'number' && Number.isInteger(v.charge) && v.charge >= 0 && v.charge <= 100 ? v.charge : undefined; // not-policy: percent bounds
  const charging = typeof v.charging === 'boolean' ? v.charging : undefined;
  const locked = typeof v.locked === 'boolean' ? v.locked : undefined;
  if (charge === undefined && charging === undefined && locked === undefined) return undefined;
  return { ...(charge === undefined ? {} : { charge }), ...(charging === undefined ? {} : { charging }), ...(locked === undefined ? {} : { locked }) };
}
