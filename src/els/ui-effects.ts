// ELAN-SIM-ELS-SURFACE — the closed registry of YAML-screen `emit:` verbs (graphs/policies/els-ui-effects.yaml ·
// 내부 문서 `ELS-UI-YAML` §11e). One reader, one file: a screen's button or list can only fire a verb named here (or the
// base four of ui-bind.ts); `decide` is act-human whatever the file says. A broken file throws, naming the field (absent ≠ default).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export type UiEffectGrade = 'act-view' | 'act-human';
export interface UiEffectVerb { readonly verb: string; readonly grade: UiEffectGrade; readonly door: string }

export const uiEffectsPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'els-ui-effects.yaml');

const VERB_RE = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/u;

export function parseUiEffects(text: string): ReadonlyMap<string, UiEffectVerb> {
  const raw = parse(text) as { version?: unknown; verbs?: unknown } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('els-ui-effects policy: version must be 1');
  if (!raw.verbs || typeof raw.verbs !== 'object' || Array.isArray(raw.verbs)) throw new Error('els-ui-effects policy: verbs must be a map');
  const out = new Map<string, UiEffectVerb>();
  for (const [verb, row] of Object.entries(raw.verbs as Record<string, unknown>)) {
    if (!VERB_RE.test(verb)) throw new Error(`els-ui-effects policy: verbs.${verb} — a registered verb is <family>.<name>`);
    const r = row as { grade?: unknown; door?: unknown } | null;
    if (!r || (r.grade !== 'act-view' && r.grade !== 'act-human')) throw new Error(`els-ui-effects policy: verbs.${verb}.grade must be act-view or act-human`);
    if (typeof r.door !== 'string' || !r.door.trim()) throw new Error(`els-ui-effects policy: verbs.${verb}.door must name a door`);
    out.set(verb, { verb, grade: r.grade, door: r.door.trim() });
  }
  return out;
}

export function loadUiEffects(path = uiEffectsPolicyPath()): ReadonlyMap<string, UiEffectVerb> {
  return parseUiEffects(readFileSync(path, 'utf8'));
}
