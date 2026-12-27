// Shared implementation used by desktop, PWA, and SimKit.
export {
  type DesignOutputReference,
  type DesignStoreOptions,
  type DesignBoardSummary,
  type DesignBoardFlowMutation,
  type DesignBoardFlowRequestedEvent,
  type DesignBoardFlowResult,
  type DesignStore,
  createDesignStore,
  handleDesignBoardEvent,
} from '../../../../src/design/design-store.js';

import { writeFileSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../../../graphs/policies/desktop-design-element-menu.yaml';
import { createDesignStore } from '../../../../src/design/design-store.js';
import { framePaint, layerLayout, layerPaint } from '../../../../src/design/layer-style-edit.js';
import { projectArtifactDirectory } from './project-components.js';
import type { DesignBoard, DesignFrame, DesignLayer } from './design-model.js';
import { debug } from '../../../../src/debug/log.js';

type SharpFactory = typeof import('sharp');
/**
 * DESKTOP-SHARP-LAZY — sharp (native) loads only when a PNG export runs, never at module load: the 0.4.18 Windows installer
 * shipped without sharp's native parts and a static import crashed the app on first launch. When sharp cannot load, the export
 * still writes SVG and HTML and leaves the PNG out (PNG export unavailable); app start never depends on it.
 */
let sharpLoad: Promise<SharpFactory | null> | null = null;
function loadSharpForExport(): Promise<SharpFactory | null> {
  sharpLoad ??= import('sharp').then((module) => (module.default ?? module) as SharpFactory, (error: unknown) => {
    debug.log('design', 'png-export-unavailable', { reason: error instanceof Error ? error.message.split('\n')[0] : String(error) });
    return null;
  });
  return sharpLoad;
}

const EXPORT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
/** Any entry at the path (file, folder or symlink, dangling included) takes the name. */
function takenName(path: string): boolean {
  try { lstatSync(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

const EXPORT_NAME_ATTEMPTS = 1000; // not-policy: bound on «-<n>» suffixes tried before a re-export gives up
const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * The canvas preview (PWA `FramePreview` · `PreviewLayer`) drawn as SVG from the same two contracts the preview follows:
 * `layerLayout` (column · gap · padding · fixed height · clip) and `layerPaint` (fill · foreground colour · radius · font ·
 * single-line body text). A clipped text body gets its own <clipPath> at the layer box, like the preview's overflow:hidden.
 */
function drawLayer(board: DesignBoard, layer: DesignLayer, x: number, y: number, width: number, clips: { n: number }): { svg: string; height: number } {
  const v = layerPaint(board, layer);
  const box = layerLayout(layer);
  const { fontSize, lineHeight } = v;
  const [padY, padX] = box.padding;
  let body = '';
  let height: number;
  let defs = '';
  if (box.column) {
    let cursor = y + padY;
    (layer.children ?? []).forEach((child, index) => {
      if (index > 0) cursor += box.gap;
      const drawn = drawLayer(board, child, x + padX, cursor, Math.max(0, width - padX * 2), clips);
      body += drawn.svg;
      cursor += drawn.height;
    });
    height = box.height ?? cursor + padY - y;
  } else if (v.text !== null) {
    const text = v.text.replace(/\s+/gu, ' ').trim(); // single line, whitespace collapsed like the preview's nowrap
    height = box.height ?? padY * 2 + (text ? lineHeight : 0);
    if (text) {
      const centered = layer.kind === 'button';
      const clip = box.clip ? `clip-${clips.n += 1}` : null;
      if (clip) defs = `<clipPath id="${clip}"><rect x="${x}" y="${y}" width="${width}" height="${height}"/></clipPath>`;
      body = `<text x="${centered ? x + width / 2 : x + padX}" y="${y + padY + Math.round((lineHeight + fontSize * 0.7) / 2)}"${centered ? ' text-anchor="middle"' : ''}${clip ? ` clip-path="url(#${clip})"` : ''} font-family="${escapeXml(v.fontFamily)}" font-size="${fontSize}" font-weight="${v.fontWeight}" fill="${escapeXml(v.color)}">${escapeXml(text)}</text>`;
    }
  } else {
    height = box.height ?? padY * 2;
  }
  const radius = v.radius ?? (layer.kind === 'input' ? 6 : 0);
  const stroke = layer.kind === 'input' ? ` stroke="${escapeXml(board.themeTokens[layer.tokenRefs.border ?? ''] ?? '#d4d4d4')}" stroke-width="1"` : '';
  const rect = v.fill || stroke
    ? `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${escapeXml(v.fill ?? 'none')}"${stroke}/>`
    : '';
  return { svg: `<g data-layer-id="${escapeXml(layer.id)}" aria-label="${escapeXml(layer.name)}" data-y="${y}" data-height="${height}">${defs}${rect}${body}</g>`, height };
}

/** The persisted frame as an SVG document (exportDesignFrame's one drawing). */
function renderDesignFrameSvg(board: DesignBoard, frame: DesignFrame): string {
  let cursor = 0;
  const clips = { n: 0 };
  const layers = frame.layers.map((layer) => {
    const drawn = drawLayer(board, layer, 0, cursor, frame.width, clips);
    cursor += drawn.height;
    return drawn.svg;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.width}" height="${frame.height}" viewBox="0 0 ${frame.width} ${frame.height}"><rect width="${frame.width}" height="${frame.height}" fill="${escapeXml(framePaint(board).background)}"/>${layers}</svg>`;
}

/**
 * Export the persisted frame as SVG, the same drawing rasterized to PNG, and an HTML page embedding it, into the project's
 * git-ignored outputs folder. A re-export never overwrites an earlier one: the first free `<board>-<frame>[-<n>]` name wins.
 */
export async function exportDesignFrame(projectRoot: string, boardId: string, frameId: string): Promise<readonly string[]> {
  if (!EXPORT_ID.test(boardId) || !EXPORT_ID.test(frameId)) throw new Error('invalid frame id');
  const board = createDesignStore({ projectRoot }).loadBoard(boardId);
  const frame = board?.frames.find((item) => item.id === frameId);
  if (!board || !frame) throw new Error('design frame not found');
  if (!frame.layers.length) throw new Error('empty frame');
  const svg = renderDesignFrameSvg(board, frame);
  const sharp = await loadSharpForExport();
  const png = sharp ? await sharp(Buffer.from(svg)).png().toBuffer() : null;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeXml(frame.title)}</title></head><body style="margin:0">${svg}</body></html>`;
  const folder = projectArtifactDirectory(projectRoot, policy.project.outputs_directory, true);
  const ignore = join(folder, policy.project.ignore_filename);
  try { writeFileSync(ignore, `${policy.project.ignore_pattern}\n`, { flag: 'wx' }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (!lstatSync(ignore).isFile() || readFileSync(ignore, 'utf8').trimEnd() !== policy.project.ignore_pattern) throw new Error('Design artifact folder does not have its expected Git ignore rule');
  }
  for (let attempt = 1; attempt <= EXPORT_NAME_ATTEMPTS; attempt += 1) {
    const stem = attempt === 1 ? `${boardId}-${frameId}` : `${boardId}-${frameId}-${attempt}`;
    const outputs: Array<readonly ['png' | 'svg' | 'html', string | Buffer]> = [...(png ? [['png', png] as const] : []), ['svg', svg], ['html', html]];
    const paths = outputs.map(([extension]) => join(folder, `${stem}.${extension}`));
    // A stem is free only when none of the three formats exists — also when no PNG is written (sharp unavailable), so an
    // earlier export's lone PNG is never paired with this frame's SVG/HTML (DESKTOP-SHARP-LAZY r1c).
    if ((['png', 'svg', 'html'] as const).some((extension) => takenName(join(folder, `${stem}.${extension}`)))) continue;
    // Exclusive creation never overwrites tracked files, symlinks, or earlier exports; a taken name moves to the next suffix.
    const created: string[] = [];
    try {
      for (const [index, [, data]] of outputs.entries()) {
        writeFileSync(paths[index]!, data, { flag: 'wx' });
        created.push(paths[index]!);
      }
      return paths;
    } catch (error) {
      for (const path of created) unlinkSync(path);
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error('no free export name');
}
