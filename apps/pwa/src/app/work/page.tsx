'use client';

// DESKTOP-WORK-CANVAS · DESKTOP-ORGAN-WATCH-VIEW (대표 12-04 00:27 «엘란 군집 시연 영상처럼 … 칸반 보드처럼 일의 진척 · 하단에 결과물들이
// 아티팩트처럼 등록 · 조회») — the Work view of one organ run:
//   Board   To do · Doing · Review · Needs you · Done (the daemon's board fold · src/work-canvas/work-board.ts) — a Needs you
//           card carries its decision (DESKTOP-HITL-CARD · components/hitl/HitlCard) and is answered in place
//   Canvas  the swarm demo's organ view (public/organ-view · organ-view.js unchanged) fed the same organ-event@1 lines
//   Shelf   every artifact the run produced (the artifacts ledger) · preview · open · attach to chat · versions
// Live: one long-poll per organ (`waitMs`) wakes the page when a line lands — no polling loop. Product text is English.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { StatusDot } from '@/components/home/StatusDot';
import { debugLog } from '@/lib/debug';
import { writeSharePrefill } from '@/lib/share-prefill';
import { HitlCard } from '@/components/hitl/HitlCard';
import { CheckList } from '@/components/work/CheckList';
import { JobStageBar, jobFromWorkBoard } from '@/components/work/JobStageBar';
import { DesktopArtifactActions, useIsDesktopEmbed } from '@/components/work/DesktopArtifactActions';
import { stageApi } from '@/lib/elan-stage-client';
import { cardsOfElan, onStageLink, postStageLink, shelfIdOfRef } from '@/lib/stage-link';
import {
  KIND_LABEL, artifactFileUrl, artifactForRef, attachLine, canvasEvents, elapsedLabel, moveFocus, previewTarget, shelfKinds, statusWord, thumbUrl, workApi,
  type ArtifactView, type BoardCard, type OrganSummary, type WorkBoard,
} from '@/lib/work-canvas';
import { runEndWord } from '@/lib/work-canvas-board';
import { MadeFileFrame, MadeFileView } from '@/components/goal/MadeFileView';
import type { DaemonClient } from '@/lib/daemon-client';
import { useWords } from '@/lib/screen-words';
import { PageFrame } from '@/components/shell/PageFrame';
import { PlainError } from '@/components/shell/PlainError';
import { Button, buttonVariants } from '@/components/ui/button';
import { Box, File, FileText, Globe, Image as ImageIcon, Music, Package, Table2, Video, X, type LucideIcon } from 'lucide-react';

type View = 'board' | 'canvas';
const ICON: Record<string, LucideIcon> = { doc: FileText, page: Globe, sheet: Table2, image: ImageIcon, video: Video, audio: Music, cube: Box, package: Package, pdf: FileText, file: File };
function MadeIcon({ kind, className = 'h-4 w-4' }: { kind: string; className?: string }) {
  const Icon = ICON[kind] ?? File;
  return <Icon aria-hidden className={`inline-block shrink-0 ${className}`} />;
}

function KindBadge({ card }: { card: BoardCard }) {
  const t = useWords();
  return (
    <span title={card.kindDerived ? t('Kind derived from the unit\'s tool') : t('Kind reported by the runner')} className={`rounded border border-border px-1 text-[11px] font-medium uppercase tracking-wide ${card.kindDerived ? 'text-muted-foreground' : 'text-foreground'}`}>
      {t(KIND_LABEL[card.kind])}{card.kindDerived ? '*' : ''}
    </span>
  );
}

function OwnerChip({ card }: { card: BoardCard }) {
  const t = useWords();
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
      <span aria-hidden className="h-2 w-2 shrink-0 rounded-sm" style={{ background: card.owner.color }} />
      <span className="truncate">{card.owner.kind === 'human' ? `${t('You')} · ${card.owner.name}` : card.owner.name}</span>
    </span>
  );
}

