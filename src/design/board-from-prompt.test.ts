import { describe, expect, test } from 'bun:test';
import { boardFromPrompt, BrainUnavailableError, parsePlan } from './board-from-prompt.js';
import { validateDesignBoard } from './design-model.js';

const answer = JSON.stringify({ steps: [
  { title: 'Sign up', elements: [{ kind: 'input', text: 'Email' }] },
  { title: 'Choose a time', elements: [{ kind: 'button', text: 'Select' }] },
  { title: 'Payment', elements: [{ kind: 'input', text: 'Card' }] },
  { title: 'Confirmation', elements: [{ kind: 'text', text: 'Booked' }] },
] });

describe('board from prompt', () => {
  test('creates linked frames and visible stacked elements', async () => {
    const result = await boardFromPrompt({ prompt: 'Booking app: sign up to payment', device: 'mobile', now: '2026-01-01T00:00:00.000Z' }, async () => answer);
    expect('board' in result).toBe(true);
    if (!('board' in result)) throw new Error('expected board');
    expect(result.board.steps.map(s => [s.title, s.frameId, s.nextStepIds])).toEqual([
      ['Sign up', 'frame-1', ['step-2']], ['Choose a time', 'frame-2', ['step-3']], ['Payment', 'frame-3', ['step-4']], ['Confirmation', 'frame-4', []],
    ]);
    expect(result.board.frames.map(f => [f.stepId, f.layers[0]?.text, f.layers[0]?.bounds])).toEqual([
      ['step-1', 'Email', { x: 24, y: 24, width: 342, height: 56 }], ['step-2', 'Select', { x: 24, y: 24, width: 342, height: 56 }], ['step-3', 'Card', { x: 24, y: 24, width: 342, height: 56 }], ['step-4', 'Booked', { x: 24, y: 24, width: 342, height: 56 }],
    ]);
    expect(validateDesignBoard(result.board).ok).toBe(true);
  });
  test('broken, short, question and failed calls do not produce boards', async () => {
    expect(parsePlan('broken')).toEqual({ question: 'What are the main screens and actions in this flow?' });
    expect(parsePlan('{"steps":[]}')).toEqual({ question: 'What are the main screens and actions in this flow?' });
    expect(parsePlan('{"question":"Which service?"}')).toEqual({ question: 'Which service?' });
    expect(await boardFromPrompt({ prompt: '예약 앱', device: 'web', now: '2026-01-01T00:00:00.000Z' }, async () => 'not JSON')).toEqual({ question: '어떤 화면들이 있고, 각 화면에서 무엇을 하나요?' });
    await expect(boardFromPrompt({ prompt: 'x', device: 'web', now: '2026-01-01T00:00:00.000Z' }, async () => { throw new Error('timeout'); })).rejects.toThrow('Brain unavailable');
    expect(await boardFromPrompt({ prompt: 'x', device: 'web', now: '2026-01-01T00:00:00.000Z' }, async () => 'broken')).toEqual({ question: 'What are the main screens and actions in this flow?' });
    await expect(boardFromPrompt({ prompt: 'x', device: 'web', now: '2026-01-01T00:00:00.000Z' }, async () => { throw new BrainUnavailableError(); })).rejects.toThrow('Brain unavailable');
  });
});
