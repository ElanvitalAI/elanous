// ELAN-SIM-ELS-SURFACE / ELS-UI-YAML-SIM-SCENES — the YAML screen/composite lint (`els ui lint <file...>` body) (내부 문서 `ELS-UI-YAML` §10 · §10a). The ONE lint of
// a screen or composite YAML = the shared read model's own (buildSurfaceOneReadModel · parseAndLintComponentYaml — the same code the
// PWA reads and the plugin install lint calls) ⊕ every `emit:` verb must be a base verb or registered in els-ui-effects.yaml.
// A screen's composites come from its `uses:` (sibling ../components/<name>.yaml first, then graphs/ui/components/).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { buildSurfaceOneReadModel, parseAndLintComponentYaml, UiTemplateLintError } from '../ui/surface-one-read-model.js';
import { loadUiEffects, type UiEffectVerb } from './ui-effects.js';
import { UI_COMPONENTS_DIR } from './ui-screen-host.js';

export interface UiLintRow { readonly file: string; readonly ok: boolean; readonly kind: 'screen' | 'component' | 'unknown'; readonly id?: string; readonly hash?: string; readonly issues: readonly string[] }

const BASE_VERBS = new Set(['decide', 'open', 'close', 'save']);

function emits(value: unknown, at: string, out: Array<{ verb: string; at: string }>): void {
  if (Array.isArray(value)) { value.forEach((v, i) => emits(v, `${at}[${i}]`, out)); return; }
  if (!value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === 'emit' && typeof v === 'string') out.push({ verb: v, at });
    else emits(v, at ? `${at}.${k}` : k, out);
  }
}

function verbIssues(text: string, verbs: ReadonlyMap<string, UiEffectVerb>): string[] {
  const found: Array<{ verb: string; at: string }> = [];
  try { emits(parse(text), '', found); } catch { return []; }
  return found.filter(e => !BASE_VERBS.has(e.verb) && !verbs.has(e.verb)).map(e => `[unknown-verb] ${e.at}: emit '${e.verb}' is not registered in graphs/policies/els-ui-effects.yaml`);
}

export function lintUiFile(file: string, verbs: ReadonlyMap<string, UiEffectVerb> = loadUiEffects(), componentsDir = UI_COMPONENTS_DIR): UiLintRow {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch (e) { return { file, ok: false, kind: 'unknown', issues: [`[template-read-failed] ${e instanceof Error ? e.message : String(e)}`] }; }
  let doc: Record<string, unknown> | null = null;
  try { doc = parse(text) as Record<string, unknown> | null; } catch (e) { return { file, ok: false, kind: 'unknown', issues: [`[invalid-template-structure] YAML: ${e instanceof Error ? e.message : String(e)}`] }; }
  const isScreen = !!doc && typeof doc === 'object' && 'screen' in doc;
  const kind = isScreen ? 'screen' : doc && typeof doc === 'object' && 'component' in doc ? 'component' : 'unknown';
  if (kind === 'unknown') return { file, ok: false, kind, issues: ['[empty-ui-input] neither `screen:` nor `component:` at the top'] };
  const issues: string[] = [];
  let id: string | undefined;
  let hash: string | undefined;
  try {
    if (isScreen) {
      const componentYamls: Record<string, string> = {};
      for (const use of Array.isArray(doc!.uses) ? doc!.uses : []) {
        const name = String(use).split('@')[0]!;
        const local = join(dirname(file), '..', 'components', `${name}.yaml`);
        const path = existsSync(local) ? local : join(componentsDir, `${name}.yaml`);
        if (!existsSync(path)) { issues.push(`[unknown-primitive-type] uses: ${String(use)} — no ${name}.yaml`); continue; }
        componentYamls[name] = readFileSync(path, 'utf8');
        issues.push(...verbIssues(componentYamls[name]!, verbs).map(i => `${name}: ${i}`));
      }
      const model = buildSurfaceOneReadModel({ screenYaml: text, componentYamls });
      id = model.templateId;
      hash = model.templateHash;
    } else {
      id = parseAndLintComponentYaml(text).id;
    }
  } catch (e) {
    if (e instanceof UiTemplateLintError) issues.push(...e.issues.map(i => `[${i.code}] ${i.path}: ${i.message}`));
    else issues.push(`[template-read-failed] ${e instanceof Error ? e.message : String(e)}`);
  }
  issues.push(...verbIssues(text, verbs));
  return { file, ok: issues.length === 0, kind, ...(id ? { id } : {}), ...(hash ? { hash } : {}), issues };
}

export function renderUiLint(rows: readonly UiLintRow[]): string {
  return rows.map(r => [`${r.ok ? '✓' : '✗'} ${r.file} · ${r.kind}${r.id ? ` ${r.id}` : ''}${r.hash ? ` · ${r.hash}` : ''}`, ...r.issues.map(i => `    ${i}`)].join('\n')).join('\n');
}

/** The `els ui lint` command body — text or JSON · rc 0 clean · 1 any issue. The CLI wiring (src/cli/els-cli.ts `side ui lint`) lands
 *  with ELAN-SIM-ELS-KEY once main's els-cli help test is green again; the widget-sim scene calls this body directly. */
export function runUiLint(files: readonly string[], json = false): { readonly code: 0 | 1; readonly out: string } {
  const rows = files.map((file) => lintUiFile(file));
  return { code: rows.every((row) => row.ok) ? 0 : 1, out: json ? JSON.stringify(rows, null, 2) : renderUiLint(rows) };
}
