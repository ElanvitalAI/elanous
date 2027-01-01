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
import { frameSvg, isFreeFrame, type WarpedImage } from '../../../../src/design/free-canvas.js';
import { boardFramePicture } from '../../../../src/design/board-frame-picture.js';
import { sharpBlendMode, warpImageToQuad, type WarpedLayer } from '../../../../src/design/warp-image.js';
import { frameFilePart } from '../../../../src/design/frame-file-name.js';
import { projectArtifactDirectory } from './project-components.js';
import { drawnSvg, drawSheet, inDevice } from '../../../../src/design/device-frames.js';
import type { DesignFrame, DesignLayer } from './design-model.js';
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

/** Any entry at the path (file, folder or symlink, dangling included) takes the name. */
function takenName(path: string): boolean {
  try { lstatSync(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

const EXPORT_NAME_ATTEMPTS = 1000; // not-policy: bound on «-<n>» suffixes tried before a re-export gives up
const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * Export the persisted frame as SVG, the same drawing rasterized to PNG, and an HTML page embedding it, into the project's
 * git-ignored outputs folder. A re-export never overwrites an earlier one: the first free `<board>-<frame>[-<n>]` name wins.
 * Any frame the board itself holds is exported, whatever language its id is in; the board id is checked by the store that opens it.
 */
export interface ExportWish { /** 1, 2 or 3 points of the picture for one of the drawing. */ readonly scale?: number; /** The device around the screen. */ readonly body?: boolean }
export async function exportDesignFrame(projectRoot: string, boardId: string, frameId: string | null, wish: ExportWish = {}): Promise<readonly string[]> {
  if (wish.scale !== undefined && ![1, 2, 3].includes(wish.scale)) throw new Error('a picture is made at 1, 2 or 3');
  const board = createDesignStore({ projectRoot }).loadBoard(boardId);
  // Without a frame: all free frames of the board on one sheet.
  const frame = frameId === null ? undefined : board?.frames.find((item) => item.id === frameId), sheet = frameId === null ? (board?.frames ?? []).filter((item) => item.layers.length && isFreeFrame(item)) : [];
  if (!board || (frameId !== null && !frame)) throw new Error('design frame not found');
  if (frame ? !frame.layers.length : !sheet.length) throw new Error('empty frame');
  const scale = wish.scale ?? 1;
  // Inside the SVG a frame's parts are called by its id (`url(#…)`), which takes no space, quote or bracket: drawn under the name its file gets.
  const named = (item: DesignFrame): DesignFrame => ({ ...item, id: frameFilePart(item.id) });
  const sharp = await loadSharpForExport();
  const cornerLayers: DesignLayer[] = [];
  if (frame && isFreeFrame(frame) && !wish.body) {
    const collect = (list: readonly DesignLayer[]): void => {
      for (const l of list) {
        if (l.hidden) continue;
        if (l.kind === 'image' && l.imageSrc && l.style?.corners) cornerLayers.push(l);
        if (l.children?.length) collect(l.children);
      }
    };
    collect(frame.layers);
  }
  const warpedList: Array<{ readonly layer: DesignLayer; readonly warped: WarpedLayer }> = [];
  const warpedSvgMap = new Map<string, WarpedImage>();
  if (sharp && cornerLayers.length > 0) {
    for (const layer of cornerLayers) {
      const warped = await warpImageToQuad(sharp, layer.imageSrc!, layer.style!.corners!, {
        opacity: layer.style?.opacity,
        blend: layer.style?.blend,
        scale,
      });
      if (warped) {
        warpedList.push({ layer, warped });
        warpedSvgMap.set(layer.id, { href: warped.dataUrl, x: warped.left, y: warped.top, w: warped.width, h: warped.height });
      }
    }
  }
  const svg = !frame ? drawnSvg(drawSheet(board, sheet.map(named), { body: wish.body })) : wish.body && isFreeFrame(frame) ? drawnSvg(inDevice(board, named(frame), true)) : boardFramePicture(board, frame, warpedSvgMap.size ? warpedSvgMap : undefined);
  let png: Buffer | null = null;
  if (sharp) {
    if (frame && isFreeFrame(frame) && !wish.body && warpedList.length > 0) {
      const baseSvg = frameSvg(board, frame, { skipCorners: true });
      const basePng = await sharp(Buffer.from(baseSvg), { density: 72 * scale }).png().toBuffer();
      const canvasW = Math.round(frame.width * scale);
      const canvasH = Math.round(frame.height * scale);
      const overlays: Array<{ input: Buffer; left: number; top: number; blend: 'over' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' }> = [];
      for (const { warped } of warpedList) {
        const dstLeft = Math.round(warped.left * scale);
        const dstTop = Math.round(warped.top * scale);
        const meta = await sharp(warped.png).metadata();
        const ww = meta.width ?? Math.round(warped.width * scale);
        const wh = meta.height ?? Math.round(warped.height * scale);
        const cropLeft = Math.max(0, -dstLeft);
        const cropTop = Math.max(0, -dstTop);
        const outLeft = Math.max(0, dstLeft);
        const outTop = Math.max(0, dstTop);
        const cropW = Math.min(ww - cropLeft, canvasW - outLeft);
        const cropH = Math.min(wh - cropTop, canvasH - outTop);
        if (cropW <= 0 || cropH <= 0) continue;
        const input = (cropLeft > 0 || cropTop > 0 || cropW < ww || cropH < wh)
          ? await sharp(warped.png).extract({ left: cropLeft, top: cropTop, width: cropW, height: cropH }).png().toBuffer()
          : warped.png;
        overlays.push({ input, left: outLeft, top: outTop, blend: sharpBlendMode(warped.blend) });
      }
      png = overlays.length > 0 ? await sharp(basePng).composite(overlays).png().toBuffer() : basePng;
    } else {
      png = await sharp(Buffer.from(svg), { density: 72 * scale }).png().toBuffer();
    }
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeXml(frame?.title ?? board.title)}</title></head><body style="margin:0">${svg}</body></html>`;
  const folder = projectArtifactDirectory(projectRoot, policy.project.outputs_directory, true);
  const ignore = join(folder, policy.project.ignore_filename);
  try { writeFileSync(ignore, `${policy.project.ignore_pattern}\n`, { flag: 'wx' }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (!lstatSync(ignore).isFile() || readFileSync(ignore, 'utf8').trimEnd() !== policy.project.ignore_pattern) throw new Error('Design artifact folder does not have its expected Git ignore rule');
  }
  for (let attempt = 1; attempt <= EXPORT_NAME_ATTEMPTS; attempt += 1) {
    const name = `${boardId}-${frameId === null ? 'sheet' : frameFilePart(frameId)}`, stem = attempt === 1 ? name : `${name}-${attempt}`;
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
