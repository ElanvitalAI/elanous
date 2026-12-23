import { buildDesignSourceMap, type DesignBoard, type DesignLayer } from './design-model.js';
import type { ApplyFile, ApplyResult, DesignApplyPreview, StylePatch } from '../../apps/desktop/src/design/apply-to-code.js';

export interface RoundtripPorts {
  read(file: string): string;
  preview(board: DesignBoard, dataEl: string, properties: Record<string, string>): DesignApplyPreview;
  apply(file: ApplyFile, patches: StylePatch[], expected: string): ApplyResult;
  reload(): Promise<void>;
  computed(selector: string, property: string): Promise<string | null>;
}

export async function editToCode(ports: RoundtripPorts, project: string, board: DesignBoard, dataEl: string, properties: Record<string, string>): Promise<{ state: 'applied'; computed: string } | { state: 'conflict' | 'no-anchor' | 'failed'; why: string }> {
  if (!project || !buildDesignSourceMap(board)[dataEl]?.source) return { state: 'no-anchor', why: 'Link this layer to a project and CSS rule first.' };
  const property = Object.keys(properties)[0];
  if (!property) return { state: 'failed', why: 'No property was selected.' };
  try {
    const preview = ports.preview(board, dataEl, properties);
    if (preview.status !== 'ready') return { state: 'failed', why: preview.reason };
    if (ports.read(preview.file) !== preview.before) return { state: 'conflict', why: 'CSS changed. Review the latest code before applying.' };
    const result = ports.apply({ project, file: preview.file }, [{ selector: preview.selector, properties }], preview.before);
    if (result.status !== 'applied') return { state: result.reason.toLowerCase().includes('conflict') ? 'conflict' : 'failed', why: result.reason };
    await ports.reload();
    const value = await ports.computed(preview.selector, property);
    if (value === null || !value.trim()) return { state: 'failed', why: 'The preview value could not be read after saving.' };
    return { state: 'applied', computed: value };
  } catch (error) {
    return { state: 'failed', why: error instanceof Error ? error.message : 'The edit could not be applied.' };
  }
}

/** Read only an unambiguous, literal pixel radius; leave all other CSS untouched. */
export function layerFromCode(board: DesignBoard, dataEl: string, cssText: string): DesignBoard {
  const source = buildDesignSourceMap(board)[dataEl]?.source;
  if (!source || /\/\*|@|["'\\]/.test(cssText)) return board;
  const rules = [...cssText.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1]?.trim() === source.selector);
  if (rules.length !== 1) return board;
  const declarations = rules[0]![2]!.split(';').filter(part => /^\s*border-radius\s*:/i.test(part));
  if (declarations.length !== 1) return board;
  const value = /^\s*border-radius\s*:\s*(\d+(?:\.\d+)?)px\s*$/i.exec(declarations[0]!);
  if (!value) return board;
  const radius = Number(value[1]);
  if (!Number.isFinite(radius)) return board;
  const update = (layers: readonly DesignLayer[]): DesignLayer[] => layers.map(layer => ({ ...layer,
    ...(layer.dataEl === dataEl ? { style: { ...layer.style, radius } } : {}),
    ...(layer.children ? { children: update(layer.children) } : {}),
  }));
  return { ...board, frames: board.frames.map(frame => ({ ...frame, layers: update(frame.layers) })) };
}
