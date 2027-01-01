// What one device may read of the person's work. Elanous trims here; a device never gets the raw answer of another door.
import { visiblePosters } from './visible-posters.js';
import { createHash } from 'node:crypto';
import { redactSecretText } from '../debug/secret-redaction.js';
import type { Device } from './device-list.js';
import type { WorkItem } from './wire.js';
import { guestQuestionVisible } from './guest-question.js';

export interface RawWork {
  /** A helper response is private to the device that asked. */ readonly helperLine?: string; /** The same for a screen of the room, in general words; '' = nothing to say. */ readonly roomLine?: string; /** A word for whoever waits, only on the device where it was said. */ readonly note?: string;
  readonly id: string; readonly text: string; /** What a screen may repeat of the sentence, when that is not the text. */ readonly said?: string; /** A picture as plain shapes, whole or as far as it is painted; '' = one is on its way. */ readonly picture?: string; /** Nobody can do this: what to say instead. */ readonly unable?: string; /** One sentence in two languages, shown side by side. */ readonly pair?: readonly [string, string]; /** Ten sheets of one wish, '' where none hangs yet. */ readonly posters?: readonly string[]; /** What many have written so far, and the line that closes it. */ readonly toast?: { readonly voices: readonly string[]; readonly closing: string }; readonly status: 'planning' | 'running' | 'done' | 'failed'; readonly start: number; /** When the door saw it end. */ readonly at?: number; readonly summary: string; /** Why it failed, only in words that are nobody's secret. */ readonly why?: string;
  readonly seats: readonly { readonly name: string; readonly title: string; readonly status: 'waiting' | 'running' | 'done' | 'failed'; /** What this worker made. */ readonly made?: string }[];
}
export interface RawAsk {
  /** A helper question goes only to a device allowed to decide. */ readonly decideOnly?: true;
  readonly ownerOnGuestDay?: true; readonly key: string; readonly title: string; /** The worker who asks. */ readonly name?: string; /** The name may carry words of a guest that nobody has read: only who decides sees it. */ readonly hush?: true; readonly why?: string; /** What the worker made and asks about. */ readonly draft?: string; /** The work it belongs to. */ readonly work?: string;
  /** Said by Elanous, never by the device. Anything not known to be reversible is not. */
  readonly reversible: boolean; readonly can: readonly ('yes' | 'no')[];
  /** What must still be the same when the answer comes. */ readonly as: string;
}
const PICTURES_MOST = 2; // not-policy: the one on the screen and the one before; every news carries them again
const VOICES_MOST = 16; // not-policy: what a screen can show large
export const ITEMS_MOST = 40; // not-policy: one screen's worth, twice

const line = (text: string, most: number): string => { const flat = redactSecretText(text).replace(/\s+/gu, ' ').trim(); return flat.length > most ? `${flat.slice(0, most - 1)}…` : flat; };
export const stampOf = (ask: RawAsk): string => createHash('sha256').update(JSON.stringify([ask.key, ask.title, ask.why ?? '', ask.draft ?? '', ask.reversible, ask.can, ask.as])).digest('hex').slice(0, 16);
/** On this device a question can be answered: it is reversible, and all of it may be read here. A yes to a text nobody sees is no yes. */
export const answerable = (ask: RawAsk, device: Pick<Device, 'may' | 'titles' | 'answers'>): boolean => ask.reversible && ask.can.length > 0 && device.titles && (!ask.draft || device.answers) && device.may.includes('decide');

export function whatItSees(work: readonly RawWork[], asks: readonly RawAsk[], device: Pick<Device, 'may' | 'titles' | 'answers' | 'says'> & Partial<Pick<Device, 'shared' | 'kind'>>): WorkItem[] {
  if (!device.may.includes('see')) return [];
  const pictures = new Set([...work].sort((a, b) => b.start - a.start).filter((w) => w.picture !== undefined).slice(0, device.kind === 'appletv' ? ITEMS_MOST : PICTURES_MOST).map((w) => w.id));
  const sheets = [...work].sort((a, b) => b.start - a.start).find((w) => w.posters)?.id; // one wall of ten at a time: it fills a message by itself
  const own = new Set((device.says ?? []).map(([, run]) => run)), out: WorkItem[] = [];
  for (const ask of asks) {
    if ((ask.decideOnly && !device.may.includes('decide')) || !guestQuestionVisible(ask, { shared: device.shared ?? false })) continue;
    const open = answerable(ask, device);
    out.push({ i: ask.key, name: device.titles ? line(ask.hush && !device.may.includes('decide') ? ask.title : ask.name ?? ask.title, 80) : '결정 하나', s: 'ask', ...(ask.work ? { parent: ask.work } : {}), ask: device.titles ? line(ask.title, 200) : '결정 하나가 기다립니다',
      ...(device.answers && ask.draft && (!ask.hush || (device.may.includes('decide') && !device.shared)) ? { why: line(ask.draft, 600) } : device.titles && ask.why ? { why: line(ask.why, 300) } : {}), stamp: stampOf(ask), ...(open ? { can: ask.can } : { locked: true as const }) });
  }
  for (const w of [...work].sort((a, b) => b.start - a.start)) {
    // A helper reply belongs only to the screen that made this request.
    if (w.helperLine !== undefined && !own.has(w.id)) continue;
    // A sentence said on this very device is no news to whoever stands in front of it.
    const named = device.titles || own.has(w.id), s = w.status === 'planning' ? 'wait' : w.status === 'running' ? 'run' : w.status;
    out.push({ i: w.id, name: named ? line(w.text, 80) : '일 하나', s, start: w.start, ...(w.at ? { at: w.at } : {}), ...(named ? { say: line(w.said ?? w.text, 300) } : {}), ...(w.helperLine !== undefined ? { result: { kind: 'line' as const, text: line(w.helperLine, 200) } } : device.answers && pictures.has(w.id) ? { result: { kind: 'poster' as const, text: line(w.text, 80), svg: w.picture! } } : w.unable && s === 'failed' ? { result: { kind: 'line' as const, text: line(w.unable, 200) } } : device.answers && w.id === sheets ? { result: visiblePosters(w.posters!) } : device.answers && w.toast && (w.toast.voices.length || !w.toast.closing) ? { result: { kind: 'list' as const, text: line(w.toast.closing, 200), items: w.toast.voices.slice(0, VOICES_MOST).map((v) => line(v, 60)), voices: w.toast.voices.length } } : device.answers && s === 'done' && w.pair ? { result: { kind: 'list' as const, text: line(w.pair[0], 200), items: [line(w.pair[1], 200)] } } : w.note && own.has(w.id) && (s === 'run' || s === 'wait') ? { result: { kind: 'line' as const, text: line(w.note, 200) } } : device.answers && s === 'done' && w.summary.trim() ? { result: { kind: 'line' as const, text: line(w.summary, 400) } } : {}), ...(s === 'failed' && w.why ? { why: line(w.why, 200) } : {}) });
    w.seats.forEach((seat, n) => out.push({ i: `${w.id}/${n}`, parent: w.id, name: named ? line(seat.title, 60) : `일꾼 ${n + 1}`, s: seat.status === 'waiting' ? 'wait' : seat.status === 'running' ? 'run' : seat.status, ...(named ? { who: line(seat.name, 30) } : {}), ...(device.answers && seat.status === 'done' && seat.made ? { result: { kind: 'line' as const, text: line(seat.made, 400) } } : {}) }));
  }
  return out.slice(0, ITEMS_MOST);
}
