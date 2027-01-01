// EAR-SAYS-WHEN-IT-HEARD-NOTHING — a press of «hold to talk» that is too short drops only its own words. Real startTalk; the service, the
// microphone and the clock of the voice are made up (LIVE-EYES-TALK).
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK.js';

const settle = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });
const until = async (what: string, seen: () => boolean): Promise<void> => {
  const end = Date.now() + 8000;
  while (!seen()) { if (Date.now() > end) throw new Error(`expected ${what}`); await settle(10); }
};
const TOO_SHORT = 'Hold the button longer before speaking. Nothing was sent.';
const folders: string[] = [];

test('the picture fixture stays until both talks end and preserves the original window', async () => {
  const original = globalThis.window;
  const a = mkdtempSync(join(tmpdir(), 'picture-a-'));
  const b = mkdtempSync(join(tmpdir(), 'picture-b-'));
  const first = await world(a).press();
  const second = await world(b).press();
  try {
    const during = globalThis.window;
    expect(during).toBeDefined();
    first.end();
    first.end();
    expect(globalThis.window).toBe(during);
    second.end();
    expect(globalThis.window).toBe(original);
  } finally {
    first.end();
    second.end();
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

async function holding() {
  const root = mkdtempSync(join(tmpdir(), 'short-press-')); folders.push(root);
  const w = world(root), talk = await w.press();
  await until('the session to open', () => talk.view().money !== null);
  w.service({ type: 'session.started' });
  talk.setTalkMode('hold');
  let at = 0; // the service's own time of what was spoken
  const say = (delta: string): void => { at += 3000; w.service({ type: 'session.input_transcript.delta', delta, start_ms: at, end_ms: at + 100 }); };
  const signal = (id: string): void => { w.service({ type: 'session.delegation.created', delegation: { id } }); };
  const press = (ms: number, during: () => void = () => {}): void => { talk.holdToTalk(true); during(); w.advanceVoice(ms); talk.holdToTalk(false); };
  const told = (): string[] => w.fromPage.map((event) => String(event.content ?? ''));
  const done = (): void => { talk.end(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); };
  return { w, talk, say, signal, press, told, done };
}

test('a running job outlives a press of 0.2 seconds: its card stays, and its answer arrives and is said', async () => {
  const { w, talk, say, signal, press, told, done } = await holding();
  press(500, () => { say('read the small print'); signal('d1'); });
  await until('the job to run', () => talk.view().job?.state === 'working' && w.asked.length === 1);
  w.advanceVoice(1000); // the first press is over, its late words too
  press(200, () => { say('and then'); signal('d2'); });
  expect(told()).toContain(TOO_SHORT);
  expect(talk.view().job).toEqual({ sentence: 'read the small print', state: 'working' });
  await settle(800); // wait-reason: the signal of the short press would have put its words on a card by now
  expect(talk.view().job?.sentence).toBe('read the small print');
  w.finish('Made in Portugal.');
  await until('the answer to reach the card', () => talk.view().results.length === 1);
  expect(talk.view().result).toBe('Made in Portugal.');
  expect(talk.view().job).toBeNull();
  await until('the answer to be said', () => told().some((line) => line.includes('Made in Portugal.')));
  expect(w.asked.map((one) => one.sentence)).toEqual(['read the small print']);
  expect(w.rawAsked).toEqual(['Read only the visible text needed to answer: read the small print. Return only JSON, either {"readable":true,"words":"the exact visible words"} or {"readable":false}. Never guess.']);
  done();
}, 20_000);

test('a waiting job stays too: one that starts by itself starts with its own words, one that needs a press goes on waiting', async () => {
  const { w, talk, say, signal, press, done } = await holding();
  press(500, () => { say('read the label'); signal('d1'); });
  await until('the sentence to stand on the card', () => talk.view().job?.state === 'heard');
  w.advanceVoice(1000);
  press(200, () => say('no the other'));
  expect(talk.view().job?.state).toBe('heard');
  await until('the job to start', () => w.asked.length === 1);
  expect(w.asked[0]!.sentence).toBe('read the label');
  w.finish('Cotton.');
  await until('the first answer', () => talk.view().results.length === 1);

  press(500, () => { say('delete this table'); signal('d2'); });
  await until('deleting to wait for a press', () => talk.view().job?.state === 'needs-press');
  w.advanceVoice(1000);
  press(200, () => say('hm well'));
  expect(talk.view().job).toEqual({ sentence: 'delete this table', state: 'needs-press' });
  expect(w.asked).toHaveLength(1);
  done();
}, 20_000);

test('a card that is due while a short press is down starts after it, once', async () => {
  const { w, talk, say, signal, press, done } = await holding();
  press(500, () => { say('read the label'); signal('d1'); });
  await until('the sentence to stand on the card', () => talk.view().job?.state === 'heard');
  w.advanceVoice(1000);
  const due = talk.view().job!.startsAt!;
  await until('almost the end of the two seconds', () => w.voiceNow() >= due + 1000 - 100); // the voice clock ran a second ahead since the card was shown
  talk.holdToTalk(true);
  await settle(200); // wait-reason: the two seconds of the card end while the button is down
  expect(w.asked).toHaveLength(0);
  talk.holdToTalk(false);
  await until('the job to start after the press', () => w.asked.length === 1);
  await settle(500); // wait-reason: a second start would follow at once
  expect(w.asked.map((one) => one.sentence)).toEqual(['read the label']);
  done();
}, 20_000);

test('a short press sends nothing: not its late words, and not an older question for its late signal', async () => {
  const { w, talk, say, signal, press, done } = await holding();
  press(500, () => say('how much is this bag?')); // answered aloud, no work
  w.advanceVoice(1000);
  press(200);
  say('the blue'); signal('d1');
  await settle(800); // wait-reason: the signal would have put a sentence on a card by now
  expect(talk.view().job).toBeNull();
  w.advanceVoice(1000);
  press(500, () => { say('read the label'); signal('d2'); });
  await until('the next real press to count', () => w.asked.length === 1);
  expect(w.asked[0]!.sentence).toBe('read the label');
  done();
}, 20_000);

test('«stop» in a short press still ends the running work', async () => {
  const { w, talk, say, signal, press, done } = await holding();
  press(500, () => { say('read the small print'); signal('d1'); });
  await until('the job to run', () => talk.view().job?.state === 'working' && w.asked.length === 1);
  w.advanceVoice(1000);
  press(200, () => say('stop'));
  expect(talk.view().job).toBeNull();
  await until('the hand to be stopped', () => w.handStops() === 1);
  w.finish('too late');
  await settle(100); // wait-reason: the answer of stopped work would be on the card by now
  expect(talk.view().results).toHaveLength(0);
  done();
}, 20_000);
