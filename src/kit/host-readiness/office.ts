// OFFICE-PC-READINESS — is this office PC ready for an office check? HQ has no login there: the PC answers over the relay with the version
// of its installed app and the free space of the drive the app is on. No answer is «unmeasured», never a verdict.
// Observe: the row GUARDIAN writes. Judge: host-readiness.yaml platforms.office. Recover: the PC stays out until it answers again.
import type { CheckResult, ReadinessHostFact, ReadinessRow } from './index.js';

export const OFFICE_CHECKS = ['relay', 'app', 'disk'] as const;
export type OfficeCheckId = typeof OFFICE_CHECKS[number];
export interface OfficeReadinessPolicy {
  readonly tag: string; readonly required: readonly OfficeCheckId[]; readonly minFreeGb: number; readonly maxAgeS: number; readonly purposes: readonly string[];
}
/** What the PC answered (the reply of the office check). */
export interface OfficeReport { readonly appVersion: string; readonly freeDiskBytes: number }

const GIB = 1024 ** 3;

/** The `platforms.office` section. Throws what is wrong with it. */
export function parseOfficePolicy(v: unknown): OfficeReadinessPolicy {
  const o = (v ?? {}) as Record<string, unknown>;
  const words = (key: string): string[] => {
    const list = o[key];
    if (!Array.isArray(list) || !list.length || list.some(x => typeof x !== 'string' || !x)) throw new Error(`platforms.office.${key}: names required`);
    return list as string[];
  };
  const positive = (key: string): number => {
    if (typeof o[key] !== 'number' || !(o[key] > 0)) throw new Error(`platforms.office.${key}: number > 0 required`);
    return o[key];
  };
  if (typeof o.tag !== 'string' || !/^role:[a-z][a-z0-9-]*$/u.test(o.tag)) throw new Error('platforms.office.tag: a role tag required');
  const required = words('required');
  if (required.some(id => !(OFFICE_CHECKS as readonly string[]).includes(id)) || !required.includes('relay')) throw new Error('platforms.office.required: known checks with relay');
  return { tag: o.tag, required: required as OfficeCheckId[], minFreeGb: positive('min_free_gb'), maxAgeS: positive('max_age_s'), purposes: words('purposes') };
}

export const isOfficePc = (tags: readonly string[] | undefined, p: OfficeReadinessPolicy | undefined): boolean => !!p && !!tags?.includes(p.tag);

/** Judge one answer. Pure. */
export function judgeOffice(report: OfficeReport, p: OfficeReadinessPolicy): { verdict: 'ready' | 'not-ready'; checks: CheckResult[]; failed: string[]; passed: string[] } {
  const need = (id: OfficeCheckId, ok: boolean, value: string): CheckResult => ({ id, ok, value, required: p.required.includes(id) });
  const free = Number.isFinite(report.freeDiskBytes) ? report.freeDiskBytes / GIB : -1;
  const checks = [
    need('relay', true, 'answered'),
    need('app', /^\d+\.\d+\.\d+/u.test(report.appVersion), report.appVersion || 'no version'),
    need('disk', free >= p.minFreeGb, free < 0 ? 'unmeasured' : `${Math.floor(free)} GB free (min ${p.minFreeGb})`),
  ];
  const failed = checks.filter(c => c.required && !c.ok).map(c => c.id);
  return { verdict: failed.length ? 'not-ready' : 'ready', checks, failed, passed: checks.filter(c => c.ok).map(c => c.id) };
}

/** Why this office PC may not take `purpose` · null = admitted. `row` = its current row (undefined when the health changed after it). Pure. */
export function officeBlocks(f: ReadinessHostFact, row: ReadinessRow | undefined, purpose: string, p: OfficeReadinessPolicy, held: readonly string[], nowMs: number): string | null {
  if (!p.purposes.includes(purpose)) return `readiness office PC takes ${p.purposes.join(', ')} only, not ${purpose}`;
  if (f.registryHealth && held.includes(f.registryHealth)) return `readiness office PC held (registry health ${f.registryHealth})`;
  if (!row) return 'readiness office PC unmeasured';
  if (row.verdict !== 'ready') return `readiness office PC not-ready: ${row.failed.join(',')}`;
  const missing = p.required.filter(id => !row.passed?.includes(id));
  if (missing.length) return `readiness office PC unmeasured: ${missing.join(',')}`;
  const ageS = (nowMs - Date.parse(row.at)) / 1000;
  return ageS >= 0 && ageS <= p.maxAgeS ? null : `readiness office PC stale (measured ${row.at}, max ${p.maxAgeS} s)`;
}
