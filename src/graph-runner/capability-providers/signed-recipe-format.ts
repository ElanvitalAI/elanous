import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { parseElementAnchor } from '../../rtcu/element-anchor.js';
import { readRecipe } from '../../browser-shared/recipe.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import type { Recipe, RecipeStep, ScreenTarget, ScreenLayer } from './computer-use-recipe.js';

const SCREEN_LAYERS = ['api', 'dom', 'ax', 'pixel'] as const;

export function recipeKey(goal: string, target_app: string): string {
  return 'recipe-' + createHash('sha256').update(JSON.stringify([target_app.trim(), goal.trim()])).digest('hex').slice(0, 16);
}

function canonical(r: Omit<Recipe, 'id' | 'sig'>) {
  return JSON.stringify([r.key, r.goal, r.target_app, r.revision, r.done.title, r.steps.map(s =>
    [s.verb, s.target.layer, s.target.role, s.target.name, s.expect.title, ...(s.verb === 'type' ? [s.text] : []), ...(s.target.anchor ? [s.target.anchor] : []), ...(s.irreversible !== undefined ? [{ irreversible: s.irreversible }] : [])])]);
}
export function recipeId(r: Omit<Recipe, 'id' | 'sig'>): string {
  return 'rcp-' + createHash('sha256').update(canonical(r)).digest('hex').slice(0, 16);
}

export const signOf = (r: Omit<Recipe, 'sig'>, signingKey: string) =>
  createHmac('sha256', signingKey).update(`rtcu-recipe/v1\u0000${r.id}\u0000${canonical(r)}`).digest('hex');
function signatureHolds(r: Omit<Recipe, 'sig'>, sig: unknown, signingKey: string | undefined): boolean {
  if (!signingKey || typeof sig !== 'string' || !/^[0-9a-f]{64}$/.test(sig)) return false;
  return timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(signOf(r, signingKey), 'hex'));
}

/** A typed value never stored: one the redactor would mask, one already masked upstream (the capability redacts its lines),
 *  or anything typed into a field named like a credential (a short secret is below any redactor's minimum). */
const CREDENTIAL_FIELD = /pass|pwd|secret|token|otp|one-time|\bpin\b|cvv|cvc|card-?number/i;
export const unstorable = (typed: string, field: ScreenTarget) =>
  redactSecretText(typed) !== typed || /\*\*\*|redacted/i.test(typed) || CREDENTIAL_FIELD.test(field.name);
export const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && !/[\r\n]/.test(v);
const isLayer = (v: unknown): v is ScreenLayer => SCREEN_LAYERS.includes(v as ScreenLayer);

/** A stored recipe's shape, copied into a new object. The signature is NOT checked: only for a caller that then asks the holder of
 *  the key (`recipe check-signature`) about this very copy. */
export function readUnverifiedRecipe(value: unknown): Recipe | null {
  if (!value || typeof value !== 'object') return null;
  let v: Record<string, unknown>;
  try { v = readRecipe(value, 'screen'); } catch { return null; }
  const done = v.done as Record<string, unknown> | null;
  if (!text(v.id) || !text(v.key) || !text(v.goal) || !text(v.target_app) || !Number.isSafeInteger(v.revision)
    || (v.revision as number) < 1 || !done || typeof done !== 'object' || !text(done.title) || !Array.isArray(v.steps) || !v.steps.length) return null;
  const steps: RecipeStep[] = [];
  for (const raw of v.steps as unknown[]) {
    const s = raw as Record<string, unknown> | null;
    const t = s?.target as Record<string, unknown> | null;
    const e = s?.expect as Record<string, unknown> | null;
    if (!s || !t || !e || !isLayer(t.layer) || !text(t.role) || !text(t.name) || !text(e.title)) return null;
    const anchor = t.anchor === undefined ? undefined : parseElementAnchor(t.anchor);
    if (t.anchor !== undefined && !anchor) return null;
    const target = { layer: t.layer, role: t.role, name: t.name, ...(anchor && { anchor }) };
    if (s.irreversible !== undefined && typeof s.irreversible !== 'boolean') return null;
    const marker = s.irreversible !== undefined ? { irreversible: s.irreversible as boolean } : {};
    if (s.verb === 'click') steps.push({ verb: 'click', target, expect: { title: e.title }, ...marker });
    else if (s.verb === 'type' && text(s.text) && !unstorable(s.text, target)) steps.push({ verb: 'type', target, text: s.text, expect: { title: e.title }, ...marker });
    else return null;
  }
  const recipe = { key: v.key, goal: v.goal, target_app: v.target_app, revision: v.revision as number, steps, done: { title: done.title } };
  if (v.key !== recipeKey(v.goal, v.target_app) || v.id !== recipeId(recipe)) return null;
  if (typeof v.sig !== 'string') return null;
  return { id: v.id, ...recipe, sig: v.sig };
}

/** A stored recipe → a recipe, or null when anything is malformed, edited after saving or not signed with this key
 *  (an untrusted recipe never replays · no key = nothing replays). */
export function parseRecipe(value: unknown, signingKey: string | undefined): Recipe | null {
  if (!signingKey) return null;
  const recipe = readUnverifiedRecipe(value);
  return recipe && signatureHolds(recipe, recipe.sig, signingKey) ? recipe : null;
}
