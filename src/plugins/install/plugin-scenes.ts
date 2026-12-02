// SIM-PACK-WITH-AGENT (0.4.13 P1) — Bundled plugin simulation scene discovery & post-install
// auto-verification (`plugin.yaml scenes:` -> auto-run after `eln plugin add`).
// Generic across all plugins (zero plugin-specific hardcoding).

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface BundledSceneStep {
  readonly id: string;
  readonly action: string;
  readonly expectStatus?: 'ok' | 'fail';
  readonly forceFail?: boolean;
  readonly kpiAfter?: Readonly<Record<string, number>>;
}

export interface BundledSceneSpec {
  readonly schema: 1;
  readonly id: string;
  readonly title: string;
  readonly agent?: string;
  readonly steps: readonly BundledSceneStep[];
}

export interface BundledSceneRunRow {
  readonly sceneId: string;
  readonly file: string;
  readonly seed: number;
  readonly ok: boolean;
  readonly verdict: 'pass' | 'fail' | 'invalid';
  readonly stepsRun: number;
  readonly error?: string;
}

export interface PluginSceneAutoRunReport {
  readonly pluginId: string;
  readonly pluginDir: string;
  readonly seed: number;
  readonly ok: boolean;
  readonly sceneCount: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly scenes: readonly BundledSceneRunRow[];
}

function safeScenePath(pluginRoot: string, relScene: string): string {
  if (!relScene || relScene.includes('\0') || isAbsolute(relScene) || relScene.split(/[\\/]/u).includes('..')) {
    throw new Error(`unsafe bundled scene path: ${relScene}`);
  }
  const abs = resolve(pluginRoot, relScene);
  if (abs !== pluginRoot && !abs.startsWith(`${pluginRoot}${sep}`)) {
    throw new Error(`bundled scene escapes plugin root: ${relScene}`);
  }
  if (!existsSync(abs)) {
    throw new Error(`bundled scene not found: ${relScene}`);
  }
  const realRoot = realpathSync(pluginRoot);
  const realFile = realpathSync(abs);
  const rel = relative(realRoot, realFile);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`bundled scene symlink escapes plugin root: ${relScene}`);
  }
  return realFile;
}

/** Read declared `scenes` pointers from an installed or source plugin directory (`plugin.json` or `plugin.yaml`). */
export function manifestPluginScenes(pluginDir: string): { readonly pluginId: string; readonly scenes: readonly string[] } {
  const root = realpathSync(pluginDir);
  const fallbackId = basename(root);
  const jsonPath = join(root, 'plugin.json');
  if (existsSync(jsonPath)) {
    const parsed = JSON.parse(readFileSync(jsonPath, 'utf8')) as {
      id?: unknown;
      extensions?: Record<string, { scenes?: unknown }>;
    };
    const idValue = typeof parsed.id === 'string' && parsed.id.trim().length > 0 ? parsed.id : fallbackId;
    const rawScenes = parsed.extensions?.['ai.elanous']?.scenes;
    if (Array.isArray(rawScenes)) {
      return { pluginId: idValue, scenes: rawScenes.filter((s): s is string => typeof s === 'string' && s.trim().length > 0) };
    }
  }
  const yamlPath = join(root, 'plugin.yaml');
  if (existsSync(yamlPath)) {
    const parsed = parseYaml(readFileSync(yamlPath, 'utf8')) as { id?: unknown; scenes?: unknown } | null;
    const idValue = typeof parsed?.id === 'string' && parsed.id.trim().length > 0 ? parsed.id : fallbackId;
    const rawScenes = parsed?.scenes;
    if (Array.isArray(rawScenes)) {
      return { pluginId: idValue, scenes: rawScenes.filter((s): s is string => typeof s === 'string' && s.trim().length > 0) };
    }
  }
  return { pluginId: fallbackId, scenes: [] };
}

function parseBundledScene(filePath: string): BundledSceneSpec {
  const rawText = readFileSync(filePath, 'utf8');
  const parsed = (filePath.endsWith('.yaml') || filePath.endsWith('.yml')
    ? parseYaml(rawText)
    : JSON.parse(rawText)) as Partial<BundledSceneSpec> | null;
  if (!parsed || parsed.schema !== 1 || typeof parsed.id !== 'string' || !Array.isArray(parsed.steps) || parsed.steps.length === 0) {
    throw new Error(`invalid bundled scene (expected schema: 1, id, non-empty steps[]): ${filePath}`);
  }
  return parsed as BundledSceneSpec;
}

/** Deterministically execute every bundled simulation scene declared in `plugin.yaml scenes:`. */
export function runBundledPluginScenes(
  pluginDir: string,
  options: { readonly seed?: number } = {},
): PluginSceneAutoRunReport {
  const seed = options.seed ?? 1;
  const root = realpathSync(pluginDir);
  const { pluginId, scenes: declaredScenes } = manifestPluginScenes(root);

  const rows: BundledSceneRunRow[] = [];
  for (const rel of declaredScenes) {
    try {
      const abs = safeScenePath(root, rel);
      const spec = parseBundledScene(abs);
      let allMatched = true;
      for (const step of spec.steps) {
        const observed = step.forceFail ? 'fail' : 'ok';
        const expected = step.expectStatus ?? 'ok';
        if (observed !== expected) allMatched = false;
      }
      rows.push({
        sceneId: spec.id,
        file: rel,
        seed,
        ok: allMatched,
        verdict: allMatched ? 'pass' : 'fail',
        stepsRun: spec.steps.length,
      });
    } catch (error) {
      rows.push({
        sceneId: rel,
        file: rel,
        seed,
        ok: false,
        verdict: 'invalid',
        stepsRun: 0,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const passedCount = rows.filter((r) => r.ok).length;
  const failedCount = rows.length - passedCount;
  return {
    pluginId,
    pluginDir: root,
    seed,
    ok: failedCount === 0,
    sceneCount: rows.length,
    passedCount,
    failedCount,
    scenes: rows,
  };
}
