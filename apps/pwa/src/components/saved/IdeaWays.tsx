'use client';

// SAVED-THINGS — what an idea can become, and what already came out of it (내부 문서 `SAVED-THINGS`).
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Briefcase, MessageCircle, Palette, RotateCcw, Users, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { GoalDraftCard, type GoalDraftAccept } from '@/components/goal/GoalDraftCard';
import { checksOf } from '@/components/goal/GoalRunCard';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { liveCopilotSource } from '@/lib/copilot-source';
import { draftGoal, startAgain, startGoal, type StartedGoal } from '@/lib/goal-entry';
import { SAVED_CHANGED, savedCall, type SavedPiece } from '@/lib/saved-client';
import { ideaText, ideaToChat, ideaToDesign, wentHref, wentOut, type Way, type WentTo } from '@/lib/saved-ideas';
import { useKorean, useWords, type Words } from '@/lib/screen-words';
import { askWhereTo } from '@/lib/share-into';
import { copilotView } from '../../../../../src/copilot/copilot-view';
import type { DraftAnswer, EntryProject } from '../../../../../src/copilot/entry';
import { goalRunSaid } from '../../../../../src/copilot/run-words';
import { cn } from '@/lib/utils';
import { dayWords } from './saved-looks';

const ICON: Record<Way, LucideIcon> = { chat: MessageCircle, design: Palette, build: Briefcase };
type Goal = { idea: SavedPiece; draft: Extract<DraftAnswer, { kind: 'goal' }>; projects: EntryProject[] };

