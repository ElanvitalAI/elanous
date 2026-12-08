import type { SimWorldScenario } from '../types.js';
import { expandInPlace, projectWorkView, type ToolCallStep } from '../../../kit/chat-action-timeline/index.js';

const steps: readonly ToolCallStep[] = [
  { toolCallId: 'shop-app', tool: 'read', status: 'done', narration: 'Reading the promo brief.' },
  { toolCallId: 'competitor-a', tool: 'screenshot', status: 'done', narration: 'Captured the spring sale page.' },
  { toolCallId: 'competitor-c', tool: 'wait', status: 'running', narration: 'Waiting for login.' },
  {
    toolCallId: 'build', tool: 'terminal', status: 'running',
    body: { kind: 'terminal', name: 'codex · Builder', sessionId: 'pty-1', tail: ['$ bun test', 'running'], cursor: true },
  },
  {
    toolCallId: 'shop', tool: 'browser', status: 'running',
    body: { kind: 'browser', name: 'Browser · Researcher', sessionId: 'tab-1', pointer: true, url: 'https://shop.example/sale', screenshotRef: 'shots/shop-1.png' },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CHAT-ACTION-TIMELINE',
  title: 'Chat work view: title bar, action timeline, Thinking, two live body cards, in-place Expand',
  async run(ctx) {
    const failures: string[] = [];
    const view = projectWorkView('Spring promo launch', steps);
    ctx.recorder.event('chat.timeline', {
      tasksLabel: view.tasksLabel,
      lines: view.lines.length,
      thumbnails: view.lines.map((line) => line.thumbnail.kind),
      thinking: view.thinking,
      cards: view.cards.map((card) => ({ kind: card.kind, stop: card.stop, state: card.state })),
      summary: view.summary,
      autoOpen: view.autoOpen,
    });
    if (!view.tasksLabel.includes('3') && view.taskCount < 3) failures.push('title bar needs at least 3 tasks');
    if (view.lines.length < 3) failures.push('action lines missing');
    if (!view.thinking) failures.push('Thinking missing while a step is running');
    const terminal = view.cards.find((card) => card.kind === 'terminal');
    const browser = view.cards.find((card) => card.kind === 'browser');
    if (!terminal?.tail?.length || terminal.cursor !== true || terminal.stop !== true) failures.push('terminal card missing tail, cursor, or Stop');
    if (!browser?.miniView?.url || !browser.miniView.screenshotRef || browser.pointer !== true || browser.stop !== true) failures.push('browser card missing mini view, pointer, or Stop');
    const expanded = expandInPlace(view, terminal?.sessionId ?? '');
    ctx.recorder.event('chat.expand', { mode: expanded.mode, autoOpen: expanded.autoOpen });
    if (expanded.mode !== 'terminal' || expanded.openSessionId !== terminal?.sessionId || expanded.autoOpen !== 0) failures.push('Expand did not switch to Terminal in place with auto-open 0');
    if (expandInPlace(view, 'missing').mode !== 'chat') failures.push('unknown expand changed mode');
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: failures.length ? 0 : 3, calls: view.cards.length });
    return failures.length ? { ok: false, diff: failures.join('; '), reason: 'chat action timeline mismatch' } : { ok: true };
  },
}];
