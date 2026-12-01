// ELS-UI-YAML-LOADER (0.4.8 P1 · OP · 내부 문서 `ELS-UI-YAML` §2 & §9):
// Generic `ui` element for els that reuses the declarative WidgetSpec v2 pipeline
// (`src/scenarios/catalog.ts` -> `shorthand.ts` -> `materialize.ts` -> `src/ui/declarative/decode.ts`,
// zero `src/dashboard` imports) and lowers decoded `WidgetSpec[]` into an `ElementDef` (`frames · rect · band`).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadScenarioCatalog } from '../../scenarios/catalog.js';
import { materializeScenario } from '../../scenarios/materialize.js';
import type { ScenarioDef } from '../../scenarios/types.js';
import type { WidgetSpec } from '../../ui/declarative/spec.js';
import { fitAnsi } from '../attach-view.js';
import type { LayerBand, OverlayRect } from '../overlay-stack.js';
import type { ElementContext, ElementDef, ElementFrame } from './element.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
export const DEFAULT_SCENARIOS_DIR = join(REPO_ROOT, 'scenarios');

const SCREEN_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u;
const VALID_FRAMES: readonly ElementFrame[] = ['tile', 'popup', 'tab'];

export interface LoweredUiScreen {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly band: LayerBand;
  readonly frames: readonly ElementFrame[];
  readonly rect: OverlayRect;
  readonly specs: readonly WidgetSpec[];
  readonly errors: readonly string[];
}

export interface UiElementProps {
  readonly screen?: string;
  readonly scenariosDir?: string;
  readonly yaml?: string;
  readonly frame?: ElementFrame;
  readonly params?: Readonly<Record<string, string | number | boolean>>;
  readonly title?: string;
  readonly description?: string;
  readonly specs?: readonly WidgetSpec[];
  readonly errors?: readonly string[];
  readonly lowered?: LoweredUiScreen;
}

function deriveBandAndFrames(specs: readonly WidgetSpec[], requestedFrame?: ElementFrame): {
  band: LayerBand;
  frames: readonly ElementFrame[];
} {
  let hasDialog = false;
  let hasTooltip = false;
  const walk = (nodes: readonly WidgetSpec[]): void => {
    for (const node of nodes) {
      if (node.chrome?.variant === 'dialog') hasDialog = true;
      if (node.chrome?.variant === 'tooltip') hasTooltip = true;
      if (node.children?.length) walk(node.children);
    }
  };
  walk(specs);

  if (hasDialog) return { band: 'modal', frames: ['popup'] };
  if (hasTooltip) return { band: 'popup', frames: ['popup'] };
  if (requestedFrame === 'popup') return { band: 'popup', frames: ['popup', 'tile', 'tab'] };
  if (requestedFrame === 'tab') return { band: 'popup', frames: ['tab', 'tile', 'popup'] };
  return { band: 'popup', frames: ['tile', 'popup', 'tab'] };
}

function defaultRectForFrame(frame?: ElementFrame, others = 0): OverlayRect {
  if (frame === 'tile') {
    return { anchor: 'center', w: '80%', h: '80%', dx: others * 2, dy: others };
  }
  if (frame === 'tab') {
    return { anchor: 'center', w: '100%', h: '100%' };
  }
  return { anchor: 'center', w: '74%', h: '70%', dx: others * 2, dy: others };
}

/** Lower decoded WidgetSpec v2 nodes into els ElementDef placement metadata (band, frames, rect). */
export function lowerWidgetSpecsToElement(
  meta: { readonly id: string; readonly title: string; readonly description?: string },
  specs: readonly WidgetSpec[],
  errors: readonly string[] = [],
  requestedFrame?: ElementFrame,
): LoweredUiScreen {
  const { band, frames } = deriveBandAndFrames(specs, requestedFrame);
  return {
    id: meta.id,
    title: meta.title,
    ...(meta.description ? { description: meta.description } : {}),
    band,
    frames,
    rect: defaultRectForFrame(requestedFrame),
    specs,
    errors,
  };
}

