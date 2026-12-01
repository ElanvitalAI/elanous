import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { compilePluginYaml, readPluginYamlGeneratedManifest } from '../plugins/core/plugin-yaml.js';

export type ScreenRenderTarget = 'els' | 'pwa';

export interface CompositeDefinition {
  readonly id: string;
  readonly elsWidget: string;
  readonly pwaComponent: string;
  readonly bindPrefix: string;
}

export interface ScreenAreaSpec {
  readonly id: string;
  readonly component: string;
  readonly bind: string;
  readonly at?: readonly [number, number];
  readonly span?: number;
  readonly z?: string;
}

export interface MarketScreenSpec {
  readonly screenRef: string;
  readonly screenName: string;
  readonly screenVersion: number;
  readonly title: string;
  readonly targets: readonly ScreenRenderTarget[];
  readonly layout: {
    readonly cols: readonly number[];
    readonly rows: readonly number[];
    readonly z: readonly string[];
  };
  readonly areas: readonly ScreenAreaSpec[];
}

export interface ScreenPackAuditResult {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly codeFiles: readonly string[];
  readonly graphErrors: readonly string[];
  readonly manifestErrors: readonly string[];
}

export interface LoadedMarketScreenPack {
  readonly audit: ScreenPackAuditResult;
  readonly composites: readonly CompositeDefinition[];
  readonly screens: readonly MarketScreenSpec[];
}

export interface ProjectedScreenComponent {
  readonly areaId: string;
  readonly compositeId: string;
  readonly renderedWidget: string;
  readonly bind: string;
  readonly zLayer: string;
}

export interface ProjectedScreenView {
  readonly screenRef: string;
  readonly target: ScreenRenderTarget;
  readonly title: string;
  readonly cols: readonly number[];
  readonly rows: readonly number[];
  readonly zLayers: readonly string[];
  readonly mountedComponents: readonly ProjectedScreenComponent[];
  readonly canonicalHash: string;
}

const CODE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts',
  '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.sh', '.bash', '.zsh', '.rb', '.go', '.rs',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`market screen pack field ${field} must be a non-empty string`);
  }
  return value.trim();
}

function asNumberArray(value: unknown, field: string): number[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== 'number' || !Number.isFinite(item))) {
    throw new Error(`market screen pack field ${field} must be a non-empty number array`);
  }
  return [...(value as number[])];
}

function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`market screen pack field ${field} must be a non-empty string array`);
  }
  return value.map((item) => (item as string).trim());
}

/** Audit a screen plugin pack directory to confirm 0 code files, plugin.json parity, and graph/v2 lowering. */
export function auditScreenPackZeroCode(pluginDir: string): ScreenPackAuditResult {
  const root = resolve(pluginDir);
  const codeFiles: string[] = [];
  const manifestErrors: string[] = [];
  const graphErrors: string[] = [];
  let pluginId = '';

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (CODE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        codeFiles.push(relative(root, fullPath).replace(/\\/g, '/'));
      }
    }
  };
  if (existsSync(root)) walk(root);
  codeFiles.sort();

  try {
    const generated = compilePluginYaml(root);
    const parsedManifest = JSON.parse(generated) as Record<string, unknown>;
    pluginId = typeof parsedManifest.id === 'string' ? parsedManifest.id : '';
    readPluginYamlGeneratedManifest(root);

    const ext = isRecord(parsedManifest.extensions) && isRecord(parsedManifest.extensions['ai.elanous'])
      ? parsedManifest.extensions['ai.elanous']
      : undefined;
    const graphAssets = Array.isArray(ext?.graphs)
      ? ext.graphs.filter((item): item is string => typeof item === 'string')
      : [];
    for (const asset of graphAssets) {
      const fullGraphPath = resolve(root, asset);
      const lowered = lowerGraphV2(readFileSync(fullGraphPath, 'utf8'), { label: asset });
      for (const err of lowered.errors) {
        graphErrors.push(`${err.path}: ${err.message}`);
      }
      if (!lowered.template) {
        graphErrors.push(`${asset}: graph failed to lower`);
      }
    }
  } catch (error) {
    manifestErrors.push(error instanceof Error ? error.message : String(error));
  }

  return {
    ok: codeFiles.length === 0 && graphErrors.length === 0 && manifestErrors.length === 0,
    pluginId,
    codeFiles,
    graphErrors,
    manifestErrors,
  };
}

