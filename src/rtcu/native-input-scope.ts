import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import pack from '../../graphs/policies/computer-use.yaml';
type Fields = Record<string, unknown>;
export const NATIVE_INPUT_OPT_IN = 'computer-use-test-input.json';

export interface NativeInputPolicy { apps: readonly string[]; chords: readonly string[]; cellApps: readonly string[]; dragApps: readonly string[]; cellKeys: readonly string[]; cellFormula: RegExp; maxText: number; maxFill: number; chunk: number; frameEdge: number; graph: string; node: string; cellsRole: string; cellsTimeoutMs: number }
export function parseNativeInputPolicy(doc: unknown): NativeInputPolicy {
  const raw = (doc as { native_input?: Fields } | null)?.native_input;
  const names = (v: unknown, ok: RegExp) => {
    if (!Array.isArray(v) || !v.every(n => typeof n === 'string' && ok.test(n))) throw new Error('Invalid native_input policy');
    return v as string[];
  };
  const size = (v: unknown, max: number) => {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new Error('Invalid native_input policy');
    return Math.min(v, max);
  };
  const label = (v: unknown) => {
    if (typeof v !== 'string' || !/^[\w-]+$/.test(v)) throw new Error('Invalid native_input policy');
    return v;
  };
  const formula = (v: unknown) => {
    if (typeof v !== 'string' || !v.startsWith('^') || !v.endsWith('$')) throw new Error('Invalid native_input policy');
    return v;
  };
  return { graph: label(raw?.run_graph), node: label(raw?.run_node), cellsRole: label(raw?.cells_role), cellsTimeoutMs: size(raw?.cells_timeout_ms, 120_000), apps: names(raw?.test_apps, /^[\w.-]+$/), chords: names(raw?.chords, /^ctrl\+[a-z]$/),
    cellApps: names(raw?.cell_apps, /^[\w.-]+$/), dragApps: names(raw?.drag_apps, /^[\w.-]+$/), cellKeys: names(raw?.cell_keys, /^(?:enter|tab)$/), cellFormula: new RegExp(formula(raw?.cell_formula_re)),
    maxText: size(raw?.max_text_chars, 512), maxFill: size(raw?.max_fill_cells, 120), chunk: size(raw?.chunk_chars, 32), frameEdge: size(raw?.frame_max_edge, 4096) };
}
export const nativeInputPolicy = parseNativeInputPolicy(pack);

/** null = input stays closed (the shipped state). Never opens inside the packaged desktop app. */
export function nativeInputScope(configDir: string, app: string, env: { host?: string; packaged?: boolean; policy?: NativeInputPolicy } = {}):
  { apps: readonly string[]; chords: readonly string[]; drag?: true } | null {
  if (env.packaged ?? !!process.versions.electron) return null;
  const policy = env.policy ?? nativeInputPolicy;
  let file: { host?: unknown; apps?: unknown };
  try { file = JSON.parse(readFileSync(join(configDir, NATIVE_INPUT_OPT_IN), 'utf8')); } catch { return null; }
  const host = (env.host ?? hostname()).trim().toLowerCase();
  if (!host || typeof file?.host !== 'string' || file.host.trim().toLowerCase() !== host) return null;
  if (!Array.isArray(file.apps) || !file.apps.includes(app) || !policy.apps.includes(app)) return null;
  return { apps: [app], chords: policy.cellApps.includes(app) ? [...policy.chords, ...policy.cellKeys] : policy.chords,
    ...(policy.dragApps.includes(app) && { drag: true as const }) };
}

