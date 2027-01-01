// DESIGN-LOGO-ON-A-PHOTO — what the four scenes of a logo on a photo share: the drawing page in a made-up browser, over the real board door and real files.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import sharp from 'sharp';
import { createDesignBoard, type DesignBoard, type DesignLayer } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { laidOf } from '../../../design/embeds/laid.js';
import { handleDesignBoards, type DesignBoardsRouteDeps } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const AT = '2026-12-28T00:00:00.000Z';
const TURN_MS = 20; // wait-reason: files, pictures and saves of the page come back over promises
const TURNS = 400; // not-policy: a busy server needs seconds for a picture
export const fail = (reason: string) => ({ ok: false as const, diff: reason, reason });
export type Dot = readonly [number, number, number, number];
export interface Shot { readonly w: number; readonly h: number; at(x: number, y: number): Dot }

/** Four fields: red, green, below them blue, yellow. */
export async function fourFields(w = 80, h = 80): Promise<Buffer> {
  const raw = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { const right = x >= w / 2, low = y >= h / 2; raw.set([right === low ? 255 : 0, right ? 255 : 0, low && !right ? 255 : 0, 255], (y * w + x) * 4); }
  return sharp(raw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
}
/** A grey photo, 200 by 160. */
export const greyPhoto = (): Promise<Buffer> => sharp({ create: { width: 200, height: 160, channels: 4, background: { r: 128, g: 128, b: 128, alpha: 1 } } }).png().toBuffer();
export async function shot(file: string | Buffer): Promise<Shot> {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, at: (x, y) => { const i = (Math.round(y) * info.width + Math.round(x)) * 4; return [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!]; } };
}
/** Every number of `is` is met. */
export const near = (a: readonly number[], is: readonly number[], by: number): boolean => is.every((n, i) => Math.abs(n - a[i]!) <= by);

