// What a chat shows of several who work together: one line for each member, replaced and never added.
// The wire carries lines of text only, so a line has fixed places: name · part · state[ · first words]. The screen reads them back
// (`readMemberLine`) and says them in its own language; a terminal prints them as they are.
const BETWEEN = ' · ';
const WAIT_SAID_EVERY_MS = 5_000; // not-policy: how often a waiting time changes on the screen
const NAME_MOST = 40, WORDS_MOST = 80, READ_MOST = 2_000; // not-policy: letters that fit one line
const STATES = ['waiting', 'working', 'done', 'no answer'] as const;
export type MemberState = typeof STATES[number];
export interface MemberLine { readonly name: string; readonly part: string; readonly state: MemberState; readonly waitedMs?: number; readonly words?: string }

/** One line of text, without our own separator in it, cut where it no longer fits. */
const plain = (text: string, most: number): string => {
  const one = [...text.replace(/\s+/g, ' ').replace(/ ?· ?/g, ', ').trim()];
  return one.length > most ? `${one.slice(0, most - 1).join('')}…` : one.join('');
};

/** How an answer begins, in words of a person: of an answer in JSON the sentence in it, and nothing while none is there. */
const beginning = (text: string): string => {
  if (!/^\s*(?:```\w*\s*)?\{/.test(text)) return text;
  const said = /"(?:answer|result|done)"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(text)?.[1] ?? '';
  return said.replace(/\\[nrt]/g, ' ').replace(/\\(.)/g, '$1');
};

/** null = not a line of a member (a chat kept by an older version). */
export function readMemberLine(line: string): MemberLine | null {
  const [name, part, said, words, ...more] = line.split(BETWEEN);
  const waited = /^waiting (\d+) s$/.exec(said ?? '');
  const state = waited ? 'waiting' : STATES.find((one) => one === said);
  if (!name || !part || !state || more.length) return null;
  return { name, part, state, ...(waited ? { waitedMs: Number(waited[1]) * 1000 } : {}), ...(words ? { words } : {}) };
}

interface Row { member: string; part: string; state: MemberState; since: number; words: string }

/** Keeps the list. `show` gets the whole list each time: once with the waiting time, once without it for a screen that can only add lines. */
export function memberList(show: (lines: string[], still: string[]) => void, clean: (text: string) => string = (text) => text) {
  const rows: Row[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const say = (): void => {
    if (over) return;
    const lines = (timed: boolean): string[] => rows.map((row) => [row.member, row.part,
      row.state === 'waiting' && timed ? `waiting ${Math.floor((Date.now() - row.since) / 1000)} s` : row.state, ...(row.words ? [row.words] : [])].join(BETWEEN));
    show(lines(true), lines(false));
  };
  const tick = (): void => {
    if (over) return;
    const waiting = rows.some((row) => row.state === 'waiting');
    if (!waiting) { if (timer) clearTimeout(timer); timer = undefined; return; }
    timer ??= setTimeout(() => { timer = undefined; say(); tick(); }, WAIT_SAID_EVERY_MS); // wait-reason: a member stands in line for a free body; its waiting time is said while it does
    timer.unref?.();
  };
  return {
    /** The run is over: nobody waits any more. */
    stop(): void { if (timer) clearTimeout(timer); timer = undefined; over = true; },
    /** A member begins a task. One that finished its last task keeps its line. */
    member(member: string, about: string) {
      const name = plain(member, NAME_MOST) || 'member', part = plain(about, WORDS_MOST) || name;
      let row = rows.find((one) => one.member === name && (one.state === 'done' || one.state === 'no answer'));
      let shown = false, text = '', told = 0;
      const set = (next: Partial<Row>): void => {
        if (!shown) {
          shown = true;
          if (row && (row.state === 'done' || row.state === 'no answer')) Object.assign(row, { part, words: '' });
          else { row = { member: name, part, state: 'working', since: Date.now(), words: '' }; rows.push(row); }
        }
        Object.assign(row!, next); say(); tick();
      };
      return {
        waiting: (): void => set({ state: 'waiting', since: Date.now() }),
        working: (): void => set({ state: 'working' }),
        /** The answer as it is written, piece by piece. Its beginning is shown twice at most: as soon as there is one, and when the line is full.
         *  Gives back the words it has just shown, not yet cut: whoever keeps them takes out a path or a key while it is whole. */
        said(piece: string): string | undefined {
          if (told === 2) return undefined;
          text += piece;
          const begins = beginning(text).trim(), full = begins.length >= WORDS_MOST || text.length >= READ_MOST;
          if (!begins || (told === 1 && !full)) { if (full) told = 2; return undefined; }
          told = full ? 2 : 1;
          const words = clean(begins);
          set({ state: 'working', words: plain(words, WORDS_MOST) });
          return words;
        },
        ended: (answered: boolean): void => set({ state: answered ? 'done' : 'no answer', words: plain(clean(beginning(text)), WORDS_MOST) }),
      };
    },
  };
}
