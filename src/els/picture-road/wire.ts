/**
 * TERMINAL-PICTURE-ROAD — a pasted picture travels inside the terminal's own stream to the els on the other computer.
 *
 * S: the Elanous app on a laptop, a terminal, `ssh hq`, `els`, an agent at HQ. ⌘V holds a picture on the laptop.
 * C: a path on the laptop is a dead one at HQ, and the agent there reads the clipboard of HQ.
 * Q: how does the picture get there without a new connection, port, key or permission — and without a byte typed into a shell?
 * A: els says at the end of everything it draws «I take pictures» (`here`). The app sends only while that is the very last thing the
 *    terminal showed: a shell that came back wrote something after it. Then it asks, and sends the first byte of the picture after
 *    els answered. els alone names and writes the file and hands its path to the pane in front, as if the person had pasted it.
 *
 * els → app: OSC 7717, which other terminals ignore. app → els: one frame between two characters nobody types; no escape and no
 * line end in it, so a frame that would reach a shell runs nothing. Every frame carries the number els drew for this view: a text
 * copied from somewhere cannot act as one. els never asks for the clipboard: only a press of ⌘V in the app starts anything.
 *
 * This file is shared with the page: no imports.
 */

/** Of the els side: `here` offer · `ready` answer to `ask` · `got` bytes so far · `done` · `no` with a reason. */
export type RoadWord = 'here' | 'ready' | 'got' | 'done' | 'no';
/** Why not. `left` = els is closing: the app stops and says `drop`, so that nothing on its way reaches the shell behind. */
export type RoadNo = 'too-large' | 'not-a-picture' | 'busy' | 'moved' | 'not-saved' | 'broken' | 'left';
/** Of the app side. `part` = its number and base64. */
export type RoadVerb = 'ask' | 'part' | 'drop';

const OSC = '\u001b]7717;';
const BEL = '\u0007';
/** Two private-use characters: a frame's beginning and end. */
export const FRAME_BEGIN = '\u{10E1A0}';
export const FRAME_END = '\u{10E1A1}';
/** One frame holds this much of the picture (a multiple of 3, so base64 joins without padding between frames). */
export const ROAD_PART_BYTES = 12 * 1024; // not-policy: frame size of this protocol, the same on both sides
/** Longer than any frame: what is held beyond it is no frame. */
export const ROAD_FRAME_MAX = 32 * 1024; // not-policy: frame limit of this protocol, above one part in base64

export const say = (id: string, word: RoadWord, ...rest: readonly (string | number)[]): string => `${OSC}${[word, id, ...rest].join(';')}${BEL}`;
export const frame = (id: string, verb: RoadVerb, transfer: number, ...rest: readonly (string | number)[]): string =>
  `${FRAME_BEGIN}${[id, verb, transfer, ...rest].join(';')}${FRAME_END}`;

export interface RoadSaid { readonly word: RoadWord; readonly id: string; readonly rest: readonly string[] }

// eslint-disable-next-line no-control-regex
const SAID = /\u001b\]7717;(here|ready|got|done|no);([0-9a-f]{16})((?:;[\w.\-]{0,64}){0,4})\u0007/g;

/** Reads what els says out of a terminal's output, in whatever pieces it comes. `offer` is the els that takes pictures right now:
 *  its offer is the last thing that was written. */
export function createRoadReader(heard: (said: RoadSaid) => void): { readonly seen: (output: string) => void; readonly offer: () => string | null; readonly forget: () => void } {
  let open = '';                                                   // the beginning of a word whose end has not come yet
  let offer: string | null = null;
  return {
    offer: () => offer,
    forget() { open = ''; offer = null; },
    seen(output) {
      if (!output) return;
      offer = null;
      const text = open + output;
      open = '';
      let end = 0;
      if (text.includes(OSC)) for (const match of text.matchAll(SAID)) {
        end = match.index + match[0].length;
        const said: RoadSaid = { word: match[1] as RoadWord, id: match[2]!, rest: match[3] ? match[3].slice(1).split(';') : [] };
        if (said.word === 'here') { if (end === text.length) offer = said.id; } else heard(said);
      }
      const last = text.lastIndexOf('\u001b');
      if (last < end || text.length - last > 400) return;
      const tail = text.slice(last);
      if (OSC.startsWith(tail.slice(0, OSC.length)) && !tail.includes(BEL)) open = tail;
    },
  };
}