export async function openDesk(universeRoot: string, seed: number, boardId: string) {
  const projectRoot = join(universeRoot, `project-${seed}-${boardId}`), path = `${DESIGN_BOARDS_PATH}/${boardId}`;
  createDesignStore({ projectRoot }).saveBoard(createDesignBoard({ id: boardId, projectId: 'project', title: 'Shop front', updatedAt: AT }));
  const deps: Partial<DesignBoardsRouteDeps> = { resolveRepository: () => ({ repoRoot: projectRoot, repoSource: 'config' }), now: () => AT };
  const client = { fetchResponse: async (to: string, init?: RequestInit) => handleDesignBoards(new Request(`http://sim${to}`, init), to.split('?')[0]!, deps) };
  const post = async (body: unknown) => { const r = await client.fetchResponse(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as { files?: string[]; why?: string; board?: DesignBoard } }; };
  const { parseHTML } = pwa('linkedom'), { createElement, act } = pwa('react'), { createRoot } = pwa('react-dom/client');
  const { DesignStudio } = pwa('./src/components/design/DesignStudio.tsx'), { studioDoor } = pwa('./src/lib/design/studio-door.ts');
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'FileReader', 'IS_REACT_ACT_ENVIRONMENT'] as const, was = new Map(names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)]));
  class Reader {
    result: string | null = null; onload: (() => void) | null = null; onerror: (() => void) | null = null;
    readAsDataURL(file: Blob) { void file.arrayBuffer().then((b) => { this.result = `data:${file.type || 'image/png'};base64,${Buffer.from(b).toString('base64')}`; this.onload?.(); }, () => { this.onerror?.(); }); }
  }
  Object.assign(globalThis, { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, FileReader: Reader, IS_REACT_ACT_ENVIRONMENT: true });
  const host = window.document.getElementById('root')! as HTMLElement, door = studioDoor(client as never, boardId);
  let root = createRoot(host);
  const open = async (): Promise<void> => { const board = await door.look(); await act(async () => { root.render(createElement(DesignStudio, { board, door })); }); };
  const el = (name: string): HTMLElement | null => host.querySelector(`[data-el="design.studio.${name}"]`), all = (name: string): HTMLElement[] => [...host.querySelectorAll(`[data-el="design.studio.${name}"]`)] as HTMLElement[];
  const kept = (): DesignBoard => createDesignStore({ projectRoot }).loadBoard(boardId)!;
  const logo = (): DesignLayer | undefined => kept().frames.flatMap((f) => f.layers).find((l) => laidOf(l) !== null);
  const until = async (done: () => boolean): Promise<boolean> => { for (let i = 0; i < TURNS; i += 1) { if (done()) return true; await act(async () => { await new Promise<void>((r) => setTimeout(r, TURN_MS)); }); } return done(); };
  /** The finished picture belongs to the layer as it stands. */
  const ready = (): boolean => { const l = logo(), laid = l && laidOf(l); return !!laid && laid.w === l!.at!.w && laid.h === l!.at!.h; };
  const send = async (to: Element, name: string, more: Record<string, unknown> = {}): Promise<void> => { const event = new window.Event(name, { bubbles: true, cancelable: true }); for (const [k, value] of Object.entries(more)) Object.defineProperty(event, k, { value, configurable: true }); await act(async () => { to.dispatchEvent(event); }); };
  const file = (bytes: Buffer, name: string): File => new File([new Uint8Array(bytes)], name, { type: 'image/png' });
  const give = async (input: HTMLElement, one: File): Promise<void> => { Object.defineProperty(input, 'files', { value: [one], configurable: true }); await send(input, 'change'); };
  const pull = async (corner: number, dx: number, dy: number): Promise<void> => {
    const zoom = Number(/scale\(([-0-9.]+)\)/u.exec((el('stage')!.firstElementChild as HTMLElement).style.transform)?.[1] ?? 1), from = { clientX: 300, clientY: 300 }, to = { clientX: 300 + dx * zoom, clientY: 300 + dy * zoom }, held = { pointerId: 1, button: 0 };
    await send(host.querySelector(`[data-el="design.studio.corner-handle"][data-corner="${corner}"]`)!, 'pointerdown', { ...from, ...held }); await send(el('stage')!, 'pointermove', { ...to, ...held }); await send(el('stage')!, 'pointerup', { ...to, ...held });
  };
  return {
    projectRoot, host, el, all, kept, logo, ready, until, send, give, pull, post, open, file,
    /** The photo is let go over the empty board and the logo is chosen from a file. */
    photoAndLogo: async (photo: Buffer, mark: Buffer): Promise<string | null> => {
      await send(el('stage')!, 'drop', { clientX: 100, clientY: 80, dataTransfer: { files: [file(photo, 'shop.png')], types: ['Files'] } });
      if (!await until(() => el('frame') !== null && kept().frames.length === 1)) return 'the photo did not become a screen';
      await give(el('logo-choice')!, file(mark, 'mark.png'));
      return await until(() => ready() && all('corner-handle').length === 4) ? null : 'the logo did not come onto the photo with four corners';
    },
    press: (one: Element | null | undefined): Promise<void> => send(one!, 'click'),
    slide: async (name: string, value: string): Promise<void> => { const input = el(name) as HTMLInputElement; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set?.call(input, value); await send(input, 'input'); await send(input, 'pointerup'); },
    again: async (): Promise<void> => { await act(async () => { root.unmount(); }); root = createRoot(host); await open(); },
    /** The saved files of a screen, or of the whole board. */
    files: async (frameId?: string): Promise<{ readonly png: Shot; readonly svg: Shot; readonly svgText: string }> => {
      const made = await post({ action: 'export-frame', ...(frameId ? { frameId } : { sheet: true }) }), at = (end: string): string => join(projectRoot, made.body.files!.find((f) => f.endsWith(end))!);
      return { png: await shot(at('.png')), svg: await shot(Buffer.from(readFileSync(at('.svg')))), svgText: readFileSync(at('.svg'), 'utf8') };
    },
    close: async (): Promise<void> => { await act(async () => { root.unmount(); }); for (const n of names) { const d = was.get(n); if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as unknown as Record<string, unknown>)[n]; } },
  };
}
