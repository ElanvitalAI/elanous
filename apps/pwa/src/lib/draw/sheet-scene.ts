// DRAW-INTO-THE-CHAT — what stands on the sheet at the beginning, whether the person drew, and the picture that leaves it.
import type { ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types';
import { ATTACHMENT_MAX_BYTES } from '../../../../../src/boot/attachment-policy';
import type { Lib } from '../design/excalidraw-package';
import { AREA_NAME, DRAWING_NAME, MARKS_NAME, type DrawAsk } from './open-drawing';

const LONG_SIDE = 2560; // not-policy: a larger picture shows the AI nothing more and does not fit a message
const EDGE = 24; // not-policy: paper left around a drawing, in pixels
const SHARP = 2; // not-policy: a drawing leaves twice as fine as it was drawn
const MARK_COLOUR = '#e03131'; // the package's own red: seen on most pictures

interface Thing { readonly id: string; readonly version?: number; readonly versionNonce?: number; readonly isDeleted?: boolean }
/** Cheap sign that something is other than before: the package calls for every move of the pointer. */
export const markOf = (things: readonly Thing[]): string => things.filter((one) => !one.isDeleted).map((one) => `${one.id}.${one.version}.${one.versionNonce}`).join('|');

export interface Start {
  readonly scene: ExcalidrawInitialDataState;
  readonly kind: 'drawing' | 'marks' | 'area';
  readonly name: string;
  /** What lies under the marks: not something the person drew. */
  readonly paper: ReadonlySet<string>;
}
const PAPER = 'elanous-paper';

async function pictureOf(picture: Blob): Promise<{ readonly url: string; readonly type: string; readonly width: number; readonly height: number }> {
  const seen = await createImageBitmap(picture);
  const smaller = Math.min(1, LONG_SIDE / Math.max(seen.width, seen.height));
  const paper = document.createElement('canvas');
  paper.width = Math.round(seen.width * smaller); paper.height = Math.round(seen.height * smaller);
  paper.getContext('2d')!.drawImage(seen, 0, 0, paper.width, paper.height);
  seen.close();
  const png = paper.toDataURL('image/png'), photo = png.length > ATTACHMENT_MAX_BYTES / 3; // the picture stands in the file twice: seen, and to go on with
  return { url: photo ? paper.toDataURL('image/jpeg', 0.9) : png, type: photo ? 'image/jpeg' : 'image/png', width: paper.width, height: paper.height };
}

/** Throws when the picture cannot be read. */
export async function startOf(lib: Lib, ask: DrawAsk): Promise<Start> {
  const look = { viewBackgroundColor: '#ffffff' };
  const { on } = ask;
  if (!on) {
    const elements = ask.elements?.length ? lib.restoreElements(structuredClone(ask.elements) as never, null, { repairBindings: true }) : [];
    return { scene: { elements, appState: look }, kind: 'drawing', name: DRAWING_NAME, paper: new Set() };
  }
  // A sketch made here carries its shapes: it opens as it was drawn.
  const before = on.picture.type === 'image/png' ? await lib.loadFromBlob(on.picture, null, null).catch(() => null) : null;
  if (before?.elements?.length) {
    const paper = new Set(before.elements.filter((one) => (one.customData as { role?: string } | undefined)?.role === PAPER).map((one) => one.id));
    return { scene: { elements: before.elements, files: before.files, appState: look }, kind: paper.size ? 'marks' : 'drawing', name: on.name ?? (paper.size ? MARKS_NAME : DRAWING_NAME), paper };
  }
  const { url, type, width, height } = await pictureOf(on.picture), fileId = `paper-${Date.now()}`;
  const elements = lib.convertToExcalidrawElements([{ type: 'image', x: 0, y: 0, width, height, fileId: fileId as never, status: 'saved', locked: true, customData: { role: PAPER } }] as never);
  return {
    scene: { elements, files: { [fileId]: { id: fileId, dataURL: url, mimeType: type, created: Date.now() } } as never, appState: { ...look, currentItemStrokeColor: MARK_COLOUR } },
    kind: ask.fresh ? 'area' : 'marks', name: MARKS_NAME, paper: new Set(elements.map((one) => one.id)),
  };
}

export interface Board { readonly elements: readonly unknown[]; readonly files: unknown }
/** The PNG that goes into the message. Its shapes lie inside, so it can be opened again; without them (`flat`) when the file would be too large. */
export async function drawingFile(lib: Lib, board: Board, start: Pick<Start, 'kind' | 'name' | 'paper'>): Promise<{ readonly file: File; readonly flat: boolean }> {
  const drawn = board.elements.some((one) => !start.paper.has((one as Thing).id));
  const onPicture = start.paper.size > 0;
  const make = (again: boolean): Promise<Blob> => lib.exportToBlob({
    elements: board.elements as never, files: board.files as never, mimeType: 'image/png', exportPadding: onPicture ? 0 : EDGE,
    appState: { exportBackground: true, viewBackgroundColor: '#ffffff', exportWithDarkMode: false, exportEmbedScene: again },
    getDimensions: (width: number, height: number) => { const scale = Math.min(onPicture ? 1 : SHARP, LONG_SIDE / Math.max(width, height)); return { width: width * scale, height: height * scale, scale }; },
  });
  let picture = await make(true);
  const flat = picture.size > ATTACHMENT_MAX_BYTES;
  if (flat) picture = await make(false);
  if (picture.size > ATTACHMENT_MAX_BYTES) throw new Error('too large');
  return { file: new File([picture], start.kind === 'area' && !drawn ? AREA_NAME : start.name, { type: 'image/png' }), flat };
}

/** Keeps what stands there now. A save takes its time and the person goes on drawing: `more` says that something came after it. */
export async function keepNow(things: () => readonly Thing[], save: () => Promise<void>): Promise<{ readonly mark: string; readonly more: boolean }> {
  const mark = markOf(things());
  await save();
  return { mark, more: markOf(things()) !== mark };
}

/** The file of a drawing kept in the project: `drawings/sketch-2026-12-30-1405.excalidraw`, with `-2` when that one is there. */
export const sketchPath = (at: Date, turn = 1): string => {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `drawings/sketch-${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${turn > 1 ? `-${turn}` : ''}.excalidraw`;
};
