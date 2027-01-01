import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discardDesignNote, registerDesignNotesBoard, subscribeDesignNotes, type DesignNotesView } from './design-notes';
import { world } from '../../../../../src/ux-sim/sim-world/desktop/LIVE-EYES-TALK';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const until = async (seen: () => boolean) => { for (let i = 0; i < 200 && !seen(); i++) await wait(10); if (!seen()) throw Error('session did not open'); };

test('remarks use the place at speech time, can be reviewed and discarded, and never change the board', async () => {
  const root = mkdtempSync(join(tmpdir(), 'design-talk-'));
  const layers = [{ id: 'first', width: 10 }, { id: 'second', width: 20 }, { id: 'third', width: 30 }];
  let pointed: string | null = 'first';
  const saved: { id: string; frameId: string; layerId: string; text: string }[] = [];
  const unregister = registerDesignNotesBoard({
    place: () => pointed ? { frameId: 'frame', layerId: pointed } : null,
    add: async (place, text) => { const note = { id: `note-${saved.length + 1}`, ...place, text }; saved.push(note); return note; },
    remove: async (id) => { const i = saved.findIndex((note) => note.id === id); if (i < 0) throw Error('missing'); saved.splice(i, 1); },
  });
  let state: DesignNotesView | undefined;
  const unsubscribe = subscribeDesignNotes((value) => { state = value; });
  const w = world(root); const talk = await w.press();
  try {
    await until(() => talk.view().money !== null); w.service({ type: 'session.started' });
    const say = async (text: string) => { w.service({ type: 'session.input_transcript.delta', delta: text }); w.service({ type: 'session.output_transcript.delta', delta: 'Okay.' }); await wait(700); };
    await say('Button is small'); pointed = 'second'; await say('Move this label'); pointed = 'third'; await say('Blue is too dark'); await wait(800);
    expect(state?.notes.map(({ layerId, text }) => [layerId, text])).toEqual([['first', 'Button is small'], ['second', 'Move this label'], ['third', 'Blue is too dark']]);
    expect(state?.notes.length).toBe(3);
    expect(layers).toEqual([{ id: 'first', width: 10 }, { id: 'second', width: 20 }, { id: 'third', width: 30 }]);
    pointed = null; await say('Another comment'); await wait(800); expect(state?.needsPlace).toBe(true); expect(saved).toHaveLength(3);
    await say('아니 그건 빼'); await wait(800); expect(saved.map((note) => note.layerId)).toEqual(['first', 'second']);
    discardDesignNote(saved[0]!.id); await wait(0); expect(saved.map((note) => note.layerId)).toEqual(['second']);
  } finally { talk.end(); unsubscribe(); unregister(); rmSync(root, { recursive: true, force: true }); }
}, 15000);

test('design remarks and approval cards survive the same conversation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'design-talk-'));
  const saved: string[] = [];
  const unregister = registerDesignNotesBoard({ place: () => ({ frameId: 'f', layerId: 'l' }), add: async (place, text) => { saved.push(text); return { id: 'note', ...place, text }; }, remove: async () => {} });
  const w = world(root); const talk = await w.press();
  try {
    await until(() => talk.view().money !== null); w.service({ type: 'session.started' });
    w.service({ type: 'session.input_transcript.delta', delta: 'Make the button bigger' });
    await wait(1500);
    expect(saved).toEqual(['Make the button bigger']);
    w.service({ type: 'session.output_transcript.delta', delta: 'Okay.' }); await wait(700);
    w.service({ type: 'session.input_transcript.delta', delta: 'Delete the file' });
    w.service({ type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } });
    await until(() => talk.view().job?.state === 'needs-press');
    expect(talk.view().job?.sentence).toBe('Delete the file');
    w.service({ type: 'session.delegation.created', delegation: { id: 'stray', target: 'client' } });
    await wait(1600);
    expect(talk.view().job?.state).toBe('needs-press');
    expect(talk.view().job?.sentence).toBe('Delete the file');
    expect(saved).toEqual(['Make the button bigger']);
  } finally { talk.end(); unregister(); rmSync(root, { recursive: true, force: true }); }
}, 10000);

test('a failed board save is reported rather than counted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'design-talk-'));
  const unregister = registerDesignNotesBoard({ place: () => ({ frameId: 'f', layerId: 'l' }), add: async () => { throw Error('offline'); }, remove: async () => {} });
  let state: DesignNotesView | undefined; const unsubscribe = subscribeDesignNotes((value) => { state = value; });
  const w = world(root); const talk = await w.press();
  try {
    await until(() => talk.view().money !== null); w.service({ type: 'session.input_transcript.delta', delta: 'A remark' }); await wait(1500);
    expect(state?.error).toBe(true); expect(state?.notes).toEqual([]);
  } finally { talk.end(); unsubscribe(); unregister(); rmSync(root, { recursive: true, force: true }); }
}, 5000);
