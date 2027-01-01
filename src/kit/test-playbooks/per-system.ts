import type { PlaybookStep } from './types.js';

export type PerSystemText = { mac: string; windows: string };

export function isPerSystemText(value: unknown): value is PerSystemText {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => key === 'mac' || key === 'windows')
    && typeof (value as PerSystemText).mac === 'string' && !!(value as PerSystemText).mac.trim()
    && typeof (value as PerSystemText).windows === 'string' && !!(value as PerSystemText).windows.trim();
}

function select(value: PerSystemText, kind: string): string {
  if (kind !== 'mac' && kind !== 'windows') throw new Error(`not-measured: per-system value has no ${kind} choice`);
  return value[kind];
}

/** Resolve only the explicitly system-specific fields; leave all other recipe data unchanged. */
export function resolveStepForSystem(step: PlaybookStep, kind: string): PlaybookStep {
  if (step.do === 'press' && step.keys) {
    const keys = !Array.isArray(step.keys) && typeof step.keys === 'object' ? select(step.keys, kind) : step.keys;
    const mod = (key: string) => key.replace(/(^|\+)\s*Mod\s*(?=\+|$)/gi, (_match, prefix: string) => {
      if (kind !== 'mac' && kind !== 'windows') throw new Error(`not-measured: Mod has no ${kind} choice`);
      return `${prefix}${kind === 'mac' ? 'Cmd' : 'Ctrl'}`;
    });
    step.keys = Array.isArray(keys) ? keys.map(mod) : mod(keys);
  }
  if (step.expect) {
    const expect = step.expect;
    if (isPerSystemText(expect.text)) expect.text = select(expect.text, kind);
    if (isPerSystemText(expect.contains)) expect.contains = select(expect.contains, kind);
    if (expect.visible && typeof expect.visible === 'object' && !Array.isArray(expect.visible)) {
      const visible = expect.visible as Record<string, unknown>;
      if (isPerSystemText(visible.text)) visible.text = select(visible.text, kind);
    }
  }
  return step;
}
