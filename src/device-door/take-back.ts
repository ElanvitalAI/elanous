// Selection only: the runner must make the final live/finished decision atomically
// with stopping the work. A device's recorded sentences are the authority, not
// an id supplied by another screen.
import type { Device } from './device-list.js';
import type { RawWork } from './what-it-sees.js';
import type { ExecRequest } from '../exec-requests/store.js';
import { setTakenDown } from './taken-down.js';
import type { DoorSources } from './door.js';
import type { Reply } from './door-rules.js';

/** `asked`: the host is being asked about it; only he can end that. */
export type Stopped = 'stopped' | 'done' | 'gone' | 'asked';
const NOT_STOPPED: Record<Exclude<Stopped, 'stopped'>, Reply> = {
  done: { why: 'done', text: '이미 끝난 일입니다.' },
  gone: { why: 'gone', text: '지금 취소할 일이 없습니다.' },
  asked: { why: 'asked', text: '주인에게 물어보고 있는 일입니다. 옆에 있는 분께 말씀해 주세요.' },
};

export async function takeBack(device: Device, sources: DoorSources, requested?: string): Promise<Reply> {
  const selected = selectTakeBack(device, await sources.work(true), requested);
  if (selected.kind === 'finished') return NOT_STOPPED.done;
  const own = requested && device.says?.some(([, id]) => id === requested) ? requested : undefined, id = selected.kind === 'live' ? selected.id : own;
  const stopped = id ? await sources.stop?.(id) ?? 'gone' : 'gone';
  return stopped === 'stopped' ? { ok: true } : NOT_STOPPED[stopped];
}

export function hideTakenBack(root: string, id: string): void { setTakenDown(root, id, true); }

export const TAKEN_BACK = '손님이 취소했습니다';
export function wasTakenBack(item: ExecRequest | null): boolean {
  return item?.from === 'device' && item.status === 'failed' && item.summary === TAKEN_BACK;
}

export type TakeBackSelection =
  | { readonly kind: 'live'; readonly id: string }
  | { readonly kind: 'finished' }
  | { readonly kind: 'none' };

export function selectTakeBack(device: Device, work: readonly Pick<RawWork, 'id' | 'status'>[], requested?: string): TakeBackSelection {
  const owned = (device.says ?? []).map(([, id]) => id);
  if (requested !== undefined && !owned.includes(requested)) return { kind: 'none' };
  const candidates = requested === undefined ? [...owned].reverse() : [requested];
  for (const id of candidates) {
    const item = work.find(w => w.id === id);
    if (item && (item.status === 'planning' || item.status === 'running')) return { kind: 'live', id };
    if (requested !== undefined && item) return { kind: 'finished' };
  }
  return { kind: 'none' };
}

/** Only the bare word, with «no» before it: «예약 취소해 줘» and «cancel my order» are wishes. */
export function isTakeBackSentence(text: string): boolean {
  return /^(?:(?:아니야|아니요|no|いいえ|不)\s*[,，、]?\s*)?(?:취소|cancel(?:\s+(?:it|that))?|キャンセル|取消)[.!。！]?$/iu.test(text.trim());
}
