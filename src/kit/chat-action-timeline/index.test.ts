import { describe, expect, test } from 'bun:test';
import { expandInPlace, projectWorkView, stopCard, type StopPort, type ToolCallStep } from './index.js';

const steps: ToolCallStep[] = [
  { toolCallId: 'shop-app', tool: 'read', status: 'done', narration: 'Reading the promo brief.' },
  { toolCallId: 'competitor-a', tool: 'screenshot', status: 'done', narration: 'Captured the spring sale page.' },
  { toolCallId: 'competitor-c', tool: 'wait', status: 'running', narration: 'Waiting for login.' },
  {
    toolCallId: 'build', tool: 'terminal', status: 'running',
    body: { kind: 'terminal', name: 'codex · Builder', sessionId: 'pty-1', tail: ['$ bun test', 'running'], cursor: true },
  },
  {
    toolCallId: 'lint', tool: 'terminal', status: 'running',
    body: { kind: 'terminal', name: 'codex · Linter', sessionId: 'pty-2', tail: ['$ bun lint'], cursor: true },
  },
  {
    toolCallId: 'shop', tool: 'browser', status: 'running',
    body: { kind: 'browser', name: 'Browser · Researcher', sessionId: 'tab-1', pointer: true, url: 'https://shop.example/sale', screenshotRef: 'shots/shop-1.png' },
  },
  {
    toolCallId: 'rival', tool: 'browser', status: 'done',
    body: { kind: 'browser', name: 'Browser · Rival', sessionId: 'tab-2', url: 'https://rival.example/', screenshotRef: 'shots/rival-1.png' },
  },
  {
    toolCallId: 'queued', tool: 'terminal', status: 'pending',
    body: { kind: 'terminal', name: 'codex · Next', sessionId: 'pty-3' },
  },
];

describe('DESKTOP-CHAT-ACTION-TIMELINE', () => {
  test('title bar, action lines with structured thumbnails, Thinking, live cards, auto-open 0', () => {
    const view = projectWorkView('Spring promo launch', steps);
    expect(view.tasksLabel).toBe('Spring promo launch · 8 tasks');
    expect(view.lines[0]?.sentence).toBe('Open shop-app and read the brief');
    expect(view.lines[0]?.thumbnail).toEqual({ kind: 'step', tool: 'read', status: 'done' });
    expect(view.lines[3]?.thumbnail).toEqual({ kind: 'terminal', lines: ['$ bun test', 'running'] });
    expect(view.thinking).toBe(true);
    const terminal = view.cards.find((card) => card.sessionId === 'pty-1');
    expect(terminal?.tail).toEqual(['$ bun test', 'running']);
    expect(terminal?.cursor).toBe(true);
    expect(terminal?.stop).toBe(true);
    expect(terminal?.state).toBe('Running');
    expect(view.summary).toBe(true);
    expect(view.autoOpen).toBe(0);
    expect(view.mode).toBe('chat');
    expect(view.openSessionId).toBeNull();
  });

  test('two browser screens carry their own mini view data (Terra #44058 r1)', () => {
    const view = projectWorkView('t', steps);
    const shop = view.cards.find((card) => card.sessionId === 'tab-1');
    const rival = view.cards.find((card) => card.sessionId === 'tab-2');
    expect(shop?.miniView).toEqual({ url: 'https://shop.example/sale', screenshotRef: 'shots/shop-1.png' });
    expect(rival?.miniView).toEqual({ url: 'https://rival.example/', screenshotRef: 'shots/rival-1.png' });
    expect(view.lines.find((line) => line.id === 'shop')?.thumbnail).toEqual({ kind: 'browser', url: 'https://shop.example/sale', screenshotRef: 'shots/shop-1.png' });
  });

  test('Expand keeps the chosen session: the second terminal card opens pty-2 in place (Terra #44058 r1)', () => {
    const view = projectWorkView('t', steps);
    const second = expandInPlace(view, 'pty-2');
    expect(second.mode).toBe('terminal');
    expect(second.openSessionId).toBe('pty-2');
    expect(second.autoOpen).toBe(0);
    expect(expandInPlace(view, 'tab-1')).toBe(view);
  });

  test('pending · running · done each read as their own state; Stop only on running (Terra #44058 r1)', () => {
    const view = projectWorkView('t', steps);
    const by = (id: string) => view.cards.find((card) => card.sessionId === id)!;
    expect([by('pty-3').state, by('pty-3').stop]).toEqual(['Pending', false]);
    expect([by('tab-1').state, by('tab-1').stop]).toEqual(['Running', true]);
    expect([by('tab-2').state, by('tab-2').stop]).toEqual(['Done', false]);
  });

  test('Stop sends one request for that session and reads Stopped only when the door stopped it (Terra #44058 r1)', async () => {
    const view = projectWorkView('t', steps);
    const asked: string[] = [];
    const ok: StopPort = async (sessionId) => { asked.push(sessionId); return { stopped: true, alreadyEnded: false }; };
    const after = await stopCard(view, 'pty-1', ok);
    expect(asked).toEqual(['pty-1']);
    expect(after.cards.find((card) => card.sessionId === 'pty-1')).toMatchObject({ state: 'Stopped', stop: false });
    expect(after.cards.find((card) => card.sessionId === 'pty-2')?.state).toBe('Running');
    const refused: StopPort = async () => ({ stopped: false, alreadyEnded: false });
    expect((await stopCard(view, 'pty-1', refused)).cards.find((card) => card.sessionId === 'pty-1')?.state).toBe('Running');
    expect(await stopCard(view, 'tab-2', ok)).toBe(view); // done card: no Stop, no request
    expect(asked).toEqual(['pty-1']);
  });
});
