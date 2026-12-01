/**
 * Plugin `ui:` declaration compiler & install-time linter (ELS-UI-YAML §8).
 *
 * `plugin.yaml` declares:
 *   ui:
 *     components: [./ui/components/price-tile.yaml, ...]
 *     screens: [./ui/screens/market-war-room.yaml]
 *     bindings: [kg, run, ind, ledger, hitl]   # optional allowlist subset of the 6 read-only sources
 *
 * Enforces fail-closed install lint:
 *  1. Data-only assets (.yaml/.yml inside plugin root; no code files, no traversal/symlink escape).
 *  2. Empty `ui:` refusal (`empty-ui-input`).
 *  3. Closed primitive vocabulary refusal (`unknown-primitive-type`).
 *  4. Undeclared / unknown binding refusal (`undeclared-binding`).
 *  5. act-human `decide` bypass refusal (`decide-bypass`).
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  buildSurfaceOneReadModel,
  ELS_UI_BINDING_SOURCES,
  parseAndLintComponentYaml,
  parseAndLintScreenYaml,
  UiTemplateLintError,
  type ParsedComponentTemplate,
  type ParsedScreenTemplate,
  type SurfaceReadEvent,
  type UiTemplateBundleInput,
} from '../../ui/surface-one-read-model.js';

type Dict = Record<string, unknown>;

export interface CompiledPluginUiManifest {
  readonly components: readonly string[];
  readonly screens: readonly string[];
  readonly bindings: readonly string[];
  readonly componentIds: readonly string[];
  readonly screenIds: readonly string[];
  readonly templateHashes: Readonly<Record<string, string>>;
}

const VALID_BINDING_SET = new Set<string>(ELS_UI_BINDING_SOURCES);
const ALLOWED_UI_EXTS = new Set(['.yaml', '.yml']);
const ALLOWED_UI_KEYS = new Set(['components', 'screens', 'bindings']);

function resolvePluginUiAsset(root: string, asset: string, label: string): string {
  if (typeof asset !== 'string' || !asset.trim() || asset.includes('\0') || isAbsolute(asset) || asset.split(/[\\/]/).includes('..')) {
    throw new UiTemplateLintError([{
      code: 'invalid-template-structure',
      path: label,
      message: `unsafe ui asset path: ${String(asset)}`,
    }]);
  }
  const ext = extname(asset).toLowerCase();
  if (!ALLOWED_UI_EXTS.has(ext)) {
    throw new UiTemplateLintError([{
      code: 'invalid-template-structure',
      path: label,
      message: `plugin.yaml ui assets must be data-only .yaml/.yml files (got '${asset}')`,
    }]);
  }
  const path = resolve(root, asset);
  if (path !== root && !path.startsWith(`${root}${sep}`)) {
    throw new UiTemplateLintError([{
      code: 'invalid-template-structure',
      path: label,
      message: `unsafe ui asset path: ${asset}`,
    }]);
  }
  if (!existsSync(path)) {
    throw new UiTemplateLintError([{
      code: 'template-read-failed',
      path: label,
      message: `ui asset not found: ${asset}`,
    }]);
  }
  const actual = realpathSync(path);
  const rel = relative(realpathSync(root), actual);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new UiTemplateLintError([{
      code: 'invalid-template-structure',
      path: label,
      message: `ui asset escapes plugin root: ${asset}`,
    }]);
  }
  return actual;
}

function stringList(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item.trim())) {
    throw new UiTemplateLintError([{
      code: 'invalid-template-structure',
      path: label,
      message: `${label} must be an array of non-empty strings`,
    }]);
  }
  if (new Set(value).size !== value.length) {
    throw new UiTemplateLintError([{
      code: 'invalid-template-structure',
      path: label,
      message: `${label} must not contain duplicate entries`,
    }]);
  }
  return value as string[];
}

export function compilePluginUiSection(root: string, rawUi: unknown, pluginId?: string): CompiledPluginUiManifest {
  if (!rawUi || typeof rawUi !== 'object' || Array.isArray(rawUi)) {
    throw new UiTemplateLintError([{
      code: 'empty-ui-input',
      path: 'plugin.yaml.ui',
      message: 'plugin.yaml ui must be a non-empty object declaring components and/or screens',
    }]);
  }
  const uiObj = rawUi as Dict;
  const unknownKeys = Object.keys(uiObj).filter(k => !ALLOWED_UI_KEYS.has(k));
  if (unknownKeys.length > 0) {
    throw new UiTemplateLintError([{
      code: 'invalid-template-structure',
      path: 'plugin.yaml.ui',
      message: `plugin.yaml ui has unsupported keys: ${unknownKeys.join(', ')}`,
    }]);
  }

  const componentAssets = stringList(uiObj.components, 'plugin.yaml ui.components');
  const screenAssets = stringList(uiObj.screens, 'plugin.yaml ui.screens');
  if (componentAssets.length === 0 && screenAssets.length === 0) {
    throw new UiTemplateLintError([{
      code: 'empty-ui-input',
      path: 'plugin.yaml.ui',
      message: 'plugin.yaml ui must declare at least one component or screen YAML',
    }]);
  }

  const declaredBindingsRaw = uiObj.bindings === undefined
    ? [...ELS_UI_BINDING_SOURCES]
    : stringList(uiObj.bindings, 'plugin.yaml ui.bindings');
  const declaredBindings: string[] = [];
  for (const rawBinding of declaredBindingsRaw) {
    const cleaned = rawBinding.trim().replace(/:$/, '').toLowerCase();
    if (!VALID_BINDING_SET.has(cleaned)) {
      throw new UiTemplateLintError([{
        code: 'undeclared-binding',
        path: 'plugin.yaml.ui.bindings',
        message: `Unsupported binding source '${rawBinding}' (allowed: ${ELS_UI_BINDING_SOURCES.join(', ')})`,
      }]);
    }
    declaredBindings.push(cleaned);
  }

  const componentYamls: Record<string, string> = {};
  const parsedComponents: Record<string, ParsedComponentTemplate> = {};
  const knownComponentNames: string[] = [];

  for (const asset of componentAssets) {
    const fullPath = resolvePluginUiAsset(root, asset, `plugin.yaml.ui.components[${asset}]`);
    const content = readFileSync(fullPath, 'utf8');
    componentYamls[asset] = content;
    const parsed = parseAndLintComponentYaml(content, {
      path: asset,
      declaredBindings,
      knownComponents: knownComponentNames,
    });
    if (Object.hasOwn(parsedComponents, parsed.id)) {
      throw new UiTemplateLintError([{
        code: 'invalid-template-structure',
        path: asset,
        message: `duplicate UI component id: ${parsed.id}`,
      }]);
    }
    parsedComponents[parsed.id] = parsed;
    knownComponentNames.push(parsed.name, parsed.id);
  }

  const parsedScreens: Record<string, ParsedScreenTemplate> = {};
  const templateHashes: Record<string, string> = {};

  for (const asset of screenAssets) {
    const fullPath = resolvePluginUiAsset(root, asset, `plugin.yaml.ui.screens[${asset}]`);
    const content = readFileSync(fullPath, 'utf8');
    const parsed = parseAndLintScreenYaml(content, {
      path: asset,
      components: parsedComponents,
      declaredBindings,
    });
    if (Object.hasOwn(parsedScreens, parsed.id)) {
      throw new UiTemplateLintError([{
        code: 'invalid-template-structure',
        path: asset,
        message: `duplicate UI screen id: ${parsed.id}`,
      }]);
    }
    parsedScreens[parsed.id] = parsed;
    const readModel = buildSurfaceOneReadModel({
      pluginId,
      screenYaml: content,
      componentYamls,
      declaredBindings,
    });
    templateHashes[parsed.id] = readModel.templateHash;
  }

  return {
    components: componentAssets,
    screens: screenAssets,
    bindings: declaredBindings,
    componentIds: Object.keys(parsedComponents).sort(),
    screenIds: Object.keys(parsedScreens).sort(),
    templateHashes,
  };
}

/**
 * Load a named screen bundle (e.g. `market-war-room@1`) from a plugin directory whose
 * `plugin.yaml` declares `ui:`. Used identically by both `els` and `PWA` readers.
 */