/** Parse a declarative composites YAML file. */
export function loadCompositesRegistry(yamlPath: string): readonly CompositeDefinition[] {
  const parsed = parseYaml(readFileSync(yamlPath, 'utf8'));
  if (!isRecord(parsed) || !Array.isArray(parsed.composites) || parsed.composites.length === 0) {
    throw new Error('composites YAML must declare a non-empty composites list');
  }
  return parsed.composites.map((entry, idx) => {
    if (!isRecord(entry)) throw new Error(`composites[${idx}] must be a mapping`);
    return {
      id: asNonEmptyString(entry.id, `composites[${idx}].id`),
      elsWidget: asNonEmptyString(entry.els_widget, `composites[${idx}].els_widget`),
      pwaComponent: asNonEmptyString(entry.pwa_component, `composites[${idx}].pwa_component`),
      bindPrefix: asNonEmptyString(entry.bind_prefix, `composites[${idx}].bind_prefix`),
    };
  });
}

/** Parse a versioned `<screen>@<version>` screen YAML template and validate against known composites. */
export function loadScreenTemplate(
  yamlPath: string,
  compositesById: ReadonlyMap<string, CompositeDefinition>,
): MarketScreenSpec {
  const parsed = parseYaml(readFileSync(yamlPath, 'utf8'));
  if (!isRecord(parsed)) throw new Error('screen YAML must be a mapping');

  const screenRef = asNonEmptyString(parsed.screen, 'screen');
  const match = /^([a-z0-9][a-z0-9-]*)@([1-9]\d*)$/.exec(screenRef);
  if (!match) {
    throw new Error(`screen identifier must match <name>@<positive-int>: ${screenRef}`);
  }
  const screenName = match[1]!;
  const screenVersion = Number.parseInt(match[2]!, 10);

  const targetsRaw = asStringArray(parsed.targets, 'targets');
  for (const target of targetsRaw) {
    if (target !== 'els' && target !== 'pwa') {
      throw new Error(`unsupported screen target: ${target}`);
    }
  }

  const layoutRaw = parsed.layout;
  if (!isRecord(layoutRaw)) throw new Error('screen YAML requires layout mapping');
  const cols = asNumberArray(layoutRaw.cols, 'layout.cols');
  const rows = asNumberArray(layoutRaw.rows, 'layout.rows');
  const z = asStringArray(layoutRaw.z, 'layout.z');

  const areasRaw = parsed.areas;
  if (!Array.isArray(areasRaw) || areasRaw.length === 0) {
    throw new Error('screen YAML requires a non-empty areas list');
  }
  const areas: ScreenAreaSpec[] = areasRaw.map((entry, idx) => {
    if (!isRecord(entry)) throw new Error(`areas[${idx}] must be a mapping`);
    const component = asNonEmptyString(entry.component, `areas[${idx}].component`);
    const compDef = compositesById.get(component);
    if (!compDef) {
      throw new Error(`areas[${idx}].component "${component}" is not declared in composites registry`);
    }
    const bind = asNonEmptyString(entry.bind, `areas[${idx}].bind`);
    if (!bind.startsWith(compDef.bindPrefix)) {
      throw new Error(`areas[${idx}].bind "${bind}" must start with "${compDef.bindPrefix}" for composite "${component}"`);
    }
    const atRaw = entry.at;
    let at: readonly [number, number] | undefined;
    if (atRaw !== undefined) {
      if (!Array.isArray(atRaw) || atRaw.length !== 2 || typeof atRaw[0] !== 'number' || typeof atRaw[1] !== 'number') {
        throw new Error(`areas[${idx}].at must be a [col, row] tuple`);
      }
      at = [atRaw[0], atRaw[1]];
    }
    return {
      id: asNonEmptyString(entry.id, `areas[${idx}].id`),
      component,
      bind,
      ...(at ? { at } : {}),
      ...(typeof entry.span === 'number' ? { span: entry.span } : {}),
      ...(typeof entry.z === 'string' ? { z: entry.z } : {}),
    };
  });

  return {
    screenRef,
    screenName,
    screenVersion,
    title: asNonEmptyString(parsed.title, 'title'),
    targets: targetsRaw as ScreenRenderTarget[],
    layout: { cols, rows, z },
    areas,
  };
}

