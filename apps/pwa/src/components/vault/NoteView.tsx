'use client';

// DESKTOP-NOTE-MARKDOWN-PREVIEW — one note of a folder (an Obsidian vault, a project), rendered with the vault's own
// renderer (VaultMarkdown: headings · tables · callouts · mermaid · [[wikilinks]]). Frontmatter is hidden, ![[embeds]]
// show, pictures come from the folder (/v1/desktop/notes/asset), a [[link]] is resolved by the daemon
// (/v1/desktop/notes/resolve) and handed to onOpenNote. Used by /note-view (the desktop Files preview) and the Notes
// utility. Product text is English.

import { useCallback, useMemo, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { VaultMarkdown } from '@/components/vault/VaultMarkdown';
import { DESKTOP_UTILITIES } from '@/lib/desktop-utilities';
import { noteBodyForView, noteImageSrc, noteResolveUrl } from '@/lib/note-view';

export function NoteView({ folder, path, text, onOpenNote }: {
  folder: string;
  path: string;
  text: string;
  onOpenNote: (path: string) => void;
}) {
  const { client } = useDaemon();
  const [missing, setMissing] = useState<string | null>(null);
  const markdown = useMemo(() => noteBodyForView(text, DESKTOP_UTILITIES.notes.assetExtensions), [text]);
  const imageSrc = useCallback((src: string) => noteImageSrc(folder, path, src), [folder, path]);
  const onWikilink = useCallback((target: string) => {
    setMissing(null);
    void client.fetchJson<{ path: string }>(noteResolveUrl(folder, path, target))
      .then((found) => onOpenNote(found.path))
      .catch(() => setMissing(target));
  }, [client, folder, path, onOpenNote]);
  return (
    <article className="px-4 py-3" data-elanous-note-view={path}>
      {missing && <p role="status" className="mb-2 text-xs text-muted-foreground">No note named «{missing}» in this folder.</p>}
      <VaultMarkdown markdown={markdown} onWikilink={onWikilink} imageSrc={imageSrc} />
    </article>
  );
}
