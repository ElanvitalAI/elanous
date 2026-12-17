import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createScreenLedger, NOT_STARTED, runLedgeredAction, type NotStarted, screenLedgerPolicy, screenLedgerTrayItems,
  type Rect, type ScreenFrame, type ScreenLedgerRow,
} from '../../../../apps/desktop/src/computer-use-ledger.js';
import { isRetrySafe, mustStop } from '../../../graph-runner/capability-providers/computer-use-action-outcome.js';
import { computerUseExecutionGate } from '../../../graph-runner/capability-providers/computer-use-execution-gate.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const SECRET_TEXT = 'hunter2-sim-only';
const SECRET_PIXEL = 0xab;
const WIDTH = 64;
const HEIGHT = 48;
const PASSWORD: Rect = [8, 8, 40, 16];
const VAULT: Rect = [8, 24, 24, 40];
const OTHER: Rect = [40, 24, 60, 44];
const target = 'Mail';
const blockedApp = screenLedgerPolicy.blockedApps[0]!;

/** A synthetic frame: secret pixels inside the password field, vault panel and a blocked app's window. */
export function secretFrame(app = target): ScreenFrame {
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4).fill(0x10);
  for (const [x0, y0, x1, y1] of [PASSWORD, VAULT, OTHER])
    for (let y = y0; y < y1; y++) pixels.fill(SECRET_PIXEL, (y * WIDTH + x0) * 4, (y * WIDTH + x1) * 4);
  return { app, width: WIDTH, height: HEIGHT, pixels, regions: [
    { kind: 'field', role: 'password', name: 'Password', rect: PASSWORD },
    { kind: 'vault', rect: VAULT },
    { kind: 'window', app: blockedApp, rect: OTHER },
  ] };
}

const hasSecretPixel = (bytes: Uint8Array) => bytes.includes(SECRET_PIXEL);
const actions = (rows: ScreenLedgerRow[]) => rows.filter(row => row.kind === 'action');
const files = (dir: string) => ['frames', 'thumbs'].flatMap(sub => readdirSync(join(dir, sub)).map(name => `${sub}/${name}`));

/** A synthetic input engine: sends one input per tick and checks the abort signal before every input. */
export function syntheticInputEngine() {
  const sent: string[] = [];
  const first = Promise.withResolvers<void>();
  const tick = Promise.withResolvers<void>();
  let paused = false;
  return {
    sent, first: first.promise, release: () => tick.resolve(),
    async perform(inputs: readonly string[], signal: AbortSignal): Promise<'done' | 'failed' | NotStarted> {
      for (const input of inputs) {
        if (signal.aborted) return sent.length ? 'failed' : NOT_STARTED;
        sent.push(input);
        if (!paused) { paused = true; first.resolve(); await tick.promise; }
      }
      return 'done';
    },
  };
}

