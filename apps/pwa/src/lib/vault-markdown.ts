// What an Obsidian note may do in the shared Markdown part (components/markdown): its links, tags and pictures, read through /v1/vault.
import type { MarkdownPorts } from '@/components/markdown/MarkdownView';
import { linkedPath } from '@/components/markdown/markdown-rules';
import type { FileRead, MarkdownFilePort } from '@/components/markdown/use-markdown-file';
import type { VaultApi, VaultReadResult } from './vault-api';
import { noteBasename } from './vault-helpers';

export const NOTE_MAX_BYTES = 8 * 1024 * 1024;

/** The note a [[target]] names: a path, or a name anywhere in the vault; the note's own folder comes first. */
export async function findVaultNote(api: Pick<VaultApi, 'notes'>, from: string, target: string): Promise<string | undefined> {
  const said = target.split('#')[0]!.trim().replace(/\.md$/iu, '');
  if (!said) return from;
  const folder = from.split('/').slice(0, -1).join('/'), beside = `${folder ? `${folder}/` : ''}${said}.md`.toLowerCase(), whole = `${said}.md`.toLowerCase();
  const { notes } = await api.notes(noteBasename(said), 200);
  const named = notes.filter((note) => { const path = note.relPath.toLowerCase(); return path === whole || path.endsWith(`/${whole}`); });
  return (named.find((note) => note.relPath.toLowerCase() === beside) ?? named.find((note) => note.relPath.toLowerCase() === whole) ?? named[0])?.relPath;
}

export function vaultPorts(api: Pick<VaultApi, 'notes' | 'read'>, path: string, go: { open?: (path: string, ref?: string) => void; missing?: (target: string) => void }): MarkdownPorts {
  const pictures = new Map<string, Promise<string | undefined>>();
  const picture = async (src: string): Promise<string | undefined> => {
    // A picture stands beside the note, or is named from the top of the vault.
    for (const place of new Set([linkedPath(path, src)?.path, linkedPath('', src)?.path])) {
      if (!place) continue;
      const seen: VaultReadResult | undefined = await api.read(place, NOTE_MAX_BYTES).catch(() => undefined);
      if (seen?.bytes && !seen.truncated && seen.mime.startsWith('image/')) return `data:${seen.mime};base64,${seen.bytes}`;
    }
    return undefined;
  };
  return {
    imageSrc: (src) => {
      if (/^(?:https?:|data:|blob:)/iu.test(src)) return src;
      let known = pictures.get(src);
      if (!known) pictures.set(src, known = picture(src));
      return known;
    },
    findNotes: async (query) => (await api.notes(query || undefined, 8)).notes ?? [],
    ...(go.open ? {
      onWikilink: (target: string) => {
        const ref = target.split('#').slice(1).join('#') || undefined;
        void findVaultNote(api, path, target).then((found) => (found ? go.open!(found, ref) : go.missing?.(target))).catch(() => go.missing?.(target));
      },
      onLink: (href: string) => { const place = linkedPath(path, href); if (place) go.open!(place.path, place.ref); else go.missing?.(href); },
    } : {}),
  };
}

export function vaultFile(api: Pick<VaultApi, 'read' | 'writeNote'>, path: string): MarkdownFilePort {
  return {
    read: async (): Promise<FileRead> => {
      const seen = await api.read(path, NOTE_MAX_BYTES);
      if (seen.error) return { ok: false, reason: seen.error };
      return { ok: true, text: seen.content ?? '', version: seen.mtimeMs, ...(seen.truncated ? { cut: true } : {}) };
    },
    write: async (content, version) => {
      const answer = await api.writeNote({ path, content, ...(version === undefined ? {} : { lastKnownMtime: Number(version) }) });
      // A deleted note comes back as mtime_conflict without currentMtime.
      if (answer.error === 'mtime_conflict' || (answer.error && answer.currentMtime != null)) return { ok: false, reason: 'changed' };
      if (answer.error) return { ok: false, reason: answer.error };
      return { ok: true, version: answer.mtimeMs };
    },
  };
}
