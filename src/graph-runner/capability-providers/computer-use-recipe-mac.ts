// Trusted desktop world facts bind a reviewed shortcut to one screen transition. The recipe supplies no program text.
import { execFile } from 'node:child_process';
import { proposeRecipeApi, type RecipeApiCard } from '../../decide/recipe.js';
import type { Recipe, ScreenView } from './computer-use-recipe.js';

export interface MacRecipeRuntime {
  readonly shortcut: { readonly name: string; readonly app: string; readonly button: string; readonly before: string; readonly after: string };
  observe(): Promise<ScreenView>;
  /** Synthetic process boundary for SimKit; production uses the system Shortcuts executable. */
  execute?: (name: string, signal: AbortSignal) => Promise<void>;
}

export function proposeMacRecipeApi(recipe: Recipe, runId: string, runtime: MacRecipeRuntime) {
  const s = runtime.shortcut;
  if (!s.name.trim() || /[\r\n\0]/.test(s.name) || s.name.startsWith('-')) return;
  const card = proposeRecipeApi(recipe, runId, { shortcut: s.name });
  return card && card.app === s.app && card.button === s.button && card.before === s.before && card.after === s.after
    ? card : undefined;
}

function executeShortcut(name: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/shortcuts', ['run', name], { signal, env: process.env }, error => error ? reject(error) : resolve());
  });
}

export async function runMacRecipeApi(card: RecipeApiCard, runtime: MacRecipeRuntime, signal: AbortSignal) {
  const refused = { applied: false, started: false };
  const s = runtime.shortcut;
  if ((!runtime.execute && process.platform !== 'darwin') || signal.aborted || card.method !== 'shortcuts.run'
    || card.shortcut !== s.name || card.app !== s.app || card.button !== s.button || card.before !== s.before || card.after !== s.after)
    return refused;
  const before = await runtime.observe();
  if (signal.aborted || before.app !== card.app || before.title !== card.before
    || before.elements.filter(e => e.layer === 'ax' && e.role === 'button' && e.name === card.button).length !== 1) return refused;
  // Once started, a nonzero exit or failed postcondition is ambiguous: keep the screen recipe, never replay a click.
  await (runtime.execute ?? executeShortcut)(s.name, signal);
  const after = await runtime.observe();
  return { applied: !signal.aborted && after.app === card.app && after.title === card.after, started: true };
}
