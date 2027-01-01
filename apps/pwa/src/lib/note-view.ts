// DESKTOP-NOTE-MARKDOWN-PREVIEW (0.4.5 P0 · 대표 12-04 17:41 «obsidian note 보기 기능은 왜 렌더링이 안 되나? 기존 PWA 는
// 마크다운 렌더링 문제없을 텐데») — the pure rules of the rendered note view. ONE renderer: every surface that shows a note
// (the PWA vault editor, the /note-view page the desktop's Files preview embeds, the Notes utility) renders with
// components/markdown/MarkdownView. This file only prepares a note for it and names the daemon reads it follows:
//   /v1/desktop/notes/read     the note's text          (src/nexus/api/desktop-notes-route.ts)
//   /v1/desktop/notes/resolve  where a [[link]] leads
//   /v1/desktop/notes/asset    a picture the note shows
// and the messages the embedded page sends its host (the desktop Files pane · apps/desktop/src/files-pane.html):
//   { type: 'elanous-note-view', state: 'rendered' | 'error', path, message? }   the host shows the page or falls back
//   { type: 'elanous-note-view', state: 'open', path }                           a [[link]] the person clicked
// No React, no window: bun test reads it directly.

import { splitFrontmatter } from './vault-api';

export const NOTE_VIEW_MESSAGE = 'elanous-note-view';
export type NoteViewMessage =
  | { type: typeof NOTE_VIEW_MESSAGE; state: 'rendered'; path: string }
  | { type: typeof NOTE_VIEW_MESSAGE; state: 'error'; path: string; message: string }
  | { type: typeof NOTE_VIEW_MESSAGE; state: 'open'; path: string };

const q = (params: Record<string, string>): string => new URLSearchParams(params).toString();
export const noteReadUrl = (folder: string, path: string): string => `/v1/desktop/notes/read?${q({ folder, path })}`;
export const noteResolveUrl = (folder: string, from: string, target: string): string => `/v1/desktop/notes/resolve?${q({ folder, from, target })}`;
export const noteAssetUrl = (folder: string, from: string, ref: string): string => `/v1/desktop/notes/asset?${q({ folder, from, ref })}`;

/** A src the browser loads as written (web, data, blob) — everything else is a file of the note's folder. */
export function isExternalSrc(src: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src);
}

/** The picture URL for a src written in the note: external ones untouched, the rest read from the folder. */
export function noteImageSrc(folder: string, from: string, src: string): string {
  return !src || isExternalSrc(src) ? src : noteAssetUrl(folder, from, src);
}

/**
 * Obsidian embeds into plain Markdown the renderer understands, outside code (``` / ~~~ fences and `inline` code stay
 * as written):
 *   ![[image.png]] · ![[image.png|300]]   →  ![image.png](<image.png>)
 *   ![[Other note]]                       →  [[Other note]]   (a link to the note: the view does not inline notes)
 */
export function obsidianEmbedsToMarkdown(body: string, pictureExtensions: readonly string[]): string {
  const pictures = new Set(pictureExtensions.map((ext) => ext.toLowerCase()));
  const lines = body.split('\n');
  let fence: string | null = null;
  return lines.map((line) => {
    const opener = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (opener && opener[1]![0] === fence[0] && opener[1]!.length >= fence.length && line.trim() === opener[1]) fence = null;
      return line;
    }
    if (opener) { fence = opener[1]!; return line; }
    // Split around inline code so `![[x]]` written as code stays code.
    return line.split(/(`+[^`]*`+)/).map((part, index) => (index % 2 === 1 ? part : part.replace(/!\[\[([^\]\n]+)\]\]/g, (_all, inner: string) => {
      const [target = '', alias] = inner.split('|');
      const clean = target.trim();
      const ext = /\.([^./]+)$/.exec(clean)?.[1]?.toLowerCase() ?? '';
      if (pictures.has(ext)) {
        const alt = alias && !/^\d+(x\d+)?$/.test(alias.trim()) ? alias.trim() : clean.split('/').pop()!;
        return `![${alt.replace(/[[\]]/g, '')}](<${clean.replace(/[<>]/g, '')}>)`;
      }
      return `[[${inner}]]`;
    }))).join('');
  }).join('\n');
}

/** What the renderer gets for a note: frontmatter hidden, embeds made plain. */
export function noteBodyForView(text: string, pictureExtensions: readonly string[]): string {
  return obsidianEmbedsToMarkdown(splitFrontmatter(text.replace(/\r\n/g, '\n')).body, pictureExtensions);
}

/** The view's query: `folder` (absolute) and `path` (relative to it) — null when either is missing. */
export function noteViewTarget(search: string): { folder: string; path: string } | null {
  const params = new URLSearchParams(search);
  const folder = params.get('folder') ?? '';
  const path = params.get('path') ?? '';
  return folder && path ? { folder, path } : null;
}
