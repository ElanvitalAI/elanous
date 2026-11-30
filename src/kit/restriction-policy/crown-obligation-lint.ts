// Read explicit obligations only: allow-lists and guarded actions never imply execution.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { directiveCardsPath } from '../crown-directive/index.js';
import { lintCrownExecutionConflict, loadRestrictionSnapshot, type Restriction } from './restrictions.js';

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();

/** No partial/absent or malformed obligation can be reported as clear. */
export function lintDirectiveObligations(raw: string, restrictions: readonly Restriction[], now: Date) {
  const results: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  if (!Number.isFinite(now.getTime())) return [{ verdict: 'unknown', reason: 'invalid clock' }];
  for (const [index, line] of raw.split('\n').entries()) {
    if (!line.trim()) continue;
    let c: unknown;
    try { c = JSON.parse(line); } catch { results.push({ verdict: 'unknown', line: index + 1, reason: 'malformed card' }); continue; }
    if (!object(c) || !text(c.id)) { results.push({ verdict: 'unknown', line: index + 1, reason: 'missing card id' }); continue; }
    // Match the authoritative first-record-wins reader.
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const expiry = typeof c.expiresAt === 'string' ? Date.parse(c.expiresAt) : NaN;
    if (!Number.isFinite(expiry)) { results.push({ verdict: 'unknown', cardId: c.id, reason: 'invalid expiry' }); continue; }
    if (expiry <= now.getTime()) continue;
    const base = { cardId: c.id, source: c.source, revision: c.revision, scope: c.scope, quote: c.quote };
    const fields = ['requiredExecutions', 'obligations', 'evidenceRequirements'].filter(k => c[k] !== undefined);
    if (!text(c.source) || !text(c.revision) || !text(c.scope) || !text(c.quote) || fields.length !== 1 || !Array.isArray(c[fields[0]]) || !(c[fields[0]] as unknown[]).length) {
      results.push({ ...base, verdict: 'unknown', reason: 'missing provenance, revision, scope, or explicit obligations' }); continue;
    }
    for (const [i, item] of (c[fields[0]] as unknown[]).entries()) {
      if (!object(item) || (fields[0] === 'evidenceRequirements' && item.kind !== 'execution') || !text(item.action) || !text(item.completionCriterion) || (!text(item.cell) && !text(item.hand)) || (item.cell !== undefined && !text(item.cell)) || (item.hand !== undefined && !text(item.hand))) {
        results.push({ ...base, obligationIndex: i, verdict: 'unknown', reason: 'missing explicit action, target or completion criterion' }); continue;
      }
      // A card's scope must structurally cover its explicit target. Free-form scopes
      // cannot prove applicability, even if the target happens to match a restriction.
      const scope = /^(cell|hand):([A-Za-z0-9][A-Za-z0-9._-]*|\*)$/i.exec(c.scope as string);
      const scopedTarget = scope && item[scope[1].toLowerCase()];
      if (!scope || !text(scopedTarget) || (scope[2] !== '*' && scope[2].toUpperCase() !== scopedTarget.toUpperCase())) {
        results.push({ ...base, obligationIndex: i, verdict: 'unknown', reason: 'card scope does not establish applicability to explicit target' }); continue;
      }
      results.push({ ...base, obligationIndex: i, action: item.action, cell: item.cell, hand: item.hand, completionCriterion: item.completionCriterion,
        ...lintCrownExecutionConflict(restrictions, { source: c.source as string, action: item.action, cell: item.cell as string | undefined, hand: item.hand as string | undefined }, now) });
    }
  }
  return results.length ? results : [{ verdict: 'unknown', reason: 'no active explicit obligations' }];
}

/** Snapshot both inputs once; unreadable/malformed policy or card store is unknown, never clear. */
export function checkDirectiveObligations(stateRoot: string, policyPath: string, now = new Date()) {
  try {
    const raw = readFileSync(directiveCardsPath(stateRoot), 'utf8');
    const snapshot = loadRestrictionSnapshot(policyPath);
    return { cards: `sha256:${createHash('sha256').update(raw).digest('hex')}`, policy: `sha256:${snapshot.version}`, results: lintDirectiveObligations(raw, snapshot.restrictions, now) };
  } catch (error) {
    return { cards: 'unavailable', policy: 'unavailable', results: [{ verdict: 'unknown', reason: `read or lint failed: ${String(error)}` }] };
  }
}
