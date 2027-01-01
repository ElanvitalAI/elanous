// DOCS-MERMAID-FILE — a mermaid file as a picture: what is drawn, what the picture may not do, and where a fault stands in the file.
import type { MermaidTheme } from '../../components/vault/mermaid-theme';

export type { MermaidTheme };

/** The text as it is drawn. An address of a picture or of a style on another computer would be fetched while drawing: it is taken out. */
export function quietSource(text: string): string {
  return text
    .replace(/(\bimg\s*:\s*)(["'])(?!data:)[^"'\n]*\2/giu, '$1$2$2')
    .replace(/\bsrc\s*=\s*(?!["']?data:)(?:"[^"\n]*"|'[^'\n]*'|[^\s>"']+)/giu, '')
    .replace(/(?:url|image-set)\(\s*(?!["']?(?:#|data:))[^)\n]*\)/giu, 'none')
    .replace(/@import\b/giu, 'import');
}

/** The picture without anything that opens or runs: no address, no handler, no script. Works on the made picture, before it is on the page. */
export function quietPicture(root: ParentNode): void {
  for (const one of root.querySelectorAll('script, iframe, object, embed, foreignObject img, foreignObject link')) one.remove();
  for (const one of root.querySelectorAll('*')) {
    for (const { name, value } of [...one.attributes]) {
      const inner = /^(?:#|data:image\/)/u.test(value.trim());
      if (/^on/iu.test(name) || (/^(?:xlink:)?href$|^src$|^formaction$/iu.test(name) && !inner)) one.removeAttribute(name);
    }
  }
}

export interface Fault {
  /** The line of the file, counted from 1; null when mermaid did not say one. */
  readonly line: number | null;
  readonly text: string;
}

/** Mermaid counts lines without the head, the comments and the settings; a person counts all of them. */
export function faultOf(message: string, source: string): Fault {
  const lines = source.split(/\r?\n/u), kept: number[] = [];
  let at = 0;
  if (/^\s*---\s*$/u.test(lines[0] ?? '')) { const end = lines.findIndex((line, i) => i > 0 && /^\s*---\s*$/u.test(line)); if (end > 0) at = end + 1; }
  let settings = false;
  for (; at < lines.length; at += 1) {
    const line = lines[at]!;
    if (settings || /^\s*%%\{/u.test(line)) { settings = !/\}%%/u.test(line); continue; }
    if (/^\s*%%/u.test(line) || (!kept.length && !line.trim())) continue;
    kept.push(at);
  }
  const said = /\bline[: ]+(\d+)/iu.exec(message)?.[1];
  let seen = said === undefined ? null : kept[Math.min(Number(said), kept.length) - 1] ?? null;
  // A reader of the parser often stops on the empty rest after the last line: the fault is the last line with words.
  while (seen !== null && seen > 0 && !lines[seen]!.trim()) seen -= 1;
  return seen === null ? { line: null, text: '' } : { line: seen + 1, text: lines[seen]!.trim() };
}

/** The theme of the page, unless the file names its own or the person chose one. */
export function themeFor(chosen: MermaidTheme, source: string, preference: string, dark: boolean): MermaidTheme {
  return dark && preference === 'auto' && !/%%\{\s*init[\s\S]*?theme/iu.test(source) && !/^---[\s\S]*?\btheme\s*:/u.test(source) ? 'dark' : chosen;
}

export interface View { readonly k: number; readonly x: number; readonly y: number }
export interface Size { readonly width: number; readonly height: number }
const ROOM = 16; // not-policy: pixels around the picture
const TOOLS = 56; // not-policy: pixels the buttons under the picture take
const READABLE = 0.45; // not-policy: letters of 16 are still read at this size
export const NEAREST = 6, FARTHEST = 0.05; // not-policy: how far one may zoom

/** The whole picture in the middle. */
export function whole(picture: Size, screen: Size): View {
  const k = Math.max(FARTHEST, Math.min(2, (screen.width - ROOM * 2) / picture.width, (screen.height - ROOM - TOOLS) / picture.height));
  return { k, x: (screen.width - picture.width * k) / 2, y: Math.max(ROOM, (screen.height - TOOLS - picture.height * k) / 2) };
}

/** How a picture opens: whole when its letters can be read then, otherwise readable from its beginning. */
export function firstView(picture: Size, screen: Size): View {
  const all = whole(picture, screen);
  if (all.k >= READABLE * 0.8) return all; // not-policy: a little smaller, but nothing is hidden
  const width = picture.width * READABLE, height = picture.height * READABLE;
  return { k: READABLE, x: width < screen.width ? (screen.width - width) / 2 : ROOM, y: height < screen.height - TOOLS ? Math.max(ROOM, (screen.height - TOOLS - height) / 2) : ROOM };
}

/** On which sides more of the picture lies than is seen. */
export function beyond(view: View, picture: Size, screen: Size): { readonly left: boolean; readonly right: boolean; readonly top: boolean; readonly bottom: boolean } {
  return { left: view.x < 0, top: view.y < 0, right: view.x + picture.width * view.k > screen.width, bottom: view.y + picture.height * view.k > screen.height };
}

/** Larger or smaller, with the point under the finger staying where it is. */
export function zoomed(view: View, factor: number, at: { readonly x: number; readonly y: number }): View {
  const k = Math.max(FARTHEST, Math.min(NEAREST, view.k * factor)), by = k / view.k;
  return { k, x: at.x - (at.x - view.x) * by, y: at.y - (at.y - view.y) * by };
}