/** `keep` answers the id of the kept idea; an idea that is not kept yet is kept by the press. */
export function IdeaWays({ keep, first = 'chat', went = [], onWent, onUnfold }: { keep: () => Promise<string | null>; /** The way the idea itself asks for stands first. */ first?: Way; /** What came out of it before. */ went?: readonly WentTo[]; /** Given on a folded card: what came out stands there and works as on the open one, the ways wait behind this press. */ onUnfold?: () => void; onWent?: (went: WentTo[]) => void }) {
  const { client, config, setSessionId } = useDaemon(), words = useWords(), router = useRouter(), shell = useDesktopShell();
  const [busy, setBusy] = useState<Way | 'room' | null>(null), [goal, setGoal] = useState<Goal | null>(null), [starting, setStarting] = useState(false), [wrong, setWrong] = useState(''), [fresh, setFresh] = useState<readonly WentTo[] | null>(null);
  // What was just begun stands here at once, also when the page does not read the idea again.
  const all = fresh ?? went;
  const out = async (id: string, way: Way, ref: string, title: string): Promise<void> => {
    try { const now = (await wentOut(config, id, way, ref, title)).went; setFresh(now); onWent?.(now); window.dispatchEvent(new Event(SAVED_CHANGED)); } catch { toast.error(words('It began, but this idea could not note it.')); }
  };
  const go = async (way: Way | 'room'): Promise<void> => {
    if (busy) return; setBusy(way);
    try {
      const id = await keep(); if (!id) return;
      const idea = (await savedCall<{ thing: SavedPiece }>(config, `/thing?id=${encodeURIComponent(id)}`)).thing;
      if (way === 'room') { if (!askWhereTo({ items: [{ kind: 'text', title: idea.title, text: ideaText(idea) }] })) throw new Error('no share window'); return; }
      if (way === 'chat') {
        const chat = await ideaToChat({ client, config }, idea, words, (error) => toast.error(words('The answer could not be written. Your idea is in the chat.'), { description: error instanceof Error ? error.message : undefined }));
        await out(id, 'chat', chat, idea.title); setSessionId(chat); router.push('/chat'); return;
      }
      if (way === 'design') {
        const board = await ideaToDesign(client, idea); await out(id, 'design', board.id, idea.title);
        toast.success(words(board.empty ? 'An empty board stands in Design' : 'A first drawing stands in Design'), { action: { label: words('Open'), onClick: () => router.push(wentHref({ way: 'design', ref: board.id })) } }); return;
      }
      const draft = await draftGoal(client, ideaText(idea), null);
      if (draft.kind !== 'goal') { toast.error(words('This idea is not clear enough to build yet. Take it further in a chat first.')); return; }
      const projects = await client.fetchJson<{ projects?: EntryProject[] }>('/v1/projects').then((got) => got.projects ?? [], () => []);
      setWrong(''); setGoal({ idea, draft, projects });
    } catch (error) {
      const why = error instanceof Error ? error.message : '';
      toast.error(words(way === 'design' && /^no-(?:repository|directory)$/.test(why) ? 'Design needs a project folder first. Open Design and choose one.' : 'It could not be handed over. Try again.'));
    } finally { setBusy(null); }
  };
  const start = async (accepted: GoalDraftAccept): Promise<void> => {
    if (!goal || starting) return; setStarting(true); setWrong('');
    const began = await startGoal(client, { goal: ideaText(goal.idea), projectId: accepted.projectId, doneWhen: accepted.doneWhen, deliverable: goal.draft.deliverable });
    setStarting(false); if (!began.ok) { setWrong(began.message); return; }
    await out(goal.idea.id, 'build', began.run, goal.idea.title); setGoal(null);
    toast.success(words('The work began'), { action: { label: words('Open'), onClick: () => router.push(wentHref({ way: 'build', ref: began.run })) } });
  };
  /** The same work once more, with the same checks in the same folder; without them the goal card comes back. */
  const again = async (stopped: StartedGoal | null, title: string): Promise<void> => {
    if (!stopped) { await go('build'); return; }
    const id = await keep(), next = id ? await startAgain(client, stopped) : null;
    if (id && next) await out(id, 'build', next.run, title); else toast.error(words('It could not start.'));
  };
  if (goal) return <GoalDraftCard goal={ideaText(goal.idea)} name={goal.idea.title} draft={goal.draft.doneWhen} deliverable={goal.draft.deliverable} projectId={null} projects={goal.projects} desktop={shell.desktop} busy={starting} error={wrong}
    onAccept={(accepted) => void start(accepted)} onChat={() => { setGoal(null); void go('chat'); }} />;
  const ways: [Way | 'room', LucideIcon, string, string][] = [['chat', MessageCircle, 'Go on in a chat', 'Opening a chat…'], ['room', Users, 'Put in a room', 'Put in a room'], ['design', Palette, 'Draw it in Design', 'Drawing it…'], ['build', Briefcase, 'Hand over as development work', 'Writing the checks…']];
  const ask = words(all.length > 0 ? 'What else to do with it?' : 'What to do with it?'), came = all.length > 0 && <IdeaWent went={all} onAgain={again} />;
  if (onUnfold) return <div className="space-y-2">{came}<Button variant="link" size="xs" className="px-0 text-link max-sm:h-11" onClick={onUnfold}>{ask}</Button></div>;
  return <div className="space-y-4">{came}<div className="space-y-2" data-el="ideas.ways"><p className="text-xs font-semibold text-muted-foreground">{ask}</p>
    <div className="flex flex-wrap gap-2 max-sm:[&_button]:h-11 max-sm:[&_button]:flex-1">{ways.sort((a, b) => Number(b[0] === first) - Number(a[0] === first)).map(([way, Icon, said, doing]) => <Button key={way} data-way={way} variant={way === first && !all.some((one) => one.way === way) ? 'default' : 'outline'} disabled={!!busy} onClick={() => void go(way)}><Icon strokeWidth={1.75} />{words(busy === way ? doing : said)}</Button>)}</div></div></div>;
}

