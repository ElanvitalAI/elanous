import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import type { RecipeApiCard } from '../decide/recipe.js';
import type { Recipe } from '../graph-runner/capability-providers/computer-use-recipe.js';

// The Windows lane supplies trusted facts and a bound COM adapter, never recipe-authored code.
export interface OfficeRecipePort {
  facts(): { app: string; kind: string; recipeId: string; recordedVersion: string; currentVersion: string;
    saveControl: string; comAllowed: boolean };
  // Adapter must recheck the bound active document and before title, save it, then independently read back the effect.
  save(input: { method: string; version: string; before: string; after: string; binding: { app: string; pid: number; startedAt: string; frontmost: boolean };
    signal: AbortSignal }): Promise<{ confirmed: boolean; title: string }>;
}
// Read on first use: the desktop main bundle loads this module at start, and a file read there stops the whole app from starting.
let policy: { save?: Record<string, unknown> } | undefined;
const officePolicy = () => policy ??= parse(readFileSync(join(policiesDir(), 'office-recipe.yaml'), 'utf8')) as NonNullable<typeof policy>;
const methods = new Set(['Word.Document.Save', 'Excel.Workbook.Save']); // adapter protocol, not operating values

export function officePromotion(recipe: Recipe, runId: string, port: OfficeRecipePort): { card?: RecipeApiCard; reason?: string } {
  const f = port.facts();
  const method = officePolicy()?.save?.[f.kind];
  if (typeof method !== 'string' || !methods.has(method) || f.app !== recipe.target_app || f.recipeId !== recipe.id)
    return { reason: 'Office mapping unavailable; screen steps retained.' };
  if (f.comAllowed !== true) return { reason: 'COM blocked by policy; screen steps retained.' };
  if (!f.recordedVersion || f.recordedVersion !== f.currentVersion)
    return { reason: 'Office version mismatch; suggestion withheld.' };
  const [step] = recipe.steps;
  if (recipe.steps.length !== 1 || step?.verb !== 'click' || step.target.layer !== 'ax'
    || step.target.role !== 'button' || !f.saveControl || step.target.name !== f.saveControl)
    return { reason: 'No exact Office Save mapping; screen steps retained.' };
  return { card: Object.freeze({ title: 'Promote to API', runId, recipeId: recipe.id, app: recipe.target_app,
    button: step.target.name, before: step.expect.title, after: recipe.done.title, method,
    officeVersion: f.currentVersion }) };
}