function parseScenarioYamlText(rawText: string, fallbackId: string): { def?: ScenarioDef; error?: string } {
  let parsed: unknown;
  try {
    parsed = parse(rawText);
  } catch (err) {
    return { error: `YAML parse failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: 'scenario root must be a YAML object' };
  }
  const obj = parsed as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : fallbackId;
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : id;
  if (!('layout' in obj)) {
    return { error: `scenario "${id}" missing layout field` };
  }
  return {
    def: {
      id,
      title,
      ...(typeof obj.description === 'string' ? { description: obj.description } : {}),
      layout: obj.layout,
    },
  };
}

/** Synchronously load and lower one named scenario YAML (for ElementDef.hydrate). */
export function loadUiScreenSync(
  screenId: string,
  scenariosDir = DEFAULT_SCENARIOS_DIR,
  requestedFrame?: ElementFrame,
): LoweredUiScreen {
  const directYaml = join(scenariosDir, `${screenId}.yaml`);
  const directYml = join(scenariosDir, `${screenId}.yml`);
  let filePath: string | null = existsSync(directYaml)
    ? directYaml
    : existsSync(directYml)
      ? directYml
      : null;

  if (!filePath && existsSync(scenariosDir)) {
    for (const name of readdirSync(scenariosDir).sort()) {
      if (!name.endsWith('.yaml') && !name.endsWith('.yml')) continue;
      const candidate = join(scenariosDir, name);
      try {
        const parsed = parseScenarioYamlText(readFileSync(candidate, 'utf8'), name);
        if (parsed.def?.id === screenId) {
          filePath = candidate;
          break;
        }
      } catch {
        // skip unreadable candidate
      }
    }
  }

  if (!filePath) {
    return lowerWidgetSpecsToElement(
      { id: screenId, title: screenId },
      [],
      [`screen "${screenId}" not found in ${scenariosDir}`],
      requestedFrame,
    );
  }

  const parsed = parseScenarioYamlText(readFileSync(filePath, 'utf8'), screenId);
  if (!parsed.def) {
    return lowerWidgetSpecsToElement(
      { id: screenId, title: screenId },
      [],
      [parsed.error ?? 'invalid scenario'],
      requestedFrame,
    );
  }

  const decoded = materializeScenario(parsed.def);
  const errLines = decoded.errors.map((e) => `${e.path}: ${e.message}`);
  return lowerWidgetSpecsToElement(
    { id: parsed.def.id, title: parsed.def.title, description: parsed.def.description },
    decoded.widgets,
    errLines,
    requestedFrame,
  );
}

/** Async catalog loader reusing `loadScenarioCatalog` + `materializeScenario` across all scenarios in `dir`. */
export async function loadUiScreenCatalog(
  scenariosDir = DEFAULT_SCENARIOS_DIR,
): Promise<{ readonly screens: ReadonlyMap<string, LoweredUiScreen>; readonly errors: readonly string[] }> {
  const catalog = await loadScenarioCatalog(scenariosDir);
  const screens = new Map<string, LoweredUiScreen>();
  const errors: string[] = catalog.errors.map((e) => `${e.path}: ${e.message}`);
  for (const [id, def] of catalog.scenarios) {
    const decoded = materializeScenario(def);
    const errLines = decoded.errors.map((e) => `${e.path}: ${e.message}`);
    screens.set(
      id,
      lowerWidgetSpecsToElement(
        { id: def.id, title: def.title, description: def.description },
        decoded.widgets,
        errLines,
      ),
    );
  }
  return { screens, errors };
}

function renderOneWidget(spec: WidgetSpec, width: number): string[] {
  const header = spec.chrome?.title
    ? `[${spec.type}] ${spec.chrome.title}`
    : `[${spec.type}] ${spec.id ?? 'widget'}`;
  const out: string[] = [fitAnsi(`▸ ${header}`, width)];
  const cfg = spec.config ?? {};

  if (spec.type === 'log' && Array.isArray(cfg.lines)) {
    for (const line of cfg.lines) {
      out.push(fitAnsi(`  ${String(line)}`, width));
    }
  } else if (spec.type === 'list' && Array.isArray(cfg.items)) {
    for (let i = 0; i < cfg.items.length; i += 1) {
      const marker = i === 0 ? '●' : '○';
      out.push(fitAnsi(`  ${marker} ${String(cfg.items[i])}`, width));
    }
  } else if ((spec.type === 'hello-text' || spec.type === 'text') && typeof (cfg.message ?? cfg.text) === 'string') {
    out.push(fitAnsi(`  ${String(cfg.message ?? cfg.text)}`, width));
  } else if (spec.type === 'state-timeline-viewer') {
    const autoFollow = cfg.autoFollow === true ? 'autoFollow=on' : 'autoFollow=off';
    out.push(fitAnsi(`  timeline viewer (${autoFollow})`, width));
  } else {
    const summaryKeys = Object.keys(cfg).slice(0, 4);
    const summary = summaryKeys.length > 0
      ? summaryKeys.map((k) => `${k}=${String(cfg[k])}`).join(' · ')
      : 'ready';
    out.push(fitAnsi(`  ${summary}`, width));
  }

  if (spec.children?.length) {
    for (const child of spec.children) {
      for (const childLine of renderOneWidget(child, Math.max(4, width - 2))) {
        out.push(fitAnsi(`  ${childLine}`, width));
      }
    }
  }
  return out;
}

/** Pure terminal line renderer for lowered WidgetSpec v2 arrays. */
export function renderWidgetSpecs(specs: readonly WidgetSpec[], width: number, maxRows: number): string[] {
  const lines: string[] = [];
  for (const spec of specs) {
    lines.push(...renderOneWidget(spec, width));
    if (lines.length >= maxRows) break;
  }
  return lines.slice(0, Math.max(0, maxRows));
}

function hydrateUiProps(props: UiElementProps, _context: ElementContext): UiElementProps {
  let lowered: LoweredUiScreen;
  if (props.yaml) {
    const parsed = parseScenarioYamlText(props.yaml, props.screen ?? 'inline-ui');
    if (parsed.def) {
      const decoded = materializeScenario(parsed.def);
      lowered = lowerWidgetSpecsToElement(
        { id: parsed.def.id, title: parsed.def.title, description: parsed.def.description },
        decoded.widgets,
        decoded.errors.map((e) => `${e.path}: ${e.message}`),
        props.frame,
      );
    } else {
      lowered = lowerWidgetSpecsToElement(
        { id: props.screen ?? 'inline-ui', title: props.screen ?? 'inline-ui' },
        [],
        [parsed.error ?? 'invalid yaml'],
        props.frame,
      );
    }
  } else if (props.screen) {
    lowered = loadUiScreenSync(props.screen, props.scenariosDir ?? DEFAULT_SCENARIOS_DIR, props.frame);
  } else {
    lowered = lowerWidgetSpecsToElement(
      { id: 'ui', title: props.title ?? 'UI' },
      props.specs ?? [],
      props.errors ?? [],
      props.frame,
    );
  }

  return {
    ...props,
    title: lowered.title,
    ...(lowered.description ? { description: lowered.description } : {}),
    specs: lowered.specs,
    errors: lowered.errors,
    lowered,
  };
}

export const ui: ElementDef<UiElementProps> = {
  kind: 'ui',
  defaults: { band: 'popup', focus: 'owns' },
  frames: ['tile', 'popup', 'tab'],
  dress: { chip: 'YAML' },
  props: (raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    const screen = typeof obj.screen === 'string' ? obj.screen.trim() : undefined;
    const yaml = typeof obj.yaml === 'string' && obj.yaml.trim().length > 0 ? obj.yaml : undefined;
    const specs = Array.isArray(obj.specs) ? (obj.specs as WidgetSpec[]) : undefined;
    if (screen !== undefined && !SCREEN_ID_RE.test(screen)) return undefined;
    if (!screen && !yaml && !specs) return undefined;
    const frame = VALID_FRAMES.includes(obj.frame as ElementFrame) ? (obj.frame as ElementFrame) : undefined;
    const scenariosDir = typeof obj.scenariosDir === 'string' && obj.scenariosDir.trim()
      ? obj.scenariosDir.trim()
      : undefined;
    const params = obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)
      ? (obj.params as Record<string, string | number | boolean>)
      : undefined;
    return {
      ...(screen ? { screen } : {}),
      ...(yaml ? { yaml } : {}),
      ...(specs ? { specs } : {}),
      ...(frame ? { frame } : {}),
      ...(scenariosDir ? { scenariosDir } : {}),
      ...(params ? { params } : {}),
    };
  },
  hydrate: hydrateUiProps,
  rect: (props, others) => props.lowered?.rect ?? defaultRectForFrame(props.frame, others),
  render: (props, size, focused) => {
    const innerW = Math.max(0, size.w - 2);
    const bodyH = Math.max(0, size.h - 2);
    const borderColor = focused ? '\u001b[36m' : '\u001b[90m';
    const reset = '\u001b[0m';
    const title = props.title ?? props.lowered?.title ?? props.screen ?? 'ui';
    const label = ` ${title} `;
    const topFill = Math.max(0, innerW - label.length - 1);
    const top = `${borderColor}╭─${label}${'─'.repeat(topFill)}╮${reset}`;

    const bodyLines: string[] = [];
    const errs = props.errors ?? props.lowered?.errors ?? [];
    if (errs.length > 0) {
      for (const e of errs) bodyLines.push(fitAnsi(`⚠ ${e}`, innerW));
    }
    const specs = props.specs ?? props.lowered?.specs ?? [];
    if (specs.length > 0) {
      bodyLines.push(...renderWidgetSpecs(specs, innerW, Math.max(0, bodyH - bodyLines.length)));
    } else if (bodyLines.length === 0) {
      bodyLines.push(fitAnsi(' (empty ui screen)', innerW));
    }
    while (bodyLines.length < bodyH) bodyLines.push(' '.repeat(innerW));

    const footerLabel = ` ${props.screen ?? props.lowered?.id ?? 'ui'} · Esc close `;
    const footFill = Math.max(0, innerW - footerLabel.length - 1);
    const bottom = `${borderColor}╰${'─'.repeat(footFill)}${footerLabel}─╯${reset}`;

    return [
      top,
      ...bodyLines.slice(0, bodyH).map((line) => `${borderColor}│${reset}${fitAnsi(line, innerW)}${borderColor}│${reset}`),
      bottom,
    ].slice(0, size.h);
  },
  key: (_layer, bytes) => {
    if (bytes === '\u001b' || bytes === 'q') return 'pass';
    return 'consumed';
  },
};
