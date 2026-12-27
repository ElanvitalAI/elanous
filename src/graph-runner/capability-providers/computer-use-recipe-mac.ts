// Trusted desktop world facts bind a reviewed shortcut to one screen transition. The recipe supplies no program text.
import { execFile } from 'node:child_process';
import policy from '../../../graphs/policies/computer-use.yaml';
import { proposeRecipeApi, type RecipeApiCard } from '../../decide/recipe.js';
import type { NativeHostOptions } from './computer-use-host-native.js';
import type { Recipe, ScreenView } from './computer-use-recipe.js';

export interface MacRecipeRuntime {
  readonly shortcut: { readonly name: string; readonly app: string; readonly button: string; readonly before: string; readonly after: string };
  observe(): Promise<ScreenView>;
  /** A trusted read-only API availability check for this exact shortcut, if provided by the host. */
  check?(name: string, signal: AbortSignal): Promise<boolean>;
  /** Synthetic process boundary for SimKit; never supplied by graph input. */
  listBoundary?: { platform: string; list: ListShortcuts };
  /** Synthetic process boundary for SimKit; production uses the system Shortcuts executable. */
  execute?: (name: string, signal: AbortSignal) => Promise<void>;
}

export interface MacRecipeReplayConfig {
  readonly runId: string;
  readonly allowedApps: readonly string[];
  readonly signal: AbortSignal;
  readonly shortcut: MacRecipeRuntime['shortcut'];
  readonly observe: MacRecipeRuntime['observe'];
  readonly approve: (card: RecipeApiCard) => Promise<boolean>;
  readonly host: Omit<NativeHostOptions, 'backend'>;
  readonly check?: MacRecipeRuntime['check'];
  readonly listBoundary?: MacRecipeRuntime['listBoundary'];
  readonly execute?: MacRecipeRuntime['execute'];
}

/** Construct the Mac Shortcuts replay dependency from mapping, observation, approval, and native host wiring. */
export function createMacRecipeReplay(config: MacRecipeReplayConfig) {
  return {
    runId: config.runId,
    allowedApps: [...config.allowedApps],
    signal: config.signal,
    approve: config.approve,
    host: config.host,
    runtime: {
      shortcut: { ...config.shortcut },
      observe: config.observe,
      ...(config.check && { check: config.check }),
      ...(config.listBoundary && { listBoundary: config.listBoundary }),
      ...(config.execute && { execute: config.execute }),
    },
  };
}

export function proposeMacRecipeApi(recipe: Recipe, runId: string, runtime: MacRecipeRuntime) {
  const s = runtime.shortcut;
  if (!s.name.trim() || /[\r\n\0]/.test(s.name) || s.name.startsWith('-')) return;
  const card = proposeRecipeApi(recipe, runId, { shortcut: s.name });
  return card && card.app === s.app && card.button === s.button && card.before === s.before && card.after === s.after
    ? card : undefined;
}

type ListShortcuts = (signal: AbortSignal, maxBytes: number) => Promise<string>;

/** Read names only. The injected process boundary exists for simulated devices. */
export function createShortcutCheck(options: { platform?: string; list?: ListShortcuts } = {}) {
  return async (name: string, signal: AbortSignal): Promise<boolean> => {
    const { timeout_ms: timeout, max_bytes: maxBytes } = policy.shortcut_list;
    if ((options.platform ?? process.platform) !== 'darwin' || signal.aborted || !name.trim()
      || /[\r\n\0]/.test(name) || !Number.isSafeInteger(timeout) || timeout <= 0
      || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) return false;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeout);
    const list: ListShortcuts = options.list ?? ((run, maxBuffer) => new Promise((resolve, reject) => {
      execFile('/usr/bin/shortcuts', ['list'], { signal: run, timeout, maxBuffer, encoding: 'utf8' },
        (error, stdout) => error ? reject(error) : resolve(stdout));
    }));
    try {
      const cancelled = new Promise<never>((_, reject) => {
        if (controller.signal.aborted) reject(new Error('cancelled'));
        else controller.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      });
      const output = await Promise.race([list(controller.signal, maxBytes), cancelled]);
      if (controller.signal.aborted || Buffer.byteLength(output, 'utf8') > maxBytes || !output.endsWith('\n')) return false;
      return output.split(/\r?\n/).filter(line => line === name).length === 1;
    } catch { return false; }
    finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
  };
}

export const checkShortcut = createShortcutCheck();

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
  if (signal.aborted) return refused;
  if (before.app !== card.app || before.title !== card.before
    || before.elements.filter(e => e.layer === 'ax' && e.role === 'button' && e.name === card.button).length !== 1)
    return { ...refused, reason: 'Shortcuts screen precondition did not match' };
  // Once started, a nonzero exit or failed postcondition is ambiguous: keep the screen recipe, never replay a click.
  await (runtime.execute ?? executeShortcut)(s.name, signal);
  const after = await runtime.observe();
  return { applied: !signal.aborted && after.app === card.app && after.title === card.after, started: true };
}
