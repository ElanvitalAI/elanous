import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestReport } from './report.js';
import { guestsOn, guestsOff } from './guest-day.js';
import { ExecRequestStore } from '../exec-requests/store.js';
import { eraseGuestRequests } from './erase-guests.js';
import { GUEST_BOOK_GRAPH } from '../exec-requests/guest-book.js';
import { TOAST_GRAPH } from '../exec-requests/guest-toast.js';
import { TRANSLATION_GRAPH } from '../exec-requests/guest-translation.js';
import { GUEST_DRAWING_GRAPH } from '../exec-requests/guest-drawing.js';
import { HOUSE_ANSWER } from '../exec-requests/house-answer.js';
import { INTERNET_AWAY, NO_ANSWER } from '../exec-requests/ask-model.js';

test('guest report counts stored wishes without their wording and rejects damaged intervals', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-report-'));
  try {
    expect(guestReport(root)).toContain('closed days: 0; done: 0; failed: 0; not ended: 0');
    guestsOn(root, 'evening', new Date('2000-01-01T00:00:00Z'));
    const store = new ExecRequestStore(root);
    const wish = store.create('private words', undefined, 'device');
    wish.status = 'running'; store.save(wish);
    guestsOff(root);
    expect(guestReport(root)).toContain('closed days: 1; done: 0; failed: 0; not ended: 1');
    expect(guestReport(root)).not.toContain('private words');
    wish.status = 'done'; store.save(wish);
    const before = guestReport(root);
    expect(before).toContain('closed days: 1; done: 1; failed: 0; not ended: 0');
    expect(before).toContain('Kinds: guest book 0; toast 0; translation 0; drawing 0; house answer 0; unknown 1.');
    expect(readFileSync(join(root, 'device-door', 'guest-report.json'), 'utf8')).not.toContain('private words');
    expect(eraseGuestRequests(root)).toBe(1);
    expect(guestReport(root)).toBe(before);
    expect(guestReport(root)).toBe(before);
    writeFileSync(join(root, 'device-door', 'guest-report.json'), '{broken');
    expect(() => guestReport(root)).toThrow();
    writeFileSync(join(root, 'device-door', 'guest-day-intervals.json'), '{}');
    expect(() => guestReport(root)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('only known graph kinds are counted, once per wish, without arbitrary graph names', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-report-kinds-'));
  try {
    guestsOn(root, 'evening', new Date('2000-01-01T00:00:00Z'));
    const store = new ExecRequestStore(root);
    const graphs = [GUEST_BOOK_GRAPH, TOAST_GRAPH, TRANSLATION_GRAPH, GUEST_DRAWING_GRAPH, HOUSE_ANSWER, 'private graph name'];
    for (const graphId of graphs) {
      const wish = store.create('private words', undefined, 'device');
      wish.status = 'done';
      wish.seats = [{ seat: 'person', title: 'private title', graphId, runId: 'run', status: 'done' }];
      if (graphId === GUEST_BOOK_GRAPH) wish.seats.push({ ...wish.seats[0]! });
      store.save(wish);
    }
    guestsOff(root);
    const report = guestReport(root);
    expect(report).toContain('Kinds: guest book 1; toast 1; translation 1; drawing 1; house answer 1; unknown 1.');
    expect(report).not.toContain('private');
    expect(readFileSync(join(root, 'device-door', 'guest-report.json'), 'utf8')).not.toContain('private');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failure categories and all guest-provided fields stay numeric after erasure', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-report-privacy-'));
  try {
    guestsOn(root, 'evening', new Date('2000-01-01T00:00:00Z'));
    const store = new ExecRequestStore(root);
    for (const summary of [INTERNET_AWAY, NO_ANSWER, 'secret-summary']) {
      const wish = store.create('secret-wish', [{ name: 'secret-name', path: 'secret-path' }], 'device');
      wish.status = 'failed'; wish.summary = summary;
      wish.seats = [{ seat: 'secret-seat', title: 'secret-title', graphId: 'secret-graph', runId: 'safe', status: 'failed', reason: 'secret-reason', inputs: { secret: 'secret-input' } }];
      wish.results = [{ seat: 'secret-seat', kind: 'text', title: 'secret-result', url: 'secret-url' }];
      store.save(wish);
    }
    guestsOff(root);
    const report = guestReport(root);
    expect(report).toContain('Failure reasons: internet unavailable 1; model no answer 1; unknown 1.');
    expect(report).not.toContain('secret');
    expect(readFileSync(join(root, 'device-door', 'guest-report.json'), 'utf8')).not.toContain('secret');
    expect(eraseGuestRequests(root)).toBe(3);
    expect(guestReport(root)).toBe(report);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a partial erase does not replace the captured count with the remainder', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-report-cut-'));
  try {
    guestsOn(root, 'evening', new Date('2000-01-01T00:00:00Z'));
    const store = new ExecRequestStore(root);
    const first = store.create('first private phrase', undefined, 'device'); first.status = 'done'; store.save(first);
    const second = store.create('second private phrase', undefined, 'device'); second.status = 'failed'; store.save(second);
    guestsOff(root);
    const before = guestReport(root);
    expect(before).toContain('closed days: 2; done: 1; failed: 1; not ended: 0');
    store.remove(first.id);
    expect(guestReport(root)).toBe(before);
    expect(eraseGuestRequests(root)).toBe(1);
    expect(guestReport(root)).toBe(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
