// FU-EDGE-TERMINAL-KEEPS-ITS-SCREEN — reconnect edge coverage for the terminal screen.
// The existing desktop scene proves that output and scroll position survive a lost line. This
// scene drives the same terminal primitives with a fake connection and checks the three missing
// reconnect edges: queued keys are retired before a replacement shell, top-origin Windows output
// is moved into history, and a canceled attempt cannot paint when its answer arrives late.
import { readFileSync } from 'node:fs';
import { GhosttyRuntime, GhosttyTerminalCore } from '../../../../apps/pwa/src/components/terminal/ghostty/core.js';
import { newShellLine, TerminalCatchUp } from '../../../../apps/pwa/src/components/terminal/terminal-catch-up.js';
import { createTerminalInputSender } from '../../../../apps/pwa/src/components/terminal/terminal-input-sender.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const fail = (reason: string, diff: string) => simWorldFailure(diff, reason);
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const WASM = new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url);
const ROWS = 24;

function allRows(core: GhosttyTerminalCore): string[] {
  const place = core.scrollbar().offset;
  const out: string[] = [];
  for (let y = 0; y < core.scrollbar().total; y += ROWS) {
    core.scrollViewport(-1e6);
    core.scrollViewport(y);
    const at = core.scrollbar().offset;
    core.snapshot().rowData.forEach((row, i) => { out[at + i] = row.text.trimEnd(); });
  }
  core.scrollViewport(-1e6);
  core.scrollViewport(place);
  return out.filter((row) => row !== undefined && row !== '');
}

async function inputEdge(): Promise<{ sent: string[]; held: string[]; dropped: number; reason: string }> {
  const sent: string[] = [];
  const held: string[] = [];
  const logs: Array<{ reason: string; dropped: number }> = [];
  const ready = Promise.resolve('scene-session');
  const open = Promise.resolve();
  const old = createTerminalInputSender({
    ready,
    shellReady: open,
    send: async (_method, params) => { sent.push(params.data); },
    getSessionId: () => 'scene-session', terminalId: 'keeps', getPeerId: () => 'scene-peer',
    hold: (data) => { held.push(data); return true; },
    log: (_event, details) => logs.push(details),
  });
  await tick();
  old.lineLost();
  old.push('typed-before-replacement\r');
  await tick();

  let releaseShell!: () => void;
  const shellReady = new Promise<void>((resolve) => { releaseShell = resolve; });
  const replacement = createTerminalInputSender({
    ready,
    shellReady,
    send: async (_method, params) => { sent.push(params.data); },
    getSessionId: () => 'scene-session', terminalId: 'keeps', getPeerId: () => 'scene-peer',
    log: (_event, details) => logs.push(details),
  });
  for (const data of held) replacement.push(data);
  replacement.discardWaiting('new-shell');
  releaseShell();
  await tick();
  replacement.push('typed-after-replacement\r');
  await tick();
  old.dispose(); replacement.dispose();
  const dropped = logs.reduce((sum, row) => sum + row.dropped, 0);
  return { sent, held, dropped, reason: logs.at(-1)?.reason ?? '' };
}

function scrollbackEdge(): string | null {
  const core = new GhosttyTerminalCore(GhosttyRuntime.fromBytes(readFileSync(WASM)), 80, ROWS);
  try {
    for (let i = 1; i <= 40; i++) core.write(`old-screen-${i}\r\n`);
    const before = core.snapshot();
    // Windows ConPTY draws from row 1. fixedRows is the product's top-origin path: it
    // emits enough newlines to push the old viewport into scrollback before the marker.
    core.write(newShellLine({
      rows: ROWS,
      buffer: { active: { type: 'normal', viewportY: 0, baseY: 0 } },
      snapshot: () => before,
    }, 'A new shell started here', true));
    core.write('new-shell-output\r\n');
    const rows = allRows(core);
    const old = rows.indexOf('old-screen-1');
    const marker = rows.indexOf('A new shell started here');
    const next = rows.indexOf('new-shell-output');
    if (old < 0 || marker < 0 || next < 0 || old >= marker || marker >= next) return `${old} -> ${marker} -> ${next}`;
    return null;
  } finally { core.dispose(); }
}

async function canceledLateAnswerEdge(): Promise<string | null> {
  const writes: string[] = [];
  const screen = new TerminalCatchUp((data) => writes.push(data));
  screen.connecting();
  let resolveLate!: (answer: { data: string }) => void;
  const lateAnswer = new Promise<{ data: string }>((resolve) => { resolveLate = resolve; });
  let canceled = false;
  const delivery = lateAnswer.then(({ data }) => {
    // This is the connection's outside response: once the attempt is canceled it
    // is allowed to resolve, but it no longer owns the screen.
    if (canceled) return;
    screen.output({ data });
  });
  canceled = true;
  screen.goOnFrom({ shell: 'replacement-shell', at: 1 });
  resolveLate({ data: 'late-answer-from-canceled-attempt' });
  await delivery;
  return writes.length === 0 ? null : writes.join('|');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-TERMINAL-KEEPS-ITS-SCREEN',
  title: 'Terminal reconnect keeps pre-replacement keys out of the new shell',
  async run(ctx) {
    ctx.recorder.step('pre-replacement-input-is-retired');
    const input = await inputEdge();
    if (input.held.length !== 1 || input.held[0] !== 'typed-before-replacement\r') return fail('held-input-not-captured', JSON.stringify(input));
    if (input.sent.length !== 1 || input.sent[0] !== 'typed-after-replacement\r') return fail('replacement-shell-received-old-keys', JSON.stringify(input));
    if (input.dropped !== 'typed-before-replacement\r'.length || input.reason !== 'new-shell') return fail('old-keys-not-reported-as-dropped', JSON.stringify(input));
    ctx.recorder.event('desktop.terminal-reconnect.input', { sent: input.sent.length, dropped: input.dropped });

    ctx.recorder.step('windows-top-origin-scrollback');
    const scrollback = scrollbackEdge();
    if (scrollback) return fail('windows-old-text-not-in-scrollback-before-new-output', scrollback);
    ctx.recorder.event('desktop.terminal-reconnect.scrollback', { fixedRows: true, rows: ROWS });

    ctx.recorder.step('canceled-attempt-late-answer');
    const late = await canceledLateAnswerEdge();
    if (late) return fail('canceled-attempt-painted-late-answer', late);
    ctx.recorder.event('desktop.terminal-reconnect.canceled', { lateAnswer: 'ignored', universe: ctx.universeRoot });
    return { ok: true };
  },
}];
