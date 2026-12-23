import { parse } from 'yaml';

export interface Act { id: string; title: string; minutes: number; line: string; live: string; backup: string }
export interface Talk { title: string; minutes: number; acts: readonly Act[] }
export interface StageView { act: number; of: number; title: string; actLeftSec: number; talkLeftSec: number; next: string; show: 'LIVE' | 'BACKUP'; source: string; atEnd: boolean }

export function parseTalk(yaml: string): { ok: true; talk: Talk } | { ok: false; why: string } {
  try {
    const data = parse(yaml);
    const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
    const minutes = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
    if (!data || !text(data.title) || !minutes(data.minutes) || !Array.isArray(data.acts) || !data.acts.length)
      return { ok: false, why: 'Talk needs a title, positive minutes and at least one act' };
    const ids = new Set<string>();
    for (const [i, act] of data.acts.entries()) {
      if (!act || !text(act.id) || !text(act.title) || !minutes(act.minutes) || !text(act.line) || !text(act.live) || !text(act.backup))
        return { ok: false, why: `Act ${i + 1} needs an id, title, positive minutes, line, live and backup` };
      if (ids.has(act.id)) return { ok: false, why: `Duplicate act id: ${act.id}` };
      ids.add(act.id);
    }
    return { ok: true, talk: data as Talk };
  } catch (e) { return { ok: false, why: `Invalid talk: ${e instanceof Error ? e.message : String(e)}` }; }
}

export function createStage(talk: Talk, now: () => number) {
  if (!talk.acts.length) throw new Error('Talk has no acts');
  const started = now();
  let actStarted = started, index = 0, backup = false, lastAdvance = -Infinity;
  let end = false;
  return {
    advance(_source: 'keyboard' | 'watch') {
      const time = now();
      if (time - lastAdvance < 700 && time >= lastAdvance) return;
      lastAdvance = time;
      if (index === talk.acts.length - 1) { end = true; return; }
      index++; actStarted = time; backup = false; end = false;
    },
    back() { if (index > 0) { index--; actStarted = now(); backup = false; } end = false; },
    toggle() { backup = !backup; },
    view(): StageView {
      const time = now(), act = talk.acts[index]!;
      return { act: index + 1, of: talk.acts.length, title: act.title,
        actLeftSec: Math.ceil(act.minutes * 60 - (time - actStarted) / 1000),
        talkLeftSec: Math.ceil(talk.minutes * 60 - (time - started) / 1000),
        next: act.line, show: backup ? 'BACKUP' : 'LIVE', source: backup ? act.backup : act.live, atEnd: end };
    },
  };
}