/** Load and audit the full pure-YAML screen pack (graph + composites-6 + versioned screens). */
export function loadMarketScreenPack(pluginDir: string): LoadedMarketScreenPack {
  const root = resolve(pluginDir);
  const audit = auditScreenPackZeroCode(root);
  const composites = loadCompositesRegistry(join(root, 'screens/composites-6.yaml'));
  const compositesById = new Map(composites.map((c) => [c.id, c]));

  const manifest = readPluginYamlGeneratedManifest(root);
  const ext = isRecord(manifest?.extensions) && isRecord(manifest?.extensions['ai.elanous'])
    ? manifest.extensions['ai.elanous']
    : undefined;
  const packsRaw = Array.isArray(ext?.packs) ? ext.packs : [];
  const screens: MarketScreenSpec[] = [];
  for (const pack of packsRaw) {
    if (!isRecord(pack) || typeof pack.path !== 'string') continue;
    if (pack.path.includes('composites-6')) continue;
    screens.push(loadScreenTemplate(resolve(root, pack.path), compositesById));
  }

  return { audit, composites, screens };
}

/** Side-by-side versioned screen registry supporting simultaneous @1 and @2 installation and els/PWA projection. */
export class MarketScreenRegistry {
  private readonly composites = new Map<string, CompositeDefinition>();
  private readonly installed = new Map<string, MarketScreenSpec>();

  registerComposites(defs: readonly CompositeDefinition[]): void {
    for (const def of defs) {
      this.composites.set(def.id, def);
    }
  }

  installScreen(spec: MarketScreenSpec): void {
    // Keyed by exact `<name>@<version>` so @1 and @2 coexist side-by-side without overwriting each other.
    this.installed.set(spec.screenRef, spec);
  }

  listInstalledRefs(): readonly string[] {
    return [...this.installed.keys()].sort();
  }

  project(screenRef: string, target: ScreenRenderTarget): ProjectedScreenView {
    const spec = this.installed.get(screenRef);
    if (!spec) {
      throw new Error(`screen not installed: ${screenRef}`);
    }
    if (!spec.targets.includes(target)) {
      throw new Error(`screen ${screenRef} does not support target ${target}`);
    }
    const defaultZ = spec.layout.z[0] ?? 'base';
    const mountedComponents: ProjectedScreenComponent[] = spec.areas.map((area) => {
      const def = this.composites.get(area.component);
      if (!def) {
        throw new Error(`missing composite definition: ${area.component}`);
      }
      return {
        areaId: area.id,
        compositeId: def.id,
        renderedWidget: target === 'els' ? def.elsWidget : def.pwaComponent,
        bind: area.bind,
        zLayer: area.z ?? defaultZ,
      };
    });

    const payload = {
      screenRef: spec.screenRef,
      target,
      title: spec.title,
      cols: spec.layout.cols,
      rows: spec.layout.rows,
      zLayers: spec.layout.z,
      mountedComponents,
    };
    const canonicalHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

    return {
      ...payload,
      canonicalHash,
    };
  }
}
