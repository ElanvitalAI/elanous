import type { DesignBoard } from '../../../../../src/design/design-model';
import { placeOf } from '../../../../../src/design/drawing-notes';
import { useWords } from '../../lib/screen-words';

/** Read-only notices for notes whose targets are no longer available. */
export function RemovedTargetNotes({ board }: { board: DesignBoard }) {
  const t = useWords();
  const layers = (board.layerNotes ?? []).filter(note => note.status === 'open' && !placeOf(board.frames, note));
  const moments = (board.momentNotes ?? []).filter(note => note.status === 'open' && !board.timeline?.cuts.some(cut => cut.id === note.cutId));
  if (!layers.length && !moments.length) return null;
  return <section aria-label={t('Notes with removed targets')} data-el="design.note.removed">
    {layers.map(note => <div key={note.id}><span>{note.text}</span> <span>{t('Layer was removed.')}</span></div>)}
    {moments.map(note => <div key={note.id}><span>{note.text}</span> <span>{t('Cut was removed.')}</span></div>)}
  </section>;
}