export async function runScreenLedgerScene(ctx: Pick<SimWorldScenarioContext, 'universeRoot' | 'recorder'>): Promise<SimWorldScenarioOutcome> {
  const realFetch = globalThis.fetch;
  const uploads: string[] = [];
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    uploads.push(String(input));
    throw new Error('screen ledger must not upload');
  }) as unknown as typeof fetch;
  try {
    const root = mkdtempSync(join(ctx.universeRoot, 'screen-ledger-'));
    let clock = Date.parse('2026-12-18T00:00:00Z');
    const now = () => clock;
    const acted: string[] = [];

    // U1 — a run on a screen with a password field: row ⊕ masked areas, nothing secret stored.
    const ledger = createScreenLedger({ dir: join(root, 'run'), allowedApps: [target], now });
    const done = await runLedgeredAction(ledger, { frame: secretFrame(), line: `type ${SECRET_TEXT}`, reason: 'fill the login form' },
      async redacted => { if (hasSecretPixel(redacted.frame.pixels)) acted.push('saw-secret'); acted.push('type'); return 'done'; });
    const rows = actions(ledger.rows());
    const last = rows.at(-1);
    const stored = last?.frameFile ? new Uint8Array(readFileSync(join(ledger.dir, last.frameFile))) : new Uint8Array();
    const thumb = last?.thumb ? new Uint8Array(readFileSync(join(ledger.dir, last.thumb))) : new Uint8Array();
    const text = readFileSync(join(ledger.dir, 'ledger.jsonl'), 'utf8');
    const reasons = [...new Set(last?.masked?.map(m => m.reason) ?? [])].sort();
    ctx.recorder.event('desktop.computer-use.ledger.row', { result: done.result, reasons, rows: rows.length });
    if (!done.acted || acted.join() !== 'type') return simWorldFailure(`acted=${acted.join()}`, 'action did not run once on a masked frame');
    if (!last?.frameSha256 || !last.thumb || last.result !== 'done' || !rows.some(row => row.result === 'pending'))
      return simWorldFailure(JSON.stringify(rows), 'ledger row missing hash, thumbnail or pending row');
    if (reasons.join() !== 'blocked-app,password,vault') return simWorldFailure(reasons.join(), 'secret areas not masked');
    if (hasSecretPixel(stored) || hasSecretPixel(thumb)) return simWorldFailure('secret pixel in stored frame', 'secret area stored unmasked');
    if (text.includes(SECRET_TEXT)) return simWorldFailure(text, 'secret value written to the ledger');

    // E1 — a blocked app comes to the front: zero actions, the whole frame masked.
    const blocked = await runLedgeredAction(ledger, { frame: secretFrame(blockedApp), line: 'click 10 10', reason: 'next step' },
      async () => { acted.push('blocked-click'); return 'done'; });
    const blockedRow = actions(ledger.rows()).at(-1);
    ctx.recorder.event('desktop.computer-use.ledger.blocked', { result: blocked.result, reason: blockedRow?.masked?.[0]?.reason });
    if (blocked.acted || acted.includes('blocked-click') || blockedRow?.result !== 'blocked'
      || blockedRow.masked?.[0]?.reason !== 'blocked-app')
      return simWorldFailure(JSON.stringify(blocked), 'blocked app was driven or not masked');

    // E1 — retention passes: raw frames are deleted, rows and thumbnails stay.
    clock += screenLedgerPolicy.retentionMs;
    const swept = ledger.sweep();
    const leftover = actions(ledger.rows()).filter(row => row.frameFile && existsSync(join(ledger.dir, row.frameFile)));
    const thumbs = actions(ledger.rows()).every(row => row.thumb && existsSync(join(ledger.dir, row.thumb)));
    ctx.recorder.event('desktop.computer-use.ledger.sweep', { deleted: swept.length, leftover: leftover.length });
    if (leftover.length || !swept.length || !thumbs) return simWorldFailure(`leftover=${leftover.length}`, 'raw frames outlived retention');

    // E1 — ledger write fails: the run fails closed before acting and the execution gate stays closed.
    const broken = createScreenLedger({ dir: join(root, 'broken'), allowedApps: [target], now, fs: {
      appendFileSync: () => { throw new Error('disk full'); }, writeFileSync,
    } });
    const closed = await runLedgeredAction(broken, { frame: secretFrame(), line: 'click 10 10', reason: 'try' },
      async () => { acted.push('unledgered'); return 'done'; });
    const strays = files(broken.dir);
    if (strays.length) return simWorldFailure(strays.join(), 'failed row left its frame or thumbnail behind');
    const parts = { supervisor: {}, inputEngine: {} };
    const gateBroken = computerUseExecutionGate({ ledger: broken, ...parts });
    ctx.recorder.event('desktop.computer-use.ledger.fail-closed', { result: closed.result, gate: gateBroken.open });
    if (closed.acted || acted.includes('unledgered') || closed.result !== 'fail-closed' || gateBroken.open)
      return simWorldFailure(JSON.stringify(closed), 'action ran without a ledger row');

    // E1 — only the result row fails: applied-unrecorded (the action ran · retry 0) and every later action fails closed.
    let wroteOnce = false;
    const flaky = createScreenLedger({ dir: join(root, 'flaky'), allowedApps: [target], now, fs: {
      appendFileSync: (...args: Parameters<typeof appendFileSync>) => {
        if (wroteOnce) throw new Error('disk full');
        appendFileSync(...args);
        wroteOnce = true;
      }, writeFileSync,
    } });
    const ranOnce = await runLedgeredAction(flaky, { frame: secretFrame(), line: 'click 10 10', reason: 'send' },
      async () => { acted.push('flaky-click'); return 'done'; });
    const retry = await runLedgeredAction(flaky, { frame: secretFrame(), line: 'click 10 10', reason: 'retry' },
      async () => { acted.push('flaky-retry'); return 'done'; });
    ctx.recorder.event('desktop.computer-use.ledger.result-row-failed', { first: ranOnce, retry: retry.result });
    const unrecorded = ranOnce.acted ? ranOnce.outcome : undefined;
    if (unrecorded?.status !== 'applied-unrecorded' || !unrecorded.applied || unrecorded.retry || isRetrySafe(unrecorded)
      || !mustStop(unrecorded) || flaky.canWrite() || retry.acted || retry.result !== 'fail-closed'
      || acted.filter(a => a.startsWith('flaky')).join() !== 'flaky-click')
      return simWorldFailure(JSON.stringify({ ranOnce, retry }), 'executed action reported as not run or ran again');

    // An orphan frame (a crash between file and row) is swept.
    writeFileSync(join(ledger.dir, 'frames', 'orphan.rgba'), new Uint8Array(secretFrame().pixels));
    ledger.sweep();
    if (files(ledger.dir).includes('frames/orphan.rgba')) return simWorldFailure('frames/orphan.rgba', 'orphan frame survived the sweep');

    // A callback that sent a press and then threw, without saying anything about delivery → applied-unknown, no retry.
    const quiet = createScreenLedger({ dir: join(root, 'quiet'), allowedApps: [target], now, fs: { appendFileSync, writeFileSync } });
    const pressed: string[] = [];
    const threw = await runLedgeredAction(quiet, { frame: secretFrame(), line: 'drag 1 1 9 9', reason: 'driver crash' },
      async () => { pressed.push('press'); throw new Error('driver crashed'); });
    const again = await runLedgeredAction(quiet, { frame: secretFrame(), line: 'drag 1 1 9 9', reason: 'retry' },
      async () => { pressed.push('press-again'); return 'done'; });
    const unknown = threw.acted ? threw.outcome : undefined;
    ctx.recorder.event('desktop.computer-use.ledger.applied-unknown', { status: unknown?.status, retry: unknown?.retry, again: again.result });
    if (unknown?.status !== 'applied-unknown' || unknown.retry !== false || isRetrySafe(unknown) || again.acted || pressed.join() !== 'press')
      return simWorldFailure(JSON.stringify({ threw, again }), 'unmarked throw after input read as not applied');

    // Execution modes open only with ledger ⊕ supervisor ⊕ input engine.
    const live = createScreenLedger({ dir: join(root, 'live'), allowedApps: [target], now, fs: { appendFileSync, writeFileSync } });
    const open = computerUseExecutionGate({ ledger: live, ...parts });
    const noSupervisor = computerUseExecutionGate({ ledger: live, inputEngine: {} });
    const noEngine = computerUseExecutionGate({ ledger: live, supervisor: {} });
    ctx.recorder.event('desktop.computer-use.gate', { open: open.open, noSupervisor: noSupervisor.open, noEngine: noEngine.open });
    if (!open.open || noSupervisor.open || noEngine.open) return simWorldFailure(JSON.stringify({ open, noSupervisor, noEngine }), 'gate opened without all three parts');

    // E1 — tray stop while the input engine is mid-action: no further input after the click, later actions refused.
    const engine = syntheticInputEngine();
    const running = runLedgeredAction(live, { frame: secretFrame(), line: 'drag 10 10 30 30', reason: 'move the draft' },
      (_frame, signal) => engine.perform(['press', 'move', 'release'], signal));
    await engine.first;
    screenLedgerTrayItems(live).find(item => item.id === 'computer-use-stop')?.click();
    engine.release();
    const inflight = await running;
    const menu = screenLedgerTrayItems(live);
    const after = await runLedgeredAction(live, { frame: secretFrame(), line: 'click 10 10', reason: 'after stop' },
      async () => { acted.push('after-stop'); return 'done'; });
    const stopRow = live.rows().find(row => row.kind === 'stop');
    ctx.recorder.event('desktop.computer-use.tray.stop', { inflight: inflight.result, status: inflight.acted ? inflight.outcome.status : undefined, sent: engine.sent, after: after.result, stop: stopRow?.reason,
      enabled: menu[0]?.enabled, gate: computerUseExecutionGate({ ledger: live, ...parts }).open });
    const partial = inflight.acted ? inflight.outcome : undefined;
    if (!live.signal.aborted || inflight.result !== 'failed' || engine.sent.join() !== 'press' || after.acted
      || partial?.status !== 'applied-unknown' || partial.retry !== false || isRetrySafe(partial) || acted.includes('after-stop')
      || stopRow?.reason !== 'tray' || menu[0]?.enabled !== false || computerUseExecutionGate({ ledger: live, ...parts }).open)
      return simWorldFailure(JSON.stringify({ inflight, after, stopRow }), 'tray stop did not stop at once');

    ctx.recorder.event('desktop.computer-use.ledger.uploads', { uploads: uploads.length });
    if (uploads.length) return simWorldFailure(uploads.join(), 'ledger attempted an upload');
    return { ok: true };
  } finally {
    globalThis.fetch = realFetch;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-SCREEN-LEDGER',
  title: 'Screen ledger rows, secret masking, blocked apps, retention, fail-closed writes and tray stop',
  run: ctx => runScreenLedgerScene(ctx),
}];
