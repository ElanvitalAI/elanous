import type { MakeDoorRule } from './door-rules.js';

/** A wish for a person is private to the device that asked. A screen of the room that only looks hears one general line: no name, no place, no words, no number. */
export const helperLine: MakeDoorRule = (house) => {
  let told: Map<string, string> | undefined;
  return {
    looked({ work }) {
      const now = new Map(work.flatMap((w) => w.roomLine === undefined ? [] : [[w.id, w.roomLine] as const])), before = told;
      told = now;
      if (!before) return; // what was asked before this door opened is no news
      const text = [...now].find(([id, line]) => line && before.get(id) !== line)?.[1]; // the newest stands first
      if (!text) return;
      for (const d of house.here()) if (!d.may.includes('say') && !d.may.includes('decide')) house.tell(d.id, { k: 'helper', text });
    },
  };
};
