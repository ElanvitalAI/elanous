'use client';

// DESIGN-FREE-CANVAS — one design document by its id, on the drawing board. The Design page and a room (ROOMS-DESIGN-BESIDE) open the same one.
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { getDesignBoard } from '@/lib/design/design-boards-client';
import { withProject } from '@/lib/design/design-project';
import { takeFirstWish } from '@/lib/design/first-wish';
import { studioDoor, studioDocs } from '@/lib/design/studio-door';
import { useWords } from '@/lib/screen-words';
import { DesignStudio, type LiveBoard } from './DesignStudio';
import { viewerFor } from './docs/viewers';

/** `leave`: where it stands beside something else, the way back to that and its words. */
export function StudioOf({ id, project, leave }: { readonly id: string; readonly project?: string; readonly leave?: { readonly go: () => void; readonly words: string } }) {
  const t = useWords();
  const { client } = useDaemon();
  const [board, setBoard] = useState<LiveBoard | null>(null);
  const [lost, setLost] = useState(false);
  const door = useMemo(() => ({ ...studioDoor(client, id, project), ...studioDocs(client, project) }), [client, id, project]);
  useEffect(() => {
    let live = true;
    setBoard(null); setLost(false);
    void getDesignBoard(client, id, project).then((answer) => { if (live) { if (answer.ok) setBoard(answer.board); else setLost(true); } }, () => { if (live) setLost(true); });
    return () => { live = false; };
  }, [client, id, project]);
  const homeHref = withProject('/design', project);
  if (board) return <DesignStudio key={board.id} board={board} door={door} viewers={viewerFor} takeWish={takeFirstWish} {...(leave ? { onLeave: leave.go, leaveWords: leave.words } : { leaveHref: homeHref })} />;
  const back = leave ? <button type="button" data-el="design.studio.leave" onClick={leave.go} className="underline">{t(leave.words)}</button> : <Link href={homeHref as never} data-el="design.studio.leave" className="underline">{t('Back to Design')}</Link>;
  return lost ? <p className="p-6 text-sm">{t('This board could not be opened.')} {back}</p>
    : <p className="p-6 text-sm text-muted-foreground">{t('Loading canvas…')} {leave ? back : null}</p>;
}