function Card({ card, focused, linked, onOpen }: { card: BoardCard; focused: boolean; linked: boolean; onOpen: () => void }) {
  const t = useWords();
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (focused) ref.current?.focus({ preventScroll: false }); }, [focused]);
  // The stage pointed at this card's Elan: bring it into view (the ring says which).
  useEffect(() => { if (linked) ref.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [linked]);
  return (
    <button
      ref={ref}
      type="button"
      onClick={onOpen}
      data-elanous-work-card={card.id}
      data-status={card.status}
      data-linked={linked ? '' : undefined}
      className={`w-full rounded-lg border bg-card px-2.5 py-2 text-left outline-none transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-primary ${linked ? 'ring-2 ring-primary' : ''} ${card.status === 'needs-you' ? 'border-[var(--status-need,var(--destructive))]' : 'border-border'}`}
      style={{ borderLeft: `3px solid ${card.owner.color}` }}
    >
      <div className="flex items-start gap-2">
        <span className="mt-1"><StatusDot status={statusWord(card.status)} label={t(card.status)} /></span>
        <span className="min-w-0 flex-1 text-[13px] font-medium leading-snug">{card.label}</span>
        <KindBadge card={card} />
      </div>
      {card.ask && !card.decision && <p className="mt-1.5 line-clamp-2 text-xs text-[var(--status-need,var(--destructive))]">{card.ask}</p>}
      {!card.ask && card.note && card.status !== 'waiting' && <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">{card.note}</p>}
      <div className="mt-1.5 flex items-center gap-2">
        <OwnerChip card={card} />
        <span className="flex-1" />
        {card.artifacts.length > 0 && <span className="text-[11px] text-muted-foreground">{t('{count} made', { count: card.artifacts.length })}</span>}
        {card.elapsedMs !== null && <span className="tabular-nums text-[11px] text-muted-foreground">{elapsedLabel(card.elapsedMs)}</span>}
      </div>
    </button>
  );
}

function CardDetail({ card, board, artifacts, onClose, onArtifact }: { card: BoardCard; board: WorkBoard; artifacts: ArtifactView[]; onClose: () => void; onArtifact: (a: ArtifactView) => void }) {
  const t = useWords();
  return (
    <aside aria-label={t('Card detail')} data-elanous-work-detail className="flex w-80 shrink-0 flex-col overflow-hidden border-l border-border bg-card">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <StatusDot status={statusWord(card.status)} />
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{card.label}</h3>
        <button type="button" onClick={onClose} className="rounded px-1.5 text-muted-foreground hover:bg-muted" title={t('Close (Esc)')} aria-label={t('Close')}><X className="h-4 w-4" aria-hidden /></button>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto px-3 py-2 text-[13px]">
        <dl className="grid grid-cols-[max-content_1fr] gap-x-2 gap-y-1 text-xs">
          <dt className="text-muted-foreground">{t('Owner')}</dt><dd><OwnerChip card={card} /></dd>
          <dt className="text-muted-foreground">{t('Kind')}</dt><dd><KindBadge card={card} /></dd>
          <dt className="text-muted-foreground">{t('Status')}</dt><dd>{t(card.status)}</dd>
          <dt className="text-muted-foreground">{t('Elapsed')}</dt><dd className="tabular-nums">{elapsedLabel(card.elapsedMs) || '—'}</dd>
          {card.dept && <><dt className="text-muted-foreground">{t('Team')}</dt><dd>{board.depts[card.dept]?.label ?? card.dept}</dd></>}
        </dl>
        {card.ask && <p className="rounded-lg border border-[var(--status-need,var(--destructive))] px-2 py-1.5 text-xs">{card.ask}</p>}
        <section>
          <h4 className="mb-1 text-xs font-semibold">{t('Inputs')}</h4>
          {card.deps.length === 0 && card.inputs.length === 0 ? <p className="text-xs text-muted-foreground">{t('None')}</p> : (
            <ul className="space-y-1 text-xs">
              {card.deps.map((d) => <li key={`dep:${d}`}>{t('after')} <span className="font-medium">{d}</span></li>)}
              {card.inputs.map((input, i) => <li key={`in:${i}`}>{input.from && <span className="text-muted-foreground">{input.from}: </span>}{input.text}{input.artifact && <span className="text-muted-foreground"> · {input.artifact}</span>}</li>)}
            </ul>
          )}
        </section>
        <section>
          <h4 className="mb-1 text-xs font-semibold">{t('Outputs')}</h4>
          {card.artifacts.length === 0 ? <p className="text-xs text-muted-foreground">{t('None yet')}</p> : (
            <ul className="space-y-1 text-xs">
              {card.artifacts.map((ref) => {
                const a = artifactForRef(artifacts, board.organ, ref) ?? artifacts.find((x) => x.organ === board.organ && x.chain.some((c) => c.ref === ref)) ?? null;
                return <li key={ref}>{a ? <button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => onArtifact(a)}><MadeIcon kind={a.icon} /> {a.title}{a.version > 1 ? ` · v${a.version}` : ''}</button> : ref}</li>;
              })}
            </ul>
          )}
        </section>
        <section>
          <h4 className="mb-1 text-xs font-semibold">{t('Log')}</h4>
          <ol className="space-y-0.5 font-mono text-[11px] leading-relaxed">
            {card.log.map((l) => <li key={l.seq}><span className="text-muted-foreground">{l.at.slice(11, 19)} {l.type}</span> {l.text}</li>)}
          </ol>
          <a className="mt-1 inline-block text-xs text-muted-foreground underline-offset-2 hover:underline" href={`/v1/organs/${encodeURIComponent(board.organ)}/events?after=0`} target="_blank" rel="noreferrer">{t('All events (JSON)')}</a>
        </section>
      </div>
    </aside>
  );
}