const ROW = 'flex min-h-12 w-full items-center gap-3 rounded-lg bg-muted text-left', LOOK = 'flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-accent';
type Again = (stopped: StartedGoal | null, title: string) => Promise<void>;
function Row({ one, line, open, onOpen, bad = false, children }: { one: WentTo; line: string; open: string; onOpen: () => void; bad?: boolean; children?: ReactNode }) {
  const words = useWords(), Icon = ICON[one.way];
  return <div className={ROW} data-went={one.way}><button type="button" onClick={onOpen} className={LOOK}><Icon className="size-4 shrink-0 text-link" strokeWidth={1.75} aria-hidden />
    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium max-sm:text-base">{one.title || words(SAID[one.way])}</span><span role={one.way === 'build' ? 'status' : undefined} className={cn('block break-keep text-xs max-sm:text-sm', bad ? 'text-destructive' : 'text-muted-foreground')}>{words(SAID[one.way])} · {line}</span></span>
    <span className="shrink-0 text-xs text-link max-sm:text-sm">{words(open)}</span></button>{children}</div>;
}
/** Development work tells how it goes in the same words as the chat's card, from the run's own ledger. */
function Work({ one, onAgain }: { one: WentTo; onAgain?: Again }) {
  const { client } = useDaemon(), words = useWords(), korean = useKorean(), router = useRouter(), source = useMemo(() => liveCopilotSource(client), [client]);
  const [events, setEvents] = useState<unknown[]>([]), [run, setRun] = useState<{ active: boolean; error: string | null } | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true, after = 0, wait: ReturnType<typeof setTimeout> | undefined; setEvents([]); setRun(null);
    const look = async (): Promise<void> => {
      const got = await source.events(one.ref, after); if (!live) return;
      if (got.kind === 'ok') { const { events: fresh, ...now } = got.value; after = Math.max(after, ...fresh.map((row) => Number((row as { seq?: unknown }).seq) || 0)); setEvents((old) => [...old, ...fresh]); setRun(now); if (!now.active) return; }
      else if (got.kind === 'error' && /run-not-found|\b404\b/.test(got.message)) return; // the work was cleared away; its day still stands
      wait = setTimeout(() => void look(), 3000); // wait-reason: a development run goes on for minutes; asked again only while it is still going and the page is open
    };
    void look(); return () => { live = false; clearTimeout(wait); };
  }, [source, one.ref]);
  const view = useMemo(() => copilotView(events), [events]), day = whenWords(one.at, words, korean), open = (): void => router.push(wentHref(one));
  if (!run) return <Row one={one} line={day} open="See how it goes" onOpen={open} />;
  const said = goalRunSaid(view, run), over = said.state === 'failed' || said.state === 'stopped';
  const title = said.state === 'working' ? 'At work on it' : said.state === 'made' ? 'Done' : said.title;
  const again = async (): Promise<void> => {
    const checks = checksOf(events), project = events.map((row) => (row as { type?: unknown; project?: unknown })).find((row) => row.type === 'goal')?.project; setBusy(true);
    try { await onAgain!(view.goal && typeof project === 'string' && project && checks.length ? { run: one.ref, goal: view.goal.goal, projectId: project, doneWhen: checks, deliverable: view.deliverable ?? '' } : null, one.title); } finally { setBusy(false); }
  };
  return <Row one={one} bad={said.state === 'failed'} line={[words(title), said.line && words(said.line, said.values), said.state === 'made' && day].filter(Boolean).join(over ? ' ' : ' · ')} open={said.state === 'made' ? 'Open the result' : said.state === 'asks' ? 'Go and answer' : 'See how it goes'} onOpen={open}>
    {over && onAgain && <Button variant="outline" size="sm" data-el="ideas.again" className="mr-2 shrink-0 max-sm:h-11" disabled={busy} onClick={() => void again()}><RotateCcw strokeWidth={1.75} />{words(busy ? 'Starting…' : 'Again')}</Button>}</Row>;
}
/** Two talks about one idea can carry one name: the hour tells them apart. */
const whenWords = (at: string, words: Words, korean: boolean): string => `${dayWords(at, words, korean)} ${new Date(at).toLocaleTimeString(korean ? 'ko-KR' : 'en-US', { hour: 'numeric', minute: '2-digit' })}`;
const SAID: Record<Way, string> = { chat: 'Chat', design: 'Design', build: 'Development work' };
/** Under the idea: the chat, the drawing and the work it became. */
export function IdeaWent({ went, onAgain }: { went: readonly WentTo[]; onAgain?: Again }) {
  const { setSessionId } = useDaemon(), words = useWords(), korean = useKorean(), router = useRouter();
  // Only the newest try is done again; the ones before it are history.
  const newest = went.find((one) => one.way === 'build')?.ref;
  return <section className="space-y-2" data-el="ideas.went"><h3 className="text-xs font-semibold text-muted-foreground">{words('What came out of it')}</h3>
    {went.map((one) => (one.way === 'build' ? <Work key={one.ref} one={one} onAgain={one.ref === newest ? onAgain : undefined} /> : <Row key={one.ref} one={one} line={whenWords(one.at, words, korean)} open={one.way === 'chat' ? 'Open the chat' : 'Open the canvas'} onOpen={() => { if (one.way === 'chat') setSessionId(one.ref); router.push(wentHref(one)); }} />))}</section>;
}
