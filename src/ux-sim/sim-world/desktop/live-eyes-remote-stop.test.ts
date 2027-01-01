import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK.js';

test('ending the computer talk twice stops its hand exactly once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-eyes-local-stop-'));
  const computer = world(root);
  const talk = await computer.press();
  try {
    // source: #64201 — allow the fake service to open before ending the talk.
    const deadline = Date.now() + 5000;
    while (talk.view().money === null) {
      if (Date.now() >= deadline) throw new Error('computer talk did not open');
      await Bun.sleep(10); // wait-reason: allow the fake service to open
    }
    talk.end();
    talk.end();
    // Wait for the hand request issued by the real stop endpoint to settle.
    await Bun.sleep(0);
    expect(computer.handStops()).toBe(1);
    expect(computer.micStopped()).toBe(1);
    expect(talk.view().phase).toBe('ended');
  } finally {
    talk.end();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed end request still asks to stop the hand', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-eyes-failed-stop-'));
  const computer = world(root);
  const talk = await computer.press();
  try {
    // source: #64201 — allow the fake service to open before ending the talk.
    const deadline = Date.now() + 5000;
    while (talk.view().money === null) {
      if (Date.now() >= deadline) throw new Error('computer talk did not open');
      await Bun.sleep(10); // wait-reason: allow the fake service to open
    }
    const original = computer.client.fetchJson;
    computer.client.fetchJson = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (init?.body && JSON.parse(String(init.body)).do === 'stop') throw new Error('offline');
      return original<T>(path, init);
    };
    talk.end();
    // Wait for the failed request and the fallback hand request to settle.
    await Bun.sleep(0);
    expect(computer.handStops()).toBe(1);
    expect(computer.micStopped()).toBe(1);
  } finally {
    talk.end();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an authorized remote end stops the computer hand exactly once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-eyes-remote-stop-'));
  const computer = world(root);
  const talk = await computer.press();
  try {
    const deadline = Date.now() + 5000;
    while (talk.view().money === null) {
      if (Date.now() >= deadline) throw new Error('computer talk did not open');
      await Bun.sleep(10);
    }
    const start = computer.replies.map((text) => JSON.parse(text)).find((reply) => reply.ok === true && typeof reply.id === 'string');
    expect(start).toBeDefined();
    const requestStop = (id: string) => computer.client.fetchJson('', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'stop', id }) });
    await requestStop('another-session');
    expect(computer.handStops()).toBe(0);
    const stop = () => requestStop(start.id);
    await Promise.all([stop(), stop()]);
    await stop();
    expect(computer.handStops()).toBe(1);
  } finally {
    talk.end();
    rmSync(root, { recursive: true, force: true });
  }
});