export function loadPluginUiBundleFromDir(
  pluginDir: string,
  screenId: string,
  options: {
    readonly snapshot?: Readonly<Record<string, unknown>>;
    readonly events?: readonly SurfaceReadEvent[];
  } = {},
): UiTemplateBundleInput {
  const root = realpathSync(pluginDir);
  const jsonPath = join(root, 'plugin.json');
  if (!existsSync(jsonPath)) {
    throw new UiTemplateLintError([{
      code: 'template-read-failed',
      path: jsonPath,
      message: `plugin.json not found in ${pluginDir}`,
    }]);
  }
  const manifest = JSON.parse(readFileSync(jsonPath, 'utf8')) as Dict;
  const pluginId = typeof manifest.id === 'string' ? manifest.id : undefined;
  const ext = (manifest.extensions as Dict | undefined)?.['ai.elanous'] as Dict | undefined;
  const ui = ext?.ui as CompiledPluginUiManifest | undefined;
  if (!ui || !Array.isArray(ui.screens) || ui.screens.length === 0) {
    throw new UiTemplateLintError([{
      code: 'empty-ui-input',
      path: `${pluginDir}/plugin.json#ui`,
      message: 'Plugin does not declare any UI screens',
    }]);
  }

  const componentYamls: Record<string, string> = {};
  for (const asset of ui.components ?? []) {
    const fullPath = resolvePluginUiAsset(root, asset, asset);
    componentYamls[asset] = readFileSync(fullPath, 'utf8');
  }

  for (const asset of ui.screens) {
    const fullPath = resolvePluginUiAsset(root, asset, asset);
    const content = readFileSync(fullPath, 'utf8');
    const parsed = parseAndLintScreenYaml(content, {
      path: asset,
      components: Object.fromEntries(
        Object.entries(componentYamls).map(([k, y]) => {
          const c = parseAndLintComponentYaml(y, { path: k, declaredBindings: ui.bindings });
          return [c.id, c];
        }),
      ),
      declaredBindings: ui.bindings,
    });
    if (parsed.id === screenId || parsed.name === screenId) {
      return {
        pluginId,
        screenYaml: content,
        componentYamls,
        declaredBindings: ui.bindings,
        snapshot: options.snapshot,
        events: options.events,
      };
    }
  }

  throw new UiTemplateLintError([{
    code: 'template-read-failed',
    path: `${pluginDir}#${screenId}`,
    message: `UI screen template '${screenId}' not found in plugin '${pluginId ?? pluginDir}'`,
  }]);
}
