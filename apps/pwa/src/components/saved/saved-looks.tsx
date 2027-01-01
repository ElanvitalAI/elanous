'use client';

// SAVED-THINGS — small shared pieces of 갈무리: the kind word, the day, the picture, the tag.
import { useEffect, useState, type ReactNode } from 'react';
import { FileText, AudioLines, Image as Picture, Lightbulb, PenLine, Play, StickyNote, type LucideIcon } from 'lucide-react';
import { savedKey, savedUrl, type SavedConfig, type SavedThing } from '@/lib/saved-client';
import { useWords, type Words } from '@/lib/screen-words';
import { cn } from '@/lib/utils';

export const KIND_WORDS: Record<string, string> = { page: 'Article', video: 'YouTube', x: 'X post', note: 'Memo', picture: 'Photo', sketch: 'Sketch', sound: 'Voice', idea: 'Idea' };
/** Every kind, in the order of the page. */
export const KINDS = ['page', 'video', 'x', 'note', 'picture', 'sketch', 'sound', 'idea'] as const;
const KIND_ICON: Record<string, LucideIcon> = { page: FileText, video: Play, x: FileText, note: StickyNote, picture: Picture, sketch: PenLine, sound: AudioLines, idea: Lightbulb };

export function dayWords(at: string, words: Words, korean: boolean, now = new Date()): string {
  const day = new Date(at), start = (one: Date): number => new Date(one.getFullYear(), one.getMonth(), one.getDate()).getTime();
  const ago = Math.round((start(now) - start(day)) / 86_400_000), language = korean ? 'ko-KR' : 'en-US';
  if (ago <= 0) return words('Today');
  if (ago === 1) return words('Yesterday');
  if (ago < 7) return day.toLocaleDateString(language, { weekday: 'long' });
  return day.toLocaleDateString(language, { ...(day.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }), month: 'long', day: 'numeric' });
}
export function sizeWords(bytes: number): string {
  const kb = bytes / 1024, mb = kb / 1024, gb = mb / 1024;
  return mb < 1 ? `${Math.max(1, Math.round(kb))} KB` : gb < 1 ? `${mb.toFixed(mb < 10 ? 1 : 0)} MB` : `${gb.toFixed(1)} GB`;
}
export const titleOf = (one: SavedThing, words: Words): string => one.title || words(one.kind === 'sound' ? 'Voice memo' : one.kind === 'sketch' ? 'Untitled sketch' : 'Untitled picture');
/** Who or where it is from, and how long. */
export function fromWords(one: SavedThing, words: Words): string {
  const length = one.length ? words('{m} min {s} s', { m: Math.floor(one.length / 60), s: one.length % 60 }) : '';
  return [one.kind === 'video' || one.kind === 'x' ? one.who ?? one.site : one.site, length, one.kind === 'picture' || one.kind === 'sketch' ? sizeWords(one.bytes) : ''].filter(Boolean).join(' · ');
}

/** A memo whose title is only the beginning of its words: the words are the card, and are not said twice. */
export const bare = (one: SavedThing): boolean => (one.kind === 'note' || one.kind === 'idea') && !one.picture && !!one.title && (!one.start || one.start.startsWith(one.title));
/** What the person picked on a page or wrote to it says more on its card than where it is from. */
export function ownWords(one: Pick<SavedThing, 'kind' | 'note'>): string {
  if (one.kind === 'note' || one.kind === 'idea') return '';
  const line = one.note.split('\n').find((row) => row.replace(/^[>\s]+/, '').trim()) ?? '', said = line.replace(/^[>\s]+/, '').trim();
  return line.startsWith('>') ? `“${said}”` : said;
}

/** The picture is asked for with the person's key, so it is fetched, not linked. */
export function SavedPicture({ config, thing, className, whole = false }: { config: SavedConfig; thing: Pick<SavedThing, 'id' | 'kind' | 'picture'>; className?: string; whole?: boolean }) {
  const [src, setSrc] = useState<string | null>(null);
  const [near, setNear] = useState<HTMLDivElement | null>(null);
  const { baseUrl, token } = config;
  useEffect(() => {
    if (!near || !thing.picture) return;
    let live = true, made = '';
    const load = (): void => {
      void fetch(savedUrl({ baseUrl, token }, `/picture?id=${thing.id}`), { headers: savedKey({ baseUrl, token }) })
        .then((answer) => (answer.ok ? answer.blob() : null))
        .then((blob) => { if (blob && live) { made = URL.createObjectURL(blob); setSrc(made); } }).catch(() => undefined);
    };
    const seen = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => { if (entries.some((one) => one.isIntersecting)) { seen?.disconnect(); load(); } }, { rootMargin: '300px' });
    if (seen) seen.observe(near); else load();
    return () => { live = false; seen?.disconnect(); if (made) URL.revokeObjectURL(made); };
  }, [near, thing.id, thing.picture, baseUrl, token]);
  const Icon = KIND_ICON[thing.kind] ?? FileText;
  return <div ref={setNear} className={cn('relative overflow-hidden rounded-md bg-muted', className)}>
    {src ? <img src={src} alt="" className={cn('h-full w-full', whole ? 'object-contain' : 'object-cover')} /> : thing.picture ? null
      : <span className="absolute inset-0 flex items-center justify-center text-muted-foreground"><Icon className="size-5" strokeWidth={1.75} aria-hidden /></span>}
    {thing.kind === 'video' && src && !whole && <span className="absolute inset-0 flex items-center justify-center" aria-hidden><span className="flex size-8 items-center justify-center rounded-full bg-background/90 text-foreground"><Play className="size-4" strokeWidth={1.75} /></span></span>}
  </div>;
}
/** The sound of a memo. It is asked for with the person's key, so it is fetched, not linked. */
export function SavedSound({ config: { baseUrl, token }, id }: { config: SavedConfig; id: string }) {
  const words = useWords(), [src, setSrc] = useState(''), [gone, setGone] = useState(false);
  useEffect(() => {
    let live = true, made = '';
    void fetch(savedUrl({ baseUrl, token }, `/sound?id=${id}`), { headers: savedKey({ baseUrl, token }) }).then((answer) => (answer.ok ? answer.blob() : null))
      .then((blob) => { if (!live) return; if (!blob) { setGone(true); return; } made = URL.createObjectURL(blob); setSrc(made); }).catch(() => { if (live) setGone(true); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [id, baseUrl, token]);
  if (gone) return <p className="text-sm text-muted-foreground">{words('The sound could not be opened.')}</p>;
  return <audio data-el="saved.sound" controls preload="metadata" src={src || undefined} aria-label={words('Voice memo')} className="h-11 w-full" />;
}
export const Tag = ({ children }: { children: ReactNode }) => <span className="max-w-24 truncate rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{children}</span>;
