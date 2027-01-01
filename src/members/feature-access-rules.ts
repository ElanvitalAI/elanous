// This table controls presentation, not security. Existing authorization checks remain authoritative.
// No server import may enter this file: the web page asks the same question (scripts/ratchets/web-page-imports.test.ts).
import { parse } from 'yaml';
import tableText from '../../graphs/policies/feature-access.yaml' with { type: 'text' };
import { mayUseStudio, type StudioAccessQuestion } from './studio-access-rules.js';
import { paidPlansOpen } from './paid-plans.js';
import { memberFunctionShown, type MemberFunctionAvailability } from './closed-member-functions.js';
import type { StudioDeclaration } from '../plugins/core/studio.js';

export interface FeatureRow {
  id: string;
  name: { ko: string; en: string };
  tier: string;
  state: string;
  reason: string;
  audience?: 'hq' | 'everyone';
}

/** Recovery commands must remain available if their policy row is malformed. */
export const FEATURE_RECOVERY_COMMANDS = ['self-update', 'doctor', 'login', 'setup', 'start', 'feature'] as const;
export const isRecoveryCommand = (id: string): boolean => (FEATURE_RECOVERY_COMMANDS as readonly string[]).includes(id);
export function validFeatureRow(row: FeatureRow): boolean {
  return ['everyone', 'member', 'paid', 'company'].includes(row.tier) && ['open', 'preview', 'hidden'].includes(row.state)
    && typeof row.name?.ko === 'string' && typeof row.name?.en === 'string' && typeof row.reason === 'string';
}

export interface FeatureViewer extends StudioAccessQuestion {
  /** Membership and company status must come from an authenticated server, not a local preference. */
  member?: boolean;
  studio?: StudioDeclaration['access'];
  /** An already-loaded table, for an isolated simulation. */
  table?: readonly FeatureRow[];
  /** The member server's answer for the four functions it may close. Absent = nothing is closed. */
  functions?: readonly MemberFunctionAvailability[];
}

export function readFeatureTable(raw: unknown): readonly FeatureRow[] {
  try {
    const parsed: unknown = typeof raw === 'string' ? parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { features?: unknown }).features)) return [];
    return (parsed as { features: unknown[] }).features.filter((row): row is FeatureRow =>
      !!row && typeof row === 'object' && typeof (row as FeatureRow).id === 'string');
  } catch { return []; }
}

export const featureTable = readFeatureTable(tableText);

export interface FeatureDecision { allowed: boolean; state: 'open' | 'preview' | 'hidden' | 'invalid'; reason: string }

/** Synchronous and offline: the caller supplies already-known account facts. */
export function mayUseFeature(id: string, who?: FeatureViewer): FeatureDecision {
  if (who && !memberFunctionShown(id, who.functions)) return { allowed: false, state: 'hidden', reason: 'Closed by the member server.' };
  who ??= {};
  const row = (who.table ?? featureTable).find((item) => item.id === id);
  if (!row) return who.studio ? { ...mayUseStudio(who.studio, who), state: 'open' } : { allowed: true, state: 'open', reason: 'Open to everyone.' };
  if (!validFeatureRow(row)) {
    return { allowed: isRecoveryCommand(id), state: 'invalid', reason: 'Feature policy is invalid.' };
  }
  const state = row.state as FeatureDecision['state'];
  if (state === 'hidden' && who.company !== true) return { allowed: false, state, reason: 'Not open yet.' };
  let studioResult: ReturnType<typeof mayUseStudio> | undefined;
  if (who.studio) {
    studioResult = mayUseStudio(who.studio, who);
    if (!studioResult.allowed) return { ...studioResult, state };
  }
  if (row.tier === 'company' && who.company !== true) return { allowed: false, state, reason: 'Company workspace only.' };
  if (row.tier === 'member' && who.member !== true && who.company !== true) return { allowed: false, state, reason: 'Membership required.' };
  if (row.tier === 'paid' && (who.paidOpen ?? paidPlansOpen())) {
    const result = mayUseStudio({ mode: 'paid' }, who);
    return { ...result, state };
  }
  return studioResult ? { ...studioResult, state } : { allowed: true, state, reason: 'Open to everyone.' };
}

export function invalidFeatures(table = featureTable): FeatureRow[] {
  return table.filter(row => !validFeatureRow(row));
}

export function missingFeatures(items: readonly { id: string; name: string }[], table = featureTable): { id: string; name: string }[] {
  const known = new Set(table.map((row) => row.id));
  return items.filter((item) => !known.has(item.id));
}
