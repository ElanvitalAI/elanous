// ELN-INPUT-API §2 — the request → answer contract with fake composer ports (no TUI, no socket).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElnInputApi, type ElnInputApi } from './api.js';

let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'eln-input-api-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

interface Rig {
  readonly api: ElnInputApi;
  readonly inserted: string[];
  readonly attached: string[];
  readonly statuses: string[];
  readonly logs: Array<{ event: string; data: Record<string, unknown> }>;
  readonly timers: Array<{ fn: () => void; ms: number }>;
  readonly world: { clock: number; lastKey: number; panel: boolean; busy: boolean; draft: string; submits: number };
  fireTimer(): Promise<void>;
}

function rig(options: { allowSubmit?: boolean } = {}): Rig {
  const world = { clock: 1_800_000_000_000, lastKey: 0, panel: false, busy: false, draft: '', submits: 0 };
  const inserted: string[] = [];
  const attached: string[] = [];
  const statuses: string[] = [];
  const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const api = createElnInputApi({
    // 출처: 내부 문서 `ELN-INPUT-API` §2 — paste_inline_max_bytes · typing_quiet_ms · queue_max (test-sized pack)
    policy: { pasteInlineMaxBytes: 16, typingQuietMs: 2000, queueMax: 2, requestMaxBytes: 4096, pasteDir: 'eln-input' },
    ports: {
      insertAttachment: async (path) => { attached.push(path); return `tok-${attached.length}`; },
      insertText: (text) => { inserted.push(text); },
      getDraft: () => world.draft,
      setDraft: (text) => { world.draft = text; },
      submit: () => { world.submits += 1; return true; },
      facts: () => ({ lastPersonKeyAt: world.lastKey, turnRunning: world.busy, panelOpen: world.panel, attachments: attached.length }),
      setStatus: (text) => { statuses.push(text); },
      render: () => {},
    },
    pasteDir: join(root, 'state', 'eln-input', 'p7'),
    allowSubmit: () => options.allowSubmit === true,
    now: () => world.clock,
    timers: { set: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clear: () => {} },
    log: (event, data) => { logs.push({ event, data }); },
  });
  return {
    api, inserted, attached, statuses, logs, timers, world,
    async fireTimer() {
      const next = timers.shift();
      if (!next) throw new Error('no timer armed');
      next.fn();
      for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

function files(...names: string[]): string[] {
  return names.map((name) => {
    const path = join(root, name);
    writeFileSync(path, `content of ${name}\n`);
    return path;
  });
}

test('attach: three files at once → three tokens, one answer with three attachmentIds', async () => {
  const r = rig();
  const paths = files('a.txt', 'b.md', 'c.log');
  const answer = await r.api.handle({ v: 1, id: 'r1', op: 'attach', source: 'side-shell', paths });
  expect(answer).toEqual({ ok: true, id: 'r1', applied: true, attachmentIds: ['tok-1', 'tok-2', 'tok-3'] });
  expect(r.attached).toEqual(paths);
  expect(r.statuses).toEqual(['3 files attached from side shell · Enter send']);
});

test('attach: a folder is attached like a file', async () => {
  const r = rig();
  const folder = join(root, 'reports');
  mkdirSync(folder);
  expect(await r.api.handle({ v: 1, id: 'r2', op: 'attach', source: 'files', paths: [folder] }))
    .toEqual({ ok: true, id: 'r2', applied: true, attachmentIds: ['tok-1'] });
  expect(r.statuses).toEqual(['File attached from files · Enter send']);
});

test('paste over the limit → a 0600 file under the pane paste folder, attached', async () => {
  const r = rig();
  const text = 'line one\nline two\nline three\n';
  const answer = await r.api.handle({ v: 1, id: 'p1', op: 'paste', source: 'side-shell', text });
  expect(answer).toEqual({ ok: true, id: 'p1', applied: true, attachmentIds: ['tok-1'] });
  expect(r.inserted).toEqual([]);
  expect(r.attached).toHaveLength(1);
  const file = r.attached[0]!;
  expect(file.startsWith(join(root, 'state', 'eln-input', 'p7') + '/')).toBe(true);
  expect(file).toMatch(/\/paste-\d{8}-\d{6}\.txt$/);
  expect(readFileSync(file, 'utf8')).toBe('line one\nline two\nline three\n');
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(join(root, 'state', 'eln-input', 'p7')).mode & 0o777).toBe(0o700);
});

test('paste under the limit → text at the cursor, no file · asFile forces a file', async () => {
  const r = rig();
  expect(await r.api.handle({ v: 1, id: 'p2', op: 'paste', source: 'side-shell', text: 'hello' })).toEqual({ ok: true, id: 'p2', applied: true });
  expect(r.inserted).toEqual(['hello']);
  expect(r.attached).toEqual([]);
  expect(r.statuses).toEqual(['Pasted from side shell · Enter send']);
  expect(await r.api.handle({ v: 1, id: 'p3', op: 'paste', text: 'hi', asFile: true })).toEqual({ ok: true, id: 'p3', applied: true, attachmentIds: ['tok-1'] });
  expect(readFileSync(r.attached[0]!, 'utf8')).toBe('hi');
  // Two pastes in the same second never overwrite each other.
  await r.api.handle({ v: 1, id: 'p4', op: 'paste', text: 'again', asFile: true });
  expect(r.attached[1]).toMatch(/\/paste-\d{8}-\d{6}-2\.txt$/);
  expect(readFileSync(r.attached[1]!, 'utf8')).toBe('again');
});

test('draft get · set · append', async () => {
  const r = rig();
  expect(await r.api.handle({ v: 1, id: 'd1', op: 'draft', action: 'set', text: 'abc' })).toEqual({ ok: true, id: 'd1', applied: true });
  expect(await r.api.handle({ v: 1, id: 'd2', op: 'draft', action: 'append', text: ' def' })).toEqual({ ok: true, id: 'd2', applied: true });
  expect(await r.api.handle({ v: 1, id: 'd3', op: 'draft', action: 'get' })).toEqual({ ok: true, id: 'd3', text: 'abc def' });
  expect(r.world.draft).toBe('abc def');
  expect(await r.api.handle({ v: 1, id: 'd4', op: 'draft', action: 'clear' })).toMatchObject({ ok: false, id: 'd4', code: 'bad-request' });
});

test('submit is refused by default · sent only when the person allowed it', async () => {
  const refused = rig();
  expect(await refused.api.handle({ v: 1, id: 's1', op: 'submit' })).toMatchObject({ ok: false, id: 's1', code: 'submit-disabled' });
  expect(refused.world.submits).toBe(0);
  const allowed = rig({ allowSubmit: true });
  expect(await allowed.api.handle({ v: 1, id: 's2', op: 'submit', source: 'cli' })).toEqual({ ok: true, id: 's2', applied: true });
  expect(allowed.world.submits).toBe(1);
});

test('person typing → queued in order, applied once quiet; typing again re-arms', async () => {
  const r = rig();
  r.world.lastKey = r.world.clock - 500;
  expect(await r.api.handle({ v: 1, id: 'q1', op: 'paste', source: 'side-shell', text: 'one' }))
    .toEqual({ ok: true, id: 'q1', queued: true, position: 1, reason: 'person-typing' });
  expect(await r.api.handle({ v: 1, id: 'q2', op: 'paste', source: 'side-shell', text: 'two' }))
    .toEqual({ ok: true, id: 'q2', queued: true, position: 2, reason: 'person-typing' });
  expect(r.inserted).toEqual([]);
  expect(r.statuses.at(-1)).toBe('Queued from side shell: 2 · waiting while you type');
  expect(r.api.queued()).toBe(2);
  // One timer, due when the quiet window after the last key ends (2000 − 500).
  expect(r.timers.map((t) => t.ms)).toEqual([1500]);
  // The person types again just before it fires: nothing is applied, the timer re-arms for the new quiet window.
  r.world.clock += 1500;
  r.world.lastKey = r.world.clock - 100;
  await r.fireTimer();
  expect(r.inserted).toEqual([]);
  expect(r.timers.map((t) => t.ms)).toEqual([1900]);
  r.world.clock += 1900;
  await r.fireTimer();
  expect(r.inserted).toEqual(['one', 'two']);
  expect(r.api.queued()).toBe(0);
  expect(r.statuses.at(-1)).toBe('Pasted from side shell · Enter send');
  expect(r.timers).toEqual([]);
});

test('an open approval panel → queued with reason approval-panel, applied after it closes', async () => {
  const r = rig();
  r.world.panel = true;
  const [path] = files('shot-notes.txt');
  expect(await r.api.handle({ v: 1, id: 'a1', op: 'attach', source: 'files', paths: [path] }))
    .toEqual({ ok: true, id: 'a1', queued: true, position: 1, reason: 'approval-panel' });
  expect(r.statuses.at(-1)).toBe('Queued from files: 1 · waiting for the open panel');
  await r.fireTimer();
  expect(r.attached).toEqual([]);
  r.world.panel = false;
  await r.fireTimer();
  expect(r.attached).toEqual([path]);
  expect(r.statuses.at(-1)).toBe('File attached from files · Enter send');
});

test('queue_max overflow → queue-full', async () => {
  const r = rig();
  r.world.lastKey = r.world.clock;
  await r.api.handle({ v: 1, id: 'f1', op: 'paste', text: 'a' });
  await r.api.handle({ v: 1, id: 'f2', op: 'paste', text: 'b' });
  expect(await r.api.handle({ v: 1, id: 'f3', op: 'paste', text: 'c' })).toMatchObject({ ok: false, id: 'f3', code: 'queue-full' });
  expect(r.api.queued()).toBe(2);
});

test('bad paths → not-found naming the basename only · empty list → bad-request', async () => {
  const r = rig();
  const missing = await r.api.handle({ v: 1, id: 'b1', op: 'attach', paths: [join(root, 'deep', 'missing-report.txt')] });
  expect(missing).toEqual({ ok: false, id: 'b1', code: 'not-found', message: 'Not found: missing-report.txt' });
  const [real] = files('real.txt');
  expect(await r.api.handle({ v: 1, id: 'b2', op: 'attach', paths: [real, 'notes/relative.md'] }))
    .toEqual({ ok: false, id: 'b2', code: 'not-found', message: 'Not found: relative.md' });
  expect(r.attached).toEqual([]);
  expect(await r.api.handle({ v: 1, id: 'b3', op: 'attach', paths: [] })).toMatchObject({ ok: false, id: 'b3', code: 'bad-request' });
});

test('malformed requests → bad-request', async () => {
  const r = rig();
  expect(await r.api.handle({ v: 1, id: 'u1', op: 'launch' })).toMatchObject({ ok: false, id: 'u1', code: 'bad-request' });
  expect(await r.api.handle({ v: 2, id: 'u2', op: 'state' })).toMatchObject({ ok: false, id: 'u2', code: 'bad-request' });
  expect(await r.api.handle({ v: 1, op: 'state' })).toMatchObject({ ok: false, id: '', code: 'bad-request' });
  expect(await r.api.handle({ v: 1, id: 'u3', op: 'paste', text: '' })).toMatchObject({ ok: false, id: 'u3', code: 'bad-request' });
  expect(await r.api.handle({ v: 1, id: 'u4', op: 'state', source: 'x\ny' })).toMatchObject({ ok: false, id: 'u4', code: 'bad-request' });
  expect(JSON.parse(await r.api.handleLine('not json'))).toMatchObject({ ok: false, id: '', code: 'bad-request' });
});

test('state reports the person, the turn, the panel, the draft and the queue', async () => {
  const r = rig();
  r.world.busy = true;
  r.world.draft = 'hello';
  expect(await r.api.handle({ v: 1, id: 't1', op: 'state' }))
    .toEqual({ ok: true, id: 't1', state: { typing: false, turn: 'running', approval: false, draftChars: 5, attachments: 0, queued: 0 } });
  r.world.lastKey = r.world.clock - 10;
  r.world.busy = false;
  await r.api.handle({ v: 1, id: 't2', op: 'paste', text: 'x' });
  expect(await r.api.handle({ v: 1, id: 't3', op: 'state' }))
    .toEqual({ ok: true, id: 't3', state: { typing: true, turn: 'idle', approval: false, draftChars: 5, attachments: 0, queued: 1 } });
});

test('logs carry length and sha256 of a body, never the body', async () => {
  const r = rig();
  const line = JSON.stringify({ v: 1, id: 'l1', op: 'paste', source: 'side-shell', text: 'secret-body-text' });
  expect(JSON.parse(await r.api.handleLine(line))).toEqual({ ok: true, id: 'l1', applied: true });
  expect(r.inserted).toEqual(['secret-body-text']);
  expect(JSON.stringify(r.logs)).not.toContain('secret-body-text');
  expect(r.logs.find((entry) => entry.event === 'request')?.data).toMatchObject({
    id: 'l1', op: 'paste', chars: 16, bytes: 16, sha256: '3c6bf8197e13139975962576c0b7f3711c2f763268b6614e960477cf8c9794a7',
  });
});
