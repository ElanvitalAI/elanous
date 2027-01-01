import { describeDrawing, drawingThings } from './excalidraw-ops.js';
import type { DocKind } from './doc-kinds.js';

/** Read-only descriptions; the supplied bytes are never written back. */
export async function docAsText(kind: DocKind, bytes: Uint8Array, text?: string): Promise<string> {
  if (kind === 'pdf') {
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data: new Uint8Array(bytes) });
    try {
      const result = await parser.getText();
      return result.pages.map((page) => `Page ${page.num}\n${page.text}`).join('\n\n');
    } finally { await parser.destroy(); }
  }
  if (kind === 'excalidraw' || kind === 'board') {
    const things = drawingThings(text ?? '');
    if (!things) throw new Error('This file could not be read as an Excalidraw drawing');
    return describeDrawing(things);
  }
  if (kind === 'canvas') {
    let canvas: { nodes?: Array<Record<string, unknown>>; edges?: Array<Record<string, unknown>> };
    try { canvas = JSON.parse(text ?? '') as typeof canvas; } catch { throw new Error('This file could not be read as a canvas'); }
    if (!canvas || !Array.isArray(canvas.nodes)) throw new Error('This file could not be read as a canvas');
    const nodes = canvas.nodes.map((node) => `${String(node.id)} ${String(node.type ?? 'card')}: ${String(node.label ?? node.text ?? node.file ?? node.url ?? '')}`);
    const edges = (Array.isArray(canvas.edges) ? canvas.edges : []).map((edge) => `${String(edge.fromNode)} -> ${String(edge.toNode)}${edge.label ? `: ${String(edge.label)}` : ''}`);
    return [...nodes, ...edges].join('\n');
  }
  return text ?? '';
}