function Preview({ client, a, list, onClose, onPick }: { client: Pick<DaemonClient, 'fetchResponse'>; a: ArtifactView; list: ArtifactView[]; onClose: () => void; onPick: (a: ArtifactView) => void }) {
  const t = useWords();
  const target = previewTarget(a, list);
  const [attached, setAttached] = useState(false);
  const [full, setFull] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setAttached(false); setFull(false); setFailed(false); }, [a.id]);
  // The daemon's own files come through the page's client: a bare address carries no token in the desktop app.
  const own = target?.url.startsWith('/v1/artifacts/') === true;
  const loadTarget = () => client.fetchResponse(target!.url);
  const siblings = { page: a.ref, read: async (path: string) => {
    const file = list.find((other) => other.organ === a.organ && other.ref === path && other.hasFile);
    return file ? client.fetchResponse(artifactFileUrl(file.id)) : null;
  } };
  const name = a.ref.split('/').pop() ?? a.title;
  const shownAs = target?.kind === 'html' && !/\.html?$/i.test(name) ? `${name}.html` : target?.kind === 'text' ? `${name}.txt` : name;
  const save = async (): Promise<void> => {
    setFailed(false);
    try {
      const response = await client.fetchResponse(artifactFileUrl(a.id));
      if (!response.ok) throw new Error(String(response.status));
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch { setFailed(true); }
  };
  const attach = () => {
    writeSharePrefill(attachLine(a, window.location.origin));
    setAttached(true);
    debugLog('work.artifact.attach', { kind: a.kind, version: a.version });
    window.location.assign('/app/chat/');
  };
  return (
    <aside aria-label={t('Artifact preview')} data-elanous-work-preview={a.id} className="flex w-5/12 max-w-2xl shrink-0 flex-col overflow-hidden border-l border-border bg-card">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <MadeIcon kind={a.icon} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold">{a.title}{a.version > 1 && <span className="ml-1.5 rounded bg-muted px-1 text-[11px] font-medium">v{a.version} · {t('Revised')}</span>}</h3>
          <p className="truncate text-xs text-muted-foreground">{a.owner ?? '—'} · {a.kind} · {new Date(a.at).toLocaleString()}</p>
        </div>
        <button type="button" onClick={onClose} className="rounded px-1.5 text-muted-foreground hover:bg-muted" title={t('Close (Esc)')} aria-label={t('Close')}><X className="h-4 w-4" aria-hidden /></button>
      </div>
      <div className="flex items-center gap-1.5 border-b border-border px-3 py-1.5 text-xs">
        {a.hasFile && own && target!.kind !== 'video' && target!.kind !== 'audio' ? <Button type="button" variant="outline" size="sm" onClick={() => setFull(true)} data-elanous-work-open-file>{t('Open')}</Button>
          : a.url && /^https?:/i.test(a.url) && <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href={a.url} target="_blank" rel="noreferrer">{t('Open')}</a>}
        {a.hasFile && <Button type="button" variant="outline" size="sm" onClick={() => void save()}>{t('Download')}</Button>}
        {failed && <span role="alert">{t('Could not read the file.')}</span>}
        <Button type="button" variant="outline" size="sm" onClick={attach}>{attached ? t('Attached') : t('Attach to chat')}</Button>
        <DesktopArtifactActions path={a.path} />
        <span className="flex-1" />
        {a.chain.length > 0 && (
          <span className="flex items-center gap-1 text-muted-foreground">
            {a.chain.map((c) => {
              const older = list.find((x) => x.id === c.id);
              return older
                ? <button key={c.id} type="button" className="rounded bg-muted px-1" onClick={() => onPick(older)}>v{c.version}</button>
                : <a key={c.id} className="rounded bg-muted px-1" href={artifactFileUrl(c.id)} target="_blank" rel="noreferrer" title={c.title}>v{c.version}</a>;
            })}
            <span>→ v{a.version}</span>
          </span>
        )}
      </div>
      {a.sub && <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">{a.sub}</p>}
      <div className="min-h-0 flex-1 overflow-auto bg-muted/40">
        {!target ? <p className="p-4 text-sm text-muted-foreground">{t('No preview for this kind. Use Open or Download.')}</p>
          : own && target.kind !== 'video' && target.kind !== 'audio' ? <MadeFileFrame key={a.id} name={shownAs} load={loadTarget} own={siblings} />
          : target.kind === 'image' ? <img src={target.url} alt={a.title} className="mx-auto max-h-full max-w-full object-contain" />
          : target.kind === 'video' ? <video src={target.url} controls className="h-full w-full bg-black" />
          : target.kind === 'audio' ? <div className="p-4"><audio src={target.url} controls className="w-full" /></div>
          : <iframe title={a.title} src={target.url} sandbox="allow-scripts" className="h-full w-full border-0 bg-white" />}
      </div>
      {full && target && <MadeFileView name={shownAs} load={loadTarget} own={siblings} onClose={() => setFull(false)} />}
    </aside>
  );
}

export default function WorkPage() {
  const { client } = useDaemon();
  const [organs, setOrgans] = useState<OrganSummary[] | null>(null);
  const [organ, setOrgan] = useState<string | null>(null);
  const words = useWords();
  const [board, setBoard] = useState<WorkBoard | null>(null);
  const [artifacts, setArtifacts] = useState<ArtifactView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>('board');
  const [openCard, setOpenCard] = useState<string | null>(null);
  const [preview, setPreview] = useState<ArtifactView | null>(null);
  const [kind, setKind] = useState<string>('all');
  const [focus, setFocus] = useState<[number, number] | null>(null);
  const [live, setLive] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  // DESKTOP-ELAN-STAGE ⇄ Work: the stage names the live organ, an Elan, or an artifact that just landed; this page lights it.
  const desktop = useIsDesktopEmbed();
  const [flashMs, setFlashMs] = useState<number | null>(null);
  const [lit, setLit] = useState<{ elan: string | null; ref: string | null }>({ elan: null, ref: null });
  // DESKTOP-SIDE-PANEL-WORK — the organ dissolved: the Artifacts shelf is emphasised once (for the link's flash time).
  const [shelfLit, setShelfLit] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const organRef = useRef<string | null>(null);
  organRef.current = organ;

  // The organ: ?organ= (Home «Watch»), else the latest one. ?view=canvas opens the canvas.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('view') === 'canvas') setView('canvas');
    workApi.organs(client).then((r) => {
      setOrgans(r.organs);
      setOrgan(q.get('organ') ?? r.organs[0]?.organ ?? null);
    }).catch((e) => { setOrgans([]); setError(e instanceof Error ? e.message : String(e)); });
  }, [client]);

  useEffect(() => { stageApi.policy(client).then((r) => setFlashMs(r.policy.link.flashMs)).catch(() => setFlashMs(null)); }, [client]);
  useEffect(() => onStageLink((link) => {
    if (link.kind === 'live') {
      // the same organ may run again (a new gen): re-read it from the start
      setOrgan(link.organ);
      setEpoch((e) => e + 1);
      return;
    }
    if (link.organ !== organRef.current || (link.kind === 'focus' && link.from === 'work')) return;
    if (link.kind === 'dissolved') { setShelfLit(true); return; }
    setLit(link.kind === 'focus' ? { elan: link.elan, ref: null } : { elan: null, ref: link.ref });
  }), []);
  useEffect(() => {
    if ((!lit.elan && !lit.ref) || flashMs === null) return;
    const t = setTimeout(() => setLit({ elan: null, ref: null }), flashMs);
    return () => clearTimeout(t);
  }, [lit, flashMs]);
  useEffect(() => {
    if (!shelfLit || flashMs === null) return;
    const t = setTimeout(() => setShelfLit(false), flashMs);
    return () => clearTimeout(t);
  }, [shelfLit, flashMs]);

  const refresh = useCallback(async (id: string) => {
    const [b, s] = await Promise.all([workApi.board(client, id), workApi.artifacts(client, { organ: id })]);
    setBoard(b.board);
    setArtifacts(s.artifacts);
    setError(null);
    return b.board;
  }, [client]);

  // Live: read once, then wait on the organ's events; every wake re-reads the board and the shelf.
  useEffect(() => {
    if (!organ) return;
    const ac = new AbortController();
    let after = 0;
    (async () => {
      try {
        const first = await refresh(organ);
        after = first.lastSeq;
        debugLog('work.view', { organ, cards: first.progress.total, artifacts: 'loaded' });
        while (!ac.signal.aborted) {
          setLive(true);
          const page = await workApi.waitEvents(client, organ, after, ac.signal);
          if (ac.signal.aborted) break;
          if (page.lastSeq > after) { after = page.lastSeq; await refresh(organ); }
          if (page.done && page.events.length === 0) { setLive(false); break; }
        }
      } catch (e) {
        if (!ac.signal.aborted) { setLive(false); setError(e instanceof Error ? e.message : String(e)); }
      }
    })();
    return () => ac.abort();
  }, [organ, client, refresh, epoch]);

  const columns = board?.columns ?? [];
  const card = useMemo(() => columns.flatMap((c) => c.cards).find((c) => c.id === openCard) ?? null, [columns, openCard]);
  const shown = useMemo(() => (kind === 'all' ? artifacts : artifacts.filter((a) => a.kind === kind)), [artifacts, kind]);
  const litCards = useMemo(() => new Set(cardsOfElan(columns.flatMap((c) => c.cards), lit.elan)), [columns, lit.elan]);
  const litShelf = organ ? shelfIdOfRef(artifacts, organ, lit.ref) : null;
  const pointAt = (c: BoardCard) => { if (organ && c.owner.kind === 'elan') postStageLink({ kind: 'focus', organ, elan: c.owner.id, node: c.node, from: 'work' }, { desktop }); };

  // Canvas: hand the organ's lines to organ-view.js (artifact files from the daemon) and show the end state.
  const feedCanvas = useCallback(async (play: boolean) => {
    const w = frame.current?.contentWindow as (Window & { ORGAN?: { load(j: unknown): void; seek(ms: number): void; duration(): number; play(): void } }) | null;
    if (!w?.ORGAN || !organ) return;
    const { events } = await workApi.events(client, organ);
    w.ORGAN.load({ events: canvasEvents(events, artifacts, window.location.origin) });
    if (play) { w.ORGAN.seek(0); w.ORGAN.play(); } else w.ORGAN.seek(w.ORGAN.duration());
  }, [client, organ, artifacts]);
  useEffect(() => { if (view === 'canvas') void feedCanvas(false); }, [view, board?.lastSeq, feedCanvas]);

  // Keyboard: b board · c canvas · h/j/k/l or arrows move · Enter open · Esc close · [ ] newer/older artifact.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'b') { setView('board'); return; }
      if (e.key === 'c') { setView('canvas'); return; }
      if (e.key === 'Escape') { if (preview) setPreview(null); else setOpenCard(null); return; }
      if (preview && (e.key === '[' || e.key === ']')) {
        const i = shown.findIndex((a) => a.id === preview.id);
        const next = shown[i + (e.key === ']' ? -1 : 1)];
        if (next) setPreview(next);
        return;
      }
      if (view !== 'board') return;
      if (['h', 'j', 'k', 'l', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        const counts = columns.map((c) => c.cards.length);
        const start: [number, number] = focus ?? [Math.max(0, counts.findIndex((n) => n > 0)), -1];
        setFocus(moveFocus(counts, start, e.key));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, columns, focus, preview, shown]);

  if (organs === null) return <main className="p-6 text-sm text-muted-foreground">{words('Loading…')}</main>;
  if (!organ) {
    return (
      <main>
        <PageFrame title={words('Work')} lead={error ? undefined : words('No Elan team has worked here yet. When an organ runs, its board and everything it makes show up here.')}>
          {error && <PlainError raw={error}>{words('Could not read the work. Check that Elanous is running, then open this page again.')}</PlainError>}
        </PageFrame>
      </main>
    );
  }

  const pct = board && board.progress.total ? Math.round((board.progress.done / board.progress.total) * 100) : 0;
  return (
    <main data-elanous-work className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-2">
        <select aria-label={words('Team')} value={organ} onChange={(e) => { setOrgan(e.target.value); setOpenCard(null); setPreview(null); }} className="h-8 max-w-56 truncate rounded-lg border border-input bg-card px-2 text-[13px]">
          {(organs.length ? organs : [{ organ, title: organ } as OrganSummary]).map((o) => <option key={o.organ} value={o.organ}>{o.title ?? o.organ}</option>)}
        </select>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold">{board?.title ?? organ}</h1>
          {board?.goal && <p className="truncate text-xs text-muted-foreground">{board.goal}</p>}
        </div>
        {board?.captain && <span className="hidden text-xs text-muted-foreground md:inline">{words('Captain')} · {board.captain}</span>}
        <span className="flex items-center gap-2 text-xs text-muted-foreground" title={words('{done} of {total} done', { done: board?.progress.done ?? 0, total: board?.progress.total ?? 0 })}>
          <span className="h-1.5 w-24 overflow-hidden rounded-full bg-muted"><span className="block h-full bg-primary" style={{ width: `${pct}%` }} /></span>
          <span className="tabular-nums">{board?.progress.done ?? 0}/{board?.progress.total ?? 0}</span>
        </span>
        <span className="flex items-center gap-1 text-xs text-muted-foreground"><StatusDot status={runEndWord(live, board).dot} />{words(runEndWord(live, board).word)}</span>
        <div role="tablist" aria-label={words('View')} className="flex rounded-md bg-muted p-0.5 text-xs">
          {(['board', 'canvas'] as const).map((v) => (
            <button key={v} role="tab" aria-selected={view === v} type="button" onClick={() => setView(v)} title={`${v === 'board' ? words('Board') : words('Canvas')} (${v[0]})`} className={`rounded px-2.5 py-0.5 ${view === v ? 'bg-card font-medium shadow-sm' : 'text-muted-foreground'}`}>{v === 'board' ? words('Board') : words('Canvas')}</button>
          ))}
        </div>
      </header>
      {error && <PlainError raw={error} className="border-b border-border px-4 py-1 text-xs">{words('Could not read the work. Check that Elanous is running, then open this page again.')}</PlainError>}
      {board && board.columns.some((col) => col.cards.length > 0) && <JobStageBar job={jobFromWorkBoard(board)} compact />}

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-hidden">
          {view === 'board' ? (
            // Narrow (the desktop's right panel · a phone): the columns stack and the board scrolls. Five side-by-side
            // columns only once the board itself is wide enough for all five, so cards never overlap a neighbour column.
            // Stacked, an open «Needs you» leads the board, so the person's ask is in view without scrolling.
            <div className="@container h-full min-h-0">
            <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3 @min-[1080px]:grid @min-[1080px]:grid-cols-5 @min-[1080px]:grid-rows-[minmax(0,1fr)] @min-[1080px]:overflow-y-hidden" data-elanous-work-board>
              {columns.map((col, ci) => (
                <section key={col.id} aria-label={words(col.label)} data-elanous-work-column={col.id} className={`flex min-w-0 shrink-0 flex-col rounded-lg bg-muted/50 @min-[1080px]:order-none @min-[1080px]:min-h-0 @min-[1080px]:shrink ${col.id === 'needs' && col.total > 0 ? 'order-first' : ''}`}>
                  <h2 className={`flex items-center gap-2 px-2.5 py-2 text-xs font-semibold ${col.id === 'needs' && col.total > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`}>
                    {words(col.label)}<span className={`rounded px-1.5 tabular-nums ${col.id === 'needs' && col.total > 0 ? 'bg-amber-500 text-black' : 'bg-card'}`}>{col.total}</span>
                  </h2>
                  <div className="space-y-2 px-2 pb-2 @min-[1080px]:min-h-0 @min-[1080px]:flex-1 @min-[1080px]:overflow-y-auto">
                    {/* COPILOT-ABSORB ③ — the Review column leads with the organ's checks (the shared CheckList · same items as the stage). */}
                    {col.id === 'review' && board && <CheckList items={board.checks} surface="work" />}
                    {col.cards.map((c, ri) => (
                      <div key={c.id} className="space-y-1.5">
                        <Card card={c} focused={focus?.[0] === ci && focus?.[1] === ri} linked={litCards.has(c.id)} onOpen={() => { setOpenCard(c.id); setPreview(null); pointAt(c); }} />
                        {/* DESKTOP-HITL-CARD — the unit's open decision, answerable right here (same id as the tile, the badge, the notifications). */}
                        {c.decision && (
                          <HitlCard id={c.decision.id} question={c.ask ?? c.label} options={c.decision.options} defaultKey={c.decision.default} dueAt={c.decision.dueAt}
                            tier={c.decision.tier} surface="work" onAnswered={() => { if (organ) void refresh(organ); }} />
                        )}
                      </div>
                    ))}
                    {col.cards.length === 0 && !(col.id === 'review' && board?.checks.length) && <p className="px-1 py-2 text-xs text-muted-foreground/70">{words('Nothing here')}</p>}
                  </div>
                </section>
              ))}
            </div>
            </div>
          ) : (
            <div className="relative h-full">
              <iframe ref={frame} title={words('Canvas')} src="/app/organ-view/index.html?embed=1&clean=1" onLoad={() => void feedCanvas(false)} className="h-full w-full border-0" data-elanous-work-canvas />
              <button type="button" onClick={() => void feedCanvas(true)} className="absolute bottom-3 right-3 rounded-md border border-border bg-card px-2.5 py-1 text-xs shadow-sm hover:bg-muted">{words('Replay')}</button>
            </div>
          )}
        </div>
        {preview ? <Preview client={client} a={preview} list={artifacts} onClose={() => setPreview(null)} onPick={setPreview} />
          : card && board ? <CardDetail card={card} board={board} artifacts={artifacts} onClose={() => setOpenCard(null)} onArtifact={setPreview} /> : null}
      </div>

      <footer aria-label={words('What was made')} data-elanous-work-shelf data-linked={shelfLit ? '' : undefined} className={`border-t border-border bg-card ${shelfLit ? 'ring-2 ring-inset ring-primary' : ''}`}>
        <div className="flex items-center gap-2 px-4 pt-2 text-xs">
          <h2 className="font-semibold">{words('What was made')}</h2>
          <span className="tabular-nums text-muted-foreground">{artifacts.length}</span>
          <span className="flex-1" />
          {['all', ...shelfKinds(artifacts)].map((k) => (
            <button key={k} type="button" onClick={() => setKind(k)} className={`rounded-full border px-2 py-0.5 ${kind === k ? 'border-foreground/40 bg-muted font-medium' : 'border-border text-muted-foreground'}`}>{k === 'all' ? words('All') : words(k)}</button>
          ))}
        </div>
        <ul className="flex gap-2 overflow-x-auto px-4 py-2">
          {shown.length === 0 && <li className="py-3 text-xs text-muted-foreground">{words('Nothing made yet.')}</li>}
          {shown.map((a) => {
            const thumb = thumbUrl(a, artifacts);
            return (
              <li key={a.id}>
                <button type="button" onClick={() => { setPreview(a); setOpenCard(null); }} data-elanous-work-artifact={a.id} data-linked={litShelf === a.id ? '' : undefined} ref={litShelf === a.id ? (el) => el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) : undefined} className={`flex w-40 flex-col overflow-hidden rounded-lg border bg-background text-left hover:border-foreground/30 ${litShelf === a.id ? 'ring-2 ring-primary' : ''} ${preview?.id === a.id ? 'border-primary' : 'border-border'}`}>
                  <span className="relative flex h-20 items-center justify-center overflow-hidden bg-muted">
                    {thumb ? <img src={thumb} alt="" className="h-full w-full object-cover" loading="lazy" /> : <MadeIcon kind={a.icon} className="h-6 w-6 text-muted-foreground" />}
                    {a.version > 1 && <span className="absolute right-1 top-1 rounded bg-card/90 px-1 text-[11px] font-medium">v{a.version}</span>}
                    {a.color && <span aria-hidden className="absolute bottom-0 left-0 h-0.5 w-full" style={{ background: a.color }} />}
                  </span>
                  <span className="truncate px-2 pt-1 text-xs font-medium">{a.title}</span>
                  <span className="truncate px-2 pb-1.5 text-[11px] text-muted-foreground">{a.owner ?? '—'} · {new Date(a.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </footer>
    </main>
  );
}
