// DESIGN-THEME-APPLIES — a theme changed nothing on a wireframe: its layers named no theme color, or names (--primary, --foreground) that no
// bundled system has, and then the theme was refused. One place says which theme color each kind of layer takes.
import type { DesignBoard, DesignLayer, DesignLayerKind } from './design-model.js';

export function themeRefsFor(kind: DesignLayerKind): Readonly<Record<string, string>> {
  switch (kind) {
    case 'button': return { fill: '--accent', foreground: '--accent-on' };
    case 'input': return { fill: '--surface', border: '--border' };
    case 'text': return { foreground: '--fg' };
    default: return { fill: '--surface', foreground: '--fg' };
  }
}

/** Names saved boards may still carry → the names of docs/design/systems. */
const OLD_NAMES: Readonly<Record<string, string>> = {
  '--primary': '--accent', '--primary-foreground': '--accent-on', '--foreground': '--fg', '--background': '--bg', '--text': '--fg',
};

/** A layer that names no color takes its kind's; one with names, with its own colors, or linked to real code is not touched. */
function themed(layer: DesignLayer): DesignLayer {
  const own = layer.style?.fill !== undefined || layer.style?.color !== undefined || layer.dataEl !== undefined || layer.pickedFrom !== undefined;
  const bare = !own && Object.keys(layer.tokenRefs).length === 0;
  return { ...layer, ...(bare ? { tokenRefs: themeRefsFor(layer.kind) } : {}), ...(layer.children ? { children: layer.children.map(themed) } : {}) };
}

const namesOf = (layers: readonly DesignLayer[]): string[] => layers.flatMap((layer) => [...Object.values(layer.tokenRefs), ...namesOf(layer.children ?? [])]);

/** The board in the theme. An old name a layer still carries is added to the theme's colors, so the layer itself keeps its reference. */
export function boardForTheme(board: DesignBoard, tokens: Readonly<Record<string, string>>): DesignBoard {
  const frames = board.frames.map((frame) => ({ ...frame, layers: frame.layers.map(themed) }));
  const used = new Set([...frames.flatMap((frame) => namesOf(frame.layers)), ...Object.values(board.components).flatMap((component) => component.tokenRefs)]);
  const old = Object.entries(OLD_NAMES).filter(([name, now]) => used.has(name) && !(name in tokens) && now in tokens).map(([name, now]) => [name, tokens[now]!]);
  return { ...board, frames, themeTokens: { ...tokens, ...Object.fromEntries(old) } };
}
